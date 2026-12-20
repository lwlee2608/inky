package db

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/pressly/goose/v3"

	"github.com/lwlee2608/shellfinch/internal/db/sqlc"
)

func TestVisitsAfterUpgrade(t *testing.T) {
	ctx := t.Context()
	pool, err := InitDB(ctx, Config{Path: filepath.Join(t.TempDir(), "test.db")})
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	goose.SetBaseFS(embedMigrations)
	if err := goose.SetDialect("sqlite3"); err != nil {
		t.Fatal(err)
	}
	if err := goose.UpTo(pool, "migrations", 1); err != nil {
		t.Fatal(err)
	}
	created := time.Date(2026, 1, 5, 21, 0, 0, 0, time.UTC)
	if _, err := pool.Exec(`INSERT INTO users (github_id, username, created_at) VALUES (42, 'original', ?)`, created); err != nil {
		t.Fatal(err)
	}
	if err := RunMigrations(pool); err != nil {
		t.Fatal(err)
	}
	q := sqlc.New(pool)
	user, err := q.GetUser(ctx, 42)
	if err != nil || !user.CreatedAt.Equal(created) || user.ActiveDays != 0 || user.LastVisitMs.Valid {
		t.Fatal("migration must preserve signup and not infer visits")
	}
	midnight := created.Add(3 * time.Hour).UnixMilli()
	results := make(chan error, 12)
	for range cap(results) {
		go func() {
			_, err := q.RecordVisit(ctx, sqlc.RecordVisitParams{GithubID: 42, VisitMs: midnight - 1})
			results <- err
		}()
	}
	for range cap(results) {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	for _, ms := range []int64{midnight, midnight + 500, midnight - 1} {
		if _, err := q.RecordVisit(ctx, sqlc.RecordVisitParams{GithubID: 42, VisitMs: ms}); err != nil {
			t.Fatal(err)
		}
	}
	user, err = q.UpsertUser(ctx, sqlc.UpsertUserParams{GithubID: 42, Username: "renamed", Now: created.AddDate(0, 0, 3)})
	if err != nil || !user.CreatedAt.Equal(created) || user.ActiveDays != 2 || user.LastVisitMs.Int64 != midnight+500 {
		t.Fatal("expected two UTC days and latest visit after delayed request and rename")
	}
}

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
