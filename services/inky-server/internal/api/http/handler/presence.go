package handler

import (
	"context"
	"crypto/rand"
	"net/http"
	"strconv"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/gin-gonic/gin"

	"github.com/lwlee2608/inky/internal/auth"
)

func (s *Invites) Presence(c *gin.Context) {
	if !s.admit(c, s.presence) {
		return
	}
	defer func() { <-s.presence }()
	conn := s.native(c)
	if conn == nil {
		return
	}
	defer conn.CloseNow()
	ctx, stop := context.WithCancel(c.Request.Context())
	defer stop()
	start, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	nonce := rand.Text()
	var proof struct {
		Computer, Account, Signature string
		Remote, Links                bool
	}
	if wsjson.Write(start, conn, nonce) != nil || wsjson.Read(start, conn, &proof) != nil ||
		!verifies(proof.Computer, proof.Signature, "inky/presence", s.WebOrigin, nonce, proof.Account, proof.Computer) {
		return
	}
	account, err := strconv.ParseInt(proof.Account, 10, 64)
	if err != nil || account <= 0 {
		return
	}
	// An interrupted first approval may still be committing. In that case
	// absence from SQLite is transient, not a permanent denial.
	s.mu.Lock()
	pending := false
	for _, attempt := range s.approving {
		if attempt.computer == proof.Computer && attempt.account == account {
			pending = true
			break
		}
	}
	s.mu.Unlock()
	var remote string
	if proof.Remote {
		remote = nonce
	}
	leave, err := s.Auth.ConnectRemote(start, s.WebOrigin, proof.Computer, account, stop, remote)
	if err != nil {
		if err == auth.ErrDevice && !pending {
			wsjson.Write(start, conn, "denied")
		}
		return
	}
	defer leave()
	if wsjson.Write(start, conn, "online") != nil {
		return
	}
	if !proof.Remote {
		watchPresence(ctx, conn, 5*time.Second)
		return
	}
	hub := &relay{conn: conn, ctx: ctx, writer: make(chan struct{}, 1), stop: stop}
	s.relays.Store(nonce, hub)
	defer s.relays.Delete(nonce)
	go func() { pingUntilClosed(ctx, conn, 5*time.Second); stop() }()
	if proof.Links {
		changes := s.Auth.WatchLinks(proof.Computer, remote)
		go func() {
			defer stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-changes:
					ids, err := s.Auth.Invitations(ctx, proof.Computer)
					if err != nil || hub.send(gin.H{"links": ids}) != nil {
						return
					}
				}
			}
		}()
	}
	hub.read()
}

func watchPresence(ctx context.Context, conn *websocket.Conn, interval time.Duration) {
	pingUntilClosed(conn.CloseRead(ctx), conn, interval)
}

func pingUntilClosed(live context.Context, conn *websocket.Conn, interval time.Duration) {
	tick := time.NewTicker(interval)
	defer tick.Stop()
	for {
		select {
		case <-live.Done():
			return
		case <-tick.C:
			ping, cancel := context.WithTimeout(live, interval)
			err := conn.Ping(ping)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

// Check the current cookies and the original page's view on every refresh.
// Presence never binds a phone, returns link receipts or records a visit.
func (s *Invites) Online(c *gin.Context) {
	if !s.polls.Allow() {
		c.Status(http.StatusTooManyRequests)
		return
	}
	if c.GetHeader("Origin") != s.WebOrigin {
		c.Status(http.StatusForbidden)
		return
	}
	id, key := sessionCookies(c)
	account, err := strconv.ParseInt(c.GetHeader("X-Inky-Account"), 10, 64)
	if err != nil {
		c.Status(http.StatusBadRequest)
		return
	}
	keys, err := s.Auth.Online(auth.SignIn{Browser: id, Key: key, Origin: s.WebOrigin, Account: account, View: c.GetHeader("X-Inky-View")})
	if err != nil {
		sessionError(c, err)
		return
	}
	c.JSON(http.StatusOK, keys)
}
