// The status page of the deployment pipeline. The hosted API
// returns the newest 50 records of deploy, each with the eight fields of
// the contract. The page only reads. It has no button that changes state.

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
const CELL = { padding: "7px 12px", textAlign: "left", verticalAlign: "middle", whiteSpace: "nowrap" };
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
  '<path d="M4 6h16M4 12h16M4 18h10" fill="none" stroke="#808080" stroke-width="2" stroke-linecap="round"/>' +
  '</svg>'
);

// The proxy keeps an answer for 5 seconds, so a shorter poll gains nothing.
const POLL_MS = 30000;

export const inject = ["host", "pages", "react"];

export async function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;

  const { settings, problems } = await readSettings(ctx.host);
  if (problems) {
    ctx.pages.register({
      id: "deployments", title: "Deployments", primary: true, icon: ICON,
      component: () => problemsView(h, problems),
    });
    return;
  }

  function timeLabel(timestamp) {
    return new Date(timestamp * 1000).toLocaleString(undefined, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
    });
  }

  const shortId = (value) => typeof value === "string" && value
    ? h("code", { style: CODE, title: value }, value.slice(0, 8))
    : "—";

  // A view request with only the name. The proxy refuses any other field.
  async function requestView() {
    const output = await ctx.host.runCommand("hosted", JSON.stringify({
      op: "view", body: { name: "deployments" },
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
    const view = response.view;
    if (view !== null && (typeof view !== "object" || !Array.isArray(view.records))) {
      throw new Error(`${settings.hostLabel} returned an invalid deployments view.`);
    }
    return view;
  }

  function Deployments() {
    const [view, setView] = React.useState(undefined);
    const [error, setError] = React.useState("");

    React.useEffect(() => {
      let active = true;
      let pending = false;
      async function refresh() {
        if (pending) return;
        pending = true;
        try {
          const next = await requestView();
          if (active) {
            setView(next);
            setError("");
          }
        } catch (err) {
          if (active) setError(err.message);
        } finally {
          pending = false;
        }
      }
      refresh();
      const poll = setInterval(refresh, POLL_MS);
      return () => {
        active = false;
        clearInterval(poll);
      };
    }, []);

    if (view === undefined && !error) return h("p", { role: "status" }, "Loading deployments…");
    if (view === null) return h("p", { role: "alert" }, "The deployment list is not available.");

    const records = view?.records ?? [];
    return h("section", null,
      error ? h("p", { role: "alert" }, error) : null,
      records.length === 0
        ? h("p", null, "No deployments.")
        : h("div", { style: { overflowX: "auto" } },
          h("div", { style: TABLE_CARD },
            h("table", { style: TABLE },
              h("thead", null, h("tr", null,
                ...["Deployment", "State", "Commit", "Hosts", "Action", "Requester", "Requested"].map((title) =>
                  h("th", { key: title, scope: "col", style: CELL_BORDER }, title)))),
              h("tbody", null, ...records.map((record, index) => {
                const cell = index === records.length - 1 ? CELL : CELL_BORDER;
                return h("tr", { key: record.id },
                  h("td", { style: cell }, record.repo, " ", h("code", { style: CODE, title: record.id }, record.id)),
                  h("td", { style: cell }, record.state),
                  h("td", { style: cell }, shortId(record.commit)),
                  h("td", { style: cell }, record.hosts.join(", ")),
                  h("td", { style: cell }, record.action),
                  h("td", { style: cell }, shortId(record.requester)),
                  h("td", { style: cell }, timeLabel(record.created_at)));
              })),
            ),
          ),
        ),
    );
  }

  ctx.pages.register({ id: "deployments", title: "Deployments", primary: true, icon: ICON, component: Deployments });
}
