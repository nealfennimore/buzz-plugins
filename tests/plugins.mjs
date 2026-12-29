// Loads a plugin the way Buzz Desktop does. The real program buzz-plugins
// answers the host command `settings` from the example settings file.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const example = join(root, "settings.example.json");
export const settings = JSON.parse(readFileSync(example, "utf8"));
export const manifest = (plugin) =>
  JSON.parse(readFileSync(join(root, "plugins", plugin, "manifest.json"), "utf8"));

const folder = mkdtempSync(join(tmpdir(), "buzz-plugins-"));
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
mkdirSync(join(folder, "buzz-plugins"));
copyFileSync(example, join(folder, "buzz-plugins/settings.json"));

// `nix flake check` names the program that it built. Without the name, Cargo
// builds it.
const [program, ...first] = process.env.BUZZ_PLUGINS ? [process.env.BUZZ_PLUGINS]
  : ["cargo", "run", "--quiet", "--locked", "--manifest-path", join(root, "programs/buzz-plugins/Cargo.toml"), "--"];

/** The output of the host command `settings` in the manifest of a plugin.
 * `config` is the folder with the settings, in place of `~/.config`. */
export function settingsOutput(plugin, config = folder) {
  const command = manifest(plugin).host.commands.find(({ id }) => id === "settings");
  assert.equal(command.program, "buzz-plugins");
  const env = { ...process.env, XDG_CONFIG_HOME: config };
  return execFileSync(program, [...first, ...command.args], { encoding: "utf8", env });
}

/** The module of a plugin as the repository has it. */
export async function load(plugin) {
  const file = join(folder, `${plugin}.mjs`);
  // A copy of a file from the Nix store would be read-only.
  writeFileSync(file, readFileSync(join(root, "plugins", plugin, "plugin.js")));
  return import(pathToFileURL(file).href);
}

/** The module of a plugin. Its host has the example settings, so a test gives
 * only the answers of the other commands. */
export async function configured(plugin) {
  const module = await load(plugin);
  const output = settingsOutput(plugin);
  return {
    ...module,
    apply: (ctx) => module.apply({
      ...ctx,
      host: {
        ...ctx.host,
        runCommand: async (id, input) => id === "settings" ? output : ctx.host.runCommand(id, input),
      },
    }),
  };
}
