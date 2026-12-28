// Check of the restart store of the hosted-agents plugin. The driver imports the
// plugin module and drives createRestarts with a fake host call. Each reply
// is delivered by the test, so a delayed reply, a remount, and a second click
// happen in the order that the test chooses. The clock is fake, so a wait
// ends at the deadline without real time.

import assert from "node:assert/strict";
import { rendered } from "./rendered.mjs";

const { createRestarts } = await rendered("hosted-agents");

const PUBKEY = "a".repeat(64);
const flush = () => new Promise((resolve) => setImmediate(resolve));

// A host call whose replies the test delivers. Each call is recorded with
// its body, so the test can count restart requests and waits.
function fakeHost() {
  const pending = [];
  const log = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const call = (op, body) => new Promise((resolve, reject) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const entry = {
      op,
      body,
      answer(value) { inFlight -= 1; resolve(value); },
      fail(err) { inFlight -= 1; reject(err); },
    };
    log.push(entry);
    pending.push(entry);
  });
  return {
    call,
    pending,
    get maxInFlight() { return maxInFlight; },
    restartStarts: () => log.filter((c) => c.op === "restart" && !("marker" in c.body)),
  };
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// A clock that moves only when the store sleeps.
function fakeClock() {
  let time = 0;
  return {
    now: () => time,
    sleep: async (ms) => { time += ms; },
    get time() { return time; },
  };
}

function newStore(host, clock, options = {}) {
  return createRestarts(host.call, {
    pollMs: 2000,
    waitMs: 60000,
    now: clock.now,
    sleep: clock.sleep,
    ...options,
  });
}

// Delivers one reply to the oldest pending call and lets the store run on.
async function reply(host, value) {
  const next = host.pending.shift();
  assert.ok(next, "a call was expected");
  next.answer(value);
  await flush();
  return next;
}

async function replyError(host, err) {
  const next = host.pending.shift();
  assert.ok(next, "a call was expected");
  next.fail(err);
  await flush();
  return next;
}

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test("a second click before the first reply sends no second restart", async () => {
  const host = fakeHost();
  const clock = fakeClock();
  const store = newStore(host, clock);
  store.start(PUBKEY);
  assert.equal(store.current(PUBKEY).phase, "starting", "the entry is reserved before the first await");
  store.start(PUBKEY);
  store.start(PUBKEY);
  assert.equal(host.restartStarts().length, 1, "only one restart request");
});

test("a reserved entry is disabled, and a remount sees the same reservation", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  const seen = [];
  const stop = store.subscribe(PUBKEY, (snap) => seen.push(snap.phase));
  stop();
  const late = [];
  store.subscribe(PUBKEY, (snap) => late.push(snap.phase));
  assert.deepEqual(late, ["starting"]);
});

test("a transient 500 during the wait is retried until confirmed", async () => {
  const host = fakeHost();
  const clock = fakeClock();
  const store = newStore(host, clock);
  store.start(PUBKEY);
  await reply(host, { ok: true, id: "x", marker: "100", state: "restarting", confirmed: false });
  assert.equal(store.current(PUBKEY).phase, "waiting");
  await replyError(host, httpError(500, "unit_state failed"));
  assert.equal(store.current(PUBKEY).phase, "waiting", "a 500 keeps the wait open");
  assert.match(store.current(PUBKEY).note, /unit_state failed/);
  await reply(host, { ok: true, marker: "100", state: "active", confirmed: false });
  await reply(host, { ok: true, marker: "250", state: "active", confirmed: true });
  assert.equal(store.current(PUBKEY).phase, "done");
  assert.equal(store.current(PUBKEY).note, "");
});

test("a 502 and a call with no answer are retried too", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await reply(host, { ok: true, marker: "100", state: "activating", confirmed: false });
  await replyError(host, httpError(502, "daemon did not answer"));
  assert.equal(store.current(PUBKEY).phase, "waiting");
  await replyError(host, new Error("network down"));
  assert.equal(store.current(PUBKEY).phase, "waiting");
  await reply(host, { ok: true, marker: "300", state: "active", confirmed: true });
  assert.equal(store.current(PUBKEY).phase, "done");
});

