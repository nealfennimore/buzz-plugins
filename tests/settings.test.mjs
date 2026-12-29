import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { load, manifest, settingsOutput } from "./plugins.mjs";

const source = (plugin) => readFileSync(new URL(`../plugins/${plugin}/plugin.js`, import.meta.url), "utf8");
const plugins = readdirSync(new URL("../plugins", import.meta.url));
const textOf = (node) => node == null || typeof node === "boolean" ? ""
  : typeof node === "object" ? (node.children ?? []).map(textOf).join("") : String(node);

/** Starts a plugin with a host that records each command, process and request.
 * `settings` answers the host command with that name. */
async function start(module, settings) {
  const access = [];
  const shown = [];
  const other = [];
  const refuse = (kind) => (...args) => { access.push([kind, ...args]); return new Promise(() => {}); };
  const add = (list) => (value) => { list.push(value); };
  const runCommand = refuse("command");
  await module.apply({
    react: {
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      useState: (value) => [typeof value === "function" ? value() : value, () => {}],
      useRef: (current) => ({ current }), useReducer: () => [0, () => {}],
      useEffect() {}, useSyncExternalStore: (_, snapshot) => snapshot(),
    },
    host: {
      runCommand: (id, input) => id === "settings" ? settings() : runCommand(id, input),
      request: refuse("request"), spawn: refuse("process"),
    },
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

/** The text of the one page or card of a plugin that has no correct settings. */
async function problemsOf(plugin, settings) {
  const { access, shown, other } = await start(await load(plugin), settings);
  assert.equal(shown.length, 1, "one page or card");
  assert.deepEqual(other, [], "no tool, action or agent type");
  const element = shown[0].component({ active: () => true });
  assert.equal(element.props.role, "alert");
  if (shown[0].decide) {
    assert.equal(shown[0].status(), "needs-setup");
    assert.deepEqual(await shown[0].decide({ questions: {} }, {}), { outcome: "failed", reason: "missing_credentials" });
  }
  assert.deepEqual(access, [], "no other command, process, request or relay access");
  return textOf(element);
}

for (const plugin of plugins) {
  test(`${plugin} without a settings file names each setting that it needs`, async (t) => {
    const empty = mkdtempSync(join(tmpdir(), "buzz-settings-"));
    t.after(() => rmSync(empty, { recursive: true, force: true }));
    const text = await problemsOf(plugin, async () => settingsOutput(plugin, empty));
    assert.match(text, /settings\.json is absent\. Run buzz-plugins --init/);
    // The namespace has a default value.
    const needed = Object.keys(JSON.parse(settingsOutput(plugin)).settings).filter((name) => name !== "namespace");
    assert.ok(needed.length > 0);
    for (const name of needed) assert.ok(text.includes(`${name}: no value`), name);
  });

  test(`${plugin} without a good answer of buzz-plugins says so`, async () => {
    for (const settings of [async () => null, async () => { throw "refused"; }]) {
      assert.match(await problemsOf(plugin, settings), /buzz-plugins did not run/);
    }
    for (const output of ["", "[]", "null", "{}", '{"problems":[]}']) {
      assert.match(await problemsOf(plugin, async () => output), /answer that is not valid/, output);
    }
  });

  test(`${plugin} with settings starts, and uses each setting that it asks for`, async () => {
    const output = settingsOutput(plugin);
    const { shown, other } = await start(await load(plugin), async () => output);
    assert.ok(shown.length + other.length > 0, "registers a page, card, action or agent type");
    // Only a program uses these settings.
    const ofPrograms = { "gomodel-read-aloud": ["gatewayOrigin", "speechModel", "voices"] }[plugin] ?? [];
    for (const name of Object.keys(JSON.parse(output).settings)) {
      assert.equal(source(plugin).includes(name), !ofPrograms.includes(name), name);
    }
  });

  test(`${plugin} has a manifest for each installation`, () => {
    const { id, name, host } = manifest(plugin);
    assert.equal(id, `buzz-plugins.${plugin}`);
    assert.ok(name);
    assert.deepEqual(Object.keys(host).filter((key) => !["commands", "processes"].includes(key)), [],
      "no address, and no permission for files");
    for (const { program } of [...host.commands, ...host.processes ?? []]) {
      assert.match(program, /^buzz-(plugins|remote-hosted|gomodel-(decide|speak|transcribe))$/);
    }
    const used = [...source(plugin).matchAll(/(?:runCommand\(\s*|spawn\(|runProgram\(\s*ctx\.host, )"(\w+)"/g)]
      .map((match) => match[1]);
    const declared = [...host.commands, ...host.processes ?? []].map((entry) => entry.id);
    assert.deepEqual([...new Set(used)].sort(), declared.sort());
  });
}

test("the plugins have the same shared code", () => {
  for (const name of ["SETTINGS", "PROGRAM"]) {
    const blocks = plugins.flatMap((plugin) =>
      source(plugin).match(new RegExp(`// BEGIN ${name}\\.[\\s\\S]*?// END ${name}\n`)) ?? []);
    assert.equal(blocks.length, name === "SETTINGS" ? plugins.length : 3);
    assert.equal(new Set(blocks).size, 1, name);
  }
});
