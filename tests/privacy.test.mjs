import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A copy of the repository that a test can change. */
function copyOf(t) {
  const folder = mkdtempSync(join(tmpdir(), "privacy-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const copy = join(folder, "copy");
  cpSync(ROOT, copy, { recursive: true, filter: (path) => !path.endsWith("/.git") });
  spawnSync("chmod", ["-R", "u+w", copy]);
  return { folder, copy };
}

/** Runs the check on a copy of the repository with one more file. */
function check(t, text, { name = "note.md", terms } = {}) {
  const { folder, copy } = copyOf(t);
  writeFileSync(join(copy, name), text);
  const args = [join(copy, "check/privacy.mjs")];
  if (terms) {
    writeFileSync(join(folder, "terms"), terms);
    args.push("--terms", join(folder, "terms"));
  }
  const { status, stderr } = spawnSync(process.execPath, args, { encoding: "utf8" });
  return { status, stderr };
}

// The parts are separate here, or this file fails the check itself.
const cases = [
  ["a new word", ["zor", "blat"].join(""), /note\.md: line 1: new word: /],
  ["a new word in a file name", "plugin", /new word: /, { name: ["zor", "blat.md"].join("") }],
  ["a key", "ab".repeat(32), /key or hash/],
  ["a Nostr reference", `npub1${"q".repeat(58)}`, /Nostr reference/],
  ["a UUID", ["12345678", "1234", "4234", "8234", "123456789012"].join("-"), /UUID/],
  ["an address", [10, 0, 0, 1].join("."), /IP address/],
  ["a home path", ["", "home", "robin"].join("/"), /: home path: /],
  ["a host", ["https:", "", "host.page"].join("/"), /host: host\.page/],
  ["an email address", ["robin", "host.page"].join("@"), /email address/],
  ["a binary file", "plugin\0", /not a regular UTF-8 text file/],
];
for (const [title, text, message, options] of cases) {
  test(`the check fails on ${title}`, (t) => {
    const { status, stderr } = check(t, text, options);
    assert.equal(status, 1, stderr);
    assert.match(stderr, message);
  });
}

test("the check passes on text with permitted words and reserved values", (t) => {
  const { status, stderr } = check(t, "The plugin reads https://relay.example and robin@example.org.\n");
  assert.equal(status, 0, stderr);
});

test("the check fails on a term of the terms file and does not print the term", (t) => {
  const { status, stderr } = check(t, "The plugin reads the ledger page.\n", { terms: "ledger page\n" });
  assert.equal(status, 1);
  assert.match(stderr, /private term from the terms file/);
  assert.doesNotMatch(stderr, /ledger page/);
});

// The name of the author comes from the license, because this file must not contain it.
const LICENSE = readFileSync(join(ROOT, "LICENSE"), "utf8");
const README = readFileSync(join(ROOT, "README.md"), "utf8");
const NOTICE = LICENSE.split("\n").find((line) => line.startsWith("Copyright"));
const AUTHOR = NOTICE.split(" ").at(-1);

const authorCases = [
  ["in another file", `The author is ${AUTHOR}.`, {}],
  ["in a manifest", JSON.stringify({ author: AUTHOR }), { name: "plugins/ledger/note.json" }],
  ["in another line of the license", `${LICENSE}${AUTHOR}\n`, { name: "LICENSE" }],
  ["in another line of the README", `${README}${AUTHOR}\n`, { name: "README.md" }],
  ["in the license line in another file", `${NOTICE}\n`, {}],
];
for (const [title, text, options] of authorCases) {
  test(`the check fails on the name of the author ${title}`, (t) => {
    const { status, stderr } = check(t, text, options);
    assert.equal(status, 1);
    assert.match(stderr, new RegExp(`: new word: ${AUTHOR}\n`, "i"));
  });
}

test("the check fails if the license line has more text", (t) => {
  const more = ["zor", "blat"].join("");
  const { status, stderr } = check(t, LICENSE.replace(NOTICE, `${NOTICE} ${more}`), { name: "LICENSE" });
  assert.equal(status, 1);
  assert.match(stderr, new RegExp(`LICENSE: line 3: new word: ${more}`));
});

test("the name of the author can be a term of the terms file", (t) => {
  assert.equal(check(t, "The plugin.\n", { terms: `${AUTHOR}\n` }).status, 0);
  assert.equal(check(t, `${AUTHOR}\n`, { terms: `${AUTHOR}\n` }).status, 1);
});

/** A repository with one clean commit. Its permitted identity is a reserved one. */
function historyOf(t) {
  const { copy } = copyOf(t);
  const { identity } = JSON.parse(readFileSync(join(copy, "check/allow.json"), "utf8"));
  const reserved = createHash("sha256").update("robin <robin@example.org>").digest("hex");
  for (const name of ["check/allow.json", "check/words.txt"]) {
    writeFileSync(join(copy, name), readFileSync(join(copy, name), "utf8").replace(identity, reserved));
  }
  const git = (args, env = {}) => {
    const { status, stderr } = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd: copy,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "robin", GIT_AUTHOR_EMAIL: "robin@example.org",
        GIT_COMMITTER_NAME: "robin", GIT_COMMITTER_EMAIL: "robin@example.org",
        ...env,
      },
    });
    assert.equal(status, 0, stderr);
  };
  git(["init", "--quiet"]);
  git(["add", "--all"]);
  git(["commit", "--quiet", "--message", "Add the plugins"]);
  return {
    commit: (message, env) => git(["commit", "--quiet", "--allow-empty", "--message", message], env),
    history: () => spawnSync(process.execPath, ["check/privacy.mjs", "--history"], { cwd: copy, encoding: "utf8" }),
  };
}

