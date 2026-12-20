import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import test from "node:test";
import { commandLifetime, controlLifetime, control } from "../src/control.ts";

// Pi Remote's delayed/deferred submission fixture, with a second pause at
// Inky's live connection check. Only a ticket can enter either pause.
function fixture(defer = false, inline = false) {
  const events = {}, receipts = [], tickets = [], checks = [];
  let run, release, idle, preparing = false;
  const ctx = {
    get signal() { return run?.signal; }, isIdle: () => !run && !preparing,
    hasPendingMessages: () => !!ctx.pending,
    // Like Pi, a new wait during agent_settled returns immediately.
    waitForIdle: () => ctx.isIdle() ? Promise.resolve() : (idle ??= Promise.withResolvers()).promise,
    ui: {
      getEditorText: () => ctx.draft ?? "", notify() {},
      onTerminalInput(fn) {
        assert(!ctx.terminal);
        ctx.terminal = fn;
        return () => { ctx.terminal = undefined; };
      },
    },
    abort() {
      if (ctx.pending) ctx.draft = [ctx.pending, ctx.draft].filter(Boolean).join("\n\n");
      ctx.pending = undefined;
      run.abort();
    },
  };
  const emit = (name, event = {}) => events[name]?.(event, ctx);
  const start = () => { preparing = false; run = new AbortController(); emit("agent_start"); };
  const beginSettlement = () => {
    const aborted = !!run?.signal.aborted;
    emit("agent_end"); run = undefined; emit("agent_settled", { aborted });
  };
  const finishSettlement = () => { idle?.resolve(); idle = undefined; };
  const settle = () => { beginSettlement(); finishSettlement(); };
  const deliver = async message => {
    emit("message_start", { message });
    const final = await emit("message_end", { message });
    return final?.message.content ?? message.content;
  };
  const user = text => deliver({ role: "user", content: text });
  const pi = {
    on(name, fn) { events[name] = fn; return () => { delete events[name]; }; },
    sendMessage(value, options) {
      assert.deepEqual(options, { triggerTurn: true });
      tickets.push(value);
      const message = { role: "custom", ...value };
      preparing = !defer;
      const prepare = () => emit("before_agent_start", { messageType: "custom", message });
      if (inline) prepare();
      release = () => {
        run = new AbortController();
        if (!inline) prepare();
        preparing = false;
        emit("agent_start");
        return deliver(message);
      };
    },
  };
  const send = ({ receipt, check }) => {
    if (receipt) receipts.push(receipt);
    if (check) checks.push(check);
    return true;
  };
  const remote = control(pi, send, () => ctx.ask);
  const grant = { id: "grant", until: Date.now() + controlLifetime };
  remote.observe(ctx);
  remote.bind("share", grant);
  const execute = async (change = {}, ready = async () => true) => {
    const id = change.id ?? crypto.randomUUID();
    await remote.execute({ id, share: "share", run: remote.run, text: "private request", grant: grant.id, issued: Date.now(), ...change }, ctx, ready);
    return id;
  };
  return { execute, start, settle, beginSettlement, finishSettlement, emit, user, tickets, receipts, checks, remote, grant, ctx,
    release: () => release(),
    failPreparation() { preparing = false; finishSettlement(); },
    reload(reinstall = true) {
      remote.bind();
      for (const key of Object.keys(events)) delete events[key];
      if (reinstall) control(pi, send).bind("share", grant);
    } };
}

const turn = { outcome: "completed", entries: [{ type: "custom", customType: "earlier" }], context: { pendingMessages: [] } };
const stop = { action: "stop", text: undefined };
const steer = { action: "steer" };

