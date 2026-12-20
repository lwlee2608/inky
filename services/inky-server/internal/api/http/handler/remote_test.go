package handler

import (
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func TestCongestedCloseResetsHelper(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		h := relay{ctx: ctx, writer: make(chan struct{}, 1), stop: cancel}
		h.routes.Store("reader", &route{})
		h.writer <- struct{}{}
		go h.closeRoute("reader")
		synctest.Wait()
		if _, found := h.routes.Load("reader"); found || ctx.Err() != nil {
			t.Fatal("expected route removed and close waiting for writer")
		}
		time.Sleep(3 * time.Second)
		synctest.Wait()
		if ctx.Err() != context.Canceled {
			t.Fatal("lost route close did not end the helper connection")
		}
	})
}

func TestBlockedHelperDispatch(t *testing.T) {
	for _, event := range []string{"logout", "unlink", "expiry", "phone disconnected", "helper disconnected"} {
		t.Run(event, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				helper, disconnect := context.WithCancel(t.Context())
				defer disconnect()
				reader, revoke := context.WithCancel(t.Context())
				defer revoke()
				// A nil socket is deliberate: reaching the socket fails the test.
				h := relay{ctx: helper, writer: make(chan struct{}, 1)}
				h.writer <- struct{}{}
				allowed := true
				done := make(chan error, 1)
				go func() {
					done <- h.dispatch(reader, func() bool { return allowed }, packet{ID: "original", CT: "confirmation"})
				}()
				synctest.Wait()
				select {
				case <-done:
					t.Fatal("did not wait for the helper writer")
				default:
				}
				switch event {
				case "expiry":
					allowed = false // the login can expire without cancelling the context
					<-h.writer
				case "helper disconnected":
					disconnect()
				default:
					revoke()
				}
				if err := <-done; err != context.Canceled {
					t.Fatalf("expected cancellation before dispatch, got %v", err)
				}
			})
		})
	}
}

func TestForwardInput(t *testing.T) {
	ciphertext := base64.StdEncoding.EncodeToString(make([]byte, 128))
	for _, tc := range []struct {
		name, ct string
		live     bool
		count    int
	}{
		{"original route only", ciphertext, true, 1},
		{"closed sign-in", ciphertext, false, 0},
		{"oversize", strings.Repeat("A", 1904), true, 0},
		{"not ciphertext", "invalid", true, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
			defer cancel()
			var got []packet
			done := make(chan struct{})
			h := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				defer close(done)
				conn, err := websocket.Accept(w, r, nil)
				if err != nil {
					t.Error(err)
					return
				}
				defer conn.CloseNow()
				forwardInput(ctx, conn, "original", func() bool { return tc.live && len(got) == 0 }, func(frame any) error {
					got = append(got, frame.(packet))
					return nil
				})
			}))
			defer h.Close()
			conn, _, err := websocket.Dial(ctx, h.URL, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.CloseNow()
			for i := 0; i <= tc.count; i++ {
				if err := wsjson.Write(ctx, conn, packet{ID: "other", Exchange: "new", CT: tc.ct}); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case <-ctx.Done():
				t.Fatal("input not cut off")
			case <-done:
				if len(got) != tc.count || len(got) > 0 && got[0] != (packet{ID: "original", CT: ciphertext}) {
					t.Fatal("unexpected input forwarded")
				}
			}
		})
	}
}
