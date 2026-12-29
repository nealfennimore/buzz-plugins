//! A program that sends one request to the gateway. The plugin that starts the
//! program sees neither the key nor the address.

use std::env;
use std::fs;
use std::io::{self, Read, Write};
use std::process::{self, ExitCode};
use std::thread;
use std::time::Duration;

use reqwest::blocking::Client;
use reqwest::header::CONTENT_TYPE;
use reqwest::{StatusCode, Url, redirect};
use serde_json::Value;

use crate::{config, key};

/// The exit codes. The plugins have a message for each one.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Code {
    Key = 10,
    Authorization = 11,
    Request = 12,
    Deadline = 13,
    TooLarge = 14,
    InvalidAnswer = 15,
    Input = 16,
    Settings = 17,
    /// The gateway does not accept this request. A repeat does not help.
    Refused = 18,
}

/// The exit code, and the reason for a person who runs the program.
pub type Failure = (Code, String);

pub struct Program {
    pub name: &'static str,
    pub usage: &'static str,
    /// The limit for the full run, with standard input and standard output.
    pub timeout: Duration,
}

impl Program {
    /// Changes the key, or does the job. The job gets the argument of the
    /// program, or an empty text. Its result goes to standard output.
    pub fn main(&self, job: impl FnOnce(&str) -> Result<Vec<u8>, Failure>) -> ExitCode {
        let args: Vec<String> = env::args_os()
            .skip(1)
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let argument = match args[..] {
            [] => "",
            ["--check"] => "--check",
            [argument] if !argument.starts_with('-') => argument,
            _ => return key::print(key::manage(self.name, &args, self.usage)),
        };
        let timeout = self.timeout;
        thread::spawn(move || {
            thread::sleep(timeout);
            process::exit(Code::Deadline as i32);
        });
        let result = job(argument).and_then(|output| {
            let mut stdout = io::stdout().lock();
            stdout
                .write_all(&output)
                .and_then(|()| stdout.flush())
                .map_err(|error| (Code::Request, format!("cannot write the answer: {error}")))
        });
        match result {
            Ok(()) => ExitCode::SUCCESS,
            Err((code, reason)) => {
                // Nothing more can be done if this write fails.
                let _ = writeln!(io::stderr(), "{reason}");
                ExitCode::from(code as u8)
            }
        }
    }
}

/// Reads standard input. A longer input is an error.
pub fn read_input(input: impl Read, limit: usize) -> Result<Vec<u8>, Failure> {
    let mut bytes = Vec::new();
    input
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| (Code::Input, format!("cannot read the input: {error}")))?;
    if bytes.len() > limit {
        return Err((Code::Input, "the input is too long".into()));
    }
    Ok(bytes)
}

/// The key of the program, and the settings of the user.
pub struct Gateway {
    key: String,
    origin: Url,
    pub settings: Value,
}

impl Gateway {
    pub fn load(program: &Program) -> Result<Self, Failure> {
        let key = key::load(program.name).map_err(|error| (Code::Key, error))?;
        let load = || {
            let path = config::folder("buzz-plugins")?.join("settings.json");
            fs::read_to_string(&path)
                .map_err(|error| error.to_string())
                .and_then(|text| Self::parse(key, &text))
                .map_err(|error| format!("{}: {error}", path.display()))
        };
        load().map_err(|error| (Code::Settings, error))
    }

    fn parse(key: String, text: &str) -> Result<Self, String> {
        // Some editors on Windows write this mark at the start of a file.
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        let settings: Value =
            serde_json::from_str(text).map_err(|error| format!("not JSON: {error}"))?;
        // Without this check, the key could go over a connection with no
        // encryption.
        let origin = settings["gatewayOrigin"]
            .as_str()
            .and_then(|origin| Url::parse(origin).ok())
            .filter(|url| url.scheme() == "https" && url.path() == "/")
            .ok_or("gatewayOrigin: must be an HTTPS origin")?;
        Ok(Self {
            key,
            origin,
            settings,
        })
    }

    /// The value of a setting with a text.
    pub fn setting(&self, name: &str) -> Result<&str, Failure> {
        self.settings[name]
            .as_str()
            .filter(|value| !value.is_empty())
            .ok_or_else(|| (Code::Settings, format!("{name}: no value")))
    }

