# Deployment

Inky runs at <https://piinky.dev>.
[Railway](https://railway.com/project/2890557a-6029-44de-8dbe-1699c0215003) deploys it from `main`.
Use Railway MCP to check the live configuration before you make changes.

## Domain

Cloudflare is the registrar, DNS and proxy for `piinky.dev`, in the `bytetwister` account.

- **Web record:** the root `CNAME` points to the Railway target of `inky-web` and is proxied (orange cloud).
- **Verification record:** keep the `_railway-verify` `TXT` record. Railway uses it to confirm ownership.
- **SSL/TLS mode:** keep it at **Full**. Railway does not support Full (Strict) behind the Cloudflare proxy.

## Sign-in address

These values must use the same origin:

- `AUTH_WEBORIGIN` on `inky-server`
- The redirect URI in the Inky GitHub OAuth app: `<origin>/api/v1/auth/github/callback`
- The default origin in `services/inky-pi/src/index.ts`

To change the origin, add the new redirect URI in GitHub first, then set `AUTH_WEBORIGIN`, then release Pi Inky.
Sign-ins and linked phones belong to one origin, so users must sign in and link their phones again.

## Release Pi Inky

1. Update the version in `services/inky-pi/package.json` and add a changelog entry.
2. Merge to `main`.
3. Push the tag `inky-pi-v<version>` from `main`. GitHub Actions publishes the package to npm.
