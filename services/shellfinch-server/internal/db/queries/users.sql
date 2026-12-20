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

-- name: RecordVisit :one
-- Unix milliseconds divided by the length of a UTC day give its day number.
UPDATE users
SET active_days = active_days + CASE
        WHEN last_visit_ms IS NULL OR last_visit_ms / 86400000 < CAST(sqlc.arg(visit_ms) AS INTEGER) / 86400000 THEN 1
        ELSE 0 END,
    last_visit_ms = max(coalesce(last_visit_ms, sqlc.arg(visit_ms)), sqlc.arg(visit_ms))
WHERE github_id = sqlc.arg(github_id)
RETURNING *;

-- name: ListUsers :many
SELECT * FROM users ORDER BY username COLLATE NOCASE, github_id;