test("a response needs the exact live form, approval and run after confirmation; no replay or editor input", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 100000 });
  for (const event of ["accepted", "invalid", "desk", "replacement", "withdraw", "expired", "abort", "disconnect", "timeout"]) {
    const f = fixture();
    f.start();
    f.emit("ui_prompt_start");
    f.ctx.draft = "Keep this draft";
    const delivered = [];
    const questionnaire = crypto.randomUUID();
    f.ctx.ask = { view: { id: questionnaire }, respond(id, value) {
      delivered.push([id, value]);
      return event !== "invalid";
    } };
    const request = { id: crypto.randomUUID(), action: "answer", questionnaire, text: undefined, response: { cancelled: true } };
    for (const change of [{ text: "prompt" }, { questionnaire: crypto.randomUUID() }, { response: null },
      { response: { answers: [{ custom: "🦊".repeat(250) }] } }]) {
      await f.execute({ ...request, ...change, id: crypto.randomUUID() });
      assert.equal(f.receipts.pop().status, "rejected");
    }
    const done = f.execute(request);
    assert.deepEqual(f.checks, [request.id]);
    if (event === "desk") f.emit("ui_prompt_end");
    if (event === "replacement") f.ctx.ask.view.id = crypto.randomUUID();
    if (event === "withdraw") f.remote.bind();
    if (event === "expired") f.grant.until = Date.now();
    if (event === "abort") f.ctx.abort();
    if (event === "disconnect") f.remote.reply(request.id, "grant", false);
    if (event === "timeout") t.mock.timers.setTime(Date.now() + commandLifetime);
    f.remote.reply(request.id, "grant", true);
    await done;
    assert.equal(f.receipts[0].status === "answered", event === "accepted", event);
    await f.execute(request);
    assert.equal(f.receipts.at(-1).status, "rejected");
    assert.deepEqual(delivered, ["accepted", "invalid"].includes(event) ? [[questionnaire, request.response]] : [], event);
    assert.equal(f.ctx.draft, "Keep this draft");
    assert.deepEqual(f.tickets, []);
  }
});

test("steer joins the next completed turn once, preserving earlier boundary proposals", async () => {
  const f = fixture();
  f.start();
  const id = await f.execute(steer);
  assert.deepEqual(f.checks, []);
  const delivery = f.emit("turn_end", turn);
  assert.deepEqual(f.checks, [id]);
  f.remote.reply(id, "other", true);
  assert.deepEqual(f.receipts, []);
  f.remote.reply(id, "grant", true);
  assert.deepEqual(await delivery, { continue: true, entries: [...turn.entries,
    { type: "custom_message", customType: "inky-steer", display: true, content: "private request", details: "accepted" }] });
  assert.deepEqual(f.receipts, [{ id, status: "steered" }]);
  await f.execute({ ...steer, id });
  assert.equal(f.receipts.at(-1).status, "rejected");
  assert.equal(f.emit("turn_end", turn), undefined);
  assert.deepEqual(f.tickets, []);
});

test("steer cannot cross a failed turn, a queue or the original deadline, even if the timer is late", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  for (const reason of ["error", "aborted", "queue", "pending", "timeout", "sleep", "dialog", "compaction", "new run"]) {
    const f = fixture();
    f.start();
    const id = await f.execute({ ...steer, issued: Date.now() - commandLifetime + 50 });
    if (reason === "queue") f.ctx.pending = "desk";
    if (reason === "timeout") t.mock.timers.tick(50);
    if (reason === "sleep") t.mock.timers.setTime(Date.now() + 50);
    if (reason === "dialog") { f.emit("ui_prompt_start"); f.emit("ui_prompt_end"); }
    if (reason === "compaction") { f.emit("session_before_compact"); f.emit("session_compact_failed"); }
    if (reason === "new run") { f.settle(); f.start(); }
    const outcome = reason === "error" || reason === "aborted" ? reason : "completed";
    const context = { pendingMessages: reason === "pending" ? [{}] : [] };
    assert.equal(await f.emit("turn_end", { ...turn, outcome, context }), undefined, reason);
    assert.deepEqual(f.receipts, [{ id, status: "rejected" }], reason);
    assert.deepEqual(f.checks, []);
    assert(!f.ctx.signal.aborted);
  }
});

