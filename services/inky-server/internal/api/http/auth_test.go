package http

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/lwlee2608/inky/internal/auth"
	"github.com/lwlee2608/inky/internal/db"
)

func testDB(t *testing.T) *sql.DB {
	pool, err := db.InitDB(t.Context(), db.Config{Path: filepath.Join(t.TempDir(), "test.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pool.Close() })
	if err := db.RunMigrations(pool); err != nil {
		t.Fatal(err)
	}
	return pool
}

func testRouter(pool *sql.DB, origin, provider string, now func() time.Time, adminIDs ...int64) *gin.Engine {
	return fixtureRouter(pool, origin, provider, now, false, adminIDs...)
}

func fixtureRouter(pool *sql.DB, origin, provider string, now func() time.Time, pairing bool, adminIDs ...int64) *gin.Engine {
	github := auth.NewGitHub(auth.Config{WebOrigin: origin, ClientID: "test-client", ClientSecret: "test-secret"})
	github.OAuth.Endpoint.AuthURL = provider + "/authorize"
	github.OAuth.Endpoint.TokenURL = provider + "/token"
	github.UserURL = provider + "/user"
	gin.SetMode(gin.ReleaseMode)
	router := gin.New()
	SetupRoute(router, &Services{Auth: auth.New(github, pool, now, adminIDs), WebOrigin: origin, Pairing: pairing, Now: now})
	return router
}

func TestAuth(t *testing.T) {
	var logs bytes.Buffer
	defer slog.SetDefault(slog.Default())
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	const origin = "http://localhost:3000"
	pool := testDB(t)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/token":
			if r.PostFormValue("code") != "test-code" {
				http.Error(w, "private-provider-error", 400)
				return
			}
			w.Write([]byte(`{"access_token":"test-token"}`))
		case "/user":
			w.Write([]byte(`{"id":42,"login":"finch"}`))
		}
	}))
	defer provider.Close()
	now := time.Now()
	clock := func() time.Time { return now }
	router := testRouter(pool, origin, provider.URL, clock)
	var binding *http.Cookie
	do := func(method, path, from string, cookie *http.Cookie, status int) *http.Response {
		t.Helper()
		r := httptest.NewRequest(method, "/api/v1/auth/"+path, nil)
		if cookie != nil {
			r.AddCookie(cookie)
			if cookie.Name == "__Host-inky-session" && binding != nil {
				r.AddCookie(binding)
			}
		}
		r.Header.Set("Origin", from)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, r)
		if rec.Code != status || rec.Header().Get("Cache-Control") != "no-store" || rec.Header().Get("Referrer-Policy") != "no-referrer" {
			t.Fatalf("unexpected status %d or unsafe response headers", rec.Code)
		}
		return rec.Result()
	}
	begin := func() (string, *http.Cookie) {
		res := do("GET", "github", "", nil, 303)
		u, err := url.Parse(res.Header.Get("Location"))
		if err != nil || u.Query().Get("scope") != "" || u.Query().Get("state") == "" {
			t.Fatal("invalid authorization redirect")
		}
		return "github/callback?code=test-code&state=" + u.Query().Get("state"), res.Cookies()[0]
	}
	reject := func(path string, cookie *http.Cookie) {
		res := do("GET", path, "", cookie, 303)
		if res.Header.Get("Location") != "/login?error=failed" || len(res.Cookies()) != 0 {
			t.Fatal("invalid callback was not rejected")
		}
	}
	login := func() *http.Cookie {
		path, cookie := begin()
		res := do("GET", path, "", cookie, 303)
		if res.Header.Get("Location") != "/app" {
			t.Fatal("login failed")
		}
		reject(path, cookie)
		if len(res.Cookies()) != 1 || res.Cookies()[0].Name != "__Host-inky-session" {
			t.Fatal("callback must only set the session cookie")
		}
		binding = cookie
		session := res.Cookies()[0]
		for _, c := range []*http.Cookie{cookie, session} {
			if !c.Secure || !c.HttpOnly || c.SameSite != http.SameSiteLaxMode || c.Domain != "" || c.Path != "/" || strings.Contains(logs.String(), c.Value) {
				t.Fatal("unsafe cookie")
			}
		}
		if session.MaxAge != 86400 {
			t.Fatal("wrong session lifetime")
		}
		return session
	}
	path, cookie := begin()
	_, other := begin()
	reject(path, nil)
	reject(path, other)
	reject(path+"wrong", cookie)
	path, cookie = begin()
	reject(path+"&error=access_denied", cookie)
	reject(path, cookie) // Matching state is single-use even on provider denial.
	path, cookie = begin()
	reject(path+"&state=extra", cookie)
	path, cookie = begin()
	now = now.Add(auth.LoginTTL)
	reject(path, cookie)
	path, cookie = begin()
	reject(strings.Replace(path, "test-code", "denied", 1), cookie)
	reject(path, cookie)
	var count int
	if err := pool.QueryRow("SELECT count(*) FROM users").Scan(&count); err != nil || count != 0 {
		t.Fatal("failed callback registered an account")
	}
	list := func(session *http.Cookie, status int) {
		t.Helper()
		r := httptest.NewRequest("GET", "/api/v1/admin/users", nil)
		r.AddCookie(binding)
		r.AddCookie(session)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, r)
		if rec.Code != status || rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("unexpected list status %d or cache policy", rec.Code)
		}
		if status != 200 {
			if rec.Body.Len() != 0 {
				t.Fatal("denial returned data")
			}
			return
		}
		var rows []map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil || len(rows) != 1 || len(rows[0]) != 4 ||
			rows[0]["username"] != "finch" || rows[0]["lastVisit"] != nil || rows[0]["activeDays"] != float64(0) {
			t.Fatal("expected one registered user with no visits")
		}
	}
	session := login()
	list(session, 403) // No configured admins.
	do("POST", "logout", "https://foreign.test", session, 403)
	do("GET", "session", "", session, 200)
	do("POST", "logout", origin, session, 204)
	do("GET", "session", "", session, 401)
	router = testRouter(pool, origin, provider.URL, clock, 42)
	session = login()
	do("POST", "visit", "https://foreign.test", session, 403)
	do("POST", "visit", origin, nil, 401)
	now = now.Add(auth.SessionTTL - time.Second)
	do("GET", "session", "", session, 200)
	list(session, 200)
	list(session, 200)
	now = now.Add(time.Second)
	do("GET", "session", "", session, 401)
	do("POST", "visit", origin, session, 401)
	list(session, 401)
	session = login()
	list(session, 200)
	do("POST", "logout", origin, session, 204)
	list(session, 401)
	session = login()
	router = testRouter(pool, origin, provider.URL, clock)
	do("GET", "session", "", session, 401)
	for _, secret := range []string{"test-code", "test-secret", "test-token", "private-provider-error", "state=", session.Value} {
		if strings.Contains(logs.String(), secret) {
			t.Fatal("sensitive value in server logs")
		}
	}
}

