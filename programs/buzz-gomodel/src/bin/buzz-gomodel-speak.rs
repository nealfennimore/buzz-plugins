//! Makes the speech for the plugin `gomodel-read-aloud`.

use std::io;
use std::process::ExitCode;
use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use buzz_gomodel::gateway::{Code, Failure, Gateway, Program, is_wav, read_input};
use serde_json::{Value, json};

const PROGRAM: Program = Program {
    name: "buzz-gomodel-speak",
    usage: "Usage: buzz-gomodel-speak [<public key of the author>]
       buzz-gomodel-speak --check
       buzz-gomodel-speak --set-key
       buzz-gomodel-speak --remove-key
Without an option, the program reads a text of at most 200 characters from
standard input and prints a WAV file as base64. It reads the settings
gatewayOrigin, speechModel and voices from ~/.config/buzz-plugins/settings.json.
--check prints \"ready\" if the program has a key and its settings. It sends no
request.
--set-key reads the gateway key from the terminal or from standard input.",
    timeout: Duration::from_secs(20),
};

const MAX_CHARS: usize = 200;
const MAX_WAV: usize = 2 * 1024 * 1024;

fn check_text(bytes: Vec<u8>) -> Result<String, Failure> {
    String::from_utf8(bytes)
        .ok()
        .filter(|text| !text.trim().is_empty() && text.chars().count() <= MAX_CHARS)
        .ok_or_else(|| {
            let reason = format!("the text must have 1 to {MAX_CHARS} characters");
            (Code::Input, reason)
        })
}

/// The voice of an author. The voice `default` is for each author that has no
/// voice.
fn voice<'a>(settings: &'a Value, author: &str) -> Result<&'a str, Failure> {
    let voices = &settings["voices"];
    voices[author]
        .as_str()
        .or_else(|| voices["default"].as_str())
        .filter(|voice| !voice.is_empty())
        .ok_or_else(|| {
            let reason = "voices: no voice for \"default\"";
            (Code::Settings, reason.into())
        })
}

fn main() -> ExitCode {
    PROGRAM.main(|argument| {
        let check = argument == "--check";
        let text = if check {
            String::new()
        } else {
            check_text(read_input(io::stdin().lock(), MAX_CHARS * 4)?)?
        };
        let gateway = Gateway::load(&PROGRAM)?;
        let model = gateway.setting("speechModel")?;
        let voice = voice(&gateway.settings, argument)?;
        if check {
            return Ok("ready\n".into());
        }
        let body = json!({
            "model": model, "input": text, "voice": voice, "response_format": "wav",
        });
        let wav = gateway
            .post(
                "/v1/audio/speech",
                "application/json",
                body.to_string().into(),
                MAX_WAV,
            )
            // The plugin splits the text and tries again after this code. The
            // speech model can refuse a text that has too many phonemes.
            .map_err(|(code, reason)| match code {
                Code::Refused | Code::Input => (Code::Request, reason),
                _ => (code, reason),
            })?;
        if !is_wav(&wav) {
            return Err((Code::InvalidAnswer, "the answer is not a WAV file".into()));
        }
        Ok(STANDARD.encode(wav).into())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_has_a_limit() {
        let longest = "\u{1f600}".repeat(MAX_CHARS);
        assert_eq!(longest.len(), MAX_CHARS * 4);
        assert_eq!(check_text(longest.clone().into()), Ok(longest));
        for text in [&b""[..], b" \n", b"\xff", &[b'a'; MAX_CHARS + 1]] {
            assert_eq!(check_text(text.into()).unwrap_err().0, Code::Input);
        }
    }

    #[test]
    fn the_author_selects_the_voice() {
        let author = "a".repeat(64);
        let settings = json!({"voices": {"default": "one", author.as_str(): "two"}});
        for (name, expected) in [(author.as_str(), "two"), ("", "one"), ("Robin", "one")] {
            assert_eq!(voice(&settings, name), Ok(expected));
        }
        for settings in [json!({}), json!({"voices": {"default": ""}})] {
            assert_eq!(voice(&settings, "").unwrap_err().0, Code::Settings);
        }
    }
}