test("a missing confirmation releases the turn and a late reply cannot replay the steer", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  const f = fixture();
  f.start();
  const id = await f.execute(steer);
  const delivery = f.emit("turn_end", turn);
  t.mock.timers.tick(10000);
  assert.equal(await delivery, undefined);
  f.remote.reply(id, "grant", true);
  assert.equal(f.emit("turn_end", turn), undefined);
  assert.deepEqual(f.receipts, [{ id, status: "rejected" }]);
  assert(!f.ctx.signal.aborted);
});

test("stop waits for an aborted settlement and never reports a different run as stopped", async () => {
  for (const reason of ["settled", "replacement", "not aborted"]) {
    const f = fixture();
    f.start();
    const id = crypto.randomUUID();
    const delivery = f.execute({ ...stop, id });
    assert.deepEqual(f.checks, [id]);
    assert(!f.ctx.signal.aborted);
    f.remote.reply(id, "grant", true);
    await delivery;
    assert(f.ctx.signal.aborted);
    f.emit("agent_end");
    assert.deepEqual(f.receipts, []);
    if (reason === "replacement") f.start();
    f.emit("agent_settled", { aborted: reason !== "not aborted" });
    assert.deepEqual(f.receipts, [{ id, status: reason === "settled" ? "stopped" : "uncertain" }]);
  }
});

test("a desk steer during preparation blocks Stop through agent_start and retries until settlement", async () => {
  const f = fixture();
  f.emit("before_agent_start", { messageType: "user", prompt: "desk run" });
  f.emit("input", { source: "interactive", streamingBehavior: "steer" });
  // A later input hook still has the text; the queue and editor are empty.
  for (const stage of ["startup", "retry"]) {
    f.start();
    const id = crypto.randomUUID();
    const delivery = f.execute({ ...stop, id });
    f.remote.reply(id, "grant", true);
    await delivery;
    assert(!f.ctx.signal.aborted, stage);
    assert.deepEqual(f.receipts.shift(), { id, status: "rejected" });
    if (stage === "startup") f.emit("agent_end");
  }
  f.settle();
  await flush();
  f.start();
  const id = crypto.randomUUID();
  const delivery = f.execute({ ...stop, id });
  f.remote.reply(id, "grant", true);
  await delivery;
  f.settle();
  assert.deepEqual(f.receipts, [{ id, status: "stopped" }]);
});

test("Stop refuses a desk submission in a later input hook until a fresh run", async () => {
  for (const streamingBehavior of ["steer", "followUp"]) {
    const f = fixture();
    f.start();
    assert.equal(f.emit("input", { source: "interactive", streamingBehavior }), undefined);
    // A later hook is still preparing the input: no draft or queue yet.
    const attempt = async () => {
      const id = crypto.randomUUID();
      const delivery = f.execute({ ...stop, id });
      f.remote.reply(id, "grant", true);
      await delivery;
      assert.deepEqual(f.receipts.shift(), { id, status: "rejected" });
      assert(!f.ctx.signal.aborted);
    };
    await attempt();
    f.ctx.pending = "desk";
    await attempt();
    f.ctx.pending = undefined;
    await f.user("desk");
    await attempt(); // no reliable signal that every input hook finished
    f.settle();
    await flush();
    f.start();
    const id = crypto.randomUUID();
    const delivery = f.execute({ ...stop, id });
    f.remote.reply(id, "grant", true);
    await delivery;
    assert(f.ctx.signal.aborted);
    f.settle();
    assert.deepEqual(f.receipts, [{ id, status: "stopped" }]);
  }
});

