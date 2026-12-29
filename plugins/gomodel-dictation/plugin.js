// BEGIN SETTINGS. The program buzz-plugins writes the values into this block.
const SETTINGS = {
  namespace: "",
  gatewayOrigin: "",
  transcriptionModel: "",
};
// END SETTINGS
const MISSING = Object.keys(SETTINGS).filter((name) => !SETTINGS[name]);
const MISSING_TEXT = `This plugin has no value for: ${MISSING.join(", ")}. ` +
  "Run buzz-plugins with your settings file, then install the folder that it writes.";

export const inject = ["conversation", "host", "react", "settingsCards"];

const ENDPOINT = SETTINGS.gatewayOrigin + "/v1/audio/transcriptions";
const SAMPLE_RATE = 16_000;
const RECORDING_LIMIT_SECONDS = 300;
const SEGMENT_FRAMES = SAMPLE_RATE * 20;
const WINDOW_FRAMES = SAMPLE_RATE / 50;
const PREVIEW_FRAMES = SAMPLE_RATE * 2;
const NOISE_WINDOWS = 50;
const NOISE_MARGIN = 10 ** (6 / 10);
const PAUSE_KEY = SETTINGS.namespace + ".gomodel-dictation.pause";
const DEFAULT_PAUSE = { duration: 700, threshold: -36 };
const CAPTURE_WORKLET = `
class DictationCapture extends AudioWorkletProcessor {
  active = true;

  constructor() {
    super();
    this.port.onmessage = () => {
      this.active = false;
      this.port.postMessage(null);
    };
  }

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (this.active && samples?.length) this.port.postMessage(samples);
    return this.active;
  }
}

registerProcessor("gomodel-dictation-capture", DictationCapture);
`;

// Buzz Desktop 1.0.5 renders the composer accessory in a full-width row.
// Match the form widths in Messages.module.css.
const PREVIEW_CSS = `
.gomodel-dictation-preview {
  box-sizing: border-box;
  width: min(calc(100% - 2 * var(--space-4)), var(--buzz-message-width, 52rem));
  margin-inline: auto;
  margin-block-end: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-control);
  background: var(--surface-inset);
  color: var(--text-standard);
  overflow-wrap: anywhere;
}
:where(html[data-message-density="compact"]) .gomodel-dictation-preview {
  width: calc(100% - 2 * var(--space-4));
}
@media (max-width: 40.625rem) {
  .gomodel-dictation-preview {
    width: min(calc(100% - 2 * var(--space-3)), var(--buzz-message-width, 52rem));
  }
}
`;

const ICONS = {
  waveform: "M2 10v4M7 6v12M12 3v18M17 7v10M22 10v4",
  stop: "M6 6h12v12H6z",
  cancel: "m6 6 12 12M18 6 6 18",
};

function validPause({ duration, threshold }) {
  return Number.isInteger(duration) && duration >= 100 && duration <= 2000 &&
    Number.isInteger(threshold) && threshold >= -80 && threshold <= -10;
}

function readPause() {
  try {
    const saved = JSON.parse(globalThis.localStorage.getItem(PAUSE_KEY));
    if (saved && validPause(saved)) return saved;
  } catch {
    // The host can disable local storage.
  }
  return DEFAULT_PAUSE;
}

function createSegmenter(pause, enqueue, preview) {
  const samples = new Float32Array(SEGMENT_FRAMES);
  const minimumQuietPower = 10 ** (pause.threshold / 10);
  const recentPower = [];
  let quietPower = minimumQuietPower;
  let windowIndex = 0;
  const pauseFrames = SAMPLE_RATE * pause.duration / 1000;
  let length = 0;
  let windowPower = 0;
  let quietFrames = 0;
  let speech = false;
  let nextPreview = PREVIEW_FRAMES;

  function observePower(power) {
    recentPower[windowIndex % NOISE_WINDOWS] = power;
    windowIndex += 1;
    if (windowIndex < 10 || windowIndex % 5 !== 0) return;
    const sorted = recentPower.slice().sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.2)];
    const peak = sorted[Math.floor(sorted.length * 0.9)];
    // A steady voice alone must never teach the detector to treat it as background.
    if (floor <= minimumQuietPower || peak >= floor * NOISE_MARGIN ** 2) {
      quietPower = Math.max(minimumQuietPower, floor * NOISE_MARGIN);
    }
  }

  function flush() {
    if (speech || (length % WINDOW_FRAMES && windowPower > quietPower * (length % WINDOW_FRAMES))) {
      enqueue(samples.slice(0, length));
    }
    length = 0;
    windowPower = 0;
    quietFrames = 0;
    speech = false;
    nextPreview = PREVIEW_FRAMES;
  }

  return {
    append(block) {
      for (const sample of block) {
        samples[length++] = sample;
        windowPower += sample ** 2;
        if (length % WINDOW_FRAMES !== 0) continue;
        const power = windowPower / WINDOW_FRAMES;
        observePower(power);
        if (power >= quietPower) {
          speech = true;
          quietFrames = 0;
        } else if (!speech) {
          length = 0;
        } else {
          quietFrames += WINDOW_FRAMES;
        }
        windowPower = 0;
        if (length === SEGMENT_FRAMES || quietFrames >= pauseFrames) {
          flush();
        } else if (length >= nextPreview && !quietFrames) {
          nextPreview = length + PREVIEW_FRAMES;
          preview(samples.subarray(0, length));
        }
      }
    },
    flush,
  };
}

