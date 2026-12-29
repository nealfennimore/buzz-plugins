import assert from "node:assert/strict";
import { after, test } from "node:test";
import { configured, settings } from "./plugins.mjs";

const { apply } = await configured("ledger");
// The timers of each page stop here, also when an assertion fails.
const closers = [];
after(() => { for (const close of closers) close(); });
const OPERATOR = settings.operatorPubkey;
const REPO_OWNER = "c".repeat(64);
const COMMAND_CHANNEL = "11111111-2222-4333-8444-555555555555";
const NOW = 1000;

function task(index, title, fields) {
  return {
    id: index.toString(16).padStart(64, "0"),
    title,
    lane: "nix",
    state: "ready",
    assignee: null,
    progress_at: null,
    wait_until: null,
    wait_for: null,
    finished_at: null,
    command_channel: COMMAND_CHANNEL,
    ...fields,
  };
}

// Mounts the page and runs its effect. The first pass selects the repo, the
// second pass reads its view. `render` gives the tree after each state change.
async function page(snapshot, views, send = () => {}) {
  const calls = [];
  const state = [];
  let cursor = 0;
  let effect;
  let component;
  await apply({
    relay: { snapshot: () => snapshot },
    react: {
      createElement: (type, props, ...children) => ({ type, props, children }),
      Fragment: "Fragment",
      useState(initial) {
        const index = cursor++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => { state[index] = value; }];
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
        const request = JSON.parse(input).body;
        calls.push(request);
        return JSON.stringify(request.name === "ledgers"
          ? { ok: true, repos: Object.keys(views) }
          : { ok: true, ...views[request.repo] });
      },
    },
    navigation: { open: async () => {} },
    pages: { register: (definition) => { component = definition.component; } },
  });

  // As in React, the cleanup of the old effect runs before the next effect.
  let stop = () => {};
  const refresh = async () => {
    cursor = 0;
    component();
    stop();
    stop = effect();
    await new Promise(setImmediate);
  };
  await refresh();
  await refresh();
  closers.push(() => stop());
  const render = () => {
    cursor = 0;
    return component();
  };
  return { tree: render(), render, calls, refresh };
}

function nodes(node, type) {
  if (!node?.children) return [];
  return [...(node.type === type ? [node] : []), ...node.children.flatMap((child) => nodes(child, type))];
}

const labelOf = (button) => button.children[0];
const findButton = (tree, label) => nodes(tree, "button").find((button) => labelOf(button) === label);
const hasAlert = (tree, text) => nodes(tree, "p").some((p) => p.props.role === "alert" && p.children.includes(text));
const hasAsk = (tree, title, status) => nodes(tree, "p").some((p) =>
  p.children[0] === `Set "${title}" to ${status}? Buzz sends one status command signed by you. `);
const readsOf = (calls) => calls.filter((call) => call.name === "ledger").length;

function fixture() {
  const sent = [];
  const done = task(2, "Done task", { state: "done", finished_at: NOW - 10 });
  const views = {
    first: {
      now: NOW,
      view: {
        repo_owner: REPO_OWNER, repo_id: "first", read_at: NOW - 5,
        tasks: [task(1, "Open task", { state: "claimed", assignee: OPERATOR }), done], names: {},
      },
    },
  };
  const snapshot = { viewer: OPERATOR, scope: `wss://buzz.example:${OPERATOR}`, session: { outbox: { send: async (input) => { sent.push(input); } } } };
  return { sent, done, views, snapshot };
}

test("the status buttons list the actions for each state", async () => {
  const { views, snapshot } = fixture();
  const result = await page(snapshot, views);
  const tables = nodes(result.tree, "table");
  const buttonsOf = (table) => nodes(table, "button").map(labelOf);
  assert.deepEqual(buttonsOf(tables[0]), ["Open task", "Resolve", "Close"]);
  assert.deepEqual(buttonsOf(tables[1]), ["Done task", "Reopen"]);
});

test("a status click asks first, and Confirm sends one command and reads the view once", async () => {
  const { sent, done, views, snapshot } = fixture();
  const result = await page(snapshot, views);
  const readsBefore = readsOf(result.calls);

  await findButton(result.tree, "Reopen").props.onClick();
  const asked = result.render();
  assert.equal(sent.length, 0, "the click sends nothing");
  assert.equal(readsOf(result.calls), readsBefore, "the click reads nothing");
  assert.ok(hasAsk(asked, "Done task", "open"));

  await findButton(asked, "Confirm").props.onClick();
  assert.deepEqual(sent, [{
    kind: 9,
    content: "Task status set to open from Buzz Desktop",
    tags: [
      ["h", COMMAND_CHANNEL],
      ["e", done.id],
      ["a", `30617:${REPO_OWNER}:first`],
      ["status", "open"],
    ],
  }]);
  assert.equal(readsOf(result.calls), readsBefore + 1, "one read after the send");
  assert.equal(findButton(result.render(), "Confirm"), undefined, "the question is gone");
});

