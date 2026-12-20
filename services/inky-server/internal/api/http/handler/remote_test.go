package handler

import (
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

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
