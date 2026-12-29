//! The speech command of the plugin `gomodel-read-aloud`. It reads a text from
//! standard input, gets the speech from the gateway, and prints the WAV file as
//! base64. The key stays in this program.

use std::env;
use std::fs;
use std::io::{self, Read, Write};
use std::process::{self, ExitCode};
use std::thread;
use std::time::Duration;

use base64::{Engine, engine::general_purpose::STANDARD};
use buzz_gomodel::{config, key};
use reqwest::blocking::Client;
use reqwest::header::CONTENT_TYPE;
use reqwest::{StatusCode, Url, redirect};
use serde_json::{Value, json};

const PROGRAM: &str = "buzz-gomodel-speak";
const USAGE: &str = "Usage: buzz-gomodel-speak [<public key of the author>]
       buzz-gomodel-speak --set-key
       buzz-gomodel-speak --remove-key
Without an option, the program reads a text of at most 200 characters from
standard input and prints a WAV file as base64. It reads the settings
gatewayOrigin, speechModel and voices from ~/.config/buzz-plugins/settings.json.
--set-key reads the gateway key from the terminal or from standard input.";

const MAX_CHARS: usize = 200;
const MAX_WAV: usize = 2 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(20);

/// The exit codes. The plugin has a message for each one.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Code {
    Key = 10,
    Authorization = 11,
    /// The plugin splits the text and tries again.
    Request = 12,
    Deadline = 13,
    TooLarge = 14,
    InvalidWav = 15,
    Text = 16,
    Settings = 17,
}

/// The exit code, and the reason for a person who runs the program.
type Failure = (Code, String);

fn read_text(input: impl Read) -> Result<String, Failure> {
    let mut bytes = Vec::new();
    input
        .take(MAX_CHARS as u64 * 4 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| (Code::Request, format!("cannot read the text: {error}")))?;
    String::from_utf8(bytes)
        .ok()
        .filter(|text| !text.trim().is_empty() && text.chars().count() <= MAX_CHARS)
        .ok_or_else(|| {
            let reason = format!("the text must have 1 to {MAX_CHARS} characters");
            (Code::Text, reason)
        })
}

/// What the program needs from the settings file.
#[derive(Debug, PartialEq)]
struct Settings {
    url: Url,
    model: String,
    voice: String,
}

impl Settings {
    /// The author selects the voice. The voice `default` is for each author
    /// that has no voice.
    fn parse(text: &str, author: &str) -> Result<Self, String> {
        // Some editors on Windows write this mark at the start of a file.
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        let settings: Value =
            serde_json::from_str(text).map_err(|error| format!("not JSON: {error}"))?;
        // Without this check, the key could go over a connection with no
        // encryption.
        let url = settings["gatewayOrigin"]
            .as_str()
            .and_then(|origin| Url::parse(origin).ok())
            .filter(|url| url.scheme() == "https" && url.path() == "/")
            .and_then(|url| url.join("/v1/audio/speech").ok())
            .ok_or("gatewayOrigin: must be an HTTPS origin")?;
        let model = settings["speechModel"]
            .as_str()
            .ok_or("speechModel: no value")?;
        let voices = &settings["voices"];
        let default = voices["default"]
            .as_str()
            .ok_or("voices: no voice for \"default\"")?;
        Ok(Self {
            url,
            model: model.into(),
            voice: voices[author].as_str().unwrap_or(default).into(),
        })
    }

    fn load(author: &str) -> Result<Self, Failure> {
        let load = || {
            let path = config::folder("buzz-plugins")?.join("settings.json");
            fs::read_to_string(&path)
                .map_err(|error| error.to_string())
                .and_then(|text| Self::parse(&text, author))
                .map_err(|error| format!("{}: {error}", path.display()))
        };
        load().map_err(|error| (Code::Settings, error))
    }
}

