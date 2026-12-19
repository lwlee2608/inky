package main

import (
	"bytes"
	"log/slog"
	"os"
	"testing"

	"github.com/lwlee2608/shellfinch/internal/auth"
)

func TestAuthConfig(t *testing.T) {
	defaults, err := os.ReadFile("../../application.yml")
	if err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir()) // Never load an operator's .env.
	if err := os.WriteFile("application.yml", defaults, 0600); err != nil {
		t.Fatal(err)
	}
	defer slog.SetDefault(slog.Default())
	t.Setenv("LOG_LEVEL", "debug")
	t.Setenv("AUTH_WEBORIGIN", "http://localhost:3000")
	t.Setenv("AUTH_CLIENTID", "")
	t.Setenv("AUTH_CLIENTSECRET", "")
	t.Setenv("AUTH_ADMINIDS", "")
	if err := os.Unsetenv("AUTH_ADMINIDS"); err != nil {
		t.Fatal(err)
	}
	if err := os.Unsetenv("AUTH_WEBORIGIN"); err != nil {
		t.Fatal(err)
	}
	if err := InitConfig(); err != nil || config.Auth != (auth.Config{WebOrigin: "http://localhost:3000"}) {
		t.Fatal("incorrect auth defaults")
	}

	t.Logf("default auth.adminIDs: %q", config.Auth.AdminIDs)
	withAdmins := bytes.Replace(defaults, []byte(`adminIDs: ""`), []byte(`adminIDs: "42,99"`), 1)
	if err := os.WriteFile("application.yml", withAdmins, 0600); err != nil {
		t.Fatal(err)
	}
	if err := InitConfig(); err != nil || config.Auth.AdminIDs != "42,99" {
		t.Fatal("incorrect auth.adminIDs YAML binding")
	}
	t.Setenv("AUTH_ADMINIDS", "")
	if err := InitConfig(); err != nil || config.Auth.AdminIDs != "" {
		t.Fatal("explicitly empty environment must revoke YAML admins")
	}
	want := auth.Config{WebOrigin: "https://web.test", ClientID: "test-id", ClientSecret: "test-secret", AdminIDs: "42, 12345678901"}
	t.Setenv("AUTH_WEBORIGIN", want.WebOrigin)
	t.Setenv("AUTH_CLIENTID", want.ClientID)
	t.Setenv("AUTH_CLIENTSECRET", want.ClientSecret)
	t.Setenv("AUTH_ADMINIDS", want.AdminIDs)
	file, err := os.CreateTemp(t.TempDir(), "output")
	if err != nil {
		t.Fatal(err)
	}
	stdout := os.Stdout
	os.Stdout = file
	err = InitConfig()
	os.Stdout = stdout
	file.Close()
	if err != nil || config.Auth != want {
		t.Fatal("incorrect auth environment bindings")
	}
	t.Logf("overridden auth.adminIDs: %q", config.Auth.AdminIDs)
	if output, err := os.ReadFile(file.Name()); err != nil || bytes.Contains(output, []byte(want.ClientSecret)) {
		t.Fatal("debug config log must not contain the client secret")
	}
	if err := os.WriteFile(".env", []byte("AUTH_ADMINIDS=\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := InitConfig(); err != nil || config.Auth.AdminIDs != "" {
		t.Fatal("explicitly empty .env must revoke both environment and YAML admins")
	}
}
