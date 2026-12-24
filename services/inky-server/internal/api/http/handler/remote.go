package handler

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/gin-gonic/gin"
	"golang.org/x/time/rate"

	"github.com/lwlee2608/inky/internal/auth"
)

// Each bridge multiplexes its readers over its authenticated presence socket.
// No terminal fields exist in the relay protocol.
type relay struct {
	conn   *websocket.Conn
	ctx    context.Context
	routes sync.Map // random connection ID -> *route
	writer chan struct{}
	stop   context.CancelFunc
}

type packet struct {
	ID           string `json:"id"`
	Exchange     string `json:"exchange,omitempty"`
	Signature    string `json:"signature,omitempty"`
	Enc          string `json:"enc,omitempty"`
	CT           string `json:"ct,omitempty"`
	WithHostname bool   `json:"withHostname,omitempty"`
}

// Bound the encoded fields before forwarding them over the shared bridge socket.
func (p packet) validProofSize() bool {
	field := func(s string, size int) bool {
		b, err := base64.StdEncoding.DecodeString(s)
		return err == nil && len(b) == size && len(s) == base64.StdEncoding.EncodedLen(size)
	}
	return field(p.Exchange, 65) && field(p.Signature, 64) &&
		((p.Enc == "" && p.CT == "") || (field(p.Enc, 65) && field(p.CT, 36+16)))
}

type route struct {
	in   chan packet
	stop context.CancelFunc
}

func (h *relay) read() {
	h.conn.SetReadLimit(24 << 10)
	budget := rate.NewLimiter(128, 256)
	for {
		var msg packet
		if wsjson.Read(h.ctx, h.conn, &msg) != nil || !budget.Allow() {
			return
		}
		if value, ok := h.routes.Load(msg.ID); ok {
			r := value.(*route)
			select {
			case r.in <- msg:
			default:
				r.stop()
			}
		}
	}
}

// A lost close leaves an authenticated reader and possibly a pending input
// at the bridge. Reset the presence lease if we cannot deliver the close.
func (h *relay) closeRoute(id string) {
	h.routes.Delete(id)
	if h.send(gin.H{"id": id, "close": true}) != nil {
		h.stop()
	}
}

func (h *relay) send(frame any) error {
	return h.dispatch(h.ctx, nil, frame)
}

// Serialize all bridge writes before checking authorization. A cancelled
// reader must not wait behind another route and then send a stale confirmation.
func (h *relay) dispatch(parent context.Context, live func() bool, frame any) error {
	ctx, cancel := context.WithTimeout(parent, 3*time.Second)
	defer cancel()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-h.ctx.Done():
		return h.ctx.Err()
	case h.writer <- struct{}{}:
		defer func() { <-h.writer }()
	}
	if (live != nil && !live()) || ctx.Err() != nil || h.ctx.Err() != nil {
		return context.Canceled
	}
	return wsjson.Write(ctx, h.conn, frame)
}

// Route only opaque input on the connection which supplied the proof. Never
// accept a destination, close, or new handshake from the phone here.
func forwardInput(ctx context.Context, conn *websocket.Conn, id string, live func() bool, send func(any) error) {
	budget := rate.NewLimiter(4, 8)
	for {
		var input struct{ CT string }
		if wsjson.Read(ctx, conn, &input) != nil || !budget.Allow() || len(input.CT) > 1900 {
			return
		}
		raw, err := base64.StdEncoding.DecodeString(input.CT)
		if err != nil || len(raw) <= 16 || base64.StdEncoding.EncodeToString(raw) != input.CT || !live() || send(packet{ID: id, CT: input.CT}) != nil {
			return
		}
	}
}

func (s *Invites) Remote(c *gin.Context) {
	if c.GetHeader("Origin") != s.WebOrigin {
		c.Status(http.StatusForbidden)
		return
	}
	if !s.remoteRequests.Allow() {
		c.Status(http.StatusTooManyRequests)
		return
	}
	select {
	case s.readers <- struct{}{}:
		defer func() { <-s.readers }()
	default:
		c.Status(http.StatusTooManyRequests)
		return
	}
	browser, key := sessionCookies(c)
	user, err := s.Auth.Current(c.Request.Context(), browser, key)
	if err != nil {
		sessionError(c, err)
		return
	}
	conn, err := websocket.Accept(c.Writer, c.Request, &websocket.AcceptOptions{OriginPatterns: []string{s.WebOrigin}})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(1024)
	ctx, stop := context.WithCancel(c.Request.Context())
	defer stop()
	start, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	var claim struct{ View, Computer, Phone, Invitation string }
	if wsjson.Read(start, conn, &claim) != nil {
		return
	}
	login := auth.SignIn{Browser: browser, Key: key, Account: user.GithubID, View: claim.View, Origin: s.WebOrigin}
	link := auth.Link{Computer: claim.Computer, Phone: claim.Phone, Invitation: claim.Invitation}
	reader, err := s.Auth.Follow(ctx, login, link)
	if err != nil {
		return
	}
	defer s.Auth.Leave(reader)
	value, ok := s.relays.Load(reader.Remote)
	if !ok {
		return
	}
	h := value.(*relay)
	id := rand.Text()
	r := &route{make(chan packet, 4), stop}
	h.routes.Store(id, r)
	defer func() {
		stop()
		h.closeRoute(id)
	}()
	defer context.AfterFunc(reader.Context(), stop)()
	authorized := func() bool { return s.Auth.Live(reader) }
	send := func(frame any) error { return h.dispatch(reader.Context(), authorized, frame) }
	if send(gin.H{"id": id, "phone": link.Phone, "invitation": link.Invitation, "view": login.View}) != nil {
		return
	}
	var hello packet
	select {
	case <-start.Done():
		return
	case hello = <-r.in:
	}
	if len(hello.Exchange) != 88 || !s.Auth.Live(reader) || wsjson.Write(start, conn, gin.H{"id": id, "remote": reader.Remote, "exchange": hello.Exchange, "signature": hello.Signature}) != nil {
		return
	}
	var proof packet
	if wsjson.Read(start, conn, &proof) != nil || !proof.validProofSize() || !verifies(link.Phone, proof.Signature,
		"inky/remote/phone", s.WebOrigin, login.AccountID(), login.View, link.Computer, link.Phone, link.Invitation, reader.Remote, id, hello.Exchange, proof.Exchange) || !s.Auth.Live(reader) {
		return
	}
	// Forward the optional encrypted selection only during the handshake.
	proof.ID = id
	if send(proof) != nil {
		return
	}
	live := reader.Context()
	var input chan any
	if proof.Enc == "" {
		live = conn.CloseRead(live)
	} else {
		conn.SetReadLimit(2048)
		// Keep reading disconnects during writer contention. Bound buffering
		// to one frame, never carried over to a new connection.
		input = make(chan any, 1)
		go func() {
			defer stop()
			forwardInput(live, conn, id, authorized, func(frame any) error {
				select {
				case input <- frame:
					return nil
				default:
					return context.Canceled
				}
			})
		}()
	}
	go func() { pingUntilClosed(live, conn, 5*time.Second); stop() }()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-live.Done():
			return
		case <-tick.C:
			if !s.Auth.Live(reader) {
				return
			}
		case frame := <-input:
			if send(frame) != nil {
				return
			}
		case msg := <-r.in:
			if msg.CT == "" || !s.Auth.Live(reader) {
				return
			}
			write, done := context.WithTimeout(live, 3*time.Second)
			err := wsjson.Write(write, conn, packet{ID: id, Enc: msg.Enc, CT: msg.CT})
			done()
			if err != nil {
				return
			}
		}
	}
}
