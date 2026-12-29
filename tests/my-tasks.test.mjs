import assert from "node:assert/strict";
import { after, test } from "node:test";
import { configured, settings } from "./plugins.mjs";

const { apply } = await configured("my-tasks");
// The timers of each page stop here, also when an assertion fails.
const closers = [];
after(() => { for (const close of closers) close(); });
const OPERATOR = settings.operatorPubkey;
const OTHER = "b".repeat(64);
const REPO_OWNER = "c".repeat(64);
const ORIGIN = "wss://buzz.example";
const NOW = 1000;

function task(index, title, fields) {
  return {
    id: index.toString(16).padStart(64, "0"),
    title,
    lane: "nix",
    state: "ready",
    decision_operator: false,
    ...fields,
  };
}

function ledger(repo, tasks, names) {
  return {
    ok: true,
    now: NOW,
    view: { repo_owner: REPO_OWNER, repo_id: repo, read_at: NOW - 5, tasks, names },
  };
}

async function page(snapshot, views) {
  const calls = [];
  const opened = [];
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
        const request = JSON.parse(input);
        assert.equal(request.op, "view");
        calls.push(request.body);
        return JSON.stringify(request.body.name === "ledgers"
          ? { ok: true, repos: Object.keys(views) }
          : views[request.body.repo]);
      },
    },
    navigation: { open: async (route) => { opened.push(route); } },
    pages: { register: (definition) => { component = definition.component; } },
  });

  cursor = 0;
  component();
  const stop = effect();
  closers.push(stop);
  await new Promise(setImmediate);
  const render = () => {
    cursor = 0;
    return component();
  };
  return { tree: render(), render, calls, opened };
}

function nodes(node, type) {
  if (!node?.children) return [];
  return [...(node.type === type ? [node] : []), ...node.children.flatMap((child) => nodes(child, type))];
}

function buttons(tree, section) {
  const table = nodes(tree, "table").find((node) => node.props["aria-label"] === section);
  return nodes(table, "button");
}

const titles = (result, section) => buttons(result.tree, section).map((button) => button.children[0]);

test("Robin sees open assignments and decisions across repositories", async () => {
  const decision = task(1, "Decision", { decision_operator: true });
  const both = task(2, "Assignment and wait", { assignee: OPERATOR, state: "waiting", wait_for: "@ROBIN" });
  const result = await page({ viewer: OPERATOR, scope: `${ORIGIN}:${OPERATOR}` }, {
    "first-view": ledger("first", [
      decision,
      task(3, "Finished", { decision_operator: true, assignee: OPERATOR, state: "done" }),
      task(4, "Closed", { decision_operator: true, assignee: OPERATOR, state: "closed" }),
      task(5, "Different assignee", { assignee: OTHER, state: "claimed" }),
      task(6, "Blocked wait", { state: "blocked", wait_for: "Robin" }),
    ]),
    "second-view": ledger("second", [
      both,
      task(7, "Wait by key", { state: "claimed", wait_for: OPERATOR }),
      task(8, "Assignment", { assignee: OPERATOR, state: "claimed", wait_for: "Other" }),
    ]),
  });

  assert.deepEqual(result.calls, [
    { name: "ledgers" },
    { name: "ledger", repo: "first-view" },
    { name: "ledger", repo: "second-view" },
  ]);
  assert.deepEqual(titles(result, "Waiting on you"), ["Decision", "Assignment and wait", "Wait by key"]);
  assert.deepEqual(titles(result, "Assigned to you"), ["Assignment"]);

  await buttons(result.tree, "Waiting on you")[1].props.onClick();
  assert.deepEqual(result.opened, [{
    version: 1,
    kind: "page",
    pluginId: "buzz.repos",
    pageId: "repos",
    scope: { viewer: OPERATOR, communityOrigin: ORIGIN },
    route: { version: 1, params: { type: "issue", owner: REPO_OWNER, dtag: "second", id: both.id } },
  }]);
});

test("another viewer sees personal assignments and named waits", async () => {
  const result = await page({ viewer: OTHER }, {
    first: ledger("first", [
      task(1, "Decision", { decision_operator: true }),
      task(2, "Robin assignment", { assignee: OPERATOR }),
      task(3, "Viewer assignment", { assignee: OTHER }),
    ], { [OTHER]: "Other Person" }),
    second: ledger("second", [task(4, "Viewer wait", { state: "claimed", wait_for: "Other Person" })]),
  });
  assert.deepEqual(titles(result, "Waiting on you"), ["Viewer wait"]);
  assert.deepEqual(titles(result, "Assigned to you"), ["Viewer assignment"]);
});

