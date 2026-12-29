# GoModel dictation

Buzz Desktop sends audio to GoModel as you speak. The plugin shows interim text above the draft and inserts each final transcript at the caret. The microphone stays active for up to five minutes. The plugin keeps the audio in memory and creates no media files or attachments.

## Set up

1. Render and install the plugin as the [README](../README.md#install-a-plugin) shows.
2. If you use a key command, put it on the `PATH` of Buzz Desktop. This repository has [a program for it](../README.md#the-programs-for-a-gomodel-gateway).
3. Restart Buzz Desktop.
4. Open **GoModel dictation** in Settings.
5. If you use a key command, check that Settings shows **Managed key available**.

## Use a manual key

1. Open **GoModel dictation** in Settings.
2. Enter a GoModel key with access to the model in `transcriptionModel`.
3. Select **Use key**.

A manual key takes precedence for the current plugin session. **Clear manual key** restores the managed key if one is available.

## Dictate a message

1. Select the **Dictate with GoModel** waveform icon in the composer.
2. If Buzz asks for microphone access, allow it.
3. Speak.
4. Select **Stop and transcribe**.
5. Wait for the last segment to appear.
6. Review the draft and its mentions.
7. Edit the draft as necessary.
8. Send the message.

The icons appear at the end of the plugin tools, just before **Formatting** in Buzz Desktop 1.0.5. **Cancel dictation** stops capture and discards pending results. Text already in the draft stays there.

The plugin requests an interim transcript about every two seconds during a segment. If a request is still active, the plugin skips that update. The spinner identifies an active request. A pause, the 20-second segment limit, or **Stop and transcribe** ends the segment. The preview clears when the final transcript appears in the draft.

The plugin estimates room noise from the quieter parts of recent audio. It can raise the silence threshold to 6 dB above that estimate when it detects a clear level difference between speech and background. The defaults are a 700 ms pause and a minimum threshold of −36 dBFS. **GoModel dictation** in Settings provides both controls.

The words `at <name>` and `@<name>` become a mention when exactly one channel member's display name starts with that word. The match ignores case. An unknown or ambiguous name stays as text. Ordinary phrases such as “look at Ash's PR” can also produce a mention.
