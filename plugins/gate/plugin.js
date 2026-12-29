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

function ageLabel(seconds) {
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor(seconds % 86400 / 3600)}h`;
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

const ICON = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
  '<path d="M4 20V4h16v16M9 4v16m6-16v16M4 9h16" fill="none" stroke="#808080" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'
);

export const inject = ["host", "navigation", "pages", "react", "relay"];

export async function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;

  const { settings, problems } = await readSettings(ctx.host);
  if (problems) {
    ctx.pages.register({
      id: "gate", title: "Gate", primary: true, icon: ICON,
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

  async function readViews() {
    const { repos } = await requestView({ name: "ledgers" });
    if (!Array.isArray(repos) || repos.some((name) => typeof name !== "string")) {
      throw new Error(`${settings.hostLabel} returned an invalid repository list.`);
    }
    return Promise.all(repos.map(async (name) => {
      try {
        return { name, ...await readView(name) };
      } catch (err) {
        return { name, error: err?.message || String(err) };
      }
    }));
  }

  async function readView(repo) {
    const response = await requestView({ name: "gate", repo });
    if (!Number.isFinite(response.now) || (response.view !== null &&
        (!Number.isFinite(response.view?.pass_at) || !Array.isArray(response.view?.prs) ||
         !Array.isArray(response.view?.merged)))) {
      throw new Error(`${settings.hostLabel} returned an invalid Gate view.`);
    }
    return response;
  }

  function Gate() {
    const [snapshot, setSnapshot] = React.useState(null);
    const [, setTick] = React.useState(0);
    const [error, setError] = React.useState("");

    React.useEffect(() => {
      let active = true;
      let pending = false;
      async function refresh() {
        if (pending) return;
        pending = true;
        try {
          const next = await readViews();
          if (active) {
            setSnapshot({ repos: next, receivedAt: performance.now() });
            setError("");
          }
        } catch (err) {
          if (active) setError(err?.message || String(err));
        } finally {
          pending = false;
        }
      }
      refresh();
      const poll = setInterval(refresh, 30000);
      const clock = setInterval(() => setTick((tick) => tick + 1), 1000);
      return () => {
        active = false;
        clearInterval(poll);
        clearInterval(clock);
      };
    }, []);

    return h("section", null,
      error ? h("p", { role: "alert" }, error) : null,
      !snapshot && !error ? h("p", { role: "status" }, "Loading Gate views…") : null,
      snapshot?.repos.length === 0 ? h("p", null, "No active repositories.") : null,
      ...(snapshot?.repos ?? []).map((repo) => h(Repository, {
        key: repo.name, repo, receivedAt: snapshot.receivedAt, report: setError,
      })));
  }

  function Repository({ repo, receivedAt, report }) {
    const { view } = repo;
    const now = repo.now + (performance.now() - receivedAt) / 1000;
    const snapshotAge = view ? Math.max(0, now - view.pass_at) : 0;
    const building = Boolean(view?.building) && snapshotAge <= 45 * 60;
    const stale = snapshotAge > 180 && !building;
    const ageLine = view
      ? `View age ${ageLabel(snapshotAge)}${stale ? " · Gate does not run" : building ? " · Build in progress" : ""}`
      : repo.error ? "View unavailable" : "No view yet";

    function agentChecks(pr) {
      const reports = Array.isArray(pr.agent_checks) ? pr.agent_checks : [];
      const current = reports.filter((check) => check?.tip === pr.tip &&
        typeof check.signer === "string" && Number.isFinite(check.reported_at) &&
        ["waiting", "running", "passed", "failed"].includes(check.state));
      if (!current.length) return null;
      return h("ul", { "aria-label": "Agent reports" }, ...current.map((check) => {
        const age = Math.max(0, now - check.reported_at);
        const old = ["waiting", "running"].includes(check.state) && age >= 90 * 60;
        return h("li", { key: check.signer },
          shortId(check.signer), ` · Agent reports ${check.state} · ${ageLabel(age)} ago`,
          old ? " · Old report" : null);
      }));
    }

    function pullRequests(rows) {
      return h("div", { style: { overflowX: "auto" } },
        h("div", { style: TABLE_CARD },
          h("table", { style: TABLE },
            h("thead", null, h("tr", null,
              ...["Pull request", "Author", "Tip", "First false condition", "Reason", "Gate check"].map((title) =>
                h("th", { key: title, scope: "col", style: CELL_BORDER }, title)))),
            h("tbody", null, ...rows.map((pr, index) => {
              const condition = pr.first_false_condition;
              let reason = pr.reason;
              if (condition === 4 && reason == null) reason = "waits for a verdict";
              if (condition == null && pr.check === "none") reason = "waits for the check";
              if (["denied", "outside", "invalid_utf8"].includes(pr.path_policy)) {
                reason = "Waits for a merge by hand";
              }
              const gateCheck = pr.gate_check?.tip === pr.tip ? pr.gate_check : null;
              const checkLabel = {
                waiting: "Waits for the build lock",
                running: "Has the build lock",
                passed: "Passed",
                failed: "Failed",
              }[gateCheck?.state ?? pr.check];
              const started = Number.isFinite(gateCheck?.started_at)
                ? ` · ${ageLabel(Math.max(0, now - gateCheck.started_at))} ago` : "";
              const cell = index === rows.length - 1 ? CELL : CELL_BORDER;
              const nowrapCell = { ...cell, whiteSpace: "nowrap" };
              const title = pr.title || shortId(pr.id);
              return h("tr", { key: pr.id },
                h("td", { style: cell }, itemLink(itemRoute(view, "pr", pr.id), title, report),
                  !pr.gate_check && building && pr.id === view.building ? " · Building" : null),
                h("td", { style: nowrapCell }, person(view.names, pr.author)),
                h("td", { style: nowrapCell }, shortId(pr.tip)),
                h("td", { style: cell }, condition ?? "—"),
                h("td", { style: cell }, reason ?? "—"),
                h("td", { style: cell }, checkLabel ?? "—", started, agentChecks(pr)));
            })),
          ),
        ),
      );
    }

    const merged = [...(view?.merged ?? [])].sort((a, b) => b.merged_at - a.merged_at);
    // Records that the gate cannot read. An entry of a wrong type does not
    // stop the page.
    const text = (value) => typeof value === "string" ? value : null;
    const badRecords = (Array.isArray(view?.bad_records) ? view.bad_records : [])
      .filter((entry) => entry && typeof entry === "object");

    return h("section", null,
      h("h2", null, repo.name),
      h("p", { role: stale || repo.error ? "alert" : "status" }, ageLine),
      repo.error ? h("p", null, repo.error) : null,
      badRecords.length ? h("div", { role: "alert" },
        h("p", null, "The gate set aside records that it cannot read. Each one needs a repair by hand."),
        h("ul", null, ...badRecords.map((entry, index) =>
          h("li", { key: index }, shortId(text(entry.pr)), " · ", shortId(text(entry.tip)), " · ",
            text(entry.problem) ?? "—")))) : null,
      view && (view.prs.length ? pullRequests(view.prs) : h("p", null, "No open or draft pull requests.")),
      view && h("h3", null, "Recent merges"),
      view && (merged.length
        ? h("div", { style: { overflowX: "auto" } },
            h("div", { style: TABLE_CARD },
              h("table", { style: TABLE },
                h("thead", null, h("tr", null,
                  ...["Pull request", "Tip", "Merged"].map((title) =>
                    h("th", { key: title, scope: "col", style: CELL_BORDER }, title)))),
                h("tbody", null, ...merged.map((pr, index) => {
                  const cell = index === merged.length - 1 ? CELL : CELL_BORDER;
                  const nowrapCell = { ...cell, whiteSpace: "nowrap" };
                  return h("tr", { key: pr.id },
                    h("td", { style: cell },
                      itemLink(itemRoute(view, "pr", pr.id), pr.title || shortId(pr.id), report)),
                    h("td", { style: nowrapCell }, shortId(pr.tip)),
                    h("td", { style: nowrapCell }, Number.isFinite(pr.merged_at)
                      ? `${ageLabel(Math.max(0, now - pr.merged_at))} ago` : "—"));
                })))))
        : h("p", null, "No recent merges.")));
  }

  ctx.pages.register({ id: "gate", title: "Gate", primary: true, icon: ICON, component: Gate });
}
