//! Makes the transcript of a recording for the plugin `gomodel-dictation`.

use std::io;
use std::process::ExitCode;
use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use buzz_gomodel::gateway::{Code, Failure, Gateway, Program, is_wav, json_object, read_input};

const PROGRAM: Program = Program {
    name: "buzz-gomodel-transcribe",
    usage: "Usage: buzz-gomodel-transcribe
       buzz-gomodel-transcribe --check
       buzz-gomodel-transcribe --set-key
       buzz-gomodel-transcribe --remove-key
Without an option, the program reads a WAV file as base64 from standard input
and prints the answer of the gateway, a JSON object with \"text\". It reads the
settings gatewayOrigin and transcriptionModel from
~/.config/buzz-plugins/settings.json.
--check prints \"ready\" if the program has a key and its settings. It sends no
request.
--set-key reads the gateway key from the terminal or from standard input.",
    timeout: Duration::from_secs(60),
};

/// Buzz writes at most this number of bytes to a program.
const MAX_INPUT: usize = 1024 * 1024;
const MAX_ANSWER: usize = 1024 * 1024;

fn read_wav(input: &[u8]) -> Result<Vec<u8>, Failure> {
    STANDARD
        .decode(input.trim_ascii())
        .ok()
        .filter(|wav| is_wav(wav))
        .ok_or_else(|| (Code::Input, "the input is not a WAV file as base64".into()))
}

/// The form for the gateway: its content type and its body.
fn form(model: &str, wav: &[u8]) -> (String, Vec<u8>) {
    // The boundary must not be in the recording.
    let mut boundary = String::from("buzz-gomodel");
    while wav
        .windows(boundary.len())
        .any(|part| part == boundary.as_bytes())
    {
        boundary.push('x');
    }
    let mut body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{model}\r\n\
         --{boundary}\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\njson\r\n\
         --{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"dictation.wav\"\r\n\
         Content-Type: audio/wav\r\n\r\n"
    )
    .into_bytes();
    body.extend(wav);
    body.extend(format!("\r\n--{boundary}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={boundary}"), body)
}

fn main() -> ExitCode {
    PROGRAM.main(|argument| {
        let check = argument == "--check";
        if !check && !argument.is_empty() {
            return Err((Code::Input, PROGRAM.usage.into()));
        }
        let wav = if check {
            Vec::new()
        } else {
            read_wav(&read_input(io::stdin().lock(), MAX_INPUT)?)?
        };
        let gateway = Gateway::load(&PROGRAM)?;
        let model = gateway.setting("transcriptionModel")?;
        if check {
            return Ok("ready\n".into());
        }
        let (content_type, body) = form(model, &wav);
        json_object(gateway.post("/v1/audio/transcriptions", &content_type, body, MAX_ANSWER)?)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(end: &[u8]) -> Vec<u8> {
        let mut wav = b"RIFF\0\0\0\0WAVE".to_vec();
        wav.resize(44, 0);
        wav.extend(end);
        wav
    }

    #[test]
    fn reads_only_a_recording() {
        let text = STANDARD.encode(wav(b"\xff")) + "\n";
        assert_eq!(read_wav(text.as_bytes()), Ok(wav(b"\xff")));
        for text in ["", "RIFF", &STANDARD.encode("text")] {
            assert_eq!(read_wav(text.as_bytes()).unwrap_err().0, Code::Input);
        }
    }

    #[test]
    fn the_form_has_the_bytes_of_the_recording() {
        let wav = wav(b"\xff\r\n--buzz-gomodel--\r\n");
        let (content_type, body) = form("one", &wav);
        assert_eq!(content_type, "multipart/form-data; boundary=buzz-gomodelx");
        let mut expected = b"--buzz-gomodelx\r\n\
            Content-Disposition: form-data; name=\"model\"\r\n\r\none\r\n\
            --buzz-gomodelx\r\n\
            Content-Disposition: form-data; name=\"response_format\"\r\n\r\njson\r\n\
            --buzz-gomodelx\r\n\
            Content-Disposition: form-data; name=\"file\"; filename=\"dictation.wav\"\r\n\
            Content-Type: audio/wav\r\n\r\n"
            .to_vec();
        expected.extend(&wav);
        expected.extend(b"\r\n--buzz-gomodelx--\r\n");
        assert_eq!(body, expected);
    }
}
