import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright-core";

const [port, backendPort, provider] = process.argv.slice(2);
const origin = `http://localhost:${port}`;
const dev = spawn(process.execPath, ["dev.mjs"], {
  env: { ...process.env, PORT: port, BACKEND_PORT: backendPort },
  timeout: 60000,
  killSignal: "SIGKILL",
});
let logs = "";
const ready = new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error("Web startup timed out")), 20000);
  dev.stdout.on("data", (chunk) => {
    logs += chunk;
    if (logs.includes(`Ready on ${origin}`)) {
      clearTimeout(timeout);
      resolve();
    }
  });
  dev.stderr.on("data", (chunk) => { logs += chunk; });
  dev.on("exit", () => {
    clearTimeout(timeout);
    reject(new Error("Web server stopped"));
  });
});

let browser;
try {
  await ready;
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.route("**/*", (route) => {
    const target = new URL(route.request().url()).origin;
    return [origin, provider].includes(target) ? route.continue() : route.abort();
  });
  const login = page.getByRole("link", { name: "Sign in with GitHub" });
  const account = (name) => page.getByText(`@${name}`, { exact: true }).waitFor();
  await page.goto(origin);
  await page.getByRole("link", { name: "Open the app" }).click();
  await login.click();
  await account("before-rename");
  await page.reload();
  await account("before-rename");
  const session = (await page.context().cookies(origin)).find(
    (cookie) => cookie.name === "__Host-shellfinch-session",
  );
  assert(session.secure && session.httpOnly && session.sameSite === "Lax");
  console.log("Signed in; account persisted across reload");

  await page.getByRole("button", { name: "Sign out" }).click();
  await login.waitFor();
  await page.goto(`${origin}/app`);
  await login.waitFor();
  assert.equal(page.url(), `${origin}/login`);
  console.log("Signed out; reopening /app returned to /login");

  assert((await fetch(`${provider}/rename`, { method: "POST" })).ok);
  await login.click();
  await account("after-rename");
  await page.getByText("2026-01-05", { exact: true }).waitFor();
  for (const value of ["fixture-code", "fixture-token", session.value, "state="]) {
    assert(!logs.includes(value), "Credential in dev proxy logs");
  }
} finally {
  await browser?.close();
  if (dev.exitCode === null && dev.signalCode === null) {
    dev.kill("SIGKILL");
    await once(dev, "exit");
  }
}
