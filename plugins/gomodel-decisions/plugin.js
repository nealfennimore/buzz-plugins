// Buzz 1.0 plugin: a decision provider that answers with Kev through GoModel.
//
// Buzz asks typed questions (yes/no, choice, score) about a piece of text,
// for example when Attention checks which events must wake an agent. The
// bundled TypeSafe provider cannot point here: its URL and its model check
// (jev-1.13.0) are in native code (src-tauri/src/decisions.rs). This plugin
// registers its own provider with the same contract instead
// (DecisionProvider in src/features/decisions/service.ts of block/buzz-app).
//
// Each decision is one run of the program buzz-gomodel-decide. The program has
// the gateway key, and it sends one POST to GoModel /v1/systemone with the
// model alias of the settings. The question and answer shapes are those of
// System One.
//
// Prebuilt API v1 module: no build step and no dependencies.

export const inject = ["decisions", "host", "react"];

// BEGIN SETTINGS. Each plugin has the same code here.
/** The settings of this computer, or the problems with them. The program
 * buzz-plugins reads them from the settings file. */
async function readSettings(host) {
  let output;
  try {
    output = await host.runCommand("settings");
  } catch {
    // The same as no output.
  }
  if (output == null) {
    return { problems: ["The program buzz-plugins did not run, or it is too old. Install the current version."] };
  }
  try {
    const { settings, problems } = JSON.parse(output);
    if (settings && typeof settings === "object") return { settings };
    if (Array.isArray(problems) && problems.length) return { problems: problems.map(String) };
  } catch {
    // Falls through to the problem below.
  }
  return { problems: ["The program buzz-plugins gave an answer that is not valid."] };
}

/** Replaces the function of a plugin that has no correct settings. */
function problemsView(h, problems) {
  return h("div", { role: "alert" },
    h("p", null, "This plugin does nothing, because its settings are not correct:"),
    h("ul", null, ...problems.map((problem) => h("li", { key: problem }, problem))),
    h("p", null, "Correct them. Then disable and enable this plugin."));
}
// END SETTINGS

// BEGIN PROGRAM. Each plugin that starts a program has the same code here.
/** Runs a program to its end, with `input` as its standard input. There is no
 * `code` if the program did not start, or if `signal` stopped it. */
function runProgram(host, id, input, signal) {
  return new Promise((resolve) => {
    const output = [];
    let process;
    const finish = (code) => {
      signal.removeEventListener("abort", stop);
      resolve({ code: code ?? undefined, output: output.join("") });
    };
    const stop = () => {
      void process?.kill().catch(() => {});
      finish();
    };
    if (signal.aborted) {
      finish();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    void (async () => {
      try {
        process = await host.spawn(id, { onStdout: (part) => { output.push(part); } });
        if (signal.aborted) {
          stop();
          return;
        }
        // A program can end before it reads its input. Its exit code then has
        // the reason.
        await process.end(input).catch(() => {});
        finish(await process.exited);
      } catch {
        stop();
      }
    })();
  });
}
// END PROGRAM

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

// The exit codes of buzz-gomodel-decide. Each other code is a "service_error".
const FAILURES = {
  10: "missing_credentials",
  11: "unauthorized",
  13: "timeout",
  14: "invalid_response",
  15: "invalid_response",
  16: "input_limit",
  17: "missing_credentials",
  18: "invalid_request",
};

export async function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;

  const { settings, problems } = await readSettings(ctx.host);
  // Without its settings, the provider reports that it needs setup. It starts
  // no other program.
  if (problems) {
    ctx.decisions.registerProvider({
      id: "gomodel",
      label: "GoModel",
      description: "Use Kev through GoModel.",
      status: () => "needs-setup",
      subscribe: () => () => {},
      decide: async () => ({ outcome: "failed", reason: "missing_credentials" }),
      Settings: () => problemsView(h, problems),
    });
    return;
  }
  const { gatewayOrigin, decisionModel: MODEL } = settings;

  let status = "checking";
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

  // Asks the program if it has a key. A null from runCommand means that the
  // program is not installed or has no key.
  async function check() {
    setStatus("checking");
    let output = null;
    try {
      output = await ctx.host.runCommand("check");
    } catch {
      // The same as no output.
    }
    setStatus(output == null ? "needs-setup" : "ready");
  }

  async function decide(request, { signal }) {
    const questions = {};
    for (const [name, question] of Object.entries(request.questions)) {
      const wire = wireQuestion(question);
      if (!wire) return { outcome: "failed", reason: "invalid_request" };
      questions[name] = wire;
    }

    const { code, output } = await runProgram(
      ctx.host, "decide", JSON.stringify({ state: request.state, questions }), signal,
    );
    if (code !== 0) {
      if (signal.aborted) return { outcome: "failed", reason: "timeout" };
      const reason = FAILURES[code] ?? "service_error";
      if (reason === "missing_credentials") setStatus("needs-setup");
      return { outcome: "failed", reason };
    }
    setStatus("ready");

    let value;
    try {
      value = JSON.parse(output);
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
          ? "Looking for the GoModel key…"
          : "No GoModel key. Run buzz-gomodel-decide --set-key in a terminal, then select Check again.";
    return h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: "var(--space-2)" } },
      h(
        "p",
        null,
        `Sends each decision to ${gatewayOrigin}/v1/systemone with the model ${MODEL}.`,
      ),
      h("p", { role: status === "needs-setup" ? "alert" : undefined }, line),
      h(
        "button",
        {
          type: "button",
          disabled: status === "checking",
          onClick: check,
        },
        "Check again",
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

  void check();
}
