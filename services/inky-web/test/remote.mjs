import assert from "node:assert/strict";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";
import { terminal } from "../../inky-pi/test/terminal.mjs";
import { origin, provider, ready, stop } from "./local.mjs";
import { pairing, button as tap, menu, devices, select as switchTo, localPhone, mobile } from "./pairing.mjs";

async function list(browser) {
  const { fixture, login, pair, linked, signIn } = pairing(browser);
  await fixture("rename");
  const pi = terminal(origin);
  const privatePi = terminal(origin, "private", "first");
  await privatePi.type("/name Private desk");
  const a = await login("after-rename");
  await pair(a, pi, 1);
  const online = phone => phone.getByText("Online", { exact: true });
  const terminals = phone => phone.getByRole("region", { name: "Shared terminals" });
  const empty = phone => terminals(phone).getByText("No shared terminals.").waitFor();
  const shared = async (phone, name, status = "Idle") => {
    const row = terminals(phone).getByRole("listitem");
    await row.getByText(name, { exact: true }).waitFor();
    await row.getByText(status, { exact: true }).waitFor();
    assert.equal(await row.count(), 1);
    assert.equal(await phone.getByText("Private desk").count(), 0);
  };
  const connections = async () => (await fetch(`${provider}/connections`, { signal: AbortSignal.timeout(3000) })).json();
  await empty(a);
  assert.equal(await linked(a).innerText(), hostname());
  await terminals(a).getByText("Share this terminal", { exact: true }).waitFor();
  const before = await connections();
  assert.equal(before.active, 1);
  const unlinked = await login("after-rename");
  await devices(unlinked);
  await online(unlinked).waitFor();
  await unlinked.getByRole("heading", { name: /^Computer / }).waitFor();
  assert.equal(await unlinked.getByText(hostname(), { exact: true }).count(), 0);
  await pi.type("/name Release checklist");
  await pi.menu("Share this terminal");
  await pi.wait(/Share recent chat/);
  pi.send("Enter");
  const sharedScreen = await pi.wait(/Shared with linked phones · Read-only/);
  assert(sharedScreen.includes("Account devices → Shared terminals"));
  await shared(a, "Release checklist");
  const b = await login("after-rename");
  await pair(b, pi, 1);
  await shared(b, "Release checklist");
  await pi.type("Desk activity");
  for (const phone of [a, b]) await shared(phone, "Release checklist", "Busy");
  for (const phone of [a, b]) await shared(phone, "Release checklist");
  assert.equal(await terminals(unlinked).count(), 0);
  assert.equal(await unlinked.getByText("Release checklist").count(), 0);
  console.log("list: only linked profiles saw the shared name and live Idle → Busy → Idle status");
  await pi.menu("Stop sharing");
  await empty(a);
  await empty(b);
  await devices(a);
  await a.getByRole("heading", { name: hostname(), exact: true }).waitFor();
  const lost = await a.getByText("This browser", { exact: true }).locator("..").locator("p").first().innerText();
  await tap(a, "Back").click();
  await a.context().setOffline(true);
  await terminals(a).waitFor({ state: "hidden", timeout: 12000 });
  await pi.menu("Forget a phone");
  const choice = await pi.wait(/Forget a phone/);
  if (!choice.includes(lost)) { pi.send("Down"); await pi.wait(new RegExp(lost.replaceAll("+", "\\+"))); }
  pi.send("Enter");
  assert((await pi.wait(/Enter to forget/)).includes(lost));
  pi.send("Enter");
  await pi.wait(/Phone forgotten/);
  await pi.cancel();
  await pi.type("/name Next release");
  const deskID = async desk => {
    const pattern = /Read-only · (#[0-9a-f]{8})/;
    return (await desk.wait(pattern)).match(pattern)[1];
  };
  await pi.command(" share");
  const releaseID = await deskID(pi);
  await shared(b, "Next release");
  await a.context().setOffline(false);
  await tap(a, "Scan QR code").waitFor({ timeout: 15000 });
  await linked(a).waitFor({ state: "hidden", timeout: 12000 });
  assert.equal(await terminals(a).count(), 0);
  assert.equal(await a.getByText("Next release").count(), 0);
  assert.deepEqual(await connections(), before);
  console.log("list: unshare cleared both lists; after offline forget, only the remaining phone saw the new share on one helper connection");
  await b.context().setOffline(true);
  await terminals(b).waitFor({ state: "hidden", timeout: 12000 });
  await pi.type("/name After reconnect");
  await b.context().setOffline(false);
  await online(b).waitFor({ timeout: 15000 });
  await shared(b, "After reconnect");
  assert.equal(await linked(b).innerText(), hostname());
  await terminals(b).getByText(releaseID, { exact: true }).waitFor();
  assert((await b.request.post(`${origin}/api/v1/auth/logout`, { headers: { Origin: origin } })).ok());
  await b.waitForURL("**/login");
  await signIn(b);
  await shared(b, "After reconnect");
  await pi.type("/new");
  await empty(b);
  console.log("list: reconnected with live state, signed in again without a scan, and cleared the list on a session switch");

  await privatePi.type("/new");
  await pi.command(" share");
  const first = await deskID(pi);
  assert.notEqual(first, releaseID);
  await privatePi.command(" share");
  const second = await deskID(privatePi);
  assert.notEqual(first, second);
  const row = id => terminals(b).getByRole("listitem").filter({ hasText: id });
  for (const id of [first, second]) await row(id).getByText("Untitled", { exact: true }).waitFor();
  for (const desk of [pi, privatePi]) await desk.type("/name Same name");
  for (const id of [first, second]) await row(id).getByText("Same name", { exact: true }).waitFor();
  await privatePi.type("Desk activity");
  await row(second).getByText("Busy").waitFor();
  await row(first).getByText("Idle").waitFor();
  console.log("list: matching desk and phone IDs distinguished two unnamed shares, then two with the same name");
}

// The phone chat hides the terminal list but keeps its status up to date.
async function idle(page) {
  await page.locator(".mobile-chat header").waitFor();
  await page.locator('[aria-pressed="true"]').filter({ hasText: "Idle" }).waitFor({ state: "attached" });
}

async function chat(browser) {
  const { fixture, login, pair, signIn, camera, compare, linked } = pairing(browser);
  await fixture("rename");
  const alpha = terminal(origin, "alpha");
  const beta = terminal(origin, "beta", "alpha");
  const phone = await login("after-rename");
  const loads = [];
  phone.on("request", req => { if (req.url().startsWith("https://invalid.invalid")) loads.push(req.url()); });
  const button = name => tap(phone, name);
  const home = phone.getByRole("heading", { name: "Shared terminals" });
  await phone.getByRole("heading", { name: "Pair a computer" }).waitFor();
  await phone.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Denied", "NotAllowedError"); };
  });
  await button("Scan QR code").click();
  await phone.getByText(/Allow camera access/).waitFor();
  await camera([], phone);
  await camera([], phone, false, "blur");
  const expired = await alpha.invite();
  await fixture("expire");
  await camera(expired, phone);
  await phone.getByText(/new QR code/).waitFor();
  await alpha.wait(/Scan ended/);
  await alpha.cancel();
  await compare(phone, alpha);
  await button("Cancel").click();
  await alpha.wait(/Scan ended/);
  await alpha.cancel();
  await pair(phone, alpha, 1);
  await phone.getByText("Share this terminal", { exact: true }).waitFor();
  const second = terminal(origin, "laptop");
  await second.type("/name Private desk");
  await button("Pair a computer").click();
  await pair(phone, second, 2);
  await phone.getByText("Share this terminal", { exact: true }).nth(1).waitFor();
  assert.equal(await phone.getByText("Private desk").count(), 0);
  const names = await linked(phone).allInnerTexts();
  assert.equal(new Set(names).size, 2);
  for (const name of names) {
    assert(name.startsWith(hostname() + " · "));
    assert.equal(name.length, hostname().length + 11);
  }
  await second.type("/name Laptop terminal");
  await second.command(" share");
  await button(/Laptop terminal/).waitFor();
  // A new terminal stream must not reset either computer's label.
  await linked(phone).evaluateAll(headings => {
    const names = headings.map(h => h.textContent);
    const observer = new MutationObserver(() => {
      if (headings.some((h, i) => h.textContent !== names[i])) window.changedNames = headings.map(h => h.textContent);
    });
    for (const heading of headings) observer.observe(heading, { subtree: true, childList: true, characterData: true });
    window.stopWatchingNames = () => { observer.disconnect(); return window.changedNames; };
  });
  await button(/Laptop terminal/).click();
  await phone.getByText("No messages yet.").waitFor();
  assert.equal(await phone.evaluate(() => window.stopWatchingNames()), undefined);
  const header = phone.locator(".mobile-chat header");
  async function checkComputerId(id) {
    await phone.setViewportSize({ width: 320, height: 640 });
    const label = header.getByText(id);
    await inView(label);
    assert(await label.evaluate(node => node.scrollWidth <= node.clientWidth), "Computer ID is clipped");
    await phone.setViewportSize(mobile.viewport);
  }
  const label = await header.innerText();
  const laptop = names.find(name => label.includes(name.slice(-8)));
  assert(laptop);
  await checkComputerId(laptop.slice(-8));
  second.close();
  const offline = phone.getByText("Offline", { exact: true });
  await offline.waitFor();
  const lost = await offline.locator("..").getByRole("heading").innerText();
  assert.match(lost, /^Computer /);
  await phone.getByRole("heading", { name: hostname(), exact: true }).waitFor();
  console.log("chat: retried denial, camera exit, expiry and cancelled comparison; two links, no automatic shares, offline computer");
  await alpha.type("Earlier prompt");
  await alpha.wait(/Done/);
  await alpha.type("Private abandoned branch");
  await alpha.type("/fixture-branch");
  await alpha.wait(/Fixture branch ready/);
  await alpha.type("/name Alpha");
  await alpha.command(" share");
  await beta.type("Long history");
  await beta.wait(/History ends/);
  await beta.type("/name Beta");
  await beta.command(" share");
  const select = name => switchTo(phone, name);
  const view = phone.getByRole("region", { name: "Conversation" });
  const text = value => view.getByText(value, { exact: true });
  const privateText = phone.getByText(/Private|abandoned branch/i);
  await phone.reload();
  await offline.waitFor();
  await button(/Alpha/).waitFor();
  assert.equal(await view.count(), 0);
  assert.equal(await button("Close").count(), 0);
  // Simulate an older Pi snapshot after decoding, before web validation.
  await phone.evaluate(() => {
    const parse = JSON.parse;
    JSON.parse = (...args) => {
      const data = parse(...args);
      if (Array.isArray(data?.shares)) for (const share of data.shares) {
        const rows = share?.conversation?.messages;
        if (rows?.length) {
          for (const row of rows) delete row.id;
          JSON.parse = parse;
          return data.shares;
        }
      }
      return data;
    };
  });
  await select(/Alpha/);
  await text("Earlier prompt").waitFor();
  await text("Done").waitFor();
  assert.equal(await view.locator("[data-message]").count(), 0);
  const fallback = (await header.innerText()).match(/Computer\s+([A-Za-z0-9+/]{8})/);
  assert(fallback);
  await checkComputerId(fallback[1]);
  assert.equal(await privateText.count(), 0);
  await beta.type("/name Beta live");
  await menu(phone);
  await button(/Beta live/).waitFor();
  await phone.getByRole("heading", { name: hostname(), exact: true }).waitFor();
  await button(/Alpha.*Current/).waitFor();
  await button("Close").click();
  await header.getByText(hostname(), { exact: true }).waitFor();
  await text("Earlier prompt").waitFor();
  await view.evaluate(node => {
    const touch = clientX => new Touch({ identifier: 0, target: node, clientX, clientY: 120 });
    node.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [touch(30)] }));
    node.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [touch(180)] }));
  });
  await home.waitFor();
  await devices(phone);
  await button("Shared terminals").click();
  await button("Close").click();
  await text("Earlier prompt").waitFor();
  assert.equal(await button("Sign out").count(), 0);
  const current = await view.elementHandle();
  await phone.setViewportSize({ width: 1280, height: 920 });
  await phone.getByRole("heading", { name: "Inky" }).waitFor();
  await phone.getByRole("heading", { name: "Account devices" }).waitFor();
  await button("Scan QR code").waitFor();
  await button("Sign out").waitFor();
  await text("Earlier prompt").waitFor();
  await phone.setViewportSize({ width: 390, height: 844 });
  await button("Menu").waitFor();
  assert(await current.evaluate(node => node.isConnected));
  assert.equal(await phone.evaluate(() => document.documentElement.scrollHeight), 844);
  const wide = { width: 1280, height: 920 };
  await phone.setViewportSize(wide);
  await button(/Beta/).click();
  await view.getByText(/History ends$/).waitFor();
  await phone.setViewportSize(mobile.viewport);
  await button("Menu").waitFor();
  await phone.reload();
  await view.getByText(/History ends$/).waitFor();
  await phone.setViewportSize(wide);
  await button(/Beta/).click();
  await view.waitFor({ state: "hidden" });
  await phone.setViewportSize(mobile.viewport);
  await home.waitFor();
  await phone.reload();
  await button(/Beta/).waitFor();
  assert.equal(await view.count(), 0);
  const older = await desktopAlpha(phone, wide);
  await select(/Beta/);
  await view.getByText(/History ends$/).waitFor();
  await phone.setViewportSize(wide);
  await button(/Beta/).click();
  await view.waitFor({ state: "hidden" });
  await older.setViewportSize(mobile.viewport);
  await tap(older, "Menu").waitFor();
  await older.getByText("Earlier prompt", { exact: true }).waitFor();
  await phone.setViewportSize(mobile.viewport);
  await home.waitFor();
  await phone.reload();
  await button(/Beta/).waitFor();
  assert.equal(await view.count(), 0);
  await older.close();
  console.log("chat: narrowing the older Alpha tab did not undo the newer deselection of Beta");
  await select(/Alpha/);
  await text("Earlier prompt").waitFor();
  await phone.setViewportSize(wide);
  await button(/Alpha/).waitFor();
  await phone.reload();
  await button(/Alpha/).waitFor();
  assert.equal(await view.count(), 0);
  await button(/Beta/).click();
  await view.getByText(/History ends$/).waitFor();
  const fresh = await phone.context().newPage();
  await fresh.goto(`${origin}/app`);
  await fresh.getByText(/History ends$/).waitFor();
  await fresh.close();
  await phone.setViewportSize(mobile.viewport);
  await button("Menu").waitFor();
  await view.getByText(/History ends$/).waitFor();
  await phone.reload();
  await view.getByText(/History ends$/).waitFor();
  assert.equal(await view.count(), 1);
  assert.equal(await text("Earlier prompt").count(), 0);
  console.log("chat: desktop startup stayed on the dashboard; a landscape pick resumed immediately on mobile and after rotation and reload");
  await view.locator("pre .hljs-keyword").filter({ hasText: "const" }).waitFor();
  assert(await view.locator("pre").evaluate(code => code.scrollWidth <= code.clientWidth && code.getBoundingClientRect().right <= innerWidth));
  assert.equal(await view.locator("img, a").count(), 0);
  assert.deepEqual(loads, []);
  const panel = view.locator("[tabindex]");
  const gap = () => panel.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
  assert(await gap() < 2);
  await menu(phone);
  await beta.type("After reload");
  await phone.getByText("Done", { exact: true }).waitFor({ state: "attached" });
  await button("Close").click();
  await text("After reload").waitFor();
  await text("Done").waitFor();
  assert(await gap() < 2);
  await beta.type("Run the tests");
  await text("No changes needed.").waitFor();
  await phone.setViewportSize(keyboard);
  await inView(button("Menu"));
  await text("After reload").locator("..").evaluate(node => node.scrollIntoView({ block: "start" }));
  await inView(text("After reload"));
  const reading = (await text("After reload").boundingBox()).y;
  assert(await gap() > 50);
  await menu(phone);
  await beta.type("While reading history");
  await phone.getByText("Done", { exact: true }).nth(1).waitFor({ state: "attached" });
  await button("Close").click();
  await text("While reading history").waitFor();
  assert.equal((await text("After reload").boundingBox()).y, reading);
  await phone.setViewportSize(mobile.viewport);
  console.log("chat: older snapshots rendered without IDs; drawer return kept the bottom or an earlier message");
  await select(/Alpha/);
  console.log("chat: menu and swipe, same chat through resize, full desktop dashboard, reload restored only Beta and followed its reply");
  await text("Earlier prompt").waitFor();
  const background = async () => {
    await phone.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    assert.equal(await view.count(), 0);
    assert.equal(await phone.getByText("Earlier prompt").count(), 0);
  };
  const foreground = () => phone.evaluate(() => {
    delete document.visibilityState;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await background();
  await alpha.type("While hidden");
  await foreground();
  await text("While hidden").waitFor();
  await background();
  const tab = await phone.context().newPage();
  assert((await tab.request.post(`${origin}/api/v1/auth/logout`, { headers: { Origin: origin } })).ok());
  await signIn(tab);
  await tab.close();
  await foreground();
  await phone.getByRole("button", { name: /Alpha/, pressed: false }).waitFor();
  assert.equal(await view.count(), 0);
  await select(/Alpha/);
  await text("While hidden").waitFor();
  console.log("chat: foreground rechecked access, refreshed the choice without retaining chat, and reset it on a new login");
  await alpha.type("Check Alpha");
  await text("First fragment").waitFor();
  await select(/Beta/);
  await view.getByText(/History ends$/).waitFor();
  await view.getByText(/Some history was cut/).waitFor();
  assert.equal(await text("First fragment").count(), 0);
  await select(/Alpha/);
  await text("First fragment").waitFor();
  assert.equal(await view.getByText(/History ends$/).count(), 0);
  await text("First fragment and second fragment").waitFor();
  await text("Pi needs input at the desk.").waitFor();
  const activity = view.getByText(/local_check · Running/);
  assert(!await activity.isVisible());
  await view.getByText(/Tool details/).click();
  await activity.waitFor();
  assert.equal(await privateText.count(), 0);
  console.log("chat: switched during streaming; active branch, partial reply, truncation, running tool and desk input verified");
  await phone.context().setOffline(true);
  await view.waitFor({ state: "hidden", timeout: 12000 });
  await alpha.wait(/Private desk question/);
  alpha.send("Enter");
  await alpha.wait(/Alpha complete/);
  await phone.context().setOffline(false);
  await text("Alpha complete").waitFor({ timeout: 15000 });
  assert.equal(await text("Alpha complete").count(), 1);
  assert.equal(await view.getByText(/First fragment/).count(), 1);
  await view.getByText(/Tool details/).click();
  await view.getByText(/local_check · Done/).waitFor();
  // Leave just enough room for the collapsed chat, then read from the top.
  await phone.setViewportSize(keyboard);
  await inView(button("Menu"));
  const overflow = await panel.evaluate(node => node.scrollHeight - node.clientHeight);
  await phone.setViewportSize({ ...keyboard, height: keyboard.height + overflow - 10 });
  await inView(button("Menu"));
  await panel.evaluate(node => { node.scrollTop = 0; });
  await inView(button("Menu"));
  assert(await gap() > 2);
  await view.getByText(/Tool details/).click();
  await inView(button("Menu"));
  assert.equal(await gap(), 0);
  await alpha.type("After collapse");
  await text("After collapse").waitFor();
  await idle(phone);
  assert(await panel.evaluate(node => node.scrollHeight > node.clientHeight));
  assert(await gap() < 2);
  await phone.setViewportSize(mobile.viewport);
  console.log("chat: collapsing tools to fit the panel resumed following the next reply");
  await alpha.type("Hold thinking");
  await text("Thinking…").waitFor();
  const motion = () => view.locator(".activity-dots i").first().evaluate(node => getComputedStyle(node).animationName);
  assert.equal(await motion(), "activity");
  await phone.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await motion(), "none");
  await phone.emulateMedia({ reducedMotion: null });
  assert.equal(await privateText.count(), 0);
  alpha.send("~");
  await idle(phone);
  assert.equal(await view.locator(".activity-dots").count(), 0);
  await alpha.type("/compact");
  await alpha.wait(/Holding compaction/);
  await text("Compacting…").waitFor();
  alpha.send("~");
  await idle(phone);
  console.log("chat: status showed thinking without its text, then compaction, and returned to idle");
  assert.equal(await text("Pi needs input at the desk.").count(), 0);
  assert.equal(await privateText.count(), 0);
  await background();
  await alpha.command(" forget");
  await alpha.wait(/Forget a phone/);
  alpha.send("Enter");
  await alpha.wait(/Enter to forget/);
  alpha.send("Enter");
  await alpha.wait(/Phone forgotten/);
  await alpha.cancel();
  await foreground();
  await home.waitFor();
  await phone.getByText("Offline", { exact: true }).waitFor();
  assert.equal(await view.count(), 0);
  await pair(phone, alpha, 2);
  await phone.getByRole("button", { name: /Alpha/, pressed: false }).waitFor();
  assert.equal(await view.count(), 0);
  await select(/Alpha/);
  await text("Alpha complete").waitFor();
  console.log("chat: a new link did not inherit the old selection");
  const desktop = await desktopAlpha(phone, wide);
  await select(/Beta/);
  await text("After reload").waitFor();
  await alpha.command(" unshare");
  await desktop.getByRole("region", { name: "Conversation" }).waitFor({ state: "hidden" });
  await desktop.setViewportSize(mobile.viewport);
  await tap(desktop, /Beta/).waitFor();
  await phone.reload();
  await text("After reload").waitFor();
  await desktop.close();
  console.log("chat: unsharing Alpha in a wide tab left the newer Beta choice intact after narrowing and reload");
  await alpha.command(" share");
  await select(/Alpha/);
  await text("Alpha complete").waitFor();
  await alpha.command(" unshare");
  await view.waitFor({ state: "hidden" });
  await phone.getByRole("button", { name: /Beta/ }).waitFor();
  await phone.reload();
  await button(/Beta/).waitFor();
  assert.equal(await view.count(), 0);
  console.log("chat: reconnected to the same share, one final reply and completed tool, no private text; unshare cleared the chat without fallback");
  await select(/Beta/);
  await text("After reload").waitFor();
  const failure = phone.getByText("Could not sign out. Please try again.");
  const marker = () => phone.evaluate(() => sessionStorage.getItem("inky:logout-failed"));
  for (const from of ["drawer", "offline", "wide", "wide-offline", "unknown-offline", "stale-offline", "devices"]) {
    const unknown = from === "unknown-offline";
    if (unknown) await phone.evaluate(() => localStorage.removeItem("inky:last-terminal"));
    const landscape = from.startsWith("wide");
    const offlineVisit = from.endsWith("offline");
    if (landscape) {
      await phone.setViewportSize(wide);
      await button("Scan QR code").waitFor();
    }
    if (from === "stale-offline") {
      await background();
      const other = await phone.context().newPage();
      assert((await other.request.post(`${origin}/api/v1/auth/logout`, { headers: { Origin: origin } })).ok());
      await signIn(other);
      await other.close();
      await phone.evaluate(() => {
        const prior = JSON.parse(localStorage.getItem("inky:last-terminal"));
        sessionStorage.setItem("inky:logout-failed", prior.view);
      });
    }
    if (offlineVisit) {
      await phone.route("**/api/v1/auth/visit", route => route.abort());
      await phone.reload();
      await phone.getByText("Could not load this page.").waitFor();
    } else if (!landscape) {
      await menu(phone);
      if (from === "devices") await devices(phone);
    }
    await phone.route("**/api/v1/auth/logout", route => route.fulfill({ status: 503 }), { times: 1 });
    await button("Sign out").click();
    await failure.waitFor();
    await button("Sign out").waitFor();
    assert.equal(await phone.evaluate(() => localStorage.getItem("inky:last-terminal")), null);
    assert.equal(await marker() === "", offlineVisit);
    if (offlineVisit) {
      await phone.unroute("**/api/v1/auth/visit");
      await phone.getByRole("link", { name: "Retry" }).click();
      await failure.waitFor();
    }
    if (landscape) {
      await phone.setViewportSize(mobile.viewport);
      await home.waitFor();
      await phone.reload();
      await failure.waitFor();
    }
    await button(/Beta/).waitFor();
    assert.equal(await phone.getByText("After reload").count(), 0);
    await background();
    await foreground();
    await failure.waitFor();
    await phone.reload();
    await failure.waitFor();
    await button(/Beta/).waitFor();
    assert.equal(await view.count(), 0);
    assert(await button("Sign out").isEnabled());
    const verified = await phone.request.get(`${origin}/api/v1/auth/session`, { timeout: 3000 });
    assert.equal(await marker(), (await verified.json()).pairing.view);
    if (offlineVisit) {
      await background();
      const other = await phone.context().newPage();
      assert((await other.request.post(`${origin}/api/v1/auth/logout`, { headers: { Origin: origin } })).ok());
      await signIn(other);
      if (unknown) {
        await tap(other, /Beta/).click();
        await other.getByText("After reload", { exact: true }).waitFor();
      }
      await other.close();
      await foreground();
      if (unknown) await text("After reload").waitFor();
      else {
        await button(/Beta/).waitFor();
        assert.equal(await view.count(), 0);
      }
      assert.equal(await failure.count(), 0);
      assert.equal(await marker(), null);
    }
    if (!unknown && from !== "devices") {
      await select(/Beta/);
      await text("After reload").waitFor();
      assert.equal(await failure.count(), 0);
    }
  }
  await button("Sign out").click();
  await phone.waitForURL("**/login");
  assert.equal(await phone.evaluate(() => sessionStorage.getItem("inky:logout-failed")), null);
  console.log("chat: portrait and landscape logout failures with and without a loaded session blocked restoration through retry, refocus and reload; new sign-in and explicit return verified");
  await recovery(browser, lost);
  await alpha.command(" share");
  await restartPhone(browser, beta);
}

