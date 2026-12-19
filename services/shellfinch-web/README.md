# shellfinch-web

Frontend for Shellfinch, built with Next.js + React + TypeScript. `next build` writes a static export to `out/`, and nginx serves it.

- `/`: prerendered landing page
- `/app`: client-only app

```bash
pnpm install
pnpm dev
```

The Docker image requires `BACKEND_URL`, the origin of the server, such as `http://server:8080`.
