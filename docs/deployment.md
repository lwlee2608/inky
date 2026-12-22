# Deployment

Inky runs at <https://piinky.dev>.
[Railway](https://railway.com/project/2890557a-6029-44de-8dbe-1699c0215003) deploys it from `main`.
Use Railway MCP to check the live configuration before you make changes.

## Domain

Cloudflare is the registrar, DNS and proxy for `piinky.dev`, in the `bytetwister` account.

- **Web record:** the root `CNAME` points to the Railway target of `inky-web` and is proxied (orange cloud).
- **Verification record:** keep the `_railway-verify` `TXT` record. Railway uses it to confirm ownership.
- **SSL/TLS mode:** keep it at **Full**. Railway does not support Full (Strict) behind the Cloudflare proxy.
