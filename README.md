# Buzz plugins

Ten plugins for Buzz Desktop 1.0.5 (plugin API version 1).

The `gomodel` plugins need a [GoModel](https://github.com/ENTERPILOT/GoModel) gateway.

Some of these plugins need services that this repository does not contain and that are not public. The table states this for each plugin. Without its service, such a plugin shows only an error.

| Plugin | What it does | Service that it needs | Can you use it? |
|---|---|---|---|
| `gomodel-decisions` | Answers the decisions of Buzz with a decision model | A GoModel gateway with the endpoint `/v1/systemone` | Yes, with your own gateway |
| `gomodel-dictation` | Records speech and inserts the transcript into the draft | A GoModel gateway with the endpoint `/v1/audio/transcriptions` | Yes, with your own gateway |
| `gomodel-read-aloud` | Reads messages aloud, and reads new mentions of the operator automatically | A GoModel gateway with the endpoints `/v1/audio/speech` and `/v1/systemone` | Yes, with your own gateway |
| `hosted-agents` | Runs agents on a remote host as hosted agents | The hosted API | No, the API is not public |
| `attention` | Shows the attention queues of the hosted agents, and pauses or resumes an owner or an interest | The hosted API | No, the API is not public |
| `builds` | Shows the Nix builds that run on a builder | The hosted API, view `builds` | No, the API is not public |
| `deployments` | Shows the deployments of a deployment pipeline | The hosted API, view `deployments` | No, the API is not public |
| `gate` | Shows the pull requests in a merge gate | The hosted API, views `ledgers` and `gate` | No, the API is not public |
| `ledger` | Shows a task ledger, and sets the status of a task | The hosted API, views `ledgers` and `ledger` | No, the API is not public |
| `my-tasks` | Shows the ledger tasks that wait on you or that you own | The hosted API, views `ledgers` and `ledger` | No, the API is not public |

The seven plugins with "No" are here as examples. [The hosted API](#the-hosted-api) gives the contract if you want to write your own service.

## Install a plugin

Buzz has no storage for the settings of a plugin. The program `buzz-plugins` thus writes your settings into the plugin files before you install them. The program contains the plugins, so you need no copy of this repository.

1. [Install the programs](#the-programs).
2. Run `buzz-plugins --init`. It writes the file `~/.config/buzz-plugins/settings.json` with example values. On Windows, `~` is your user folder.
3. Change the values in the file. [Settings](#settings) explains each one.
4. Run the program with the names of the plugins that you want:

   ```sh
   buzz-plugins gomodel-decisions gomodel-dictation
   ```

5. In Buzz Desktop, open **Settings → Plugins → Manage plugins**.
6. Select **Add**, then **Browse** under **Add from folder**.
7. Select the folder of one plugin in `~/.config/buzz-plugins/plugins`.
8. Review the host access, then select **Install plugin**.

If you change a setting or install a new version of the program:

1. Run `buzz-plugins` again with the same plugin names.
2. In **Manage plugins**, select **Update** for each plugin.

If you change `namespace` or `agentTypeId`, the plugin gets a new ID. Buzz does not update such a plugin. Delete the plugin in Buzz, then add it again.

If a setting is absent, the program lists it and writes no file. It does not write into a plugin folder that has other content. `buzz-plugins --help` shows the options for a different settings file and a different folder.

If you install a plugin from `plugins/` of this repository, it shows the names of its missing settings. It then runs no command and sends no request.

Do not select a folder that is a symbolic link. Buzz refuses it. Buzz also records the real path of the folder, so do not select a folder in the Nix store.

### With Nix

```nix
inputs.buzz-plugins.lib.render {
  inherit pkgs;
  settings = { namespace = "example"; /* ... */ };
  plugins = [ "gomodel-decisions" ];
}
```

The result has one folder for each plugin. Copy it to a permanent folder before you install a plugin from it.

## The programs

GitHub Actions builds the programs for Windows, Linux and macOS:

- A release has one zip file for each system, and `SHA256SUMS`. To make a release, push a tag that starts with `v`.
- Each run of the workflow **Programs** keeps the zip files as artifacts. You must sign in to GitHub to download an artifact.

| Program | What it does |
|---|---|
| `buzz-plugins` | Writes your settings into the plugins |
| `buzz-remote-hosted` | Signs the requests to the hosted API |
| `buzz-gomodel-key` | Prints the gateway key for `gomodel-decisions` and `gomodel-read-aloud` |
| `buzz-gomodel-dictation-key` | Prints the gateway key for `gomodel-dictation` |
| `buzz-gomodel-speak` | Makes the speech for `gomodel-read-aloud` |

To install the programs:

1. Download the zip file for your system.
2. Extract the programs into a folder that is in `PATH`.

The programs have no code signature, so Windows or macOS can show a warning. Compare the SHA-256 of the zip file with `SHA256SUMS` before you permit them.

## Settings

A plugin needs only the settings that name it.

| Setting | Value | Plugins |
|---|---|---|
| `namespace` | The start of each plugin ID and of each `localStorage` key | All |
| `hostedCommand` | The name of the program that calls the hosted API | The seven plugins with the hosted API |
| `hostLabel` | The name of the remote host in messages | The seven plugins with the hosted API |
| `gatewayOrigin` | The HTTPS origin of the GoModel gateway, with no path | The three `gomodel` plugins |
| `decisionModel` | The name of the decision model on the gateway | `gomodel-decisions`, `gomodel-read-aloud` |
| `transcriptionModel` | The name of the transcription model on the gateway | `gomodel-dictation` |
| `gatewayKeyCommand` | The name of the program that prints the gateway key | `gomodel-decisions`, `gomodel-read-aloud` |
| `dictationKeyCommand` | The name of the program that prints the gateway key for dictation | `gomodel-dictation` |
| `speechCommand` | The name of the program that makes speech | `gomodel-read-aloud` |
| `speechModel` | The name of the speech model on the gateway | The program `buzz-gomodel-speak` |
| `voices` | An object with the voice of each author | The program `buzz-gomodel-speak` |
| `communityHost` | The host name of the relay that the hosted agents use | `hosted-agents` |
| `agentTypeId` | The ID of the agent type, and the end of the plugin ID | `hosted-agents` |
| `agentTypeTitle` | The title of the agent type | `hosted-agents` |
| `operatorPubkey` | Your Nostr public key, as 64 hex characters | `gomodel-read-aloud`, `my-tasks` |
| `operatorName` | Your name, as people write it in messages and in the ledger | `gomodel-read-aloud`, `my-tasks` |
| `decisionField` | The field of a ledger task that is `true` if the task needs a decision from you | `my-tasks` |
| `defaultRepository` | The repository that the page shows first | `ledger` |

In `voices`, the name `default` has the voice for all authors. To give an author a different voice, add the Nostr public key of the author as 64 lowercase hex characters:

```json
"voices": {
  "default": "voice-name",
  "<public key>": "other-voice"
}
```

A key of the gateway is not a setting. Do not put a key in the settings file.

## Commands on your computer

Buzz starts each command from `PATH`, with a limit of five seconds for a host command.

**Key command** (`gatewayKeyCommand`, `dictationKeyCommand`). It prints the gateway key and exits with code 0. If it prints nothing or fails, the plugin reports that it has no key. The dictation plugin also accepts a key in its settings card. It keeps that key in memory only.

**Speech command** (`speechCommand`). Its argument is the public key of the author, or an empty string. It reads the text from standard input. It writes a WAV file as base64 to standard output, with a maximum of 2 MiB before the encoding. The exit codes are:

| Code | Meaning |
|---|---|
| 0 | The audio is complete |
| 10 | The gateway key is missing or invalid |
| 11 | The gateway rejected the key |
| 12 | The speech request failed. The plugin splits the text and tries again |
| 13 | The request timed out |
| 14 | The audio is larger than 2 MiB |
| 15 | The gateway returned invalid audio |
| 16 | The command rejected the text |
| 17 | The settings of the speech command are missing or invalid |

### The programs for a GoModel gateway

`buzz-gomodel-key`, `buzz-gomodel-dictation-key` and `buzz-gomodel-speak` do these jobs. Each program has its own gateway key, so you can give each key access to only the models that it needs:

| Program | Models that its key needs |
|---|---|
| `buzz-gomodel-key` | `decisionModel` |
| `buzz-gomodel-dictation-key` | `transcriptionModel` |
| `buzz-gomodel-speak` | `speechModel` |

To set up the programs:

1. [Install the programs](#the-programs).
2. In `settings.json`, set `gatewayKeyCommand`, `dictationKeyCommand` and `speechCommand` to the names of the programs.
3. Set `gatewayOrigin`, `speechModel` and `voices`.
4. Enter the key of each program that you use. The terminal does not show the key:

   ```sh
   buzz-gomodel-key --set-key
   buzz-gomodel-dictation-key --set-key
   buzz-gomodel-speak --set-key
   ```

5. Run `buzz-plugins`, and install or update the plugins.

Windows keeps each key in the Credential Manager. Linux and macOS keep it in `~/.config/<program>/key`, which only you can read. To delete a key, run the program with `--remove-key`.

`buzz-gomodel-speak` reads `~/.config/buzz-plugins/settings.json` each time that it runs. It does not know a different file that you gave to `buzz-plugins --settings`.

To test the speech without Buzz, run `echo hello | buzz-gomodel-speak`. It prints the audio as base64, or the reason of the failure.

## The hosted API

The program in `hostedCommand` reads one JSON object from standard input: `{"op": "<operation>", "body": {}}`. It writes one JSON object to standard output. The object has `"ok": true`, or `"ok": false` with `error` and an optional HTTP `status`. The program must authenticate the operator to your service.

| Operation | Used by |
|---|---|
| `view` with `{"name": "<view>"}`, and `repo` for the views `gate` and `ledger` | `builds`, `deployments`, `gate`, `ledger`, `my-tasks` |
| `setups`, `provision`, `activate`, `profile`, `remove` | `hosted-agents` |
| `restart`, `attention` | `attention` |

The tests in `tests/` show the fields of each answer. `ledger` and `my-tasks` do not change a task through this API. They send a signed Nostr message from Buzz after you confirm it.

### The program `buzz-remote-hosted`

`programs/buzz-remote-hosted` is a program for `hostedCommand`. It signs each request with [NIP-98](https://github.com/nostr-protocol/nips/blob/master/98.md) and sends the `body` with `POST` to `<service>/hosted/<operation>`. Your service must check the signature, the address, the hash of the body, and the public key.

To set up the program:

1. [Install the programs](#the-programs).
2. Run `buzz-remote-hosted --setup https://service.example`, with the address of your service. The program prints the public key of the computer.
3. Permit that public key in your service.
4. Set `hostedCommand` to `buzz-remote-hosted`, run `buzz-plugins`, and install or update the plugins.

Each computer has its own key. Windows keeps the key in the Credential Manager. Linux and macOS keep it in `~/.config/buzz-remote-hosted/client.json`, which only you can read. To change the address, run `--setup` again. The key stays the same. To delete the key, run `buzz-remote-hosted --remove-key`.

## Notes for each plugin

- [Read aloud](docs/read-aloud.md)
- [Dictation](docs/dictation.md)

## Development

Run the tests. They build `buzz-plugins` with Cargo, or use the program that the variable `BUZZ_PLUGINS` names:

```sh
node --test tests/*.test.mjs
```

Run each check, with a secret scan:

```sh
nix flake check
```

### The privacy check

This repository must not contain text that identifies a person or an installation. A list of forbidden words in a public repository would itself reveal them. The check thus does the opposite: each word must be in `check/words.txt`. A name that is not public is a new word, and the check fails.

The check also refuses each key, UUID, network address, home folder, host name and email address that is not reserved for examples or listed in `check/allow.json`.

A workflow names each action by the full hash of a commit, with the version in a comment on the same line. The check permits the hash only for the actions in `check/allow.json`. In `Cargo.lock`, it checks the source of each package and the form of each line.

If the check reports a new word:

1. Read the word. Make sure that it is not the name of a person, a host, a company or a private project.
2. If it is private, remove it from your change.
3. If it is not private, add it to `check/words.txt`. Keep the list in order.

`node check/privacy.mjs --new-words` prints the new words. Read each one before you add it.

No command writes the list. A person adds each word, and the change of `check/words.txt` is part of the review. The reviewer must read each added line.

Before you publish commits, check each commit, its message and its author:

```sh
nix run .#check-history
```

It checks `HEAD`. To check a different branch, add `-- <branch>`.

The name of the author is permitted in one line of `LICENSE` and one line of this file. `check/allow.json` has the SHA-256 of each line, so the check fails if the line changes or if the name is in another place.

The author and the committer of each commit must be the one identity whose SHA-256 is `identity` in `check/allow.json`. Its name and address are not permitted in a commit message or, apart from the two lines above, in a file. If you publish your own copy with your own commits, change this value. The text of the hash is `name <address>`, with no line end.

The words of older commits and of messages are in `check/history-words.txt`.

If you have your own list of private terms, keep it outside this repository. Then add `--terms <file>` to either command.

## License

Author: Neal

The license is MIT. Read [LICENSE](LICENSE).
