import assert from "node:assert/strict";
import { rendered } from "./rendered.mjs";

const { apply, inject } = await rendered("gomodel-dictation");
assert.deepEqual(inject, ["conversation", "host", "react", "settingsCards"]);

let tool, accessory, settings, capture, finishRequest, stopped = 0, contextsClosed = 0, cleanups = [];
let managedKey = null;
const requests = [];
const storage = new Map();
globalThis.localStorage = {
  getItem: (name) => storage.get(name) ?? null,
  setItem: (name, value) => storage.set(name, value),
};
let hooks = [], cursor = 0;
const reset = () => { hooks = []; cursor = 0; cleanups = []; };
const ctx = {
  react: {
    createElement: (node, props, ...children) => ({ node, props, children }),
    useState: (initial) => {
      const index = cursor++;
      hooks[index] ??= { value: initial };
      return [hooks[index].value, (value) => { hooks[index].value = value; }];
    },
    useSyncExternalStore: (_, snapshot) => snapshot(),
    useRef: (initial) => {
      const index = cursor++;
      return hooks[index] ??= { current: initial };
    },
    useEffect: (callback, deps) => {
      const index = cursor++;
      if (!hooks[index] || deps.some((value, i) => value !== hooks[index][i])) {
        hooks[index] = deps;
        const cleanup = callback();
        if (cleanup) cleanups.push(cleanup);
      }
    },
  },
  conversation: {
    registerTool: (value) => { tool = value; },
    registerAccessory: (value) => { accessory = value; },
  },
  settingsCards: { register: (value) => { settings = value; } },
  host: {
    runCommand: async (id) => {
      assert.equal(id, "key");
      return managedKey;
    },
    request: (request) => {
      requests.push(request);
      return new Promise(resolve => { finishRequest = resolve; });
    },
  },
};
Object.defineProperty(navigator, "mediaDevices", {
  value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => stopped++ }] }) },
});
let processor;
globalThis.AudioContext = class {
  destination = {};
  constructor({ sampleRate }) {
    assert.equal(sampleRate, 16000);
    this.sampleRate = sampleRate;
  }
  audioWorklet = {
    addModule: async (url) => {
      const module = await (await fetch(url)).text();
      // Load the actual worklet with the browser's two worklet globals.
      new Function("AudioWorkletProcessor", "registerProcessor", module)(
        class {
          port = { postMessage: (data) => capture.port.onmessage?.({ data }) };
        },
        (name, Worklet) => {
          assert.equal(name, "gomodel-dictation-capture");
          processor = new Worklet();
        },
      );
    },
  };
  async resume() {}
  async close() { contextsClosed += 1; }
  createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
};
globalThis.AudioWorkletNode = class {
  port = {
    postMessage: (data) => queueMicrotask(() => processor.port.onmessage({ data })),
    close() {},
  };
  constructor(context, name) {
    assert.equal(name, "gomodel-dictation-capture");
    capture = this;
  }
  connect() {}
  disconnect() {}
};
apply(ctx);
let inserted = [];
let focuses = 0;
const props = {
  scope: "thread", channelId: "channel", threadRootId: "thread",
  disabled: false, insertText: (text) => { inserted.push(text); return true; },
  focus: () => focuses++,
};
const render = () => {
  cursor = 0;
  const component = tool.component(props);
  return component.node(component.props);
};
const button = (index = 0) => {
  const element = render().children[index];
  return element.node(element.props);
};
const flush = () => new Promise(resolve => setImmediate(resolve));
const forms = () => {
  cursor = 0;
  return settings.component({ active: () => true }).children;
};
const manualEntry = () => {
  const [form] = forms();
  form.children[1].children[1].props.ref.current = { value: "test-key" };
  form.props.onSubmit({ preventDefault() {} });
};
const checkButton = (label, index = 0) => {
  const view = button(index);
  assert.equal(view.props["aria-label"], label);
  assert.equal(view.props.title, label);
  assert.equal(view.children[0].node, "svg");
  assert.equal(view.children[0].props["aria-hidden"], true);
};
const start = async () => {
  requests.length = 0;
  checkButton("Dictate with GoModel");
  await button().props.onClick();
  checkButton("Stop and transcribe");
  checkButton("Cancel dictation", 1);
};
const feed = (count, value) => {
  for (let offset = 0; offset < count; offset += 128) {
    const samples = new Float32Array(Math.min(128, count - offset)).fill(value);
    processor.process([[samples]]);
  }
};
const answer = async (text) => {
  finishRequest({ status: 200, body: JSON.stringify({ text }) });
  await flush();
};
const preview = (target = props) => accessory.component(target)?.children[1];
const spinner = () => {
  const element = render().children[3];
  return element && element.node(element.props);
};
const checkSpinner = () => {
  assert.equal(spinner().props["aria-label"], "Transcribing");
  assert.equal(spinner().props.role, "status");
};
const sendLongSegment = async () => {
  feed(320000, 0.2);
  await answer("interim");
};
const checkRequest = (request, key) => {
  assert.equal(request.url, "https://gateway.example.org/v1/audio/transcriptions");
  assert.equal(request.headers.Authorization, "Bearer " + key);
  assert.ok(Buffer.byteLength(request.body) < 1024 * 1024);
  assert.match(request.body, /name="model"\r\n\r\ntranscription-model/);
  const encoded = request.body.split("quoted-printable\r\n\r\n")[1].split("\r\n--")[0];
  const bytes = Buffer.from(encoded.replaceAll("=\r\n", "").replaceAll("=", ""), "hex");
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bytes.readUInt32LE(24), 16000);
  assert.equal(bytes.readUInt16LE(34), 8);
  const frames = bytes.readUInt32LE(40);
  assert.equal(bytes.length, 44 + frames + frames % 2);
  return frames;
};

