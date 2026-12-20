package handler

import (
	"context"
	"crypto/rand"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/gin-gonic/gin"
	"golang.org/x/time/rate"
)

const lifetime = 2 * time.Minute

type invitation struct {
	computer *websocket.Conn
	public   string
	expires  time.Time
	ctx      context.Context
	cancel   context.CancelFunc
	reply    chan proof
}

// Monotonic time may pause during sleep. UTC strips Go's monotonic reading;
// keep the context deadline as a separate bound if the wall clock moves back.
func (inv *invitation) remaining(now time.Time) time.Duration {
	deadline, _ := inv.ctx.Deadline()
	return min(inv.expires.UTC().Sub(now), time.Until(deadline))
}

type proof struct {
	Enc string `json:"enc"`
	CT  string `json:"ct"`
}

type Invites struct {
	AuthHandler
	now               func() time.Time
	requests          *rate.Limiter
	computers, phones chan struct{}
	mu                sync.Mutex
	pending           map[string]*invitation
}

func NewInvites(h AuthHandler, now func() time.Time) *Invites {
	return &Invites{AuthHandler: h, now: now, requests: rate.NewLimiter(8, 32),
		computers: make(chan struct{}, 32), phones: make(chan struct{}, 32), pending: make(map[string]*invitation)}
}

func (s *Invites) admit(c *gin.Context, slots chan struct{}) bool {
	if s.requests.Allow() {
		select {
		case slots <- struct{}{}:
			return true
		default:
		}
	}
	c.Status(http.StatusTooManyRequests)
	return false
}

func (s *Invites) Computer(c *gin.Context) {
	if !s.admit(c, s.computers) {
		return
	}
	defer func() { <-s.computers }()
	// Native helper only. No ambient browser credentials.
	if c.GetHeader("Origin") != "" || c.GetHeader("Cookie") != "" || c.GetHeader("X-Inky-Origin") != s.WebOrigin {
		c.Status(http.StatusForbidden)
		return
	}
	conn, err := websocket.Accept(c.Writer, c.Request, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(1024)
	start, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	var public string
	if wsjson.Read(start, conn, &public) != nil || len(public) != 88 {
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), lifetime)
	defer cancel()
	id := rand.Text()
	inv := &invitation{conn, public, s.now().Add(lifetime), ctx, cancel, make(chan proof, 1)}
	s.mu.Lock()
	s.pending[id] = inv
	s.mu.Unlock()
	defer s.take(id)
	if wsjson.Write(start, conn, id) != nil {
		return
	}
	var reply proof
	if wsjson.Read(ctx, conn, &reply) != nil {
		return
	}
	inv.reply <- reply
	<-conn.CloseRead(ctx).Done()
}

// Claim exactly once, even if the phone drops out before proving possession.
func (s *Invites) take(id string) *invitation {
	s.mu.Lock()
	defer s.mu.Unlock()
	inv := s.pending[id]
	delete(s.pending, id)
	return inv
}

func (s *Invites) Phone(c *gin.Context) {
	if !s.admit(c, s.phones) {
		return
	}
	defer func() { <-s.phones }()
	if c.GetHeader("Origin") != s.WebOrigin {
		c.Status(http.StatusForbidden)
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
	start, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	var claim struct{ ID, View string }
	if wsjson.Read(start, conn, &claim) != nil || claim.View == "" || claim.View != s.Auth.View(browser, key, user.GithubID) {
		return
	}
	inv := s.take(claim.ID)
	if inv == nil {
		return
	}
	defer inv.cancel()
	valid := func() bool {
		return inv.ctx.Err() == nil && s.Auth.View(browser, key, user.GithubID) == claim.View && inv.remaining(s.now()) > 0
	}
	if !valid() {
		return
	}
	remaining := inv.remaining(s.now()).Milliseconds()
	if remaining <= 0 || wsjson.Write(start, conn, gin.H{"computer": inv.public, "remainingMs": remaining}) != nil {
		return
	}
	// Cancel a pending phone read as soon as the QR disappears in Pi.
	defer context.AfterFunc(inv.ctx, stop)()
	var request struct {
		Phone string `json:"phone"`
		proof
	}
	if wsjson.Read(start, conn, &request) != nil || !valid() {
		return
	}
	phone := conn.CloseRead(inv.ctx)
	if wsjson.Write(phone, inv.computer, gin.H{"account": strconv.FormatInt(user.GithubID, 10), "username": user.Username,
		"phone": request.Phone, "enc": request.Enc, "ct": request.CT}) != nil {
		return
	}
	select {
	case <-phone.Done():
		return
	case <-start.Done():
		return
	case reply := <-inv.reply:
		if !valid() || wsjson.Write(phone, conn, reply) != nil {
			return
		}
	}
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for valid() {
		select {
		case <-phone.Done():
			return
		case <-tick.C:
		}
	}
}
