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

// BEGIN PROGRAM. Each plugin that starts a program has the same code here.
/** Runs a program to its end, with `input` as its standard input. There is no
 * `code` if the program did not start, or if `signal` stopped it. */
function runProgram(host, id, input, signal) {
  return new Promise((resolve) => {
    const output = [];
    let process;
    const finish = (code) => {
      signal.removeEventListener("abort", stop);
      resolve({ code: code ?? undefined, output: output.join("") });
    };
    const stop = () => {
      void process?.kill().catch(() => {});
      finish();
    };
    if (signal.aborted) {
      finish();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    void (async () => {
      try {
        process = await host.spawn(id, { onStdout: (part) => { output.push(part); } });
        if (signal.aborted) {
          stop();
          return;
        }
        // A program can end before it reads its input. Its exit code then has
        // the reason.
        await process.end(input).catch(() => {});
        finish(await process.exited);
      } catch {
        stop();
      }
    })();
  });
}
// END PROGRAM

export const inject = ["accountActions", "conversation", "host", "react", "relay", "settingsCards"];

export const MAX_CHUNK = 200;
export const MAX_TEXT = 4000;
// The fallback does not split a chunk with fewer code points than this.
export const MIN_SPLIT = 50;
const MAX_WAV = 2 * 1024 * 1024;
const MAX_ENCODED = 4 * Math.ceil(MAX_WAV / 3);
const DEADLINE_MS = 20_000;
export const OFF_NOTICE = "Read aloud is off. Turn it on in Settings → Buzz → Read aloud.";
const SEEN_LIMIT = 500;
const PENDING_LIMIT = 1024;
// Private-use characters mark mentions and line breaks during text preparation.
const MARK = "\uE000";
const BREAK = "\uE001";
// Marks a dropped hex id until the separators around it are removed.
const DROP = "\uE002";

function pubkeyFromNpub(npub) {
  const alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  let bits = 0, value = 0, hex = "";
  for (const char of npub.slice(5, -6)) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      hex += ((value >> bits) & 255).toString(16).padStart(2, "0");
    }
  }
  return hex;
}

// Kokoro refuses a chunk above 510 phonemes, and eSpeak spells links and ids one symbol at a time.
const LINK = /(?<![\p{L}\p{N}_])(?:(?:https?|buzz):\/\/|nostr:)[^\s<>\uE000\uE001]*|(?<![\p{L}\p{N}_])(?:nevent|naddr|nprofile|note)1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{20,}(?![\p{L}\p{N}_])/giu;
const HEX = /(?<![\p{L}\p{N}_])(?:0x)?[0-9a-f]+(?:-[0-9a-f]+)*(?![\p{L}\p{N}_])/giu;

const DROP_LIST = /\uE002(?:[ \t]*(?:[,;/&+|]|\band\b|\bor\b)?[ \t]*\uE002)*/gu;

/** Removes dropped hex ids with their list separators: "a1b2c3d4, e5f6a7b8 at" becomes "at".
 * A separator after the id goes with it. Without one, a separator before the id goes. */
function removeDrops(text) {
  return text
    .replace(DROP_LIST, DROP)
    .replace(/[(\[][ \t]*\uE002[ \t]*[)\]]/gu, DROP)
    .replace(DROP_LIST, DROP)
    .replace(/(?:[ \t]*,)?[ \t]*\b(?:and|or)[ \t]+\uE002/gu, "")
    .replace(/\uE002[ \t]+(?:and|or)\b/gu, DROP)
    .replace(/[ \t]*\uE002[ \t]*[,;:/&+|](?=\s|$)/gu, "")
    .replace(/[ \t]*[,;:/&+|][ \t]*\uE002/gu, "")
    .replace(/[ \t]*\uE002/gu, "");
}