test("Cancel sends nothing and reads nothing", async () => {
  const { sent, views, snapshot } = fixture();
  const result = await page(snapshot, views);
  const readsBefore = readsOf(result.calls);

  await findButton(result.tree, "Close").props.onClick();
  const asked = result.render();
  assert.ok(hasAsk(asked, "Open task", "closed"));
  await findButton(asked, "Cancel").props.onClick();
  const after = result.render();

  assert.equal(sent.length, 0);
  assert.equal(readsOf(result.calls), readsBefore);
  assert.equal(findButton(after, "Cancel"), undefined);
});

test("a failed send shows the error and reads nothing", async () => {
  const { views, snapshot } = fixture();
  snapshot.session.outbox.send = async () => { throw new Error("relay down"); };
  const result = await page(snapshot, views);
  const readsBefore = readsOf(result.calls);

  await findButton(result.tree, "Resolve").props.onClick();
  await findButton(result.render(), "Confirm").props.onClick();
  const after = result.render();

  assert.ok(hasAlert(after, "Buzz did not send the status command: relay down"));
  assert.equal(readsOf(result.calls), readsBefore, "no read after a failed send");
});

test("a task with no command channel gets no status button", async () => {
  const result = await page({ viewer: OPERATOR, scope: `wss://buzz.example:${OPERATOR}`, session: { outbox: { send() {} } } }, {
    first: {
      now: NOW,
      view: {
        repo_owner: REPO_OWNER, repo_id: "first", read_at: NOW - 5,
        tasks: [task(3, "No channel", { command_channel: null })], names: {},
      },
    },
  });
  const table = nodes(result.tree, "table")[0];
  assert.deepEqual(nodes(table, "button").map(labelOf), ["No channel"]);
});

test("a repo change removes the prompt and sends nothing", async () => {
  const sent = [];
  const snapshot = {
    viewer: OPERATOR,
    scope: `wss://buzz.example:${OPERATOR}`,
    session: { outbox: { send: async (input) => { sent.push(input); } } },
  };
  const claimed = (index, repo) => ({
    now: NOW,
    view: {
      repo_owner: REPO_OWNER, repo_id: repo, read_at: NOW - 5,
      tasks: [task(index, "Same title", { state: "claimed", assignee: OPERATOR })], names: {},
    },
  });
  const result = await page(snapshot, { first: claimed(1, "first"), second: claimed(2, "second") });

  await findButton(result.tree, "Close").props.onClick();
  const asked = result.render();
  assert.ok(hasAsk(asked, "Same title", "closed"));

  nodes(asked, "select")[0].props.onChange({ target: { value: "second" } });
  const after = result.render();

  assert.equal(findButton(after, "Confirm"), undefined, "the prompt is gone");
  assert.equal(sent.length, 0, "nothing is sent");
});

test("Ledger opens example-repo and keeps a manual selection", async () => {
  const { snapshot, views } = fixture();
  const result = await page(snapshot, { "another-repo": views.first, "example-repo": views.first });
  const select = nodes(result.tree, "select")[0];
  assert.equal(select.props.value, "example-repo");
  assert.deepEqual(result.calls.at(-1), { name: "ledger", repo: "example-repo" });

  select.props.onChange({ target: { value: "another-repo" } });
  await result.refresh();
  assert.equal(nodes(result.render(), "select")[0].props.value, "another-repo");
  assert.deepEqual(result.calls.at(-1), { name: "ledger", repo: "another-repo" });
});

test("Ledger selects the first repo when example-repo is absent", async () => {
  const { snapshot, views } = fixture();
  const result = await page(snapshot, { first: views.first, "another-repo": views.first });
  assert.equal(nodes(result.tree, "select")[0].props.value, "first");
  assert.deepEqual(result.calls.at(-1), { name: "ledger", repo: "first" });
});

test("Ledger makes no repo request for an empty inventory", async () => {
  const { snapshot } = fixture();
  const result = await page(snapshot, {});
  assert.equal(nodes(result.tree, "select").length, 0);
  assert.equal(readsOf(result.calls), 0);
});