fn request_wav(settings: &Settings, key: &str, text: &str) -> Result<Vec<u8>, Failure> {
    let failed = |error: &dyn std::error::Error| {
        let causes = std::iter::successors(Some(error), |cause| cause.source());
        let reason: Vec<String> = causes.map(ToString::to_string).collect();
        (Code::Request, reason.join(": "))
    };
    // An error here means that a provider is already installed.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let body = json!({
        "model": settings.model, "input": text, "voice": settings.voice, "response_format": "wav",
    });
    let response = Client::builder()
        .redirect(redirect::Policy::none())
        // The deadline of the program is the limit.
        .timeout(None)
        .build()
        .map_err(|error| failed(&error))?
        .post(settings.url.clone())
        .header(CONTENT_TYPE, "application/json")
        .bearer_auth(key)
        .body(body.to_string())
        .send()
        .map_err(|error| failed(&error))?;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            return Err((Code::Authorization, "the gateway rejected the key".into()));
        }
        status => return Err((Code::Request, format!("the gateway answered HTTP {status}"))),
    }
    let mut wav = Vec::new();
    response
        .take(MAX_WAV as u64 + 1)
        .read_to_end(&mut wav)
        .map_err(|error| failed(&error))?;
    if wav.len() > MAX_WAV {
        return Err((Code::TooLarge, "the audio is larger than 2 MiB".into()));
    }
    if wav.len() < 44 || !wav.starts_with(b"RIFF") || &wav[8..12] != b"WAVE" {
        return Err((Code::InvalidWav, "the answer is not a WAV file".into()));
    }
    Ok(wav)
}

