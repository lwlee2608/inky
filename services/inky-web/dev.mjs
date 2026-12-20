import { createServer, request } from "node:http";
import next from "next";

// Next logs full URLs on dev requests and rewrite failures. Handle the API
// before Next sees the callback, and never pass session cookies to Next.
const hostname = "localhost";
const port = Number(process.env.PORT || 3000);
const app = next({ dev: true, hostname, port });
await app.prepare();
const handle = app.getRequestHandler();

createServer((req, res) => {
  if (/^\/(api|health)(\/|\?|$)/.test(req.url)) {
    const upstream = request({
      hostname: "127.0.0.1",
      port: Number(process.env.BACKEND_PORT || 8080),
      method: req.method,
      path: req.url,
      headers: req.headers,
    }, (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
    return;
  }
  delete req.headers.cookie;
  return handle(req, res);
}).listen(port, hostname, () => console.log(`Ready on http://${hostname}:${port}`));
