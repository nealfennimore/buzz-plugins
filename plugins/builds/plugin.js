// The Builds page. It shows the Nix builds on a builder from the view
// "builds" of the hosted API. The page only reads. It has no button that
// changes state, and it does not show the body of a log.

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
const MARK = { color: "var(--text-warning, #e0a030)", fontWeight: 600 };
const HEADING = { font: '600 15px/1.4 Inter, -apple-system, "Segoe UI", system-ui, sans-serif', margin: "16px 0 8px" };

const ICON = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
  '<path d="M4 20V10l4-3 4 3v10M12 20V6l4-2 4 2v14M2 20h20" fill="none" stroke="#808080" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'
);

// The proxy keeps an answer for 5 seconds, and the collector writes every
// 30 seconds, so a shorter poll gains nothing.
const POLL_MS = 30000;
// An active build with no log output for this time gets a mark.
const QUIET_SECONDS = 600;
// "<32 characters of hash>-<name>.drv"
const DRV = /^[0-9a-z]{32}-(.+)\.drv$/;

const isTime = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

// "2 h 5 min", "4 min 9 s" or "45 s". A value that is not a time gives "—".
function durationLabel(seconds) {
  if (!isTime(seconds)) return "—";
  const whole = Math.floor(seconds);
  if (whole >= 3600) return `${Math.floor(whole / 3600)} h ${Math.floor((whole % 3600) / 60)} min`;
  if (whole >= 60) return `${Math.floor(whole / 60)} min ${whole % 60} s`;
  return `${whole} s`;
}

// The mark of an active build, or null. The log of a build can be quiet
// while the build computes, for example in a link step. The CPU time tells
// the two cases apart, if the collector has it.
function quietMark(record, now) {
  if (!isTime(now) || !isTime(record.log_at)) return null;
  const logAge = now - record.log_at;
  if (logAge < QUIET_SECONDS) return null;
  const age = durationLabel(logAge);
  if (!isTime(record.cpu_at)) return { warn: true, text: `no log output for ${age}, CPU use not known` };
  if (now - record.cpu_at < QUIET_SECONDS) return { warn: false, text: `no log output for ${age}, CPU in use` };
  // The two times differ, so each one gets its own duration.
  return { warn: true, text: `no log output for ${age}, no CPU use for ${durationLabel(now - record.cpu_at)}` };
}

export const inject = ["host", "pages", "react"];

