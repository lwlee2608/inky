import { createConnection, type Socket } from "node:net";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { messages } from "./local.ts";
import QRCode from "qrcode";

// Two modules per cell, with a four-module white border even on a dark terminal.
function renderQR(text: string) {
  const { size, data } = QRCode.create(text, { errorCorrectionLevel: "L" }).modules;
  const pixel = (x: number, y: number) => x < 0 || y < 0 || x >= size || y >= size ? 0 : data[y * size + x];
  const rows: string[] = [];
  for (let y = -5; y < size + 4; y += 2) {
    let line = "";
    for (let x = -4; x < size + 4; x++) line += " ▀▄█"[pixel(x, y) + 2 * pixel(x, y + 1)];
    rows.push(`\x1b[30;107m${line}\x1b[0m`);
  }
  return rows;
}

type Page = {
  title: string;
  details?: string[];
  qr?: string[];
  prompt?: string;
  tone?: "success" | "warning";
  submit?: "approve" | number;
  finished?: boolean;
  offerShare?: boolean;
};

export function deviceDialog(ctx: ExtensionCommandContext, active: { origin: string; path: string; ready: boolean },
    forget: boolean, sharing: () => boolean, verified: (invitation: string, phone: string) => boolean,
    onClose: (close?: () => void) => void) {
  const { origin, path } = active;
  return ctx.ui.custom<"share" | undefined>((tui, theme, kb, done) => {
    const key = (name: "confirm" | "cancel" | "up" | "down") => {
      const id = kb.getKeys(`tui.select.${name}`)[0];
      return id === "escape" ? "Esc" : id === "up" ? "↑" : id === "down" ? "↓" : id === "enter" ? "Enter" : id;
    };
    const enter = key("confirm"), esc = key("cancel");
    let page: Page = { title: forget ? "Checking linked phones…" : "Preparing QR code…" };
    let closed = false, visible = false;
    let client: Socket | undefined;
    let send: ReturnType<typeof messages> | undefined;
    let phones: string[] = [];
    let index = 0;
    let phoneID = "", invitation = "";
    let pending: NodeJS.Timeout | undefined;
    const deadline = performance.now() + 8000;
    const wait = setInterval(() => {
      if (!active.ready && performance.now() < deadline) return;
      clearInterval(wait);
      if (!active.ready) return show({ title: "Inky Bridge unavailable", tone: "warning", finished: true,
        details: ["Check INKY_ORIGIN and restart Pi."] });
      client = createConnection(path);
      send = messages(client, receive);
      client.once("connect", () => send?.({ origin, role: "command", forget }));
      client.once("close", () => {
        phones = [];
        if (!page.finished) show({ title: forget ? "Could not confirm phone removal" : "Scan ended", tone: "warning",
          details: ["Check Account devices on your phone. Reopen /inky to retry."], finished: true });
      });
    }, 50);
    function close(next?: "share") {
      if (closed) return;
      closed = true;
      onClose(undefined);
      clearInterval(pending);
      clearInterval(wait);
      client?.destroy();
      done(next);
    }
    onClose(() => close());
    function show(next: Page) {
      if (closed) return;
      visible = false;
      page = next;
      tui.requestRender();
    }
    function continueToShare() {
      if (verified(invitation, phoneID)) return close("share");
      show({ title: "Phone linked", details: ["Waiting for the phone list…"], finished: true });
      const until = performance.now() + 5000;
      pending = setInterval(() => {
        if (verified(invitation, phoneID)) return close("share");
        if (performance.now() < until) return;
        clearInterval(pending);
        pending = undefined;
        show({ title: "Phone linked, but not ready for control", finished: true,
          details: ["Reopen /inky to retry or share read-only."] });
      }, 100);
    }
    function choose() {
      show({ title: `Forget a phone · ${index + 1} of ${phones.length}`,
        details: [`Phone ${phones[index]}`, 'Match the ID under “This browser” on your phone.'],
        prompt: `${key("up")}${key("down")} choose phone   ${enter} to review` });
    }
    function receive(message: Record<string, unknown>) {
      const { qr, username, account, computer, phone, digits, confirm, result } = message;
      if (typeof result === "string") {
        // A bridge from an earlier Pi session may still send the old link message.
        if (result.startsWith("Phone linked")) {
          invitation = typeof message.invitation === "string" ? message.invitation : "";
          const shared = sharing();
          show({ title: "Phone linked", tone: "success", finished: true, offerShare: !shared,
            details: [shared ? "On your phone: Account devices → Shared terminals" : "This terminal is still private."],
            prompt: shared ? undefined : `Press ${enter} to choose how to share this terminal` });
        } else show({ title: result, finished: true });
      } else if (Array.isArray(message.phones)) {
        phones = message.phones;
        choose();
      } else if (typeof qr === "string") {
        show({ title: "1/3 · On your phone, tap Scan QR code", details: [origin], qr: renderQR(qr) });
      } else {
        if (typeof phone === "string") phoneID = phone;
        show({ title: confirm ? "3/3 · Confirm here in Pi" : "2/3 · Compare with your phone",
          details: [`@${username} (#${account})`, `Computer ${computer} • Phone ${phone}`, `Code: ${digits}`],
          prompt: confirm ? `If all details match, press ${enter} to link this phone`
            : 'If all details match, tap “Link this computer” on your phone.',
          submit: confirm ? "approve" : undefined });
      }
    }
    return {
      render(width) {
        const rows = tui.terminal.rows;
        const strong = (s: string) => theme.bold(theme.fg("accent", s));
        const wrap = (s: string) => wrapTextWithAnsi(s, Math.max(1, width));
        const footer = `${page.qr ? "Expires in 2 min · " : ""}${esc} to ${page.finished ? "close" : "cancel"}`;
        const compact = page.qr && rows < page.qr.length + 3;
        const title = compact ? `Inky · tap Scan QR code at ${origin}` : page.title;
        const details = compact ? [] : page.details ?? [];
        const body = [
          ...wrap(theme.bold(theme.fg(page.tone ?? "accent", title))),
          ...details.flatMap(line => wrap(line.startsWith("Code:") ? theme.bold(line) : line)),
          ...(page.qr ?? []),
          ...(page.prompt ? wrap(strong(page.prompt)) : []),
          ...wrap(theme.fg("muted", footer)),
        ];
        // Never wrap QR modules or accept a decision if the comparison is clipped.
        visible = body.length <= rows && body.every(line => visibleWidth(line) <= width);
        if (!visible) return ["Enlarge this pane to see all details.", `${esc} to cancel`]
          .slice(0, rows).map(line => truncateToWidth(line, width));
        const pad = " ".repeat(Math.min(2, width - Math.max(...body.map(line => visibleWidth(line)))));
        const lines = body.map(line => pad + line);
        if (lines.length + 2 <= rows) {
          const rule = theme.fg("border", "─".repeat(width));
          return [rule, ...lines, rule];
        }
        return lines;
      },
      handleInput(data) {
        if (kb.matches(data, "tui.select.cancel")) return close();
        if (!visible) return;
        const confirm = kb.matches(data, "tui.select.confirm");
        if (page.finished) {
          if (confirm && page.offerShare) continueToShare();
          else if (confirm && !pending) close();
          return;
        }
        if (!send || !client?.writable) return;
        if (confirm && page.submit !== undefined) {
          send(page.submit);
          show({ title: "Saving…" });
        } else if (phones.length) {
          if (confirm) {
            show({ title: `Forget Phone ${phones[index]}?`, tone: "warning", submit: index,
              details: ["This phone will lose access to all Pi terminals on this computer."],
              prompt: `Press ${enter} to forget this phone` });
            phones = [];
          } else if (kb.matches(data, "tui.select.up") || kb.matches(data, "tui.select.down")) {
            index = (index + (kb.matches(data, "tui.select.up") ? -1 : 1) + phones.length) % phones.length;
            choose();
          }
        }
      },
      invalidate() {},
      dispose() { close(); },
    };
  }, { overlay: true, overlayOptions: { width: "100%" }, blocked: { kind: "question", message: forget ? "Forget a phone" : "Link a phone" } });
}
