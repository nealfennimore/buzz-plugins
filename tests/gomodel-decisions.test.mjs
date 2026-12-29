import assert from "node:assert/strict";
import { test } from "node:test";
import { configured, settings } from "./plugins.mjs";

const { apply } = await configured("gomodel-decisions");
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Starts the plugin. `run` gives the exit code and the output of the program
 * for the input of one decision. */
async function start({ run = () => new Promise(() => {}), hasKey = true } = {}) {
  const inputs = [];
  const seen = [];
  const host = { hasKey, kills: 0 };
  let provider;
  await apply({
    react: { createElement: (type, props, ...children) => ({ type, props, children }), useReducer: () => [0, () => {}], useEffect() {} },
    host: {
      runCommand: async (id) => {
        assert.equal(id, "check");
        return host.hasKey ? "ready\n" : null;
      },
      spawn: async (id, { onStdout }) => {
        assert.equal(id, "decide");
        let exit;
        const exited = new Promise((resolve) => { exit = resolve; });
        return {
          async end(text) {
            inputs.push(JSON.parse(text));
            const [code, output = ""] = await run(inputs.at(-1));
            onStdout(output);
            exit(code);
          },
          async kill() { host.kills += 1; },
          exited,
        };
      },
    },
    decisions: { registerProvider: (value) => { provider = value; } },
  });
  provider.subscribe(() => seen.push(provider.status()));
  await flush();
  const decide = (questions, signal = new AbortController().signal) =>
    provider.decide({ state: "text", questions, timeoutMs: 1000 }, { signal });
  return { decide, host, inputs, provider, seen };
}

const QUESTIONS = {
  urgent: { type: "yes_no", instructions: "Is it urgent?" },
  team: { type: "choice", instructions: "Which team?", options: { one: "First", two: "Second" } },
  size: { type: "score", instructions: "How large?", levels: ["small", "large"] },
};

test("sends each type of question, and reads each type of answer", async () => {
  const { decide, inputs } = await start({
    run: async () => [0, JSON.stringify({
      model: "the model",
      answers: {
        urgent: { noul: 0.9 },
        team: { choice: "two", probabilities: { one: 0.2, two: 0.8, other: 0.1 } },
        size: { score: 0.7, probabilities: [{ level: "small", probability: 0.3 }, { level: "1", probability: 0.7 }] },
      },
    })],
  });
  assert.deepEqual(await decide(QUESTIONS), {
    outcome: "answered",
    model: "the model",
    answers: {
      urgent: { type: "yes_no", probability: 0.9 },
      team: { type: "choice", choice: "two", confidence: 0.8, probabilities: { one: 0.2, two: 0.8 } },
      size: { type: "score", score: 0.7, confidence: 0.7, probabilities: { 0: 0.3, 1: 0.7 } },
    },
  });
  // The program adds the model.
  assert.deepEqual(inputs, [{
    state: "text",
    questions: {
      urgent: { type: "noul", instructions: "Is it urgent?" },
      team: { type: "choice", instructions: "Which team?", criteria: { one: "First", two: "Second" } },
      size: { type: "score", instructions: "How large?", criteria: ["small", "large"] },
    },
  }]);
  assert.deepEqual(await decide({ other: { type: "other" } }), { outcome: "failed", reason: "invalid_request" });
  assert.equal(inputs.length, 1);
});

test("an answer without a model name has the name in the settings", async () => {
  const { decide } = await start({ run: async () => [0, '{"answers":{"urgent":{"probability":1}}}'] });
  assert.equal((await decide({ urgent: QUESTIONS.urgent })).model, settings.decisionModel);
});

test("each failure of the program has a reason", async () => {
  for (const [result, reason] of [
    [[10], "missing_credentials"], [[11], "unauthorized"], [[12], "service_error"], [[13], "timeout"],
    [[14], "invalid_response"], [[15], "invalid_response"], [[16], "input_limit"], [[17], "missing_credentials"],
    [[18], "invalid_request"], [[null], "service_error"], [[0, "text"], "invalid_response"],
    [[0, "{}"], "invalid_response"], [[0, '{"answers":{}}'], "invalid_response"],
  ]) {
    const { decide } = await start({ run: async () => result });
    assert.deepEqual(await decide({ urgent: QUESTIONS.urgent }), { outcome: "failed", reason }, String(result));
  }
});

test("the deadline of Buzz stops the program", async () => {
  const { decide, host } = await start();
  const controller = new AbortController();
  const result = decide({ urgent: QUESTIONS.urgent }, controller.signal);
  await flush();
  controller.abort();
  assert.deepEqual(await result, { outcome: "failed", reason: "timeout" });
  assert.equal(host.kills, 1);
  assert.deepEqual(await decide({ urgent: QUESTIONS.urgent }, controller.signal), { outcome: "failed", reason: "timeout" });
});

test("a missing key shows in Settings until the check passes", async () => {
  const { decide, host, provider, seen } = await start({ hasKey: false, run: async () => [host.hasKey ? 12 : 10] });
  assert.equal(provider.status(), "needs-setup");
  const [address, line, button] = provider.Settings({}).children;
  assert.ok(address.children[0].includes(settings.gatewayOrigin));
  assert.equal(line.props.role, "alert");
  assert.match(line.children[0], /buzz-gomodel-decide --set-key/);
  host.hasKey = true;
  await button.props.onClick();
  assert.equal(provider.status(), "ready");
  assert.deepEqual(seen, ["needs-setup", "checking", "ready"]);
  host.hasKey = false;
  await decide({ urgent: QUESTIONS.urgent });
  assert.equal(provider.status(), "needs-setup");
});
