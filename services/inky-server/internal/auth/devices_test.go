package auth

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/lwlee2608/inky/internal/db"
)

func deviceService(t *testing.T) *Service {
	ctx := t.Context()
	pool, err := db.InitDB(ctx, db.Config{Path: filepath.Join(t.TempDir(), "devices.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pool.Close() })
	if err = db.RunMigrations(pool); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(`INSERT INTO users(github_id,username) VALUES(42,'A'),(43,'B')`); err != nil {
		t.Fatal(err)
	}
	return New(GitHub{}, pool, time.Now, nil)
}

func TestRemoteReaderLifetime(t *testing.T) {
	for _, event := range []string{"logout", "expiry", "forget", "replace link", "replace helper", "remove phone", "remove computer"} {
		t.Run(event, func(t *testing.T) {
			s := deviceService(t)
			ctx := t.Context()
			now := time.Now()
			s.now = func() time.Time { return now }
			login := SignIn{Browser: "browser", Account: 42, Key: "session", View: "view", Origin: "https://inky.test"}
			s.browsers[login.Browser] = &browser{key: login.Key, viewID: login.View, githubID: login.Account,
				expires: now.Add(SessionTTL), sessionWallEnd: now.UTC().Add(SessionTTL)}
			link := Link{Computer: "computer", Phone: "phone", Invitation: "first"}
			live := func() bool { return true }
			if err := s.Link(ctx, login, link, "", live); err != nil {
				t.Fatal(err)
			}
			leave, err := s.ConnectRemote(ctx, login.Origin, link.Computer, login.Account, func() {}, "connection")
			if err != nil {
				t.Fatal(err)
			}
			defer leave()
			changes := s.WatchLinks(link.Computer, "connection")
			checkLinks := func(want string) {
				t.Helper()
				select {
				case <-changes:
				default:
					t.Fatal("helper not notified of committed links")
				}
				ids, err := s.Invitations(ctx, link.Computer)
				if err != nil || want == "" && len(ids) != 0 || want != "" && (len(ids) != 1 || ids[0] != want) {
					t.Fatal("unexpected committed links", ids, err)
				}
			}
			checkLinks(link.Invitation)
			for _, field := range []string{"origin", "account", "view", "phone", "invitation"} {
				l, pair := login, link
				switch field {
				case "origin":
					l.Origin = "https://other.test"
				case "account":
					l.Account++
				case "view":
					l.View = "prior"
				case "phone":
					pair.Phone = "other"
				case "invitation":
					pair.Invitation = "pending"
				}
				if _, err = s.Follow(ctx, l, pair); err == nil {
					t.Fatal("accepted wrong", field)
				}
			}
			r, err := s.Follow(ctx, login, link)
			if err != nil || !s.Live(r) || r.Remote != "connection" {
				t.Fatal("reader denied", err)
			}
			defer s.Leave(r)
			switch event {
			case "logout":
				s.SignOut(login.Browser, login.Key, login.View)
			case "expiry":
				now = now.Add(SessionTTL)
			case "forget":
				_, err = s.Computer(ctx, login.Origin, link.Computer, link.Invitation)
			case "replace link":
				replacement := link
				replacement.Invitation = "second"
				err = s.Link(ctx, login, replacement, "first:0", live)
			case "replace helper":
				_, err = s.Connect(ctx, login.Origin, link.Computer, login.Account, func() {})
			case "remove phone":
				_, err = s.Devices(ctx, login, link.Phone, link.Phone)
			case "remove computer":
				_, err = s.Devices(ctx, login, link.Phone, link.Computer)
			}
			if err != nil || s.Live(r) {
				t.Fatal("old stream survived", err)
			}
			switch event {
			case "replace link":
				checkLinks("second")
			case "forget", "remove phone":
				checkLinks("")
			case "logout", "expiry":
				select {
				case <-changes:
					t.Fatal("sign-out changed approval")
				default:
				}
			}
			if _, err = s.Follow(ctx, login, link); err == nil {
				t.Fatal("reopened stale reader")
			}
		})
	}
}

func TestPairCommitAndRevocation(t *testing.T) {
	ctx := t.Context()
	s := deviceService(t)
	login := func(id string, account int64) SignIn {
		s.browsers[id] = &browser{key: id, viewID: id, githubID: account,
			expires: time.Now().Add(SessionTTL), sessionWallEnd: time.Now().Add(SessionTTL)}
		return SignIn{Browser: id, Key: id, View: id, Account: account, Origin: "https://inky.test"}
	}
	a, b, spare := login("one", 42), login("two", 43), login("three", 42)
	link := Link{Computer: "computer", Phone: "phone", Invitation: "first"}
	live := func() bool { return true }
	if err := s.Link(ctx, a, link, "", func() bool { return false }); !errors.Is(err, ErrDevice) {
		t.Fatal("expired during commit")
	}
	if got, err := s.Devices(ctx, a, "", ""); err != nil || len(got.Devices) != 0 {
		t.Fatal("expired request left partial devices")
	}
	if err := s.Link(ctx, a, link, "", live); err != nil {
		t.Fatal(err)
	}
	if err := s.Link(ctx, b, Link{Computer: link.Computer, Phone: "other", Invitation: "second"}, "", live); !errors.Is(err, ErrDevice) {
		t.Fatal("cross-account relink")
	}
	v, err := s.Version(ctx, link.Computer, link.Phone)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Computer(ctx, a.Origin, "other", link.Invitation); err == nil {
		t.Fatal("unrelated computer forgot link")
	}
	if _, err = s.Computer(ctx, a.Origin, link.Computer, link.Invitation); err != nil {
		t.Fatal(err)
	}
	link.Invitation = "retry"
	if err := s.Link(ctx, a, link, v, live); !errors.Is(err, ErrDevice) {
		t.Fatal("in-flight approval restored forgotten link")
	}
	v, err = s.Version(ctx, link.Computer, link.Phone)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Link(ctx, a, link, v, live); err != nil {
		t.Fatal(err)
	}
	changed := login("changed", 42)
	if _, err := s.Devices(ctx, changed, "original", ""); err != nil {
		t.Fatal(err)
	}
	stale := changed
	stale.Key = "stale"
	if _, err := s.Devices(ctx, stale, "replacement", ""); !errors.Is(err, ErrSignedOut) || s.View(changed.Browser, changed.Key, 42) == "" {
		t.Fatal("a stale request signed out a newer session")
	}
	if err := s.Link(ctx, changed, Link{Phone: "replacement", Computer: "another", Invitation: "new"}, "", live); !errors.Is(err, ErrPhoneChanged) {
		t.Fatal("new pairing accepted a changed key without a fresh login")
	}
	if got, err := s.Devices(ctx, spare, "", ""); err != nil || len(got.Links) != 1 || len(got.Devices) != 2 || s.View(changed.Browser, changed.Key, 42) != "" {
		t.Fatal("changed key kept a session or left a partial link")
	}
	another := login("four", 42)
	if _, err = s.Devices(ctx, another, link.Phone, ""); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Devices(ctx, spare, "", link.Phone); err != nil {
		t.Fatal(err)
	}
	for _, l := range []SignIn{a, another} {
		if s.View(l.Browser, l.Key, l.Account) != "" {
			t.Fatal("revoked phone kept a session")
		}
	}
	if s.View(spare.Browser, spare.Key, spare.Account) == "" {
		t.Fatal("unrelated browser signed out")
	}
	v, err = s.Version(ctx, link.Computer, link.Phone)
	if err != nil {
		t.Fatal(err)
	}
	link.Invitation = "fresh"
	if err := s.Link(ctx, spare, link, v, live); !errors.Is(err, ErrDevice) {
		t.Fatal("revoked credential returned")
	}
	for _, key := range []string{link.Phone, "unknown"} {
		if _, err := s.Connect(ctx, a.Origin, key, 42, func() {}); !errors.Is(err, ErrDevice) {
			t.Fatal("non-computer connected")
		}
	}
	if _, err := s.Connect(ctx, a.Origin, link.Computer, 43, func() {}); !errors.Is(err, ErrDevice) {
		t.Fatal("wrong account connected")
	}
	first, stopFirst := context.WithCancel(ctx)
	defer stopFirst()
	leave, err := s.Connect(ctx, a.Origin, link.Computer, 42, stopFirst)
	if err != nil {
		t.Fatal(err)
	}
	second, stopSecond := context.WithCancel(ctx)
	defer stopSecond()
	if _, err := s.Connect(ctx, a.Origin, link.Computer, 42, stopSecond); err != nil || first.Err() == nil {
		t.Fatal("replacement did not stop the old connection")
	}
	leave()
	if got, err := s.Online(spare); err != nil || len(got) != 1 || got[0] != link.Computer || second.Err() != nil {
		t.Fatal("old connection cleanup removed its replacement")
	}
	if got, err := s.Online(b); err != nil || len(got) != 0 {
		t.Fatal("cross-account presence")
	}
	if _, err := s.Online(a); !errors.Is(err, ErrSignedOut) {
		t.Fatal("revoked phone saw presence")
	}
	if _, err = s.Devices(ctx, spare, "", link.Computer); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Connect(ctx, a.Origin, link.Computer, 42, func() {}); !errors.Is(err, ErrDevice) || second.Err() == nil {
		t.Fatal("revoked computer stayed connected or reconnected")
	}
	receipt, err := s.Computer(ctx, a.Origin, link.Computer, "")
	if err != nil || !receipt.Revoked || receipt.Account != "42" || receipt.FirstInvite != "first" || len(receipt.Links) != 0 {
		t.Fatal("revocation lost the original account receipt or leaked active links")
	}
}