function pcmWave(samples) {
  const length = samples.length;
  const bytes = new Uint8Array(44 + length + (length % 2));
  const header = new DataView(bytes.buffer);
  bytes.set([82, 73, 70, 70], 0); // RIFF
  header.setUint32(4, bytes.length - 8, true);
  bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8); // WAVEfmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); // PCM
  header.setUint16(22, 1, true); // Mono
  header.setUint32(24, SAMPLE_RATE, true);
  header.setUint32(28, SAMPLE_RATE, true);
  header.setUint16(32, 1, true);
  header.setUint16(34, 8, true);
  bytes.set([100, 97, 116, 97], 36); // data
  header.setUint32(40, length, true);
  for (let frame = 0; frame < length; frame += 1) {
    bytes[44 + frame] = Math.max(0, Math.min(255, Math.round(128 + 128 * samples[frame])));
  }
  return bytes;
}

function multipart(wave) {
  // Buzz accepts a UTF-8 string. GoModel's Go multipart parser decodes the
  // quoted-printable file part before it forwards the WAV to audio.cpp.
  // Each segment fits below the Buzz 1 MiB limit.
  const escaped = Array.from({ length: 256 }, (_, byte) =>
    "=" + byte.toString(16).toUpperCase().padStart(2, "0"),
  );
  const lines = [];
  for (let offset = 0; offset < wave.length; offset += 24) {
    let line = "";
    for (const byte of wave.subarray(offset, offset + 24)) line += escaped[byte];
    lines.push(line);
  }
  const boundary = "buzz-" + crypto.randomUUID();
  return {
    contentType: "multipart/form-data; boundary=" + boundary,
    body: [
      "--" + boundary,
      'Content-Disposition: form-data; name="model"',
      "",
      SETTINGS.transcriptionModel,
      "--" + boundary,
      'Content-Disposition: form-data; name="response_format"',
      "",
      "json",
      "--" + boundary,
      'Content-Disposition: form-data; name="file"; filename="dictation.wav"',
      "Content-Type: audio/wav",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      lines.join("=\r\n"),
      "--" + boundary + "--",
      "",
    ].join("\r\n"),
  };
}

function stopMicrophone(session) {
  for (const track of session.stream?.getTracks() ?? []) {
    track.onended = null;
    track.stop();
  }
  session.stream = null;
}

function closeCapture(session) {
  clearTimeout(session.timer);
  stopMicrophone(session);
  if (session.capture) {
    session.capture.port.onmessage = null;
    session.capture.port.close();
    session.capture.disconnect();
    session.capture = null;
  }
  session.source?.disconnect();
  session.source = null;
  if (session.context) {
    void session.context.close().catch(() => {});
    session.context = null;
  }
}

function channelMemberNames(composerSession, channelId) {
  const channel = composerSession.channels.list()?.channels.find((item) => item.id === channelId) ??
    composerSession.channels.get(channelId);
  const members = [...new Set(channel?.members ?? [])];
  const profiles = composerSession.profiles.snapshot();
  const displayName = composerSession.names?.scope(members);
  const names = new Map();
  for (const pubkey of members) {
    const name = (displayName?.(pubkey)?.name ?? profiles.get(pubkey)?.name)?.trim();
    if (!name) continue;
    const first = name.split(/\s+/, 1)[0].toLowerCase();
    names.set(first, names.has(first) ? null : { pubkey, name });
  }
  return names;
}

