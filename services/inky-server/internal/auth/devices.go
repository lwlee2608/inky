package auth

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
)

var ErrDevice = errors.New("device unavailable")
var ErrPhoneChanged = errors.New("browser key changed")

type Link struct {
	Computer   string `json:"computer"`
	Phone      string `json:"phone"`
	Invitation string `json:"invitation"`
	Signature  string `json:"signature"`
}

type Device struct {
	Public string `json:"public"`
	Kind   string `json:"kind"`
}

type Devices struct {
	Devices     []Device  `json:"devices"`
	Links       []Link    `json:"links"`
	Revoked     bool      `json:"revoked"`
	SignedOut   bool      `json:"signedOut,omitempty"`
	Pending     *[]string `json:"pending,omitempty"`
	Account     string    `json:"account,omitempty"`
	FirstInvite string    `json:"firstInvite,omitempty"`
}

type SignIn struct {
	Browser, Key, View, Origin string
	Account                    int64
}

// Keep the original login locked only after acquiring the SQLite writer, as in Finish.
func (s *Service) commit(ctx context.Context, tx *sql.Tx, login SignIn, phone string, live func() bool) error {
	b := s.lookup(login.Browser)
	if b == nil {
		return ErrSignedOut
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if login.View == "" || b.viewID != login.View || b.githubID != login.Account || !b.authenticated(login.Key, s.now()) {
		return ErrSignedOut
	}
	if phone != "" && b.phone != "" && b.phone != phone {
		// End only this sign-in. Never transfer device trust or erase the
		// previous phone's revocation handle when browser storage is lost.
		b.key = ""
		return ErrPhoneChanged
	}
	if phone != "" && b.marker != "" && phone != b.remembered {
		_, err := tx.ExecContext(ctx, `INSERT INTO phone_browsers(marker,origin,github_id,phone)
			SELECT ?,origin,github_id,public FROM devices WHERE public=? AND origin=? AND github_id=? AND kind='phone' AND NOT revoked
			ON CONFLICT(marker,origin,github_id) DO UPDATE SET phone=excluded.phone`, b.marker, phone, login.Origin, login.Account)
		if err != nil {
			return err
		}
	}
	if !b.authenticated(login.Key, s.now()) {
		return ErrSignedOut
	}
	if live != nil && !live() {
		return ErrDevice
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if phone != "" {
		b.phone = phone
	}
	return nil
}

// Snapshot the previous invitation, including forgotten links. A concurrent
// forget or replacement must invalidate any approval still in flight.
func version(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, computer, phone string) (string, error) {
	var v string
	err := q.QueryRowContext(ctx, `SELECT invitation || ':' || forgotten FROM links WHERE computer=? AND phone=?`, computer, phone).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return v, err
}

func (s *Service) Version(ctx context.Context, computer, phone string) (string, error) {
	return version(ctx, s.pool, computer, phone)
}

func (s *Service) Link(ctx context.Context, login SignIn, link Link, previous string, live func() bool) error {
	s.deviceMu.Lock()
	defer s.deviceMu.Unlock()
	tx, err := s.pool.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	v, err := version(ctx, tx, link.Computer, link.Phone)
	if err != nil || v != previous {
		return ErrDevice
	}
	for _, d := range []Device{{link.Computer, "computer"}, {link.Phone, "phone"}} {
		var public string
		err = tx.QueryRowContext(ctx, `INSERT INTO devices(public, origin, github_id, kind, first_invite) VALUES(?,?,?,?,?)
   ON CONFLICT(public) DO UPDATE SET public=excluded.public
   WHERE origin=excluded.origin AND github_id=excluded.github_id AND kind=excluded.kind AND NOT revoked
   RETURNING public`, d.Public, login.Origin, login.Account, d.Kind, link.Invitation).Scan(&public)
		if err != nil {
			return ErrDevice
		}
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO links(computer,phone,invitation,signature) VALUES(?,?,?,?)
 ON CONFLICT(computer,phone) DO UPDATE SET invitation=excluded.invitation, signature=excluded.signature, forgotten=0`, link.Computer, link.Phone, link.Invitation, link.Signature)
	if err != nil {
		return err
	}
	if err := s.commit(ctx, tx, login, link.Phone, live); err != nil {
		return err
	}
	s.cutReaders(func(r *Reader) bool { return r.link.Computer == link.Computer && r.link.Phone == link.Phone })
	s.online[link.Computer].notify()
	return nil
}

func listLinks(ctx context.Context, tx *sql.Tx, origin string, account int64, computer string) ([]Link, error) {
	rows, err := tx.QueryContext(ctx, `SELECT computer,phone,invitation,signature FROM links JOIN devices ON public=computer
 WHERE origin=? AND github_id=? AND NOT forgotten AND (?='' OR computer=?)`, origin, account, computer, computer)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	links := []Link{}
	for rows.Next() {
		var l Link
		if err := rows.Scan(&l.Computer, &l.Phone, &l.Invitation, &l.Signature); err != nil {
			return nil, err
		}
		links = append(links, l)
	}
	return links, rows.Err()
}

// Only the signed computer can inspect its own receipts or forget one of them.
func (s *Service) Computer(ctx context.Context, origin, computer, forget string) (Devices, error) {
	s.deviceMu.Lock()
	defer s.deviceMu.Unlock()
	tx, err := s.pool.BeginTx(ctx, nil)
	if err != nil {
		return Devices{}, err
	}
	defer tx.Rollback()
	var account int64
	var result Devices
	err = tx.QueryRowContext(ctx, `SELECT github_id,revoked,first_invite FROM devices WHERE origin=? AND public=? AND kind='computer'`, origin, computer).Scan(&account, &result.Revoked, &result.FirstInvite)
	if errors.Is(err, sql.ErrNoRows) && forget == "" {
		return Devices{Links: []Link{}}, nil
	}
	// Return the original binding even if all links are gone. This never
	// grants a revoked credential access to the current list of phones.
	result.Account = strconv.FormatInt(account, 10)
	if err != nil || result.Revoked {
		return result, err
	}
	if forget != "" {
		var id string
		err = tx.QueryRowContext(ctx, `UPDATE links SET forgotten=1 WHERE computer=? AND invitation=? AND NOT forgotten RETURNING invitation`, computer, forget).Scan(&id)
		if err != nil {
			return Devices{}, err
		}
	}
	result.Links, err = listLinks(ctx, tx, origin, account, computer)
	if err != nil {
		return Devices{}, err
	}
	if err := tx.Commit(); err != nil {
		return Devices{}, err
	}
	if forget != "" {
		s.cutReaders(func(r *Reader) bool { return r.link.Invitation == forget })
		s.online[computer].notify()
	}
	return result, nil
}

func (s *Service) Devices(ctx context.Context, login SignIn, phone, remove string) (Devices, error) {
	s.deviceMu.Lock()
	defer s.deviceMu.Unlock()
	tx, err := s.pool.BeginTx(ctx, nil)
	if err != nil {
		return Devices{}, err
	}
	defer tx.Rollback()
	result := Devices{Devices: []Device{}}
	if phone != "" {
		var revoked bool
		err = tx.QueryRowContext(ctx, `SELECT revoked FROM devices WHERE public=? AND origin=? AND github_id=? AND kind='phone'`, phone, login.Origin, login.Account).Scan(&revoked)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return Devices{}, err
		}
		if revoked {
			result.Revoked = true
			phone = ""
		}
	}
	if remove != "" {
		var kind string
		err = tx.QueryRowContext(ctx, `UPDATE devices SET revoked=1 WHERE public=? AND origin=? AND github_id=? AND NOT revoked RETURNING kind`, remove, login.Origin, login.Account).Scan(&kind)
		if err != nil {
			return Devices{}, ErrDevice
		}
		if _, err = tx.ExecContext(ctx, `UPDATE links SET forgotten=1 WHERE computer=? OR phone=?`, remove, remove); err != nil {
			return Devices{}, err
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT public,kind FROM devices WHERE origin=? AND github_id=? AND NOT revoked ORDER BY kind,public`, login.Origin, login.Account)
	if err != nil {
		return Devices{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var d Device
		if err := rows.Scan(&d.Public, &d.Kind); err != nil {
			return Devices{}, err
		}
		result.Devices = append(result.Devices, d)
	}
	if err = rows.Err(); err != nil {
		return Devices{}, err
	}
	result.Links, err = listLinks(ctx, tx, login.Origin, login.Account, "")
	if err != nil {
		return Devices{}, err
	}
	if err = s.commit(ctx, tx, login, phone, nil); err != nil {
		return Devices{}, err
	}
	if remove != "" {
		s.disconnect(remove)
		s.cutReaders(func(r *Reader) bool { return r.link.Phone == remove })
		for _, p := range s.online {
			if p.account == login.Account && p.origin == login.Origin {
				p.notify()
			}
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		for id, b := range s.browsers {
			b.mu.Lock()
			if b.githubID == login.Account && (b.phone == remove || b.remembered == remove) {
				if id == login.Browser && b.key == login.Key {
					result = Devices{SignedOut: true}
				}
				b.key = ""
			}
			b.mu.Unlock()
		}
	}
	return result, nil
}

func (l SignIn) AccountID() string { return strconv.FormatInt(l.Account, 10) }
