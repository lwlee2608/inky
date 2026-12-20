package handler

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/gin-gonic/gin"

	"github.com/lwlee2608/inky/internal/auth"
)

// WebCrypto ECDSA uses fixed-width r || s, not ASN.1.
func verifies(public, signature string, fields ...string) bool {
	raw, err := base64.StdEncoding.DecodeString(public)
	if err != nil || base64.StdEncoding.EncodeToString(raw) != public {
		return false
	}
	key, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), raw)
	if err != nil {
		return false
	}
	sig, err := base64.StdEncoding.DecodeString(signature)
	if err != nil || len(sig) != 64 {
		return false
	}
	data, _ := json.Marshal(fields)
	hash := sha256.Sum256(data)
	return ecdsa.Verify(key, hash[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:]))
}

func (s *Invites) Devices(c *gin.Context) {
	if !s.requests.Allow() {
		c.Status(http.StatusTooManyRequests)
		return
	}
	if c.GetHeader("Origin") != s.WebOrigin {
		c.Status(http.StatusForbidden)
		return
	}
	id, key := sessionCookies(c)
	ctx := c.Request.Context()
	user, err := s.Auth.Current(ctx, id, key)
	if err != nil {
		sessionError(c, err)
		return
	}
	var request struct{ View, Phone, Signature, Remove string }
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2048)
	if c.ShouldBindJSON(&request) != nil {
		c.Status(http.StatusBadRequest)
		return
	}
	login := auth.SignIn{Browser: id, Key: key, View: request.View, Origin: s.WebOrigin, Account: user.GithubID}
	if request.Phone != "" && !verifies(request.Phone, request.Signature, "inky/devices", s.WebOrigin, login.AccountID(), request.View, request.Remove) {
		c.Status(http.StatusForbidden)
		return
	}
	// Snapshot pending IDs before SQLite: a racing commit must appear in at
	// least one of the two sets. Only a verified browser gets cleanup data.
	pending := []string{}
	if request.Phone != "" {
		s.mu.Lock()
		for invitation, attempt := range s.approving {
			if attempt.account == login.Account {
				pending = append(pending, invitation)
			}
		}
		s.mu.Unlock()
	}
	result, err := s.Auth.Devices(ctx, login, request.Phone, request.Remove)
	if err == auth.ErrPhoneChanged {
		c.Status(http.StatusConflict)
		return
	}
	if err == auth.ErrDevice {
		c.Status(http.StatusForbidden)
		return
	}
	if err != nil {
		sessionError(c, err)
		return
	}
	if request.Phone != "" && !result.SignedOut {
		result.Pending = &pending
	}
	c.JSON(http.StatusOK, result)
}

func (s *Invites) manage(conn *websocket.Conn, computer string) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	nonce := rand.Text()
	var request struct{ Signature, Forget, Latest string }
	if wsjson.Write(ctx, conn, nonce) != nil || wsjson.Read(ctx, conn, &request) != nil ||
		!verifies(computer, request.Signature, "inky/manage", s.WebOrigin, nonce, request.Forget, request.Latest) {
		return
	}
	// Check before the database snapshot: once this approval leaves the map,
	// its receipt (if any) must already be visible to the next SQLite reader.
	s.mu.Lock()
	pending := s.approving[request.Latest].computer == computer
	s.mu.Unlock()
	if pending {
		wsjson.Write(ctx, conn, gin.H{"pending": true})
		return
	}
	result, err := s.Auth.Computer(ctx, s.WebOrigin, computer, request.Forget)
	if err == nil {
		wsjson.Write(ctx, conn, result)
	}
}