/** "link", with the trailing punctuation of the URL. A ")" stays in the URL if it closes a "(" there. */
function linkWord(url) {
  let end = url.length;
  for (; end > 0 && /[.,;:!?'"”’)\]}*_~]/.test(url[end - 1]); end--) {
    const body = url.slice(0, end - 1);
    if (url[end - 1] === ")" && body.split("(").length > body.split(")").length) break;
  }
  return "link" + url.slice(end);
}

export function prepareText(content, nameFor = () => undefined, lineBreak = "\n") {
  const lines = [];
  let fence;
  for (const line of content.replace(/\uE002/g, "").split(/\r\n?|\n/)) {
    const quoted = line.replace(/^(?: {0,3}>[ \t]?)+/, "");
    const body = quoted.replace(/^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/, "");
    const delimiter = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(body);
    if (fence) {
      if (delimiter && delimiter[1][0] === fence[0] &&
          delimiter[1].length >= fence.length && !delimiter[2].trim()) {
        fence = undefined;
      }
      continue;
    }
    if (delimiter) {
      fence = delimiter[1];
      continue;
    }
    if (/^(?: {4}| {0,3}\t)/.test(quoted) ||
        /^ {0,3}(?:(?:[-*_][ \t]*){3,}|=+)[ \t]*$/.test(quoted) ||
        /^ *\|?(?: *:?-{3,}:? *\|)+ *:?-*:?[ \t]*\|?$/.test(body) ||
        /^ {0,3}\[[^\]]+\]:/.test(body)) {
      continue;
    }
    lines.push(body.replace(/^ {0,3}#{1,6}(?:[ \t]+|$)/, "")
      .replace(/[ \t]+#+[ \t]*$/, "")
      .replace(/^\[[ xX]\][ \t]+/, ""));
  }

  return lines.join("\n")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/(\x60+)(?!\x60)([\s\S]*?)(?<!\x60)\1(?!\x60)/g, "$2")
    .replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, "$1")
    .replace(/!?\[([^\]\n]+)\]\[[^\]\n]*\]/g, "$1")
    .replace(/(?<![\p{L}\p{N}_])(?:nostr:)?(npub1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58})(?![\p{L}\p{N}_])/gu,
      (_, npub) => nameFor(pubkeyFromNpub(npub)) || "mention")
    .replace(/(?<![\p{L}\p{N}_/\\@])@([^@\s]+(?: [^@\s]+)*?) \(([a-f0-9]{64})\)/gi,
      (_, name, key) => nameFor(key.toLowerCase()) || name)
    .replace(/(?<![\p{L}\p{N}_/\\@])@(?=[\p{L}\p{N}_])/gu, "")
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*?)?\s*\/?>/gi, " ")
    .replace(/<((?:https?|buzz):\/\/[^<>\s]+|nostr:[^<>\s]+|[^<>@\s]+@[^<>\s]+)>/g, "$1")
    .replace(/(\*\*\*|___|\*\*|__|~~|\*|_)(?=\S)([^*\n]+?)(?<=\S)\1/g, "$2")
    .replace(LINK, linkWord)
    .replace(HEX, token => token.split("-").some(part =>
      part.length >= 7 && /\d/.test(part) && /[a-f]/i.test(part)) ? DROP : token)
    .replace(/[^\n]*\uE002[^\n]*/g, removeDrops)
    .replace(/\d{7,}/g, "number")
    .replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_\x60{|}~])/g, "$1")
    .replace(/\|/g, " ")
    .replace(/[ \t]*\n\s*/g, lineBreak)
    .replace(/\s+/gu, " ")
    .trim();
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const RESERVED = /[\uE000\uE001]/g;

/** Marks each mention of `viewer` in raw Markdown, before text preparation.
 * One pass: an explicit `@Name (pubkey)` is one token, so its name never
 * counts as a bare mention of another key. */
function markMentions(content, viewer, names) {
  const bare = names.map(name => name?.replace(RESERVED, "").trim()).filter(Boolean)
    .map(escapeRegExp).join("|");
  const pattern = new RegExp(
    "(?<![\\p{L}\\p{N}_])(?:nostr:)?(npub1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58})(?![\\p{L}\\p{N}_])" +
    "|(?<![\\p{L}\\p{N}_/\\\\@])@[^@\\s]+(?: [^@\\s]+)*? \\(([a-fA-F0-9]{64})\\)" +
    (bare ? "|(?<![\\p{L}\\p{N}_/\\\\@])@(?:" + bare + ")(?![\\p{L}\\p{N}_])" : ""),
    "giu");
  return content.replace(pattern, (match, npub, key) => {
    const target = npub ? pubkeyFromNpub(npub) : key ? key.toLowerCase() : viewer;
    return target === viewer ? MARK + match : match;
  });
}