async function desktopAlpha(phone, wide) {
  const tab = await phone.context().newPage();
  await tab.setViewportSize(wide);
  await tab.goto(`${origin}/app`);
  await tap(tab, /Alpha/).click();
  await tab.getByRole("region", { name: "Conversation" }).waitFor();
  return tab;
}

async function restartPhone(browser, desk) {
  const { login, approve } = pairing(browser);
  const launch = () => chromium.launchPersistentContext(`${process.env.INKY_TEST_HOME}/chrome`, {
    ...mobile, channel: "chrome", args: ["--use-fake-device-for-media-stream"],
  });
  const first = await launch();
  try {
    const page = await login("after-rename", first);
    await page.setViewportSize({ width: 844, height: 390 });
    await page.getByRole("heading", { name: "Account devices" }).waitFor();
    await approve(page, desk);
    const inventory = Promise.withResolvers();
    await page.route("**/api/v1/pair/devices", route => inventory.resolve(route), { times: 1 });
    desk.send("Enter");
    await desk.wait(/Phone linked/);
    const held = await inventory.promise;
    assert.equal(await tap(page, /Beta live/).count(), 0);
    await held.continue();
    await desk.cancel();
    await tap(page, /Beta live/).click();
    const reply = page.getByText("After reload", { exact: true });
    await reply.waitFor();
    await page.setViewportSize(mobile.viewport);
    await tap(page, "Menu").waitFor();
    await reply.waitFor();
    await page.reload();
    await reply.waitFor();
    console.log("chat: landscape pairing receipt did not override a newer selection on rotation or reload");
  } finally { await first.close(); }
  const next = await launch();
  try {
    const page = await localPhone(next);
    await page.goto(`${origin}/app`);
    await page.getByText("After reload", { exact: true }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Conversation" }).count(), 1);
    console.log("chat: restarted Chrome with the disposable profile and resumed Beta under the original sign-in");
    await page.setViewportSize({ width: 844, height: 390 });
    await tap(page, /Alpha/).click();
    await page.getByText("Alpha complete", { exact: true }).waitFor();
  } finally { await next.close(); }
  const switched = await launch();
  try {
    const page = await localPhone(switched);
    await page.goto(`${origin}/app`);
    await page.getByText("Alpha complete", { exact: true }).waitFor();
    await page.setViewportSize({ width: 844, height: 390 });
    await tap(page, /Alpha/).click();
    await page.getByRole("region", { name: "Conversation" }).waitFor({ state: "hidden" });
  } finally { await switched.close(); }
  const cleared = await launch();
  try {
    const page = await localPhone(cleared);
    await page.goto(`${origin}/app`);
    await tap(page, /Alpha/).waitFor();
    assert.equal(await page.getByRole("region", { name: "Conversation" }).count(), 0);
    console.log("chat: Chrome closed in landscape after switching and deselecting; portrait restart respected each edit");
  } finally { await cleared.close(); }
}

async function recovery(browser, lost) {
  const { login, fixture, signIn } = pairing(browser);
  const page = await login("after-rename");
  const button = name => tap(page, name);
  await page.evaluate(() => {
    window.cameraCalls = 0;
    navigator.mediaDevices.getUserMedia = async () => { window.cameraCalls++; throw new Error(); };
  });
  await devices(page);
  await button(`Remove ${lost}`).click();
  await button("Remove device").click();
  await page.getByText(lost, { exact: true }).waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.cameraCalls), 0);
  await button("Sign out").click();
  await page.waitForURL("**/login");
  await signIn(page);
  await page.evaluate(async () => {
    const open = indexedDB.open("inky");
    const db = await new Promise(resolve => { open.onsuccess = () => resolve(open.result); });
    const tx = db.transaction("devices", "readwrite");
    tx.objectStore("devices").put({ phone: "invalid" }, "42");
    await new Promise(resolve => { tx.oncomplete = resolve; });
    db.close();
  });
  await page.reload();
  await page.getByText(/Account devices → Reset browser key/).waitFor();
  await devices(page);
  await button("Reset browser key and sign out").click();
  await page.waitForURL("**/login?error=device");
  await fixture("admin");
  await signIn(page);
  await page.getByRole("link", { name: "Admin console" }).waitFor();
  await fixture("rename");
  console.log("chat: unlinked browser removed a lost computer and signed out without a camera, reset an invalid key and retained admin navigation");
}

