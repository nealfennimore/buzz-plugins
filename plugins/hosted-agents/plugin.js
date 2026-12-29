// Buzz 1.0 plugin: a hosted agent type for agents on a remote host.
//
// Buzz 1.0 has no "server" run target. A plugin can register an agent type
// with `remote` steps instead, and Buzz then lists its agents as hosted:
// they show on the Agents page, and DMs and Solo chats work with them.
// The contract is RemoteAgentType in src/features/agents/service.ts of
// block/buzz-app.
//
// Each step runs the host command `hosted` from the
// settings. A plugin cannot sign Nostr events, so that command signs NIP-98
// with the client key and calls the /hosted/* endpoints on the host.
//
// Buzz 1.0 refuses a key that is already in the owner's agent list, so an
// agent here is always new: the host makes its key. "Create agent" picks a
// setup, which is one of the agents that the host defines, and the new
// agent runs with the harness and the model of that agent. Delete stops it
// and deletes its key.
//
// Prebuilt API v1 module: no build step and no dependencies.

export const inject = ["agents", "host", "pages", "react"];

// BEGIN SETTINGS. The program buzz-plugins writes the values into this block.
const SETTINGS = {
  hostedCommand: "",
  hostLabel: "",
  communityHost: "",
  agentTypeId: "",
  agentTypeTitle: "",
};
// END SETTINGS
const MISSING = Object.keys(SETTINGS).filter((name) => !SETTINGS[name]);
const MISSING_TEXT = `This plugin has no value for: ${MISSING.join(", ")}. ` +
  "Run buzz-plugins with your settings file, then install the folder that it writes.";

// The hosted agents connect only to this relay.
const COMMUNITY_HOST = SETTINGS.communityHost;
const HOST = SETTINGS.hostLabel;

// Each Buzz plugin is loaded as a self-contained module.
const TABLE_CARD = {
  background: "var(--surface-panel, #1f1f21)",
  border: "1px solid var(--border-standard, #333336)",
  borderRadius: "12px",
  padding: "8px",
  display: "inline-block",
};
const TABLE = {
  borderCollapse: "separate",
  borderSpacing: 0,
  border: "1px solid var(--border-standard, #3a3a3d)",
  borderRadius: "8px",
  overflow: "hidden",
  font: '14px/1.4 Inter, -apple-system, "Segoe UI", system-ui, sans-serif',
  color: "var(--text-standard, #e4e4e7)",
  background: "var(--surface-inset, #19191b)",
};
const CELL = { padding: "7px 12px", textAlign: "left", verticalAlign: "middle" };
const CELL_BORDER = { ...CELL, borderBottom: "1px solid var(--border-standard, #3a3a3d)" };
const CODE = {
  font: '12.5px/1 "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  background: "var(--surface-inset-subtle, #2c2c2f)",
  color: "var(--text-standard, #e4e4e7)",
  padding: "3px 6px",
  borderRadius: "5px",
  whiteSpace: "nowrap",
};

const ICON = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
  '<path d="M2 12h5l3-8 4 16 3-8h5" fill="none" stroke="#808080" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'
);

