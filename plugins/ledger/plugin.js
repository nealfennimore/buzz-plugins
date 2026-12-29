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

const STATE_ORDER = ["claimed", "waiting", "ready", "blocked", "draft"];
const STALE_SECS = 2 * 60 * 60;

function ageLabel(seconds) {
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor(seconds % 86400 / 3600)}h`;
}

function timeLabel(timestamp) {
  return new Date(timestamp * 1000).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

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
const LINK = {
  background: "none",
  border: "none",
  padding: 0,
  font: "inherit",
  textAlign: "start",
  cursor: "pointer",
  color: "var(--text-standard, #e4e4e7)",
  textDecoration: "underline",
  textUnderlineOffset: "2px",
  textDecorationColor: "var(--text-subtle, #8a8a90)",
};

// The route of the Buzz repos page for one pull request or issue. Buzz
// Desktop 1.0.5 does not open a buzz:// href in a plugin page, thus the
// title is a button that gives this route to the navigation service.
// The repos page refuses a route without a community scope ("unavailable"),
// thus the click adds the viewer and the community of the relay service.
// The checks are those of parseEntityLink in Buzz Desktop.
function itemRoute(view, kind, id) {
  const { repo_owner: owner, repo_id: repo } = view;
  const isHex = (value) => typeof value === "string" && value.length === 64 && !/[^0-9a-f]/.test(value);
  if (!isHex(id) || !isHex(owner) || typeof repo !== "string" ||
      !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/.test(repo) || repo.includes("..")) return null;
  return { type: kind, owner, dtag: repo, id };
}

// The status commands of the operator. Each button sends one of them. The
// ledger counts it only from the operator key, and only in the command channel.
const COMMAND_CHANNEL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATUS_ACTIONS = [
  { status: "resolved", label: "Resolve", applies: (state) => state !== "done" && state !== "closed" },
  { status: "closed", label: "Close", applies: (state) => state !== "done" && state !== "closed" },
  { status: "open", label: "Reopen", applies: (state) => state === "done" || state === "closed" },
];

const ICON = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
  '<path d="M5 3h14v18H5zM8 8h8m-8 4h8m-8 4h5" fill="none" stroke="#808080" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'
);

export const inject = ["host", "navigation", "pages", "react", "relay"];

export async function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;

  const { settings, problems } = await readSettings(ctx.host);
  if (problems) {
    ctx.pages.register({
      id: "ledger", title: "Ledger", primary: true, icon: ICON,
      component: () => problemsView(h, problems),
    });
    return;
  }

  // The title of a pull request or an issue, as a button that opens it in
  // the Buzz repos page. `report` gets the reason if Buzz does not open it.
  function itemLink(route, title, report) {
    if (!route) return title;
    async function open() {
      let reason;
      try {
        const { viewer, origin, scope: partition } = ctx.relay.snapshot() ?? {};
        // The partition is `origin:viewer`. An older app gives no origin.
        const communityOrigin = origin ||
          (partition && viewer ? partition.slice(0, -(viewer.length + 1)) : "");
        if (!viewer || !communityOrigin) {
          reason = "no community is connected";
        } else {
          const result = await ctx.navigation.open({
            version: 1, kind: "page", pluginId: "buzz.repos", pageId: "repos",
            scope: { viewer, communityOrigin },
            route: { version: 1, params: route },
          });
          if (result?.status === "failed") reason = result.reason || "failed";
        }
      } catch (err) {
        reason = err?.message || String(err);
      }
      if (reason) {
        report(`Buzz did not open the ${route.type === "pr" ? "pull request" : "issue"}: ${reason}`);
      }
    }
    return h("button", { type: "button", style: LINK, onClick: open }, title);
  }

  // Sends one status command through the outbox of the session, so Buzz
  // Desktop signs it with the key of the operator. `report` gets a failure.
  // The result is true only when the outbox accepted the command.
  async function sendStatus(view, task, status, report) {
    try {
      const outbox = ctx.relay.snapshot()?.session?.outbox;
      if (typeof outbox?.send !== "function") {
        report("Buzz did not give the outbox of this session.");
        return false;
      }
      await outbox.send({
        kind: 9,
        content: `Task status set to ${status} from Buzz Desktop`,
        tags: [
          ["h", task.command_channel],
          ["e", task.id],
          ["a", `30617:${view.repo_owner}:${view.repo_id}`],
          ["status", status],
        ],
      });
      return true;
    } catch (err) {
      report(`Buzz did not send the status command: ${err?.message || String(err)}`);
      return false;
    }
  }

  // The status buttons of one task, or a dash when the task accepts no command.
  // A click asks through `ask` and sends nothing by itself.
  function statusButtons(view, task, ask) {
    const route = itemRoute(view, "issue", task.id);
    if (!route || typeof task.command_channel !== "string" || !COMMAND_CHANNEL.test(task.command_channel)) {
      return "—";
    }
    const actions = STATUS_ACTIONS.filter((action) => action.applies(task.state));
    if (actions.length === 0) return "—";
    return h(React.Fragment, null, ...actions.map((action, index) =>
      h(React.Fragment, { key: action.status }, index ? " · " : null,
        h("button", {
          type: "button",
          style: LINK,
          onClick: () => ask({ view, task, action }),
        }, action.label))));
  }

  const shortId = (id) => id ? h("code", { style: CODE, title: id }, id.slice(0, 8)) : "—";
  function person(names, pubkey) {
    const name = names?.[pubkey];
    if (!pubkey || typeof name !== "string" || !name) return shortId(pubkey);
    return h(React.Fragment, null, name, " (", shortId(pubkey), ")");
  }


  async function requestView(body) {
    const output = await ctx.host.runCommand("hosted", JSON.stringify({
      op: "view", body,
    }));
    if (output == null) throw new Error("buzz-remote-hosted did not run.");
    let response;
    try {
      response = JSON.parse(output);
    } catch {
      throw new Error("buzz-remote-hosted returned invalid JSON.");
    }
    if (response?.ok !== true) {
      throw new Error(response?.error || `${settings.hostLabel} refused the request.`);
    }
    return response;
  }

  // The list of repos, kept for two seconds. A change of the selected repo
  // runs the effect again at once, and a second request with the same body
  // in the same second gets the same event id. The proxy refuses that id
  // as a replay.
  let listed = null;
  async function readRepos() {
    if (listed && performance.now() - listed.at < 2000) return listed.repos;
    const list = await requestView({ name: "ledgers" });
    if (!Array.isArray(list.repos) || list.repos.some((name) => typeof name !== "string")) {
      throw new Error(`${settings.hostLabel} returned an invalid Ledger repo list.`);
    }
    listed = { repos: list.repos, at: performance.now() };
    return listed.repos;
  }

  async function readView(repo) {
    const response = await requestView({ name: "ledger", repo });
    if (!Number.isFinite(response.now) || (response.view !== null &&
        (!Number.isFinite(response.view?.read_at) || !Array.isArray(response.view?.tasks)))) {
      throw new Error(`${settings.hostLabel} returned an invalid Ledger view.`);
    }
    return response;
  }

  function Ledger() {
    const [snapshot, setSnapshot] = React.useState(null);
    const [selected, setSelected] = React.useState("");
    const [repos, setRepos] = React.useState([]);
    const [, setTick] = React.useState(0);
    const [error, setError] = React.useState("");
    // The status change that waits for the confirmation of the operator.
    const [asked, setAsked] = React.useState(null);
    const [sendError, setSendError] = React.useState("");
    // Reads the view again after a status command, without a new timer.
    const reload = React.useRef(null);

    React.useEffect(() => {
      // A new repo, chosen by the operator or by the page, drops the prompt.
      setAsked(null);
      let active = true;
      let pending = false;
      let queued = false;
      async function refresh() {
        // A read that is in flight may predate a write, so a call waits for it.
        if (pending) {
          queued = true;
          return;
        }
        pending = true;
        try {
          const names = await readRepos();
          if (!active) return;
          setRepos(names);
          const defaultRepo = names.includes(settings.defaultRepository) ? settings.defaultRepository : names[0] ?? "";
          const repo = names.includes(selected) ? selected : defaultRepo;
          if (repo !== selected) {
            setSelected(repo);
            return;
          }
          const next = repo ? await readView(repo) : { view: null };
          if (active) {
            setSnapshot({ repo, response: next, receivedAt: performance.now() });
            setError("");
          }
        } catch (err) {
          if (active) setError(err.message);
        } finally {
          pending = false;
          if (queued && active) {
            queued = false;
            refresh();
          }
        }
      }
      reload.current = refresh;
      refresh();
      const poll = setInterval(refresh, 30000);
      const clock = setInterval(() => setTick((tick) => tick + 1), 1000);
      return () => {
        active = false;
        reload.current = null;
        clearInterval(poll);
        clearInterval(clock);
      };
    }, [selected]);

    // Sends the confirmed status command, then reads the view one time.
    async function confirmStatus() {
      const { repo, view, task, action } = asked;
      setAsked(null);
      // The prompt belongs to one repo. A command for another repo is not sent.
      if (repo !== selected) return;
      setSendError("");
      const sent = await sendStatus(view, task, action.status, setSendError);
      if (sent) await reload.current?.();
    }

    const current = snapshot?.repo === selected ? snapshot : null;
    const response = current?.response;
    const view = response?.view;
    const tasks = view?.tasks ?? [];
    const finishedAt = (task) => Number.isFinite(task.finished_at) ? task.finished_at : null;
    const done = tasks.filter((task) => task.state === "done");
    // The newest finish first. A task with no time is last.
    done.sort((a, b) => (finishedAt(b) ?? -Infinity) - (finishedAt(a) ?? -Infinity));
    const titles = new Map(tasks.map((task) => [task.id, task.title]));
    const now = view ? response.now + (performance.now() - current.receivedAt) / 1000 : 0;
    const age = (timestamp) => Math.max(0, now - timestamp);
    const snapshotAge = view ? age(view.read_at) : 0;
    const open = tasks.filter((task) => task.state !== "closed" && task.state !== "done");
    open.sort((a, b) =>
      STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) ||
      (a.state === "claimed" ? a.progress_at - b.progress_at : 0) ||
      (a.state === "waiting" ? a.wait_until - b.wait_until : 0)
    );

    function table(rows, finished = false) {
      return h("div", { style: { overflowX: "auto" } },
        h("div", { style: TABLE_CARD },
          h("table", { style: TABLE },
            h("thead", null, h("tr", null,
              ...["Task", "Lane", "State", "Assignee", finished ? "Finished at" : "Last progress", "Set status"].map((title) =>
                h("th", { key: title, scope: "col", style: CELL_BORDER }, title)))),
            h("tbody", null, ...rows.map((task, index) => {
              const progressAge = Number.isFinite(task.progress_at) ? age(task.progress_at) : null;
              const waitUntil = Number.isFinite(task.wait_until) ? task.wait_until : null;
              // A wait for a person ends at wait_until. After the end, the
              // age of the task counts from the end, as in buzz-ledger.
              const waiting = (task.state === "waiting" || task.state === "claimed") && waitUntil !== null && now < waitUntil;
              const heldAge = progressAge === null ? null : (waitUntil === null ? progressAge : age(Math.max(task.progress_at, waitUntil)));
              const stale = (task.state === "claimed" || task.state === "waiting") && !waiting && heldAge > STALE_SECS;
              const stateText = waiting
                ? `waiting for ${task.wait_for || "a person"} until ${timeLabel(waitUntil)}`
                : stale ? "claimed · stale" : task.state === "waiting" ? "claimed" : task.state;
              const needs = task.state === "blocked"
                ? (task.needs ?? [])
                : [];
              const cell = index === rows.length - 1 ? CELL : CELL_BORDER;
              const nowrapCell = { ...cell, whiteSpace: "nowrap" };
              const title = task.title || shortId(task.id);
              return h("tr", { key: task.id },
                h("td", { style: cell }, itemLink(itemRoute(view, "issue", task.id), title, setError),
                  needs.length ? h("div", { style: { marginBlockStart: "var(--space-1)" } }, "Needs ",
                    ...needs.map((id, index) => h(React.Fragment, { key: id },
                      index ? ", " : null, titles.get(id) || shortId(id)))) : null),
                h("td", { style: nowrapCell }, task.lane || "—"),
                h("td", { style: nowrapCell }, stateText),
                h("td", { style: nowrapCell }, person(view.names, task.assignee)),
                h("td", { style: nowrapCell }, finished
                  ? (finishedAt(task) === null ? "—" : timeLabel(finishedAt(task)))
                  : (progressAge === null ? "—" : ageLabel(progressAge))),
                h("td", { style: nowrapCell }, statusButtons(view, task,
                  (value) => setAsked({ ...value, repo: selected }))));
            })),
          ),
        ),
      );
    }

    const ageLine = view
      ? `View age ${ageLabel(snapshotAge)}${snapshotAge > 600 ? " · View is old" : ""}`
      : response ? (selected ? "No view yet" : "No active ledger repositories") : error ? "View unavailable" : "Loading Ledger view…";
    return h("section", null,
      repos.length ? h("label", null, "Repository ",
        h("select", {
          value: selected,
          onChange: (event) => {
            setError("");
            setAsked(null);
            setSelected(event.target.value);
          },
        }, ...repos.map((name) => h("option", { key: name, value: name }, name)))) : null,
      selected ? h("h2", null, selected) : null,
      h("p", { role: snapshotAge > 600 ? "alert" : "status" }, ageLine),
      error ? h("p", { role: "alert" }, error) : null,
      asked ? h("p", { role: "status" },
        `Set "${asked.task.title || shortId(asked.task.id)}" to ${asked.action.status}? Buzz sends one status command signed by you. `,
        h("button", { type: "button", style: LINK, onClick: confirmStatus }, "Confirm"),
        " · ",
        h("button", { type: "button", style: LINK, onClick: () => setAsked(null) }, "Cancel")) : null,
      sendError ? h("p", { role: "alert" }, sendError) : null,
      response?.refresh_failed ? h("p", { role: "alert" }, "The last ledger refresh failed.") : null,
      view && (open.length ? table(open) : h("p", null, "No open tasks.")),
      view && (done.length
        ? h("details", { style: { marginBlockStart: "var(--space-2)" } },
          h("summary", { style: { marginBlockEnd: "var(--space-1)" } }, `Done (${done.length})`), table(done, true))
        : h("p", null, "Done (0)")));
  }

  ctx.pages.register({ id: "ledger", title: "Ledger", primary: true, icon: ICON, component: Ledger });
}
