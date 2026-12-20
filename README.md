# Inky

Inky lets you pick up a live Pi session on your phone when you leave your desk. Follow replies, check tool activity, and switch between shared terminals. With approval at the terminal, you can send prompts, answer questions, steer Pi, or stop a run. Pi stays on your computer, so you can return to the same conversation at your desk.

[Project overview and design decisions](docs/overview.md)

## Upgrade from Shellfinch

Stop the old server before you move the database. Inky defaults to `data/inky.db` locally and `/data/inky.db` in Docker.
Set `DB_PATH` to the existing database path to retain accounts and visit history. Keep the same data volume.
Sign in again after the restart.