export async function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;

  const { settings, problems } = await readSettings(ctx.host);
  if (problems) {
    ctx.pages.register({
      id: "builds", title: "Builds", primary: true, icon: ICON,
      component: () => problemsView(h, problems),
    });
    return;
  }

  function timeLabel(timestamp) {
    if (!isTime(timestamp)) return "—";
    return new Date(timestamp * 1000).toLocaleString(undefined, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
    });
  }

  // The name of the derivation, with the full base name as the title.
  function drvName(drv) {
    const match = typeof drv === "string" ? DRV.exec(drv) : null;
    return match
      ? h("span", { title: drv }, match[1], " ", h("code", { style: CODE }, drv.slice(0, 8)))
      : h("span", null, String(drv));
  }

  const userLabel = (user) => (typeof user === "string" && user ? user : "—");
  const text = (value) => (typeof value === "string" && value ? value : null);

  // The owner of a build, from the build record of a ledger task: the agent, the task, the repo and the commit. An agent wrote the
  // record, so each field is checked and shown as text.
  function ownerCell(owner) {
    if (owner === null || typeof owner !== "object" || !text(owner.agent) || !text(owner.task)) return "—";
    const source = [text(owner.repo), text(owner.commit) ? owner.commit.slice(0, 8) : null].filter(Boolean).join(" ");
    return h("span", { "data-owner": owner.task },
      h("span", { title: owner.agent }, text(owner.agent_name) || owner.agent.slice(0, 8)),
      " · ",
      h("span", { title: owner.task }, text(owner.title) || `task ${owner.task.slice(0, 8)}`),
      source ? h("span", { title: text(owner.commit) || undefined }, " · ", source,
        owner.dirty === true ? " (dirty)" : "") : null);
  }

  // A view request with only the name. The proxy refuses any other field.
  async function requestView() {
    const output = await ctx.host.runCommand("hosted", JSON.stringify({
      op: "view", body: { name: "builds" },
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
    if (view === null || view === undefined) {
      const cause = typeof response.view_error === "string" ? response.view_error : "";
      return { view: null, cause, now: response.now };
    }
    if (typeof view !== "object" || !Array.isArray(view.active) || !Array.isArray(view.ended)) {
      throw new Error(`${settings.hostLabel} returned an invalid builds view.`);
    }
    return { view, cause: "", now: response.now };
  }

  function table(titles, rows) {
    return h("div", { style: { overflowX: "auto" } },
      h("div", { style: TABLE_CARD },
        h("table", { style: TABLE },
          h("thead", null, h("tr", null,
            ...titles.map((title) => h("th", { key: title, scope: "col", style: CELL_BORDER }, title)))),
          h("tbody", null, ...rows))));
  }

  function Builds() {
    const [answer, setAnswer] = React.useState(undefined);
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
            setAnswer(next);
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

    if (answer === undefined) {
      return error ? h("p", { role: "alert" }, error) : h("p", { role: "status" }, "Loading builds…");
    }
    // A failed refresh keeps the last answer on the page. The times of that
    // answer are then old, so the page says so.
    const failed = error
      ? h("p", { role: "alert" }, `${error} The page shows the last answer.`)
      : null;
    const { view, cause, now } = answer;
    if (view === null) {
      return h("section", null, failed, h("p", { role: "alert" },
        cause && cause !== "not available"
          ? `The build list is not available: ${cause}.`
          : "The build list is not available."));
    }

    // The proxy sets "stale" from its own clock. A view with no such field
    // is not known to be fresh.
    const stale = view.stale !== false;
    const staleLine = !stale ? null : h("p", { role: "alert" },
      isTime(view.collector_time)
        ? `The data is old. The collector on the builder last reported at ${timeLabel(view.collector_time)}`
          + (isTime(now) ? `, ${durationLabel(now - view.collector_time)} ago.` : ".")
        : "The data is old. The collector on the builder does not report.",
      " The lists below do not show the builds that run now.");

    const hidden = isTime(view.active_count) ? view.active_count - view.active.length : 0;
    const counts = view.finished && typeof view.finished === "object" ? view.finished : {};
    const summary = h("p", { role: "status" },
      `Active builds: ${isTime(view.active_count) ? view.active_count : "not known"}.`,
      hidden > 0 ? ` ${hidden} of them have no row. A build gets a row after 60 seconds.` : "",
      ...["built", "not-built", "unknown"].filter((state) => isTime(counts[state]))
        .map((state) => ` Ended as ${state}: ${counts[state]}.`));

    const activeRows = view.active.map((record, index) => {
      const cell = index === view.active.length - 1 ? CELL : CELL_BORDER;
      const mark = quietMark(record, now);
      return h("tr", { key: `${record.drv} ${record.user}` },
        h("td", { style: cell }, drvName(record.drv)),
        h("td", { style: cell }, userLabel(record.user)),
        h("td", { style: cell }, ownerCell(record.owner)),
        h("td", { style: cell }, "building",
          mark ? h("span", { style: mark.warn ? MARK : null, "data-quiet": mark.warn ? "warn" : "note" },
            mark.warn ? " ⚠ " : " · ", mark.text) : null),
        h("td", { style: cell }, timeLabel(record.started_at)),
        h("td", { style: cell }, isTime(now) && isTime(record.started_at) ? durationLabel(now - record.started_at) : "—"),
        h("td", { style: cell }, timeLabel(record.log_at)),
        h("td", { style: cell }, isTime(record.cpu_seconds) ? durationLabel(record.cpu_seconds) : "—"));
    });
    const endedRows = view.ended.map((record, index) => {
      const cell = index === view.ended.length - 1 ? CELL : CELL_BORDER;
      return h("tr", { key: `${record.drv} ${record.user} ${record.state}` },
        h("td", { style: cell }, drvName(record.drv)),
        h("td", { style: cell }, userLabel(record.user)),
        h("td", { style: cell }, ownerCell(record.owner)),
        h("td", { style: cell }, String(record.state)),
        h("td", { style: cell }, durationLabel(record.duration)));
    });

    // The proxy could not read a ledger view. A row with no owner can
    // then have one.
    const ownersLine = view.owners_error === true
      ? h("p", { role: "alert" }, "The owner data is not complete. A ledger view did not load.")
      : null;

    return h("section", null,
      failed,
      staleLine,
      ownersLine,
      summary,
      h("h2", { style: HEADING }, "Active"),
      activeRows.length
        ? table(["Name", "User", "Owner", "State", "Started", "Elapsed", "Last log output", "CPU time"], activeRows)
        // With old data, an empty list does not mean that no build runs.
        : h("p", null, stale ? "No data for the active builds." : "No build of 60 seconds or more runs."),
      h("h2", { style: HEADING }, "Ended"),
      endedRows.length
        ? table(["Name", "User", "Owner", "State", "Duration"], endedRows)
        : h("p", null, stale ? "No data for the ended builds." : "No ended build of 60 seconds or more in the last 24 hours."),
    );
  }

  ctx.pages.register({ id: "builds", title: "Builds", primary: true, icon: ICON, component: Builds });
}
