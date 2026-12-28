// The plugins with the example settings, in a temporary folder with the .mjs
// name that Node reads as a module.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { render } from "../render.mjs";

export const settings = JSON.parse(readFileSync(new URL("../settings.example.json", import.meta.url), "utf8"));

const folder = mkdtempSync(join(tmpdir(), "buzz-plugins-"));
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));

async function load(name, source) {
  const file = join(folder, `${name}.mjs`);
  writeFileSync(file, source);
  return import(pathToFileURL(file).href);
}

/** The module of one plugin, rendered with the example settings. */
export const rendered = (plugin) => load(plugin, render(settings, [plugin])[plugin]["plugin.js"]);

/** The module of one plugin as the repository has it, with no settings. */
export const unrendered = (plugin) =>
  load(`${plugin}-unrendered`, readFileSync(new URL(`../plugins/${plugin}/plugin.js`, import.meta.url), "utf8"));