// A sentence ends after ".", "!", or "?" with closing quotes and a space, after a CJK end mark, or at a line break.
const SENTENCE_END = /[.!?]["'”’)\]]*[ \uE001]|[。！？]|\uE001/gu;

/** Prepared text from the sentence that holds the first spoken mention of `viewer`, with BREAK for line breaks. */
function mentionRaw(content, viewer, names, nameFor) {
  const clean = content.replace(RESERVED, "");
  const marked = markMentions(clean, viewer, names);
  if (marked === clean) return "";
  // Profile names are untrusted text: they must not add a marker or a break.
  const text = prepareText(marked, key => nameFor(key)?.replace(RESERVED, ""), BREAK);
  const at = text.indexOf(MARK);
  if (at < 0) return "";
  let start = 0;
  for (const end of text.slice(0, at).matchAll(SENTENCE_END)) {
    start = end.index + end[0].length;
  }
  return text.slice(start).replace(/\uE000/g, "");
}

/** Text from the sentence that holds the first spoken mention of `viewer` to the end.
 * Returns "" if no mention survives text preparation. Longer text is cut at a sentence end. */
export function mentionText(content, viewer, names = [], nameFor = () => undefined) {
  return mentionParts(content, viewer, names, nameFor).text;
}

/** The text of `mentionText` and its sentences in order. The sentences joined with spaces give the text. */
export function mentionParts(content, viewer, names = [], nameFor = () => undefined) {
  const raw = mentionRaw(content, viewer, names, nameFor);
  const pieces = [];
  let last = 0;
  for (const end of raw.matchAll(SENTENCE_END)) {
    pieces.push(raw.slice(last, end.index + end[0].length));
    last = end.index + end[0].length;
  }
  pieces.push(raw.slice(last));
  const whole = pieces.map(piece => piece.replace(/\uE001/g, " ").replace(/\s+/gu, " ").trim()).filter(Boolean);
  const text = limitText(whole.join(" "));
  // limitText keeps a prefix, so the last sentence that it keeps can be cut.
  const size = [...text].length;
  const sentences = [];
  let used = 0;
  for (const sentence of whole) {
    if (used >= size) break;
    const chars = [...sentence];
    sentences.push(used + chars.length <= size ? sentence : chars.slice(0, size - used).join("").trim());
    used += chars.length + 1;
  }
  return { text, sentences: sentences.filter(Boolean) };
}

function limitText(text) {
  const chars = [...text];
  if (chars.length <= MAX_TEXT) return text;
  const head = chars.slice(0, MAX_TEXT).join("");
  const sentence = head.match(/^[\s\S]*[.!?。！？]["'”’)\]]*(?= |$)/u);
  if (sentence && [...sentence[0]].length >= MAX_TEXT / 2) return sentence[0];
  const space = head.lastIndexOf(" ");
  return space >= head.length / 2 ? head.slice(0, space) : head;
}

export function chunkText(text) {
  const chars = [...text];
  if (chars.length > MAX_TEXT) throw new Error("Read aloud supports up to 4,000 characters.");
  const chunks = [];
  let start = 0;
  while (start < chars.length) {
    let end = Math.min(start + MAX_CHUNK, chars.length);
    if (end < chars.length && chars[end] !== " ") {
      const sentence = chars.slice(start, end).join("").match(/.*[.!?。！？](?:["'”’)]*) (?=.)/u);
      const space = chars.lastIndexOf(" ", end);
      if (sentence && [...sentence[0]].length >= MAX_CHUNK / 2) {
        end = start + [...sentence[0]].length;
      } else if (space >= start + MAX_CHUNK / 2) {
        end = space;
      }
    }
    chunks.push(chars.slice(start, end).join("").trim());
    start = end;
    while (chars[start] === " ") start++;
  }
  return chunks;
}

/** Splits text at the space nearest its middle. Returns undefined below MIN_SPLIT or without a space. */
export function splitHalf(text) {
  const chars = [...text];
  if (chars.length < MIN_SPLIT) return undefined;
  let best = -1;
  chars.forEach((char, index) => {
    if (char === " " && (best < 0 || Math.abs(index - chars.length / 2) < Math.abs(best - chars.length / 2))) {
      best = index;
    }
  });
  const halves = [chars.slice(0, best).join("").trim(), chars.slice(best + 1).join("").trim()];
  return best < 0 || !halves[0] || !halves[1] ? undefined : halves;
}

const helperErrors = {
  10: "No GoModel key. Run buzz-gomodel-speak --set-key in a terminal.",
  11: "GoModel refused the API key.",
  12: "GoModel speech failed.",
  13: "GoModel speech timed out.",
  14: "The speech response exceeds 2 MiB.",
  15: "GoModel returned invalid WAV audio.",
  16: "The speech helper rejected the text.",
  17: "The speech settings are missing or invalid.",
};

function requestAudio(host, text, authorId, signal) {
  return new Promise((resolve, reject) => {
    let process, settled = false, size = 0;
    const parts = [];
    const stopProcess = () => { void process?.kill().catch(() => {}); };
    const finish = (error, wav) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error) {
        stopProcess();
        reject(error);
      } else {
        resolve(wav);
      }
    };
    const abort = () => finish(signal.reason);
    const timer = setTimeout(() => finish(new Error(helperErrors[13])), DEADLINE_MS);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }

    void (async () => {
      try {
        process = await host.spawn("speak", {
          args: [authorId ?? ""],
          onStdout(part) {
            if (settled) return;
            size += part.length;
            if (size > MAX_ENCODED) {
              finish(new Error(helperErrors[14]));
              return;
            }
            parts.push(part);
          },
        });
      } catch {
        finish(new Error("Buzz cannot start the speech helper."));
        return;
      }
      if (settled) {
        stopProcess();
        return;
      }
      try {
        await process.end(text);
        const code = await process.exited;
        if (settled) return;
        if (code !== 0) throw Object.assign(new Error(helperErrors[code] ?? helperErrors[12]), { exitCode: code });
        let wav;
        try {
          wav = atob(parts.join(""));
        } catch {
          throw new Error(helperErrors[15]);
        }
        if (wav.length > MAX_WAV) throw new Error(helperErrors[14]);
        if (wav.length < 44 || !wav.startsWith("RIFF") || wav.slice(8, 12) !== "WAVE") {
          throw new Error(helperErrors[15]);
        }
        finish(null, new Blob([Uint8Array.from(wav, char => char.charCodeAt(0))], { type: "audio/wav" }));
      } catch (error) {
        const failure = new Error(Object.values(helperErrors).includes(error?.message) ? error.message : helperErrors[12]);
        // Only a real helper exit 12 can be the Kokoro refusal. Transport errors share the message.
        if (error?.exitCode === 12) failure.exitCode = 12;
        finish(failure);
      }
    })();
  });
}

/** Requests audio for one chunk. The helper reports the Kokoro 510-phoneme refusal only as
 * exit code 12, so on that exit code the chunk splits in two, depth-first. */
async function requestParts(host, text, authorId, signal) {
  try {
    return [await requestAudio(host, text, authorId, signal)];
  } catch (error) {
    const halves = error?.exitCode === 12 && !signal.aborted ? splitHalf(text) : undefined;
    if (!halves) throw error;
    const first = await requestParts(host, halves[0], authorId, signal);
    return [...first, ...await requestParts(host, halves[1], authorId, signal)];
  }
}

function playAudio(audio, wav, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const url = URL.createObjectURL(wav);
    let finished = false;
    const finish = error => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", abort);
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(signal.reason);
    const fail = () => finish(new Error("Buzz cannot play the speech audio."));
    signal.addEventListener("abort", abort, { once: true });
    audio.onended = () => finish();
    audio.onerror = fail;
    audio.src = url;
    void audio.play().catch(fail);
  });
}

function showError(text) {
  // Desktop hides the byline, including markers, on stacked message rows.
  const notice = document.createElement("div");
  notice.setAttribute("role", "alert");
  notice.textContent = text;
  Object.assign(notice.style, {
    position: "fixed", right: "16px", bottom: "16px", zIndex: "10000",
    maxWidth: "min(28rem, calc(100vw - 32px))", padding: "10px 14px",
    borderRadius: "8px", border: "1px solid currentColor",
    background: "Canvas", color: "CanvasText", pointerEvents: "none",
  });
  document.body.append(notice);
  const timer = setTimeout(() => notice.remove(), 8000);
  return () => {
    clearTimeout(timer);
    notice.remove();
  };
}

function readSwitch(key) {
  try {
    return globalThis.localStorage?.getItem(key) !== "off";
  } catch {
    return true;
  }
}

function saveSwitch(key, on) {
  try {
    globalThis.localStorage?.setItem(key, on ? "on" : "off");
  } catch {
    // The switch still works until Buzz restarts.
  }
}

/** The text of a kind 9 or 40002 message, as the host reads it. */
function eventContent(event) {
  if (event.kind !== 40002) return event.content;
  try {
    const body = JSON.parse(event.content);
    return typeof body?.content === "string" ? body.content : event.content;
  } catch {
    return event.content;
  }
}

// A sentence plays if Kev gives it at least this probability of yes.
export const DECISION_THRESHOLD = 0.7;
// Deadline for all Kev requests of one message. It starts when the message reaches the front of the Kev chain.
export const KEV_DEADLINE_MS = 5000;
// Kev requests in flight at one time, for all messages.
export const KEV_CONCURRENCY = 4;
export const kevQuestion = (name) => `The reader is ${name}, the owner. Does this sentence ask ${name} to make a decision, ` +
  "answer a question, approve something, or take an action himself?";
const MAX_NAME = 64;

/** The spoken line for a mention without a sentence that passes. */
export function noDecisionLine(name) {
  const clean = [...(name ?? "").replace(RESERVED, "").replace(/\s+/gu, " ").trim()]
    .slice(0, MAX_NAME).join("").trim();
  return (clean || "Someone") + " mentioned you. No decision needed.";
}

/** Runs at most `limit` tasks at one time. Tasks start in call order. */
function limiter(limit) {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active >= limit || !waiting.length) return;
    active++;
    const { task, resolve, reject } = waiting.shift();
    Promise.resolve().then(task).then(resolve, reject).finally(() => {
      active--;
      next();
    });
  };
  return task => new Promise((resolve, reject) => {
    waiting.push({ task, resolve, reject });
    next();
  });
}

