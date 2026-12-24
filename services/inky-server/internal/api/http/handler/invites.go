package handler

import (
	"context"
	"crypto/rand"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/gin-gonic/gin"
	"golang.org/x/time/rate"

	"github.com/lwlee2608/inky/internal/auth"
)

const lifetime = 2 * time.Minute

type invitation struct {
	computer         *websocket.Conn
	public, exchange string
	approval         chan string
	expires          time.Time
	ctx              context.Context
	cancel           context.CancelFunc
	reply            chan proof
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
	presence, readers chan struct{}
	relays            sync.Map // presence nonce -> *relay
	remoteRequests    *rate.Limiter
	polls             *rate.Limiter
	mu                sync.Mutex
	pending           map[string]*invitation
	checks            map[string]check
	approving         map[string]approval // claimed invitations until commit or rollback
}

func NewInvites(h AuthHandler, now func() time.Time) *Invites {
	return &Invites{AuthHandler: h, now: now, requests: rate.NewLimiter(8, 32),
		computers: make(chan struct{}, 32), phones: make(chan struct{}, 32), pending: make(map[string]*invitation), checks: make(map[string]check),
		presence: make(chan struct{}, 128), readers: make(chan struct{}, 256), remoteRequests: rate.NewLimiter(32, 64), polls: rate.NewLimiter(64, 128), approving: make(map[string]approval)}
}

type approval struct {
	computer string
	account  int64
}

type check struct {
	login auth.SignIn
	done  chan struct{}
}

func (s *Invites) Confirm(c *gin.Context) {
	if !s.requests.Allow() {
		c.Status(http.StatusTooManyRequests)
		return
	}
	if c.GetHeader("Origin") != s.WebOrigin {
		c.Status(http.StatusForbidden)
		return
	}
	id, key := sessionCookies(c)
	token := c.GetHeader("X-Inky-Check")
	s.mu.Lock()
	defer s.mu.Unlock()
	pending, ok := s.checks[token]
	if !ok || id != pending.login.Browser || key != pending.login.Key {
		c.Status(http.StatusForbidden)
		return
	}
	delete(s.checks, token)
	close(pending.done)
	c.Status(http.StatusNoContent)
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

func (s *Invites) native(c *gin.Context) *websocket.Conn {
	// Native bridge only. No ambient browser credentials.
	if c.GetHeader("Origin") != "" || c.GetHeader("Cookie") != "" || c.GetHeader("X-Inky-Origin") != s.WebOrigin {
		c.Status(http.StatusForbidden)
		return nil
	}
	conn, err := websocket.Accept(c.Writer, c.Request, nil)
	if err != nil {
		return nil
	}
	conn.SetReadLimit(1024)
	return conn
}

func (s *Invites) Computer(c *gin.Context) {
	if !s.admit(c, s.computers) {
		return
	}
	defer func() { <-s.computers }()
	conn := s.native(c)
	if conn == nil {
		return
	}
	defer conn.CloseNow()
	start, stop := context.WithTimeout(context.Background(), 5*time.Second)
	defer stop()
	var hello struct {
		Computer, Exchange string
		Manage             bool
	}
	if wsjson.Read(start, conn, &hello) != nil || len(hello.Computer) != 88 {
		return
	}

	if hello.Manage {
		s.manage(conn, hello.Computer)
		return
	}
	if len(hello.Exchange) != 88 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), lifetime)
	defer cancel()
	id := rand.Text()
	inv := &invitation{computer: conn, public: hello.Computer, exchange: hello.Exchange, expires: s.now().Add(lifetime), ctx: ctx, cancel: cancel, reply: make(chan proof, 1), approval: make(chan string, 1)}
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
	var signature string
	if wsjson.Read(ctx, conn, &signature) != nil {
		return
	}
	inv.approval <- signature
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
	if remaining <= 0 || wsjson.Write(start, conn, gin.H{"computer": inv.public, "exchange": inv.exchange, "remainingMs": remaining}) != nil {
		return
	}
	// Cancel a pending phone read as soon as the QR disappears in Pi.
	defer context.AfterFunc(inv.ctx, stop)()
	var request struct {
		Phone, Exchange string
		proof
	}
	if wsjson.Read(start, conn, &request) != nil || !valid() {
		return
	}
	login := auth.SignIn{Browser: browser, Key: key, Account: user.GithubID, View: claim.View, Origin: s.WebOrigin}
	previous, err := s.Auth.Version(start, inv.public, request.Phone)
	if err != nil || len(request.Phone) != 88 || len(request.Exchange) != 88 {
		return
	}
	// Register before either device can save a local approval. An inventory
	// refresh in another tab must preserve it even before the signature arrives.
	s.mu.Lock()
	s.approving[claim.ID] = approval{inv.public, user.GithubID}
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.approving, claim.ID); s.mu.Unlock() }()
	if wsjson.Write(start, inv.computer, gin.H{"account": login.AccountID(), "username": user.Username, "view": claim.View,
		"phone": request.Phone, "exchange": request.Exchange, "enc": request.Enc, "ct": request.CT}) != nil {
		return
	}
	select {
	case <-start.Done():
		return
	case reply := <-inv.reply:
		if !valid() || wsjson.Write(start, conn, reply) != nil {
			return
		}
	}
	// Keep watching the login and the phone socket during both human decisions.
	go func() {
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		for valid() {
			select {
			case <-inv.ctx.Done():
				return
			case <-tick.C:
			}
		}
		inv.cancel()
	}()
	fields := []string{"inky/link", s.WebOrigin, claim.ID, login.AccountID(), claim.View, inv.public, request.Phone}
	var phoneApproval string
	if wsjson.Read(inv.ctx, conn, &phoneApproval) != nil || !valid() || !verifies(request.Phone, phoneApproval, fields...) {
		return
	}
	phone := conn.CloseRead(inv.ctx)
	if wsjson.Write(phone, inv.computer, phoneApproval) != nil {
		return
	}
	// Cookies can change in another tab without closing this socket. After Pi
	// approves, require a final request with the original session cookies.
	select {
	case <-phone.Done():
		return
	case signature := <-inv.approval:
		if !verifies(inv.public, signature, append(fields, phoneApproval)...) || !valid() {
			return
		}
		secret := rand.Text()
		recheck := make(chan struct{})
		s.mu.Lock()
		s.checks[secret] = check{login, recheck}
		s.mu.Unlock()
		defer func() { s.mu.Lock(); delete(s.checks, secret); s.mu.Unlock() }()
		if wsjson.Write(inv.ctx, conn, gin.H{"check": secret}) != nil {
			return
		}
		select {
		case <-phone.Done():
			return
		case <-recheck:
		}
		link := auth.Link{Computer: inv.public, Phone: request.Phone, Invitation: claim.ID, Signature: signature}
		if s.Auth.Link(phone, login, link, previous, func() bool { return phone.Err() == nil && inv.remaining(s.now()) > 0 }) != nil {
			return
		}
		wsjson.Write(inv.ctx, conn, "linked")
		wsjson.Write(inv.ctx, inv.computer, "linked")
	}
}
