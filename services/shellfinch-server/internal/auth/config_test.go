package auth

import "testing"

func TestBrowserOrigin(t *testing.T) {
	for _, origin := range []string{"http://localhost", "http://localhost:3000", "https://example.com", "https://example.com:8443", "https://[::1]"} {
		if err := (Config{WebOrigin: origin}).Validate(); err != nil {
			t.Errorf("rejected %s: %v", origin, err)
		}
	}
	for _, origin := range []string{
		"http://localhost:80", "https://example.com:443", "https://Example.com", "https://example.com:",
		"https://example.com:08443", "https://example.com:99999", "https://example.com/", "http://example.com",
		"https://example.com/path", "https://user@example.com", "https://127.1", "https://[0:0::1]",
	} {
		if err := (Config{WebOrigin: origin}).Validate(); err == nil {
			t.Errorf("accepted %s", origin)
		}
	}
}