// Ignore the handshake. Input 1 is the command, input 2 is its confirmation.
function interceptInput(page, frame, action) {
  return page.evaluate(({ frame, action }) => {
    const send = WebSocket.prototype.send;
    delete window.heldInput;
    WebSocket.prototype.send = function (data) {
      if (!this.url.endsWith("/pair/remote")) return send.call(this, data);
      const { ct, enc } = JSON.parse(data);
      if (!ct || enc || --frame !== 0) return send.call(this, data);
      WebSocket.prototype.send = send;
      switch (action) {
        case "hold": window.heldInput = { socket: this, release: () => send.call(this, data) }; return;
        case "disconnect": return this.close();
        case "fail": throw new Error("Fixture send failure");
        case "ignore replies": this.onmessage = null; return send.call(this, data);
        default: throw new Error("Unknown input action");
      }
    };
  }, { frame, action });
}

async function prompt(browser) {
  const { fixture, login, pair, signIn, linked } = pairing(browser);
  await fixture("rename");
  const desk = terminal(origin, "prompt");
  const other = terminal(origin, "other", "prompt");
  const a = await login("after-rename");
  const b = await login("after-rename");
  await pair(a, desk, 1);
  await pair(b, desk, 1);
  await devices(a);
  await devices(b);
  const id = await a.getByText("This browser", { exact: true }).locator("..").locator("p").first().innerText();
  const otherID = await b.getByText("This browser", { exact: true }).locator("..").locator("p").first().innerText();
  const approve = async (phone = id) => {
    await desk.type("/inky share");
    assert((await desk.wait(/Share recent chat/)).includes(`Approve ${phone}`));
    if (phone === otherID) desk.send("Down");
    desk.send("Down", "Enter");
    assert((await desk.wait(/run commands and change files/)).includes(`Approve ${phone}`));
    desk.send("Enter");
    await desk.wait(new RegExp(`Shared #[0-9a-f]{8} ${phone.replaceAll("+", "\\+")} until`));
  };
  const select = (phone, name = /Target/) => switchTo(phone, name);
  const editor = phone => phone.getByRole("textbox", { name: "Prompt Pi" });
  const readOnly = async phone => {
    await phone.getByText("Read-only", { exact: true }).waitFor();
    assert.equal(await editor(phone).count(), 0);
    assert.equal(await phone.getByText(/Prompt started|Prompt rejected|outcome uncertain/).count(), 0);
  };
  const submit = async text => {
    await editor(a).fill(text);
    await a.getByRole("button", { name: "Send prompt" }).click();
  };
  await a.goto("about:blank");
  await desk.type("/name Target");
  await other.type("/name Other desk");
  await other.command(" share");
  await approve();
  await select(b);
  await readOnly(b);
  await a.goto(`${origin}/app`);
  await select(a);
  await editor(a).waitFor();
  const deadline = () => a.locator(".mobile-chat time").getAttribute("datetime");
  const original = await deadline();
  await editor(a).fill("Only for Target");
  const saved = () => a.evaluate(() => localStorage.getItem("inky:last-terminal"));
  const target = await saved();
  const secondTab = await a.context().newPage();
  await secondTab.goto(`${origin}/app`);
  await editor(secondTab).waitFor();
  await select(secondTab, /Other desk/);
  await readOnly(secondTab);
  const overwritten = await saved();
  assert.notEqual(overwritten, target);
  await secondTab.close();
  await menu(a);
  await tap(a, "Close").click();
  assert.equal(await editor(a).inputValue(), "Only for Target");
  assert.equal(await saved(), overwritten);
  await select(a, /Target.*Current/);
  assert.equal(await editor(a).inputValue(), "Only for Target");
  assert.equal(await saved(), target);
  await a.reload();
  assert.equal(await editor(a).inputValue(), "");
  console.log("prompt: passive close respected the other tab; reselecting Target kept its draft and restored Target on reload");
  await editor(a).fill("Only for Target");
  await select(a, /Other desk/);
  await readOnly(a);
  await select(a);
  assert.equal(await editor(a).inputValue(), "");
  assert(!await a.evaluate(() => JSON.stringify(localStorage).includes("Only for Target")));
  const paste = "a".repeat(998) + " Do not act until I confirm.";
  await editor(a).focus();
  await a.keyboard.insertText(paste);
  assert.equal(await editor(a).inputValue(), paste);
  await a.getByText(/Use a shorter prompt/).waitFor();
  assert(await a.getByRole("button", { name: "Send prompt" }).isDisabled());
  await editor(a).fill("a".repeat(998));
  assert(await a.getByRole("button", { name: "Send prompt" }).isEnabled());
  console.log("prompt: oversized paste retained its last instruction and could not be sent");
  desk.send("-l", "Untouched desk draft");
  await desk.wait(/Untouched desk draft/);
  await submit("Not with a draft");
  await a.getByText(/Prompt rejected/).waitFor();
  assert.equal(await editor(a).inputValue(), "Not with a draft");
  await desk.wait(/Untouched desk draft/);
  desk.send("C-u");
  // Drop snapshots after confirmation, not the confirmation itself. The
  // original tab must recover the exact receipt without a second dispatch.
  await interceptInput(a, 2, "ignore replies");
  await submit("First phone prompt");
  await desk.wait(/Settled 1 · Model requests 1/);
  await b.getByText("Received exact phone text", { exact: true }).waitFor();
  await a.getByText("Sending prompt…").waitFor();
  await a.reload();
  await a.getByText("Prompt started.").waitFor();
  assert.equal(await a.evaluate(() => Object.keys(sessionStorage).filter(k => k.startsWith("inky:prompt:")).length), 0);
  for (const phone of [a, b]) {
    await phone.getByText("Received exact phone text", { exact: true }).waitFor();
    assert.equal(await phone.getByText("First phone prompt", { exact: true }).count(), 1);
    assert.equal(await phone.getByText("Not with a draft").count(), 0);
  }
  await readOnly(b);
  await select(b, /Other desk/);
  await b.getByText("No messages yet.").waitFor();
  console.log("prompt: approved offline, protected the desk draft, recovered the matching receipt after reload and started once on Target only");
  await desk.wait(/Settled 1 · Model requests 1/);
  assert.equal(await editor(a).inputValue(), "");
  for (const failure of ["stale", "send"]) {
    const draft = `Unsent on ${failure}`;
    await editor(a).fill(draft);
    if (failure === "send") await interceptInput(a, 1, "fail");
    await a.evaluate(failure => {
      const now = Date.now;
      if (failure === "stale") Date.now = () => now() + 11000;
      document.querySelector("form textarea").form.requestSubmit();
      Date.now = now;
    }, failure);
    await a.getByText(/Prompt not sent/).waitFor();
    assert.equal(await editor(a).inputValue(), draft);
    assert.equal(await a.getByText("Prompt started.").count(), 0);
    assert.equal(await a.getByRole("region", { name: "Conversation" }).getByText(draft).count(), 0);
  }
  console.log("prompt: stale and failed sends retained the draft without showing an earlier success");
  // A successful send only means the browser accepted the bytes. Drop the
  // first encrypted command before the helper can replace its old receipt.
  await interceptInput(a, 1, "disconnect");
  await editor(a).fill("Lost before helper admission");
  await editor(a).evaluate(field => {
    field.form.requestSubmit();
    // Edit the next draft while the retry awaits encryption.
    field.focus();
    field.select();
    document.execCommand("insertText", false, "New draft");
  });
  await a.getByText(/outcome uncertain/).waitFor();
  assert.equal(await editor(a).inputValue(), "New draft");
  await a.reload();
  await editor(a).waitFor();
  assert.equal(await a.getByText("Prompt started.").count(), 0);
  await a.getByText(/outcome uncertain/).waitFor();
  assert.equal(await a.getByText("Lost before helper admission").count(), 0);
  assert.equal(await editor(a).inputValue(), "");
  assert(!await a.evaluate(() => JSON.stringify(sessionStorage).includes("Lost before helper admission")));
  console.log("prompt: reload after a lost first frame did not claim the previous success or replay text");
  // Pause the final frame so the desk can interrupt startup.
  async function holdConfirmation(text) {
    await interceptInput(a, 2, "hold");
    await submit(text);
    await a.waitForFunction(() => !!window.heldInput);
    assert.equal(await editor(a).inputValue(), "");
  }
  const observer = await a.context().newPage();
  await observer.goto(`${origin}/app`);
  await editor(observer).waitFor();
  assert.equal(await observer.getByText(/Prompt started|outcome uncertain/).count(), 0);
  for (const edited of [false, true]) {
    await holdConfirmation("Cancelled before model");
    await observer.getByText("Another prompt is pending.").waitFor();
    if (edited) await editor(a).fill("Newer phone edit");
    else {
      await observer.reload();
      await observer.getByText("Another prompt is pending.").waitFor();
      assert.equal(await observer.getByText("Prompt started.").count(), 0);
    }
    desk.send("-l", "Local editor text");
    await desk.wait(/Local editor text/);
    await a.evaluate(() => window.heldInput.release());
    const screen = await desk.wait(edited ? /Settled 3 · Model requests 1/ : /Settled 2 · Model requests 1/);
    assert(screen.includes("Local editor text"));
    await a.getByText(/Prompt rejected/).waitFor();
    await idle(a);
    await observer.getByText("Another prompt is pending.").waitFor({ state: "hidden" });
    assert.equal(await observer.getByText(/Prompt started|Prompt rejected/).count(), 0);
    assert.equal(await editor(a).inputValue(), edited ? "Newer phone edit" : "Cancelled before model");
    assert.equal(await a.getByRole("region", { name: "Conversation" }).getByText("Cancelled before model").count(), 0);
    desk.send("C-u");
  }
  await observer.close();
  console.log("prompt: racing drafts stayed editable; only the submitting tab claimed the rejection");
  await desk.type("/fixture-delay");
  await desk.wait(/Fixture delay ready/);
  await submit("Must not survive logout");
  await desk.wait(/Waiting before startup/);
  assert((await a.request.post(`${origin}/api/v1/auth/logout`, { headers: { Origin: origin } })).ok());
  await a.waitForURL("**/login");
  await signIn(a);
  await select(a);
  await a.getByText(/prior prompt has an uncertain outcome/).waitFor();
  await desk.wait(/Settled 4 · Model requests 1/);
  assert.equal(await deadline(), original);
  await submit("After login");
  await a.getByText("Prompt started.").waitFor();
  await a.getByText("After login", { exact: true }).waitFor();
  assert.equal(await a.getByText("Must not survive logout").count(), 0);
  // Drop the phone on its second encrypted input, the reply to Pi's
  // delivery challenge. A reconnect must not repeat either input.
  await interceptInput(a, 2, "disconnect");
  await submit("Lost at final delivery");
  await a.getByText(/outcome uncertain/).waitFor();
  await idle(a);
  await desk.wait(/Settled 6 · Model requests 2/);
  assert.equal(await a.getByText("Lost at final delivery").count(), 0);
  assert.equal(await editor(a).inputValue(), "");
  assert.equal(await deadline(), original);
  console.log("prompt: loss of the phone at final confirmation left an uncertain result and no replay");
  await desk.type("/fixture-admission");
  await desk.wait(/Admission left Pi unchanged/);
  await desk.type("Prepare at desk");
  await desk.wait(/Preparing desk input/);
  await submit("Cannot displace the desk");
  await a.getByText(/Prompt rejected/).waitFor({ timeout: 2000 });
  desk.send("-l", "~");
  await desk.wait(/Settled 7 · Model requests 3/);
  await a.getByText("Prepare at desk", { exact: true }).waitFor();
  assert.equal(await editor(a).inputValue(), "Cannot displace the desk");
  assert.equal(await a.getByRole("region", { name: "Conversation" }).getByText("Cannot displace the desk").count(), 0);
  await desk.type("Handle locally");
  await desk.wait(/Desk input handled without run/);
  await submit("After handled desk input");
  await a.getByText("Prompt started.").waitFor();
  await desk.wait(/Settled 8 · Model requests 4/);
  console.log("prompt: async desk preparation won admission without navigation; handled input released admission without a run");
  await holdConfirmation("No phone run during desk input");
  await desk.type("Desk during confirmation");
  await desk.wait(/Desk preflight during confirmation/);
  await a.evaluate(() => window.heldInput.release());
  await a.getByText(/Prompt rejected/).waitFor({ timeout: 2000 });
  await desk.wait(/Settled 9 · Model requests 4/);
  desk.send("-l", "~");
  assert.equal(await editor(a).inputValue(), "No phone run during desk input");
  await desk.wait(/Settled 10 · Model requests 5/);
  const chat = a.getByRole("region", { name: "Conversation" });
  await chat.getByText("Desk during confirmation", { exact: true }).waitFor();
  assert.equal(await chat.getByText("No phone run during desk input").count(), 0);
  console.log("prompt: desk input during held confirmation won before async hooks; rejection restored only untouched phone drafts");
  await desk.type("/fixture-race");
  await desk.wait(/Startup race ready/);
  await submit("Reject before confirmation");
  assert(!(await desk.wait(/Holding Inky startup/)).includes("Unexpected phone input hook"));
  await desk.type("Keep desk submission");
  desk.send("-l", "Separate unsent draft");
  await desk.wait(/Separate unsent draft/);
  desk.send("-l", "~");
  const restored = await desk.wait(/Resumed safely: Keep desk submission/);
  assert(restored.includes("Separate unsent draft") && !restored.includes("Steering: Keep desk submission"));
  await a.getByText(/Prompt rejected/).waitFor();
  assert.equal(await editor(a).inputValue(), "Reject before confirmation");
  assert.equal(await chat.getByText(/Reject before confirmation|Remote prompt/).count(), 0);
  assert((await desk.wait(/Settled 12 · Model requests 6/)).includes("Separate unsent draft"));
  desk.send("C-u");
  await chat.getByText("Keep desk submission", { exact: true }).waitFor();
  assert.equal(await chat.getByText("Keep desk submission", { exact: true }).count(), 1);
  console.log("prompt: desk input ran once after slow startup and a later async hook; both drafts survived");
  const blur = async () => {
    await a.evaluate(() => window.dispatchEvent(new FocusEvent("blur")));
    assert.equal(await editor(a).count(), 0);
    assert.equal(await chat.count(), 0);
  };
  const focus = () => a.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await editor(a).fill("Resume this draft after blur");
  await blur();
  await focus();
  await editor(a).waitFor();
  assert.equal(await editor(a).inputValue(), "Resume this draft after blur");
  assert.equal(await deadline(), original);
  await blur();
  const tab = await a.context().newPage();
  assert((await tab.request.post(`${origin}/api/v1/auth/logout`, { headers: { Origin: origin } })).ok());
  await signIn(tab);
  await tab.close();
  await focus();
  await select(a);
  await editor(a).waitFor();
  assert.equal(await editor(a).inputValue(), "");
  assert.equal(await deadline(), original);
  console.log("prompt: blur hid the draft and chat, and only the original sign-in restored the draft");
  const poll = "**/api/v1/pair/presence";
  async function losePresence(draft) {
    await editor(a).fill(draft);
    await a.route(poll, route => route.abort());
    await a.getByText("Status unavailable", { exact: true }).first().waitFor();
    await editor(a).waitFor({ state: "hidden" });
  }
  await losePresence("Keep on the same approval");
  await a.unroute(poll);
  await editor(a).waitFor();
  assert.equal(await editor(a).inputValue(), "Keep on the same approval");
  assert.equal(await deadline(), original);
  await blur();
  await a.evaluate(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === "devices" && key !== "42") throw new Error("Temporary fixture failure");
      return get.call(this, key);
    };
    window.recoverPins = () => { IDBObjectStore.prototype.get = get; };
  });
  await focus();
  await a.getByText(/Browser links unavailable/).waitFor();
  assert.equal(await editor(a).count(), 0);
  await blur();
  await a.evaluate(() => window.recoverPins());
  await focus();
  await editor(a).waitFor();
  assert.equal(await editor(a).inputValue(), "Keep on the same approval");
  console.log("prompt: temporary pin verification failure hid the same grant's draft without erasing it");
  await losePresence("Discard on a different approval");
  await desk.type("/fixture-expire");
  await desk.wait(/Fixture clock restored/);
  await a.unroute(poll);
  await readOnly(a);
  console.log("prompt: logout during Pi startup cancelled delivery, fresh login restored control only until the original simulated deadline");
  await select(b);
  await approve(otherID);
  await editor(b).waitFor();
  // Keep B's authenticated stream open but delay its actual encrypted command
  // until A replaces it. The helper must reject it, not merely hide the form.
  await interceptInput(b, 1, "hold");
  await editor(b).fill("Former controller");
  await b.getByRole("button", { name: "Send prompt" }).click();
  await b.waitForFunction(() => !!window.heldInput);
  await approve();
  await editor(a).waitFor();
  assert.equal(await editor(a).inputValue(), "");
  console.log("prompt: a failed presence poll kept the draft only for the same verified approval");
  await readOnly(b);
  assert(await b.evaluate(() => new Promise(resolve => {
    window.heldInput.socket.addEventListener("close", () => resolve(true), { once: true });
    window.heldInput.release();
    setTimeout(() => resolve(false), 3000);
  })));
  await readOnly(b);
  assert.equal(await a.getByText("Former controller").count(), 0);
  console.log("prompt: the helper rejected the second phone's encrypted command after local replacement");
  const priorDeadline = await deadline();
  await holdConfirmation("Do not restore across renewal");
  await approve();
  await desk.wait(/Settled 13 · Model requests 6/);
  await a.waitForFunction(prior => {
    const current = document.querySelector(".mobile-chat time")?.dateTime;
    return current && current !== prior;
  }, priorDeadline);
  await idle(a);
  await editor(a).waitFor();
  assert.equal(await editor(a).inputValue(), "");
  assert.equal(await chat.getByText("Do not restore across renewal").count(), 0);
  await editor(a).fill("Discard this draft on renewal");
  const old = await deadline();
  await blur();
  await approve();
  await focus();
  await editor(a).waitFor();
  assert.notEqual(await deadline(), old);
  assert.equal(await editor(a).inputValue(), "");
  await desk.type("/fixture-escape");
  await desk.wait(/Escape test ready/);
  await holdConfirmation("Cancelled by Escape");
  desk.send("Escape");
  await desk.wait(/Finishing cancelled startup/);
  await desk.type("After Escape");
  await desk.wait(/Input after Escape/);
  desk.send("-l", "~");
  await a.getByText(/Prompt rejected/).waitFor({ timeout: 2500 });
  assert.equal(await editor(a).inputValue(), "Cancelled by Escape");
  assert((await desk.wait(/Settled 15 · Model requests 7/)).includes("Only accepted prompts"));
  await chat.getByText("Clean model history", { exact: true }).waitFor();
  assert.equal(await chat.getByText("After Escape", { exact: true }).count(), 1);
  assert.equal(await chat.getByText("Cancelled by Escape", { exact: true }).count(), 0);
  await a.evaluate(() => window.heldInput.release());
  await chat.waitFor({ state: "hidden" });
  await chat.getByText("Clean model history", { exact: true }).waitFor();
  assert.equal(await chat.getByText("Cancelled by Escape", { exact: true }).count(), 0);
  console.log("prompt: Escape released the desk without awaiting the phone; later context kept only accepted prompts");
  await desk.type("/fixture-escape");
  await desk.wait(/Escape test ready/);
  await holdConfirmation("No aborted turn input");
  await desk.type("Combined desk submission");
  await desk.wait(/Combined input started/);
  await desk.wait(/Combined cancellation/);
  desk.send("Escape");
  for (const phase of ["Later settlement hook", "Deferred cleanup"]) {
    const held = await desk.wait(new RegExp(phase));
    assert(held.includes("Combined input started") && !held.includes("Desk resumed too soon"));
    desk.send("-l", "~");
  }
  await desk.wait(/Resumed safely: Combined desk submission/);
  await desk.wait(/Settled 17 · Model requests 8/);
  await chat.getByText("Combined desk submission", { exact: true }).waitFor();
  assert.equal(await chat.getByText("Combined desk submission", { exact: true }).count(), 1);
  assert.equal(await chat.getByText("No aborted turn input").count(), 0);
  await a.getByText(/Prompt rejected/).waitFor();
  assert.equal(await editor(a).inputValue(), "No aborted turn input");
  await a.evaluate(() => window.heldInput.release());
  await chat.waitFor({ state: "hidden" });
  await chat.waitFor();
  console.log("prompt: a desk submission before Escape survived both delayed input and cancellation cleanup");
  await desk.type("/fixture-defer");
  await desk.wait(/Settlement test ready/);
  await desk.type("Trigger delayed settlement");
  await desk.wait(/Holding settlement/);
  await chat.getByText("Trigger delayed settlement", { exact: true }).waitFor();
  await chat.getByText("Working…", { exact: true }).waitFor();
  await editor(a).fill("Deferred phone prompt");
  assert(await a.getByRole("button", { name: "Send prompt" }).isDisabled());
  desk.send("-l", "~");
  await desk.wait(/Leaving settlement/);
  await desk.type("Regular desk submission");
  await desk.wait(/Preparing regular desk run/);
  desk.send("-l", "Draft after settlement");
  const screen = await desk.wait(/Settled 19 · Model requests 10/);
  assert(screen.includes("Draft after settlement") && screen.includes("Only accepted prompts"));
  assert(!screen.includes("Unexpected deferred trigger"));
  await chat.getByText("Regular desk submission", { exact: true }).waitFor();
  assert.equal(await chat.getByText("Regular desk submission", { exact: true }).count(), 1);
  assert.equal(await chat.getByText("Deferred phone prompt").count(), 0);
  desk.send("C-u");
  console.log("prompt: the phone stayed busy through cleanup; normal desk input ran once and preserved a new draft");
  await desk.command(" forget");
  assert((await desk.wait(/Forget a phone/)).includes(id));
  desk.send("Enter");
  await desk.wait(/Enter to forget/);
  desk.send("Enter");
  await desk.wait(/Phone forgotten/);
  await desk.cancel();
  await desk.wait(/Shared with linked phones · Read-only/);
  await tap(a, "Scan QR code").waitFor({ timeout: 12000 });
  await linked(a).waitFor({ state: "hidden" });
  await pair(a, desk, 1);
  await select(a);
  await a.getByText("After login", { exact: true }).waitFor();
  await readOnly(a);
  console.log("prompt: forgetting withdrew approval; relinking the same phone restored read access only");
}

