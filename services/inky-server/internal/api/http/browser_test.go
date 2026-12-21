//go:build browser

package http

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lwlee2608/inky/internal/db/sqlc"
	"golang.org/x/oauth2"
)

// Keep the simulated provider and clock out of the application binary.
func TestSignInBrowser(t *testing.T) { browserCheck(t, "sign-in") }
func TestScanBrowser(t *testing.T)   { browserCheck(t, "scan") }
func TestRemoteBrowser(t *testing.T) { browserCheck(t, "remote") }

// Own the detached server outside Node: CommandContext can kill the runner
// without running its finally block. Keep the Unix socket path short on macOS.
func piHome(t *testing.T) string {
	home, err := os.MkdirTemp("/tmp", "inky-scan-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		socket := filepath.Join(home, "tmux")
		if _, err := os.Stat(socket); err == nil {
			cmd := exec.CommandContext(ctx, "tmux", "-f", "/dev/null", "-S", socket, "kill-server")
			cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + home}
			if err := cmd.Run(); err != nil {
				t.Errorf("stop fixture tmux: %v", err)
			}
		}
		if err := os.RemoveAll(home); err != nil {
			t.Error(err)
		}
	})
	return home
}

func browserCheck(t *testing.T, script string) {
	pool := testDB(t)
	listener, err := net.Listen("tcp", "localhost:0")
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	listener.Close()
	origin := "http://localhost:" + port
	callback := origin + "/api/v1/auth/github/callback"

	var mu sync.Mutex
	first := time.Date(2026, 1, 5, 21, 0, 0, 0, time.UTC)
	now := first
	clock := func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}
	githubID, username := 42, "before-rename"
	var challenge string
	var app http.Handler
	var serving sync.RWMutex
	connections, disconnect := context.WithCancel(t.Context())
	defer func() { disconnect() }()
	var offline bool
	var attempts, active atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch r.URL.Path {
		case "/authorize":
			q := r.URL.Query()
			if q.Get("client_id") != "test-client" || q.Get("redirect_uri") != callback || q.Get("scope") != "" || q.Get("code_challenge_method") != "S256" {
				t.Error("invalid authorization request")
				w.WriteHeader(400)
				return
			}
			challenge = q.Get("code_challenge")
			http.Redirect(w, r, callback+"?code=fixture-code&state="+url.QueryEscape(q.Get("state")), 302)
		case "/token":
			if r.Method != "POST" || r.PostFormValue("client_secret") != "test-secret" || r.PostFormValue("code") != "fixture-code" ||
				r.PostFormValue("redirect_uri") != callback || oauth2.S256ChallengeFromVerifier(r.PostFormValue("code_verifier")) != challenge {
				t.Error("invalid code exchange")
				w.WriteHeader(400)
				return
			}
			challenge = ""
			w.Header().Set("Content-Type", "application/x-www-form-urlencoded")
			w.Write([]byte("access_token=fixture-token&token_type=bearer"))
		case "/user":
			if r.Header.Get("Authorization") != "Bearer fixture-token" {
				t.Error("missing token")
				w.WriteHeader(401)
				return
			}
			json.NewEncoder(w).Encode(map[string]any{"id": githubID, "login": username})
		case "/last-second":
			now = first.Add(24*time.Hour - time.Second)
			w.WriteHeader(204)
		case "/session-end":
			now = first.Add(24 * time.Hour)
			w.WriteHeader(204)
		case "/late":
			now = now.Add(118 * time.Second)
			w.WriteHeader(204)
		case "/expire":
			now = now.Add(2 * time.Minute)
			w.WriteHeader(204)
		case "/tuesday":
			u, err := sqlc.New(pool).GetUser(r.Context(), 42)
			if err != nil || u.ActiveDays != 1 || !u.LastVisitMs.Valid || u.LastVisitMs.Int64 != first.UnixMilli() {
				t.Error("expected exactly one active day after Monday visits")
			}
			now = first.Add(12 * time.Hour)
			w.WriteHeader(204)
		case "/restart", "/interrupt", "/restore":
			serving.Lock()
			disconnect()
			connections, disconnect = context.WithCancel(t.Context())
			offline = r.URL.Path == "/interrupt"
			if r.URL.Path == "/restart" {
				app = fixtureRouter(pool, origin, "http://"+r.Host, clock, true, 99)
			}
			serving.Unlock()
			w.WriteHeader(204)
		case "/connections":
			json.NewEncoder(w).Encode(map[string]int32{"attempts": attempts.Load(), "active": active.Load()})
		case "/admin":
			githubID, username = 99, "operator"
			w.WriteHeader(204)
		case "/later":
			now = first.Add(13 * time.Hour)
			w.WriteHeader(204)
		case "/fail-visits":
			_, err := pool.ExecContext(r.Context(), `CREATE TRIGGER fail_visits BEFORE UPDATE OF last_visit_ms ON users
				BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END`)
			if err != nil {
				t.Error(err)
				w.WriteHeader(500)
				return
			}
			w.WriteHeader(204)
		case "/rename":
			githubID, username = 42, "after-rename"
			w.WriteHeader(204)
		default:
			w.WriteHeader(404)
		}
	}))
	defer provider.Close()
	pairing := script == "scan" || script == "remote"
	app = fixtureRouter(pool, origin, provider.URL, clock, pairing, 99)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		serving.RLock()
		current, live, blocked := app, connections, offline
		serving.RUnlock()
		if r.URL.Path == "/api/v1/pair/presence" && r.Method == "GET" {
			attempts.Add(1)
			if blocked {
				w.WriteHeader(503)
				return
			}
			active.Add(1)
			defer active.Add(-1)
			ctx, cancel := context.WithCancel(r.Context())
			defer cancel()
			defer context.AfterFunc(live, cancel)()
			r = r.WithContext(ctx)
		}
		current.ServeHTTP(w, r)
	}))
	defer backend.Close()
	_, backendPort, _ := net.SplitHostPort(backend.Listener.Addr().String())

	limit := 70 * time.Second
	if script == "remote" {
		limit = 230 * time.Second
	} else if pairing {
		limit = 115 * time.Second
	}
	ctx, cancel := context.WithTimeout(t.Context(), limit)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", "test/"+script+".mjs", port, backendPort, provider.URL)
	cmd.Dir = "../../../../inky-web"
	if matches, err := filepath.Glob(filepath.Join(cmd.Dir, ".env*")); err != nil || len(matches) != 0 {
		t.Fatal("run this check in a clean web checkout without .env files")
	}
	cmd.Env = []string{"PATH=" + os.Getenv("PATH"), "HOME=" + t.TempDir(), "NEXT_TELEMETRY_DISABLED=1"}
	if pairing {
		cmd.Env = append(cmd.Env, "INKY_TEST_HOME="+piHome(t), "CASE="+os.Getenv("CASE"))
	}
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
	if pairing {
		return
	}
	var count int
	if err := pool.QueryRow("SELECT count(*) FROM users").Scan(&count); err != nil || count != 2 {
		t.Fatal("expected exactly two registered accounts")
	}
	user, err := sqlc.New(pool).GetUser(t.Context(), 42)
	if err != nil || user.Username != "after-rename" || !user.CreatedAt.Equal(first) || !user.UpdatedAt.Equal(clock()) || user.ActiveDays != 2 {
		t.Fatal("rename must preserve signup time")
	}
	t.Log("one row for @after-rename, original signup 2026-01-05 21:00 UTC and two active days")
}