// Restart state of the hosted agents. Each pubkey has one entry, shared by
// every card that shows it. The entry is reserved before the first await,
// so a second click cannot send a second restart. Each state change goes to
// every subscribed card, including a card that mounts later. Only a refusal
// of the proxy (a 4xx) ends the wait early. A server error (500, 502) or a
// request with no answer is retried until the deadline, because the
// restart can still succeed.
//
// call(op, body) is the host call of this plugin. The options replace the
// clock and the timer in tests.
export function createRestarts(call, options = {}) {
  const pollMs = options.pollMs ?? 2000;
  const waitMs = options.waitMs ?? 60000;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const entries = new Map();

  const snapshot = (entry) => ({
    phase: entry.phase,
    state: entry.state,
    note: entry.note,
    marker: entry.marker,
  });

  function publish(entry) {
    for (const listener of entry.listeners) listener(snapshot(entry));
  }

  function entryFor(pubkey) {
    let entry = entries.get(pubkey);
    if (!entry) {
      entry = { phase: "idle", state: "", note: "", marker: "", deadline: 0, listeners: new Set(), looping: false };
      entries.set(pubkey, entry);
    }
    return entry;
  }

  function finish(entry, note) {
    entry.phase = "done";
    entry.note = note;
    publish(entry);
  }

  // One wait loop per entry. The loop reads only the entry, so a card that
  // mounts again sees the same state, and no second loop starts.
  async function loop(entry, pubkey) {
    if (entry.looping) return;
    entry.looping = true;
    try {
      for (;;) {
        try {
          const check = await call("restart", { pubkey, marker: entry.marker });
          entry.state = typeof check.state === "string" ? check.state : "unknown";
          entry.note = "";
          if (check.confirmed === true) {
            finish(entry, "");
            return;
          }
          publish(entry);
        } catch (err) {
          const status = errorStatus(err);
          if (status !== undefined && status >= 400 && status < 500) {
            finish(entry, `The restart failed: ${errorText(err)}`);
            return;
          }
          entry.note = `Waiting, the last answer failed: ${errorText(err)}`;
          publish(entry);
        }
        if (now() >= entry.deadline) {
          finish(entry, `The restart is not confirmed. Last unit state: ${entry.state || "unknown"}.`);
          return;
        }
        await sleep(pollMs);
      }
    } finally {
      entry.looping = false;
    }
  }

  // Returns at once. The entry is reserved before the first await.
  function start(pubkey) {
    const entry = entryFor(pubkey);
    if (entry.phase === "starting" || entry.phase === "waiting") return;
    entry.phase = "starting";
    entry.note = "";
    entry.state = "";
    publish(entry);
    (async () => {
      let answer;
      try {
        answer = await call("restart", { pubkey });
      } catch (err) {
        // No retry here: a second restart request could restart the unit twice.
        // A 4xx refusal means the proxy did not restart the unit. Any other
        // failure leaves the outcome unknown, because the request can have
        // reached the proxy with no reply.
        const status = errorStatus(err);
        if (status !== undefined && status >= 400 && status < 500) {
          finish(entry, `The restart was not started: ${errorText(err)}`);
        } else {
          finish(entry, `The restart outcome is unknown: ${errorText(err)}. View the agent before you restart it again.`);
        }
        return;
      }
      if (typeof answer.marker !== "string" || !answer.marker) {
        finish(entry, `The restart outcome is unknown: ${HOST} gave no start marker, although the restart can have started. View the agent before you restart it again.`);
        return;
      }
      entry.marker = answer.marker;
      entry.state = typeof answer.state === "string" ? answer.state : "restarting";
      entry.deadline = now() + waitMs;
      entry.phase = "waiting";
      publish(entry);
      loop(entry, pubkey);
    })();
  }

  // Calls listener with each state of the pubkey, at once and on each change.
  // The return value stops the listener.
  function subscribe(pubkey, listener) {
    const entry = entryFor(pubkey);
    entry.listeners.add(listener);
    listener(snapshot(entry));
    return () => entry.listeners.delete(listener);
  }

  function current(pubkey) {
    return snapshot(entryFor(pubkey));
  }

  return { start, subscribe, current };
}

function errorStatus(err) {
  return typeof err?.status === "number" ? err.status : undefined;
}

function errorText(err) {
  if (typeof err === "string") return err;
  if (typeof err?.message === "string" && err.message) return err.message;
  try {
    return JSON.stringify(err) || "no message";
  } catch {
    return "no message";
  }
}