async function withQuestions(browser, name, mode) {
  const { fixture, login, pair, linked, approve: approveLink } = pairing(browser);
  await fixture("rename");
  const desk = terminal(origin, name, name, mode ?? "fullscreen");
  const phone = await login("after-rename");
  await desk.type(`/name ${name}`);
  await approveLink(phone, desk);
  desk.send("Enter");
  const result = await desk.wait(/Phone linked/);
  assert(result.includes("still private") && result.includes("Press Enter to choose"));
  async function approve(first = false) {
    if (first) desk.send("Enter");
    else await desk.menu("Change access");
    const selector = await desk.wait(/Share recent chat/);
    assert.match(selector, /live questions and previews with all linked phones/);
    desk.send("Down", "Enter");
    await desk.wait(/run commands and change files/);
    desk.send("Enter");
    await desk.wait(/F6 withdraw control/);
  }
  await approve(true);
  await linked(phone).first().waitFor();
  const button = text => phone.getByRole("button", { name: text });
  await button(new RegExp(`${name}.*Idle`)).click();
  await button("Send prompt").waitFor();
  const chat = phone.getByRole("region", { name: "Conversation" });
  const form = phone.getByRole("region", { name: "Ask User" });
  return { desk, phone, button, chat, form, linked, login, pair, approve };
}