test("desk submissions wait for Stop cleanup, even after the receipt expires", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  for (const streamingBehavior of ["steer", "followUp"]) {
    for (const expired of [false, true]) {
      const f = fixture();
      f.start();
      const desk = { source: "interactive", streamingBehavior };
      f.ctx.pending = "before stop";
      const refused = await f.execute(stop);
      assert.deepEqual(f.receipts.shift(), { id: refused, status: "rejected" });
      assert.equal(f.ctx.pending, "before stop");
      f.ctx.pending = undefined;
      const id = crypto.randomUUID();
      const delivery = f.execute({ ...stop, id });
      f.remote.reply(id, "grant", true);
      await delivery;
      assert(f.ctx.signal.aborted);
      if (expired) t.mock.timers.tick(10000);
      assert.equal(f.emit("input", { ...desk, source: "extension" }), undefined);
      const resumed = [];
      const submit = async () => { await f.emit("input", desk); resumed.push(f.ctx.isIdle()); };
      const during = submit();
      await flush();
      assert.deepEqual(resumed, []);
      f.beginSettlement();
      const late = submit();
      await flush();
      assert.deepEqual(resumed, []);
      assert.deepEqual(f.receipts, [{ id, status: expired ? "uncertain" : "stopped" }]);
      f.finishSettlement();
      await Promise.all([during, late]);
      assert.deepEqual(resumed, [true, true]);
      f.start();
      assert.equal(f.emit("input", desk), undefined);
    }
  }
});

test("a deferred run accepts steering while earlier Stop submissions still wait for idle", async () => {
  const f = fixture();
  f.start();
  const id = crypto.randomUUID();
  const delivery = f.execute({ ...stop, id });
  f.remote.reply(id, "grant", true);
  await delivery;
  const desk = { source: "interactive", streamingBehavior: "steer" };
  let resumed = false;
  const held = f.emit("input", desk).then(() => { resumed = true; });
  f.beginSettlement();
  // Pi starts a deferred action before it resolves the original idle wait.
  f.start();
  assert.equal(f.emit("input", desk), undefined);
  await flush();
  assert(!resumed);
  f.settle();
  await held;
  assert(resumed);
  assert.deepEqual(f.receipts, [{ id, status: "stopped" }]);
});

for (const command of [steer, stop]) {
  test(`${command.action} requires an active, matching and unblocked run`, async () => {
    const f = fixture();
    await f.execute(command);
    f.start();
    const run = f.remote.run;
    f.settle(); f.start();
    for (const change of [{ run }, { grant: "other" }, { share: "other" }, { issued: Date.now() - commandLifetime },
      { action: "invalid" }, { text: "\x1b" }]) await f.execute({ ...command, ...change });
    f.emit("ui_prompt_start"); await f.execute(command); f.emit("ui_prompt_end");
    f.emit("session_before_compact"); await f.execute(command); f.emit("session_compact");
    f.ctx.pending = "queued"; await f.execute(command);
    f.ctx.pending = undefined; f.ctx.draft = "draft"; await f.execute(command);
    assert.equal(f.receipts.length, 11);
    assert(f.receipts.every(r => r.status === "rejected"));
    assert.deepEqual(f.checks, []);
    assert(!f.ctx.signal.aborted);
  });

  test(`${command.action} rechecks desk input, run and control at final confirmation`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
    for (const reason of ["queue", "draft", "both", "input", "dialog", "compaction", "disconnect", "expire", "stale",
      "replace", "unshare", "new run", "tree", "escape"]) {
      const f = fixture();
      f.start();
      const id = crypto.randomUUID();
      const submission = f.execute({ ...command, id });
      const delivery = command === steer ? f.emit("turn_end", turn) : submission;
      assert.deepEqual(f.checks, [id]);
      const queued = reason === "queue" || reason === "both";
      const draft = reason === "draft" || reason === "both";
      if (queued) f.ctx.pending = "queued";
      if (draft) f.ctx.draft = "draft";
      if (reason === "input") f.emit("input", { source: "interactive", streamingBehavior: "steer" });
      if (reason === "dialog") f.emit("ui_prompt_start");
      if (reason === "compaction") f.emit("session_before_compact");
      if (reason === "disconnect") f.remote.reply(id, "grant", false);
      if (reason === "expire") t.mock.timers.setTime(f.grant.until);
      if (reason === "stale") t.mock.timers.setTime(Date.now() + commandLifetime);
      if (reason === "replace") f.remote.bind("share", { ...f.grant, id: "other" });
      if (reason === "unshare") f.remote.bind();
      if (reason === "new run") { f.settle(); f.start(); }
      if (reason === "tree") f.emit("session_tree");
      if (reason === "escape") f.ctx.abort();
      f.remote.reply(id, "grant", true);
      assert.equal(await delivery, command === steer ? undefined : id, reason);
      assert.equal(f.ctx.signal.aborted, reason === "escape", reason);
      assert.equal(f.ctx.pending, queued ? "queued" : undefined);
      assert.equal(f.ctx.ui.getEditorText(), draft ? "draft" : "");
      assert.equal(f.receipts.length, 1);
      assert(["rejected", "uncertain"].includes(f.receipts[0].status), reason);
      assert.equal(f.emit("turn_end", turn), undefined);
    }
  });
}

