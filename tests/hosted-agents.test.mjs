// Checks of the plugin hosted-agents. The driver loads the plugin the way
// Buzz Desktop does: it imports the module and calls apply(ctx) with the
// host API (react, host.runCommand, agents). The fake host command returns
// the answer of the next request, and the check asserts on each request.

import assert from "node:assert/strict";
import { test } from "node:test";
import { configured, settings } from "./plugins.mjs";

const { apply } = await configured("hosted-agents");

const COMMUNITY = `wss://${settings.communityHost}`;
const PUBKEY = "a".repeat(64);
const PICTURE = "https://example.org/picture";

function createElement(type, props, ...children) {
  return {
    type,
    props: props ?? {},
    children: children.flat().filter((child) => child != null && child !== false),
  };
}

function nodes(node, type) {
  if (!node || typeof node === "string") return [];
  return [...(node.type === type ? [node] : []), ...node.children.flatMap((child) => nodes(child, type))];
}

function textOf(node) {
  if (typeof node === "string") return node;
  return (node.children ?? []).map(textOf).join("");
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

// Loads the plugin with a fake host command. Each answer is the object of
// the next call, or a string.
async function load(answers) {
  const calls = [];
  const state = [];
  let cursor = 0;
  let effects = [];
  let type = null;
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
      useEffect: (callback) => { effects.push(callback); },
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
    pages: { register: (definition) => { assert.fail(`the plugin registered a page: ${definition.id}`); } },
    agents: { register: (definition) => { type = definition; } },
  });

  assert.ok(type, "the plugin registers one agent type");

  function create(config = { setup: "" }) {
    cursor = 0;
    effects = [];
    const tree = type.Create({ config, onChange: () => {}, disabled: false, onReadyChange: () => {} });
    const run = () => effects.map((effect) => effect());
    return { tree, run };
  }

  return { calls, type, create };
}

const provisionArgs = (changes = {}) => ({
  name: "builder",
  picture: PICTURE,
  community: COMMUNITY,
  config: { setup: "solo", request: "request-1" },
  signal: undefined,
  ...changes,
});

test("the agent type reads the setups and shows them", async () => {
  const plugin = await load([{ ok: true, setups: ["solo", "second"] }]);
  const first = plugin.create();
  assert.deepEqual(plugin.calls, [], "the call starts in the effect");
  assert.match(textOf(first.tree), /Reading the setups on the agent host/);

  first.run();
  await flush();
  assert.deepEqual(plugin.calls, [{ op: "setups", body: {} }]);
  const select = nodes(plugin.create().tree, "select")[0];
  assert.deepEqual(select.children.map(textOf), ["Choose a setup", "solo", "second"]);
});

test("a failed setups request shows the error", async () => {
  const plugin = await load([{ ok: false, error: "service down", status: 500 }]);
  plugin.create().run();
  await flush();
  assert.deepEqual(
    nodes(plugin.create().tree, "p").map(textOf),
    ["the agent host: service down"],
  );
});

test("provision sends the setup, the request, the name and the picture", async () => {
  const plugin = await load([{ ok: true, pubkey: PUBKEY }]);
  const result = await plugin.type.remote.provision(provisionArgs());
  assert.deepEqual(plugin.calls, [{
    op: "provision",
    body: { setup: "solo", request: "request-1", name: "builder", picture: PICTURE },
  }]);
  assert.deepEqual(result, { pubkey: PUBKEY, picture: PICTURE });
});

test("provision refuses an empty setup and another community before it calls the host", async () => {
  const plugin = await load([{ ok: true, pubkey: PUBKEY }]);
  await assert.rejects(
    () => plugin.type.remote.provision(provisionArgs({ config: { setup: "", request: "request-1" } })),
    /Choose a setup on the agent host/,
  );
  await assert.rejects(
    () => plugin.type.remote.provision(provisionArgs({ community: "wss://other.example" })),
    /agent host agents connect only to relay\.example/,
  );
  assert.deepEqual(plugin.calls, []);
});

test("activate sends the pubkey, the name, the auth and the picture from provision", async () => {
  const plugin = await load([{ ok: true, pubkey: PUBKEY }, { ok: true }]);
  await plugin.type.remote.provision(provisionArgs());
  await plugin.type.remote.activate({
    pubkey: PUBKEY, name: "builder", community: COMMUNITY, auth: { event: "signed" },
  });
  assert.deepEqual(plugin.calls[1], {
    op: "activate",
    body: { pubkey: PUBKEY, name: "builder", picture: PICTURE, auth: { event: "signed" } },
  });
});

test("activate without a picture from provision sends none", async () => {
  const plugin = await load([{ ok: true, pubkey: PUBKEY }, { ok: true }]);
  await plugin.type.remote.provision(provisionArgs({ picture: null }));
  await plugin.type.remote.activate({ pubkey: PUBKEY, name: "builder", community: COMMUNITY });
  assert.deepEqual(plugin.calls[1], {
    op: "activate",
    body: { pubkey: PUBKEY, name: "builder" },
  });
});

test("profile sends the name and the picture", async () => {
  const plugin = await load([{ ok: true }]);
  await plugin.type.remote.profile({ pubkey: PUBKEY, name: "builder", picture: PICTURE, community: COMMUNITY });
  assert.deepEqual(plugin.calls, [{
    op: "profile",
    body: { pubkey: PUBKEY, name: "builder", picture: PICTURE },
  }]);
});

test("remove sends the pubkey", async () => {
  const plugin = await load([{ ok: true }]);
  await plugin.type.remote.remove({ pubkey: PUBKEY });
  assert.deepEqual(plugin.calls, [{ op: "remove", body: { pubkey: PUBKEY } }]);
});

test("a refusal of the host command reaches the caller with its status", async () => {
  const plugin = await load([{ ok: false, error: "no agent of the caller has this pubkey", status: 404 }]);
  await assert.rejects(
    () => plugin.type.remote.remove({ pubkey: PUBKEY }),
    (err) => err.message === "no agent of the caller has this pubkey" && err.status === 404,
  );
});

test("a host command with no JSON reports the output", async () => {
  const plugin = await load(["not json"]);
  await assert.rejects(
    () => plugin.type.remote.remove({ pubkey: PUBKEY }),
    /buzz-remote-hosted answered with no JSON: not json/,
  );
});

test("the default config has an empty setup and a new request ID", async () => {
  const plugin = await load([{ ok: true }]);
  const config = plugin.type.defaults().config;
  assert.equal(config.setup, "");
  assert.match(config.request, /^[0-9a-f-]{36}$/);
  assert.notEqual(plugin.type.defaults().config.request, config.request);
  assert.equal(plugin.type.summary({ config: { setup: "solo" } }), "Hosted agent · solo");
  assert.equal(plugin.type.summary({}), "Hosted agent");
});
