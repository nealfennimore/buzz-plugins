#!/usr/bin/env node
// Writes the settings of one installation into the plugins.
//
// Usage: node render.mjs --settings <file.json> --out <new folder> [plugin ...]
//
// Without plugin names, it renders each plugin. It stops before it writes a
// file if a plugin lacks a setting or a value has the wrong form.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "plugins");

// Buzz permits these forms in a manifest: a bare program name, an ID with
// lowercase letters, and an HTTPS origin with no path.
const PROGRAM = [/^[A-Za-z0-9._-]{1,80}$/, "a program name with no path"];
const ID = [/^[a-z][a-z0-9]*([.-][a-z0-9]+)*$/, "lowercase letters, digits, dots and hyphens"];
const TEXT = [/^[^\p{C}]{1,60}$/u, "text of 1 to 60 characters on one line"];
const MODEL = [/^[A-Za-z0-9._:\/-]{1,120}$/, "a model name"];

// The limit of Buzz for the ID and for the name of a plugin.
const MANIFEST_BYTES = 80;

export const FORMS = {
  namespace: ID,
  hostedCommand: PROGRAM,
  hostLabel: TEXT,
  gatewayOrigin: [/^https:\/\/[a-z0-9.-]+(:[0-9]+)?$/, "an HTTPS origin with no path and no final slash"],
  decisionModel: MODEL,
  transcriptionModel: MODEL,
  gatewayKeyCommand: PROGRAM,
  dictationKeyCommand: PROGRAM,
  speechCommand: PROGRAM,
  communityHost: [/^[a-z0-9.-]+(:[0-9]+)?$/, "a host name, with a port if necessary"],
  agentTypeId: [/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters and digits, with single hyphens between them"],
  agentTypeTitle: TEXT,
  operatorPubkey: [/^[0-9a-f]{64}$/, "a public key of 64 lowercase hex characters"],
  operatorName: TEXT,
  decisionField: [/^[A-Za-z_][A-Za-z0-9_]*$/, "a JSON field name"],
  defaultRepository: [/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/, "a repository identifier"],
};

const HOSTED = { hosted: "hostedCommand" };
// The settings that go into each manifest: the program of each host command
// or process, by its ID. `origin` adds the gateway origin.
const MANIFESTS = {
  builds: { programs: HOSTED },
  deployments: { programs: HOSTED },
  gate: { programs: HOSTED },
  "gomodel-decisions": { programs: { key: "gatewayKeyCommand" }, origin: true },
  "gomodel-dictation": { programs: { key: "dictationKeyCommand" }, origin: true },
  "gomodel-read-aloud": { programs: { key: "gatewayKeyCommand", speak: "speechCommand" }, origin: true },
  "hosted-agents": { programs: HOSTED, id: "agentTypeId", name: "agentTypeTitle" },
  ledger: { programs: HOSTED },
  "my-tasks": { programs: HOSTED },
};

const BLOCK = /(\/\/ BEGIN SETTINGS\.[^\n]*\nconst SETTINGS = )\{\n([\s\S]*?)\};\n(\/\/ END SETTINGS\n)/;

/** The setting names in the settings block of one plugin. */
function blockKeys(source, plugin) {
  const match = BLOCK.exec(source);
  if (!match) throw new Error(`${plugin}/plugin.js has no settings block.`);
  return [...match[2].matchAll(/^ {2}(\w+): "",$/gm)].map(([, key]) => key);
}

/** The settings that one plugin needs, in its code and in its manifest. */
export function settingsOf(plugin) {
  const { programs, origin, id, name } = MANIFESTS[plugin];
  const source = readFileSync(join(ROOT, plugin, "plugin.js"), "utf8");
  return [...new Set(["namespace", ...blockKeys(source, plugin), ...Object.values(programs),
    ...(origin ? ["gatewayOrigin"] : []), ...[id, name].filter(Boolean)])];
}

export const plugins = () => readdirSync(ROOT).sort();

/** The two rendered files of each plugin, as `{ plugin: { file: text } }`. */
export function render(settings, names = plugins()) {
  const problems = [];
  for (const key of Object.keys(settings)) {
    if (!Object.hasOwn(FORMS, key)) problems.push(`${key}: not a setting`);
  }
  for (const plugin of names) {
    if (!Object.hasOwn(MANIFESTS, plugin)) {
      problems.push(`${plugin}: not a plugin`);
      continue;
    }
    for (const key of settingsOf(plugin)) {
      const [form, words] = FORMS[key];
      if (settings[key] === undefined || settings[key] === "") problems.push(`${key}: no value, and ${plugin} needs it`);
      else if (typeof settings[key] !== "string" || !form.test(settings[key])) problems.push(`${key}: must be ${words}`);
    }
  }
  const stop = () => {
    if (problems.length) throw new Error([...new Set(problems)].join("\n"));
  };
  stop();

  const rendered = Object.fromEntries(names.map((plugin) => {
    const rule = MANIFESTS[plugin];
    const manifest = JSON.parse(readFileSync(join(ROOT, plugin, "manifest.json"), "utf8"));
    manifest.id = `${settings.namespace}.${rule.id ? settings[rule.id] : plugin}`;
    if (rule.name) manifest.name = `${settings[rule.name]} agents`;
    for (const field of ["id", "name"]) {
      if (Buffer.byteLength(manifest[field]) > MANIFEST_BYTES) {
        problems.push(`${plugin}: the ${field} in the manifest is longer than ${MANIFEST_BYTES} bytes: ${manifest[field]}`);
      }
    }
    for (const entry of [...manifest.host.commands ?? [], ...manifest.host.processes ?? []]) {
      entry.program = settings[rule.programs[entry.id]];
    }
    if (rule.origin) manifest.host.networkOrigins = [settings.gatewayOrigin];

    const source = readFileSync(join(ROOT, plugin, "plugin.js"), "utf8");
    const values = blockKeys(source, plugin)
      .map((key) => `  ${key}: ${JSON.stringify(settings[key])},\n`).join("");
    return [plugin, {
      "manifest.json": JSON.stringify(manifest, null, 2) + "\n",
      "plugin.js": source.replace(BLOCK, (_, start, keys, end) => `${start}{\n${values}};\n${end}`),
    }];
  }));
  stop();
  return rendered;
}

/** Writes the rendered plugins into a folder that does not exist. */
export function write(rendered, out) {
  if (existsSync(out)) throw new Error(`${out} exists. Give a new folder.`);
  for (const [plugin, files] of Object.entries(rendered)) {
    mkdirSync(join(out, plugin), { recursive: true });
    for (const [file, text] of Object.entries(files)) writeFileSync(join(out, plugin, file), text);
  }
}

function main(args) {
  const options = {};
  const names = [];
  while (args.length) {
    const arg = args.shift();
    if (arg === "--settings" || arg === "--out") options[arg.slice(2)] = args.shift();
    else if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
    else names.push(arg);
  }
  if (!options.settings || !options.out) {
    throw new Error("Usage: node render.mjs --settings <file.json> --out <new folder> [plugin ...]");
  }
  write(render(JSON.parse(readFileSync(options.settings, "utf8")), names.length ? names : undefined), options.out);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