test("Robin is the fallback and a failed repository does not hide other rows", async () => {
  const result = await page({}, {
    unavailable: { ok: false, error: "Request failed." },
    missing: { ok: true, now: NOW, view: null },
    available: {
      ...ledger("available", [
        task(1, "Older assignment", { assignee: OPERATOR, decision_operator: undefined }),
        task(2, "Wait for Robin", { state: "waiting", wait_for: "Robin", decision_operator: undefined }),
      ]),
      now: NOW + 700,
      refresh_failed: true,
    },
  });
  assert.deepEqual(titles(result, "Waiting on you"), ["Wait for Robin"]);
  assert.deepEqual(titles(result, "Assigned to you"), ["Older assignment"]);
  assert.deepEqual(nodes(result.tree, "li").map((li) => li.children[0]), [
    "Buzz did not read the Ledger view for unavailable. Request failed.",
    "missing has no Ledger view yet.",
    "The Ledger view for available is old.",
    "The last Ledger refresh for available failed.",
    "The Ledger view for available does not include decision labels.",
  ]);
});

const COMMAND_CHANNEL = "11111111-2222-4333-8444-555555555555";

const labelOf = (button) => button.children[0];
const findButton = (tree, label) => nodes(tree, "button").find((button) => labelOf(button) === label);
const hasAlert = (tree, text) => nodes(tree, "p").some((p) => p.props.role === "alert" && p.children.includes(text));
const hasAsk = (tree, title, status) => nodes(tree, "p").some((p) =>
  p.children[0] === `Set "${title}" to ${status}? Buzz sends one status command signed by you. `);
const readsOf = (calls) => calls.filter((call) => call.name === "ledger").length;

function closeFixture(send = async () => "event") {
  const sent = [];
  const claimed = task(1, "Claimed", { assignee: OPERATOR, state: "claimed", command_channel: COMMAND_CHANNEL });
  const outbox = { send: async (input) => { sent.push(input); return send(input); } };
  return {
    sent,
    claimed,
    snapshot: { viewer: OPERATOR, scope: `${ORIGIN}:${OPERATOR}`, session: { outbox } },
    views: { first: ledger("first", [claimed]) },
  };
}

test("a status button lists the actions of an assigned task", async () => {
  const { snapshot, views } = closeFixture();
  const result = await page(snapshot, views);
  const labels = buttons(result.tree, "Assigned to you").map(labelOf);
  assert.deepEqual(labels, ["Claimed", "Resolve", "Close"]);
});

test("a status click asks first, and Confirm sends one command and reads the view once", async () => {
  const { sent, claimed, snapshot, views } = closeFixture();
  const result = await page(snapshot, views);
  const readsBefore = readsOf(result.calls);

  await findButton(result.tree, "Close").props.onClick();
  const asked = result.render();
  assert.equal(sent.length, 0, "the click sends nothing");
  assert.equal(readsOf(result.calls), readsBefore, "the click reads nothing");
  assert.ok(hasAsk(asked, "Claimed", "closed"));

  await findButton(asked, "Confirm").props.onClick();
  assert.deepEqual(sent, [{
    kind: 9,
    content: "Task status set to closed from Buzz Desktop",
    tags: [
      ["h", COMMAND_CHANNEL],
      ["e", claimed.id],
      ["a", `30617:${REPO_OWNER}:first`],
      ["status", "closed"],
    ],
  }]);
  assert.equal(readsOf(result.calls), readsBefore + 1, "one read after the send");
  assert.equal(findButton(result.render(), "Confirm"), undefined, "the question is gone");
});

test("Cancel sends nothing and reads nothing", async () => {
  const { sent, snapshot, views } = closeFixture();
  const result = await page(snapshot, views);
  const readsBefore = readsOf(result.calls);

  await findButton(result.tree, "Resolve").props.onClick();
  const asked = result.render();
  assert.ok(hasAsk(asked, "Claimed", "resolved"));
  await findButton(asked, "Cancel").props.onClick();
  const after = result.render();

  assert.equal(sent.length, 0);
  assert.equal(readsOf(result.calls), readsBefore);
  assert.equal(findButton(after, "Cancel"), undefined);
});

test("a failed send shows the error and reads nothing", async () => {
  const { snapshot, views } = closeFixture(async () => { throw new Error("relay down"); });
  const result = await page(snapshot, views);
  const readsBefore = readsOf(result.calls);

  await findButton(result.tree, "Resolve").props.onClick();
  await findButton(result.render(), "Confirm").props.onClick();
  const after = result.render();

  assert.ok(hasAlert(after, "Buzz did not send the status command: relay down"));
  assert.equal(readsOf(result.calls), readsBefore, "no read after a failed send");
});

test("a task with no command channel gets no status button", async () => {
  const result = await page({ viewer: OPERATOR, scope: `${ORIGIN}:${OPERATOR}`, session: { outbox: { send() {} } } }, {
    first: ledger("first", [task(1, "No channel", { assignee: OPERATOR, state: "claimed" })]),
  });
  assert.deepEqual(buttons(result.tree, "Assigned to you").map((button) => button.children[0]), ["No channel"]);
});
