package auth

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"sync"
	"time"

	"golang.org/x/oauth2"

	"github.com/lwlee2608/shellfinch/internal/db/sqlc"
)

const (
	LoginTTL   = 10 * time.Minute
	SessionTTL = 24 * time.Hour
)

// A browser has one current attempt or one session. The binding is stable
// across tabs; a new secret is required to authenticate after each login.
type browser struct {
	mu              sync.Mutex
	state, verifier string
	key             string
	githubID        int64
	expires         time.Time
}

type Service struct {
	github GitHub
	pool   *sql.DB
	now    func() time.Time

	mu        sync.Mutex
	browsers  map[string]*browser
	nextSweep time.Time
}

func New(github GitHub, pool *sql.DB, now func() time.Time) *Service {
	return &Service{github: github, pool: pool, now: now, browsers: make(map[string]*browser)}
}

func (s *Service) lookup(id string) *browser {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.browsers[id]
}

func (s *Service) Begin(id, key string) (binding, redirect string) {
	if s.github.OAuth.ClientID == "" {
		return "", "/login?error=unavailable"
	}
	state, verifier := rand.Text(), oauth2.GenerateVerifier()
	s.mu.Lock()
	now := s.now()
	if !now.Before(s.nextSweep) {
		for id, b := range s.browsers {
			// Never wait for another browser's database commit under the map lock.
			if b.mu.TryLock() {
				if !now.Before(b.expires) {
					delete(s.browsers, id)
				}
				b.mu.Unlock()
			}
		}
		s.nextSweep = now.Add(time.Minute)
	}
	b := s.browsers[id]
	if b == nil {
		id = rand.Text()
		b = &browser{expires: now.Add(LoginTTL)}
		s.browsers[id] = b
	}
	s.mu.Unlock()

	b.mu.Lock()
	defer b.mu.Unlock()
	if key != "" && key == b.key && s.now().Before(b.expires) {
		return "", "/app"
	}
	b.state, b.verifier = state, verifier
	b.key, b.githubID = "", 0
	b.expires = s.now().Add(LoginTTL)
	return id, s.github.OAuth.AuthCodeURL(state, oauth2.S256ChallengeOption(verifier))
}

var ErrSignedOut = errors.New("signed out")

func (s *Service) Finish(ctx context.Context, id, state, code string) (string, error) {
	b := s.lookup(id)
	if b == nil {
		return "", ErrSignedOut
	}
	b.mu.Lock()
	if state == "" || state != b.state || b.verifier == "" || !s.now().Before(b.expires) {
		b.mu.Unlock()
		return "", ErrSignedOut
	}
	verifier := b.verifier
	b.verifier = "" // Claim once; retain state to detect replacement or logout.
	b.mu.Unlock()
	if code == "" {
		return "", ErrSignedOut
	}
	user, err := s.github.identify(ctx, code, verifier)
	if err != nil {
		return "", err
	}
	tx, err := s.pool.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	_, err = sqlc.New(tx).UpsertUser(ctx, sqlc.UpsertUserParams{GithubID: user.ID, Username: user.Login, Now: s.now().UTC()})
	if err != nil {
		return "", err
	}
	key := rand.Text()
	// Only this browser's logout/replacement must serialize with commit.
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.state != state || !s.now().Before(b.expires) {
		return "", ErrSignedOut
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	b.state = ""
	b.key, b.githubID = key, user.ID
	b.expires = s.now().Add(SessionTTL)
	return key, nil
}

func (s *Service) Current(ctx context.Context, id, key string) (sqlc.User, error) {
	b := s.lookup(id)
	if b == nil {
		return sqlc.User{}, ErrSignedOut
	}
	b.mu.Lock()
	valid := key != "" && b.key == key && s.now().Before(b.expires)
	githubID := b.githubID
	b.mu.Unlock()
	if !valid {
		return sqlc.User{}, ErrSignedOut
	}
	return sqlc.New(s.pool).GetUser(ctx, githubID)
}

func (s *Service) SignOut(id string) {
	if b := s.lookup(id); b != nil {
		b.mu.Lock()
		defer b.mu.Unlock()
		b.state, b.verifier, b.key = "", "", ""
		b.githubID = 0
		b.expires = time.Time{}
	}
}
