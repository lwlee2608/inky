package auth

import (
	"errors"
	"testing"
	"time"
)

func TestKeyResetOnlyEndsOriginalSignIn(t *testing.T) {
	now := time.Now()
	s := New(GitHub{}, nil, func() time.Time { return now }, nil)
	s.browsers["browser"] = &browser{key: "key", viewID: "view", githubID: 42,
		expires: now.Add(SessionTTL), sessionWallEnd: now.UTC().Add(SessionTTL)}
	if s.SignOut("browser", "key", "old") || s.SignOut("browser", "old", "view") || s.View("browser", "key", 42) != "view" {
		t.Fatal("stale reset signed out a newer session")
	}
	if !s.SignOut("browser", "key", "view") || s.View("browser", "key", 42) != "" {
		t.Fatal("reset left session active")
	}
}

func TestScanSessionDeadlines(t *testing.T) {
	now := time.Now()
	for _, clock := range []string{"sleep", "rollback"} {
		t.Run(clock, func(t *testing.T) {
			s := New(GitHub{}, nil, func() time.Time { return now }, nil)
			b := &browser{key: "key", viewID: "view", githubID: 42, expires: now.Add(SessionTTL), sessionWallEnd: now.UTC().Add(SessionTTL)}
			s.browsers["browser"] = b
			if s.View("browser", "old", 42) != "" || s.View("browser", "key", 99) != "" || s.View("browser", "key", 42) != "view" {
				t.Fatal("expected only the original session and account")
			}
			// Advance just one clock to the boundary while the other remains live.
			if clock == "sleep" {
				b.sessionWallEnd = now.UTC()
			} else {
				b.expires = now
			}
			if s.View("browser", "key", 42) != "" {
				t.Fatal("expired session retained an active scan")
			}
			b.sessionWallEnd = now.UTC().Add(SessionTTL)
			if _, err := s.sessionID("browser", "key"); !errors.Is(err, ErrSignedOut) {
				t.Fatal("expired session authorized a new scan")
			}
		})
	}
}
