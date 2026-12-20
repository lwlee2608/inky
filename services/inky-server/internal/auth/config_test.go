package auth

import "testing"

func TestAdminGitHubIDs(t *testing.T) {
	if ids, err := (Config{}).AdminGitHubIDs(); err != nil || len(ids) != 0 {
		t.Fatal("everyone must be denied by default")
	}
	ids, err := (Config{AdminIDs: "42, 12345678901"}).AdminGitHubIDs()
	if err != nil || len(ids) != 2 || ids[0] != 42 || ids[1] != 12345678901 {
		t.Fatal("expected both numeric IDs")
	}
	for _, input := range []string{"0", "-1", "42,finch", "42,", "1.5", "9999999999999999999999"} {
		if ids, err := (Config{AdminIDs: input}).AdminGitHubIDs(); err == nil || len(ids) != 0 {
			t.Errorf("accepted invalid admin list %q", input)
		}
	}
}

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