test("only the matching live confirmation releases text once", async () => {
  const f = fixture();
  const id = await f.execute();
  assert.equal(f.ctx.isIdle(), false);
  assert.equal(f.tickets[0].customType, "inky-prompt");
  assert.equal(f.tickets[0].content, "[Remote prompt]");
  assert.match(f.tickets[0].details, /^[\w-]{36}$/);
  const delivery = f.release();
  assert.deepEqual(f.checks, [id]);
  f.remote.reply("other", "grant", true);
  f.remote.reply(id, "other", true);
  assert.deepEqual(f.receipts, []);
  f.remote.reply(id, "grant", true);
  assert.equal(await delivery, "private request");
  assert.deepEqual(f.receipts, [{ id, status: "started" }]);
  assert.equal(f.ctx.terminal, undefined);
  f.settle();
  await f.execute({ id });
  assert.equal(f.receipts.at(-1).status, "rejected");
  assert.equal(f.tickets.length, 1);
});

test("preparation may run inside sendMessage or after it, with or without cancellation", async () => {
  for (const inline of [true, false]) {
    for (const cancel of [true, false]) {
      const f = fixture(false, inline);
      const id = await f.execute();
      if (cancel) f.remote.reply(id, "grant", false);
      const delivery = f.release();
      f.remote.reply(id, "grant", true);
      assert.equal(await delivery, cancel ? "[Remote prompt cancelled]" : "private request");
      assert.equal(f.ctx.signal.aborted, cancel);
      assert.equal(f.receipts.length, 1);
      assert.equal(f.receipts[0].status, cancel ? "uncertain" : "started");
      f.settle();
    }
  }
});

test("Escape ends confirmation without a phone reply; late desk input waits for settlement", async () => {
  for (const streamingBehavior of ["steer", "followUp"]) {
    const f = fixture();
    const id = await f.execute();
    const delivery = f.release();
    f.ctx.abort();
    const late = f.emit("input", { source: "interactive", streamingBehavior, text: "late desk input" });
    assert(late instanceof Promise);
    f.ctx.pending = "already queued";
    f.ctx.draft = "draft";
    assert.equal(await delivery, "[Remote prompt cancelled]");
    assert.equal(f.ctx.draft, "already queued\n\ndraft");
    const accepted = { type: "custom_message", customType: "inky-prompt", details: "accepted", id: "keep" };
    const target = { ...accepted, id: "discard", details: f.tickets[0].details };
    const context = { contextEntries: [accepted, target].map(sourceEntry => ({ sourceEntry })) };
    assert.deepEqual(f.emit("turn_end", { entries: [], context }).entries,
      [{ type: "context_edit", targetId: "discard", replacement: null }]);
    f.settle();
    await late;
    f.start();
    f.remote.reply(id, "grant", true);
    assert.equal(await f.user("late desk input"), "late desk input");
    assert(!f.ctx.signal.aborted);
    assert.deepEqual(f.receipts, [{ id, status: "rejected" }]);
  }
});

