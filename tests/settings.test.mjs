import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FORMS, plugins, render, settingsOf, write } from "../render.mjs";
import { rendered, settings, unrendered } from "./rendered.mjs";

const textOf = (node) => node == null || typeof node === "boolean" ? ""
  : typeof node === "object" ? (node.children ?? []).map(textOf).join("") : String(node);

/** Starts a plugin with a host that records each command, process and request. */
function start(module) {
  const access = [];
  const shown = [];
  const other = [];
  const refuse = (kind) => (...args) => { access.push([kind, ...args]); return new Promise(() => {}); };
  const add = (list) => (value) => { list.push(value); };
  module.apply({
    react: {
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      useState: (value) => [typeof value === "function" ? value() : value, () => {}],
      useRef: (current) => ({ current }), useReducer: () => [0, () => {}],
      useEffect() {}, useSyncExternalStore: (_, snapshot) => snapshot(),
    },
    host: { runCommand: refuse("command"), request: refuse("request"), spawn: refuse("process") },
    pages: { register: add(shown) },
    settingsCards: { register: add(shown) },
    decisions: { registerProvider: (value) => shown.push({ ...value, component: value.Settings }) },
    agents: { register: add(other) },
    accountActions: { register: add(other) },
    conversation: { registerTool: add(other), registerAccessory: add(other), registerMessageAction: add(other) },
    relay: { snapshot: () => { access.push(["relay"]); return {}; }, subscribe: () => () => {} },
    navigation: {},
    effect: (run) => { run(); },
  });
  return { access, shown, other };
}

for (const plugin of plugins()) {
  test(`${plugin} without settings names them and uses no host access`, async () => {
    const module = await unrendered(plugin);
    const { access, shown, other } = start(module);
    assert.equal(shown.length, 1, "one page or card");
    assert.deepEqual(other, [], "no tool, action or agent type");
    const element = shown[0].component({ active: () => true });
    assert.equal(element.props.role, "alert");
    const text = textOf(element);
    const inCode = readFileSync(new URL(`../plugins/${plugin}/plugin.js`, import.meta.url), "utf8")
      .match(/const SETTINGS = \{\n([\s\S]*?)\};/)[1].match(/\w+(?=: )/g);
    for (const name of inCode) assert.ok(text.includes(name), name);
    if (shown[0].decide) {
      assert.equal(shown[0].status(), "needs-setup");
      assert.deepEqual(await shown[0].decide({ questions: {} }, {}), { outcome: "failed", reason: "missing_credentials" });
    }
    assert.deepEqual(access, [], "no command, process, request or relay access");
  });

  test(`${plugin} with settings starts`, async () => {
    const { shown } = start(await rendered(plugin));
    assert.ok(shown.length > 0);
  });

  test(`${plugin} does not render without one of its settings`, () => {
    for (const name of settingsOf(plugin)) {
      for (const value of [undefined, ""]) {
        assert.throws(() => render({ ...settings, [name]: value }, [plugin]), new RegExp(`${name}: no value`));
      }
    }
  });

  test(`the manifest of ${plugin} has the example settings`, () => {
    const text = readFileSync(new URL(`../plugins/${plugin}/manifest.json`, import.meta.url), "utf8");
    assert.equal(text, render(settings, [plugin])[plugin]["manifest.json"]);
  });
}

test("each setting is used, and the example has each setting", () => {
  assert.deepEqual([...new Set(plugins().flatMap(settingsOf))].sort(), Object.keys(FORMS).sort());
  assert.deepEqual(Object.keys(settings).sort(), Object.keys(FORMS).sort());
});

test("render refuses a wrong form and an unknown setting", () => {
  const wrong = {
    namespace: "Example", hostedCommand: "/bin/client", hostLabel: "two\nlines", gatewayOrigin: "https://gateway.example.org/v1",
    operatorPubkey: "npub1", communityHost: "wss://relay.example", agentTypeId: "Agent Host",
  };
  for (const [name, value] of Object.entries(wrong)) {
    assert.throws(() => render({ ...settings, [name]: value }), new RegExp(`${name}: must be`));
  }
  assert.throws(() => render({ ...settings, apiKey: "x" }), /apiKey: not a setting/);
  assert.throws(() => render(settings, ["absent"]), /absent: not a plugin/);
});

test("render refuses an ID or a name that Buzz refuses", () => {
  for (const agentTypeId of ["agent-", "agent--host", "-agent"]) {
    assert.throws(() => render({ ...settings, agentTypeId }, ["hosted-agents"]), /agentTypeId: must be/);
  }
  // The rendered ID is the namespace, a dot and `gate`.
  assert.ok(render({ ...settings, namespace: "a".repeat(75) }, ["gate"]));
  assert.throws(() => render({ ...settings, namespace: "a".repeat(76) }, ["gate"]), /gate: the id in the manifest is longer than 80 bytes/);
  // The limit counts bytes, not characters.
  assert.throws(() => render({ ...settings, agentTypeTitle: "\u00e9".repeat(40) }, ["hosted-agents"]), /the name in the manifest is longer/);
});

test("a value with quotes and a dollar sign stays a string", async () => {
  const name = 'Robin "$&" \\ `${1}`';
  const source = render({ ...settings, operatorName: name }, ["my-tasks"])["my-tasks"]["plugin.js"];
  assert.ok(source.includes(`operatorName: ${JSON.stringify(name)},`));
});

test("write refuses a folder that exists", () => {
  const folder = mkdtempSync(join(tmpdir(), "buzz-plugins-out-"));
  try {
    assert.throws(() => write(render(settings), folder), /exists/);
    writeFileSync(join(folder, "keep"), "");
    write(render(settings, ["gate"]), join(folder, "new"));
    assert.ok(readFileSync(join(folder, "new", "gate", "plugin.js"), "utf8").includes("export function apply"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
