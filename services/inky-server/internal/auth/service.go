package auth

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"slices"
	"sync"
	"time"

	"golang.org/x/oauth2"

	"github.com/lwlee2608/inky/internal/db/sqlc"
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
	phone, marker   string
	remembered      string // Revocation only; browser storage may have lost the key.
	viewID          string // Non-secret marker to reset admin controls on session changes.
	githubID        int64
	expires         time.Time
	sessionWallEnd  time.Time
}

type Service struct {
	github   GitHub
	pool     *sql.DB
	now      func() time.Time
	adminIDs []int64

	deviceMu  sync.Mutex // Serialize phone binding, presence and revocation.
	online    map[string]*presence
	mu        sync.Mutex
	browsers  map[string]*browser
	nextSweep time.Time
}

func New(github GitHub, pool *sql.DB, now func() time.Time, adminIDs []int64) *Service {
	return &Service{github: github, pool: pool, now: now, adminIDs: adminIDs, browsers: make(map[string]*browser)}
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
	if b.authenticated(key, s.now()) {
		return "", "/app"
	}
	b.state, b.verifier = state, verifier
	b.key, b.githubID = "", 0
	b.expires = s.now().Add(LoginTTL)
	return id, s.github.OAuth.AuthCodeURL(state, oauth2.S256ChallengeOption(verifier))
}

var ErrSignedOut = errors.New("signed out")

func (s *Service) Finish(ctx context.Context, id, state, code, origin, marker string) (string, error) {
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
	// Resolve the last verified association in the login transaction. A lost
	// phone may close the app before it makes another inventory request.
	var phone string
	if marker != "" {
		err = tx.QueryRowContext(ctx, `SELECT phone FROM phone_browsers JOIN devices ON public=phone
			WHERE marker=? AND devices.origin=? AND devices.github_id=? AND NOT revoked`, marker, origin, user.ID).Scan(&phone)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", err
		}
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
	b.key, b.githubID, b.phone = key, user.ID, ""
	b.remembered, b.marker = phone, marker
	b.viewID = rand.Text()
	b.expires = s.now().Add(SessionTTL)
	// UTC drops Go's monotonic reading, which can pause during system sleep.
	b.sessionWallEnd = b.expires.UTC()
	return key, nil
}

func (b *browser) authenticated(key string, now time.Time) bool {
	if key == "" || b.key != key {
		return false
	}
	if !now.Before(b.expires) || !now.Before(b.sessionWallEnd) {
		b.key = "" // Never reactivate an expired session after a clock correction.
		return false
	}
	return true
}

func (s *Service) sessionID(id, key string) (int64, error) {
	b := s.lookup(id)
	if b == nil {
		return 0, ErrSignedOut
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.authenticated(key, s.now()) {
		return 0, ErrSignedOut
	}
	return b.githubID, nil
}

// View identifies a specific sign-in without exposing a session credential.
func (s *Service) View(id, key string, githubID int64) string {
	b := s.lookup(id)
	if b == nil {
		return ""
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.githubID != githubID || !b.authenticated(key, s.now()) {
		return ""
	}
	return b.viewID
}

func (s *Service) Current(ctx context.Context, id, key string) (sqlc.User, error) {
	githubID, err := s.sessionID(id, key)
	if err != nil {
		return sqlc.User{}, err
	}
	return sqlc.New(s.pool).GetUser(ctx, githubID)
}

func (s *Service) Visit(ctx context.Context, id, key string) (sqlc.User, error) {
	githubID, err := s.sessionID(id, key)
	if err != nil {
		return sqlc.User{}, err
	}
	// BEGIN IMMEDIATE orders visits before sampling the clock, even across midnight.
	tx, err := s.pool.BeginTx(ctx, nil)
	if err != nil {
		return sqlc.User{}, err
	}
	defer tx.Rollback()
	user, err := sqlc.New(tx).RecordVisit(ctx, sqlc.RecordVisitParams{GithubID: githubID, VisitMs: s.now().UnixMilli()})
	if err != nil {
		return sqlc.User{}, err
	}
	b := s.lookup(id)
	if b == nil {
		return sqlc.User{}, ErrSignedOut
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.authenticated(key, s.now()) {
		return sqlc.User{}, ErrSignedOut
	}
	return user, tx.Commit()
}

var ErrNotAdmin = errors.New("not an admin")

func (s *Service) IsAdmin(githubID int64) bool {
	return slices.Contains(s.adminIDs, githubID)
}

func (s *Service) ListUsers(ctx context.Context, id, key string) ([]sqlc.User, string, error) {
	githubID, err := s.sessionID(id, key)
	if err != nil {
		return nil, "", err
	}
	if !s.IsAdmin(githubID) {
		return nil, "", ErrNotAdmin
	}
	users, err := sqlc.New(s.pool).ListUsers(ctx)
	if err != nil {
		return nil, "", err
	}
	b := s.lookup(id)
	if b == nil {
		return nil, "", ErrSignedOut
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.authenticated(key, s.now()) {
		return nil, "", ErrSignedOut
	}
	return users, b.viewID, nil
}

func (s *Service) SignOut(id, key, view string) bool {
	if b := s.lookup(id); b != nil {
		b.mu.Lock()
		if view != "" && (view != b.viewID || !b.authenticated(key, s.now())) {
			b.mu.Unlock()
			return false
		}
		ended := b.viewID
		b.state, b.verifier, b.key = "", "", ""
		b.githubID = 0
		b.expires = time.Time{}
		b.mu.Unlock()
		s.deviceMu.Lock()
		s.cutReaders(func(r *Reader) bool { return r.login.Browser == id && r.login.View == ended })
		s.deviceMu.Unlock()
		return true
	}
	return view == ""
}
