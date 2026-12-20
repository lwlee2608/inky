package http

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestScanAdmission(t *testing.T) {
	const origin = "http://localhost:3000"
	router := fixtureRouter(testDB(t), origin, "", time.Now, false)
	request := func(role, from string) int {
		r := httptest.NewRequest("GET", "/api/v1/pair/"+role, nil)
		r.Header.Set("Origin", from)
		r.Header.Set("X-Inky-Origin", origin)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w.Code
	}
	if request("phone", origin) != 404 || request("computer", "") != 404 || request("presence", "") != 404 || request("remote", origin) != 404 {
		t.Fatal("pairing routes must be absent by default")
	}
	router = fixtureRouter(testDB(t), origin, "", time.Now, true)
	if request("phone", "https://other.test") != 403 || request("phone", origin) != 401 || request("computer", origin) != 403 || request("presence", origin) != 403 {
		t.Fatal("expected exact browser origin, phone login and native-only computer socket")
	}
	if request("remote", "https://other.test") != 403 || request("remote", origin) != 401 {
		t.Fatal("remote requires exact browser origin and a live login")
	}
	for range 64 {
		if request("computer", "") == 429 {
			return
		}
	}
	t.Fatal("anonymous requests not limited")
}
