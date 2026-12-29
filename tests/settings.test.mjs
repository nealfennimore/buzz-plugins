import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { rendered, unrendered } from "./rendered.mjs";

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

for (const plugin of readdirSync(new URL("../plugins", import.meta.url))) {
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
    const { shown, other } = start(await rendered(plugin));
    assert.ok(shown.length + other.length > 0, "registers a page, card, action or agent type");
  });
}
