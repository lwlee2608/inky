import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { EventEmitter, once } from "node:events";
import { createServer, Socket } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { approved, hasSecretService, profile, recoverAccount, sessionBusAddress } from "../src/profile.ts";

const origin = "https://inky.test";
function fixture(t) {
  const dir = mkdtempSync("/tmp/inky-profile-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a custom HOME does not bypass the selected store", async t => {
  const dir = fixture(t);
  const saved = process.env.HOME;
  try {
    process.env.HOME = dir;
    const store = new Map();
    const open = async id => ({ setPassword: value => store.set(id, value), getPassword: () => store.get(id) });
    const { state } = await profile(dir, origin, undefined, open);
    assert(store.has(state.entry));
    assert.equal(state.local, undefined);
  } finally {
    if (saved === undefined) delete process.env.HOME;
    else process.env.HOME = saved;
  }
});

test("native keyring and probe share the same Linux session bus", async t => {
  const path = join(fixture(t), "bus");
  const env = {};
  assert.equal(sessionBusAddress(env, path), null);
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, undefined);
  const bus = createServer();
  bus.listen(path);
  await once(bus, "listening");
  t.after(() => bus.close());
  assert.equal(sessionBusAddress(env, path), `unix:path=${path}`);
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${path}`);
  env.DBUS_SESSION_BUS_ADDRESS = "unix:abstract=custom";
  assert.equal(sessionBusAddress(env, path), "unix:abstract=custom");
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, "unix:abstract=custom");
});

test("a live session bus without Secret Service permits fallback, but access errors do not", async t => {
  const dir = fixture(t);
  const probe = (running, startable, error) => hasSecretService({
    connection: Object.assign(new EventEmitter(), { stream: new Socket() }),
    invoke({ member }, reply) {
      assert(["ListNames", "ListActivatableNames"].includes(member));
      const available = member === "ListNames" ? running : startable;
      reply(error, available ? ["org.freedesktop.secrets"] : ["org.freedesktop.DBus"]);
    },
  });
  const open = (running, startable, error) => async () => {
    if (!await probe(running, startable, error)) return null;
    throw Object.assign(new Error("locked"), { code: "NoStorageAccess" });
  };
  await assert.rejects(profile(dir, origin, undefined, open(false, false, new Error("denied"))), /denied/);
  await assert.rejects(profile(dir, origin, undefined, open(true, false)), /locked/);
  await assert.rejects(profile(dir, origin, undefined, open(false, true)), /locked/);
  assert.deepEqual(readdirSync(dir), []);
  const { state } = await profile(dir, origin, undefined, open(false, false));
  assert.ok(state.local);
  assert.equal(statSync(join(dir, readdirSync(dir)[0])).mode & 0o777, 0o600);
});

test("store errors never create a plaintext profile", async t => {
  const dir = fixture(t);
  for (const code of ["NoStorageAccess", "PlatformFailure", "GenericFailure", "MODULE_NOT_FOUND"]) {
    const fail = async () => { throw Object.assign(new Error(), { code }); };
    await assert.rejects(profile(dir, origin, undefined, fail), { code });
    await assert.rejects(profile(dir, origin, undefined, async () => ({ setPassword: fail })), { code });
    assert.deepEqual(readdirSync(dir), []);
  }
});

test("fallback retries keychain storage and keeps the same credential", async t => {
  const dir = fixture(t);
  const absent = async () => null;
  const { state } = await profile(dir, origin, undefined, absent);
  const file = join(dir, readdirSync(dir)[0]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(state.local);
  const store = new Map();
  const open = async id => ({ setPassword: value => store.set(id, value), getPassword: () => store.get(id) });
  await assert.rejects(profile(dir, origin, undefined, async () => ({ setPassword() {}, getPassword: () => null, deleteCredential() {} })));
  assert.equal((await profile(dir, origin, undefined, absent)).state.computer, state.computer);
  await profile(dir, origin, undefined, open);
  assert.equal(JSON.parse(readFileSync(file)).local, undefined);
  await assert.rejects(profile(dir, origin, undefined, absent));
  const migrated = await profile(dir, origin, undefined, open);
  assert.equal(migrated.state.computer, state.computer);
  assert(await approved(state.computer, ["test"], await migrated.sign(["test"])));
});

test("rotation persists the new credential before deleting the old one and retries cleanup", async t => {
  const dir = fixture(t);
  const store = new Map();
  let failDelete = true;
  const open = async id => ({
    async setPassword(value) {
      await new Promise(resolve => setImmediate(resolve));
      store.set(id, value);
    },
    getPassword: async () => store.get(id),
    async deleteCredential() {
      await new Promise(resolve => setImmediate(resolve));
      const disk = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0])));
      assert.equal(disk.retired, id);
      assert.notEqual(disk.entry, id);
      assert(store.has(disk.entry));
      if (failDelete) throw new Error("locked");
      return store.delete(id);
    },
  });
  const old = await profile(dir, origin, undefined, open);
  old.state.account = "42";
  old.save();
  await assert.rejects(profile(dir, origin, old.state, async () => null), /unavailable/);
  assert.equal((await profile(dir, origin, undefined, open)).state.entry, old.state.entry);
  await assert.rejects(profile(dir, origin, old.state, open), /locked/);
  assert.equal(store.size, 2);
  failDelete = false;
  const next = await profile(dir, origin, undefined, open);
  assert.equal(next.state.account, "42");
  assert.equal(next.state.retired, undefined);
  assert.deepEqual([...store.keys()], [next.state.entry]);
  const again = await profile(dir, origin, next.state, open);
  assert.deepEqual([...store.keys()], [again.state.entry]);
  assert(await approved(again.state.computer, ["test"], await again.sign(["test"])));
});

test("a lost receipt followed by revocation rotates only the key, not the account", async t => {
  const dir = fixture(t);
  const absent = async () => null;
  const device = await profile(dir, origin, undefined, absent);
  device.state.pins.push({ account: "42", invitation: "invitation", phone: "phone" });
  device.save();
  const { state } = await profile(dir, origin, undefined, absent);
  recoverAccount(state, { revoked: false });
  assert.equal(state.account, undefined);
  const receipt = { account: "42", firstInvite: "invitation", revoked: true };
  assert.throws(() => recoverAccount(state, { revoked: true }));
  assert.throws(() => recoverAccount(state, { ...receipt, account: "99" }));
  assert.throws(() => recoverAccount(state, { ...receipt, firstInvite: "other" }));
  recoverAccount(state, receipt);
  await profile(dir, origin, state, absent);
  const rotated = await profile(dir, origin, undefined, absent);
  assert.equal(rotated.state.account, "42");
  assert.notEqual(rotated.state.computer, device.state.computer);
  assert.deepEqual(rotated.state.pins, []);
  assert.throws(() => recoverAccount(rotated.state, { ...receipt, account: "99" }));
});