test("interactive submissions stay outside the phone run from reservation through cancellation cleanup", async () => {
  for (const phase of ["preparing", "confirming", "revoked", "shutdown", "failed preparation"]) {
    const f = fixture();
    const id = await f.execute();
    const confirming = phase === "confirming" || phase === "revoked";
    const delivery = confirming && f.release();
    if (phase === "revoked") f.remote.bind();
    const desk = f.emit("input", { source: "interactive", streamingBehavior: "steer", text: "desk" });
    assert(desk instanceof Promise, phase);
    let resumed = false;
    desk.then(() => { resumed = true; });
    assert.equal(f.emit("input", { source: "extension", streamingBehavior: "steer" }), undefined);
    if (phase === "shutdown") f.emit("session_shutdown");
    else if (phase === "failed preparation") f.failPreparation();
    else {
      assert.equal(await (delivery || f.release()), "[Remote prompt cancelled]");
      assert(f.ctx.signal.aborted);
      assert(!resumed, phase);
      f.settle();
    }
    await desk;
    assert(resumed);
    f.remote.reply(id, "grant", true);
    assert.equal(f.receipts.length, 1);
    assert.notEqual(f.receipts[0].status, "started");
  }
});

test("no phone trigger can be deferred while desk settlement or its cleanup is pending", async () => {
  const f = fixture();
  f.start();
  f.beginSettlement();
  assert(f.ctx.isIdle());
  await f.execute();
  assert.deepEqual(f.tickets, []);
  assert.equal(f.receipts[0].status, "rejected");
  assert.equal(f.emit("input", { source: "interactive", streamingBehavior: "steer" }), undefined);
  f.finishSettlement();
  await Promise.resolve();
  await f.execute();
  assert.equal(f.tickets.length, 1);
  f.failPreparation();
  await Promise.resolve();
  assert.equal(f.receipts[1].status, "rejected");
  assert.equal(f.emit("input", { source: "interactive", streamingBehavior: "steer" }), undefined);
  const id = await f.execute();
  const delivery = f.release();
  f.remote.reply(id, "grant", true);
  assert.equal(await delivery, "private request");
  f.settle();
});

test("only the busy-time idle promise releases cancelled desk input, not any lifecycle hook", async () => {
  for (const stage of ["prepare", "confirm", "abort", "revoked", "cleanup"]) {
    for (const streamingBehavior of ["steer", "followUp"]) {
      const f = fixture();
      const id = await f.execute();
      const delivery = stage !== "prepare" && f.release();
      if (stage === "abort" || stage === "cleanup") f.ctx.abort();
      if (stage === "revoked") f.remote.bind();
      const order = [];
      const desk = async () => {
        await f.emit("input", { source: "interactive", streamingBehavior });
        order.push("next desk hook");
      };
      const early = stage !== "cleanup" && desk();
      assert.equal(await (delivery || f.release()), "[Remote prompt cancelled]");
      f.beginSettlement();
      assert(f.ctx.isIdle());
      assert(!f.remote.available(f.ctx));
      await f.ctx.waitForIdle(); // too late to register a new waiter
      const submitted = early || desk(); // a delayed earlier hook may only now reach Inky
      f.remote.reply(id, "grant", true);
      await flush();
      assert.deepEqual(order, [], stage);
      if (stage !== "revoked") await f.execute();
      assert.equal(f.tickets.length, 1);
      order.push("last settlement hook");
      await flush();
      assert.equal(order.length, 1);
      order.push("deferred cleanup");
      f.finishSettlement();
      await submitted;
      assert(f.remote.available(f.ctx));
      assert.deepEqual(order, ["last settlement hook", "deferred cleanup", "next desk hook"]);
      assert(!f.receipts.some(r => r.status === "started"));
    }
  }
});

