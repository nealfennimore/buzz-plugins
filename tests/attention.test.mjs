// Checks of the plugin attention. The driver loads the plugin the way Buzz
// Desktop does: it imports the module and calls apply(ctx) with the host
// API (react, host.runCommand, pages). The fake React records the element
// tree. The driver also drives the restart store with a fake host call and
// a fake clock.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { configured, settings } from "./plugins.mjs";

const { apply, createRestarts } = await configured("attention");
const closers = [];
after(() => { for (const close of closers) close(); });

// Elements are { type, props, children }. Strings are text nodes.
function createElement(type, props, ...children) {
  return {
    type,
    props: props ?? {},
    children: children.flat().filter((child) => child != null && child !== false)
      .map((child) => (typeof child === "number" ? String(child) : child)),
  };
}

function nodes(node, type) {
  if (!node || typeof node === "string") return [];
  return [...(node.type === type ? [node] : []), ...node.children.flatMap((child) => nodes(child, type))];
}

function all(node) {
  if (!node || typeof node === "string") return [];
  return [node, ...node.children.flatMap(all)];
}

function textOf(node) {
  if (typeof node === "string") return node;
  return (node.children ?? []).map(textOf).join("");
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const alerts = (tree) => nodes(tree, "p").filter((node) => node.props.role === "alert").map(textOf);
const buttonIn = (node) => nodes(node, "button")[0];
const ownerLine = (tree) => nodes(tree, "p").find((node) =>
  textOf(node).startsWith("Owner pause") || textOf(node).startsWith("Paused by owner"));
const interestLine = (tree) => nodes(tree, "p").find((node) =>
  node !== ownerLine(tree) && (textOf(node).endsWith("Pause") || textOf(node).endsWith("Resume")));

const PUBKEY = "b".repeat(64);
const NOW = 1800000000;
const WAKE = NOW - 600;

function watch(changes = {}) {
  return {
    id: "watch-1", type: "timer", status: "active", used: 1, max_occurrences: 5,
    next_fire_at: NOW, interest: "interest-1", source: "relay", ...changes,
  };
}

function viewOf(changes = {}) {
  return {
    queue_length: 2, running: 1,
    budget: { hour: { used: 1, max: 10 }, day: { used: 3, max: 100 } },
    owner_paused: false,
    interests: [{ id: "interest-1", title: "Ops", status: "active", owner_paused: false }],
    watches: [watch()],
    truncated: false,
    last_wakes: [{ task_id: "task-1", status: "done", ended_at: WAKE, queued_at: WAKE - 60 }],
    ...changes,
  };
}

function agent(changes = {}) {
  return { id: "agent-1", name: "builder", pubkey: PUBKEY, view: viewOf(), ...changes };
}

const answer = (agents) => ({ ok: true, agents });

// Opens the Attention page with a fake host command. Each answer is the
// object of the next call, or a string.
async function open(answers) {
  const calls = [];
  const state = [];
  let cursor = 0;
  let effect;
  let component;
  let turn = 0;

  await apply({
    react: {
      createElement,
      Fragment: "Fragment",
      useState(initial) {
        const index = cursor++;
        if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
        return [state[index], (value) => {
          state[index] = typeof value === "function" ? value(state[index]) : value;
        }];
      },
      useRef(initial) {
        const index = cursor++;
        if (!(index in state)) state[index] = { current: initial };
        return state[index];
      },
      useEffect: (callback) => { effect = callback; },
    },
    host: {
      async runCommand(command, input) {
        assert.equal(command, "hosted");
        const request = JSON.parse(input);
        calls.push(request);
        const output = answers[Math.min(turn, answers.length - 1)];
        turn += 1;
        return typeof output === "string" ? output : JSON.stringify(output);
      },
    },
    pages: { register: (definition) => { component = definition.component; } },
  });

  const render = () => {
    cursor = 0;
    return component();
  };
  render();
  const stop = effect();
  closers.push(() => { if (typeof stop === "function") stop(); });
  await flush();
  const result = {
    calls,
    render,
    get tree() { return render(); },
  };
  return result;
}

test("the page reads the attention view and shows the agents", async () => {
  const page = await open([answer([agent()])]);
  assert.deepEqual(page.calls, [{ op: "attention", body: { action: "view" } }]);
  const text = textOf(page.tree);
  assert.match(text, /builder/);
  assert.match(text, /2 queued, 1 running · 1\/10 this hour · 3\/100 today/);
  assert.match(text, /Owner pause off/);
  assert.match(text, /Ops/);
  assert.match(text, /1 \/ 5/);
  assert.match(text, /relay/);
  assert.match(text, /task-1/);
  assert.ok(buttonIn(ownerLine(page.tree)));
  assert.deepEqual(
    all(page.tree).filter((node) => typeof node.type === "function").map((node) => node.props),
    [{ pubkey: PUBKEY }],
    "one Restart button for the agent",
  );
  assert.ok(nodes(page.tree, "button").some((button) => textOf(button) === "Refresh"));
});

test("Pause sends a pause of the owner and reads the view again", async () => {
  const page = await open([
    answer([agent()]),
    answer([agent({ view: viewOf({ owner_paused: true }) })]),
  ]);
  await buttonIn(ownerLine(page.tree)).props.onClick();
  await flush();
  assert.deepEqual(page.calls.map((call) => call.body), [
    { action: "view" },
    { action: "pause", pubkey: PUBKEY },
    { action: "view" },
  ]);
  assert.match(textOf(page.tree), /Paused by owner/);
  assert.equal(textOf(buttonIn(ownerLine(page.tree))), "Resume");
});

test("Resume sends a resume of the interest and reads the view again", async () => {
  const page = await open([
    answer([agent({ view: viewOf({
      interests: [{ id: "interest-1", title: "Ops", status: "paused", owner_paused: true }],
    }) })]),
    answer([agent()]),
  ]);
  const line = nodes(page.tree, "p").find((node) => textOf(node).startsWith("paused"));
  await buttonIn(line).props.onClick();
  await flush();
  assert.deepEqual(page.calls.map((call) => call.body), [
    { action: "view" },
    { action: "resume", pubkey: PUBKEY, interest: "interest-1" },
    { action: "view" },
  ]);
  assert.equal(textOf(buttonIn(interestLine(page.tree))), "Pause");
});

test("a 502 on the mutation says the change can have taken effect and still reads the view", async () => {
  const page = await open([
    answer([agent()]),
    { ok: false, error: "daemon timeout", status: 502 },
    answer([agent({ view: viewOf({ owner_paused: true }) })]),
  ]);
  await buttonIn(ownerLine(page.tree)).props.onClick();
  await flush();
  assert.equal(page.calls.length, 3);
  assert.deepEqual(page.calls[2].body, { action: "view" });
  assert.deepEqual(alerts(page.tree), ["daemon timeout. The pause can have taken effect"]);
  assert.match(textOf(page.tree), /Paused by owner/);
});

test("a refusal of the mutation shows its text and does not read the view again", async () => {
  const page = await open([
    answer([agent()]),
    { ok: false, error: "no agent of the caller has this pubkey", status: 404 },
  ]);
  await buttonIn(ownerLine(page.tree)).props.onClick();
  await flush();
  assert.equal(page.calls.length, 2);
  assert.deepEqual(alerts(page.tree), ["no agent of the caller has this pubkey"]);
});

test("a failed read shows its text", async () => {
  const page = await open([{ ok: false, error: "daemon down", status: 500 }]);
  assert.deepEqual(alerts(page.tree), ["daemon down"]);
  assert.doesNotMatch(textOf(page.tree), /Loading attention/);
});

test("the Refresh button reads the view again", async () => {
  const page = await open([answer([agent()]), answer([])]);
  await nodes(page.tree, "button").find((button) => textOf(button) === "Refresh").props.onClick();
  await flush();
  assert.deepEqual(page.calls.map((call) => call.body), [{ action: "view" }, { action: "view" }]);
  assert.match(textOf(page.tree), /No hosted agents for this owner/);
});

test("a daemon that does not answer shows that the agent is unreachable", async () => {
  const page = await open([answer([agent({ view: null })])]);
  assert.match(textOf(page.tree), /Daemon unreachable/);
});

test("a paused interest shows its watches as paused, and a disabled watch gives its reason", async () => {
  const page = await open([answer([agent({ view: viewOf({
    interests: [{ id: "interest-1", title: "Ops", status: "paused", owner_paused: false }],
    watches: [
      watch({ status: "disabled", disabled_reason: "too many failures" }),
      watch({ id: "watch-2" }),
    ],
    truncated: true,
  }) })])]);
  const text = textOf(page.tree);
  assert.match(text, /disabled \(too many failures\)/);
  assert.match(text, /paused/);
  assert.match(text, /The host omitted some watches\./);
});

// Checks of the restart store of the Attention page. Each reply is delivered
// by the test, so a delayed reply, a remount, and a second click happen in
// the order that the test chooses. The clock is fake, so a wait ends at the
// deadline without real time.

const flushRestart = () => new Promise((resolve) => setImmediate(resolve));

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
  return createRestarts(host.call, settings.hostLabel, {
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
  await flushRestart();
  return next;
}

async function replyError(host, err) {
  const next = host.pending.shift();
  assert.ok(next, "a call was expected");
  next.fail(err);
  await flushRestart();
  return next;
}

const cases = [];
const restartTest = (name, fn) => cases.push([name, fn]);

restartTest("a second click before the first reply sends no second restart", async () => {
  const host = fakeHost();
  const clock = fakeClock();
  const store = newStore(host, clock);
  store.start(PUBKEY);
  assert.equal(store.current(PUBKEY).phase, "starting", "the entry is reserved before the first await");
  store.start(PUBKEY);
  store.start(PUBKEY);
  assert.equal(host.restartStarts().length, 1, "only one restart request");
});

restartTest("a reserved entry is disabled, and a remount sees the same reservation", async () => {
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

restartTest("a transient 500 during the wait is retried until confirmed", async () => {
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

restartTest("a 502 and a call with no answer are retried too", async () => {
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

restartTest("a 4xx refusal of the proxy ends the wait with its text", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await reply(host, { ok: true, marker: "100", state: "active", confirmed: false });
  await replyError(host, httpError(404, "no agent of the caller has this pubkey"));
  assert.equal(store.current(PUBKEY).phase, "done");
  assert.match(store.current(PUBKEY).note, /no agent of the caller/);
});

restartTest("a remounted card gets the success update", async () => {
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

restartTest("a remount during the wait starts no second loop", async () => {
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

restartTest("a lost start reply reports an unknown outcome, not a refusal", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await replyError(host, new Error("network down"));
  assert.equal(host.restartStarts().length, 1, "no second restart");
  assert.match(store.current(PUBKEY).note, /outcome is unknown/);
  assert.doesNotMatch(store.current(PUBKEY).note, /not started/);
});

restartTest("a start answer with no marker reports an unknown outcome", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await reply(host, { ok: true, id: "x", confirmed: false });
  assert.equal(host.restartStarts().length, 1, "no second restart");
  assert.match(store.current(PUBKEY).note, /outcome is unknown/);
  assert.doesNotMatch(store.current(PUBKEY).note, /not started/);
});

restartTest("a 4xx refusal of the start call reports that nothing was restarted", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await replyError(host, httpError(404, "no agent of the caller has this pubkey"));
  assert.match(store.current(PUBKEY).note, /not started/);
});

restartTest("a 500 on the restart call is not retried, and the outcome is unknown", async () => {
  const host = fakeHost();
  const store = newStore(host, fakeClock());
  store.start(PUBKEY);
  await replyError(host, httpError(500, "failed to restart"));
  assert.equal(host.restartStarts().length, 1, "no second restart");
  assert.equal(store.current(PUBKEY).phase, "done");
  assert.match(store.current(PUBKEY).note, /outcome is unknown/);
});

restartTest("the wait ends at the deadline with the last unit state", async () => {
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

restartTest("a confirmation needs the active state, not only a new marker", async () => {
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
