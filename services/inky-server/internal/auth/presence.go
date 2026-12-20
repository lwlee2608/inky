package auth

import (
	"context"
	"database/sql"
	"errors"
)

type presence struct {
	origin  string
	account int64
	stop    context.CancelFunc
}

// Register only after proof of possession. Serialize the database check and
// publication with revocation, so a racing handshake can't revive a device.
func (s *Service) Connect(ctx context.Context, origin, computer string, account int64, stop context.CancelFunc) (func(), error) {
	s.deviceMu.Lock()
	defer s.deviceMu.Unlock()
	var revoked bool
	err := s.pool.QueryRowContext(ctx, `SELECT revoked FROM devices WHERE public=? AND origin=? AND github_id=? AND kind='computer'`, computer, origin, account).Scan(&revoked)
	if errors.Is(err, sql.ErrNoRows) || revoked {
		return nil, ErrDevice
	}
	if err != nil {
		return nil, err
	}
	if s.online == nil {
		s.online = make(map[string]*presence)
	}
	s.disconnect(computer)
	p := &presence{origin, account, stop}
	s.online[computer] = p
	return func() {
		s.deviceMu.Lock()
		defer s.deviceMu.Unlock()
		if s.online[computer] == p {
			s.disconnect(computer)
		}
	}, nil
}

func (s *Service) disconnect(computer string) {
	if p := s.online[computer]; p != nil {
		delete(s.online, computer)
		p.stop()
	}
}

func (s *Service) Online(login SignIn) ([]string, error) {
	s.deviceMu.Lock()
	defer s.deviceMu.Unlock()
	if login.View == "" || s.View(login.Browser, login.Key, login.Account) != login.View {
		return nil, ErrSignedOut
	}
	keys := []string{}
	for key, p := range s.online {
		if p.account == login.Account && p.origin == login.Origin {
			keys = append(keys, key)
		}
	}
	return keys, nil
}
