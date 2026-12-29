#!/usr/bin/env node
// Fails on text that can identify a person, a host or an installation.
//
// Usage: node check/privacy.mjs [--terms <file>] [<folder>]
//        node check/privacy.mjs [--terms <file>] --history [<revision>]
//        node check/privacy.mjs --new-words [<folder>]
//
// The repository holds no list of private terms. The check goes the other
// way: each word must be in check/words.txt, and each key, UUID, address and
// host must be reserved for examples or be in check/allow.json. A private
// name is thus a new word, and the check fails.
//
// The name of the author is public in one line of LICENSE and one line of
// README.md. `lines` in check/allow.json has the SHA-256 of each of these
// lines. The name itself is in no list, so it fails in each other place.
//
// `identity` in check/allow.json is the SHA-256 of "name <address>". It is the
// only permitted author and committer of a commit.
//
// --history reads each commit up to the revision: its files, its message and
// its author. It uses the lists of the folder that holds this script.
// --terms adds a file with private terms, one on each line. Keep that file in
// a private place.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const list = (name) => readFileSync(join(HERE, name), "utf8").split("\n").filter(Boolean);
const allow = JSON.parse(readFileSync(join(HERE, "allow.json"), "utf8"));
const WORDS = "check/words.txt";
const HISTORY_WORDS = "check/history-words.txt";

const RESERVED_HOST = /(^|\.)(example|test|invalid|localhost|example\.(com|net|org))$/;
const RESERVED_IP = /^(127\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|0\.0\.0\.0$)/;
const RULES = [
  ["key or hash", /(?<![0-9a-zA-Z])[0-9a-fA-F]{32,}(?![0-9a-zA-Z])/g, (value) =>
    allow.keys.includes(value) || value === allow.identity || Object.values(allow.lines).includes(value)],
  ["Nostr reference", /(npub|nsec|note|nevent|naddr|nprofile|ncryptsec)1[02-9ac-hj-np-z]{20,}/g, () => false],
  ["UUID", /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (value) => allow.uuids.includes(value)],
  ["IP address", /(?<![\d.])\d{1,3}(\.\d{1,3}){3}(?![\d.])/g, (value) => RESERVED_IP.test(value)],
  ["home path", /\/(home|Users|root)(?![\w-])(\/[\w.-]+)?/g, () => false],
  ["host", /(?<=\b(?!buzz:)[a-z][a-z0-9+.-]*:\/\/)[^\s/?#"'`<>()|\\$[\]*^]+/gi, (value) => {
    const host = value.replace(/^.*@/, "").replace(/:\d+$/, "").replace(/[.,;:]+$/, "").toLowerCase();
    return RESERVED_HOST.test(host) || allow.hosts.includes(host) || !/[a-z0-9]/.test(host);
  }],
  ["email address", /[\w.+-]+@[\w-]+(\.[\w-]+)+/g, (value) =>
    allow.emails.includes(value) || RESERVED_HOST.test(value.split("@")[1].toLowerCase())],
];

/** The words of a text: runs of letters and digits, with camelCase split. A run of only digits is no word. */
function* wordsOf(text) {
  const plain = text
    .replace(/\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}|\\[a-zA-Z]/g, " ")
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");
  for (const [word] of plain.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    if (word.length > 1 && /\p{L}/u.test(word)) yield word.toLowerCase();
  }
}

/** The inputs of flake.lock. Its revisions and hashes are public, so only the sources are checked. */
function lockProblems(text) {
  return Object.values(JSON.parse(text).nodes).filter((node) => node.locked).flatMap(({ locked }) => {
    const source = locked.type === "github" ? `github:${locked.owner}/${locked.repo}` : `${locked.type} ${locked.url ?? ""}`;
    return allow.inputs.includes(source) ? [] : [`flake input: ${source}`];
  });
}

