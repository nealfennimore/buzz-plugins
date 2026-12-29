// Buzz 1.0 plugin: a hosted agent type for agents on a remote host.
//
// Buzz 1.0 has no "server" run target. A plugin can register an agent type
// with `remote` steps instead, and Buzz then lists its agents as hosted:
// they show on the Agents page, and DMs and Solo chats work with them.
// The contract is RemoteAgentType in src/features/agents/service.ts of
// block/buzz-app.
//
// Each step runs the host command `hosted`, the program buzz-remote-hosted. A
// plugin cannot sign Nostr events, so that program signs NIP-98 with the client
// key and calls the /hosted/* endpoints on the host.
//
// Buzz 1.0 refuses a key that is already in the owner's agent list, so an
// agent here is always new: the host makes its key. "Create agent" picks a
// setup, which is one of the agents that the host defines, and the new
// agent runs with the harness and the model of that agent. Delete stops it
// and deletes its key.
//
// Prebuilt API v1 module: no build step and no dependencies.

export const inject = ["agents", "host", "pages", "react"];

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

// Buzz writes the ID of the plugin and this ID into the record of each agent. A
// different ID loses the agents that exist.
const TYPE = { id: "hosted", title: "Hosted agent" };

const ICON = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
  '<path d="M2 12h5l3-8 4 16 3-8h5" fill="none" stroke="#808080" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'
);

export async function apply(ctx) {
  const React = ctx.react;
  const h = React.createElement;

  const { settings, problems } = await readSettings(ctx.host);
  // The Attention page is a separate plugin, thus this plugin registers no
  // page when its settings are correct.
  if (problems) {
    ctx.pages.register({
      id: "hosted-agents", title: "Hosted agents", primary: true, icon: ICON,
      component: () => problemsView(h, problems),
    });
    return;
  }
  // The hosted agents connect only to the relay `communityHost`.
  const { communityHost: COMMUNITY_HOST, hostLabel: HOST } = settings;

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
        `buzz-remote-hosted did not run. Install it on this computer.`,
      );
    let response;
    try {
      response = JSON.parse(output);
    } catch {
      throw new Error(`buzz-remote-hosted answered with no JSON: ${output}`);
    }
    if (!response || response.ok !== true) {
      const error = new Error(response?.error || `${HOST} refused the request`);
      error.status = response?.status;
      throw error;
    }
    return response;
  }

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
    id: TYPE.id,
    title: TYPE.title,
    description:
      `Runs on ${HOST} all the time, as one of the agents that it defines.`,
    // `request` makes provision safe to repeat: Buzz asks again after a
    // failure, and the host then returns the key it already made.
    defaults: () => ({ config: { setup: "", request: crypto.randomUUID() } }),
    summary: (agent) =>
      agent?.config?.setup ? `${TYPE.title} · ${agent.config.setup}` : TYPE.title,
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
