// Buzz 1.0 plugin: a decision provider that answers with Kev through GoModel.
//
// Buzz asks typed questions (yes/no, choice, score) about a piece of text,
// for example when Attention checks which events must wake an agent. The
// bundled TypeSafe provider cannot point here: its URL and its model check
// (jev-1.13.0) are in native code (src-tauri/src/decisions.rs). This plugin
// registers its own provider with the same contract instead
// (DecisionProvider in src/features/decisions/service.ts of block/buzz-app).
//
// Each decision is one POST to GoModel /v1/systemone with the model alias
// of the settings. The request and answer shapes are those of System One.
//
// The GoModel key comes from the host command `key`. The plugin keeps it in
// memory only. Plugins have no key-value storage, and the key must not go
// into the plugin source.
//
// Prebuilt API v1 module: no build step and no dependencies.

export const inject = ["decisions", "host", "react"];

// BEGIN SETTINGS. The program buzz-plugins writes the values into this block.
const SETTINGS = {
  gatewayOrigin: "",
  decisionModel: "",
  gatewayKeyCommand: "",
};
// END SETTINGS
const MISSING = Object.keys(SETTINGS).filter((name) => !SETTINGS[name]);
const MISSING_TEXT = `This plugin has no value for: ${MISSING.join(", ")}. ` +
  "Run buzz-plugins with your settings file, then install the folder that it writes.";

const ENDPOINT = SETTINGS.gatewayOrigin + "/v1/systemone";
const MODEL = SETTINGS.decisionModel;

const unit = (p) => typeof p === "number" && p >= 0 && p <= 1;

// Probabilities as a map or as a list of { <field>, probability }, in the
// keys that Buzz expects. `rename` turns a key from GoModel into a Buzz key,
// or undefined to drop it.
function probabilityMap(value, field, rename) {
  const out = {};
  const put = (key, p) => {
    const k = rename(String(key));
    if (k !== undefined && unit(p)) out[k] = p;
  };
  if (Array.isArray(value)) {
    for (const entry of value) put(entry?.[field], entry?.probability);
  } else if (value && typeof value === "object") {
    for (const [key, p] of Object.entries(value)) put(key, p);
  }
  return out;
}

const highest = (probabilities) => {
  const values = Object.values(probabilities);
  return values.length ? Math.max(...values) : undefined;
};

// Buzz question -> System One question.
function wireQuestion(question) {
  switch (question.type) {
    case "yes_no":
      return { type: "noul", instructions: question.instructions };
    case "choice":
      return {
        type: "choice",
        instructions: question.instructions,
        criteria: question.options,
      };
    case "score":
      return {
        type: "score",
        instructions: question.instructions,
        criteria: question.levels,
      };
    default:
      return undefined;
  }
}

// System One answer -> Buzz answer, or undefined. Buzz checks the result
// again (checkAnswers in service.ts), so this only translates.
function readAnswer(question, answer) {
  if (!answer || typeof answer !== "object") return undefined;
  if (question.type === "yes_no") {
    return { type: "yes_no", probability: answer.noul ?? answer.probability };
  }
  if (question.type === "choice") {
    const known = (key) =>
      Object.hasOwn(question.options, key) ? key : undefined;
    const probabilities = probabilityMap(answer.probabilities, "value", known);
    return {
      type: "choice",
      choice: answer.choice,
      // Kev can leave out the confidence. Then it is the probability of the
      // label that it chose.
      confidence: unit(answer.confidence)
        ? answer.confidence
        : probabilities[answer.choice],
      probabilities,
    };
  }
  // Score. Buzz keys the probabilities by level index ("0", "1", ...). Kev
  // does too, but a level name is also accepted.
  const top = question.levels.length - 1;
  const index = (key) => {
    if (/^(0|[1-9][0-9]*)$/.test(key) && Number(key) <= top) return key;
    const i = question.levels.indexOf(key);
    return i >= 0 ? String(i) : undefined;
  };
  const probabilities = probabilityMap(answer.probabilities, "level", index);
  return {
    type: "score",
    score: answer.score,
    confidence: unit(answer.confidence)
      ? answer.confidence
      : highest(probabilities),
    probabilities,
  };
}