async function questions(browser) {
  for (const mode of ["regular", "fullscreen"]) {
    const session = await withQuestions(browser, `Questions-${mode}`, mode);
    const full = mode === "fullscreen";
    if (full) await checkAnswers(session);
    await checkWithdrawal(session, mode, full ? 2 : 0);
  }
}

async function inView(locator) {
  await locator.waitFor();
  assert(await locator.evaluate(async node => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { top, bottom, left, right } = node.getBoundingClientRect();
    const view = window.visualViewport;
    return top >= view.offsetTop && bottom <= view.offsetTop + view.height && left >= 0 && right <= innerWidth &&
      node.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
  }), `${locator} outside the visible viewport`);
}

const keyboard = { width: 390, height: 344 };

async function checkCompactControls(phone) {
  await inView(phone.getByText(/^Control until/));
  const chat = phone.locator(".mobile-chat:visible");
  assert(await chat.evaluate(node => node.scrollTop === 0 && node.scrollHeight <= node.clientHeight));
  for (const control of await chat.locator("form textarea, form button:enabled, form p").all()) await inView(control);
}

async function checkAnswers({ desk, phone, button, chat, form, login, pair }) {
  const reader = await login("after-rename");
  await pair(reader, desk, 1);
  await tap(reader, /Questions-fullscreen/).click();
  await reader.getByText("Read-only", { exact: true }).waitFor();
  const submit = button("Submit answers");
  const view = button("View questions");
  await phone.setViewportSize(keyboard);
  await desk.type("Prepare questions");
  await desk.wait(/Settled 1 · Model requests 1/);
  await desk.type("Ask batch");
  await desk.wait(/Which database/);
  await inView(view);
  assert.equal(await phone.getByRole("textbox").count(), 0);
  await tap(reader, "View questions").click();
  const read = reader.getByRole("region", { name: "Ask User" });
  await read.getByText("Preview", { exact: true }).click();
  await read.getByText(/Private preview/).waitFor();
  assert(await read.getByRole("radio").first().isDisabled());
  assert(await read.getByRole("checkbox").first().isDisabled());
  assert.equal(await read.locator("textarea, button, input:enabled").count(), 0);
  const cutoff = chat.getByText(/Some history was cut/);
  await cutoff.waitFor();
  const passage = chat.getByText("Before the questions, step 20.");
  await passage.evaluate(node => node.scrollIntoView({ block: "center" }));
  await inView(passage);
  const position = (await passage.boundingBox()).y;
  await view.click();
  await chat.waitFor({ state: "hidden" });
  assert.equal(await form.locator("fieldset").count(), 8);
  await submit.click();
  await form.getByText(/Answer question 1/).waitFor();
  await form.getByText("Preview", { exact: true }).click();
  await form.getByText("Private preview <img src=x>").waitFor();
  assert.equal(await form.locator("img").count(), 0);
  await form.getByText("Local only").waitFor();
  const custom = form.getByLabel("Custom answer");
  await custom.first().fill("Another database");
  await form.getByRole("radio", { name: /SQLite/ }).check();
  assert.equal(await custom.first().inputValue(), "");
  for (const choice of await form.getByRole("radio", { name: "Sandbox" }).all()) await choice.check();
  await form.getByRole("checkbox", { name: "Search" }).check();
  await form.getByRole("checkbox", { name: "Export" }).check();
  await custom.last().fill("Offline support");
  await form.getByLabel("Question note").first().fill("Local data");
  const last = form.getByLabel("Question note").last();
  await phone.setViewportSize(mobile.viewport);
  await last.fill("Prioritize search");
  await phone.setViewportSize(keyboard);
  await inView(last);
  await inView(button("Back"));
  await button("Back").click();
  await inView(view);
  await chat.waitFor();
  await view.click();
  assert.equal(await last.inputValue(), "Prioritize search");
  await desk.wait(/Which database/);
  await form.getByLabel("Global note").fill("🦑".repeat(300));
  await submit.click();
  await form.getByText(/Shorten your answers/).waitFor();
  await form.getByLabel("Global note").fill("Ship soon");
  await form.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await inView(submit);
  await inView(button("Cancel questionnaire"));
  await submit.click();
  await chat.getByText("Result 1 verified").waitFor();
  await cutoff.waitFor({ state: "hidden" });
  assert.equal((await passage.boundingBox()).y, position);
  console.log("questions: restoring earlier history after submit kept the visible passage in place");
  await reader.getByText("Result 1 verified").waitFor();
  await read.waitFor({ state: "hidden" });
  await view.click();
  await form.getByText("Which environment?").waitFor();
  await phone.getByText("Pi accepted the previous response.", { exact: true }).waitFor();
  assert(await submit.isEnabled());
  assert(await button("Cancel questionnaire").isEnabled());
  await desk.wait(/Export; Search; Offline support/);
  assert.equal(await chat.getByText(/Offline support|Ship soon/).count(), 0);
  console.log("questions: full batch reached the model once, including both selections, custom text and notes; preview stayed inert");

  // Hold an actual encrypted response across two identical forms in the same run.
  await form.getByRole("radio", { name: "Staging" }).check();
  await interceptInput(phone, 1, "hold");
  await submit.click();
  await phone.waitForFunction(() => !!window.heldInput);
  await sleep(450); // Ask User ignores type-ahead in the first 400 ms.
  desk.send("Enter");
  await chat.getByText("Result 2 verified").waitFor();
  await phone.evaluate(() => window.heldInput.release());
  await phone.getByText(/Answer rejected/).waitFor();
  await view.click();
  assert(!await form.getByRole("radio", { name: "Staging" }).isChecked());
  await button("Cancel questionnaire").click();
  await chat.getByText("Result 3 verified").waitFor();
  await phone.getByText("Pi accepted the response.").waitFor();
  await form.waitFor({ state: "hidden" });
  await desk.wait(/Settled 2 · Model requests 5/);
  assert.equal(await chat.getByText(/Result \d verified/).count(), 3);
  console.log("questions: desk won the next form, a late encrypted answer could not answer its identical successor, cancellation reached Pi once");
  await chat.getByText(/Tool details/).click();
  await chat.locator("details[open]").waitFor();
  await phone.setViewportSize({ ...keyboard, height: 250 });
  await inView(phone.getByLabel("Prompt Pi"));
  await chat.locator("[tabindex]").evaluate(node => { node.scrollTop = node.scrollHeight; });
  await inView(chat.getByText("Result 3 verified"));
  const prompt = phone.getByLabel("Prompt Pi");
  await prompt.fill("Multi\nline\ndraft\n".repeat(3));
  await phone.setViewportSize({ ...keyboard, height: 190 });
  await checkCompactControls(phone);
  await inView(button("Send prompt"));
  await inView(phone.getByText("Pi accepted the response."));
  await prompt.fill("x".repeat(1000));
  await checkCompactControls(phone);
  await inView(phone.getByText(/Use a shorter prompt/));
  await prompt.fill("");
  await phone.setViewportSize(keyboard);
}

