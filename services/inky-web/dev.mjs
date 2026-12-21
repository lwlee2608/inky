import { createServer, request } from "node:http";
import next from "next";

// Next logs full URLs on dev requests and rewrite failures. Handle the API
// before Next sees the callback, and never pass session cookies to Next.
const hostname = "localhost";
const port = Number(process.env.PORT || 3000);
const nextSockets = createServer();
const app = next({ dev: true, hostname, port, httpServer: nextSockets });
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
}).on("upgrade", (req, socket, head) => {
  if (!/^\/api\/v1\/pair\/(computer|phone|presence|remote)$/.test(req.url)) {
    delete req.headers.cookie;
    if (!nextSockets.emit("upgrade", req, socket, head)) socket.destroy();
    return;
  }
  const upstream = request({
    hostname: "127.0.0.1", port: Number(process.env.BACKEND_PORT || 8080),
    path: req.url, headers: req.headers,
  });
  socket.on("error", () => socket.destroy());
  socket.on("close", () => upstream.destroy());
  upstream.on("error", () => socket.destroy());
  upstream.on("response", res => { res.resume(); socket.destroy(); });
  upstream.on("upgrade", (res, peer, data) => {
    peer.on("error", () => socket.destroy());
    peer.on("close", () => socket.destroy());
    socket.on("close", () => peer.destroy());
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${res.headers["sec-websocket-accept"]}\r\n\r\n`);
    socket.write(data);
    peer.write(head);
    socket.pipe(peer).pipe(socket);
  });
  upstream.end();
}).listen(port, hostname, () => console.log(`Ready on http://${hostname}:${port}`));