/** The packages of Cargo.lock that are not public packages of crates.io or programs of this repository. */
function cargoLockProblems(text) {
  const source = "registry+https://github.com/rust-lang/crates.io-index";
  return text.split(/^\[\[package\]\]$/m).slice(1).flatMap((entry) => {
    const { name, checksum } = Object.fromEntries([...entry.matchAll(/^(\w+) = "([^"]*)"$/gm)].map(([, key, value]) => [key, value]));
    if (allow.packages.includes(name)) return [];
    return entry.includes(`\nsource = "${source}"\n`) && /^[0-9a-f]{64}$/.test(checksum) ? [] : [`Rust package: ${name}`];
  });
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** The text without the author line that check/allow.json permits in this file. */
function withoutAuthorLine(path, text) {
  if (!Object.hasOwn(allow.lines, path)) return text;
  const permitted = (line) => sha256(line) === allow.lines[path];
  return text.split("\n").map((line) => (permitted(line) ? "" : line)).join("\n");
}

/** The problems of one text. `known` has the permitted words, and `used` collects the words. */
function problemsOf(path, content, { known, used, terms }) {
  const found = [];
  const text = withoutAuthorLine(path, content);
  const lower = `${path}\n${text}`.toLowerCase();
  for (const term of terms) if (lower.includes(term)) found.push("private term from the terms file");
  if (path === WORDS || path === HISTORY_WORDS) return found;
  if (path === "flake.lock") return [...found, ...lockProblems(text)];
  if (/(^|\/)Cargo\.lock$/.test(path)) return [...found, ...cargoLockProblems(text)];
  text.split("\n").concat(path).forEach((line, index) => {
    for (const [name, pattern, permitted] of RULES) {
      for (const [value] of line.matchAll(pattern)) {
        if (!permitted(value)) found.push(`line ${index + 1}: ${name}: ${value}`);
      }
    }
    for (const word of wordsOf(line)) {
      used?.add(word);
      if (!known.has(word)) found.push(`line ${index + 1}: new word: ${word}`);
    }
  });
  return found;
}

function* filesOf(folder, at = folder) {
  for (const entry of readdirSync(at).sort()) {
    const path = join(at, entry);
    if (at === folder && entry === ".git") continue;
    const stat = lstatSync(path);
    if (stat.isDirectory()) yield* filesOf(folder, path);
    else yield [relative(folder, path), stat.isFile() ? readFileSync(path) : null];
  }
}

const decoder = new TextDecoder("utf-8", { fatal: true });
function decode(bytes) {
  if (bytes === null) return null;
  try {
    const text = decoder.decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

function checkFile(path, bytes, context) {
  const text = decode(bytes);
  return text === null ? ["not a regular UTF-8 text file"] : problemsOf(path, text, context);
}

function checkFolder(folder, terms) {
  const known = new Set(list("words.txt"));
  const used = new Set();
  const problems = [];
  for (const [path, bytes] of filesOf(folder)) {
    for (const problem of checkFile(path, bytes, { known, used, terms })) problems.push(`${path}: ${problem}`);
  }
  // A word that is not in use must not stay in the public list.
  for (const word of known) if (!used.has(word)) problems.push(`${WORDS}: word not in use: ${word}`);
  return problems;
}

/** The problems of a raw commit object: its author, its committer, each other header and its message. */
function commitProblems(raw, context) {
  const end = raw.indexOf("\n\n");
  const found = [];
  const headers = (end < 0 ? raw : raw.slice(0, end)).split("\n").filter((line) => {
    const [, field, identity] = /^(author|committer) (.*) \d+ [+-]\d{4}$/.exec(line) ?? [];
    if (field && sha256(identity) === allow.identity) return false;
    if (/^(author|committer) /.test(line)) found.push(`identity not permitted: ${line}`);
    // Object IDs are not private.
    return !/^(tree|parent) [0-9a-f]{40,64}$/.test(line);
  });
  const message = end < 0 ? "" : raw.slice(end + 2);
  return [...found, ...problemsOf("header", headers.join("\n"), context), ...problemsOf("message", message, context)];
}

function checkHistory(revision, terms) {
  const git = (...args) => execFileSync("git", args, { maxBuffer: 1 << 28 });
  const known = new Set([...list("words.txt"), ...list("history-words.txt")]);
  const context = { known, terms };
  const problems = [];
  const seen = new Set();
  const commits = git("rev-list", "--reverse", revision).toString().split("\n").filter(Boolean);
  if (!commits.length) throw new Error("No commits.");
  for (const commit of commits) {
    const raw = git("cat-file", "commit", commit).toString();
    for (const problem of commitProblems(raw, context)) problems.push(`${commit}: commit: ${problem}`);
    for (const entry of git("ls-tree", "-r", "-z", commit).toString().split("\0").filter(Boolean)) {
      if (seen.has(entry)) continue;
      seen.add(entry);
      const [, mode, type, id, path] = /^(\d+) (\w+) (\w+)\t([\s\S]*)$/.exec(entry);
      const regular = type === "blob" && mode !== "120000";
      for (const problem of checkFile(path, regular ? git("cat-file", "blob", id) : null, context)) {
        problems.push(`${commit}: ${path}: ${problem}`);
      }
    }
  }
  console.log(`${commits.length} commits read.`);
  return problems;
}

function main(args) {
  const option = (name) => {
    const at = args.indexOf(name);
    return at < 0 ? undefined : args.splice(at, 2)[1];
  };
  const flag = (name) => {
    const at = args.indexOf(name);
    return at >= 0 && Boolean(args.splice(at, 1));
  };
  const termsFile = option("--terms");
  const terms = termsFile === undefined ? []
    : readFileSync(termsFile, "utf8").split("\n").map((line) => line.trim().toLowerCase()).filter(Boolean);
  if (termsFile !== undefined && !terms.length) throw new Error(`${termsFile} has no terms.`);
  const history = flag("--history");
  const newWords = flag("--new-words");
  const target = args[0] ?? (history ? "HEAD" : join(HERE, ".."));

  const problems = history ? checkHistory(target, terms) : checkFolder(target, terms);
  if (newWords) {
    const words = problems.map((problem) => /: new word: (.+)$/.exec(problem)?.[1]).filter(Boolean);
    console.log([...new Set(words)].sort().join("\n"));
    return;
  }
  for (const problem of problems) console.error(problem);
  if (problems.length) {
    console.error(`${problems.length} problems. Read "The privacy check" in the README.`);
    process.exitCode = 1;
  } else {
    console.log("No private text found.");
  }
}

main(process.argv.slice(2));
