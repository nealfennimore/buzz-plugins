import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { rendered } from "./rendered.mjs";

const authorId = "a".repeat(64);
const {
  apply, prepareText, chunkText, mentionText, mentionParts, splitHalf, noDecisionLine, MIN_SPLIT, OPERATOR,
  AUTO_KEY, MASTER_KEY, DECISIONS_KEY, OFF_NOTICE, KEV_ENDPOINT, KEV_MODEL, KEV_QUESTION, KEV_CONCURRENCY,
  KEV_DEADLINE_MS, DECISION_THRESHOLD,
} = await rendered("gomodel-read-aloud");

test("prepares message text and display names", () => {
  const key = "0".repeat(64);
  const npub = "npub1" + "q".repeat(52) + "6dgfsl";
  const message = [
    "# Status",
    "> Hello **@Alice Smith** and **everyone**.",
    "> ~~~~js",
    "> secret()",
    "> ~~~",
    "> still secret",
    "> ~~~~",
    "    a code block",
    "1. [Read the report](https://example.org/report(1))",
    "- [x] Check " + String.fromCharCode(96) + "one" + String.fromCharCode(96),
    "Signed by @Old Name (" + key + ") and nostr:" + npub + ".",
    "Email keep@example.org.",
  ].join("\r\n");
  assert.equal(
    prepareText(message, id => id === key ? "Alice Smith" : undefined),
    "Status Hello Alice Smith and everyone. Read the report Check one Signed by Alice Smith and Alice Smith. Email keep@example.org.",
  );
  assert.equal(prepareText("~~~\nsecret\n"), "");
});

test("chunks at sentence and word boundaries and preserves Unicode code points", () => {
  const sentence = "a".repeat(145) + ".";
  assert.deepEqual(chunkText(sentence + " " + "b".repeat(75)), [sentence, "b".repeat(75)]);
  const words = "one ".repeat(49).trim();
  assert.deepEqual(chunkText(words + " something"), [words, "something"]);
  const emoji = "😀".repeat(201);
  assert.deepEqual(chunkText(emoji), ["😀".repeat(200), "😀"]);
  assert.equal(chunkText("😀".repeat(4000)).length, 20);
  assert.throws(() => chunkText("😀".repeat(4001)), /4,000/);
});

test("speaks links and long numbers as short words and drops hex ids", () => {
  const hex = "0123456789abcdef".repeat(4);
  // A link of 166 characters. Kokoro refuses its spoken form.
  const issue = "buzz://issue?id=" + hex + "&owner=" + hex + "&d=example-repo";
  assert.equal(prepareText("Task: " + issue + "."), "Task: link.");
  assert.equal(
    prepareText("See https://example.org/a_(b)), http://x.example/q?a=1, <https://x.example/y> and <buzz://repo?d=z>."),
    "See link), link, link and link.");
  assert.equal(prepareText("**https://example.org/x** and nostr:nevent1" + "q".repeat(40) + "!"), "link and link!");
  assert.equal(prepareText("Bare note1" + "q".repeat(58) + " here."), "Bare link here.");
  assert.equal(prepareText("_https://example.org/x_ and _3d4e5f6a_."), "link.");
  assert.equal(prepareText("Port 8080, 123456 rows, 1234567 bytes, build 9876543210, v12345678."),
    "Port 8080, 123456 rows, number bytes, build number, vnumber.");
  const kept = "Facade deadbeef acceded abc123 on 2030-01-02 at 17:46:01, 1,234,567 people.";
  assert.equal(prepareText(kept), kept);
  assert.equal(prepareText("Ask @Old Name (" + hex + ") now.", key => key === hex ? "Alice" : undefined),
    "Ask Alice now.");
  assert.equal(prepareText("Hi nostr:" + npubOf(OPERATOR) + ".", operatorName), "Hi Robin.");
  assert.equal(mentionText("Log https://x.example/a. Hi @Robin, see 3d4e5f6a at https://x.example/b.", OPERATOR, names, operatorName),
    "Hi Robin, see at link.");
});

test("drops hex ids with the separators around them", () => {
  const hex = "0123456789abcdef".repeat(4);
  const cases = [
    ["Merged commits 5f6a7b8c, 1b2c3d4e at 17:46.", "Merged commits at 17:46."],
    ["Commits 2c3d4e5f, 6a7b8c9d, and \x603d4e5f6a\x60 merged.", "Commits merged."],
    ["Channel 1a2b3c4d-2222-4333-8444-5a6b7c8d9e0f and 0xdeadbeef12 and " + hex + ".", "Channel."],
    ["Fixed in 5f6a7b8c.", "Fixed in."],
    ["Read a, 1b2c3d4e, b, and c.", "Read a, b, and c."],
    ["Compare main and 1b2c3d4e today.", "Compare main today."],
    ["See the fix (5f6a7b8c) and [1b2c3d4e] now.", "See the fix now."],
    ["5f6a7b8c: fix the queue\n- 1b2c3d4e / 6a7b8c9d add tests", "fix the queue add tests"],
    ["Keep deadbeef, abc123, 2030-01-02 and 1234567.", "Keep deadbeef, abc123, 2030-01-02 and number."],
    ["Odd \uE002 marker 5f6a7b8c here.", "Odd marker here."],
    ["5f6a7b8c and main", "main"],
    ["main / 5f6a7b8c", "main"],
    ["Merged (5f6a7b8c, 1b2c3d4e).", "Merged."],
    ["Done, 5f6a7b8c.", "Done."],
    ["Ids 5f6a7b8c or 1b2c3d4e, then stop.", "Ids then stop."],
    ["See 5f6a7b8c; then 1b2c3d4e & 6a7b8c9d ship.", "See then ship."],
  ];
  for (const [input, spoken] of cases) assert.equal(prepareText(input), spoken, input);
  assert.equal(prepareText("5f6a7b8c, 1b2c3d4e"), "");
  assert.equal(prepareText("1b2c3d4e."), ".");
});

test("splits text in two halves at the space nearest the middle", () => {
  assert.deepEqual(splitHalf("aaaa ".repeat(10) + "b"), ["aaaa ".repeat(5).trim(), "aaaa ".repeat(5) + "b"]);
  assert.equal(splitHalf("a ".repeat(MIN_SPLIT / 2 - 1) + "a"), undefined);
  assert.equal(splitHalf("a".repeat(MIN_SPLIT * 2)), undefined);
  assert.deepEqual(splitHalf("😀".repeat(30) + " " + "😀".repeat(30)), ["😀".repeat(30), "😀".repeat(30)]);
});