test("a detached idle waiter cannot release a new session's desk input", async () => {
  const f = fixture();
  const old = Promise.withResolvers();
  f.ctx.waitForIdle = () => old.promise;
  await f.execute();
  const first = f.emit("input", { source: "interactive", streamingBehavior: "steer" });
  f.emit("session_shutdown");
  await first;
  f.failPreparation();
  const current = Promise.withResolvers();
  f.ctx.waitForIdle = () => current.promise;
  f.remote.observe(f.ctx);
  f.remote.bind("share", f.grant);
  await f.execute();
  let resumed = false;
  const second = f.emit("input", { source: "interactive", streamingBehavior: "followUp" }).then(() => { resumed = true; });
  old.resolve();
  await flush();
  assert(!resumed);
  f.failPreparation();
  current.resolve();
  await second;
  assert(resumed);
  assert.equal(f.receipts.length, 2);
});

test("accepted prompts allow normal desk input but keep other phone prompts out through cleanup", async () => {
  const f = fixture();
  const id = await f.execute();
  const delivery = f.release();
  f.remote.reply(id, "grant", true);
  assert.equal(await delivery, "private request");
  assert.equal(f.emit("input", { source: "interactive", streamingBehavior: "steer" }), undefined);
  f.beginSettlement();
  await f.execute();
  assert.equal(f.tickets.length, 1);
  f.finishSettlement();
  await flush();
  await f.execute();
  assert.equal(f.tickets.length, 2);
  f.failPreparation();
});

test("only accepted Inky messages enter later model requests", () => {
  const f = fixture();
  const desk = { role: "user", content: "[Remote prompt cancelled]" };
  const other = { role: "custom", customType: "other", content: "text" };
  const phone = { ...other, customType: "inky-prompt", details: "accepted" };
  const messages = [desk, other, phone, { ...phone, details: undefined }, { ...phone, details: crypto.randomUUID() }];
  assert.deepEqual(f.emit("context", { messages }).messages, [desk, other, phone]);
});

test("cancellation or desk activity during admission cannot release a delayed probe", async () => {
  for (const reason of ["disconnect", "desk", "keys", "draft", "busy", "replace", "failure"]) {
    const f = fixture();
    const probe = Promise.withResolvers();
    const id = crypto.randomUUID();
    const pending = f.execute({ id }, () => probe.promise);
    if (reason === "disconnect") f.remote.reply(id, "grant", false);
    if (reason === "desk") f.emit("input", { source: "interactive", text: "desk" });
    if (reason === "keys") assert.equal(f.ctx.terminal("\r"), undefined);
    if (reason === "draft") f.ctx.draft = "local";
    if (reason === "busy") f.start();
    if (reason === "replace") f.remote.bind("share", { ...f.grant, id: "new" });
    if (reason === "failure") probe.reject(new Error("unavailable"));
    else probe.resolve(true);
    await pending;
    assert.deepEqual(f.tickets, [], reason);
    assert.equal(f.ctx.terminal, undefined);
    assert.equal(f.receipts.length, 1);
    assert(!f.ctx.signal?.aborted);
  }
});

test("refuse stale, malformed, busy, queued, blocked and draft inputs before submission", async () => {
  const f = fixture();
  for (const change of [{ run: "old" }, { grant: "other" }, { share: "other" }, { issued: Date.now() - commandLifetime },
    { issued: Date.now() + 30000 }, { text: "\n" }, { text: "\x1b[2J" }, { text: "é".repeat(500) }]) await f.execute(change);
  f.emit("session_before_compact"); await f.execute(); f.emit("session_compact");
  f.emit("ui_prompt_start"); await f.execute(); f.emit("ui_prompt_end");
  f.ctx.pending = "queued"; f.ctx.draft = "draft"; await f.execute();
  assert.equal(f.ctx.pending, "queued");
  assert.equal(f.ctx.draft, "draft");
  f.ctx.pending = undefined;
  f.ctx.draft = " "; await f.execute(); f.ctx.draft = "";
  f.start(); await f.execute();
  assert.equal(f.receipts.length, 13);
  assert(f.receipts.every(r => r.status === "rejected"));
  assert.deepEqual(f.tickets, []);
});