assert.equal(tool.order, 1000);
assert.equal(accessory.placement, "composer");
assert.equal(button().children[0].children[0].props.d, "M2 10v4M7 6v12M12 3v18M17 7v10M22 10v4");
await button().props.onClick();
assert.match(render().children[2].children[0], /GoModel API key/);
reset();
manualEntry();
reset();
await start();
feed(16000, 0.004);
assert.equal(requests.length, 0);
feed(16000, 0.2);
feed(11000, 0.004);
assert.equal(requests.length, 0);
feed(200, 0.004);
assert.equal(checkRequest(requests[0], "test-key"), 27200);
feed(320000, 0.2);
assert.equal(requests.length, 1);
await answer(" first ");
checkButton("Stop and transcribe");
assert.deepEqual(inserted, ["first"]);
assert.equal(checkRequest(requests[1], "test-key"), 320000);
feed(8001, 0.2);
button().props.onClick();
await flush();
assert.equal(stopped, 1);
assert.equal(contextsClosed, 2);
checkButton("Transcription in progress");
await answer(" second ");
assert.equal(checkRequest(requests[2], "test-key"), 8001);
await answer(" third ");
assert.deepEqual(inserted, ["first", " second", " third"]);
assert.equal(focuses, 1);

await start();
feed(320000, 0.2);
feed(320000, 0.2);
button(1).props.onClick();
await answer("cancelled");
assert.equal(requests.length, 1);
assert.equal(inserted.length, 3);

await start();
await sendLongSegment();
await answer("keep this");
feed(320000, 0.2);
finishRequest({ status: 503, body: "" });
await flush();
assert.equal(inserted.at(-1), "keep this");
assert.match(render().children[2].children[0], /HTTP 503/);

await start();
feed(320000, 0.2);
for (const cleanup of cleanups) cleanup();
await answer("stale");
assert.equal(inserted.length, 4);

reset();
const [, pauseForm] = forms();
assert.equal(pauseForm.children[0].children[1].props.defaultValue, 700);
pauseForm.children[0].children[1].props.ref.current = { valueAsNumber: 200 };
pauseForm.children[1].children[1].props.ref.current = { valueAsNumber: -60 };
pauseForm.props.onSubmit({ preventDefault() {} });

managedKey = " managed-key\n";
apply(ctx);
reset();
assert.equal(forms()[1].children[0].children[1].props.defaultValue, 200);
assert.equal(forms()[1].children[1].children[1].props.defaultValue, -60);
reset();
await start();
feed(16000, 0.2);
feed(3200, 0.004);
assert.equal(requests.length, 0);
feed(3200, 0.0001);
assert.equal(checkRequest(requests[0], "managed-key"), 22400);
await answer("managed key");
button().props.onClick();
await flush();
assert.equal(inserted.at(-1), "managed key");

reset();
manualEntry();
reset();
await start();
feed(320000, 0.2);
assert.equal(checkRequest(requests[0], "test-key"), 32000);
button(1).props.onClick();
await answer("discarded override");
reset();
forms()[0].children[3].props.onClick();
reset();
await start();
feed(320000, 0.2);
assert.equal(checkRequest(requests[0], "managed-key"), 32000);
button(1).props.onClick();
await answer("discarded managed key");
console.log("Live segments, pause settings, request bounds, icons, key sources, cancel, and unmount passed");