function deferred() {
  let resolve;
  const promise = new Promise(settle => { resolve = settle; });
  return { promise, resolve };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

/** `kev(state, request)` answers a Kev request: a promise of { status, body }, or a throw.
 * Without `decisions`, the fixture turns the Kev filter off unless `storage` sets it. A null `key` means no key command. */
function fixture({ relay = idleRelay(), storage = new Map(), decisions = false, key = "test-key", kev } = {}) {
  if (!decisions && !storage.has(DECISIONS_KEY)) storage.set(DECISIONS_KEY, "off");
  const requests = [], audios = [], notices = new Set(), kevRequests = [];
  let keyReads = 0;
  let action, toggle, card, closeCount = 0;
  const disposers = [];
  const root = { profiles: { snapshot: () => new Map() } };
  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, String(value)); },
  };
  globalThis.document = {
    createElement: () => ({
      style: {},
      setAttribute(name, value) { this[name] = value; },
      remove() { notices.delete(this); },
    }),
    body: { append: notice => notices.add(notice) },
  };
  globalThis.Audio = class {
    paused = false;
    constructor() { audios.push(this); }
    async play() { this.paused = false; }
    pause() { this.paused = true; }
    removeAttribute() { this.src = ""; }
    load() {}
  };
  apply({
    effect: effect => { disposers.push(effect()); },
    relay,
    accountActions: { register: entry => { toggle = entry; } },
    settingsCards: { register: entry => { card = entry; } },
    react: {
      createElement: (type, props, ...children) => ({ type, props, children, text: children[0] }),
      useEffect: effect => effect(),
      useRef: initial => ({ current: initial }),
      useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    },
    conversation: { registerMessageAction: entry => { action = entry; } },
    host: {
      spawn(id, handlers) {
        assert.equal(id, "speak");
        const started = deferred();
        const exit = deferred();
        const request = { handlers, started, exit, kills: 0 };
        request.start = () => started.resolve({
          async end(text) { request.text = text; },
          async kill() { request.kills++; },
          exited: exit.promise,
        });
        request.reply = (wav, code = 0) => {
          const payload = wav.toString("base64");
          for (let offset = 0; offset < payload.length; offset += 65533) {
            handlers.onStdout(payload.slice(offset, offset + 65533));
          }
          exit.resolve(code);
        };
        requests.push(request);
        return started.promise;
      },
      async runCommand(id) {
        assert.equal(id, "key");
        keyReads++;
        if (key === null) throw new Error("not installed");
        return key;
      },
      async request(options) {
        const body = JSON.parse(options.body);
        kevRequests.push({ ...options, json: body });
        if (!kev) throw new Error("no Kev in this test");
        return kev(body.state, options);
      },
    },
  });
  return {
    requests, audios, notices, kevRequests, keyReads: () => keyReads,
    dispose: () => { for (const dispose of disposers) dispose(); },
    toggle: () => toggle.component({ open: true, onOpenChange: () => {} }),
    toggleEntry: () => toggle,
    cardEntry: () => card,
    settings: (active = () => true) => renderCard(card.component({ active })),
    click: message => action.component({ message, session: root, close: () => closeCount++ }),
    status: message => action.marker({ message, session: root }),
    closes: () => closeCount,
  };
}