function insertTranscript(text, names, insertText, insertMention) {
  const pattern = /(?<![\p{L}\p{M}\p{N}_@/])(?:at[ \t]+|@)([\p{L}\p{M}\p{N}_-]+)/giu;
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    const member = names?.get(match[1].toLowerCase());
    if (!member) continue;
    const prefix = text.slice(start, match.index);
    if (prefix && !insertText(prefix)) return null;
    start = match.index + match[0].length;
    if (!insertMention(member)) {
      if (!insertText(match[0])) return null;
    } else if (/[ \t]/.test(text[start] ?? "")) {
      // The composer places a space after a mention.
      start += 1;
    } else if (start === text.length) {
      return true;
    }
  }
  if (start < text.length && !insertText(text.slice(start))) return null;
  return false;
}

function destinationKey({ scope, channelId, threadRootId }) {
  return JSON.stringify([scope, channelId, threadRootId]);
}

export function apply(ctx) {
  const { createElement: h, useEffect, useRef, useState, useSyncExternalStore } = ctx.react;
  // Without its settings, the plugin shows only a card with their names.
  if (MISSING.length) {
    ctx.settingsCards.register({
      id: "dictation", title: "GoModel dictation",
      component: () => h("p", { role: "alert" }, MISSING_TEXT),
    });
    return;
  }
  const sessions = new Map();
  const previewListeners = new Set();
  function subscribePreview(listener) {
    previewListeners.add(listener);
    return () => previewListeners.delete(listener);
  }
  function setPreview(session, text) {
    if (session.preview === text) return;
    session.preview = text;
    for (const listener of previewListeners) listener();
  }

  function TranscriptPreview(props) {
    const key = destinationKey(props);
    const text = useSyncExternalStore(subscribePreview, () => sessions.get(key)?.preview ?? "");
    return text ? h("div", { className: "gomodel-dictation-preview" },
      "Dictation preview: ", text, h("style", null, PREVIEW_CSS),
    ) : null;
  }

  function Spinner() {
    return h("span", { role: "status", "aria-label": "Transcribing" },
      h("svg", {
        width: 16, height: 16, viewBox: "0 0 24 24", fill: "none",
        stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", "aria-hidden": true,
      }, h("path", { d: "M12 3a9 9 0 1 1-9 9" }, h("animateTransform", {
        attributeName: "transform", type: "rotate", from: "0 12 12", to: "360 12 12",
        dur: "1s", repeatCount: "indefinite",
      }))),
    );
  }
  let manualKey = "";
  let managedKey = "";
  let pause = readPause();
  const managedKeyReady = Promise.resolve()
    .then(() => ctx.host.runCommand("key"))
    .then((output) => {
      managedKey = typeof output === "string" ? output.trim() : "";
    }, () => {});

  function Settings({ active }) {
    const [managed, setManaged] = useState(Boolean(managedKey));
    const [manual, setManual] = useState(Boolean(manualKey));
    const [pauseStatus, setPauseStatus] = useState("");
    const field = useRef(null);
    const duration = useRef(null);
    const threshold = useRef(null);
    useEffect(() => {
      let mounted = true;
      void managedKeyReady.then(() => {
        if (mounted) setManaged(Boolean(managedKey));
      });
      return () => { mounted = false; };
    }, []);
    return h("div", null, h("form", {
      onSubmit: (event) => {
        event.preventDefault();
        if (!active()) return;
        manualKey = field.current.value.trim();
        field.current.value = "";
        setManual(Boolean(manualKey));
      },
    },
    h("p", null, `Use a GoModel key with access to ${SETTINGS.transcriptionModel}. ` +
      "Buzz keeps a manual key for this plugin session."),
    h("label", null, "GoModel API key", h("input", {
      ref: field, type: "password", autoComplete: "off", required: true,
    })),
    h("button", { type: "submit" }, "Use key"),
    manual && h("button", {
      type: "button",
      onClick: () => {
        if (!active()) return;
        manualKey = "";
        setManual(false);
      },
    }, "Clear manual key"),
    h("p", { role: "status" }, manual ? "Manual key set." : managed ? "Managed key available." : "No key set.")),
    h("form", {
      onSubmit: (event) => {
        event.preventDefault();
        if (!active()) return;
        const next = { duration: duration.current.valueAsNumber, threshold: threshold.current.valueAsNumber };
        if (!validPause(next)) return;
        pause = next;
        try {
          globalThis.localStorage.setItem(PAUSE_KEY, JSON.stringify(next));
          setPauseStatus("Pause settings saved.");
        } catch {
          setPauseStatus("Pause settings apply to this session.");
        }
      },
    },
    h("label", null, "Minimum pause (ms)", h("input", {
      ref: duration, type: "number", min: 100, max: 2000, defaultValue: pause.duration, required: true,
    })),
    h("label", null, "Minimum silence threshold (dBFS)", h("input", {
      ref: threshold, type: "number", min: -80, max: -10, defaultValue: pause.threshold, required: true,
    })),
    h("button", { type: "submit" }, "Save pause settings"),
    h("p", { role: "status" }, pauseStatus)));
  }

  function IconButton({ label, icon, ...props }) {
    return h("button", {
      type: "button",
      "aria-label": label,
      title: label,
      onMouseDown: (event) => event.preventDefault(),
      style: {
        display: "inline-grid", placeItems: "center", width: "32px", height: "32px",
        color: "inherit", background: "transparent", border: "0", padding: "0",
      },
      ...props,
    }, h("svg", {
      width: 16, height: 16, viewBox: "0 0 24 24", fill: "none",
      stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round",
      strokeLinejoin: "round", "aria-hidden": true, focusable: "false",
    }, h("path", { d: ICONS[icon] })));
  }

  function Dictation(props) {
    const { session: composerSession, channelId, disabled, insertText, insertMention, focus } = props;
    const destination = destinationKey(props);
    const pending = useRef(null);
    const [phase, setPhase] = useState("idle");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    function discard() {
      const session = pending.current;
      if (!session) return;
      pending.current = null;
      sessions.delete(destination);
      setPreview(session, "");
      closeCapture(session);
      session.queue.length = 0;
      session.segmenter = null;
    }

    useEffect(() => discard, []);
    useEffect(() => {
      if (!disabled) return;
      discard();
      setPhase("idle");
      setBusy(false);
    }, [disabled]);

    function finish(session, message = "") {
      if (pending.current !== session) return;
      discard();
      setPhase("idle");
      setBusy(false);
      setError(message);
    }

    async function requestTranscript(samples, key) {
      const request = multipart(pcmWave(samples));
      const response = await ctx.host.request({
        url: ENDPOINT,
        method: "POST",
        headers: { Authorization: "Bearer " + key, "Content-Type": request.contentType },
        body: request.body,
        timeoutMs: 60_000,
      });
      if (response.status === 401 || response.status === 403) {
        return { error: "GoModel refused the API key." };
      }
      if (response.status < 200 || response.status >= 300) {
        return { error: `GoModel returned HTTP ${response.status}.` };
      }
      const result = JSON.parse(response.body);
      if (typeof result?.text !== "string") return { error: "GoModel returned an invalid transcript." };
      return { text: result.text.trim() };
    }

    async function drain(session, previewSamples) {
      if (session.sending || pending.current !== session) return;
      if (previewSamples || session.queue.length) {
        session.sending = true;
        setBusy(true);
      }
      while (previewSamples || session.queue.length) {
        const interim = Boolean(previewSamples);
        const samples = previewSamples ?? session.queue.shift();
        previewSamples = undefined;
        let result;
        try {
          result = await requestTranscript(samples, session.key);
        } catch {
          result = { error: "Buzz cannot get a transcript from GoModel." };
        }
        if (pending.current !== session) return;
        if (result.error) {
          finish(session, result.error);
          return;
        }
        if (interim) {
          setPreview(session, result.text);
          continue;
        }
        setPreview(session, "");
        if (result.text) {
          const text = session.inserted && !session.endsWithMention ? " " + result.text : result.text;
          const names = composerSession && insertMention ? channelMemberNames(composerSession, channelId) : null;
          const endsWithMention = insertTranscript(text, names, insertText, insertMention);
          if (endsWithMention === null) {
            finish(session, "Buzz cannot insert the transcript into this draft.");
            return;
          }
          session.inserted = true;
          session.endsWithMention = endsWithMention;
        }
      }
      session.sending = false;
      setBusy(false);
      if (session.ended) {
        finish(session, session.inserted ? "" : "No speech was transcribed.");
        if (session.inserted) focus();
      }
    }

    function finishCapture(session) {
      if (pending.current !== session || session.ended) return;
      closeCapture(session);
      session.segmenter.flush();
      session.ended = true;
      void drain(session);
    }

    function stop(session) {
      if (!session || pending.current !== session || !session.capture || session.stopping) return;
      session.stopping = true;
      setPhase("transcribing");
      clearTimeout(session.timer);
      // Let the worklet deliver its last frames before we close the port.
      session.capture.port.postMessage(null);
      stopMicrophone(session);
      session.timer = setTimeout(() => finishCapture(session), 1000);
    }

    async function start() {
      if (disabled || pending.current || sessions.has(destination)) return;
      if (!navigator.mediaDevices?.getUserMedia || !globalThis.AudioContext || !globalThis.AudioWorkletNode) {
        setError("Microphone capture is unavailable in this Buzz window.");
        return;
      }
      const session = { queue: [], preview: "", sending: false, inserted: false, ended: false, stopping: false };
      pending.current = session;
      sessions.set(destination, session);
      setError("");
      setPhase("requesting");
      let workletUrl;
      try {
        const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: "interactive" });
        session.context = context;
        const resumed = context.resume().then(() => true, () => false);
        if (!manualKey) await managedKeyReady;
        if (pending.current !== session) return;
        session.key = manualKey || managedKey;
        if (!session.key) {
          finish(session, "Set a GoModel API key in GoModel dictation settings.");
          return;
        }
        if (context.sampleRate !== SAMPLE_RATE || !context.audioWorklet) {
          finish(session, "Buzz cannot capture 16 kHz microphone audio.");
          return;
        }
        workletUrl = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: "text/javascript" }));
        await context.audioWorklet.addModule(workletUrl);
        if (pending.current !== session) return;
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        });
        session.stream = stream;
        if (pending.current !== session) {
          stopMicrophone(session);
          return;
        }
        if (!await resumed) throw new Error("Audio context cannot resume");
        if (pending.current !== session) return;

        session.segmenter = createSegmenter(pause, (samples) => {
          session.queue.push(samples);
          void drain(session);
        }, (samples) => {
          if (!session.stopping) void drain(session, samples);
        });
        const capture = new AudioWorkletNode(context, "gomodel-dictation-capture", {
          channelCount: 1,
          channelCountMode: "explicit",
        });
        session.capture = capture;
        capture.port.onmessage = ({ data }) => {
          if (pending.current !== session) return;
          if (data === null) finishCapture(session);
          else session.segmenter.append(data);
        };
        capture.onprocessorerror = () => finish(session, "Buzz cannot read the microphone audio.");
        for (const track of stream.getTracks()) {
          track.onended = () => stop(session);
        }
        session.source = context.createMediaStreamSource(stream);
        session.source.connect(capture);
        capture.connect(context.destination);
        session.timer = setTimeout(() => stop(session), RECORDING_LIMIT_SECONDS * 1000);
        setPhase("recording");
      } catch {
        finish(session, "Buzz cannot start microphone capture.");
      } finally {
        if (workletUrl) URL.revokeObjectURL(workletUrl);
      }
    }

    const label = {
      idle: "Dictate with GoModel",
      requesting: "Microphone access",
      recording: "Stop and transcribe",
      transcribing: "Transcription in progress",
    }[phase];
    return h("span", { style: { display: "inline-flex", alignItems: "center" } },
      h(IconButton, {
        label,
        icon: phase === "idle" || phase === "requesting" ? "waveform" : "stop",
        disabled: disabled || (phase !== "idle" && phase !== "recording"),
        onClick: phase === "recording" ? () => stop(pending.current) : start,
      }),
      phase !== "idle" && h(IconButton, {
        label: "Cancel dictation",
        icon: "cancel",
        onClick: () => {
          finish(pending.current);
          focus();
        },
      }),
      error && h("span", { role: "alert" }, error),
      busy && h(Spinner),
    );
  }

  ctx.settingsCards.register({ id: "dictation", title: "GoModel dictation", component: Settings });
  ctx.conversation.registerAccessory({
    id: "dictation-preview",
    title: "GoModel dictation preview",
    placement: "composer",
    component: TranscriptPreview,
  });
  ctx.conversation.registerTool({
    id: "dictate",
    title: "Dictate with GoModel",
    order: 1000,
    component: (props) => h(Dictation, {
      ...props,
      key: destinationKey(props),
    }),
  });
}
