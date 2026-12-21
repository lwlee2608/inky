import assert from "node:assert/strict";
import { origin, provider } from "./local.mjs";

export function pairing(browser) {
  let first;
  async function login(username) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    context.setDefaultTimeout(8000);
    const phone = await context.newPage();
    await context.route("**/*", route => [origin, provider].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    await phone.goto(`${origin}/login`);
    await phone.getByRole("link", { name: "Sign in with GitHub" }).click();
    await phone.getByText(`@${username}`, { exact: true }).waitFor();
    first ??= phone;
    return phone;
  }
  // Feed actual terminal pixels into Chrome's media pipeline. No decoded QR shortcut.
  async function camera(rows, phone = first, prompt = false) {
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
    await phone.getByText("Link a phone", { exact: true }).waitFor();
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
        const tab = await phone.context().newPage();
        assert((await tab.request.post(`${origin}/api/v1/auth/logout`, { headers: { Origin: origin } })).ok());
        await signIn(tab);
        await tab.close();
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
  async function fixture(path) {
    assert((await fetch(`${provider}/${path}`, { method: "POST", signal: AbortSignal.timeout(3000) })).ok);
  }
  async function signIn(phone) {
    await phone.goto(`${origin}/login`);
    await phone.getByRole("link", { name: "Sign in with GitHub" }).click();
    await phone.getByText("Account devices").waitFor();
  }
  const linked = phone => phone.getByText("Linked to this browser");
  async function compare(phone, computer) {
    await camera(await computer.invite(), phone);
    const digits = await phone.getByText(/^\d{8}$/).innerText();
    const screen = await computer.wait(/Code: \d{8}/);
    assert(screen.includes(`Code: ${digits}`));
    assert(screen.includes("@after-rename (#42)"));
    assert(screen.includes("Link this computer"));
    assert(!screen.includes("Enter to link"));
  }
  async function approve(phone, computer) {
    await compare(phone, computer);
    await phone.getByRole("button", { name: "Link this computer" }).click();
    await phone.getByText(/Wait for Pi to ask you to confirm the link.*press the key shown in Pi.*Enter by default/).waitFor();
    const ready = await computer.wait(/press Enter to link/);
    assert(ready.includes("Confirm here in Pi"));
  }
  async function pair(phone, computer, count) {
    await approve(phone, computer);
    computer.send("Enter");
    await computer.wait(/Phone linked/);
    await linked(phone).nth(count - 1).waitFor();
    assert.equal(await linked(phone).count(), count);
    await computer.cancel();
  }
  return { login, camera, fixture, signIn, linked, compare, approve, pair };
}
