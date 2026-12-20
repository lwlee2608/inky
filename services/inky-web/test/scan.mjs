import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { terminal } from "../../inky-pi/test/terminal.mjs";
import { origin, provider, ready, stop } from "./local.mjs";

let pi, browser;
try {
  await ready;
  pi = terminal(origin);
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
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Denied", "NotAllowedError"); };
  });
  await scan.click();
  await page.getByText(/Allow camera access/).waitFor();

  // Feed actual terminal pixels into Chrome's media pipeline. No decoded QR shortcut.
  async function camera(rows, phone = page) {
    await phone.evaluate(lines => {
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
        const stream = canvas.captureStream(10);
        window.stream = stream;
        const timer = setInterval(() => {
          if (!stream.active) clearInterval(timer);
          else ctx.fillRect(0, 0, 1, 1);
        }, 100);
        return stream;
      };
    }, rows);
    await phone.getByRole("button", { name: "Scan QR code" }).click();
    if (!rows.length) {
      await phone.waitForFunction(() => window.stream?.active);
      await phone.getByRole("button", { name: "Cancel" }).click();
    }
    await phone.waitForFunction(() => window.stream && !window.stream.active);
  }
  await camera([]);
  const first = await pi.invite();
  await camera(first);
  const code = await page.getByText(/^\d{8}$/).innerText();
  const screen = await pi.wait(/Code: \d{8}/);
  assert(screen.includes(`Code: ${code}`));
  assert(screen.includes("@before-rename (#42)"));
  await page.getByText("@before-rename (#42)").waitFor();
  assert(screen.includes(await page.getByText(/^Computer .* • Phone /).innerText()));
  console.log("Real Pi and Chrome matched account #42, device names and eight digits after camera recovery");
  assert((await fetch(`${provider}/admin`, { method: "POST", signal: AbortSignal.timeout(3000) })).ok);
  const other = await login("operator");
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
} finally {
  pi?.stop();
  await browser?.close();
  await stop();
}
