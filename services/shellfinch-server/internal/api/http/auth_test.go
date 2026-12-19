package http

import (
	"bytes"
	"database/sql"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/lwlee2608/shellfinch/internal/auth"
	"github.com/lwlee2608/shellfinch/internal/db"
	"github.com/lwlee2608/shellfinch/internal/db/sqlc"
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

func testRouter(pool *sql.DB, origin, provider string, now func() time.Time) *gin.Engine {
	github := auth.NewGitHub(auth.Config{WebOrigin: origin, ClientID: "test-client", ClientSecret: "test-secret"})
	github.OAuth.Endpoint.AuthURL = provider + "/authorize"
	github.OAuth.Endpoint.TokenURL = provider + "/token"
	github.UserURL = provider + "/user"
	gin.SetMode(gin.ReleaseMode)
	router := gin.New()
	SetupRoute(router, &Services{Auth: auth.New(github, sqlc.New(pool), now), WebOrigin: origin})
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
	do := func(method, path, from string, cookie *http.Cookie, status int) *http.Response {
		t.Helper()
		r := httptest.NewRequest(method, "/api/v1/auth/"+path, nil)
		if cookie != nil {
			r.AddCookie(cookie)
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
		session := res.Cookies()[1]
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
	session := login()
	do("POST", "logout", "https://foreign.test", session, 403)
	do("GET", "session", "", session, 200)
	do("POST", "logout", origin, session, 204)
	do("GET", "session", "", session, 401)
	session = login()
	now = now.Add(auth.SessionTTL - time.Second)
	do("GET", "session", "", session, 200)
	now = now.Add(time.Second)
	do("GET", "session", "", session, 401)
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
	started, release := make(chan struct{}), make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/token":
			if r.PostFormValue("code") == "pause" {
				close(started)
				<-release
			}
			w.Write([]byte(`{"access_token":"test-token"}`))
		case "/user":
			w.Write([]byte(`{"id":42,"login":"finch"}`))
		}
	}))
	defer provider.Close()
	defer unblock()
	router := testRouter(testDB(t), origin, provider.URL, time.Now)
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
	login := func() *http.Cookie {
		path, browser := begin("normal")
		res := do("GET", path, browser)
		if res.Header.Get("Location") != "/app" || do("GET", "session", res.Cookies()[1]).StatusCode != 200 {
			t.Fatal("fresh login failed")
		}
		rejected(do("GET", path, browser))
		return res.Cookies()[1]
	}
	logout := func(session, browser *http.Cookie) {
		t.Helper()
		if do("POST", "logout", session, browser).StatusCode != 204 || do("GET", "session", session).StatusCode != 401 {
			t.Fatal("logout did not end the current session")
		}
	}

	session := login()
	path, browser := begin("pending", session)
	logout(session, browser)
	rejected(do("GET", path, session, browser))

	session = login()
	path, browser = begin("pause", session)
	result := make(chan *http.Response, 1)
	go func() { result <- do("GET", path, session, browser) }()
	select {
	case <-started:
	case <-time.After(3 * time.Second):
		t.Fatal("exchange did not start")
	}
	rejected(do("GET", strings.Replace(path, "pause", "replay", 1), session, browser))
	logout(session, browser)
	unblock()
	rejected(<-result)
	rejected(do("GET", path, session, browser))

	// The callback may have committed before logout but its response may arrive last.
	session = login()
	path, browser = begin("normal", session)
	late := do("GET", path, session, browser).Cookies()[1]
	logout(session, browser)
	if do("GET", "session", late).StatusCode != 401 {
		t.Fatal("late callback cookie restored the session")
	}
	login()
}
