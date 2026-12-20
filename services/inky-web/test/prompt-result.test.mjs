import assert from "node:assert/strict";
import test from "node:test";
import { promptResult } from "../src/lib/prompt-result.ts";

const scope = ["view", "invitation", "share", "grant"];
const reload = () => promptResult(...scope);
const sent = () => {};
const old = { id: "A", status: "started" };

function tab(t) {
  const data = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else delete globalThis.sessionStorage;
  });
  return { data, storage };
}

test("reload before helper admission never turns an old receipt into a new success", t => {
  const { data } = tab(t);
  const page = reload();
  page.dispatch("A", sent);
  assert.equal(page.read(undefined, old), "started");
  assert.equal(data.size, 0);
  page.dispatch("B", () => assert.deepEqual([...data.values()], ["B"]));
  for (const after of [page, reload(), reload()]) {
    assert.equal(after.read(undefined, old), "uncertain");
    assert.equal(after.read("A"), "uncertain");
    assert.equal(after.read(undefined, { ...old, status: "rejected" }), "uncertain");
    assert.equal(after.read(), "uncertain");
    assert.equal(after.read("B", old), "sending");
    assert.equal(after.read(undefined, { id: "C", status: "started" }), "uncertain");
  }
  assert.deepEqual([...data.values()], ["B"]);
});

test("only the matching result resolves a reloaded command, once, in its exact scope", t => {
  const { data } = tab(t);
  for (const status of ["started", "steered", "stopped", "answered", "rejected", "uncertain"]) {
    const receipt = { id: crypto.randomUUID(), status };
    reload().dispatch(receipt.id, sent);
    for (let i = 0; i < scope.length; i++) {
      const unrelated = promptResult(...scope.with(i, "other"));
      assert.equal(unrelated.read(receipt.id), "other");
      assert.equal(unrelated.read(undefined, receipt), status === "uncertain" ? "previous" : undefined);
      assert.equal(data.size, 1);
    }
    assert.equal(reload().read(receipt.id), "sending");
    const resumed = reload();
    assert.equal(resumed.read(undefined, receipt), status);
    assert.equal(data.size, 0);
    assert.equal(resumed.read(undefined, receipt), status);
    assert.equal(resumed.read(undefined, old), undefined);
    assert.equal(reload().read(undefined, old), undefined);
  }
});

test("failed dispatch cannot invent a result or send an untraceable prompt", t => {
  const { data, storage } = tab(t);
  const page = reload();
  page.dispatch(old.id, sent);
  assert.equal(page.read(undefined, old), "started");
  assert.throws(() => page.dispatch("B", () => { throw new Error("socket"); }), /socket/);
  assert.equal(data.size, 0);
  assert.equal(page.read(undefined, old), undefined);
  page.dispatch("unresolved", sent);
  assert.throws(() => page.dispatch("C", () => { throw new Error("socket"); }), /socket/);
  assert.deepEqual([...data.values()], ["unresolved"]);
  assert.equal(reload().read(undefined, old), "uncertain");
  storage.setItem = () => { throw new Error("blocked storage"); };
  let sentCount = 0;
  assert.throws(() => page.dispatch("C", () => sentCount++), /blocked storage/);
  assert.equal(sentCount, 0);
  assert.equal(reload().read(undefined, old), "uncertain");
});
