package auth

import (
	"context"
	"crypto/rand"
	"errors"
	"maps"
	"sync"
	"time"

	"golang.org/x/oauth2"

	"github.com/lwlee2608/shellfinch/internal/db/sqlc"
)

const (
	LoginTTL   = 10 * time.Minute
	SessionTTL = 24 * time.Hour
)

type login struct {
	state, verifier string
	expires         time.Time
	claimed         bool
	issued          string
}

type session struct {
	githubID int64
	expires  time.Time
}

type Service struct {
	github GitHub
	users  *sqlc.Queries
	now    func() time.Time

	mu        sync.Mutex
	logins    map[string]*login
	sessions  map[string]session
	nextSweep time.Time
}

func New(github GitHub, users *sqlc.Queries, now func() time.Time) *Service {
	return &Service{
		github: github, users: users, now: now,
		logins: make(map[string]*login), sessions: make(map[string]session),
	}
}

// retireLogin runs under mu. If the session cookie has not reached the
// browser, revoking the attempt must also revoke its delayed response.
func (s *Service) retireLogin(browser, delivered string) {
	if l := s.logins[browser]; l != nil {
		if l.issued != delivered {
			delete(s.sessions, l.issued)
		}
		delete(s.logins, browser)
	}
}

func (s *Service) Begin(priorLogin, currentSession string) (browser, redirect string) {
	if s.github.OAuth.ClientID == "" {
		return "", ""
	}
	browser = rand.Text()
	state, verifier := rand.Text(), oauth2.GenerateVerifier()
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	if !now.Before(s.nextSweep) {
		maps.DeleteFunc(s.logins, func(_ string, l *login) bool { return !now.Before(l.expires) })
		maps.DeleteFunc(s.sessions, func(_ string, v session) bool { return !now.Before(v.expires) })
		s.nextSweep = now.Add(time.Minute)
	}
	s.retireLogin(priorLogin, currentSession)
	s.logins[browser] = &login{state: state, verifier: verifier, expires: now.Add(LoginTTL)}
	return browser, s.github.OAuth.AuthCodeURL(state, oauth2.S256ChallengeOption(verifier))
}

func (s *Service) Finish(ctx context.Context, browser, state, code, previous string) (string, error) {
	s.mu.Lock()
	l := s.logins[browser]
	if l == nil || l.claimed || state != l.state || !s.now().Before(l.expires) {
		s.mu.Unlock()
		return "", errors.New("invalid or used login")
	}
	// Claim once, but leave the record revocable while GitHub responds.
	l.claimed = true
	s.mu.Unlock()
	if code == "" {
		return "", errors.New("invalid login")
	}
	user, err := s.github.identify(ctx, code, l.verifier)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	active := s.logins[browser] == l && s.now().Before(l.expires)
	s.mu.Unlock()
	if !active {
		return "", ErrSignedOut
	}
	_, err = s.users.UpsertUser(ctx, sqlc.UpsertUserParams{GithubID: user.ID, Username: user.Login, Now: s.now().UTC()})
	if err != nil {
		return "", err
	}
	key := rand.Text()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.logins[browser] != l || !s.now().Before(l.expires) {
		return "", ErrSignedOut
	}
	// Keep revocation possible after the short OAuth deadline, even if
	// another browser triggers cleanup before this response arrives.
	l.issued = key
	l.expires = s.now().Add(SessionTTL)
	l.state, l.verifier = "", ""
	delete(s.sessions, previous)
	s.sessions[key] = session{user.ID, l.expires}
	return key, nil
}

var ErrSignedOut = errors.New("signed out")

func (s *Service) Current(ctx context.Context, key string) (sqlc.User, error) {
	s.mu.Lock()
	v, ok := s.sessions[key]
	if !ok || !s.now().Before(v.expires) {
		delete(s.sessions, key)
		s.mu.Unlock()
		return sqlc.User{}, ErrSignedOut
	}
	s.mu.Unlock()
	return s.users.GetUser(ctx, v.githubID)
}

func (s *Service) SignOut(key, browser string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.sessions, key)
	s.retireLogin(browser, "")
}
