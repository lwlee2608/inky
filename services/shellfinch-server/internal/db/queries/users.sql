-- name: GetUser :one
SELECT * FROM users
WHERE github_id = ? LIMIT 1;

-- name: UpsertUser :one
INSERT INTO users (
    github_id, username
) VALUES (
    ?, ?
)
ON CONFLICT (github_id) DO UPDATE
SET username = excluded.username, updated_at = CURRENT_TIMESTAMP
RETURNING *;
