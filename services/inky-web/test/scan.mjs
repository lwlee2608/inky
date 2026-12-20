import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { terminal } from "../../inky-pi/test/terminal.mjs";
import { origin, provider, ready, stop } from "./local.mjs";

let browser;
try {
  await ready;
  const pi = terminal(origin);
  browser = await chromium.launch({ channel: "chrome", args: ["--use-fake-device-for-media-stream"] });
  async function login(username) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    context.setDefaultTimeout(8000);
    const phone = await context.newPage();
    await context.route("**/*", route => [origin, provider].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    await phone.goto(`${origin}/login`);
    await phone.getByRole("link", { name: "Sign in with GitHub" }).click();
    await phone.getByText(`@${username}`, { exact: true }).waitFor();
    return phone;
  }
  const page = await login("before-rename");
  const manifest = await page.evaluate(async () => (await fetch(document.querySelector('link[rel="manifest"]').href, { signal: AbortSignal.timeout(3000) })).json());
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
  const switched = await login("before-rename");
  await fixture("admin");
  const other = await login("operator");
  const stale = await login("operator");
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
  await page.waitForURL("**/login");
  await pi.wait(/Scan ended/);
  await pi.cancel();
  console.log("A competing account saw no comparison; signing out closed both previews");
  await camera([], switched, "switch");
  await switched.getByRole("button", { name: "Scan QR code" }).waitFor();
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
  await stale.waitForURL("**/login");
  await pi.wait(/Scan ended/);
  const denied = await stale.context().request.get(`${origin}/api/v1/pair/phone`, { headers: { Origin: origin } });
  assert.equal(denied.status(), 401);
  console.log("Session expiry closed a live comparison and denied new scans with retained cookies");
  await pi.cancel();

  async function fixture(path) {
    assert((await fetch(`${provider}/${path}`, { method: "POST", signal: AbortSignal.timeout(3000) })).ok);
  }
  async function signIn(phone) {
    await phone.goto(`${origin}/login`);
    await phone.getByRole("link", { name: "Sign in with GitHub" }).click();
    await phone.getByText("Account devices").waitFor();
  }
  const b = await login("operator");
  await fixture("rename");
  const a = await login("after-rename");
  const second = await login("after-rename");
  const laptop = terminal(origin, "second");
  const linked = phone => phone.getByText("Linked to this browser");
  async function compare(phone, computer) {
    await camera(await computer.invite(), phone);
    const digits = await phone.getByText(/^\d{8}$/).innerText();
    const screen = await computer.wait(/Code: \d{8}/);
    assert(screen.includes(`Code: ${digits}`));
    assert(screen.includes("@after-rename (#42)"));
    assert(!screen.includes("Enter to link"));
  }
  async function approve(phone, computer) {
    await compare(phone, computer);
    await phone.getByRole("button", { name: "Link this computer" }).click();
    await computer.wait(/Enter to link/);
  }
  async function pair(phone, computer, count) {
    await approve(phone, computer);
    computer.send("Enter");
    await computer.wait(/Phone linked/);
    await linked(phone).nth(count - 1).waitFor();
    assert.equal(await linked(phone).count(), count);
    await computer.cancel();
  }
  // Inspect only invitation IDs in the disposable profile. Seed legacy
  // approvals in the same array format as pre-cleanup browser builds.
  const approvals = (phone, seed = false) => phone.evaluate(async seed => {
    const open = indexedDB.open("inky");
    const db = await new Promise(resolve => { open.onsuccess = () => resolve(open.result); });
    const tx = db.transaction("devices", "readwrite");
    const store = tx.objectStore("devices");
    const get = request => new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
    if (seed) {
      const { phone } = await get(store.get("42"));
      for (const [account, id] of [["42", "A".repeat(26)], ["99", "B".repeat(26)]]) {
        store.put(["inky/link", location.origin, id, account, "view", "computer", phone, "proof"], id);
      }
    }
    const ids = (await get(store.getAllKeys())).filter(key => key.length === 26);
    db.close();
    return ids;
  }, seed);
  await compare(a, pi);
  pi.send("Enter");
  await pi.cancel();
  await a.getByText("No devices yet.").waitFor();
  await approve(a, pi);
  assert.equal((await approvals(a)).length, 1);
  await pi.cancel();
  await a.getByText("No devices yet.").waitFor();
  assert.deepEqual(await approvals(a), []);
  await approve(a, pi);
  assert((await a.context().request.post(`${origin}/api/v1/auth/logout`, { headers: { Origin: origin } })).ok());
  pi.send("Enter");
  await pi.wait(/Scan ended/);
  await pi.cancel();
  await signIn(a);
  await a.getByText("No devices yet.").waitFor();
  await approve(a, pi);
  const original = await a.context().cookies();
  await a.context().clearCookies();
  await a.context().addCookies(await b.context().cookies());
  pi.send("Enter");
  await pi.wait(/Scan ended/);
  await pi.cancel();
  await a.context().clearCookies();
  await a.context().addCookies(original);
  await a.goto(`${origin}/app`);
  await a.getByText("No devices yet.").waitFor();
  console.log("Neither approval alone, logout nor an account switch with the original login still valid created a link");

  // Clear storage between comparison and approval, or remove just one
  // durable record after the phone approves. Never send the final check.
  let confirmations = 0;
  const countChecks = request => { if (request.url().endsWith("/pair/confirm")) confirmations++; };
  a.on("request", countChecks);
  for (const loss of ["comparison", "approval", "identity", "privateKey"]) {
    if (loss === "comparison") await compare(a, pi);
    else await approve(a, pi);
    await a.evaluate(async loss => {
      const open = indexedDB.open("inky");
      const db = await new Promise(resolve => { open.onsuccess = () => resolve(open.result); });
      const replacement = loss === "privateKey" && await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
      const tx = db.transaction("devices", "readwrite");
      const store = tx.objectStore("devices");
      if (loss === "comparison") store.clear();
      if (loss === "identity") store.delete("42");
      if (loss === "approval") {
        const keys = store.getAllKeys();
        keys.onsuccess = () => keys.result.filter(key => key !== "42").forEach(key => store.delete(key));
      }
      if (replacement) {
        const device = store.get("42");
        device.onsuccess = () => store.put({ ...device.result, key: replacement.privateKey }, "42");
      }
      await new Promise(resolve => { tx.oncomplete = resolve; });
      db.close();
    }, loss);
    if (loss === "comparison") await a.getByRole("button", { name: "Link this computer" }).click();
    else pi.send("Enter");
    await pi.wait(/Scan ended/);
    await pi.cancel();
    if (loss === "comparison" || loss === "identity") {
      await a.waitForURL("**/login?error=device");
      await signIn(a);
    }
    if (loss === "privateKey") {
      await a.getByRole("button", { name: "Reset browser key and sign out" }).click();
      await a.waitForURL("**/login?error=device");
      assert.equal((await a.request.get(`${origin}/api/v1/auth/session`)).status(), 401);
      assert.deepEqual(await approvals(a), []);
      await signIn(a);
    }
    await a.getByText("No devices yet.").waitFor();
    assert.equal(confirmations, 0);
  }
  a.off("request", countChecks);
  console.log("Missing phone identity, changed private key or missing approval stopped confirmation before commit");

  // Lose the completion frame after commit. Recover from both local pins and the receipt.
  await a.evaluate(() => {
    const Native = WebSocket;
    window.WebSocket = class extends Native {
      constructor(...args) {
        super(...args);
        if (this.url.endsWith("/pair/phone")) {
          window.WebSocket = Native;
          this.addEventListener("message", event => {
            if (typeof JSON.parse(event.data) === "string") {
              window.interrupted = true;
              event.stopImmediatePropagation();
              this.close();
            }
          });
        }
      }
    };
  });
  // Hold the confirmation after both approvals. An early restart must not
  // mistake a missing receipt for a rejection and discard the local proof.
  // A response whose snapshot predates the new approval cannot delete it.
  const tab = await a.context().newPage();
  const delayed = Promise.withResolvers();
  await tab.route("**/api/v1/pair/devices", async route => {
    const response = await route.fetch();
    delayed.resolve(() => route.fulfill({ response }));
  }, { times: 1 });
  await tab.goto(`${origin}/app`);
  const release = await delayed.promise;
  const held = Promise.withResolvers();
  await a.route("**/api/v1/pair/confirm", route => held.resolve(route), { times: 1 });
  await approve(a, pi);
  pi.send("Enter");
  const confirmation = await held.promise;
  const pending = await approvals(a);
  assert.equal(pending.length, 1);
  await release();
  await tab.getByText("No devices yet.").waitFor();
  assert.deepEqual(await approvals(tab), pending);
  await tab.reload();
  await tab.getByText("No devices yet.").waitFor();
  assert.deepEqual(await approvals(tab), pending);
  await tab.close();
  const retry = pi.retry("early");
  await retry.command(" forget");
  await retry.wait(/Approval still pending/);
  await confirmation.continue();
  await pi.wait(/Phone linked/);
  await linked(a).first().waitFor();
  await pi.cancel();
  await retry.cancel();
  await retry.command(" forget");
  await retry.wait(/Forget a phone/);
  await retry.cancel();
  retry.close();
  console.log("Early retry kept the pending approval and recovered the late commit");
  assert(await a.evaluate(() => window.interrupted));
  await pair(a, pi, 1);
  const refreshed = await approvals(a);
  assert.equal(refreshed.length, 1);
  assert.notDeepEqual(refreshed, pending);
  await pair(a, laptop, 2);
  await pair(second, pi, 1);
  await pair(second, laptop, 2);
  const lost = await a.getByText("This browser", { exact: true }).locator("..").locator("p").first().innerText();
  const list = async phone => phone.evaluate(async () => {
    const signal = AbortSignal.timeout(5000);
    const { pairing } = await (await fetch("/api/v1/auth/session", { signal })).json();
    return (await fetch("/api/v1/pair/devices", { signal, method: "POST", body: JSON.stringify({ view: pairing.view }) })).json();
  });
  const all = await list(a);
  assert.equal(all.links.length, 4);
  assert.equal(all.devices.length, 4);
  assert.equal((await list(b)).devices.length, 0);
  const { view, account } = (await (await b.context().request.get(`${origin}/api/v1/auth/session`)).json()).pairing;
  await a.getByText("Online", { exact: true }).nth(1).waitFor();
  const presence = id => b.request.post(`${origin}/api/v1/pair/presence`, {
    headers: { Origin: origin, "X-Inky-View": view, "X-Inky-Account": id }, timeout: 3000,
  });
  assert.deepEqual(await (await presence(account)).json(), []);
  assert.equal((await presence("42")).status(), 401);
  const remove = await b.context().request.post(`${origin}/api/v1/pair/devices`, { headers: { Origin: origin }, data: { view, remove: all.devices[0].public } });
  assert.equal(remove.status(), 403);
  console.log("Lost receipt recovered, retry stayed unique, two phones linked to two computers; B saw and removed nothing");

  pi.restart();
  await fixture("restart");
  await signIn(a);
  await signIn(second);
  assert.equal(await linked(a).count(), 2);
  assert.equal(await linked(second).count(), 2);
  await pi.command(" forget");
  const choice = await pi.wait(/Forget a phone/);
  if (!choice.includes(lost)) { pi.send("Down"); await pi.wait(new RegExp(lost.replaceAll("+", "\\+"))); }
  pi.send("Enter");
  assert((await pi.wait(/Enter to forget/)).includes(lost));
  pi.send("Enter");
  await pi.wait(/Phone forgotten/);
  await pi.cancel();
  await linked(a).nth(1).waitFor({ state: "hidden", timeout: 12000 });
  assert.equal(await linked(a).count(), 1);
  assert.equal((await list(a)).links.length, 3);
  assert.equal((await approvals(a)).length, 1);
  // Re-login after sign-out, but close before the first inventory request
  // can tell the server which phone is here. Revocation must still find it.
  await a.getByRole("button", { name: "Sign out" }).click();
  await a.waitForURL("**/login");
  await a.route("**/api/v1/pair/devices", route => route.abort());
  await a.getByRole("link", { name: "Sign in with GitHub" }).click();
  await a.getByText(/Could not check devices/).waitFor();
  await a.goto("about:blank");
  await a.goto(`${origin}/app`);
  await a.getByText(/Could not check devices/).waitFor();
  await approve(a, pi);
  async function revoke(name, phone = second) {
    await phone.getByRole("button", { name: `Remove ${name}`, exact: true }).click();
    await phone.getByRole("button", { name: "Remove device" }).click();
    await phone.getByText(name, { exact: true }).waitFor({ state: "hidden" });
  }
  await revoke(lost);
  pi.send("Enter");
  await pi.wait(/Scan ended/);
  await pi.cancel();
  assert.equal((await a.context().request.get(`${origin}/api/v1/auth/session`)).status(), 401);
  await a.unroute("**/api/v1/pair/devices");
  retry.start();
  await retry.command(" forget");
  await retry.wait(/No linked phones/);
  await retry.cancel();
  retry.close();
  console.log("Revocation found a re-login even though the browser closed before inventory");
  assert.equal((await list(second)).links.length, 2);
  assert.equal(await linked(second).count(), 2);
  // Simulate an unreadable pin after a successful proof, then a blocked
  // database before proof. Neither should hide account controls or show trust.
  const before = await approvals(second, true);
  assert.equal(before.length, 4);
  await second.route("**/api/v1/pair/devices", route => route.abort(), { times: 1 });
  await second.reload();
  await second.getByText(/Could not check devices/).waitFor();
  assert.deepEqual(await approvals(second), before);
  await second.evaluate(() => sessionStorage.setItem("failPins", "1"));
  await second.addInitScript(() => {
    if (!sessionStorage.getItem("failPins")) return;
    sessionStorage.removeItem("failPins");
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === "devices" && key !== "42") throw new Error("Unreadable pin");
      return get.call(this, key);
    };
  });
  await second.reload();
  const unavailable = second.getByText(/Browser links unavailable/);
  await unavailable.waitFor();
  assert.equal(await second.getByRole("button", { name: /Reset browser key/ }).count(), 0);
  assert.equal(await linked(second).count(), 0);
  assert.equal(await second.getByText("This browser", { exact: true }).count(), 0);
  await second.evaluate(() => {
    crypto.subtle.sign = async () => { throw new DOMException("Temporary", "OperationError"); };
  });
  await camera([], second);
  await unavailable.waitFor();
  assert.equal(await second.getByRole("button", { name: /Reset browser key/ }).count(), 0);
  assert.deepEqual(await approvals(second), before);
  await second.reload();
  await linked(second).nth(1).waitFor();
  assert.deepEqual(await approvals(second), before.filter(id => id !== "A".repeat(26)));
  console.log("Cleanup preserved pending, concurrent and other-account approvals; failed and account-only refreshes deleted nothing");
  await second.evaluate(() => {
    indexedDB.open = () => { throw new DOMException("Blocked", "SecurityError"); };
  });
  await camera(await pi.invite(), second);
  await second.getByText(/Scan ended or could not be verified/).waitFor();
  await pi.wait(/Scan ended/);
  await pi.cancel();
  await unavailable.waitFor();
  assert.equal(await second.getByRole("button", { name: /Reset browser key/ }).count(), 0);
  assert.equal(await linked(second).count(), 0);
  assert.equal((await list(second)).links.length, 2);
  const removal = second.waitForRequest(request => request.url().endsWith("/pair/devices") && !!request.postDataJSON().remove);
  await revoke(await second.getByText(/^Computer /).first().innerText());
  assert.deepEqual(Object.keys((await removal).postDataJSON()).sort(), ["remove", "view"]);
  await unavailable.waitFor();
  assert.equal((await list(second)).links.length, 1);
  console.log("Unreadable pins hid local trust and blocked storage still allowed account-only removal");
  await fixture("restart");
  await signIn(second);
  await signIn(a);
  assert.equal(await linked(second).count(), 1);
  assert.equal(await linked(a).count(), 0);
  assert.deepEqual(await approvals(a), []);
  assert.equal((await approvals(second)).length, 2);
  assert.equal((await list(second)).links.length, 1);
  console.log("Pi and server restart preserved pins; forget removed one pair. Revocation blocked stale approval, signed out the phone and survived restart");

  const oldPhone = await second.getByText("This browser", { exact: true }).locator("..").locator("p").first().innerText();
  await second.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase("inky");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  }));
  await second.reload();
  await second.getByText(/device key changed/).waitFor();
  assert.equal((await second.request.get(`${origin}/api/v1/auth/session`)).status(), 401);
  await signIn(second);
  assert.equal(await linked(second).count(), 0);
  await second.getByText(oldPhone, { exact: true }).waitFor();
  await revoke(oldPhone);
  await second.waitForURL("**/login");
  await signIn(second);
  await pair(second, pi, 1);
  assert.equal((await list(second)).links.length, 1);
  const currentPhone = await second.getByText("This browser", { exact: true }).locator("..").locator("p").first().innerText();
  await revoke(currentPhone);
  await second.waitForURL("**/login");
  assert.deepEqual(await approvals(second), []);
  assert.equal((await second.request.get(`${origin}/api/v1/auth/session`)).status(), 401);
  console.log("Clearing IndexedDB transferred no links; removing the remembered or current phone immediately signed out this browser");

  await signIn(second);
  // The first inventory retires the revoked key. Start with a valid new one.
  await second.reload();
  await second.getByText("Account devices").waitFor();
  for (const missingPadding of [true, false]) {
    await second.evaluate(async missingPadding => {
      const open = indexedDB.open("inky");
      const db = await new Promise(resolve => { open.onsuccess = () => resolve(open.result); });
      const tx = db.transaction("devices", "readwrite");
      const store = tx.objectStore("devices");
      const device = store.get("42");
      device.onsuccess = () => {
        const { phone, key } = device.result;
        const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        const alias = missingPadding ? phone.slice(0, -1) : phone.slice(0, -2) + alphabet[alphabet.indexOf(phone.at(-2)) + 1] + "=";
        if (atob(alias) !== atob(phone)) throw new Error("Expected identical decoded bytes");
        store.put({ phone: alias, key }, "42");
      };
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
      db.close();
    }, missingPadding);
    await second.reload();
    const reset = second.getByRole("button", { name: "Reset browser key and sign out" });
    await reset.waitFor();
    assert.equal(await linked(second).count(), 0);
    assert.equal(await second.getByText("This browser", { exact: true }).count(), 0);
    if (!missingPadding) {
      const request = second.waitForRequest(r => r.url().endsWith("/pair/devices") && !!r.postDataJSON().remove);
      await revoke(await second.getByText(/^Computer /).first().innerText());
      assert.deepEqual(Object.keys((await request).postDataJSON()).sort(), ["remove", "view"]);
    }
    await reset.click();
    await second.waitForURL("**/login?error=device");
    await signIn(second);
  }
  console.log("Noncanonical browser keys allowed account-only removal and explicit reset");

  laptop.close();
  // The earlier removal chose by random key order. It may have left the
  // offline laptop listed after Pi paired with a replacement key.
  for (const computer of (await list(second)).devices.filter(d => d.kind === "computer")) {
    await revoke(`Computer ${computer.public.slice(2, 10)}`);
  }
  await pair(second, pi, 1);
  assert.equal(await second.getByText(/^Computer /).count(), 1);
  const online = second.getByText("Online", { exact: true });
  const offline = second.getByText("Offline", { exact: true });
  async function connections(active, after = -1) {
    for (let i = 0; i < 80; i++) {
      const snapshot = await (await fetch(`${provider}/connections`, { signal: AbortSignal.timeout(3000) })).json();
      if (snapshot.active === active && snapshot.attempts > after) return snapshot.attempts;
      await sleep(100);
    }
    throw new Error(`Expected ${active} presence sockets after ${after} attempts`);
  }
  await online.waitFor();
  pi.close();
  await offline.waitFor();
  const beforeStart = await connections(0);
  pi.start();
  const extra = terminal(origin, "extra", "first");
  await online.waitFor();
  await sleep(1500);
  assert.equal(await connections(1), beforeStart + 1);
  pi.close();
  await sleep(2000);
  await online.waitFor();
  assert.equal(await connections(1), beforeStart + 1);
  extra.close();
  await offline.waitFor();
  await connections(0);
  console.log("Two Pi sessions shared one presence connection. Only closing the last went offline, without reloading");
  pi.start();
  await online.waitFor();
  await fixture("interrupt");
  await offline.waitFor();
  await fixture("restore");
  await online.waitFor({ timeout: 15000 });
  console.log("Pi restarted and recovered automatically after network loss");
  await fixture("restart");
  await second.waitForURL("**/login");
  await signIn(second);
  await online.waitFor();
  assert.equal(await linked(second).count(), 1);
  const name = await linked(second).locator("..").locator("p").first().innerText();
  const owner = await login("after-rename");
  const beforeRevoke = await connections(1);
  await revoke(name, owner);
  await connections(0, beforeRevoke);
  await second.getByText(name, { exact: true }).waitFor({ state: "hidden", timeout: 12000 });
  await second.getByText("Account devices").waitFor();
  assert.equal(await linked(second).count(), 0);
  assert.deepEqual(await approvals(second), []);
  console.log("The open phone removed forgotten links and a computer revoked from another browser without reloading");
  pi.close();
  await sleep(500);
  await fixture("restart");
  const attempts = await connections(0);
  pi.start();
  await connections(0, attempts);
  await signIn(second);
  assert.equal(await linked(second).count(), 0);
  assert.equal((await list(second)).devices.filter(d => d.kind === "computer").length, 0);
  await sleep(2000);
  assert.equal(await connections(0), attempts + 1);
  console.log("Server restart required login but no scan. Removal disconnected Pi and denied its credential after both restarted");
} finally {
  await browser?.close();
  await stop();
}