fn speak(author: &str) -> Result<(), Failure> {
    let text = read_text(io::stdin().lock())?;
    let key = key::load(PROGRAM).map_err(|error| (Code::Key, error))?;
    let settings = Settings::load(author)?;
    let wav = request_wav(&settings, &key, &text)?;
    let mut output = io::stdout().lock();
    output
        .write_all(STANDARD.encode(wav).as_bytes())
        .and_then(|()| output.flush())
        .map_err(|error| (Code::Request, format!("cannot write the audio: {error}")))
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args_os()
        .skip(1)
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let author = match args[..] {
        [] => "",
        [author] if !author.starts_with('-') => author,
        _ => return key::print(key::manage(PROGRAM, &args, USAGE)),
    };
    // The deadline includes the time for standard input and standard output.
    thread::spawn(|| {
        thread::sleep(TIMEOUT);
        process::exit(Code::Deadline as i32);
    });
    match speak(author) {
        Ok(()) => ExitCode::SUCCESS,
        Err((code, reason)) => {
            // Nothing more can be done if this write fails.
            let _ = writeln!(io::stderr(), "{reason}");
            ExitCode::from(code as u8)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    use super::*;

    fn wav(size: usize) -> Vec<u8> {
        let mut wav = b"RIFF\0\0\0\0WAVE".to_vec();
        wav.resize(size, 0);
        wav
    }

    /// Sends one request to a server on this computer. Gives the result, and
    /// the request as the server read it.
    fn request(status: &str, reply: &[u8], length: usize) -> (Result<Vec<u8>, Code>, String) {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = server.local_addr().unwrap();
        let mut answer = format!(
            "HTTP/1.1 {status}\r\nLocation: /other\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n"
        )
        .into_bytes();
        answer.extend(reply);
        let server = thread::spawn(move || {
            let mut stream = BufReader::new(server.accept().unwrap().0);
            let mut seen = String::new();
            while !seen.ends_with("\r\n\r\n") {
                assert_ne!(stream.read_line(&mut seen).unwrap(), 0);
            }
            let size = seen
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(": ")?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.parse().unwrap())
                })
                .unwrap();
            let mut body = vec![0; size];
            stream.read_exact(&mut body).unwrap();
            // The client can stop before it reads the full answer.
            let _ = stream.get_mut().write_all(&answer);
            seen + &String::from_utf8(body).unwrap()
        });
        let mut url = Url::parse("http://localhost/v1/audio/speech").unwrap();
        url.set_ip_host(address.ip()).unwrap();
        url.set_port(Some(address.port())).unwrap();
        let settings = Settings {
            url,
            model: "speech-model".into(),
            voice: "one".into(),
        };
        let result = request_wav(&settings, "sample-key", " h\u{e9}llo \u{1f600}\n");
        (result.map_err(|(code, _)| code), server.join().unwrap())
    }

    #[test]
    fn sends_the_text_and_gives_the_audio() {
        let (result, seen) = request("200 OK", &wav(44), 44);
        assert_eq!(result, Ok(wav(44)));
        let (head, body) = seen.split_once("\r\n\r\n").unwrap();
        assert!(head.starts_with("POST /v1/audio/speech HTTP/1.1\r\n"));
        let head = head.to_lowercase();
        assert!(head.contains("\r\nauthorization: bearer sample-key"));
        assert!(head.contains("\r\ncontent-type: application/json"));
        assert_eq!(
            serde_json::from_str::<Value>(body).unwrap(),
            json!({
                "model": "speech-model",
                "input": " h\u{e9}llo \u{1f600}\n",
                "voice": "one",
                "response_format": "wav",
            })
        );
    }

    #[test]
    fn each_failure_has_its_code() {
        for (status, reply, code) in [
            ("401 Unauthorized", wav(44), Code::Authorization),
            ("403 Forbidden", wav(44), Code::Authorization),
            ("302 Found", wav(44), Code::Request),
            ("503 Service Unavailable", wav(44), Code::Request),
            ("200 OK", wav(MAX_WAV + 1), Code::TooLarge),
            ("200 OK", wav(43), Code::InvalidWav),
            ("200 OK", vec![b'x'; 44], Code::InvalidWav),
        ] {
            assert_eq!(
                request(status, &reply, reply.len()).0,
                Err(code),
                "{status}"
            );
        }
        // The connection ends before the audio is complete.
        assert_eq!(request("200 OK", &wav(44), 45).0, Err(Code::Request));
        assert_eq!(
            request("200 OK", &wav(MAX_WAV), MAX_WAV).0,
            Ok(wav(MAX_WAV))
        );
    }

    #[test]
    fn a_text_has_a_limit() {
        let longest = "\u{1f600}".repeat(MAX_CHARS);
        assert_eq!(read_text(longest.as_bytes()), Ok(longest.clone()));
        let long = longest + "a";
        for text in [&b""[..], b" \n", b"\xff", long.as_bytes()] {
            assert_eq!(read_text(text).unwrap_err().0, Code::Text);
        }
    }

    #[test]
    fn the_author_selects_the_voice() {
        let author = "a".repeat(64);
        let settings = json!({
            "gatewayOrigin": "https://gateway.example.org",
            "speechModel": "speech-model",
            "voices": {"default": "one", author.as_str(): "two"},
        });
        let text = format!("\u{feff}{settings}");
        for (name, voice) in [(author.as_str(), "two"), ("", "one"), ("Robin", "one")] {
            let settings = Settings::parse(&text, name).unwrap();
            assert_eq!(settings.voice, voice);
            assert_eq!(settings.model, "speech-model");
            assert_eq!(
                settings.url.as_str(),
                "https://gateway.example.org/v1/audio/speech"
            );
        }
        for name in ["gatewayOrigin", "speechModel", "voices"] {
            let mut absent = settings.clone();
            absent[name] = Value::Null;
            let error = Settings::parse(&absent.to_string(), "").unwrap_err();
            assert!(error.starts_with(name), "{error}");
        }
        for origin in [
            "http://gateway.example.org",
            "https://gateway.example.org/v1",
        ] {
            let mut wrong = settings.clone();
            wrong["gatewayOrigin"] = origin.into();
            assert!(Settings::parse(&wrong.to_string(), "").is_err());
        }
    }
}
