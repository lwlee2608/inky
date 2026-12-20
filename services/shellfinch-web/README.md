# shellfinch-web

Frontend for Shellfinch, built with Next.js + React + TypeScript. `next build` writes a static export to `out/`, and nginx serves it.

- `/`: prerendered landing page
- `/app`: client-only account view; redirects signed-out users to `/login`
- `/login`: GitHub sign-in
- `/admin`: read-only user list for configured admins

```bash
pnpm install
pnpm dev
```

The Docker image requires `BACKEND_URL`, the origin of the server, such as `http://server:8080`.

## UI components

Use Tailwind CSS v4 and the color tokens in `src/app/globals.css`. The shared shadcn/ui components
live in `src/components/ui`. Add only what the app needs with `pnpm dlx shadcn@latest add <component>`.
Review the diff before you replace a local component. Use Lucide for icons.

## Local GitHub sign-in

1. Register a new GitHub **OAuth App** dedicated to Shellfinch. Do not reuse an app that has requested
   repository permissions: GitHub can include previously granted permissions in the token. Set the homepage
   to `http://localhost:3000` and the authorization callback URL to
   `http://localhost:3000/api/v1/auth/github/callback`. Use the web port, not the Go port.
2. Copy `../shellfinch-server/.env.example` to `../shellfinch-server/.env`. Set `AUTH_CLIENTID` and
   `AUTH_CLIENTSECRET` there only. The server starts without them, but sign-in stays disabled.
3. Run `make -C ../shellfinch-server run` in another terminal. Use `pnpm dev` here, not `next dev`.
   Open `http://localhost:3000` and choose **Open the app**.

The dev proxy forwards `/api` to `127.0.0.1:8080` before Next can log callback URLs. nginx also forwards
`/api` for static builds. If you change the web port, match `PORT`, `AUTH_WEBORIGIN` and the GitHub callback.
Use lowercase for the origin, without a trailing slash or a default port (`:80` for HTTP, `:443` for HTTPS).
Use HTTPS outside localhost. Secure cookies require a browser that treats
localhost as trustworthy, such as Chrome.

The server asks for no repository permissions. It uses the GitHub token once to read the account ID and
username, then discards it. Sign-out, 24 hours or a server restart ends the session. Signing in does not
trust a device or grant terminal access.

## Local admin setup

Set `AUTH_ADMINIDS` in `../shellfinch-server/.env` to a comma-separated list of numeric GitHub
account IDs, for example `AUTH_ADMINIDS=42,99`. Use each GitHub profile's numeric `id`, not the
username. Restart the server after a change.

The server uses the first setting present: `AUTH_ADMINIDS` in `.env`, then `AUTH_ADMINIDS` in the
process environment, then `auth.adminIDs` in `application.yml`. An explicit `AUTH_ADMINIDS=` denies
access to everyone, even if a lower-priority source lists admins. The default is no admins.
The `.env` file is optional. If it exists but cannot be loaded, the server stops at startup.

In `application.yml`, Adder requires `adminIDs` to be a string. Under `auth`, quote the entire value:
`adminIDs: "42"` for one admin or `adminIDs: "42,99"` for two. Adder ignores an unquoted number.

Sign in as a configured admin and open **Admin console** from `/app`. The server checks each list
request. The console shows all accounts, including those with no visits. Times are UTC. A visible
app open or return updates the last visit. Each UTC day counts once per account. GitHub sign-in,
background requests and the console itself do not count. Existing accounts start with no visits.

## Local browser check

With Go, Node, Google Chrome and the web dependencies installed, run this from the web directory in a
clean checkout without web `.env` files:

```bash
make -C ../shellfinch-server test-browser
```

The check runs the dev proxy, server and simulated GitHub on temporary loopback ports. It uses a temporary
SQLite database, a test clock and a fresh Chrome context. It needs no GitHub credentials. It checks reload,
sign-out and a username change without a second registration or a new signup date. It also checks a
Monday evening signup and Tuesday morning return with the same session, admin and non-admin access,
active days, and a change of account or sign-out in another tab.