export function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;

  // Without its settings, the plugin shows their names and calls nothing.
  if (MISSING.length) {
    ctx.pages.register({
      id: "attention", title: "Attention", primary: true, icon: ICON,
      component: () => h("p", { role: "alert" }, MISSING_TEXT),
    });
    return;
  }

  const shortId = (id) => id ? h("code", { style: CODE, title: id }, id.slice(0, 8)) : "—";


  // Pictures from provision, for activate, which does not get one. A lost
  // entry only means that activate publishes no picture.
  const pictures = new Map();

  async function call(op, body, signal) {
    signal?.throwIfAborted();
    const output = await ctx.host.runCommand(
      "hosted",
      JSON.stringify({ op, body }),
    );
    signal?.throwIfAborted();
    if (output == null)
      throw new Error(
        `${SETTINGS.hostedCommand} did not run. Install it on this computer.`,
      );
    let response;
    try {
      response = JSON.parse(output);
    } catch {
      throw new Error(`${SETTINGS.hostedCommand} answered with no JSON: ${output}`);
    }
    if (!response || response.ok !== true) {
      const error = new Error(response?.error || `${HOST} refused the request`);
      error.status = response?.status;
      throw error;
    }
    return response;
  }

  // The status and a text of any caught value. A host command of Buzz can
  // reject with a value that is not an Error: a string, null, or an object
  // with no message. Only a number is a status.
  function failure(err) {
    const status = typeof err?.status === "number" ? err.status : undefined;
    let text = "";
    if (typeof err === "string") text = err;
    else if (typeof err?.message === "string") text = err.message;
    else if (err != null) {
      try {
        text = JSON.stringify(err) ?? "";
      } catch {
        text = "";
      }
      if (text === "{}") text = "";
    }
    return { status, text: text.trim() || "The host command failed with no message" };
  }

  // The Restart button of one card. The state comes from the store, which
  // is shared by every card of the same agent.
  const restarts = createRestarts(call);

  function RestartButton({ pubkey }) {
    const [snap, setSnap] = React.useState(() => restarts.current(pubkey));

    React.useEffect(() => restarts.subscribe(pubkey, setSnap), [pubkey]);

    const busy = snap.phase === "starting" || snap.phase === "waiting";
    const label = busy ? `Restarting… (${snap.state || "restarting"})` : "Restart";
    return h(React.Fragment, null,
      h("button", {
        type: "button",
        disabled: busy,
        style: { marginInlineStart: "var(--space-2)" },
        onClick: () => restarts.start(pubkey),
      }, label),
      snap.note
        ? h("span", { role: "alert", style: { marginInlineStart: "var(--space-2)" } }, snap.note)
        : null,
    );
  }

  function Attention() {
    const [agents, setAgents] = React.useState(null);
    const [busy, setBusy] = React.useState(true);
    const [error, setError] = React.useState("");
    const request = React.useRef(null);

    async function load(controller, mutation) {
      request.current = controller;
      setBusy(true);
      setError("");
      let mutationError;
      try {
        if (mutation) {
          try {
            await call("attention", mutation, controller.signal);
          } catch (err) {
            // A 502, or a failure with no status (no answer of the signer
            // in time, or the limit of a host command of Buzz), can come
            // after the daemon made the change. The page then reads the
            // view again. A refusal of the proxy has its status.
            if (controller.signal.aborted) throw err;
            const { status, text } = failure(err);
            if (status !== undefined && status !== 502) throw err;
            // Only one 502 text of the proxy already says so.
            mutationError = /can have taken effect/i.test(text)
              ? text
              : `${text.replace(/\.$/, "")}. The ${mutation.action} can have taken effect`;
          }
        }
        const response = await call("attention", { action: "view" }, controller.signal);
        setAgents(response.agents);
        if (mutationError) setError(mutationError);
      } catch (err) {
        if (!controller.signal.aborted) {
          const { text } = failure(err);
          setError(mutationError ? `${mutationError}. Refresh failed: ${text}` : text);
        }
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }

    React.useEffect(() => {
      load(new AbortController());
      return () => request.current?.abort();
    }, []);

    function toggle(pubkey, ownerPaused, interest) {
      return h(
        "button",
        {
          type: "button",
          disabled: busy,
          style: { marginInlineStart: "var(--space-2)" },
          onClick: () => load(new AbortController(), {
            action: ownerPaused ? "resume" : "pause",
            pubkey,
            interest,
          }),
        },
        ownerPaused ? "Resume" : "Pause",
      );
    }

    function shortLocalTime(timestamp) {
      const date = new Date(timestamp);
      return timestamp && Number.isFinite(date.getTime())
        ? date.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })
        : "—";
    }

    function attentionTable(columns, rows) {
      return h("div", { style: { overflowX: "auto" } },
        h("div", { style: TABLE_CARD },
          h("table", { style: TABLE },
            h("thead", null, h("tr", null, ...columns.map((column) =>
              h("th", {
                key: column.label,
                scope: "col",
                style: CELL_BORDER,
              }, column.label)))),
            h("tbody", null, ...rows.map(([id, ...values], index) => {
              const cell = index === rows.length - 1 ? CELL : CELL_BORDER;
              const nowrapCell = { ...cell, whiteSpace: "nowrap" };
              return h("tr", { key: id },
                h("th", { scope: "row", style: cell }, shortId(id)),
                ...values.map((value, valueIndex) => {
                  const column = columns[valueIndex + 1];
                  return h("td", {
                    key: column.label,
                    style: column.nowrap || column.timestamp ? nowrapCell : cell,
                    title: column.timestamp ? value ?? undefined : undefined,
                  }, column.timestamp ? shortLocalTime(value) : value);
                }),
              );
            })),
          ),
        ),
      );
    }

    function watchTable(watches, paused) {
      if (!watches.length) return null;
      return attentionTable([
        { label: "Watch" },
        { label: "Type" },
        { label: "Status" },
        { label: "Occurrences", nowrap: true },
        { label: "Next fire", nowrap: true, timestamp: !paused },
        { label: "Source" },
      ], watches.map((watch) => [
        watch.id,
        watch.type,
        watch.disabled_reason ? `${watch.status} (${watch.disabled_reason})` : watch.status,
        `${watch.used} / ${watch.max_occurrences}`,
        paused ? "paused" : watch.next_fire_at,
        watch.source ?? "—",
      ]));
    }

    function recentWakesTable(wakes) {
      if (!wakes.length) return h("p", null, "No recent wakes.");
      return attentionTable([
        { label: "Wake" },
        { label: "Status" },
        { label: "Ended", timestamp: true },
      ], wakes.slice().reverse().map((wake) => [
        wake.task_id,
        wake.status,
        wake.ended_at ?? wake.queued_at,
      ]));
    }

    function agentCard(agent) {
      const view = agent.view;
      const headingStyle = { marginBlockStart: "var(--space-6)" };
      return h("section", {
        key: agent.id,
        className: "ui-card",
        style: {
          padding: "var(--space-panel-inset)",
          minWidth: 0,
          overflowWrap: "anywhere",
        },
      },
      h("h2", null, agent.name || agent.id, h(RestartButton, { pubkey: agent.pubkey })),
      view ? h(React.Fragment, null,
        h("p", null, `${view.queue_length} queued, ${view.running} running · ` +
          `${view.budget.hour.used}/${view.budget.hour.max} this hour · ` +
          `${view.budget.day.used}/${view.budget.day.max} today`),
        h("p", null, view.owner_paused ? "Paused by owner" : "Owner pause off",
          toggle(agent.pubkey, view.owner_paused)),
        ...view.interests.map((interest) => h("section", { key: interest.id },
          h("h3", { style: headingStyle }, interest.title || interest.id),
          h("p", null, interest.status,
            interest.owner_paused ? " · Paused by owner" : "",
            toggle(agent.pubkey, interest.owner_paused, interest.id)),
          watchTable(
            view.watches.filter((watch) => watch.interest === interest.id),
            view.owner_paused || interest.owner_paused || interest.status === "paused",
          ),
        )),
        view.truncated ? h("p", null, "The host omitted some watches.") : null,
        h("h3", { style: headingStyle }, "Recent wakes"),
        recentWakesTable(view.last_wakes),
      ) : h("p", null, "Daemon unreachable."));
    }

    return h("main", {
      "aria-busy": busy,
      style: {
        display: "grid",
        gap: "var(--space-2)",
        padding: "var(--space-panel-inset)",
        alignContent: "start",
        overflow: "auto",
      },
    },
    h("div", null, h("button", {
      type: "button", disabled: busy, onClick: () => load(new AbortController()),
    }, "Refresh")),
    error ? h("p", { role: "alert" }, error) : null,
    busy && !agents ? h("p", { role: "status" }, "Loading attention…") : null,
    agents?.length === 0 ? h("p", null, "No hosted agents for this owner.") : null,
    ...(agents ?? []).map(agentCard));
  }

  ctx.pages.register({
    id: "attention",
    title: "Attention",
    primary: true,
    icon: ICON,
    component: Attention,
  });

  function checkCommunity(community) {
    let host = "";
    try {
      host = new URL(community).host;
    } catch {
      // Falls through to the error below.
    }
    if (host !== COMMUNITY_HOST)
      throw new Error(
        `${HOST} agents connect only to ${COMMUNITY_HOST}. Select that community first.`,
      );
  }

  function profileBody(pubkey, name, picture) {
    return {
      pubkey,
      name,
      ...(typeof picture === "string" && picture ? { picture } : {}),
    };
  }

  function Create({ config, onChange, disabled, onReadyChange }) {
    const [setups, setSetups] = React.useState(null);
    const [error, setError] = React.useState("");
    const selected = config?.setup ?? "";

    React.useEffect(() => {
      const controller = new AbortController();
      call("setups", {}, controller.signal).then(
        (response) => setSetups(response.setups ?? []),
        (err) => {
          if (!controller.signal.aborted) setError(String(err?.message ?? err));
        },
      );
      return () => controller.abort();
    }, []);

    React.useEffect(() => {
      onReadyChange?.(Boolean(selected));
    }, [selected, onReadyChange]);

    if (error) return h("p", { role: "alert" }, `${HOST}: ${error}`);
    if (setups === null) return h("p", null, `Reading the setups on ${HOST}…`);
    return h(
      "label",
      { style: { display: "flex", flexDirection: "column", gap: "var(--space-1)" } },
      `Setup on ${HOST}`,
      h(
        "select",
        {
          value: selected,
          disabled,
          onChange: (event) =>
            onChange({ ...config, setup: event.target.value }),
        },
        h("option", { value: "" }, "Choose a setup"),
        ...setups.map((setup) => h("option", { key: setup, value: setup }, setup)),
      ),
    );
  }

  ctx.agents.register({
    id: SETTINGS.agentTypeId,
    title: SETTINGS.agentTypeTitle,
    description:
      `Runs on ${HOST} all the time, as one of the agents that it defines.`,
    // `request` makes provision safe to repeat: Buzz asks again after a
    // failure, and the host then returns the key it already made.
    defaults: () => ({ config: { setup: "", request: crypto.randomUUID() } }),
    summary: (agent) =>
      agent?.config?.setup ? `${SETTINGS.agentTypeTitle} · ${agent.config.setup}` : SETTINGS.agentTypeTitle,
    Create,
    remote: {
      provision: async ({ name, picture, community, config, signal }) => {
        checkCommunity(community);
        const setup = config?.setup;
        if (typeof setup !== "string" || !setup)
          throw new Error(`Choose a setup on ${HOST}.`);
        const request =
          typeof config?.request === "string" && config.request
            ? config.request
            : crypto.randomUUID();
        const { pubkey } = await call(
          "provision",
          { setup, request, ...profileBody(undefined, name, picture) },
          signal,
        );
        if (picture) pictures.set(pubkey, picture);
        return { pubkey, ...(picture ? { picture } : {}) };
      },
      activate: async ({ pubkey, name, community, auth, signal }) => {
        checkCommunity(community);
        await call(
          "activate",
          { ...profileBody(pubkey, name, pictures.get(pubkey)), auth },
          signal,
        );
        pictures.delete(pubkey);
      },
      profile: async ({ pubkey, community, name, picture, signal }) => {
        checkCommunity(community);
        await call("profile", profileBody(pubkey, name, picture), signal);
      },
      remove: async ({ pubkey, signal }) => {
        await call("remove", { pubkey }, signal);
      },
    },
  });
}