export async function apply(ctx) {
  const { createElement: h, useEffect, useRef, useSyncExternalStore } = ctx.react;
  const { settings, problems } = await readSettings(ctx.host);
  if (problems) {
    ctx.settingsCards.register({
      id: "read-aloud", group: "App", title: "Read aloud",
      component: () => problemsView(h, problems),
    });
    return;
  }
  const { decisionModel: KEV_MODEL, operatorPubkey: OPERATOR, operatorName: OPERATOR_NAME } = settings;
  const STORED = settings.namespace + ".gomodel-read-aloud.";
  const AUTO_KEY = STORED + "auto";
  const MASTER_KEY = STORED + "enabled";
  const DECISIONS_KEY = STORED + "decisions";
  const KEV_QUESTION = kevQuestion(OPERATOR_NAME);
  const listeners = new Set();
  // `manual` is a toolbar read. `auto` is the queue item that plays now.
  let manual, auto, status, dismissError, binding, boundScope, warned;
  // `master` allows any speech. `autoOn` allows automatic mentions while `master` is on.
  // `decisions` sends automatic mentions through the Kev filter.
  let switches = { master: readSwitch(MASTER_KEY), autoOn: readSwitch(AUTO_KEY), decisions: readSwitch(DECISIONS_KEY) };
  const switchListeners = new Set();
  const switchSnapshot = () => switches;
  const subscribeSwitches = listener => {
    switchListeners.add(listener);
    return () => switchListeners.delete(listener);
  };
  function setSwitches(next) {
    switches = { ...switches, ...next };
    for (const listener of switchListeners) listener();
  }
  // Kev filter for automatic mentions.
  const kevSlot = limiter(KEV_CONCURRENCY);
  // Messages go to Kev one at a time, in arrival order.
  let kevChain = Promise.resolve();

  /** The probability of yes for one sentence. Throws on any failure. */
  async function askKev(sentence, signal) {
    // A task that waited for a slot does nothing after its item stopped.
    signal.throwIfAborted();
    const { code, output } = await runProgram(ctx.host, "decide", JSON.stringify({
      state: sentence,
      questions: { decision: { type: "noul", instructions: KEV_QUESTION } },
    }), signal);
    if (code !== 0) throw new Error(`buzz-gomodel-decide failed with the exit code ${code}.`);
    const answer = JSON.parse(output)?.answers?.decision;
    const probability = answer?.noul ?? answer?.probability;
    if (typeof probability !== "number" || !(probability >= 0 && probability <= 1)) {
      throw new Error("Kev returned an invalid answer.");
    }
    return probability;
  }

  /** The text to speak for a mention: the sentences that pass, the no-decision line, or the full text if Kev fails. */
  async function selectDecisions(item, signal) {
    let timer, onAbort;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Kev timed out.")), KEV_DEADLINE_MS);
    });
    // An abort ends the wait at once and stops the programs that run.
    const stopped = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    // The first failure stops the item before the limiter frees the slot, so its waiting sentences do not go to Kev.
    const failed = error => {
      if (!signal.aborted) item.controller.abort(Object.assign(new Error("Kev failed."), { kevFailure: error }));
      throw error;
    };
    try {
      signal.throwIfAborted();
      const spoken = item.sentences.filter(sentence => /[\p{L}\p{N}]/u.test(sentence));
      const all = Promise.all(spoken.map(sentence =>
        kevSlot(() => askKev(sentence, signal).catch(failed))));
      all.catch(() => {});
      stopped.catch(() => {});
      const scores = await Promise.race([all, late, stopped]);
      const kept = spoken.filter((_, index) => scores[index] >= DECISION_THRESHOLD);
      return kept.length ? kept.join(" ") : noDecisionLine(item.senderName);
    } catch (error) {
      const failure = signal.aborted ? signal.reason?.kevFailure : error;
      if (failure) console.warn("Read aloud: Kev failed, so the full mention plays.", failure);
      item.controller.abort();
      return item.text;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  /** Starts the Kev filter for a queued item. Its result is in `item.decided`. */
  function filterItem(item) {
    item.controller = new AbortController();
    const signal = item.controller.signal;
    const result = kevChain.then(() => signal.aborted ? item.text : selectDecisions(item, signal));
    kevChain = result.then(() => {}, () => {});
    item.decided = result.catch(() => item.text);
  }

  const queue = [];
  const seen = new Set();
  function publish(next) {
    status = next;
    for (const listener of listeners) listener();
  }
  const snapshot = () => status;
  const subscribe = listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  // Automatic items have no session: the relay session can change while they wait.
  const belongsTo = (state, message, session) =>
    state?.id === message.id && (state.session === undefined || state.session === session);
  function notify(text) {
    dismissError?.();
    dismissError = showError(text);
  }
  function dismiss() {
    dismissError?.();
    dismissError = undefined;
  }

  async function speak(text, authorId, signal, show) {
    // A chunk without a letter or a digit has nothing to speak, for example after dropped ids.
    const chunks = chunkText(text).filter(chunk => /[\p{L}\p{N}]/u.test(chunk));
    if (!chunks.length) throw new Error("This message has no text to read aloud.");
    show("Preparing audio…");
    const audio = new Audio();
    // A prefetched failure is reported when playback reaches that chunk.
    const fetch = chunk => requestParts(ctx.host, chunk, authorId, signal)
      .then(wavs => ({ wavs }), error => ({ error }));
    let pending = fetch(chunks[0]);
    for (let index = 0; index < chunks.length; index++) {
      const { wavs, error } = await pending;
      signal.throwIfAborted();
      if (error) throw error;
      pending = index + 1 < chunks.length ? fetch(chunks[index + 1]) : undefined;
      show("Reading aloud…");
      for (const wav of wavs) await playAudio(audio, wav, signal);
    }
  }

  function stopManual() {
    const previous = manual;
    manual = undefined;
    previous?.controller.abort();
  }

  /** Stops the automatic item. With `requeue`, it plays again from the start later. */
  function stopAuto(requeue) {
    const previous = auto;
    auto = undefined;
    if (!previous) return;
    previous.controller.abort();
    if (requeue) queue.unshift(previous.item);
  }

  /** Plays the next queued mention when nothing else plays. */
  function pump() {
    if (!switches.master || manual || auto || !queue.length) return;
    const item = queue.shift();
    const current = { item, controller: new AbortController() };
    auto = current;
    void (async () => {
      let failure;
      const show = text => { if (auto === current) publish({ id: item.id, text }); };
      try {
        // Without the filter, speech starts in this call, as before.
        let text = item.text;
        if (item.decided && switches.decisions) {
          show("Choosing what to read…");
          const decided = await item.decided;
          current.controller.signal.throwIfAborted();
          // The switch can go off during the wait: then the full text plays.
          if (switches.decisions) text = decided;
        }
        await speak(text, item.authorId, current.controller.signal, show);
      } catch (error) {
        failure = error;
      }
      if (auto !== current) return;
      auto = undefined;
      current.controller.abort();
      publish(undefined);
      if (failure) notify(failure.message);
      pump();
    })();
  }

  function clearAutomatic() {
    for (const item of queue) item.controller?.abort();
    auto?.item.controller?.abort();
    queue.length = 0;
    const playing = auto;
    stopAuto(false);
    if (playing && !manual) publish(undefined);
  }

  function stop() {
    stopManual();
    clearAutomatic();
    dismiss();
    publish(undefined);
  }

  async function read(message, session) {
    if (!switches.master) {
      notify(OFF_NOTICE);
      return;
    }
    if (belongsTo(manual, message, session)) {
      stopManual();
      dismiss();
      publish(undefined);
      pump();
      return;
    }
    if (auto?.item.id === message.id) {
      stopAuto(false);
      dismiss();
      publish(undefined);
      pump();
      return;
    }
    stopManual();
    stopAuto(true);
    for (let index = queue.length - 1; index >= 0; index--) {
      if (queue[index].id === message.id) queue.splice(index, 1)[0].controller?.abort();
    }
    dismiss();
    publish(undefined);
    const controller = new AbortController();
    const current = { id: message.id, session, controller };
    manual = current;
    let failure;
    try {
      const profiles = session.profiles.snapshot();
      const text = prepareText(message.content, key =>
        profiles.get(key)?.name ?? message.mentionLabels?.find(label => label.id === key)?.names[0]);
      await speak(text, message.authorId, controller.signal,
        text => { if (manual === current) publish({ ...current, text }); });
    } catch (error) {
      failure = error;
    }
    if (manual !== current) return;
    manual = undefined;
    controller.abort();
    publish(undefined);
    if (failure) notify(failure.message);
    pump();
  }

  /** Queues a live message that mentions `viewer`. */
  function accept(event, session, viewer) {
    if (!switches.master || !switches.autoOn || seen.has(event.id)) return;
    seen.add(event.id);
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value);
    const profiles = session.profiles?.snapshot?.() ?? new Map();
    const self = profiles.get(viewer);
    const names = [self?.nameIsFallback ? undefined : self?.name, self?.username];
    const { text, sentences } = mentionParts(eventContent(event), viewer, names, key => profiles.get(key)?.name);
    if (!text) return;
    const item = { id: event.id, authorId: event.pubkey, text, sentences, senderName: profiles.get(event.pubkey)?.name };
    if (switches.decisions) filterItem(item);
    queue.push(item);
    pump();
  }

  /** Binds the automatic reader to the current ready relay session of the operator. */
  function bind() {
    const connection = ctx.relay.snapshot();
    const session = connection.session;
    const viewer = connection.viewer ?? session?.viewer;
    const scope = connection.scope;
    // A different account or community must not hear the old queue.
    if (scope !== undefined && scope !== boundScope) {
      if (boundScope !== undefined) clearAutomatic();
      boundScope = scope;
    }
    if (viewer !== undefined && viewer !== OPERATOR) clearAutomatic();
    const key = connection.status === "ready" && session && viewer === OPERATOR
      ? scope + ":" + connection.generation
      : undefined;
    if (key === binding?.key) return;
    binding?.dispose();
    binding = undefined;
    if (!key) return;
    if (typeof session.subscribeIncoming !== "function" ||
        typeof session.subscribeLive !== "function") {
      if (!warned) notify("This Buzz version cannot read mentions aloud automatically. The Read aloud button still works.");
      warned = true;
      return;
    }
    const isMention = event =>
      (event.kind === 9 || event.kind === 40002) && event.pubkey !== viewer &&
      event.tags?.some(([name, value]) => name === "p" && value === viewer);
    // The live listener runs before the incoming listener in the same delivery.
    // It keeps the signed events, which the incoming summary does not carry.
    const pending = new Map();
    const disposers = [session.subscribeLive(({ events }) => {
      while (pending.size > PENDING_LIMIT) pending.delete(pending.keys().next().value);
      for (const event of events) {
        if (isMention(event)) pending.set(event.id, event);
      }
    })];
    // Fallback for a delivery whose live listeners did not run.
    let view;
    try {
      view = session.observe?.([{ kinds: [9, 40002], "#p": [viewer] }]);
      if (view) disposers.push(() => view.dispose());
    } catch {
      view = undefined;
    }
    // Only live-phase messages reach this listener: never replay or history.
    disposers.push(session.subscribeIncoming(messages => {
      for (const message of messages) {
        try {
          const event = pending.get(message.messageId) ??
            view?.snapshot().events.find(item => item.id === message.messageId && isMention(item));
          pending.delete(message.messageId);
          if (event) accept(event, session, viewer);
        } catch (error) {
          console.error("Read aloud cannot queue a mention", error);
        }
      }
    }));
    binding = { key, dispose: () => { for (const dispose of disposers) dispose(); } };
  }

  function setDecisions(next) {
    saveSwitch(DECISIONS_KEY, next);
    setSwitches({ decisions: next });
    if (next) return;
    // Off stops all filter work. The waiting mentions play in full, in the same order.
    for (const item of queue) item.controller?.abort();
    auto?.item.controller?.abort();
  }

  function setAuto(next) {
    saveSwitch(AUTO_KEY, next);
    setSwitches({ autoOn: next });
    if (!next) clearAutomatic();
  }

  /** Off stops all speech at once and empties the queue. */
  function setMaster(next) {
    saveSwitch(MASTER_KEY, next);
    setSwitches({ master: next });
    if (!next) stop();
  }

  function Action({ message, session, close }) {
    const handled = useRef(false);
    useEffect(() => {
      if (handled.current) return;
      handled.current = true;
      void read(message, session);
      close();
    }, [message, session, close]);
    return null;
  }

  function Toggle({ onOpenChange }) {
    const handled = useRef(false);
    useEffect(() => {
      if (handled.current) return;
      handled.current = true;
      const connection = ctx.relay.snapshot();
      const viewer = connection.viewer ?? connection.session?.viewer;
      if (viewer !== OPERATOR) {
        notify(`Buzz reads mentions aloud only for ${OPERATOR_NAME}'s account.`);
      } else {
        setAuto(!switches.autoOn);
        const state = switches.autoOn ? "Read mentions aloud: On." : "Read mentions aloud: Off.";
        notify(switches.autoOn && !switches.master ? state + " " + OFF_NOTICE : state);
      }
      onOpenChange(false);
    }, [onOpenChange]);
    return null;
  }

  function Switch({ label, checked, disabled = false, onChange }) {
    return h("label", null,
      h("input", {
        type: "checkbox", role: "switch", checked, disabled,
        onChange: event => onChange(event.target.checked),
      }),
      " " + label);
  }

  /** Settings → Buzz → Read aloud. It shows and changes both switches. */
  function Settings({ active }) {
    const state = useSyncExternalStore(subscribeSwitches, switchSnapshot, switchSnapshot);
    const change = set => next => {
      if (typeof active !== "function" || active()) set(next);
    };
    const autoState = !state.autoOn ? "Off." : state.master ? "On." : "On, but Read aloud is off.";
    return h("div", null,
      h("p", null, h(Switch, { label: "Read aloud", checked: state.master, onChange: change(setMaster) })),
      h("p", null, "If this switch is off, Buzz does not speak: no automatic mentions and no toolbar reads."),
      h("p", null, h(Switch, {
        label: "Read mentions aloud automatically", checked: state.autoOn,
        disabled: !state.master, onChange: change(setAuto),
      })),
      h("p", null, `This switch works only for ${OPERATOR_NAME}'s account and only while Read aloud is on.`),
      h("p", null, h(Switch, {
        label: "Only decisions", checked: state.decisions,
        disabled: !state.master || !state.autoOn, onChange: change(setDecisions),
      })),
      h("p", null, `Automatic mentions speak only the sentences that ask ${OPERATOR_NAME} to decide or act. ` +
        "Kev (" + KEV_MODEL + ") picks them. If Kev fails, the full mention plays. The Read aloud button always reads the full message."),
      h("p", { role: "status" },
        "Read aloud: " + (state.master ? "On." : "Off.") + " Read mentions aloud automatically: " + autoState +
        " Only decisions: " + (state.decisions ? "On." : "Off.")));
  }

  function Marker({ message, session }) {
    const state = useSyncExternalStore(subscribe, snapshot);
    if (!belongsTo(state, message, session)) return null;
    return h("span", { role: "status" }, state.text);
  }

  function SpeakerIcon({ size = 16 } = {}) {
    return h("svg", {
      width: size, height: size, viewBox: "0 0 24 24", fill: "none",
      stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round",
      strokeLinejoin: "round", "aria-hidden": true,
    },
    h("path", { d: "M11 5 6 9H3v6h3l5 4V5Z" }),
    h("path", { d: "M15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12" }));
  }

  ctx.effect(() => stop);
  ctx.effect(() => {
    const unsubscribe = ctx.relay.subscribe(bind);
    bind();
    return () => {
      unsubscribe();
      binding?.dispose();
      binding = undefined;
    };
  });
  ctx.conversation.registerMessageAction({
    id: "read-aloud",
    title: "Read aloud",
    placement: "toolbar",
    icon: SpeakerIcon,
    matches: message => Boolean(message.content.trim()) && !message.diff,
    component: Action,
    marker: Marker,
  });
  ctx.settingsCards.register({
    id: "read-aloud",
    group: "App",
    title: "Read aloud",
    icon: SpeakerIcon,
    component: Settings,
  });
  ctx.accountActions.register({
    id: "read-mentions-aloud",
    title: "Read mentions aloud",
    icon: h(SpeakerIcon),
    component: Toggle,
  });
}
