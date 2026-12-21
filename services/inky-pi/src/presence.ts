import WebSocket from "ws";
import type { profile } from "./profile.ts";
import { remote, type Share } from "./remote.ts";
import type { Phone } from "./control.ts";

type Device = Awaited<ReturnType<typeof profile>>;

export function presence(origin: string, account: string, device: Device, list: () => Share[], links: (phones?: Phone[]) => void) {
  let committed: Set<string> | undefined;
  function refresh() {
    links(committed && device.state.pins.filter(p => p.account === account && committed!.has(p.invitation))
      .map(({ phone, invitation }) => ({ phone, invitation })));
  }
  let stream: ReturnType<typeof remote> | undefined;
  const { computer } = device.state;
  let stopped = false;
  let delay = 1000;
  let retry: NodeJS.Timeout | undefined;
  let current: WebSocket | undefined;
  function connect() {
    if (stopped) return;
    const ws = new WebSocket(new URL("/api/v1/pair/presence", origin), {
      headers: { "X-Inky-Origin": origin }, handshakeTimeout: 5000, perMessageDeflate: false, maxPayload: 1024 * 1024,
    });
    current = ws;
    const watchdog = setTimeout(() => ws.terminate(), 15000);
    ws.on("ping", () => watchdog.refresh());
    ws.on("error", () => ws.terminate());
    ws.once("close", () => {
      stream?.close();
      stream = undefined;
      committed = undefined;
      if (!stopped) refresh();
      clearTimeout(watchdog);
      if (stopped) return;
      retry = setTimeout(connect, delay + Math.random() * 500);
      delay = Math.min(delay * 2, 30000);
    });
    ws.once("message", async data => {
      try {
        const nonce = JSON.parse(data.toString());
        if (typeof nonce !== "string" || !/^[A-Z2-7]{26}$/.test(nonce)) throw new Error();
        const signature = await device.sign(["inky/presence", origin, nonce, account, computer]);
        ws.once("message", data => {
          const status = data.toString().trim();
          if (status === '"online"') {
            delay = 1000;
            stream = remote(origin, account, device, nonce, list, frame => {
              if (ws.bufferedAmount > 512 * 1024) return ws.terminate();
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
            });
            ws.on("message", async data => {
              try {
                if (stopped || current !== ws) return;
                const frame = JSON.parse(data.toString());
                if (Array.isArray(frame.links)) {
                  committed = new Set(frame.links);
                  refresh();
                } else await stream?.receive(frame);
              }
              catch { ws.terminate(); }
            });
          } else {
            if (status === '"denied"' && !stopped) { stopped = true; links([]); }
            ws.terminate();
          }
        });
        ws.send(JSON.stringify({ account, computer, signature, remote: true, links: true }));
      } catch { ws.terminate(); }
    });
  }
  connect();
  return {
    computer, account,
    get denied() { return stopped; },
    check(share: Share, id: unknown) { stream?.check(share, id); },
    update(pins?: Device["state"]["pins"]) {
      if (pins) { device.state.pins = pins; refresh(); }
      stream?.publish();
    },
    stop() { stopped = true; clearTimeout(retry); stream?.close(); current?.terminate(); },
  };
}