test("a 4xx refusal of the proxy ends the wait with its text", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await reply(host, { ok: true, marker: "100", state: "active", confirmed: false });
  await replyError(host, httpError(404, "no agent of the caller has this pubkey"));
  assert.equal(store.current(PUBKEY).phase, "done");
  assert.match(store.current(PUBKEY).note, /no agent of the caller/);
});

test("a remounted card gets the success update", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  const first = [];
  const stopFirst = store.subscribe(PUBKEY, (snap) => first.push(snap.phase));
  await reply(host, { ok: true, marker: "100", state: "restarting", confirmed: false });
  stopFirst();
  const second = [];
  store.subscribe(PUBKEY, (snap) => second.push(snap.phase));
  await reply(host, { ok: true, marker: "250", state: "active", confirmed: true });
  assert.equal(second.at(-1), "done", `the new card saw ${JSON.stringify(second)}`);
  assert.equal(first.at(-1), "waiting", "the old card stopped at its last update");
});

test("a remount during the wait starts no second loop", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await reply(host, { ok: true, marker: "100", state: "restarting", confirmed: false });
  store.subscribe(PUBKEY, () => {});
  store.subscribe(PUBKEY, () => {});
  assert.equal(host.pending.length, 1, "one wait call is in flight");
  assert.equal(host.maxInFlight, 1);
  await reply(host, { ok: true, marker: "250", state: "active", confirmed: true });
  assert.equal(host.maxInFlight, 1);
});

test("a lost start reply reports an unknown outcome, not a refusal", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await replyError(host, new Error("network down"));
  assert.equal(host.restartStarts().length, 1, "no second restart");
  assert.match(store.current(PUBKEY).note, /outcome is unknown/);
  assert.doesNotMatch(store.current(PUBKEY).note, /not started/);
});

test("a start answer with no marker reports an unknown outcome", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await reply(host, { ok: true, id: "x", confirmed: false });
  assert.equal(host.restartStarts().length, 1, "no second restart");
  assert.match(store.current(PUBKEY).note, /outcome is unknown/);
  assert.doesNotMatch(store.current(PUBKEY).note, /not started/);
});

test("a 4xx refusal of the start call reports that nothing was restarted", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await replyError(host, httpError(404, "no agent of the caller has this pubkey"));
  assert.match(store.current(PUBKEY).note, /not started/);
});

test("a 500 on the restart call is not retried, and the outcome is unknown", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await replyError(host, httpError(500, "failed to restart"));
  assert.equal(host.restartStarts().length, 1, "no second restart");
  assert.equal(store.current(PUBKEY).phase, "done");
  assert.match(store.current(PUBKEY).note, /outcome is unknown/);
});

test("the wait ends at the deadline with the last unit state", async () => {
  const host = fakeHost();
  const clock = fakeClock();
  const store = newStore(host, clock);
  store.start(PUBKEY);
  await reply(host, { ok: true, marker: "100", state: "restarting", confirmed: false });
  while (store.current(PUBKEY).phase === "waiting") {
    await reply(host, { ok: true, marker: "100", state: "activating", confirmed: false });
  }
  assert.equal(store.current(PUBKEY).phase, "done");
  assert.match(store.current(PUBKEY).note, /not confirmed\. Last unit state: activating/);
  assert.ok(clock.time >= 60000, `waited until the deadline, at ${clock.time}`);
});

test("a confirmation needs the active state, not only a new marker", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await reply(host, { ok: true, marker: "100", state: "restarting", confirmed: false });
  await reply(host, { ok: true, marker: "300", state: "activating", confirmed: false });
  assert.equal(store.current(PUBKEY).phase, "waiting");
  assert.equal(store.current(PUBKEY).state, "activating");
});

for (const [name, fn] of cases) {
  await fn();
  console.log(`ok - ${name}`);
}
console.log(`ok - ${cases.length} cases`);
