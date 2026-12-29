// The plugins with the example settings, in a temporary folder with the .mjs
// name that Node reads as a module. The program buzz-plugins renders them.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const example = join(root, "settings.example.json");
export const settings = JSON.parse(readFileSync(example, "utf8"));

const folder = mkdtempSync(join(tmpdir(), "buzz-plugins-"));
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));

// `nix flake check` names the program that it built. Without the name, Cargo
// builds it.
const [program, ...args] = process.env.BUZZ_PLUGINS ? [process.env.BUZZ_PLUGINS]
  : ["cargo", "run", "--quiet", "--locked", "--manifest-path", join(root, "programs/buzz-plugins/Cargo.toml"), "--"];
const out = join(folder, "plugins");
execFileSync(program, [...args, "--settings", example, "--out", out], { stdio: ["ignore", "ignore", "inherit"] });

async function load(name, source) {
  const file = join(folder, `${name}.mjs`);
  writeFileSync(file, source);
  return import(pathToFileURL(file).href);
}

/** The module of one plugin, rendered with the example settings. */
export const rendered = (plugin) => load(plugin, readFileSync(join(out, plugin, "plugin.js"), "utf8"));

/** The module of one plugin as the repository has it, with no settings. */
export const unrendered = (plugin) =>
  load(`${plugin}-unrendered`, readFileSync(join(root, "plugins", plugin, "plugin.js"), "utf8"));