async function checkWithdrawal({ desk, phone, button, chat, form, approve }, mode, settled) {
  const checkController = screen => {
    const status = screen.split("\n").find(line => line.includes("F6 withdraw control"));
    assert(status, `Missing F6 in ${mode} mode`);
    assert.match(status, /Shared #[0-9a-f]{8} Phone \S{8} until .*\d\d:\d\d:\d\d/);
  };
  const submit = button("Submit answers");
  const custom = form.getByLabel("Custom answer");
  await desk.type("Ask environment");
  await button("View questions").click();
  await custom.fill("Withdraw this draft");
  checkController(await desk.wait(/Which environment\?/));
  await interceptInput(phone, 2, "hold");
  await submit.click();
  await phone.waitForFunction(() => !!window.heldInput);
  desk.send("F6");
  await desk.wait(/Shared with linked phones · Read-only/);
  await form.getByText(/Read-only/).waitFor();
  assert.equal(await submit.count(), 0);
  assert.equal(await custom.count(), 0);
  await phone.evaluate(() => window.heldInput.release());
  await form.waitFor({ state: "hidden" });
  await button("View questions").click();
  await form.getByText(/Read-only/).waitFor();
  assert.equal(await submit.count(), 0);
  desk.send("Escape");
  await form.waitFor({ state: "hidden" });
  await desk.wait(new RegExp(`Settled ${settled + 1}`));
  await approve();
  await desk.type("Oversized form");
  await chat.getByText("Pi needs input at the desk.").waitFor();
  assert.equal(await form.count(), 0);
  checkController(await desk.wait(/Tall question:/));
  desk.send("F6");
  assert.match(await desk.wait(/Shared with linked phones · Read-only/), /Tall question:/);
  await phone.getByText("Read-only", { exact: true }).waitFor();
  desk.send("Escape");
  await desk.wait(new RegExp(`Settled ${settled + 2}`));
  console.log(`questions: F6 stayed visible and withdrew control on normal and tall forms (${mode}, 80 columns); oversized form stayed at the desk`);
}

async function demo(browser) {
  const { desk, phone, button, chat, form, linked, login, pair } = await withQuestions(browser, "Demo");
  const other = terminal(origin, "unshared", "Demo");
  await other.type("/name Private terminal");
  await other.type("Private conversation");
  await other.wait(/Settled 1 · Model requests 1/);
  const reader = await login("after-rename");
  await pair(reader, desk, 1);
  await reader.getByRole("button", { name: /Demo.*Idle/ }).click();
  const privateText = /Private terminal|Private conversation/;
  for (const page of [phone, reader]) assert.equal(await page.getByText(privateText).count(), 0);
  await reader.getByText("Read-only", { exact: true }).waitFor();
  await desk.type("Hold run from desk");
  await chat.getByText("Holding turn", { exact: true }).waitFor();
  desk.send("-l", "~");
  await chat.getByText("Holding turn until released").waitFor();
  await idle(phone);
  console.log("demo: followed a live reply on Demo; a second terminal stayed private");

  // Lose the connection after dispatching the confirmation but before the
  // phone can receive a receipt. Recover from live Pi without another send.
  await phone.evaluate(() => {
    const send = WebSocket.prototype.send;
    window.framesSent = 0;
    WebSocket.prototype.send = function (data) {
      if (this.url.endsWith("/pair/remote")) {
        const frame = JSON.parse(data);
        if (frame.view) window.claim = data;
        if (frame.ct && !frame.enc && ++window.framesSent === 2) this.onmessage = null;
      }
      send.call(this, data);
    };
  });
  await phone.getByLabel("Prompt Pi").fill("Hold run Demo prompt");
  await button("Send prompt").click();
  await reader.getByText("Hold run Demo prompt", { exact: true }).waitFor();
  await phone.getByText("Sending prompt…").waitFor();
  await phone.context().setOffline(true);
  await chat.waitFor({ state: "hidden", timeout: 12000 });
  await phone.context().setOffline(false);
  await chat.getByText("Holding turn", { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await phone.evaluate(() => window.framesSent), 2);
  assert.equal(await chat.getByText("Hold run Demo prompt", { exact: true }).count(), 1);
  console.log("demo: network loss before the receipt, one live phone prompt after reconnect and no replay");
  await phone.getByLabel(/Steer Pi/).fill("Ask environment");
  await button("Steer").click();
  await phone.getByText("Waiting for the next turn…").waitFor();
  desk.send("-l", "~");
  for (const page of [phone, reader]) await tap(page, "View questions").click();
  await form.getByRole("radio", { name: "Sandbox" }).check();
  await reader.getByText("Which environment?").waitFor();
  assert.equal(await reader.getByRole("button", { name: "Submit answers" }).count(), 0);
  await button("Submit answers").click();
  await chat.getByText("Sandbox selected", { exact: true }).waitFor();
  await button("Stop").click();
  await phone.getByText("Run stopped.").waitFor();
  await desk.wait(/Settled 2 · Model requests 4 · Aborted/);
  for (const page of [phone, reader]) {
    assert.equal(await page.getByText(privateText).count(), 0);
    await menu(page);
    assert.equal(await page.getByRole("region", { name: "Shared terminals" }).getByRole("listitem").count(), 1);
    await tap(page, "Close").click();
  }
  console.log("demo: steered, answered Ask User and stopped the same run; the other phone could only read");
  await desk.command(" forget");
  await desk.wait(/Forget a phone/);
  desk.send("Enter");
  await desk.wait(/Enter to forget/);
  desk.send("Enter");
  await desk.wait(/Phone forgotten/);
  await desk.cancel();
  await tap(phone, "Scan QR code").waitFor({ timeout: 12000 });
  await linked(phone).waitFor({ state: "hidden" });
  await idle(reader);
  assert(await phone.evaluate(() => new Promise(resolve => {
    if (!window.claim) return resolve(false);
    const socket = new WebSocket("/api/v1/pair/remote");
    socket.onopen = () => socket.send(window.claim);
    socket.onmessage = () => resolve(false);
    socket.onclose = () => resolve(true);
    setTimeout(() => resolve(false), 3000);
  })));
  await phone.reload();
  await phone.getByText("Account devices").waitFor();
  assert.equal(await button(/Demo/).count(), 0);
  console.log("demo: Pi forgot the controller; the server denied its reconnect while the reader retained the share");
}

async function run(browser) {
  const { fixture, login, pair } = pairing(browser);
  await fixture("rename");
  const desk = terminal(origin, "run");
  const phone = await login("after-rename");
  await pair(phone, desk, 1);
  await desk.type("/name Redirect");
  await desk.type("/inky share");
  await desk.wait(/Share recent chat/);
  desk.send("Down", "Enter");
  await desk.wait(/run commands and change files/);
  desk.send("Enter");
  const button = name => phone.getByRole("button", { name });
  const chat = phone.getByRole("region", { name: "Conversation" });
  const text = value => chat.getByText(value, { exact: true });
  await button(/Redirect/).click();
  await button("Send prompt").waitFor();
  assert.equal(await button("Stop").count(), 0);
  await desk.type("Hold run one");
  await text("Holding turn").waitFor();
  const editor = phone.getByRole("textbox", { name: /Steer Pi/ });
  await editor.fill("Change direction");
  await editor.press("Tab");
  assert(await button("Steer").evaluate(node => node === document.activeElement));
  await button("Steer").click();
  await phone.getByText("Waiting for the next turn…").waitFor();
  assert.equal(await text("Change direction").count(), 0);
  assert(await button("Stop").isDisabled());
  desk.send("-l", "~");
  await phone.getByText("Steer accepted.").waitFor();
  await text("New direction taken").waitFor();
  const screen = await desk.wait(/Settled 1 · Model requests 2/);
  assert(screen.includes("Change direction"));
  await phone.reload();
  await idle(phone);
  await text("New direction taken").waitFor();
  assert.equal(await text("Change direction").count(), 1);
  console.log("run: one steer reached the next model turn, stayed in the same run and returned in chat after reload");

  const panel = chat.locator("[tabindex]");
  const atBottom = () => panel.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop < 2);
  const prompt = phone.getByRole("textbox", { name: "Prompt Pi" });
  await phone.setViewportSize({ ...keyboard, height: 190 });
  await inView(prompt);
  await panel.evaluate(node => new Promise(resolve => {
    node.addEventListener("scroll", () => requestAnimationFrame(resolve), { once: true });
    node.scrollTop = 0;
  }));
  assert(!await atBottom());
  await phone.setViewportSize({ ...keyboard, height: 450 });
  await inView(prompt);
  assert(await panel.evaluate(node => node.scrollHeight === node.clientHeight && node.scrollTop === 0));
  await desk.type("Hold run for preparation");
  await button("Stop").waitFor();
  await chat.locator(".pi-reply").last().getByText("Holding turn", { exact: true }).waitFor();
  assert(await panel.evaluate(node => node.scrollHeight > node.clientHeight));
  assert(await atBottom());
  await phone.setViewportSize(mobile.viewport);
  console.log("run: a fully visible chat resumed following the next overflowing reply without a scroll event");
  await desk.type("Preparing desk steer");
  await desk.wait(/Preparing after Inky/);
  await button("Stop").click();
  await phone.getByText(/Stop rejected/).waitFor();
  desk.send("-l", "^");
  await desk.wait(/Steering: Preparing desk steer/);
  desk.send("-l", "~");
  await text("Preparing desk steer").waitFor();
  await desk.wait(/Settled 2 · Model requests 4/);
  await idle(phone);
  assert.equal(await text("Preparing desk steer").count(), 1);
  console.log("run: Stop refused during a later input hook and Pi took the desk steer once");

  await phone.getByRole("textbox", { name: "Prompt Pi" }).fill("Hold run two");
  await button("Send prompt").click();
  await phone.getByText("Prompt started.").waitFor();
  await text("Holding turn").waitFor();
  const stopping = await text("Holding turn").locator("../..").elementHandle();
  await editor.fill("Keep phone draft");
  await button("Stop").click();
  await desk.wait(/Holding Stop cleanup/);
  await desk.type("During Stop");
  await desk.wait(/Desk submission during Stop/);
  await sleep(300); // Let the 200 ms snapshot flush while the later message_end hook waits.
  assert(await stopping.evaluate(node => node.isConnected));
  assert.equal(await text("Holding turn").count(), 1);
  desk.send("-l", "~");
  await desk.wait(/Settled 3 · Model requests 5 · Aborted/);
  await desk.wait(/Resumed safely: During Stop/);
  await phone.getByText("Run stopped.").waitFor();
  await desk.wait(/Settled 4 · Model requests 6/);
  await text("During Stop").waitFor();
  assert(await stopping.evaluate(node => node.isConnected));
  assert.equal(await text("Holding turn").count(), 1);
  assert.equal(await text("During Stop").count(), 1);
  await idle(phone);
  assert.equal(await phone.getByRole("textbox", { name: "Prompt Pi" }).inputValue(), "Keep phone draft");
  console.log("run: desk input during Stop ran once after settlement; the phone draft survived");

  await desk.type("Hold run three");
  await button("Stop").waitFor();
  await desk.type("Queued at desk");
  await desk.wait(/Steering: Queued at desk/);
  desk.send("-l", "Separate desk draft");
  await desk.wait(/Separate desk draft/);
  await button("Stop").click();
  await phone.getByText(/Stop rejected/).waitFor();
  assert((await desk.wait(/Steering: Queued at desk/)).includes("Separate desk draft"));
  assert.equal(await text("Separate desk draft").count(), 0);
  desk.send("-l", "~");
  await text("Queued at desk").waitFor();
  assert((await desk.wait(/Settled 5 · Model requests 8/)).includes("Separate desk draft"));
  assert.equal(await text("Queued at desk").count(), 1);
  console.log("run: Stop refused with desk input, Pi consumed the queue once and kept the separate draft");

  await desk.type("Run the tests");
  await chat.locator("strong").filter({ hasText: "All 12 tests passed." }).waitFor();
  await idle(phone);
  const top = () => panel.evaluate(node => node.scrollTop);
  await prompt.focus();
  await phone.setViewportSize(keyboard);
  await inView(prompt);
  await inView(button("Send prompt"));
  await inView(phone.getByText(/^Control until/));
  assert(await atBottom());
  await prompt.fill("One\nTwo\nThree");
  await inView(prompt);
  assert(await atBottom());
  await prompt.fill("");
  await desk.type("Hold run while reading");
  const latest = chat.locator(".pi-reply").last();
  await latest.getByText("Holding turn", { exact: true }).waitFor();
  await editor.fill("New direction");
  await phone.setViewportSize({ ...keyboard, height: 190 });
  await checkCompactControls(phone);
  const readable = () => panel.evaluate(node => {
    const { paddingTop, paddingBottom, lineHeight } = getComputedStyle(node);
    return node.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom) >= parseFloat(lineHeight);
  });
  await chat.getByText("Working…", { exact: true }).waitFor();
  assert(await readable());
  await editor.fill("One\nTwo\nThree");
  assert(await readable());
  await editor.fill("New direction");
  await inView(button("Steer"));
  await inView(button("Stop"));
  assert(await atBottom());
  for (const height of [304, 320, keyboard.height]) {
    await phone.setViewportSize({ ...keyboard, height });
    for (const draft of ["One\nTwo\nThree\nFour\nFive", "Too long\n".repeat(200)]) {
      await editor.fill(draft);
      await inView(editor);
      assert(await readable(), `Reply hidden at ${height}px`);
    }
  }
  await editor.fill("New direction");
  await phone.setViewportSize(keyboard);
  await inView(editor);
  await panel.evaluate(node => new Promise(resolve => {
    node.addEventListener("scroll", () => requestAnimationFrame(resolve), { once: true });
    node.scrollTop = 80;
  }));
  await editor.fill("One\nTwo\nThree");
  await phone.setViewportSize({ ...keyboard, height: 300 });
  await inView(editor);
  assert.equal(await top(), 80);
  await phone.setViewportSize(mobile.viewport);
  await inView(editor);
  assert(!await atBottom());
  assert.equal(await top(), 80);
  desk.send("-l", "~");
  await idle(phone);
  await latest.getByText("Holding turn until released", { exact: true }).waitFor();
  assert.equal(await top(), 80);
  console.log("run: keyboard and editor height changes preserved the bottom or earlier reading position during a streamed reply");

  await phone.setViewportSize({ ...keyboard, height: 300 });
  await desk.type("Long history");
  await text("History ends").waitFor();
  await panel.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await inView(prompt);
  assert(await atBottom());
  for (const width of [330, 430]) {
    await phone.setViewportSize({ width, height: 300 });
    await inView(prompt);
    assert(await atBottom());
  }
  await desk.type("Run the tests");
  await chat.getByText(/No changes needed/).waitFor();
  await phone.setViewportSize({ width: 360, height: 740 });
  await inView(prompt);
  const anchor = text("Run the tests");
  await anchor.evaluate(node => node.scrollIntoView({ block: "center" }));
  await inView(anchor);
  assert(!await atBottom());
  await phone.setViewportSize({ width: 740, height: 360 });
  await inView(prompt);
  await inView(anchor);
  await phone.setViewportSize({ ...keyboard, height: 300 });
  await inView(anchor);
  const before = (await anchor.boundingBox()).y;
  await desk.type("Keep reading");
  await text("Keep reading").waitFor();
  assert.equal((await anchor.boundingBox()).y, before);
  console.log("run: rotation and history rollover kept the same message in view");
  await panel.evaluate(node => { node.scrollTop = 800; });
  await inView(prompt);
  await desk.type("Replace history");
  await chat.getByText(/No changes needed/).waitFor({ state: "hidden" });
  assert.equal(await top(), 800);
  await chat.getByText(/Some history was cut/).waitFor();
  await desk.type("Hold run rollover");
  await latest.getByText(/Paragraph 449/).waitFor();
  const streamed = await latest.locator("..").elementHandle();
  const streamId = await streamed.getAttribute("data-message");
  assert(streamId);
  desk.send("-l", "~");
  await latest.getByText(/Paragraph 479/).waitFor();
  await idle(phone);
  assert(await streamed.evaluate(node => node.isConnected));
  assert.equal(await latest.locator("..").getAttribute("data-message"), streamId);
  console.log("run: Pi saved the streamed reply under the same ID and React retained its row");
  await desk.type("Nested quote");
  await text(">".repeat(80) + " Quoted <img src=x>").waitFor();
  assert.equal(await chat.locator("blockquote, img").count(), 0);
  await desk.type("Run the tests");
  await latest.locator("strong").waitFor();
  await inView(prompt);
  console.log("run: deep quote rendered as text without affecting the next formatted reply");

  await desk.type("Check Alpha");
  await chat.getByText("Pi needs input at the desk.").waitFor();
  await chat.getByText(/Some history was cut/).waitFor();
  const retained = text("No changes needed.");
  await retained.evaluate(node => node.scrollIntoView({ block: "center" }));
  await inView(retained);
  const reading = (await retained.boundingBox()).y;
  await desk.wait(/Private desk question/);
  desk.send("Enter");
  await text("Alpha complete").waitFor();
  assert.equal((await retained.boundingBox()).y, reading);
  console.log("run: a tool completion and the next reply kept the previous message in place");
  await desk.type("Hold run Markdown");
  const paragraph = text("Read this passage before the formatting changes.");
  await paragraph.evaluate(node => node.scrollIntoView({ block: "center" }));
  await inView(paragraph);
  const y = (await paragraph.boundingBox()).y;
  assert.equal(await paragraph.locator("a, img").count(), 0);
  const selection = await paragraph.evaluate(node => {
    const label = Array.from(node.childNodes).find(child => child.textContent === "this passage");
    window.getSelection().setBaseAndExtent(label, 0, label, label.length);
    return window.getSelection().toString();
  });
  assert.equal(selection, "this passage");
  desk.send("-l", "~");
  await latest.locator("strong").waitFor();
  assert.equal(await phone.evaluate(() => window.getSelection().toString()), selection);
  assert.equal((await paragraph.boundingBox()).y, y);
  console.log("run: completing streamed Markdown preserved the reader's position and selected link label");

  const done = chat.locator(".pi-reply").getByText("Done", { exact: true });
  await desk.type("First task");
  await done.first().waitFor();
  await desk.type("Run the tests");
  await latest.locator("strong").waitFor();
  await desk.type("Second task");
  await done.nth(1).waitFor();
  const copies = chat.locator("[data-message]").filter({ has: phone.getByText("Done", { exact: true }) });
  const firstId = await copies.first().getAttribute("data-message");
  const secondId = await copies.last().getAttribute("data-message");
  assert.notEqual(firstId, secondId);
  await copies.first().evaluate(node => node.scrollIntoView({ block: "start" }));
  await inView(done.first());
  const original = await top();
  await desk.type("Roll past first reply");
  await done.nth(1).waitFor({ state: "hidden" });
  await done.first().waitFor();
  assert.equal(await copies.first().getAttribute("data-message"), secondId);
  assert.equal(await top(), original);
  console.log("run: a repeated reply did not become a false match when the first copy expired");
}

let browser;
try {
  await ready;
  const checks = Object.entries({ list, chat, prompt, run, questions, demo }).filter(([name]) => !process.env.CASE || process.env.CASE === name);
  assert(checks.length, "No remote check selected");
  browser = await chromium.launch({ channel: "chrome", args: ["--use-fake-device-for-media-stream"] });
  for (const [, check] of checks) await check(browser);
} finally {
  await browser?.close();
  await stop();
}
