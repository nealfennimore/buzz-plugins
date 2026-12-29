// Check of the plugin builds. The driver loads the plugin the way Buzz
// Desktop does: it imports the module and calls apply(ctx) with the host
// API (react, host.runCommand, pages). The fake React records the element
// tree. The check renders each answer of the proxy and asserts on the tree.

import assert from "node:assert/strict";
import { configured } from "./plugins.mjs";


// No interval may keep the process alive. The check calls the poll itself.
let polls = [];
globalThis.setInterval = (callback) => { polls.push(callback); return 0; };
globalThis.clearInterval = () => {};

const { apply } = await configured("builds");

// Elements are { type, props, children }. Strings are text nodes.
function createElement(type, props, ...children) {
  return {
    type,
    props: props ?? {},
    children: children.flat().filter((child) => child !== null && child !== undefined && child !== false)
      .map((child) => (typeof child === "number" ? String(child) : child)),
  };
}

const state = { hooks: [], index: 0, effects: [] };
const React = {
  createElement,
  Fragment: "Fragment",
  useState(initial) {
    const i = state.index++;
    if (!(i in state.hooks)) state.hooks[i] = { value: initial };
    const slot = state.hooks[i];
    return [slot.value, (next) => {
      slot.value = typeof next === "function" ? next(slot.value) : next;
    }];
  },
  useEffect(effect) {
    state.effects.push(effect);
  },
};

function render(component) {
  state.index = 0;
  state.effects = [];
  return component();
}