/** Renders the Settings card tree. Returns its switches by label and its status text. */
function renderCard(tree) {
  const switches = {};
  let status;
  const visit = node => {
    if (!node || typeof node !== "object") return;
    if (typeof node.type === "function") return visit(node.type(node.props ?? {}));
    if (node.type === "label") {
      const input = node.children.find(child => child?.type === "input");
      if (input) {
        switches[node.children.filter(child => typeof child === "string").join("").trim()] = {
          checked: input.props.checked, disabled: input.props.disabled, role: input.props.role,
          set: checked => input.props.onChange({ target: { checked } }),
        };
      }
    }
    if (node.props?.role === "status") status = node.children.join("");
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  return { switches, status };
}

function wav(size = 44) {
  const data = Buffer.alloc(size);
  data.write("RIFF");
  data.write("WAVE", 8);
  return data;
}

test("streams a full-size WAV in fragments, plays chunks in order, and stops", async () => {
  const ui = fixture();
  const message = { id: "a", authorId, content: "x".repeat(201) };
  ui.click(message);
  ui.requests[0].start();
  await tick();
  assert.equal(ui.requests[0].text.length, 200);
  assert.deepEqual(ui.requests[0].handlers.args, [authorId]);
  ui.requests[0].reply(wav(2 * 1024 * 1024));
  await tick();
  assert.equal(ui.audios[0].paused, false);
  assert.equal(ui.status(message).props.role, "status");
  assert.equal(ui.requests.length, 2);
  ui.requests[1].start();
  await tick();
  assert.equal(ui.requests[1].text, "x");
  assert.deepEqual(ui.requests[1].handlers.args, [authorId]);
  ui.requests[1].reply(wav());
  await tick();
  ui.audios[0].onended();
  await tick();
  assert.equal(ui.audios[0].paused, false);
  ui.click(message);
  assert.equal(ui.closes(), 2);
  assert.equal(ui.audios[0].paused, true);
  assert.equal(ui.audios[0].src, "");
  assert.equal(ui.status(message), null);
  ui.dispose();
});

test("stops a helper whose spawn handle arrives late", async () => {
  const ui = fixture();
  const message = { id: "a", content: "Hi." };
  const next = { id: "b", content: "Next." };
  ui.click(message);
  ui.click(next);
  ui.requests[0].start();
  ui.requests[1].start();
  await tick();
  assert.equal(ui.requests[0].kills, 1);
  assert.equal(ui.requests[0].text, undefined);
  assert.equal(ui.requests[1].text, next.content);
  assert.deepEqual(ui.requests[1].handlers.args, [""]);
  ui.requests[0].reply(wav());
  assert.equal(ui.status(message), null);
  ui.dispose();
  assert.equal(ui.requests[1].kills, 1);
});

test("reports oversized encoded output and a missing key", async () => {
  const ui = fixture();
  const message = { id: "a", content: "Hi." };
  ui.click(message);
  ui.requests[0].handlers.onStdout("A".repeat(2_796_205));
  ui.requests[0].start();
  await tick();
  assert.equal(ui.requests[0].kills, 1);
  const [notice] = ui.notices;
  assert.equal(notice.role, "alert");
  assert.equal(notice.textContent, "The speech response exceeds 2 MiB.");
  ui.click(message);
  ui.requests[1].start();
  await tick();
  ui.requests[1].reply(wav(2 * 1024 * 1024 + 1));
  await tick();
  assert.equal([...ui.notices][0].textContent, "The speech response exceeds 2 MiB.");
  ui.click(message);
  ui.requests[2].start();
  await tick();
  ui.requests[2].reply(Buffer.alloc(0), 10);
  await tick();
  assert.equal([...ui.notices][0].textContent, "The managed GoModel key is missing or invalid.");
  ui.dispose();
  assert.equal(ui.notices.size, 0);
});

/** Starts request `index` and answers it with a WAV of 44 + `index` bytes, or with exit `code` and no output. */
async function answer(ui, index, code = 0) {
  ui.requests[index].start();
  await tick();
  ui.requests[index].reply(code ? Buffer.alloc(0) : wav(44 + index), code);
  await tick();
}

const words = count => Array.from({ length: count }, (_, index) => "w" + String(index).padStart(4, "0")).join(" ");

test("a failed request splits the chunk in two halves and plays them in order", async () => {
  const ui = fixture();
  const message = { id: "a", content: words(20) + ". Next " + "x".repeat(200) };
  ui.click(message);
  await answer(ui, 0, 12);
  assert.equal(ui.requests[0].text, words(20) + ".");
  await answer(ui, 1);
  assert.equal(ui.requests[1].text, words(10));
  assert.equal(ui.audios[0].src, undefined);
  const playing = () => resolveObjectURL(ui.audios[0].src).size - 44;
  await answer(ui, 2);
  assert.equal(ui.requests[2].text, words(20).slice(60) + ".");
  assert.equal(playing(), 1);
  // The next chunk is prefetched while the first half plays.
  assert.equal(ui.requests.length, 4);
  ui.audios[0].onended();
  await tick();
  assert.equal(playing(), 2);
  await answer(ui, 3);
  ui.audios[0].onended();
  await tick();
  assert.equal(playing(), 3);
  assert.equal(ui.notices.size, 0);
  ui.dispose();
});

test("skips a chunk that is empty after the drop", async () => {
  const ui = fixture();
  ui.click({ id: "a", content: "1b2c3d4e." });
  await tick();
  assert.equal(ui.requests.length, 0);
  assert.equal([...ui.notices][0].textContent, "This message has no text to read aloud.");
  // 200 characters of prose, then a chunk with only punctuation after the drop.
  const prose = "word ".repeat(39) + "last.";
  ui.click({ id: "b", content: prose + " -- 1b2c3d4e !" });
  await answer(ui, 0);
  assert.equal(ui.requests[0].text, prose);
  ui.audios.at(-1).onended();
  await tick();
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.notices.size, 0);
  ui.dispose();
});

test("splitting stops at the floor, and other failures do not split", async () => {
  const ui = fixture();
  const message = { id: "a", content: words(33) };
  ui.click(message);
  for (let index = 0; index < 4; index++) await answer(ui, index, 12);
  // 197 → 101 → 53 → 29: a half below MIN_SPLIT fails without a split.
  assert.deepEqual(ui.requests.map(request => request.text), [words(33), words(17), words(9), words(5)]);
  assert.equal([...ui.notices][0].textContent, "GoModel speech failed.");
  ui.click(message);
  await answer(ui, 4, 16);
  assert.equal(ui.requests.length, 5);
  assert.equal([...ui.notices][0].textContent, "The speech helper rejected the text.");
  // Exit 127 has the same notice as exit 12, but it is not the Kokoro refusal.
  ui.click(message);
  await answer(ui, 5, 127);
  assert.equal(ui.requests.length, 6);
  assert.equal([...ui.notices][0].textContent, "GoModel speech failed.");
  // A pipe error has the same notice as exit 12, but it does not split.
  ui.click(message);
  ui.requests[6].started.resolve({
    async end() { throw new Error("pipe closed"); },
    async kill() {},
    exited: new Promise(() => {}),
  });
  await tick();
  await tick();
  assert.equal(ui.requests.length, 7);
  assert.equal([...ui.notices][0].textContent, "GoModel speech failed.");
  ui.dispose();
});

test("each failed half above the floor splits again: 7 requests for one chunk", async () => {
  const ui = fixture();
  ui.click({ id: "a", content: words(33) });
  for (const [index, code] of [[0, 12], [1, 12], [2, 0], [3, 0], [4, 12], [5, 0], [6, 0]]) {
    await answer(ui, index, code);
  }
  assert.deepEqual(ui.requests.map(request => request.text),
    [words(33), words(17), words(9), words(17).slice(54), words(33).slice(102),
      words(33).slice(102, 149), words(33).slice(150)]);
  for (let played = 0; played < 4; played++) {
    assert.equal(resolveObjectURL(ui.audios[0].src).size - 44, [2, 3, 5, 6][played]);
    ui.audios[0].onended();
    await tick();
  }
  assert.equal(ui.requests.length, 7);
  assert.equal(ui.notices.size, 0);
  ui.dispose();
});

test("a split mention keeps the queue order", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay });
  relay.connect();
  relay.deliver([mention("One @Robin " + words(15) + "."), mention("Two @Robin.")]);
  await answer(ui, 0, 12);
  await answer(ui, 1);
  await answer(ui, 2);
  assert.deepEqual(ui.requests.map(request => request.text),
    ["One Robin " + words(15) + ".", "One Robin " + words(7), words(15).slice(42) + "."]);
  ui.audios.at(-1).onended();
  await tick();
  assert.equal(ui.requests.length, 3);
  ui.audios.at(-1).onended();
  await tick();
  assert.equal(await finish(ui, 3), "Two Robin.");
  ui.dispose();
});

