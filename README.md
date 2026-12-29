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

Buzz installs the plugins directly from this repository. A plugin does not contain your settings. When it starts, it runs the program `buzz-plugins`, which reads them from a file on your computer.

1. Install Git. Buzz uses it to read the repository.
2. [Install the programs](#the-programs).
3. Run `buzz-plugins --init`. It writes the file `~/.config/buzz-plugins/settings.json` with example values. On Windows, `~` is your user folder.
4. Change the values in the file. [Settings](#settings) explains each one.
5. Run `buzz-plugins` with the names of the plugins that you want. It lists each setting that is absent or not correct:

   ```sh
   buzz-plugins gomodel-decisions gomodel-dictation
   ```

6. For the `gomodel` plugins, [enter the gateway keys](#the-programs-for-a-gomodel-gateway). For the other plugins, [set up `buzz-remote-hosted`](#the-program-buzz-remote-hosted).
7. In Buzz Desktop, open **Settings → Plugins → Manage plugins** and select **Add**.
8. Under **Git or GitHub repository**, enter the address of this repository. Enter `plugins` in **Folder**, then select **Find**.
9. Select a plugin, review the host access, then select **Install plugin**. Do this again for each plugin that you want.

If you change a setting, disable and enable the plugins that use it. The programs for the gateway read the settings each time that they run.

If the settings of a plugin are not correct, the plugin shows each problem. It then runs no other program and sends no request.

To install a new version, install the new programs first. Then select **Update** for each plugin in **Manage plugins**.

### Change from a version with `--out`

An older version of `buzz-plugins` wrote your settings into the plugin files. The plugin IDs of that version started with your `namespace`. The IDs now start with `buzz-plugins`, so Buzz sees different plugins.

1. Remove `hostedCommand`, `gatewayKeyCommand`, `dictationKeyCommand`, `speechCommand`, `agentTypeId` and `agentTypeTitle` from `settings.json`. Keep your `namespace`, because the names of the saved switches start with it.
2. Install the new programs.
3. Run `buzz-gomodel-key --remove-key` and `buzz-gomodel-dictation-key --remove-key` with the old programs, then delete these two programs.
4. Enter the keys of the new programs.
5. Delete each old plugin in Buzz, then install the plugins from this repository.
6. If you use `gomodel-decisions`, select GoModel again in the decision settings of Buzz.

The record of a hosted agent contains the ID of its plugin. Buzz cannot manage an agent from an old plugin until the record has the new plugin ID `buzz-plugins.hosted-agents` and the new type `hosted`. The agent continues to run.

## The programs

GitHub Actions builds the programs for Windows, Linux and macOS:

- A release has one zip file for each system, and `SHA256SUMS`. To make a release, push a tag that starts with `v`.
- Each run of the workflow **Programs** keeps the zip files as artifacts. You must sign in to GitHub to download an artifact.

| Program | What it does |
|---|---|
| `buzz-plugins` | Checks your settings, and gives them to the plugins |
| `buzz-remote-hosted` | Signs the requests to the hosted API |
| `buzz-gomodel-decide` | Asks the decision model for `gomodel-decisions` and `gomodel-read-aloud` |
| `buzz-gomodel-speak` | Makes the speech for `gomodel-read-aloud` |
| `buzz-gomodel-transcribe` | Makes the transcript for `gomodel-dictation` |

To install the programs:

1. Download the zip file for your system.
2. Extract the programs into a folder that is in `PATH`. A plugin finds a program only by its name.

The programs have no code signature, so Windows or macOS can show a warning. Compare the SHA-256 of the zip file with `SHA256SUMS` before you permit them.

## Settings

A plugin needs only the settings that name it.

| Setting | Value | Plugins |
|---|---|---|
| `namespace` | The start of each `localStorage` key. The default is `buzz-plugins` | `gomodel-dictation`, `gomodel-read-aloud` |
| `hostLabel` | The name of the remote host in messages | The seven plugins with the hosted API |
| `gatewayOrigin` | The HTTPS origin of the GoModel gateway, with no path | The three `gomodel` plugins |
| `decisionModel` | The name of the decision model on the gateway | `gomodel-decisions`, `gomodel-read-aloud` |
| `transcriptionModel` | The name of the transcription model on the gateway | `gomodel-dictation` |
| `speechModel` | The name of the speech model on the gateway | `gomodel-read-aloud` |
| `voices` | An object with the voice of each author | `gomodel-read-aloud` |
| `communityHost` | The host name of the relay that the hosted agents use | `hosted-agents` |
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

## The programs for a GoModel gateway

Buzz permits a plugin to send requests only to the addresses in its manifest. The address of your gateway is not in this repository, so the plugins send no request. They give the data to these programs, and the programs send it to `gatewayOrigin`. A plugin never gets a gateway key.

| Program | Standard input | Standard output | Time limit | Model that its key needs |
|---|---|---|---|---|
| `buzz-gomodel-decide` | A JSON object with `state` and `questions` | The JSON answer of `/v1/systemone` | 30 seconds | `decisionModel` |
| `buzz-gomodel-speak` | A text of 1 to 200 characters | A WAV file as base64 | 20 seconds | `speechModel` |
| `buzz-gomodel-transcribe` | A WAV file as base64 | The JSON answer of `/v1/audio/transcriptions` | 60 seconds | `transcriptionModel` |

The argument of `buzz-gomodel-speak` is the public key of the author. It selects the voice. Each program has its own gateway key, so you can give each key access to only one model.

To enter the keys:

1. Run the programs that you use. The terminal does not show the key:

   ```sh
   buzz-gomodel-decide --set-key
   buzz-gomodel-speak --set-key
   buzz-gomodel-transcribe --set-key
   ```

2. Run each program with `--check`. It prints `ready` if it has a key and its settings. It sends no request.

Windows keeps each key in the Credential Manager. Linux and macOS keep it in `~/.config/<program>/key`, which only you can read. To delete a key, run the program with `--remove-key`.

To test the speech without Buzz, run `echo hello | buzz-gomodel-speak`. It prints the audio as base64, or the reason of the failure.

The exit codes are:

| Code | Meaning |
|---|---|
| 0 | The answer is complete |
| 10 | The gateway key is missing or invalid |
| 11 | The gateway rejected the key |
| 12 | The request failed. The plugin `gomodel-read-aloud` splits the text and tries again |
| 13 | The request timed out |
| 14 | The answer is too large. The limit for a WAV file is 2 MiB |
| 15 | The gateway returned an invalid answer |
| 16 | The program rejected the input |
| 17 | The settings are missing or invalid |
| 18 | The gateway does not accept the request. `buzz-gomodel-speak` uses 12 for this failure |

## The hosted API

The seven plugins run the program `buzz-remote-hosted`. It reads one JSON object from standard input: `{"op": "<operation>", "body": {}}`. It writes one JSON object to standard output. The object has `"ok": true`, or `"ok": false` with `error` and an optional HTTP `status`. It authenticates the operator to your service.

| Operation | Used by |
|---|---|
| `view` with `{"name": "<view>"}`, and `repo` for the views `gate` and `ledger` | `builds`, `deployments`, `gate`, `ledger`, `my-tasks` |
| `setups`, `provision`, `activate`, `profile`, `remove` | `hosted-agents` |
| `restart`, `attention` | `attention` |

The tests in `tests/` show the fields of each answer. `ledger` and `my-tasks` do not change a task through this API. They send a signed Nostr message from Buzz after you confirm it.

### The program `buzz-remote-hosted`

The program signs each request with [NIP-98](https://github.com/nostr-protocol/nips/blob/master/98.md) and sends the `body` with `POST` to `<service>/hosted/<operation>`. Your service must check the signature, the address, the hash of the body, and the public key.

To set up the program:

1. [Install the programs](#the-programs).
2. Run `buzz-remote-hosted --setup https://service.example`, with the address of your service. The program prints the public key of the computer.
3. Permit that public key in your service.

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

The merge gate of the author made three of the first commits, and they have a different identity. They are public, so `commits` in `check/allow.json` lists their hashes. The check accepts the author, the committer and the message of these commits, but it reads their files as usual. Do not add a commit that is not public yet. Correct that commit instead.

The words of older commits and of messages are in `check/history-words.txt`.

If you have your own list of private terms, keep it outside this repository. Then add `--terms <file>` to either command.

## License

Author: Neal

The license is MIT. Read [LICENSE](LICENSE).
