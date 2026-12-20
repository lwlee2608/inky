-- +goose Up
CREATE TABLE devices (
    public TEXT PRIMARY KEY NOT NULL,
    origin TEXT NOT NULL,
    github_id INTEGER NOT NULL REFERENCES users(github_id),
    kind TEXT NOT NULL CHECK (kind IN ('phone', 'computer')),
    first_invite TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX device_names ON devices(origin, github_id, kind, substr(public, 3, 8));
CREATE TABLE phone_browsers (
    marker TEXT NOT NULL,
    origin TEXT NOT NULL,
    github_id INTEGER NOT NULL,
    phone TEXT NOT NULL REFERENCES devices(public),
    PRIMARY KEY (marker, origin, github_id)
);
CREATE TABLE links (
    computer TEXT NOT NULL REFERENCES devices(public),
    phone TEXT NOT NULL REFERENCES devices(public),
    invitation TEXT NOT NULL UNIQUE,
    signature TEXT NOT NULL,
    forgotten INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (computer, phone)
);

-- +goose Down
DROP TABLE links;
DROP TABLE phone_browsers;
DROP TABLE devices;