function npubOf(hex) {
  const alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  const data = [];
  let acc = 0, bits = 0;
  for (const byte of Buffer.from(hex, "hex")) {
    acc = ((acc << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      data.push((acc >> bits) & 31);
    }
  }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const polymod = values => {
    const generator = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
    let check = 1;
    for (const value of values) {
      const top = check >> 25;
      check = ((check & 0x1ffffff) << 5) ^ value;
      for (let i = 0; i < 5; i++) if ((top >> i) & 1) check ^= generator[i];
    }
    return check;
  };
  const hrp = [..."npub"].map(char => char.charCodeAt(0));
  const mod = polymod([...hrp.map(c => c >> 5), 0, ...hrp.map(c => c & 31), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = [0, 1, 2, 3, 4, 5].map(i => (mod >> (5 * (5 - i))) & 31);
  return "npub1" + [...data, ...checksum].map(value => alphabet[value]).join("");
}

const names = ["Robin"];
const operatorName = key => key === OPERATOR ? "Robin" : undefined;

test("speaks from the sentence that mentions Robin", () => {
  assert.equal(
    mentionText("Status is green. Hello @Robin, please check. More text.", OPERATOR, names, operatorName),
    "Hello Robin, please check. More text.");
  assert.equal(
    mentionText("First. Then @Robin (" + OPERATOR + ") reads this!", OPERATOR, [], operatorName),
    "Then Robin reads this!");
  assert.equal(
    mentionText("Done. Ask nostr:" + npubOf(OPERATOR) + " now.", OPERATOR, [], operatorName),
    "Ask Robin now.");
  assert.equal(
    mentionText("A heading line\n- @Robin see the list", OPERATOR, names, operatorName),
    "Robin see the list");
  assert.equal(mentionText("Thanks @Robinson.", OPERATOR, names, operatorName), "");
  assert.equal(mentionText("Ask @Robin (" + "b".repeat(64) + ").", OPERATOR, names, operatorName), "");
});

test("speaks nothing when no mention survives text preparation", () => {
  assert.equal(mentionText("A reply with a p tag only.", OPERATOR, names, operatorName), "");
  assert.equal(mentionText("Look:\n```\n@Robin\n```\nThe end.", OPERATOR, names, operatorName), "");
  assert.equal(
    mentionText("Code:\n```\n@Robin\n```\nFirst. Then @Robin acts.", OPERATOR, names, operatorName),
    "Then Robin acts.");
  assert.equal(mentionText("Literal \uE000\uE001 marker. No mention here.", OPERATOR, names, operatorName), "");
  assert.equal(
    mentionText("Literal \uE000\uE001 marker. Later @Robin acts.", OPERATOR, names, operatorName),
    "Later Robin acts.");
});

test("an explicit mention of another key is not a bare mention of Robin", () => {
  const other = "b".repeat(64);
  const nameOf = key => key === OPERATOR ? "Robin" : key === other ? "Robin Smith" : undefined;
  assert.equal(
    mentionText("@Robin Smith (" + other + ") do this. Then @Robin act.", OPERATOR, names, nameOf),
    "Then Robin act.");
  assert.equal(
    mentionText("@Robin (" + other + ") do this. Then @Robin act.", OPERATOR, names, nameOf),
    "Then Robin act.");
  assert.equal(mentionText("@Robin Smith (" + other + ") do this.", OPERATOR, names, nameOf), "");
});

test("reserved characters in profile names add no marker and no break", () => {
  const other = "b".repeat(64);
  const nameOf = key => key === OPERATOR ? "Robin" : key === other ? "Other\uE000" : undefined;
  assert.equal(
    mentionText("Ask @Old (" + other + ") first. Then @Robin acts.", OPERATOR, names, nameOf),
    "Then Robin acts.");
  assert.equal(
    mentionText("Ask nostr:" + npubOf(other) + " first. Then @Robin acts.", OPERATOR, names, nameOf),
    "Then Robin acts.");
  assert.equal(
    mentionText("Hi @Old (" + other + ") and @Robin.", OPERATOR, names,
      key => key === other ? "Other\uE001Name" : undefined),
    "Hi OtherName and Robin.");
  assert.equal(
    mentionText("First. Then @Robin acts.", OPERATOR, ["Rob\uE000in"], nameOf),
    "Then Robin acts.");
});

test("cuts long mention text at a sentence end", () => {
  const sentence = "x".repeat(99) + ". ";
  const text = mentionText("@Robin " + sentence.repeat(60), OPERATOR, names, operatorName);
  assert.ok([...text].length <= 4000);
  assert.ok(text.endsWith("."));
  assert.equal(chunkText(text).length > 0, true);
});

function idleRelay() {
  return { snapshot: () => ({ status: "disconnected", generation: 0 }), subscribe: () => () => {} };
}

function liveRelay() {
  const listeners = new Set();
  const makeSession = viewer => {
    const live = new Set(), incoming = new Set();
    const view = { events: [], disposed: false };
    return {
      viewer, live, incoming, view,
      profiles: { snapshot: () => new Map([[OPERATOR, { name: "Robin" }]]) },
      subscribeLive(listener) { live.add(listener); return () => live.delete(listener); },
      subscribeIncoming(listener) { incoming.add(listener); return () => incoming.delete(listener); },
      observe(filters) {
        assert.deepEqual(filters, [{ kinds: [9, 40002], "#p": [viewer] }]);
        return { snapshot: () => ({ status: "idle", events: view.events }), dispose() { view.disposed = true; } };
      },
    };
  };
  let connection = { status: "connecting", generation: 0, session: makeSession(undefined) };
  return {
    snapshot: () => connection,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    connect({ viewer = OPERATOR, scope = "wss://relay.example:" + viewer, generation = 1, session } = {}) {
      session ??= makeSession(viewer);
      connection = { status: "ready", generation, scope, viewer, session };
      for (const listener of [...listeners]) listener();
      return session;
    },
    deliver(events, { live = true, incoming = true, channelId = "open", session = connection.session } = {}) {
      if (live) for (const listener of [...session.live]) listener({ events, channelId });
      if (!incoming) return;
      const messages = events.map(event => ({
        channelId, messageId: event.id, createdAt: event.created_at,
        authorId: event.pubkey, previewContent: "",
      }));
      for (const listener of [...session.incoming]) listener(messages);
    },
  };
}

let serial = 0;
function mention(text = "Hi @Robin.", { id = "m" + ++serial, kind = 9, tags = [["p", OPERATOR]], at } = {}) {
  return {
    id, kind, tags, pubkey: authorId, content: text,
    created_at: at ?? Math.floor(Date.now() / 1000),
  };
}

async function finish(ui, index) {
  const request = ui.requests[index];
  request.start();
  await tick();
  request.reply(wav());
  await tick();
  ui.audios.at(-1).onended();
  await tick();
  return request.text;
}

test("queues mentions that arrive together and plays them in order without overlap", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay });
  relay.connect();
  relay.deliver([mention("One @Robin."), mention("Two @Robin."), mention("Three @Robin.")]);
  assert.equal(ui.requests.length, 1);
  assert.equal(await finish(ui, 0), "One Robin.");
  assert.equal(ui.requests.length, 2);
  assert.equal(await finish(ui, 1), "Two Robin.");
  assert.equal(await finish(ui, 2), "Three Robin.");
  assert.equal(ui.requests.length, 3);
  ui.dispose();
});

