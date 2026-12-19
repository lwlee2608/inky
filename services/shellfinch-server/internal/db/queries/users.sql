-- name: GetUser :one
SELECT * FROM users
WHERE github_id = ? LIMIT 1;

-- name: UpsertUser :one
INSERT INTO users (
    github_id, username, created_at, updated_at
) VALUES (
    ?, ?, sqlc.arg(now), sqlc.arg(now)
)
ON CONFLICT (github_id) DO UPDATE
SET username = excluded.username, updated_at = excluded.updated_at
RETURNING *;
