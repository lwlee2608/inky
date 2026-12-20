import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { terminal } from "../../inky-pi/test/terminal.mjs";
import { origin, provider, ready, stop } from "./local.mjs";

let browser;
try {
  await ready;
  const pi = terminal(origin);
  browser = await chromium.launch({ channel: "chrome", args: ["--use-fake-device-for-media-stream"] });
  async function login(username) {
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    phone.setDefaultTimeout(8000);
    await phone.route("**/*", route => [origin, provider].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    await phone.goto(`${origin}/login`);
    await phone.getByRole("link", { name: "Sign in with GitHub" }).click();
    await phone.getByText(`@${username}`, { exact: true }).waitFor();
    return phone;
  }
  const page = await login("before-rename");
  const manifest = await page.evaluate(async () => (await fetch(document.querySelector('link[rel="manifest"]').href)).json());
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/app");
  await page.getByText(/Only scan a QR code from your own Pi/).waitFor();
  const scan = page.getByRole("button", { name: "Scan QR code" });
  const failed = page.getByText(/Scan ended or could not be verified/);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      window.dispatchEvent(new FocusEvent("blur"));
      window.dispatchEvent(new FocusEvent("focus"));
      throw new DOMException("Denied", "NotAllowedError");
    };
  });
  await scan.click();
  await page.getByText(/Allow camera access/).waitFor();

  // Feed actual terminal pixels into Chrome's media pipeline. No decoded QR shortcut.
  async function camera(rows, phone = page, prompt = false) {
    await phone.evaluate(({ lines, prompt }) => {
      window.stream = null;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 480;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 480, 480);
      ctx.fillStyle = "black";
      lines.forEach((line, y) => [...line].forEach((cell, x) => {
        if ("▀█".includes(cell)) ctx.fillRect(50 + x * 10, 50 + y * 20, 10, 10);
        if ("▄█".includes(cell)) ctx.fillRect(50 + x * 10, 60 + y * 20, 10, 10);
      }));
      navigator.mediaDevices.getUserMedia = async () => {
        if (prompt) {
          window.dispatchEvent(new FocusEvent("blur"));
          await new Promise(resolve => { window.grant = resolve; });
        }
        const stream = canvas.captureStream(10);
        window.stream = stream;
        const timer = setInterval(() => {
          if (!stream.active) clearInterval(timer);
          else ctx.fillRect(0, 0, 1, 1);
        }, 100);
        return stream;
      };
    }, { lines: rows, prompt });
    await phone.getByRole("button", { name: "Scan QR code" }).click();
    if (prompt) {
      await phone.getByText(/Checking your session/).waitFor();
      assert.equal(await phone.getByText(/Signed in as/).count(), 0);
      if (prompt === "hide") await phone.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      if (prompt === "background") {
        await phone.evaluate(() => {
          Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
          document.dispatchEvent(new Event("visibilitychange"));
          delete document.visibilityState;
          document.dispatchEvent(new Event("visibilitychange"));
        });
      }
      if (prompt === "switch") {
        await phone.context().clearCookies();
        await phone.context().addCookies(await other.context().cookies());
        await phone.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
        await phone.getByRole("button", { name: "Scan QR code" }).waitFor();
        await phone.evaluate(() => window.grant());
      } else {
        await phone.evaluate(() => window.grant());
        await phone.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
      }
    } else if (!rows.length) {
      await phone.waitForFunction(() => window.stream?.active);
      await phone.getByRole("button", { name: "Cancel" }).click();
    }
    await phone.waitForFunction(() => window.stream && !window.stream.active);
  }
  await camera([]);
  const first = await pi.invite();
  for (const event of ["hide", "background"]) {
    await camera(first, page, event);
    await scan.waitFor();
  }
  await camera(first, page, "grant");
  const code = await page.getByText(/^\d{8}$/).innerText();
  const screen = await pi.wait(/Code: \d{8}/);
  assert(screen.includes(`Code: ${code}`));
  assert(screen.includes("@before-rename (#42)"));
  await page.getByText("@before-rename (#42)").waitFor();
  assert(screen.includes(await page.getByText(/^Computer .* • Phone /).innerText()));
  console.log("Real Pi and Chrome matched account #42, device names and eight digits after camera recovery");
  assert((await fetch(`${provider}/admin`, { method: "POST", signal: AbortSignal.timeout(3000) })).ok);
  const other = await login("operator");
  const switched = await login("operator");
  await switched.context().clearCookies();
  await switched.context().addCookies(await page.context().cookies());
  await switched.reload();
  await switched.getByText("@before-rename", { exact: true }).waitFor();
  await camera([], switched, "switch");
  await switched.getByText("@operator", { exact: true }).waitFor();
  await camera(first, other);
  await other.getByText(/Scan ended or could not be verified/).waitFor();
  assert.equal(await other.getByText(/before-rename|^Computer /).count(), 0);
  assert((await pi.wait(/Code: \d{8}/)).includes(`Code: ${code}`));
  await pi.cancel();
  await failed.waitFor();
  await camera(first);
  await failed.waitFor();
  const cancelled = await pi.invite();
  await pi.cancel();
  await camera(cancelled);
  await failed.waitFor();
  console.log("Rejected rescans after cancellation, including an unused QR");
  const expired = await pi.invite();
  assert((await fetch(`${provider}/expire`, { method: "POST", signal: AbortSignal.timeout(3000) })).ok);
  await camera(expired);
  await failed.waitFor();
  await pi.wait(/Scan ended/);
  await pi.cancel();
  console.log("Rejected first scan at exactly two minutes");
  const late = await pi.invite();
  assert((await fetch(`${provider}/late`, { method: "POST", signal: AbortSignal.timeout(3000) })).ok);
  // Leave the socket open: the phone must clear the comparison without a close event.
  await page.evaluate(() => {
    const close = WebSocket.prototype.close;
    WebSocket.prototype.close = function () {
      if (!this.url.endsWith("/pair/phone")) return close.call(this);
      window.releaseSocket = () => { WebSocket.prototype.close = close; close.call(this); };
    };
  });
  await camera(late);
  await page.getByText(/^\d{8}$/).waitFor();
  await failed.waitFor({ timeout: 4000 });
  assert.equal(await page.getByText(/^\d{8}$/).count(), 0);
  await page.evaluate(() => window.releaseSocket());
  await pi.wait(/Scan ended/);
  await pi.cancel();
  console.log("Late comparison expired locally with a stalled socket");
  await camera(await pi.invite());
  await page.getByText(/^\d{8}$/).waitFor();
  // Simulate suspend: the wall clock advances, but browser timers do not.
  await page.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 120000;
    window.restoreClock = () => { Date.now = now; };
  });
  await failed.waitFor({ timeout: 3000 });
  await page.evaluate(() => window.restoreClock());
  await pi.wait(/Scan ended/);
  await pi.cancel();
  console.log("Phone discarded the comparison on wake");
  await camera(await pi.invite());
  await page.getByText(/^\d{8}$/).waitFor();
  await page.getByRole("button", { name: "Cancel" }).click();
  await pi.wait(/Scan ended/);
  await pi.cancel();
  await camera(await pi.invite());
  await page.getByText(/^\d{8}$/).waitFor();
  const logout = await page.context().request.post(`${origin}/api/v1/auth/logout`, { headers: { Origin: origin } });
  assert(logout.ok());
  await failed.waitFor();
  await pi.wait(/Scan ended/);
  await pi.cancel();
  console.log("A competing account saw no comparison; signing out closed both previews");
  const stale = await login("operator");
  await camera([], stale, "switch");
  await stale.getByRole("button", { name: "Scan QR code" }).waitFor();
  console.log("Late camera grants discarded on page exit and session replacement");
  let altered = false;
  await other.routeWebSocket("**/api/v1/pair/phone", socket => {
    const server = socket.connectToServer();
    socket.onMessage(message => {
      const frame = JSON.parse(message);
      if (frame.phone) {
        frame.phone = frame.enc;
        altered = true;
      }
      server.send(JSON.stringify(frame));
    });
  });
  await camera(await pi.invite(), other);
  await other.getByText(/Scan ended or could not be verified/).waitFor();
  assert(altered);
  assert(!(await pi.wait(/Scan ended/)).includes("Code:"));
  console.log("Replacing the phone public key prevented comparison");
  await pi.cancel();

  // Expire the browser session with 119 seconds left on the invitation.
  assert((await fetch(`${provider}/last-second`, { method: "POST", signal: AbortSignal.timeout(3000) })).ok);
  await camera(await pi.invite(), stale);
  await stale.getByText(/^\d{8}$/).waitFor();
  assert((await fetch(`${provider}/session-end`, { method: "POST", signal: AbortSignal.timeout(3000) })).ok);
  await stale.getByText(/Scan ended or could not be verified/).waitFor();
  await pi.wait(/Scan ended/);
  const denied = await stale.context().request.get(`${origin}/api/v1/pair/phone`, { headers: { Origin: origin } });
  assert.equal(denied.status(), 401);
  console.log("Session expiry closed a live comparison and denied new scans with retained cookies");
} finally {
  await browser?.close();
  await stop();
}
