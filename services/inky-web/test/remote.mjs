import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { terminal } from "../../inky-pi/test/terminal.mjs";
import { origin, provider, ready, stop } from "./local.mjs";
import { pairing } from "./pairing.mjs";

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
  const before = await connections();
  assert.equal(before.active, 1);
  const unlinked = await login("after-rename");
  await online(unlinked).waitFor();
  await pi.type("/name Release checklist");
  await pi.command(" share");
  await pi.wait(/Shared with linked phones · Read-only/);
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
  await pi.command(" unshare");
  await empty(a);
  await empty(b);
  const lost = await a.getByText("This browser", { exact: true }).locator("..").locator("p").first().innerText();
  await a.context().setOffline(true);
  await terminals(a).waitFor({ state: "hidden", timeout: 12000 });
  await pi.command(" forget");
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
  await online(a).waitFor({ timeout: 15000 });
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

let browser;
try {
  await ready;
  const checks = Object.entries({ list }).filter(([name]) => !process.env.CASE || process.env.CASE === name);
  assert(checks.length, "No remote check selected");
  browser = await chromium.launch({ channel: "chrome", args: ["--use-fake-device-for-media-stream"] });
  for (const [, check] of checks) await check(browser);
} finally {
  await browser?.close();
  await stop();
}