test("the history check passes on commits of the permitted identity", (t) => {
  const { commit, history } = historyOf(t);
  commit("Add the plugins again");
  const { status, stderr } = history();
  assert.equal(status, 0, stderr);
});

const ADDRESS = ["robin", "host.page"].join("@");
const messageCases = [
  ["the name of the author", `Add the plugins of ${AUTHOR}`, new RegExp(`: commit: line 1: new word: ${AUTHOR}\n`, "i")],
  ["an address", `Add the plugins\n\n${ADDRESS}`, /: commit: line 3: email address: /],
  ["a line that copies a header", `Add the plugins\n\nparent ${"ab".repeat(20)}`, /: commit: line 3: key or hash: /],
  ["a line that copies the author field", `Add the plugins\n\nauthor ${AUTHOR} <${ADDRESS}> 1 +0000`, /: commit: line 3: email address: /],
];
for (const [title, message, expected] of messageCases) {
  test(`the history check fails on ${title} in a commit message`, (t) => {
    const { commit, history } = historyOf(t);
    commit(message);
    const { status, stderr } = history();
    assert.equal(status, 1);
    assert.match(stderr, expected);
  });
}

// Each value has only permitted words, so only the rule for the identity can fail.
const identityCases = [
  ["author name", "author", { GIT_AUTHOR_NAME: "plugin" }],
  ["author address", "author", { GIT_AUTHOR_EMAIL: "plugin@example.org" }],
  ["committer name", "committer", { GIT_COMMITTER_NAME: "plugin" }],
  ["committer address", "committer", { GIT_COMMITTER_EMAIL: "plugin@example.org" }],
];
for (const [title, field, env] of identityCases) {
  test(`the history check fails on a different ${title}`, (t) => {
    const { commit, history } = historyOf(t);
    commit("Add the plugins again", env);
    const { status, stderr } = history();
    assert.equal(status, 1);
    assert.match(stderr, new RegExp(`: commit: identity not permitted: ${field} `));
    assert.match(stderr, /\n1 problems\./);
  });
}

test("the check fails on a Rust package that is not from the public registry", (t) => {
  const source = ["https:", "", "host.page", "index"].join("/");
  const lock = (from) => `version = 4\n\n[[package]]\nname = "${["zor", "blat"].join("")}"\nversion = "1.0.0"\nsource = "registry+${from}"\nchecksum = "${"ab".repeat(32)}"\n`;
  const refused = check(t, lock(source), { name: "Cargo.lock" });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Rust package: /);
  assert.equal(check(t, lock("https://github.com/rust-lang/crates.io-index"), { name: "Cargo.lock" }).status, 0);
});