test("loses no mention in a burst of 21 and in one delivery above 2,000", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay });
  relay.connect();
  const burst = Array.from({ length: 21 }, (_, i) => mention("Item " + i + " @Robin."));
  for (const event of burst) relay.deliver([event]);
  for (let i = 0; i < 21; i++) assert.equal(await finish(ui, i), "Item " + i + " Robin.");
  // The observed view holds none of these: each comes from the live batch.
  const large = Array.from({ length: 2100 }, (_, i) => mention("Big " + i + " @Robin.", { id: "big" + i }));
  relay.deliver(large, { channelId: "elsewhere" });
  for (let i = 0; i < 2100; i++) assert.equal(await finish(ui, 21 + i), "Big " + i + " Robin.");
  assert.equal(ui.requests.length, 2121);
  ui.dispose();
});

test("skips replay, history, duplicates, own messages, and messages without a spoken mention", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay });
  const session = relay.connect();
  const event = mention("Once @Robin.");
  relay.deliver([event]);
  relay.deliver([event]);
  relay.connect({ generation: 2 });
  relay.deliver([event]);
  assert.equal(session.view.disposed, true);
  relay.deliver([mention("Replay @Robin.")], { incoming: false });
  relay.deliver([mention("A p tag only.")]);
  relay.deliver([mention("Code:\n```\n@Robin\n```")]);
  relay.deliver([mention("Hi @Robin.", { tags: [] })]);
  relay.deliver([{ ...mention("Own @Robin."), pubkey: OPERATOR }]);
  relay.deliver([mention("Kind 40008 @Robin.", { kind: 40008 })]);
  assert.equal(await finish(ui, 0), "Once Robin.");
  assert.equal(ui.requests.length, 1);
  ui.dispose();
});

test("reads the 40002 body and falls back to the observed view", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay });
  const session = relay.connect();
  relay.deliver([mention(JSON.stringify({ content: "Body for @Robin." }), { kind: 40002 })]);
  const viewed = mention("From the view @Robin.");
  session.view.events = [viewed];
  relay.deliver([viewed], { live: false });
  assert.equal(await finish(ui, 0), "Body for Robin.");
  assert.equal(await finish(ui, 1), "From the view Robin.");
  ui.dispose();
});

test("speaks only for Robin and clears the queue on account change", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay });
  relay.connect({ viewer: "c".repeat(64) });
  relay.deliver([mention("Hi @Robin.", { tags: [["p", "c".repeat(64)]] })]);
  assert.equal(ui.requests.length, 0);
  ui.toggle();
  assert.equal([...ui.notices][0].textContent, "Buzz reads mentions aloud only for Robin's account.");
  relay.connect();
  relay.deliver([mention("One @Robin."), mention("Two @Robin.")]);
  assert.equal(ui.requests.length, 1);
  ui.requests[0].start();
  await tick();
  relay.connect({ viewer: "d".repeat(64) });
  assert.equal(ui.requests[0].kills, 1);
  relay.connect();
  await tick();
  assert.equal(ui.requests.length, 1);
  ui.dispose();
});

test("the toggle stops automatic speech, keeps a manual read, and starts at the live boundary", async () => {
  const storage = new Map();
  const relay = liveRelay();
  const ui = fixture({ relay, storage });
  assert.equal(ui.toggleEntry().title, "Read mentions aloud");
  relay.connect();
  relay.deliver([mention("One @Robin."), mention("Two @Robin.")]);
  ui.requests[0].start();
  await tick();
  const manual = { id: "manual", content: "Manual." };
  ui.click(manual);
  assert.equal(ui.requests[0].kills, 1);
  ui.toggle();
  assert.equal(storage.get(AUTO_KEY), "off");
  assert.equal([...ui.notices][0].textContent, "Read mentions aloud: Off.");
  relay.deliver([mention("Ignored @Robin.")]);
  assert.equal(await finish(ui, 1), "Manual.");
  assert.equal(ui.requests.length, 2);
  // An event in the same second as the toggle is new if it arrives after it.
  const now = Math.floor(Date.now() / 1000);
  ui.toggle();
  assert.equal(storage.get(AUTO_KEY), "on");
  relay.deliver([mention("Same second @Robin.", { at: now })]);
  assert.equal(await finish(ui, 2), "Same second Robin.");
  ui.dispose();
  // The saved state survives a restart.
  storage.set(AUTO_KEY, "off");
  const restartedRelay = liveRelay();
  const restarted = fixture({ relay: restartedRelay, storage });
  restartedRelay.connect();
  restartedRelay.deliver([mention("Off @Robin.")]);
  assert.equal(restarted.requests.length, 0);
  restarted.dispose();
});

test("a toolbar read preempts the queue, which resumes after it", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay });
  relay.connect();
  relay.deliver([
    mention("One @Robin.", { id: "one" }),
    mention("Two @Robin.", { id: "two" }),
    mention("Three @Robin.", { id: "three" }),
    mention("Four @Robin.", { id: "four" }),
  ]);
  ui.requests[0].start();
  await tick();
  // Another message: the automatic item restarts after the manual read.
  ui.click({ id: "manual", content: "Manual." });
  assert.equal(ui.requests[0].kills, 1);
  assert.equal(await finish(ui, 1), "Manual.");
  assert.equal(await finish(ui, 2), "One Robin.");
  // The playing automatic message: it stops and the next one plays.
  ui.requests[3].start();
  await tick();
  assert.equal(ui.requests[3].text, "Two Robin.");
  assert.equal(ui.status({ id: "two" }).props.role, "status");
  ui.click({ id: "two", content: "Two @Robin." });
  assert.equal(ui.requests[3].kills, 1);
  await tick();
  assert.equal(ui.status({ id: "two" }), null);
  // A queued message read by hand leaves the queue.
  ui.requests[4].start();
  await tick();
  ui.click({ id: "four", content: "Four by hand." });
  assert.equal(ui.requests[4].kills, 1);
  assert.equal(await finish(ui, 5), "Four by hand.");
  assert.equal(await finish(ui, 6), "Three Robin.");
  await tick();
  assert.equal(ui.requests.length, 7);
  ui.dispose();
});