    /// Sends one request, and gives the body of a good answer.
    pub fn post(
        &self,
        path: &str,
        content_type: &str,
        body: Vec<u8>,
        limit: usize,
    ) -> Result<Vec<u8>, Failure> {
        let failed = |error: &dyn std::error::Error| {
            let causes = std::iter::successors(Some(error), |cause| cause.source());
            let reason: Vec<String> = causes.map(ToString::to_string).collect();
            (Code::Request, reason.join(": "))
        };
        // An error here means that a provider is already installed.
        let _ = rustls::crypto::ring::default_provider().install_default();
        let mut url = self.origin.clone();
        url.set_path(path);
        let response = Client::builder()
            .redirect(redirect::Policy::none())
            // A plugin decides if it tries again.
            .retry(reqwest::retry::never())
            // The deadline of the program is the limit.
            .timeout(None)
            .build()
            .map_err(|error| failed(&error))?
            .post(url)
            .header(CONTENT_TYPE, content_type)
            .bearer_auth(&self.key)
            .body(body)
            .send()
            .map_err(|error| failed(&error))?;
        let status = response.status();
        let code = match status {
            StatusCode::OK => None,
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Some(Code::Authorization),
            StatusCode::REQUEST_TIMEOUT | StatusCode::GATEWAY_TIMEOUT => Some(Code::Deadline),
            StatusCode::PAYLOAD_TOO_LARGE => Some(Code::Input),
            StatusCode::BAD_REQUEST | StatusCode::NOT_FOUND | StatusCode::UNPROCESSABLE_ENTITY => {
                Some(Code::Refused)
            }
            _ => Some(Code::Request),
        };
        if let Some(code) = code {
            return Err((code, format!("the gateway answered HTTP {status}")));
        }
        let mut answer = Vec::new();
        response
            .take(limit as u64 + 1)
            .read_to_end(&mut answer)
            .map_err(|error| failed(&error))?;
        if answer.len() > limit {
            return Err((Code::TooLarge, "the answer is too large".into()));
        }
        Ok(answer)
    }
}

/// True for the start of a WAV file.
pub fn is_wav(bytes: &[u8]) -> bool {
    bytes.len() >= 44 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WAVE"
}

/// An answer that must be a JSON object.
pub fn json_object(answer: Vec<u8>) -> Result<Vec<u8>, Failure> {
    match serde_json::from_slice(&answer) {
        Ok(Value::Object(_)) => Ok(answer),
        _ => Err((
            Code::InvalidAnswer,
            "the answer is not a JSON object".into(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    use super::*;

    const LIMIT: usize = 100_000;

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
        let mut origin = Url::parse("http://localhost").unwrap();
        origin.set_ip_host(address.ip()).unwrap();
        origin.set_port(Some(address.port())).unwrap();
        let gateway = Gateway {
            key: "sample-key".into(),
            origin,
            settings: Value::Null,
        };
        let body = " h\u{e9}llo \u{1f600}\n".into();
        let result = gateway.post("/v1/example", "text/plain", body, LIMIT);
        (result.map_err(|(code, _)| code), server.join().unwrap())
    }

    #[test]
    fn sends_the_body_and_gives_the_answer() {
        let (result, seen) = request("200 OK", b"answer", 6);
        assert_eq!(result, Ok(b"answer".to_vec()));
        let (head, body) = seen.split_once("\r\n\r\n").unwrap();
        assert!(head.starts_with("POST /v1/example HTTP/1.1\r\n"));
        let head = head.to_lowercase();
        assert!(head.contains("\r\nauthorization: bearer sample-key"));
        assert!(head.contains("\r\ncontent-type: text/plain"));
        assert_eq!(body, " h\u{e9}llo \u{1f600}\n");
    }

    #[test]
    fn each_failure_has_its_code() {
        for (status, code) in [
            ("401 Unauthorized", Code::Authorization),
            ("403 Forbidden", Code::Authorization),
            ("302 Found", Code::Request),
            ("400 Bad Request", Code::Refused),
            ("404 Not Found", Code::Refused),
            ("422 Unprocessable Entity", Code::Refused),
            ("413 Payload Too Large", Code::Input),
            ("503 Service Unavailable", Code::Request),
            ("504 Gateway Timeout", Code::Deadline),
        ] {
            assert_eq!(request(status, b"answer", 6).0, Err(code), "{status}");
        }
        // The connection ends before the answer is complete.
        assert_eq!(request("200 OK", b"answer", 7).0, Err(Code::Request));
        let longest = vec![b'x'; LIMIT];
        assert_eq!(request("200 OK", &longest, LIMIT).0, Ok(longest));
        let long = vec![b'x'; LIMIT + 1];
        assert_eq!(request("200 OK", &long, LIMIT + 1).0, Err(Code::TooLarge));
    }

    #[test]
    fn the_address_has_encryption() {
        let parse = |text: &str| Gateway::parse("sample-key".into(), text);
        let good = r#"{"gatewayOrigin": "https://gateway.example.org", "speechModel": ""}"#;
        let gateway = parse(&format!("\u{feff}{good}")).ok().unwrap();
        assert_eq!(
            gateway.setting("gatewayOrigin").unwrap(),
            "https://gateway.example.org"
        );
        for name in ["speechModel", "decisionModel"] {
            assert_eq!(gateway.setting(name).unwrap_err().0, Code::Settings);
        }
        for text in [
            "",
            "{}",
            r#"{"gatewayOrigin": "http://gateway.example.org"}"#,
            r#"{"gatewayOrigin": "https://gateway.example.org/v1"}"#,
        ] {
            assert!(parse(text).is_err(), "{text}");
        }
    }

    #[test]
    fn an_input_has_a_limit() {
        assert_eq!(read_input(&b"four"[..], 4).unwrap(), b"four");
        assert_eq!(read_input(&b"fives"[..], 4).unwrap_err().0, Code::Input);
    }

    #[test]
    fn an_answer_is_a_json_object() {
        assert!(json_object(b"{}".to_vec()).is_ok());
        for text in ["", "[]", "<html>"] {
            let error = json_object(text.into()).unwrap_err();
            assert_eq!(error.0, Code::InvalidAnswer);
        }
    }
}