const cedar = "f".repeat(64);
const ash = "a".repeat(64);
const otherAsh = "b".repeat(64);
const outsider = "c".repeat(64);
const mentions = [];
props.session = {
  channels: {
    list: () => ({ channels: [{ id: "channel", members: [cedar, ash, otherAsh] }] }),
    get: () => { throw new Error("The listed channel has a member list"); },
  },
  names: { scope: () => (key) => key === cedar ? { name: "Cedar 1.0" } : undefined },
  profiles: {
    snapshot: () => new Map([
      [ash, { name: "Ash 1.0" }],
      [otherAsh, { name: "Ash 2.0" }],
      [outsider, { name: "Birch 1.0" }],
    ]),
  },
};
props.insertMention = (recipient) => {
  mentions.push(recipient);
  inserted.push(`@${recipient.name} `);
  return true;
};
reset();
await start();
await sendLongSegment();
await answer("Say at CEDAR and @Ash but at Birch then @cedar");
assert.deepEqual(mentions, [
  { pubkey: cedar, name: "Cedar 1.0" },
  { pubkey: cedar, name: "Cedar 1.0" },
]);
assert.deepEqual(inserted.slice(-4), [
  "Say ", "@Cedar 1.0 ", "and @Ash but at Birch then ", "@Cedar 1.0 ",
]);
await sendLongSegment();
await answer("next");
assert.equal(inserted.at(-1), "next");
button().props.onClick();
await flush();
console.log("Channel membership, ambiguous names, and mention insertion passed");

storage.clear();
apply(ctx);
reset();
inserted = ["existing draft"];
await start();
feed(16000, 0.04);
feed(16000, 0.2);
assert.equal(checkRequest(requests[0], "managed-key"), 32000);
checkButton("Stop and transcribe");
checkSpinner();
await answer("provisional at Cedar");
assert.equal(spinner(), false);
assert.equal(preview(), "provisional at Cedar");
assert.equal(preview({ ...props, threadRootId: "another-thread" }), undefined);
assert.deepEqual(inserted, ["existing draft"]);

feed(32000, 0.2);
assert.equal(checkRequest(requests[1], "managed-key"), 64000);
checkSpinner();
await answer("revised");
assert.equal(preview(), "revised");

// The background sits above the configured minimum of -36 dBFS.
feed(12800, 0.04);
assert.equal(requests.length, 3);
checkSpinner();
await answer("final at Cedar");
assert.equal(preview(), undefined);
assert.deepEqual(inserted, ["existing draft", "final ", "@Cedar 1.0 "]);
assert.equal(spinner(), false);
checkButton("Stop and transcribe");
feed(32000, 0.04);
assert.equal(requests.length, 3);

feed(32000, 0.2);
checkSpinner();
feed(32000, 0.2);
feed(12800, 0.04);
assert.equal(requests.length, 4);
await answer("last preview");
checkSpinner();
assert.equal(preview(), "last preview");
assert.ok(checkRequest(requests[4], "managed-key") > 64000);
finishRequest({ status: 503, body: "" });
await flush();
assert.equal(spinner(), false);
assert.equal(preview(), undefined);
assert.match(render().children[2].children[0], /HTTP 503/);
assert.deepEqual(inserted, ["existing draft", "final ", "@Cedar 1.0 "]);

await start();
feed(32000, 0.2);
await answer("will be cancelled");
assert.equal(preview(), "will be cancelled");
feed(32000, 0.2);
checkSpinner();
button(1).props.onClick();
assert.equal(preview(), undefined);
assert.equal(spinner(), false);
await answer("late preview");
assert.equal(preview(), undefined);
assert.deepEqual(inserted, ["existing draft", "final ", "@Cedar 1.0 "]);
await start();
feed(36000, 0.2);
button().props.onClick();
await flush();
checkButton("Transcription in progress");
checkSpinner();
await answer("stopping preview");
assert.equal(checkRequest(requests[1], "managed-key"), 36000);
assert.equal(preview(), "stopping preview");
checkSpinner();
await answer("stop final");
assert.equal(preview(), undefined);
assert.equal(spinner(), false);
assert.equal(inserted.at(-1), "stop final");
console.log("Interim replacement, adaptive noise threshold, spinner, and stale-result cleanup passed");