test("a failed item shows a notice and the queue continues", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay });
  relay.connect();
  relay.deliver([mention("One @Robin."), mention("Two @Robin.")]);
  ui.requests[0].start();
  await tick();
  ui.requests[0].reply(Buffer.alloc(0), 12);
  await tick();
  assert.equal([...ui.notices][0].textContent, "GoModel speech failed.");
  assert.equal(await finish(ui, 1), "Two Robin.");
  ui.dispose();
});

test("a host without subscribeIncoming keeps the toolbar button", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay });
  const session = relay.connect();
  delete session.subscribeIncoming;
  relay.connect({ generation: 2, session });
  assert.match([...ui.notices][0].textContent, /cannot read mentions aloud automatically/);
  ui.click({ id: "a", content: "Still works." });
  assert.equal(await finish(ui, 0), "Still works.");
  ui.dispose();
});

test("the Settings card shows both switches and follows the account menu", () => {
  const storage = new Map();
  const relay = liveRelay();
  const ui = fixture({ relay, storage });
  relay.connect();
  const entry = ui.cardEntry();
  assert.equal(entry.id, "read-aloud");
  assert.equal(entry.group, "App");
  assert.equal(entry.title, "Read aloud");
  assert.equal(typeof entry.icon, "function");
  let card = ui.settings();
  assert.equal(card.switches["Read aloud"].checked, true);
  assert.equal(card.switches["Read aloud"].role, "switch");
  assert.equal(card.switches["Read mentions aloud automatically"].checked, true);
  assert.equal(card.status, "Read aloud: On. Read mentions aloud automatically: On. Only decisions: Off.");
  ui.toggle();
  card = ui.settings();
  assert.equal(card.switches["Read mentions aloud automatically"].checked, false);
  assert.equal(card.status, "Read aloud: On. Read mentions aloud automatically: Off. Only decisions: Off.");
  card.switches["Read mentions aloud automatically"].set(true);
  assert.equal(storage.get(AUTO_KEY), "on");
  card.switches["Read aloud"].set(false);
  assert.equal(storage.get(MASTER_KEY), "off");
  card = ui.settings();
  assert.equal(card.switches["Read mentions aloud automatically"].disabled, true);
  assert.equal(card.status, "Read aloud: Off. Read mentions aloud automatically: On, but Read aloud is off. Only decisions: Off.");
  // A card from an ended Settings visit changes nothing.
  ui.settings(() => false).switches["Read aloud"].set(true);
  assert.equal(storage.get(MASTER_KEY), "off");
  // The account menu still changes the mention switch and names the master switch.
  ui.toggle();
  ui.toggle();
  assert.equal([...ui.notices][0].textContent, "Read mentions aloud: On. " + OFF_NOTICE);
  ui.dispose();
});

test("master off stops playback at once and empties the queue", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay });
  relay.connect();
  relay.deliver([mention("One @Robin."), mention("Two @Robin."), mention("Three @Robin.")]);
  ui.requests[0].start();
  await tick();
  ui.requests[0].reply(wav());
  await tick();
  assert.equal(ui.audios.at(-1).paused, false);
  ui.settings().switches["Read aloud"].set(false);
  assert.equal(ui.audios.at(-1).paused, true);
  assert.equal(ui.audios.at(-1).src, "");
  await tick();
  assert.equal(ui.requests.length, 1);
  // A toolbar read in progress stops too.
  ui.settings().switches["Read aloud"].set(true);
  ui.click({ id: "manual", content: "Manual." });
  assert.equal(ui.requests.length, 2);
  ui.requests[1].start();
  await tick();
  ui.settings().switches["Read aloud"].set(false);
  assert.equal(ui.requests[1].kills, 1);
  await tick();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.status({ id: "manual" }), null);
  ui.dispose();
});

test("master off blocks a toolbar read and new mentions, also after a restart", async () => {
  const storage = new Map();
  const relay = liveRelay();
  const ui = fixture({ relay, storage });
  relay.connect();
  ui.settings().switches["Read aloud"].set(false);
  ui.click({ id: "a", content: "Do not read." });
  assert.equal(ui.closes(), 1);
  assert.equal(ui.requests.length, 0);
  assert.equal([...ui.notices][0].textContent, OFF_NOTICE);
  relay.deliver([mention("Blocked @Robin.")]);
  await tick();
  assert.equal(ui.requests.length, 0);
  ui.dispose();
  // The saved master state survives a restart.
  assert.equal(storage.get(MASTER_KEY), "off");
  const restartedRelay = liveRelay();
  const restarted = fixture({ relay: restartedRelay, storage });
  restartedRelay.connect();
  restarted.click({ id: "b", content: "Do not read." });
  restartedRelay.deliver([mention("Blocked @Robin.")]);
  await tick();
  assert.equal(restarted.requests.length, 0);
  assert.equal(restarted.settings().switches["Read aloud"].checked, false);
  restarted.dispose();
});

test("master on again with auto on speaks only new mentions", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay });
  relay.connect();
  relay.deliver([mention("Before @Robin."), mention("Queued @Robin.")]);
  ui.settings().switches["Read aloud"].set(false);
  const during = mention("During @Robin.");
  relay.deliver([during]);
  ui.settings().switches["Read aloud"].set(true);
  await tick();
  // Nothing from before or during the off period plays: only the killed first request exists.
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].text, undefined);
  relay.deliver([mention("After @Robin.")]);
  assert.equal(await finish(ui, 1), "After Robin.");
  await tick();
  assert.equal(ui.requests.length, 2);
  // The toolbar works again.
  ui.click({ id: "manual", content: "Manual." });
  assert.equal(await finish(ui, 2), "Manual.");
  ui.dispose();
});

// Only decisions: the Kev filter for automatic mentions.

const kevAnswer = p => ({ status: 200, body: JSON.stringify({ answers: { decision: { noul: p } } }) });
const settle = async () => { for (let i = 0; i < 30; i++) await tick(); };

