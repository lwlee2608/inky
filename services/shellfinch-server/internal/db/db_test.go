package db

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/lwlee2608/shellfinch/internal/db/sqlc"
)

func TestUpsertUserKeepsOneRowPerGithubID(t *testing.T) {
	ctx := context.Background()

	pool, err := InitDB(ctx, Config{Path: filepath.Join(t.TempDir(), "data", "test.db")})
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()

	if err := RunMigrations(pool); err != nil {
		t.Fatal(err)
	}

	queries := sqlc.New(pool)
	created := time.Now().UTC()
	for i, username := range []string{"old-name", "new-name"} {
		if _, err := queries.UpsertUser(ctx, sqlc.UpsertUserParams{GithubID: 42, Username: username, Now: created.AddDate(0, 0, i)}); err != nil {
			t.Fatal(err)
		}
	}

	user, err := queries.GetUser(ctx, 42)
	if err != nil {
		t.Fatal(err)
	}
	if user.Username != "new-name" {
		t.Errorf("username = %q, want %q", user.Username, "new-name")
	}
	if !user.CreatedAt.Equal(created) || !user.UpdatedAt.Equal(created.AddDate(0, 0, 1)) {
		t.Error("rename should only change the update timestamp")
	}
}
