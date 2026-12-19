-- +goose Up
ALTER TABLE users ADD COLUMN last_visit_ms INTEGER;
ALTER TABLE users ADD COLUMN active_days INTEGER NOT NULL DEFAULT 0;

-- +goose Down
ALTER TABLE users DROP COLUMN active_days;
ALTER TABLE users DROP COLUMN last_visit_ms;