function walk(node, visit) {
  if (typeof node === "string") return;
  visit(node);
  for (const child of node.children) walk(child, visit);
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function all(tree, test) {
  const found = [];
  walk(tree, (node) => { if (test(node)) found.push(node); });
  return found;
}

const count = (tree, type) => all(tree, (node) => node.type === type).length;
const alerts = (tree) => all(tree, (node) => node.props.role === "alert").map(textOf);
// The rows of each table body, as text.
const bodies = (tree) => all(tree, (node) => node.type === "tbody").map((body) => body.children);

async function flush() {
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

// Run the page with the outputs of the host command, one for each poll. An
// output is an object (sent as JSON), a string (sent as it is), or null.
// Returns the tree after the last poll and the calls to the host.
async function page(...outputs) {
  const calls = [];
  let registered = null;
  let turn = 0;
  state.hooks = [];
  polls = [];
  const ctx = {
    react: React,
    host: {
      runCommand: async (id, input) => {
        calls.push({ id, input: JSON.parse(input) });
        const output = outputs[Math.min(turn, outputs.length - 1)];
        turn += 1;
        return output === null || typeof output === "string" ? output : JSON.stringify(output);
      },
    },
    pages: { register: (value) => { registered = value; } },
  };
  await apply(ctx);
  assert.ok(registered, "the plugin registers a page");
  render(registered.component);
  for (const effect of state.effects) effect();
  await flush();
  for (let i = 1; i < outputs.length; i += 1) {
    assert.equal(polls.length, 1, "the page starts one poll");
    polls[0]();
    await flush();
  }
  return { tree: render(registered.component), calls, registered };
}

const H1 = "0123456789abcdfghijklmnpqrsvwxyz";
const H2 = "zyxwvsrqpnmlkjihgfdcba9876543210";
const NOW = 1800000000;
const KERNEL = `${H1}-linux-aarch64-unknown-linux-gnu-6.18.64.drv`;
const VMTEST = `${H2}-vm-test-run-example.drv`;

function active(changes = {}) {
  return { drv: KERNEL, user: "builder-user", started_at: NOW - 300, log_at: NOW - 20, cpu_seconds: 94.81, cpu_at: NOW - 10, ...changes };
}

function view(changes = {}) {
  return {
    collector_time: NOW - 30, stale: false, active_count: 0,
    finished: { built: 0, "not-built": 0, unknown: 0 }, active: [], ended: [], ...changes,
  };
}

const answer = (changes) => ({ ok: true, view: view(changes), now: NOW });

function timeLabel(timestamp) {
  return new Date(timestamp * 1000).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

// Rule of the task: the page only reads.
const STATE_ELEMENTS = new Set(["button", "form", "input", "select", "textarea", "a"]);
function assertReadOnly(tree) {
  walk(tree, (node) => {
    assert.ok(!STATE_ELEMENTS.has(node.type), `no ${node.type} element on the page`);
    for (const key of Object.keys(node.props)) {
      assert.ok(!key.startsWith("on"), `no event handler ${key} on ${node.type}`);
    }
  });
}

const EMPTY_ACTIVE = "No build of 60 seconds or more runs.";
const results = [];
async function check(name, body) {
  try {
    await body();
    results.push(`ok   ${name}`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err.message}`);
  }
}

await check("the page is registered as Builds", async () => {
  const { registered } = await page(answer());
  assert.equal(registered.id, "builds");
  assert.equal(registered.title, "Builds");
});

await check("the request is the constant view of the builds", async () => {
  const { calls } = await page(answer());
  assert.deepEqual(calls, [{ id: "hosted", input: { op: "view", body: { name: "builds" } } }]);
});

await check("a fresh view with no build says that no build runs", async () => {
  const { tree } = await page(answer());
  assert.equal(count(tree, "table"), 0);
  assert.deepEqual(alerts(tree), []);
  assert.ok(textOf(tree).includes(EMPTY_ACTIVE));
  assert.ok(textOf(tree).includes("Active builds: 0."));
  assertReadOnly(tree);
});

await check("an active build shows name, user, state, start, elapsed, log time and CPU time", async () => {
  const { tree } = await page(answer({ active_count: 1, active: [active()] }));
  const [rows] = bodies(tree);
  assert.equal(rows.length, 1);
  const cells = rows[0].children.map(textOf);
  assert.equal(cells.length, 8);
  assert.equal(cells[2], "—");
  assert.ok(cells[0].includes("linux-aarch64-unknown-linux-gnu-6.18.64"), cells[0]);
  assert.ok(cells[0].includes(H1.slice(0, 8)), cells[0]);
  assert.ok(!cells[0].includes(".drv"), "the name has no .drv suffix");
  assert.equal(cells[1], "builder-user");
  assert.equal(cells[3], "building");
  assert.equal(cells[4], timeLabel(NOW - 300));
  assert.equal(cells[5], "5 min 0 s");
  assert.equal(cells[6], timeLabel(NOW - 20));
  assert.equal(cells[7], "1 min 34 s");
  const titled = all(rows[0], (node) => node.props.title === KERNEL);
  assert.equal(titled.length, 1, "the full base name is the title");
  assert.deepEqual(alerts(tree), []);
  assertReadOnly(tree);
});

await check("elapsed time comes from the clock of the proxy and shows hours", async () => {
  const { tree } = await page(answer({ active_count: 1, active: [active({ started_at: NOW - 6 * 3600 - 125 })] }));
  assert.equal(textOf(bodies(tree)[0][0].children[5]), "6 h 2 min");
});

// The log time of a build can be before its start time.
await check("a build with a log time before its start and no CPU data keeps its row", async () => {
  const record = active({ started_at: NOW - 972, log_at: NOW - 977, cpu_seconds: null, cpu_at: null });
  const { tree } = await page(answer({ active_count: 1, active: [record] }));
  const [rows] = bodies(tree);
  assert.equal(rows.length, 1);
  const cells = rows[0].children.map(textOf);
  assert.equal(cells[4], timeLabel(NOW - 972));
  assert.equal(cells[5], "16 min 12 s");
  assert.equal(cells[6], timeLabel(NOW - 977));
  assert.equal(cells[7], "—");
  assert.ok(cells[3].includes("no log output for 16 min 17 s, CPU use not known"), cells[3]);
  assert.equal(all(rows[0], (node) => node.props["data-quiet"] === "warn").length, 1);
});

await check("a quiet log with CPU use gets a note and no warning", async () => {
  const { tree } = await page(answer({ active: [active({ log_at: NOW - 1200, cpu_at: NOW - 30 })] }));
  const row = bodies(tree)[0][0];
  assert.ok(textOf(row).includes("no log output for 20 min 0 s, CPU in use"), textOf(row));
  assert.equal(all(row, (node) => node.props["data-quiet"] === "warn").length, 0);
  assert.equal(all(row, (node) => node.props["data-quiet"] === "note").length, 1);
});

await check("a quiet log with no CPU use gets a warning", async () => {
  const { tree } = await page(answer({ active: [active({ log_at: NOW - 1200, cpu_at: NOW - 900 })] }));
  const row = bodies(tree)[0][0];
  assert.ok(textOf(row).includes("no log output for 20 min 0 s, no CPU use for 15 min 0 s"), textOf(row));
  assert.equal(all(row, (node) => node.props["data-quiet"] === "warn").length, 1);
});

await check("the mark starts at 10 minutes with no log output", async () => {
  const before = await page(answer({ active: [active({ log_at: NOW - 599, cpu_at: null })] }));
  assert.equal(all(before.tree, (node) => "data-quiet" in node.props).length, 0);
  const after = await page(answer({ active: [active({ log_at: NOW - 600, cpu_at: null })] }));
  assert.equal(all(after.tree, (node) => "data-quiet" in node.props).length, 1);
});

await check("a build with no user shows a dash", async () => {
  const { tree } = await page(answer({ active: [active({ user: null })] }));
  assert.equal(textOf(bodies(tree)[0][0].children[1]), "—");
});

await check("builds without a row are counted", async () => {
  const { tree } = await page(answer({ active_count: 3, active: [active()], finished: { built: 7, "not-built": 2, unknown: 0 } }));
  const text = textOf(tree);
  assert.ok(text.includes("Active builds: 3."), text);
  assert.ok(text.includes("2 of them have no row."), text);
  assert.ok(text.includes("Ended as built: 7."), text);
  assert.ok(text.includes("Ended as not-built: 2."), text);
});

await check("an ended build shows name, user, state and duration", async () => {
  const ended = [
    { drv: VMTEST, user: "builder-user", state: "built", duration: 455 },
    { drv: KERNEL, user: null, state: "not-built", duration: 21600 },
  ];
  const { tree } = await page(answer({ ended }));
  const tables = bodies(tree);
  assert.equal(tables.length, 1, "only the table of the ended builds");
  assert.deepEqual(tables[0][0].children.map(textOf).slice(1), ["builder-user", "—", "built", "7 min 35 s"]);
  assert.ok(textOf(tables[0][0].children[0]).includes("vm-test-run-example"));
  assert.deepEqual(tables[0][1].children.map(textOf).slice(1), ["—", "—", "not-built", "6 h 0 min"]);
  assert.ok(textOf(tree).includes(EMPTY_ACTIVE), "a fresh view with no active build says so");
  assertReadOnly(tree);
});

await check("200 active and 200 ended records show 400 rows", async () => {
  const name = (i) => `${i.toString(36).padStart(32, "0")}-pkg.drv`;
  const many = Array.from({ length: 200 }, (_, i) => active({ drv: name(i) }));
  const ended = Array.from({ length: 200 }, (_, i) => ({ drv: name(i), user: "builder-user", state: "built", duration: 60 + i }));
  const { tree } = await page(answer({ active_count: 200, active: many, ended }));
  assert.deepEqual(bodies(tree).map((rows) => rows.length), [200, 200]);
});

await check("an old collector time shows an alert and no claim that no build runs", async () => {
  const { tree } = await page(answer({ stale: true, collector_time: NOW - 3600, active_count: 0 }));
  const text = textOf(tree);
  assert.equal(alerts(tree).length, 1);
  assert.ok(alerts(tree)[0].includes("The data is old."), alerts(tree)[0]);
  assert.ok(alerts(tree)[0].includes(timeLabel(NOW - 3600)), alerts(tree)[0]);
  assert.ok(alerts(tree)[0].includes("1 h 0 min ago"), alerts(tree)[0]);
  assert.ok(!text.includes(EMPTY_ACTIVE), "the page does not say that no build runs");
  assert.ok(!text.includes("No ended build"), "the page does not say that no build ended");
  assert.ok(text.includes("No data for the active builds."), text);
});

await check("a view with no collector time shows that the collector does not report", async () => {
  const { tree } = await page(answer({ stale: true, collector_time: null, active_count: null, finished: {} }));
  const text = textOf(tree);
  assert.ok(alerts(tree)[0].includes("The collector on the builder does not report."), alerts(tree)[0]);
  assert.ok(text.includes("Active builds: not known."), text);
  assert.ok(!text.includes(EMPTY_ACTIVE));
});

await check("old data keeps its rows below the alert", async () => {
  const { tree } = await page(answer({ stale: true, collector_time: NOW - 900, active_count: 1, active: [active()] }));
  assert.equal(alerts(tree).length, 1);
  assert.equal(bodies(tree)[0].length, 1);
});

await check("a view with no stale field counts as old", async () => {
  const fields = view();
  delete fields.stale;
  const { tree } = await page({ ok: true, view: fields, now: NOW });
  assert.equal(alerts(tree).length, 1);
  assert.ok(!textOf(tree).includes(EMPTY_ACTIVE));
});

await check("a failed query shows its cause and no table", async () => {
  const { tree } = await page({ ok: true, view: null, view_error: "prometheus did not answer in 3 seconds", now: NOW });
  assert.equal(count(tree, "table"), 0);
  assert.deepEqual(alerts(tree), ["The build list is not available: prometheus did not answer in 3 seconds."]);
  assert.ok(!textOf(tree).includes(EMPTY_ACTIVE));
  assertReadOnly(tree);
});

await check("a proxy with no Prometheus URL shows that the list is not available", async () => {
  const { tree } = await page({ ok: true, view: null, view_error: "not available", now: NOW });
  assert.deepEqual(alerts(tree), ["The build list is not available."]);
  assert.ok(!textOf(tree).includes(EMPTY_ACTIVE));
});

await check("a refusal of the proxy shows its error and no list", async () => {
  const { tree } = await page({ ok: false, status: 502, error: "the agent host returned HTTP 502" });
  assert.deepEqual(alerts(tree), ["the agent host returned HTTP 502"]);
  assert.equal(count(tree, "table"), 0);
  assert.ok(!textOf(tree).includes(EMPTY_ACTIVE));
});

await check("a host command that does not run shows an error", async () => {
  const { tree } = await page(null);
  assert.deepEqual(alerts(tree), ["buzz-remote-hosted did not run."]);
});

await check("an output that is not JSON shows an error", async () => {
  const { tree } = await page("<html>502</html>");
  assert.deepEqual(alerts(tree), ["buzz-remote-hosted returned invalid JSON."]);
  assert.equal(count(tree, "html"), 0);
});

await check("a view with no lists shows an error and no claim that no build runs", async () => {
  for (const bad of [{ records: [] }, view({ active: null }), view({ ended: {} }), [], "text", 7]) {
    const { tree } = await page({ ok: true, view: bad, now: NOW });
    assert.deepEqual(alerts(tree), ["the agent host returned an invalid builds view."], JSON.stringify(bad));
    assert.ok(!textOf(tree).includes(EMPTY_ACTIVE));
  }
});

await check("a failed poll keeps the last answer and says so", async () => {
  const good = answer({ active_count: 1, active: [active()] });
  const { tree, calls } = await page(good, { ok: false, error: "request to the agent host failed" });
  assert.equal(calls.length, 2);
  assert.equal(bodies(tree)[0].length, 1, "the row of the last answer stays");
  assert.deepEqual(alerts(tree), ["request to the agent host failed The page shows the last answer."]);
});

await check("a good poll after a failed poll removes the error", async () => {
  const good = answer({ active_count: 1, active: [active()] });
  const { tree } = await page({ ok: false, error: "request to the agent host failed" }, good);
  assert.deepEqual(alerts(tree), []);
  assert.equal(bodies(tree)[0].length, 1);
});

await check("a value with HTML characters shows as text", async () => {
  const markup = "<b>x</b><img src=x onerror=alert(1)>";
  const records = [active({ drv: markup, user: markup })];
  const ended = [{ drv: `${H2}-${markup}.drv`, user: markup, state: markup, duration: 61 }];
  const { tree } = await page(answer({ active: records, ended }));
  assert.equal(count(tree, "b"), 0, "no bold element from the value");
  assert.equal(count(tree, "img"), 0, "no image element from the value");
  assert.ok(textOf(bodies(tree)[0][0]).includes(markup), "the markup is text");
  assert.ok(textOf(bodies(tree)[1][0]).includes(markup), "the markup is text");
  assertReadOnly(tree);
});

await check("a field of the wrong type shows a dash and no NaN", async () => {
  const record = { drv: KERNEL, user: 5, started_at: "x", log_at: null, cpu_seconds: "9", cpu_at: {} };
  const ended = [{ drv: VMTEST, user: null, state: "built", duration: "long" }];
  const { tree } = await page(answer({ active: [record], ended }));
  const text = textOf(tree);
  assert.ok(!text.includes("NaN") && !text.includes("Invalid Date") && !text.includes("undefined"), text);
  assert.deepEqual(bodies(tree)[0][0].children.map(textOf).slice(1), ["—", "—", "building", "—", "—", "—", "—"]);
  assert.equal(textOf(bodies(tree)[1][0].children[4]), "—");
});

const AGENT = "a".repeat(64);
const TASK = "1".repeat(64);
const COMMIT = "0123abcd".repeat(5);
function owner(changes = {}) {
  return {
    ledger: "example-repo", task: TASK, title: "Record the builds", agent: AGENT, agent_name: "Builder agent",
    repo: "example-repo", commit: COMMIT, dirty: false, at: NOW - 290, ...changes,
  };
}
const ownerOf = (tree, table = 0) => textOf(bodies(tree)[table][0].children[2]);

await check("a build with a record shows the agent, the task, the repo and the commit", async () => {
  const { tree } = await page(answer({ owners_error: false, active: [active({ owner: owner() })] }));
  assert.equal(ownerOf(tree), "Builder agent · Record the builds · example-repo 0123abcd");
  const cell = bodies(tree)[0][0].children[2];
  for (const full of [AGENT, TASK, COMMIT]) {
    assert.equal(all(cell, (node) => node.props.title === full).length, 1, `the title has ${full.slice(0, 8)}`);
  }
  assert.deepEqual(alerts(tree), []);
  assertReadOnly(tree);
});

await check("an ended build with a record shows its owner", async () => {
  const ended = [{ drv: VMTEST, user: "builder-user", state: "built", duration: 455, owner: owner({ dirty: true }) }];
  const { tree } = await page(answer({ ended }));
  assert.equal(ownerOf(tree), "Builder agent · Record the builds · example-repo 0123abcd (dirty)");
});

await check("an owner with no name, title, repo or commit shows the short ids", async () => {
  const bare = owner({ agent_name: null, title: null, repo: null, commit: null });
  const { tree } = await page(answer({ active: [active({ owner: bare })] }));
  assert.equal(ownerOf(tree), "aaaaaaaa · task 11111111");
  const half = await page(answer({ active: [active({ owner: owner({ repo: null }) })] }));
  assert.equal(ownerOf(half.tree), "Builder agent · Record the builds · 0123abcd");
});

await check("an owner with a bad field shows no owner or no bad value", async () => {
  for (const bad of ["text", 5, [], true, owner({ agent: null }), owner({ task: 7 }), owner({ agent: "" })]) {
    const { tree } = await page(answer({ active: [active({ owner: bad })] }));
    assert.equal(ownerOf(tree), "—", JSON.stringify(bad));
  }
  const odd = owner({ agent_name: 5, title: {}, repo: [], commit: 9, dirty: "yes" });
  const { tree } = await page(answer({ active: [active({ owner: odd })] }));
  assert.equal(ownerOf(tree), "aaaaaaaa · task 11111111");
  // Only the value true is a dirty tree.
  for (const dirty of ["yes", 1, {}, null, false]) {
    const marked = await page(answer({ active: [active({ owner: owner({ dirty }) })] }));
    assert.equal(ownerOf(marked.tree), "Builder agent · Record the builds · example-repo 0123abcd", JSON.stringify(dirty));
  }
});

await check("an owner with HTML characters shows as text", async () => {
  const markup = "<b>x</b><img src=x onerror=alert(1)>";
  const { tree } = await page(answer({ active: [active({ owner: owner({ agent_name: markup, title: markup, repo: markup }) })] }));
  assert.equal(count(tree, "b"), 0);
  assert.equal(count(tree, "img"), 0);
  assert.ok(ownerOf(tree).includes(markup));
  assertReadOnly(tree);
});

await check("a failed ledger view shows that the owner data is not complete", async () => {
  const { tree } = await page(answer({ owners_error: true, active: [active()] }));
  assert.deepEqual(alerts(tree), ["The owner data is not complete. A ledger view did not load."]);
  assert.equal(bodies(tree)[0].length, 1, "the build stays");
  const fine = await page(answer({ active: [active()] }));
  assert.deepEqual(alerts(fine.tree), [], "a view with no owners_error has no alert");
});

results.forEach((line) => console.log(line));
const failed = results.filter((line) => line.startsWith("FAIL")).length;
if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log(`${results.length} checks passed`);
