import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { origin, provider, ready, logs, stop } from "./local.mjs";

let browser;
try {
  await ready;
  browser = await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext();
  context.setDefaultTimeout(10000);
  const page = await context.newPage();
  await context.route("**/*", (route) => {
    const target = new URL(route.request().url()).origin;
    return [origin, provider].includes(target) ? route.continue() : route.abort();
  });
  const fixture = async (action) => {
    assert((await fetch(`${provider}/${action}`, { method: "POST" })).ok);
  };
  const denied = async (status) => {
    const response = await context.request.get(`${origin}/api/v1/admin/users`);
    assert.equal(response.status(), status);
    assert.equal(response.headers()["cache-control"], "no-store");
    assert.equal(await response.text(), "");
  };
  // Headless Chrome keeps tabs visible. Drive the browser's visibility event explicitly.
  const visibility = (state, tab = page) => tab.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
  const focus = (tab) => tab.evaluate(() => {
    if (document.visibilityState !== "visible") throw new Error("Expected a visible window");
    window.dispatchEvent(new FocusEvent("focus"));
  });
  // Hold a real admin result past the next focus, even if fetch has been aborted.
  const holdResult = async (tab, path) => {
    await tab.evaluate((url) => {
      const original = window.fetch;
      window.fetch = async (input, options) => {
        const response = await original(input, options);
        if (input === url && response.ok) {
          window.fetch = original;
          const data = await response.json();
          response.json = () => new Promise((resolve) => {
            window.releaseResult = () => resolve(data);
          });
        }
        return response;
      };
    }, path);
    await focus(tab);
    await tab.waitForFunction(() => !!window.releaseResult);
  };
  const login = page.getByRole("link", { name: "Sign in with GitHub" });
  const account = (name) => page.getByText(`@${name}`, { exact: true }).waitFor();
  const admin = page.getByRole("link", { name: "Admin console" });
  await denied(401);
  await page.goto(origin);
  await page.getByRole("link", { name: "Open the app" }).click();
  await login.click();
  await account("before-rename");
  assert.equal(await page.getByRole("button", { name: "Scan QR code" }).count(), 0);
  await page.reload();
  await account("before-rename");
  const session = (await page.context().cookies(origin)).find(
    (cookie) => cookie.name === "__Host-inky-session",
  );
  assert(session.secure && session.httpOnly && session.sameSite === "Lax");
  console.log("Signed in; account persisted across reload");

  const logoutError = page.getByText("Could not sign out. Please try again.");
  const marker = () => page.evaluate(() => sessionStorage.getItem("inky:logout-failed"));
  const failLogout = async () => {
    await page.route("**/api/v1/auth/logout", route => route.fulfill({ status: 503 }), { times: 1 });
    await page.getByRole("button", { name: "Sign out" }).click();
    await logoutError.waitFor();
    assert.equal(await marker(), null);
  };
  for (const prior of ["", "old-view"]) {
    await page.evaluate(value => sessionStorage.setItem("inky:logout-failed", value), prior);
    await page.reload();
    await account("before-rename");
    assert.equal(await marker(), null);
    assert.equal(await logoutError.count(), 0);
  }
  await failLogout();
  await page.reload();
  await account("before-rename");
  assert.equal(await logoutError.count(), 0);
  await failLogout();
  await focus(page);
  await account("before-rename");
  assert.equal(await logoutError.count(), 0);

  await visibility("hidden");
  await fixture("tuesday");
  await page.evaluate(() => {
    const original = window.fetch;
    let requested = false;
    window.fetch = (...args) => {
      requested = true;
      return original(...args);
    };
    window.dispatchEvent(new FocusEvent("focus"));
    window.fetch = original;
    if (requested) throw new Error("Hidden focus sent a request");
  });
  const returned = page.waitForResponse(`${origin}/api/v1/auth/visit`);
  await visibility("visible");
  assert((await returned).ok());
  await account("before-rename");
  await page.goto(`${origin}/app`);
  await account("before-rename");
  assert((await context.cookies(origin)).some((cookie) => cookie.value === session.value));
  console.log("Monday 21:00 UTC: two visits counted once. Tuesday 09:00 UTC: returned and reopened with the same session");
  assert.equal(await admin.count(), 0);
  await denied(403);
  await page.goto(`${origin}/admin`);
  await page.getByText("Access denied.", { exact: false }).waitFor();
  assert.equal(await page.getByRole("table").count(), 0);
  console.log("Regular user denied in the console and by the list API");

  await page.goto(`${origin}/app`);
  await account("before-rename");
  await failLogout();
  await visibility("hidden");
  const other = await context.newPage();
  await other.goto(`${origin}/app`);
  const logout = other.getByRole("button", { name: "Sign out" });
  const otherLogin = other.getByRole("link", { name: "Sign in with GitHub" });
  await logout.click();
  await otherLogin.waitFor();
  await fixture("admin");
  await otherLogin.click();
  await other.getByText("@operator", { exact: true }).waitFor();
  await visibility("visible");
  await account("operator");
  assert.equal(await logoutError.count(), 0);
  assert.equal(await marker(), null);
  console.log("Pairing disabled: stale markers cleared and logout errors stayed local to one verified visit");
  const accountTab = await context.newPage();
  await accountTab.goto(`${origin}/app`);
  await accountTab.getByText("@operator", { exact: true }).waitFor();
  await fixture("later");
  await admin.click();
  const search = page.getByRole("searchbox");
  await search.fill("operator");
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("blur")));
  assert.equal(await page.getByRole("table").count(), 0);
  assert.equal(await search.count(), 0);
  await focus(page);
  await search.waitFor();
  assert.equal(await search.inputValue(), "operator");
  assert.equal(await page.locator("tbody tr").count(), 1);
  await search.fill("");
  const rows = await page.locator("tbody tr").evaluateAll((rows) =>
    rows.map((row) => [...row.cells].map((cell) => cell.textContent)));
  assert.deepEqual(rows, [
    ["@before-rename", "2026-01-05", "2026-01-06 09:00:00", "2"],
    ["@operator", "2026-01-06", "2026-01-06 09:00:00", "1"],
  ]);
  console.log("Admin sees both accounts; opening the console at 10:00 UTC did not count as a visit", rows);

  await accountTab.evaluate(() => window.dispatchEvent(new FocusEvent("blur")));
  assert.equal(await accountTab.getByText("@operator").count(), 0);
  await logout.click();
  await otherLogin.waitFor();
  await denied(401);
  await focus(accountTab);
  await accountTab.waitForURL(`${origin}/login`);
  await focus(page);
  await login.waitFor();
  await page.goto(`${origin}/app`);
  await login.waitFor();
  assert.equal(page.url(), `${origin}/login`);
  console.log("Signed out; list API denied and both console and app returned to /login");

  await otherLogin.click();
  await other.getByText("@operator", { exact: true }).waitFor();
  await page.goto(`${origin}/admin`);
  await page.getByRole("table").waitFor();
  await accountTab.goto(`${origin}/app`);
  await accountTab.getByText("@operator", { exact: true }).waitFor();
  await search.fill("before-rename");
  await logout.click();
  await otherLogin.click();
  await other.getByText("@operator", { exact: true }).waitFor();
  await focus(page);
  await search.waitFor();
  assert.equal(await search.inputValue(), "");
  await holdResult(page, "/api/v1/admin/users");
  await holdResult(accountTab, "/api/v1/auth/visit");
  assert.equal(await page.getByRole("table").count(), 0);
  assert.equal(await accountTab.getByText("@operator").count(), 0);
  await logout.click();
  await otherLogin.waitFor();
  await fixture("rename");
  await otherLogin.click();
  await other.getByText("@after-rename", { exact: true }).waitFor();
  await focus(page);
  await focus(accountTab);
  await page.getByText("Access denied.", { exact: false }).waitFor();
  await accountTab.getByText("@after-rename", { exact: true }).waitFor();
  for (const tab of [page, accountTab]) {
    await tab.evaluate(async () => {
      window.releaseResult();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
  }
  assert.equal(await page.getByRole("table").count(), 0);
  assert.equal(await accountTab.getByRole("link", { name: "Admin console" }).count(), 0);
  await accountTab.getByText("@after-rename", { exact: true }).waitFor();
  await accountTab.getByText("2026-01-05", { exact: true }).waitFor();
  console.log("Focus without visibility change rechecked both views; delayed admin results discarded");
  await fixture("fail-visits");
  const failedVisit = other.waitForResponse(`${origin}/api/v1/auth/visit`);
  await focus(other);
  assert.equal((await failedVisit).status(), 500);
  await other.getByRole("link", { name: "Retry" }).waitFor();
  assert.equal(await other.getByText("@after-rename").count(), 0);
  assert.equal((await context.request.get(`${origin}/api/v1/auth/session`)).status(), 200);
  await other.route("**/api/v1/auth/logout", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await logout.click();
  await other.getByText("Could not sign out. Please try again.").waitFor();
  await logout.click();
  await otherLogin.waitFor();
  assert.equal((await context.request.get(`${origin}/api/v1/auth/session`)).status(), 401);
  console.log("SQLite rejected visit writes; sign-out remained available and retry ended the session");

  for (const value of ["fixture-code", "fixture-token", session.value, "state="]) {
    assert(!logs.includes(value), "Credential in dev proxy logs");
  }
} finally {
  await browser?.close();
  await stop();
}
