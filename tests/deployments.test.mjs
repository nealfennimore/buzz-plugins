// Check of the plugin deployments. The driver loads the plugin the way Buzz
// Desktop does: it imports the module and calls apply(ctx) with the host
// API that the plugins ledger and gate use (react, host.runCommand, pages).
// The fake React records the element tree, and the fake hooks run the effect
// once. The check renders each answer of the proxy and asserts on the tree.

import assert from "node:assert/strict";
import { configured } from "./plugins.mjs";


// No interval may keep the process alive. The plugin polls every 30 seconds.
globalThis.setInterval = () => 0;
globalThis.clearInterval = () => {};

const { apply } = await configured("deployments");

// Elements are { type, props, children }. Strings are text nodes.
function createElement(type, props, ...children) {
  return {
    type,
    props: props ?? {},
    children: children.flat().filter((child) => child !== null && child !== undefined && child !== false),
  };
}

const state = { hooks: [], index: 0, effects: [] };
const React = {
  createElement,
  Fragment: "Fragment",
  useState(initial) {
    const i = state.index++;
    if (!(i in state.hooks)) {
      state.hooks[i] = { value: initial };
    }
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

function count(tree, type) {
  let n = 0;
  walk(tree, (node) => { if (node.type === type) n += 1; });
  return n;
}

function rows(tree) {
  // The rows of the body of the table, if there is one.
  let body = null;
  walk(tree, (node) => { if (node.type === "tbody") body = node; });
  return body ? body.children.length : 0;
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// Run the page with one answer of the proxy. Returns the rendered tree and
// the calls to the host.
async function page(answer) {
  const calls = [];
  let registered = null;
  state.hooks = [];
  const ctx = {
    react: React,
    host: {
      runCommand: async (id, input) => {
        calls.push({ id, input: JSON.parse(input) });
        return JSON.stringify(answer);
      },
    },
    pages: { register: (value) => { registered = value; } },
  };
  await apply(ctx);
  assert.ok(registered, "the plugin registers a page");
  render(registered.component);
  const effects = state.effects;
  for (const effect of effects) effect();
  for (let i = 0; i < 4; i += 1) await flush();
  const tree = render(registered.component);
  return { tree, calls };
}

const FIELDS = {
  id: "demo-" + "a".repeat(40),
  state: "done",
  repo: "demo",
  commit: "c".repeat(40),
  hosts: ["host-a", "host-b"],
  action: "switch",
  requester: "b".repeat(64),
  created_at: 1800000000,
};

function record(changes = {}) {
  return { ...FIELDS, ...changes };
}

// Rule of the contract: no element changes state.
const STATE_ELEMENTS = new Set(["button", "form", "input", "select", "textarea"]);
function assertNoStateChange(tree) {
  walk(tree, (node) => {
    assert.ok(!STATE_ELEMENTS.has(node.type), `no ${node.type} element on the page`);
    for (const key of Object.keys(node.props)) {
      assert.ok(!key.startsWith("on"), `no event handler ${key} on ${node.type}`);
    }
  });
}

const results = [];
async function check(name, body) {
  try {
    await body();
    results.push(`ok   ${name}`);
  } catch (err) {
    results.push(`FAIL ${name}: ${err.message}`);
  }
}

await check("the request is the constant view of the deployments", async () => {
  const { calls } = await page({ ok: true, view: { records: [] }, now: 1 });
  assert.deepEqual(calls, [{ id: "hosted", input: { op: "view", body: { name: "deployments" } } }]);
});

await check("zero records show the empty message and no table", async () => {
  const { tree } = await page({ ok: true, view: { records: [] }, now: 1 });
  assert.equal(count(tree, "table"), 0);
  assert.ok(textOf(tree).includes("No deployments."));
  assertNoStateChange(tree);
});

await check("one record shows each of the eight fields", async () => {
  const { tree } = await page({ ok: true, view: { records: [record()] }, now: 1 });
  assert.equal(count(tree, "table"), 1);
  assert.equal(rows(tree), 1);
  const text = textOf(tree);
  assert.ok(text.includes(FIELDS.id), "the id is shown");
  assert.ok(text.includes(FIELDS.repo), "the repo is shown");
  assert.ok(text.includes(FIELDS.state), "the state is shown");
  assert.ok(text.includes(FIELDS.commit.slice(0, 8)), "the commit is shown");
  assert.ok(text.includes("host-a, host-b"), "the hosts are shown");
  assert.ok(text.includes(FIELDS.action), "the action is shown");
  assert.ok(text.includes(FIELDS.requester.slice(0, 8)), "the requester is shown");
  const label = new Date(FIELDS.created_at * 1000).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  assert.ok(text.includes(label), `the time ${label} is shown`);
  assertNoStateChange(tree);
});

await check("fifty records show fifty rows", async () => {
  const records = Array.from({ length: 50 }, (_, i) => record({ id: `demo-${i.toString(16).padStart(40, "0")}` }));
  const { tree } = await page({ ok: true, view: { records }, now: 1 });
  assert.equal(rows(tree), 50);
  assertNoStateChange(tree);
});

await check("a null view shows the unavailable message and no table", async () => {
  const { tree } = await page({ ok: true, view: null, now: 1 });
  assert.equal(count(tree, "table"), 0);
  assert.ok(textOf(tree).includes("The deployment list is not available."));
  assertNoStateChange(tree);
});

await check("a value with HTML characters shows as text", async () => {
  const markup = "<b>x</b><img src=x onerror=alert(1)>";
  const { tree } = await page({ ok: true, view: { records: [record({ repo: markup })] }, now: 1 });
  assert.equal(count(tree, "b"), 0, "no bold element from the value");
  assert.equal(count(tree, "img"), 0, "no image element from the value");
  assert.ok(textOf(tree).includes(markup), "the markup is text");
  assertNoStateChange(tree);
});

results.forEach((line) => console.log(line));
const failed = results.filter((line) => line.startsWith("FAIL")).length;
if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log(`${results.length} checks passed`);
