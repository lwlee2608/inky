package auth

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

type presence struct {
	origin  string
	account int64
	stop    context.CancelFunc
	remote  string
	readers map[*Reader]struct{}
	changed chan struct{}
}

// Register only after proof of possession. Serialize the database check and
// publication with revocation, so a racing handshake can't revive a device.
func (s *Service) Connect(ctx context.Context, origin, computer string, account int64, stop context.CancelFunc) (func(), error) {
	return s.ConnectRemote(ctx, origin, computer, account, stop, "")
}

func (s *Service) ConnectRemote(ctx context.Context, origin, computer string, account int64, stop context.CancelFunc, remote string) (func(), error) {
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
	p := &presence{origin: origin, account: account, stop: stop, remote: remote, readers: make(map[*Reader]struct{})}
	s.online[computer] = p
	return func() {
		s.deviceMu.Lock()
		defer s.deviceMu.Unlock()
		if s.online[computer] == p {
			s.disconnect(computer)
		}
	}, nil
}

// A helper needs committed invitations even when no phone has a live reader.
// Coalesce changes; take a fresh snapshot after subscribing, including on reconnect.
func (s *Service) WatchLinks(computer, remote string) <-chan struct{} {
	s.deviceMu.Lock()
	defer s.deviceMu.Unlock()
	p := s.online[computer]
	if p == nil || p.remote != remote || remote == "" {
		return nil
	}
	p.changed = make(chan struct{}, 1)
	p.notify()
	return p.changed
}

func (p *presence) notify() {
	if p != nil {
		select {
		case p.changed <- struct{}{}:
		default:
		}
	}
}

func (s *Service) Invitations(ctx context.Context, computer string) ([]string, error) {
	rows, err := s.pool.QueryContext(ctx, `SELECT invitation FROM links WHERE computer=? AND NOT forgotten`, computer)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (s *Service) disconnect(computer string) {
	if p := s.online[computer]; p != nil {
		for reader := range p.readers {
			reader.cancel()
		}
		delete(s.online, computer)
		p.stop()
	}
}

// Reader belongs to one sign-in, one committed invitation and one live helper.
// Link changes and replacement cancel it under the same lock as admission.
type Reader struct {
	Remote string
	login  SignIn
	link   Link
	ctx    context.Context
	cancel context.CancelFunc
}

func (s *Service) Follow(ctx context.Context, login SignIn, link Link) (*Reader, error) {
	s.deviceMu.Lock()
	defer s.deviceMu.Unlock()
	p := s.online[link.Computer]
	if p == nil || p.remote == "" || p.origin != login.Origin || p.account != login.Account || len(p.readers) >= 32 {
		return nil, ErrDevice
	}
	check, done := context.WithTimeout(ctx, 3*time.Second)
	defer done()
	v, err := version(check, s.pool, link.Computer, link.Phone)
	if err != nil || v != link.Invitation+":0" {
		return nil, ErrDevice
	}
	b := s.lookup(login.Browser)
	if b == nil {
		return nil, ErrSignedOut
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if login.View == "" || login.View != b.viewID || b.githubID != login.Account || b.phone == "" || b.phone != link.Phone || !b.authenticated(login.Key, s.now()) {
		return nil, ErrSignedOut
	}
	live, cancel := context.WithCancel(ctx)
	r := &Reader{p.remote, login, link, live, cancel}
	p.readers[r] = struct{}{}
	return r, nil
}

func (r *Reader) Context() context.Context { return r.ctx }

func (s *Service) Live(r *Reader) bool {
	s.deviceMu.Lock()
	defer s.deviceMu.Unlock()
	l := r.login
	return s.View(l.Browser, l.Key, l.Account) == l.View && r.ctx.Err() == nil
}

func (s *Service) Leave(r *Reader) {
	r.cancel()
	s.deviceMu.Lock()
	defer s.deviceMu.Unlock()
	if p := s.online[r.link.Computer]; p != nil {
		delete(p.readers, r)
	}
}

func (s *Service) cutReaders(matches func(*Reader) bool) {
	for _, p := range s.online {
		for r := range p.readers {
			if matches(r) {
				r.cancel()
				delete(p.readers, r)
			}
		}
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