/** A Kev stub that scores each sentence from `scores`, by its text. */
const scored = scores => async state => {
  assert.ok(Object.hasOwn(scores, state), "unexpected Kev state: " + state);
  return kevAnswer(scores[state]);
};

test("splits the mention text into sentences that join to the same text", () => {
  const parts = mentionParts("Old news. Hi @Robin, approve it! Then\n- check the list\nDone?", OPERATOR, names, operatorName);
  assert.deepEqual(parts.sentences, ["Hi Robin, approve it!", "Then", "check the list", "Done?"]);
  assert.equal(parts.text, parts.sentences.join(" "));
  assert.equal(parts.text, mentionText("Old news. Hi @Robin, approve it! Then\n- check the list\nDone?", OPERATOR, names, operatorName));
  assert.deepEqual(mentionParts("No mention.", OPERATOR, names, operatorName), { text: "", sentences: [] });
  const long = mentionParts("@Robin " + ("x".repeat(99) + ". ").repeat(60), OPERATOR, names, operatorName);
  assert.equal(long.sentences.join(" "), long.text);
  const cut = mentionParts("@Robin " + "word ".repeat(1000), OPERATOR, names, operatorName);
  assert.equal(cut.sentences.join(" "), cut.text);
});

test("Only decisions speaks only the sentences that pass, in their order", async () => {
  const relay = liveRelay();
  const ui = fixture({
    relay, decisions: true,
    kev: scored({
      "Hi Robin, approve the deploy.": 0.95,
      "All 31 plugin tests passed.": 0.06,
      "The PR is ready for review.": 0.69,
      "Reply with 1 or 2.": DECISION_THRESHOLD,
    }),
  });
  relay.connect();
  relay.deliver([mention("Status is green. Hi @Robin, approve the deploy. All 31 plugin tests passed. " +
    "The PR is ready for review. Reply with 1 or 2.")]);
  await settle();
  assert.equal(ui.kevRequests.length, 4);
  for (const request of ui.kevRequests) {
    assert.equal(request.url, KEV_ENDPOINT);
    assert.equal(request.method, "POST");
    assert.equal(request.headers.authorization, "Bearer test-key");
    assert.equal(request.json.model, KEV_MODEL);
    assert.deepEqual(request.json.questions, { decision: { type: "noul", instructions: KEV_QUESTION } });
    assert.ok(request.timeoutMs > 0 && request.timeoutMs <= KEV_DEADLINE_MS);
  }
  assert.equal(await finish(ui, 0), "Hi Robin, approve the deploy. Reply with 1 or 2.");
  assert.equal(ui.keyReads(), 1);
  ui.dispose();
});

test("a mention without a sentence that passes speaks one short line", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay, decisions: true, kev: async () => kevAnswer(0.1) });
  const session = relay.connect();
  session.profiles.snapshot = () => new Map([[OPERATOR, { name: "Robin" }], [authorId, { name: "Builder agent" }]]);
  relay.deliver([mention("FYI @Robin. All tests passed.")]);
  await settle();
  assert.equal(await finish(ui, 0), "Builder agent mentioned you. No decision needed.");
  relay.deliver([{ ...mention("Hi @Robin."), pubkey: "e".repeat(64) }]);
  await settle();
  assert.equal(await finish(ui, 1), "Someone mentioned you. No decision needed.");
  assert.equal(noDecisionLine("A \n B" + "c".repeat(100)), "A B" + "c".repeat(61) + " mentioned you. No decision needed.");
  assert.equal(noDecisionLine("  "), "Someone mentioned you. No decision needed.");
  ui.dispose();
});

test("a Kev failure speaks the full mention", async () => {
  const failures = [
    ["HTTP error", async () => ({ status: 500, body: "" })],
    ["invalid JSON", async () => ({ status: 200, body: "not json" })],
    ["no answer", async () => ({ status: 200, body: JSON.stringify({ answers: {} }) })],
    ["probability out of range", async () => kevAnswer(1.5)],
    ["request throws", async () => { throw new Error("network"); }],
  ];
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const [name, failing] of failures) {
      const relay = liveRelay();
      // Only the second sentence fails: one failure is enough.
      const ui = fixture({
        relay, decisions: true,
        kev: state => state === "Second." ? failing() : Promise.resolve(kevAnswer(0.9)),
      });
      relay.connect();
      relay.deliver([mention("Hi @Robin. Second. Third.")]);
      await settle();
      assert.equal(await finish(ui, 0), "Hi Robin. Second. Third.", name);
      ui.dispose();
    }
    // No key: the host command is missing, so no Kev request goes out.
    const relay = liveRelay();
    const ui = fixture({ relay, decisions: true, key: null, kev: async () => kevAnswer(0.9) });
    relay.connect();
    relay.deliver([mention("Hi @Robin. Status.")]);
    await settle();
    assert.equal(ui.kevRequests.length, 0);
    assert.equal(await finish(ui, 0), "Hi Robin. Status.");
    ui.dispose();
  } finally {
    console.warn = warn;
  }
});

test("Kev rejects the key: the next message reads the key again", async () => {
  const relay = liveRelay();
  let status = 401;
  const ui = fixture({ relay, decisions: true, kev: async () => status === 200 ? kevAnswer(0.9) : { status, body: "" } });
  relay.connect();
  const warn = console.warn;
  console.warn = () => {};
  relay.deliver([mention("One @Robin.")]);
  await settle();
  console.warn = warn;
  assert.equal(await finish(ui, 0), "One Robin.");
  status = 200;
  relay.deliver([mention("Two @Robin.")]);
  await settle();
  assert.equal(ui.keyReads(), 2);
  assert.equal(await finish(ui, 1), "Two Robin.");
  ui.dispose();
});

test("a Kev timeout of 5 seconds for the whole message speaks the full mention", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const relay = liveRelay();
  const ui = fixture({ relay, decisions: true, kev: () => new Promise(() => {}) });
  relay.connect();
  const warn = console.warn;
  console.warn = () => {};
  relay.deliver([mention("Hi @Robin. Please decide.")]);
  await settle();
  assert.equal(ui.kevRequests.length, 2);
  assert.equal(ui.requests.length, 0);
  t.mock.timers.tick(KEV_DEADLINE_MS - 1);
  await settle();
  assert.equal(ui.requests.length, 0);
  t.mock.timers.tick(1);
  await settle();
  console.warn = warn;
  assert.equal(await finish(ui, 0), "Hi Robin. Please decide.");
  ui.dispose();
});