function failureFor(status) {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 400 || status === 404 || status === 422)
    return "invalid_request";
  if (status === 413) return "input_limit";
  if (status === 408 || status === 504) return "timeout";
  return "service_error";
}

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;

  // Without its settings, the provider reports that it needs setup. It
  // runs no command and sends no request.
  if (MISSING.length) {
    ctx.decisions.registerProvider({
      id: "gomodel",
      label: "GoModel",
      description: "Use Kev through GoModel.",
      status: () => "needs-setup",
      subscribe: () => () => {},
      decide: async () => ({ outcome: "failed", reason: "missing_credentials" }),
      Settings: () => h("p", { role: "alert" }, MISSING_TEXT),
    });
    return;
  }

  // undefined: not read yet. null: the command gave no key.
  let key;
  let status = "checking";
  let reading;
  const listeners = new Set();

  function setStatus(next) {
    if (next === status) return;
    status = next;
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // A listener that throws must not stop the others.
      }
    }
  }

  // Reads the key once. A null from runCommand means that the command is
  // not installed, failed, or printed too much.
  function readKey() {
    reading ??= ctx.host
      .runCommand("key")
      .then(
        (output) => {
          const text = typeof output === "string" ? output.trim() : "";
          key = text || null;
        },
        () => {
          key = null;
        },
      )
      .then(() => {
        reading = undefined;
        setStatus(key ? "ready" : "needs-setup");
        return key;
      });
    return reading;
  }

  async function decide(request, { signal }) {
    const apiKey = key ?? (await readKey());
    if (!apiKey) return { outcome: "failed", reason: "missing_credentials" };
    if (signal.aborted) return { outcome: "failed", reason: "timeout" };

    const questions = {};
    for (const [name, question] of Object.entries(request.questions)) {
      const wire = wireQuestion(question);
      if (!wire) return { outcome: "failed", reason: "invalid_request" };
      questions[name] = wire;
    }

    let response;
    try {
      response = await ctx.host.request({
        url: ENDPOINT,
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ model: MODEL, state: request.state, questions }),
        timeoutMs: request.timeoutMs,
      });
    } catch {
      return {
        outcome: "failed",
        reason: signal.aborted ? "timeout" : "service_error",
      };
    }

    if (response.status !== 200) {
      if (response.status === 401 || response.status === 403) {
        // The key may be replaced on this computer. Read it again next time.
        key = undefined;
      }
      return { outcome: "failed", reason: failureFor(response.status) };
    }

    let value;
    try {
      value = JSON.parse(response.body);
    } catch {
      return { outcome: "failed", reason: "invalid_response" };
    }
    const raw = value?.answers;
    if (!raw || typeof raw !== "object")
      return { outcome: "failed", reason: "invalid_response" };

    const answers = {};
    for (const [name, question] of Object.entries(request.questions)) {
      const answer = Object.hasOwn(raw, name)
        ? readAnswer(question, raw[name])
        : undefined;
      if (!answer) return { outcome: "failed", reason: "invalid_response" };
      answers[name] = answer;
    }
    const model =
      typeof value.model === "string" && value.model ? value.model : MODEL;
    return { outcome: "answered", model, answers };
  }

  function Settings() {
    const [, redraw] = React.useReducer((n) => n + 1, 0);
    React.useEffect(() => {
      listeners.add(redraw);
      return () => listeners.delete(redraw);
    }, []);
    const line =
      status === "ready"
        ? "The GoModel key is ready."
        : status === "checking"
          ? "Reading the GoModel key…"
          : `No GoModel key. Install the command ${SETTINGS.gatewayKeyCommand}, then choose Read again.`;
    return h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: "var(--space-2)" } },
      h(
        "p",
        null,
        `Sends each decision to ${ENDPOINT} with the model ${MODEL}.`,
      ),
      h("p", { role: status === "needs-setup" ? "alert" : undefined }, line),
      h(
        "button",
        {
          type: "button",
          disabled: status === "checking",
          onClick: () => {
            key = undefined;
            setStatus("checking");
            readKey();
          },
        },
        "Read again",
      ),
    );
  }

  ctx.decisions.registerProvider({
    id: "gomodel",
    label: "GoModel",
    description: `Use Kev through GoModel (${MODEL}).`,
    status: () => status,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    decide,
    Settings,
  });

  readKey();
}