func TestLogoutOverlappingLogin(t *testing.T) {
	const origin = "https://example.com"
	started := make(chan chan struct{}, 1)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/token":
			if r.PostFormValue("code") == "pause" {
				release := make(chan struct{})
				started <- release
				select {
				case <-release:
				case <-r.Context().Done():
					return
				}
			}
			w.Write([]byte(`{"access_token":"test-token"}`))
		case "/user":
			w.Write([]byte(`{"id":42,"login":"finch"}`))
		}
	}))
	defer provider.Close()
	now := time.Now()
	pool := testDB(t)
	router := testRouter(pool, origin, provider.URL, func() time.Time { return now })
	do := func(method, path string, cookies ...*http.Cookie) *http.Response {
		r := httptest.NewRequest(method, "/api/v1/auth/"+path, nil)
		r.Header.Set("Origin", origin)
		for _, c := range cookies {
			r.AddCookie(c)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, r)
		return rec.Result()
	}
	begin := func(code string, cookies ...*http.Cookie) (string, *http.Cookie) {
		res := do("GET", "github", cookies...)
		u, err := res.Location()
		if err != nil {
			t.Fatal("missing login redirect")
		}
		return "github/callback?code=" + code + "&state=" + u.Query().Get("state"), res.Cookies()[0]
	}
	rejected := func(res *http.Response) {
		t.Helper()
		if res.Header.Get("Location") != "/login?error=failed" || len(res.Cookies()) != 0 {
			t.Fatal("canceled or replayed callback changed browser cookies")
		}
	}
	logout := func(cookies ...*http.Cookie) {
		t.Helper()
		if do("POST", "logout", cookies...).StatusCode != 204 || do("GET", "session", cookies...).StatusCode != 401 {
			t.Fatal("logout did not end the current session")
		}
	}

	oldPath, oldCookie := begin("old")
	newPath, newCookie := begin("new", oldCookie)
	rejected(do("GET", oldPath, oldCookie))
	rejected(do("GET", oldPath, newCookie))
	rejected(do("GET", newPath+"&state=ambiguous", newCookie))
	res := do("GET", newPath, newCookie)
	if res.Header.Get("Location") != "/app" {
		t.Fatal("stale state consumed the newer login")
	}
	rejected(do("GET", newPath, newCookie))

	// Starting a new attempt must not sign out a delivered session.
	delivered := res.Cookies()[0]
	starts := make(chan *http.Response, 2)
	for range 2 {
		go func() { starts <- do("GET", "github", delivered, newCookie) }()
	}
	for range 2 {
		start := <-starts
		if start.Header.Get("Location") != "/app" || len(start.Cookies()) != 0 {
			t.Error("overlapping start created another login for an active session")
		}
	}
	if do("GET", "session", delivered, newCookie).StatusCode != 200 {
		t.Fatal("retry revoked an established session")
	}
	// Two first-ever requests may have no shared cookie. A session from one
	// must never authenticate under the other browser binding.
	_, original := begin("original")
	if do("GET", "session", delivered, original).StatusCode != 401 || do("GET", "session", delivered).StatusCode != 401 {
		t.Fatal("a session escaped its browser binding")
	}
	logout(delivered, newCookie)

	first, firstCookie := begin("first", original)
	second, secondCookie := begin("second", original)
	if firstCookie.Value != secondCookie.Value {
		t.Error("same original cookies forked the browser into two owners")
	}
	logout(secondCookie)
	rejected(do("GET", first, firstCookie))
	rejected(do("GET", second, secondCookie))

	for _, replace := range []bool{false, true} {
		_, prior := begin("original")
		path, browser := begin("pause", prior)
		result := make(chan *http.Response, 1)
		go func() { result <- do("GET", path, browser) }()
		var release chan struct{}
		select {
		case release = <-started:
		case <-time.After(3 * time.Second):
			t.Fatal("exchange did not start")
		}
		rejected(do("GET", strings.Replace(path, "pause", "replay", 1), browser))
		if replace {
			newPath, newCookie := begin("new", prior) // Same cookies as the paused start.
			logout(newCookie)
			rejected(do("GET", newPath, newCookie))
		} else {
			logout(browser)
		}
		close(release)
		rejected(<-result)
		rejected(do("GET", path, browser))
	}

	// A committed callback can arrive after another sign-in starts or logout finishes.
	for _, replace := range []bool{false, true} {
		path, browser := begin("normal")
		late := do("GET", path, browser).Cookies()[0]
		if browser.MaxAge < late.MaxAge+int(auth.LoginTTL.Seconds()) {
			t.Fatal("browser may lose its revocation handle before the session expires")
		}
		now = now.Add(auth.LoginTTL)
		begin("unrelated") // Trigger cleanup before delivering the delayed response.
		if replace {
			path, browser = begin("replacement", browser)
			if do("GET", "session", late, browser).StatusCode != 401 {
				t.Fatal("superseded callback remained valid")
			}
		}
		logout(browser)
		rejected(do("GET", path, browser))
		if do("GET", "session", late, browser).StatusCode != 401 {
			t.Errorf("late callback restored the session (replacement=%t)", replace)
		}
	}

	// Hold the only DB connection until the callback is waiting for its write.
	pool.SetMaxOpenConns(1)
	for _, cancel := range []string{"logout", "replace", "expiry"} {
		if _, err := pool.Exec("DELETE FROM users"); err != nil {
			t.Fatal(err)
		}
		if cancel != "logout" {
			if _, err := pool.Exec("INSERT INTO users (github_id, username) VALUES (42, 'original')"); err != nil {
				t.Fatal(err)
			}
		}
		conn, err := pool.Conn(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		waits := pool.Stats().WaitCount
		path, browser := begin("normal")
		result := make(chan *http.Response, 1)
		go func() { result <- do("GET", path, browser) }()
		deadline := time.Now().Add(3 * time.Second)
		for pool.Stats().WaitCount == waits {
			if time.Now().After(deadline) {
				conn.Close()
				t.Fatal("callback never reached SQLite")
			}
			runtime.Gosched()
		}
		begin("unrelated")
		switch cancel {
		case "logout":
			logout(browser)
		case "replace":
			begin("replacement", browser)
		case "expiry":
			now = now.Add(auth.LoginTTL)
		}
		conn.Close()
		rejected(<-result)
		var count int
		if err := pool.QueryRow("SELECT count(*) FROM users WHERE username = 'finch'").Scan(&count); err != nil || count != 0 {
			t.Fatalf("%s during registration committed a user change", cancel)
		}
	}
	path, browser := begin("normal")
	if do("GET", path, browser).Header.Get("Location") != "/app" {
		t.Fatal("fresh login failed after cancellation")
	}
}