test("Kev keeps the queue order and limits requests in flight", async () => {
  const relay = liveRelay();
  const pending = [];
  const ui = fixture({
    relay, decisions: true,
    kev: state => new Promise(resolve => pending.push({ state, answer: p => resolve(kevAnswer(p)) })),
  });
  relay.connect();
  const many = Array.from({ length: 10 }, (_, i) => "Step " + i + " now.").join(" ");
  relay.deliver([mention("Hi @Robin. " + many), mention("Second @Robin, approve.")]);
  await settle();
  assert.equal(pending.length, KEV_CONCURRENCY);
  // Answer one at a time: never more than the limit in flight.
  let answered = 0;
  while (answered < pending.length) {
    assert.ok(pending.length - answered <= KEV_CONCURRENCY);
    const next = pending[answered++];
    next.answer(next.state.startsWith("Step 3") || next.state.startsWith("Second") ? 0.9 : 0.1);
    await settle();
  }
  assert.equal(pending.length, 12);
  assert.equal(pending.at(-1).state, "Second Robin, approve.");
  assert.equal(await finish(ui, 0), "Step 3 now.");
  assert.equal(await finish(ui, 1), "Second Robin, approve.");
  ui.dispose();
});

test("a slow first message still plays before a fast second one", async () => {
  const relay = liveRelay();
  let release;
  const ui = fixture({
    relay, decisions: true,
    kev: state => state === "First Robin." ? new Promise(resolve => { release = () => resolve(kevAnswer(0.9)); })
      : Promise.resolve(kevAnswer(0.9)),
  });
  relay.connect();
  relay.deliver([mention("First @Robin."), mention("Second @Robin.")]);
  await settle();
  assert.equal(ui.requests.length, 0);
  release();
  await settle();
  assert.equal(await finish(ui, 0), "First Robin.");
  assert.equal(await finish(ui, 1), "Second Robin.");
  ui.dispose();
});

test("the toolbar action reads the full message while Only decisions is on", async () => {
  const relay = liveRelay();
  const ui = fixture({ relay, decisions: true, kev: async () => kevAnswer(0) });
  relay.connect();
  ui.click({ id: "manual", content: "Hi @Robin. Status only." });
  assert.equal(await finish(ui, 0), "Hi Robin. Status only.");
  assert.equal(ui.kevRequests.length, 0);
  ui.dispose();
});

test("the Only decisions switch is on by default and off restores full mentions", async () => {
  const storage = new Map();
  const relay = liveRelay();
  const ui = fixture({ relay, storage, decisions: true, kev: async () => kevAnswer(0) });
  relay.connect();
  let card = ui.settings();
  assert.equal(card.switches["Only decisions"].checked, true);
  assert.equal(card.switches["Only decisions"].disabled, false);
  assert.equal(card.status, "Read aloud: On. Read mentions aloud automatically: On. Only decisions: On.");
  card.switches["Only decisions"].set(false);
  assert.equal(storage.get(DECISIONS_KEY), "off");
  relay.deliver([mention("Hi @Robin. Status only.")]);
  assert.equal(ui.requests.length, 1);
  assert.equal(await finish(ui, 0), "Hi Robin. Status only.");
  assert.equal(ui.kevRequests.length, 0);
  ui.settings().switches["Only decisions"].set(true);
  assert.equal(storage.get(DECISIONS_KEY), "on");
  ui.toggle();
  assert.equal(ui.settings().switches["Only decisions"].disabled, true);
  ui.dispose();
});

test("emptying the queue stops the Kev requests that did not start", async () => {
  const relay = liveRelay();
  const pending = [];
  const ui = fixture({
    relay, decisions: true,
    kev: () => new Promise(resolve => pending.push(() => resolve(kevAnswer(0.9)))),
  });
  relay.connect();
  relay.deliver([mention("Hi @Robin. A. B. C. D. E."), mention("Later @Robin.")]);
  await settle();
  assert.equal(pending.length, KEV_CONCURRENCY);
  ui.settings().switches["Read aloud"].set(false);
  for (const resolve of pending) resolve();
  await settle();
  assert.equal(ui.kevRequests.length, KEV_CONCURRENCY);
  assert.equal(ui.requests.length, 0);
  ui.dispose();
});

test("Only decisions off stops the filter work and plays waiting mentions in full, in order", async () => {
  const relay = liveRelay();
  const pending = [];
  const ui = fixture({
    relay, decisions: true,
    kev: () => new Promise(resolve => pending.push(() => resolve(kevAnswer(0)))),
  });
  relay.connect();
  relay.deliver([mention("First @Robin. A. B. C. D. E."), mention("Second @Robin.")]);
  await settle();
  assert.equal(pending.length, KEV_CONCURRENCY);
  // The first mention waits for Kev in the player.
  assert.equal(ui.requests.length, 0);
  ui.settings().switches["Only decisions"].set(false);
  // Late answers with a score of 0 must not change the text.
  for (const resolve of pending) resolve();
  await settle();
  assert.equal(ui.kevRequests.length, KEV_CONCURRENCY);
  assert.equal(await finish(ui, 0), "First Robin. A. B. C. D. E.");
  assert.equal(await finish(ui, 1), "Second Robin.");
  assert.equal(ui.kevRequests.length, KEV_CONCURRENCY);
  ui.dispose();
});

test("the first Kev failure of a message stops its other requests", async () => {
  const relay = liveRelay();
  let fail = true;
  const ui = fixture({
    relay, decisions: true,
    kev: async () => fail ? { status: 500, body: "" } : kevAnswer(0.9),
  });
  relay.connect();
  const warn = console.warn;
  console.warn = () => {};
  const many = Array.from({ length: 20 }, (_, i) => "Line " + i + ".").join(" ");
  relay.deliver([mention("Hi @Robin. " + many)]);
  await settle();
  console.warn = warn;
  assert.equal(ui.kevRequests.length, KEV_CONCURRENCY);
  assert.equal(await finish(ui, 0), "Hi Robin. " + many);
  // The next message still goes to Kev.
  fail = false;
  relay.deliver([mention("Next @Robin, approve.")]);
  await settle();
  assert.equal(ui.kevRequests.length, KEV_CONCURRENCY + 1);
  assert.equal(await finish(ui, 1), "Next Robin, approve.");
  ui.dispose();
});