test("deferred input outside the submission and reload without Inky can only resume opaque tickets", async () => {
  const deferred = fixture(true);
  await deferred.execute();
  assert.equal(await deferred.release(), "[Remote prompt cancelled]");
  assert(deferred.ctx.signal.aborted);
  assert.equal(deferred.receipts[0].status, "rejected");
  const target = { type: "custom_message", customType: "inky-prompt", details: deferred.tickets[0].details, id: "deferred" };
  const other = { ...target, details: "accepted", id: "keep" };
  const context = { contextEntries: [target, other].map(sourceEntry => ({ sourceEntry })) };
  assert.deepEqual(deferred.emit("turn_end", { entries: [], context }).entries,
    [{ type: "context_edit", targetId: "deferred", replacement: null }]);
  const f = fixture();
  await f.execute();
  f.reload(false);
  assert.equal(await f.release(), "[Remote prompt]");
  assert(!f.receipts.some(r => r.status === "started"));
});

for (const stage of ["before startup", "during final delivery"]) {
  test(`loss of authority or competing input ${stage} cannot release text or touch later runs`, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
    for (const reason of ["disconnect", "grant", "stale", "timeout", "sleep", "replacement", "desk", "keys", "queue", "draft", "both", "reload", "tree", "dialog", "compaction", "unshare"]) {
      const f = fixture();
      const id = await f.execute();
      const delivery = stage === "during final delivery" && f.release();
      if (reason === "disconnect") f.remote.reply(id, "grant", false);
      if (reason === "grant") t.mock.timers.setTime(f.grant.until);
      if (reason === "stale") t.mock.timers.setTime(Date.now() + commandLifetime);
      if (reason === "timeout") t.mock.timers.tick(10000);
      if (reason === "sleep") t.mock.timers.setTime(Date.now() + 10000);
      if (reason === "replacement") f.remote.bind("share", { ...f.grant, id: "replacement" });
      if (reason === "unshare") f.remote.bind();
      const queued = reason === "queue" || reason === "both";
      const draft = reason === "draft" || reason === "both";
      if (queued) {
        f.emit("input", { source: "interactive", text: "queued", streamingBehavior: "steer" });
        f.ctx.pending = "queued";
      }
      if (draft) f.ctx.draft = "desk draft";
      if (reason === "desk") f.emit("input", { source: "interactive", text: "private request" });
      if (reason === "keys") assert.equal(f.ctx.terminal("\r"), undefined);
      if (reason === "tree") f.emit("session_tree");
      if (reason === "dialog") f.emit("ui_prompt_start");
      if (reason === "compaction") f.emit("session_before_compact");
      if (reason === "reload") f.reload();
      f.remote.reply(id, "grant", true);
      assert.equal(await (delivery || f.release()), "[Remote prompt cancelled]", reason);
      assert(f.ctx.signal.aborted, reason);
      assert.equal(f.ctx.terminal, undefined);
      assert.equal(f.ctx.hasPendingMessages(), false);
      assert.equal(f.ctx.ui.getEditorText(), [queued && "queued", draft && "desk draft"].filter(Boolean).join("\n\n"));
      assert.equal(f.receipts.length, 1);
      assert.notEqual(f.receipts[0].status, "started", reason);
      if (queued || draft || reason === "desk" || reason === "keys") assert.equal(f.receipts[0].status, "rejected");
      f.settle();
      f.start();
      assert.equal(await f.user("desk"), "desk");
      assert(!f.ctx.signal.aborted);
    }
  });
}
