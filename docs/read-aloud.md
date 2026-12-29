# GoModel read aloud

The **Read aloud** button sends the selected message text to GoModel for speech. The plugin removes Markdown syntax and skips code blocks. The audio stays in memory. The plugin plays one message at a time.

## Set up

1. Render and install the plugin as the [README](../README.md#install-a-plugin) shows.
2. Put the speech command and the key command on the `PATH` of Buzz Desktop. This repository has [programs for both](../README.md#the-programs-for-a-gomodel-gateway). The README also gives [their contract](../README.md#commands-on-your-computer) if you want to write your own.
3. Review the host access: the speech command, the key command, and requests to your gateway.

The key command supplies the key for the **Only decisions** filter. The speech command uses its own key and selects the voice.

The plugin uses the `relay`, `accountActions`, and `settingsCards` services.

## Read a message

1. Point at a message to show its toolbar.
2. Select **Read aloud**.
3. To stop playback, select **Read aloud** on the same message again.

The plugin accepts up to 4,000 prepared Unicode characters per message. It sends up to 200 characters per request. Each request has a 20-second deadline and a 2 MiB WAV limit. Buzz shows a notice if a request fails.

## Links, ids, and long numbers

Kokoro refuses a request above 510 phonemes. eSpeak reads a link or an id one symbol at a time, so 200 characters can become more than 510 phonemes. Thus the plugin speaks links and long numbers as short words, and it drops hex ids:

| Text | Spoken as |
| --- | --- |
| A bare link: `https://`, `http://`, `buzz://`, or `nostr:` other than an `npub` mention | "link" |
| A bare `nevent1`, `naddr1`, `nprofile1`, or `note1` reference | "link" |
| A hex id with a part of 7 or more hex characters that has a digit and a letter, for example `3d4e5f6a` or a UUID | Nothing |
| A run of 7 or more digits | "number" |

If the plugin drops a hex id, it also removes the list separators around it: commas, `;`, `/`, `&`, `+`, `|`, "and", "or", and the brackets in `(3d4e5f6a)` or `[3d4e5f6a]`. For example, "Merged commits 5f6a7b8c, 1b2c3d4e at 17:46." becomes "Merged commits at 17:46." The plugin does not send a chunk without a letter or a digit to the helper.

The plugin keeps link text in Markdown links, ordinary words such as "deadbeef", dates, and numbers with 6 digits or fewer.

If the helper exits with code 12, the plugin splits that chunk at the space nearest its middle. It requests the two halves in order and plays them in order. The helper reports the Kokoro refusal only as exit code 12, so other failures with that code also split. Other exit codes, a helper that does not start, and a pipe error do not split.

The split floor is 50 characters: a part with 50 or more characters can split again. The floor is not a cap on requests. If a part with fewer than 50 characters fails, or a part has no space, the read stops and Buzz shows the notice. Thus:

- If every request fails, one chunk causes at most 4 requests.
- If some parts fail and others succeed, each failed part with 50 or more characters adds two requests. For example, a 199-character chunk whose two 99-character halves also fail causes 7 requests. The plugin has no separate request cap.

## Turn off all speech

Settings → Buzz → **Read aloud** has three switches:

- **Read aloud**: the master switch. If it is off, Buzz does not speak. The plugin reads no mentions automatically, and the toolbar button does not read.
- **Read mentions aloud automatically**: works only for the account of the operator and only while **Read aloud** is on.
- **Only decisions**: see [Only decisions](#only-decisions). It works only while the two other switches are on.

The card shows the current state of the three switches.

To turn off all speech:

1. Open **Settings**.
2. Under **Buzz**, select **Read aloud**.
3. Turn off the **Read aloud** switch.

The current speech stops at once, and the queue empties. If you select **Read aloud** on a message, Buzz shows a notice: "Read aloud is off. Turn it on in Settings → Buzz → Read aloud." If you turn the switch on again, only messages that arrive after that point play. The state stays in `localStorage`, key `<namespace>.gomodel-read-aloud.enabled`. The default is on.

The toolbar button stays visible while the switch is off. Buzz Desktop 1.0.5 evaluates `matches` when a message row renders, not when the plugin state changes. A hidden button on a row that did not render again would do nothing when you select it.

## Mentions of the operator

The plugin reads new messages that mention the operator aloud automatically. It works only when the signed-in account has the key in `operatorPubkey`. Automatic speech is on by default.

The plugin speaks a message only if all of these conditions are true:

- The message arrived live, after the plugin started to listen. Buzz sends no history and no replay after a reconnect. Thus the plugin does not speak mentions that arrived during a disconnect.
- The message is kind 9 or kind 40002, from another person, with a `p` tag for the operator.
- The text has a mention of the operator that survives text preparation: `@Name`, `@Name (pubkey)`, or `nostr:npub…`. A mention in a code block does not count. A `p` tag alone does not count.
- The plugin did not queue the same message ID before. The plugin keeps the last 500 IDs.

The plugin speaks from the start of the sentence that holds the first mention to the end of the message. A sentence starts after `.`, `!`, `?`, `。`, `！`, `？`, or a line break. If the text is longer than 4,000 characters, the plugin cuts it at the last sentence end before that limit.

Messages play one at a time, in arrival order. The queue has no size limit. If a message fails, Buzz shows a notice and the next message plays.

### Turn automatic speech on or off

1. Open the account menu.
2. Select **Read mentions aloud**.

You can also use the **Read mentions aloud automatically** switch in Settings → Buzz → **Read aloud**.

Buzz shows a notice with the new state. If **Read aloud** is off, the notice also tells you that. If you turn automatic speech off, the current mention stops and the queue empties. If you turn it on, only messages that arrive after that point play. The state stays in `localStorage`, key `<namespace>.gomodel-read-aloud.auto`.

### Only decisions

If **Only decisions** is on, an automatic mention speaks only the sentences that ask the operator to decide or act. Kev selects them through GoModel. Kev is a decision model: it does not write text. Thus the plugin does not summarize or rewrite a sentence. The switch is on by default. If it is off, the full mention plays. The state stays in `localStorage`, key `<namespace>.gomodel-read-aloud.decisions`.

The plugin starts the filter when the mention arrives:

1. The plugin splits the mention text into sentences with the rules of [Mentions of the operator](#mentions-of-the-operator).
2. For each sentence with a letter or a digit, the plugin sends one request to `POST <gatewayOrigin>/v1/systemone`. The request uses the model in `decisionModel` and one `noul` question: "The reader is <operatorName>, the owner. Does this sentence ask <operatorName> to make a decision, answer a question, approve something, or take an action himself?"
3. The plugin keeps each sentence with a probability of 0.7 or more (`DECISION_THRESHOLD`). The kept sentences play in their original order.

If no sentence passes, Buzz speaks one line: "<name> mentioned you. No decision needed." The name is the profile name of the sender, or "Someone".

If Kev fails, the full mention plays. A failure is one of these conditions:

- The key command gives no key.
- A request returns an HTTP status other than 200, or the request fails.
- An answer is not valid JSON or has no probability from 0 to 1.
- The requests of one message take more than 5 seconds in total.

The plugin sends the messages to Kev one at a time, in arrival order. At most 4 requests are in flight at one time. A mention waits in the queue until its filter result is ready, so the queue order does not change. If the queue empties, requests that did not start are not sent.

The first failure of a message stops the filter for that message. Its other sentences do not go to Kev. If you turn **Only decisions** off, all filter work stops at once. The current mention and the queued mentions then play in full, in the same order. Requests in flight finish, but the plugin ignores their answers.

The toolbar **Read aloud** button always reads the full message. It does not use Kev.

The plugin reads the GoModel key from the host command `key`. It keeps the key in memory only. If GoModel returns 401 or 403, the plugin reads the key again for the next message. The sentences go to GoModel. Kev reads them as untrusted text, so a sentence can raise its own score.

### Toolbar and queue

- If you select **Read aloud** on another message, that message plays now. The interrupted mention plays again from the start after it.
- If you select **Read aloud** on the mention that plays, that mention stops and the next one plays.
- If you select **Read aloud** on a queued mention, it plays now and leaves the queue.
- If the account changes, the current mention stops and the queue empties.

### Unverified Desktop behavior

The plugin uses `session.subscribeIncoming` and `session.subscribeLive` of Buzz Desktop 1.0.5 (`src/features/relay/session.ts`). The plugin guide does not document these methods. If a method is missing, Buzz shows a notice, and the toolbar button keeps working. The tests use a fake session. A live check in Buzz Desktop is still necessary.

## Run the tests

Run `node --test tests/gomodel-read-aloud.test.mjs`.
