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

const ICON = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
  '<path d="M5 3h14v18H5zM8 8h8m-8 4h8m-8 4h5" fill="none" stroke="#808080" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'
);

// The status commands of the operator. Each button sends one of them. The
// ledger counts it only from the operator key, and only in the command channel.
const COMMAND_CHANNEL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATUS_ACTIONS = [
  { status: "resolved", label: "Resolve", applies: (state) => state !== "done" && state !== "closed" },
  { status: "closed", label: "Close", applies: (state) => state !== "done" && state !== "closed" },
  { status: "open", label: "Reopen", applies: (state) => state === "done" || state === "closed" },
];

const isPubkey = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const waitName = (value) => typeof value === "string" ? value.trim().replace(/^@/, "").toLowerCase() : "";

function issueRoute(view, id) {
  const { repo_owner: owner, repo_id: dtag } = view;
  if (!isPubkey(id) || !isPubkey(owner) || typeof dtag !== "string" ||
      !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/.test(dtag) || dtag.includes("..")) return null;
  return { type: "issue", owner, dtag, id };
}

export const inject = ["host", "navigation", "pages", "react", "relay"];

export async function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;

  const { settings, problems } = await readSettings(ctx.host);
  if (problems) {
    ctx.pages.register({
      id: "my-tasks", title: "My Tasks", primary: true, icon: ICON,
      component: () => problemsView(h, problems),
    });
    return;
  }

  async function read(body) {
    const output = await ctx.host.runCommand("hosted", JSON.stringify({ op: "view", body }));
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

  async function readViews() {
    const { repos } = await read({ name: "ledgers" });
    if (!Array.isArray(repos) || repos.some((repo) => typeof repo !== "string")) {
      throw new Error(`${settings.hostLabel} returned an invalid Ledger repo list.`);
    }

    const views = [];
    const warnings = [];
    for (const repo of repos) {
      try {
        const { view, now, refresh_failed: refreshFailed } = await read({ name: "ledger", repo });
        if (view === null) {
          warnings.push(`${repo} has no Ledger view yet.`);
        } else if (!Number.isFinite(now) || !Number.isFinite(view?.read_at) ||
                   !Array.isArray(view?.tasks)) {
          warnings.push(`${repo} returned an invalid Ledger view.`);
        } else {
          views.push({ repo, view });
          if (now - view.read_at > 600) warnings.push(`The Ledger view for ${repo} is old.`);
        }
        if (refreshFailed) warnings.push(`The last Ledger refresh for ${repo} failed.`);
      } catch (error) {
        warnings.push(`Buzz did not read the Ledger view for ${repo}. ${error.message}`);
      }
    }
    return { repos, views, warnings };
  }

  function MyTasks() {
    const [data, setData] = React.useState(null);
    const [readError, setReadError] = React.useState("");
    const [linkError, setLinkError] = React.useState("");
    // The status change that waits for the confirmation of the operator.
    const [asked, setAsked] = React.useState(null);
    const [sendError, setSendError] = React.useState("");
    // Reads the views again after a status command, without a new timer.
    const reload = React.useRef(null);

    React.useEffect(() => {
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
          const next = await readViews();
          if (active) {
            setData(next);
            setReadError("");
          }
        } catch (error) {
          if (active) setReadError(error.message);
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
      return () => {
        active = false;
        reload.current = null;
        clearInterval(poll);
      };
    }, []);

    const relay = ctx.relay?.snapshot?.() ?? {};
    const viewer = isPubkey(relay.viewer) ? relay.viewer : settings.operatorPubkey;
    const isOperator = viewer === settings.operatorPubkey;
    const names = new Set([viewer]);
    if (isOperator) names.add(waitName(settings.operatorName));
    for (const { view } of data?.views ?? []) {
      const name = waitName(view.names?.[viewer]);
      if (name) names.add(name);
    }

    const waiting = [];
    const assigned = [];
    const missingDecisions = new Set();
    for (const { repo, view } of data?.views ?? []) {
      for (const task of view.tasks) {
        if (task.state === "done" || task.state === "closed") continue;
        const row = { repo, view, task };
        if (isOperator && typeof task[settings.decisionField] !== "boolean") {
          missingDecisions.add(repo);
        }
        const namedWait = (task.state === "waiting" || task.state === "claimed") &&
          names.has(waitName(task.wait_for));
        if (namedWait || (isOperator && task[settings.decisionField] === true)) {
          waiting.push(row);
        } else if (task.assignee === viewer) {
          assigned.push(row);
        }
      }
    }

    // Sends one status command through the outbox of the session, so Buzz
    // Desktop signs it with the key of the operator. The result is true only
    // when the outbox accepted the command.
    async function sendStatus(view, task, status) {
      try {
        const outbox = ctx.relay?.snapshot?.()?.session?.outbox;
        if (typeof outbox?.send !== "function") {
          setSendError("Buzz did not give the outbox of this session.");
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
      } catch (error) {
        setSendError(`Buzz did not send the status command: ${error?.message || String(error)}`);
        return false;
      }
    }

    // Sends the confirmed status command, then reads the views one time.
    async function confirmStatus() {
      const { view, task, action } = asked;
      setAsked(null);
      setSendError("");
      const sent = await sendStatus(view, task, action.status);
      if (sent) await reload.current?.();
    }

    // The status buttons of one task, or a dash when the task accepts no command.
    // A click asks first and sends nothing by itself.
    function statusButtons(view, task) {
      const route = issueRoute(view, task.id);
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
            onClick: () => setAsked({ view, task, action }),
          }, action.label))));
    }

    function shortId(id) {
      return id ? h("code", { style: CODE, title: id }, id.slice(0, 8)) : "—";
    }

    function issueLink(view, task) {
      const title = task.title || shortId(task.id);
      const route = issueRoute(view, task.id);
      if (!route) return title;

      async function open() {
        setLinkError("");
        const current = ctx.relay?.snapshot?.() ?? {};
        const communityOrigin = current.origin ||
          (current.scope?.endsWith(`:${current.viewer}`)
            ? current.scope.slice(0, -(current.viewer.length + 1)) : "");
        if (!isPubkey(current.viewer) || !communityOrigin) {
          setLinkError("Connect to a Buzz community to open the task.");
          return;
        }
        try {
          const result = await ctx.navigation.open({
            version: 1, kind: "page", pluginId: "buzz.repos", pageId: "repos",
            scope: { viewer: current.viewer, communityOrigin },
            route: { version: 1, params: route },
          });
          if (result?.status === "failed") {
            setLinkError(result.reason || "Buzz did not open the task.");
          }
        } catch (error) {
          setLinkError(error.message);
        }
      }

      return h("button", { type: "button", style: LINK, onClick: open }, title);
    }

    function table(title, rows, empty) {
      if (rows.length === 0) return h("section", null, h("h2", null, title), h("p", null, empty));

      const headings = ["Task", "Repository", "Lane", "State", "Assignee", "Set status"];
      const body = rows.map(({ repo, view, task }, index) => {
        const cell = index === rows.length - 1 ? CELL : CELL_BORDER;
        const nowrapCell = { ...cell, whiteSpace: "nowrap" };
        const name = view.names?.[task.assignee];
        const state = task.state === "waiting" && task.wait_for
          ? `waiting for ${task.wait_for}` : task.state;
        return h("tr", { key: `${repo}:${task.id}` },
          h("td", { style: cell }, issueLink(view, task)),
          h("td", { style: nowrapCell }, repo),
          h("td", { style: nowrapCell }, task.lane || "—"),
          h("td", { style: nowrapCell }, state),
          h("td", { style: nowrapCell }, name
            ? h(React.Fragment, null, name, " (", shortId(task.assignee), ")")
            : shortId(task.assignee)),
          h("td", { style: nowrapCell }, statusButtons(view, task)));
      });

      return h("section", null,
        h("h2", null, title),
        h("div", { style: { overflowX: "auto" } },
          h("div", { style: TABLE_CARD },
            h("table", { style: TABLE, "aria-label": title },
              h("thead", null, h("tr", null, ...headings.map((label) =>
                h("th", { key: label, scope: "col", style: CELL_BORDER }, label)))),
              h("tbody", null, ...body)))));
    }

    const warnings = [...(data?.warnings ?? [])];
    for (const repo of missingDecisions) {
      warnings.push(`The Ledger view for ${repo} does not include decision labels.`);
    }
    const incomplete = warnings.length > 0 || Boolean(readError);
    return h("section", null,
      readError ? h("p", { role: "alert" }, readError) : null,
      linkError ? h("p", { role: "alert" }, linkError) : null,
      asked ? h("p", { role: "status" },
        `Set "${asked.task.title || shortId(asked.task.id)}" to ${asked.action.status}? Buzz sends one status command signed by you. `,
        h("button", { type: "button", style: LINK, onClick: confirmStatus }, "Confirm"),
        " · ",
        h("button", { type: "button", style: LINK, onClick: () => setAsked(null) }, "Cancel")) : null,
      sendError ? h("p", { role: "alert" }, sendError) : null,
      warnings.length ? h("ul", { role: "alert" }, ...warnings.map((warning, index) =>
        h("li", { key: index }, warning))) : null,
      !data && !readError ? h("p", { role: "status" }, "Buzz reads the Ledger views…") : null,
      data?.repos.length === 0 ? h("p", { role: "status" }, "No active ledger repositories.") : null,
      data?.views.length ? table("Waiting on you", waiting,
        incomplete ? "No matches in the available data." : "No tasks wait on you.") : null,
      data?.views.length ? table("Assigned to you", assigned,
        incomplete ? "No matches in the available data." : "No tasks are assigned to you.") : null);
  }

  ctx.pages.register({ id: "my-tasks", title: "My Tasks", primary: true, icon: ICON, component: MyTasks });
}
