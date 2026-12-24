import { createHash } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Socket } from "node:net";

export function local(origin: string) {
  const url = new URL(origin);
  if (origin !== url.origin || !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost"))) {
    throw new Error("Invalid Inky origin");
  }
  const dir = join(homedir(), ".inky");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077) throw new Error("Unsafe Inky directory");
  const id = createHash("sha256").update(origin).digest("hex").slice(0, 16);
  const path = join(dir, `${id}.sock`);
  // Node can silently truncate a Unix socket path outside the private directory.
  if (Buffer.byteLength(path) > 103) throw new Error("Inky socket path too long");
  return { dir, path, lock: join(dir, `${id}.lock`) };
}

export function messages(socket: Socket, receive: (value: Record<string, unknown>) => void) {
  socket.on("error", () => socket.destroy());
  const lines = createInterface({ input: socket });
  lines.on("error", () => socket.destroy());
  lines.on("line", line => {
    try { receive(JSON.parse(line)); }
    catch { socket.destroy(); }
  });
  return (value: unknown) => socket.write(JSON.stringify(value) + "\n");
}
