//! The host command of the plugins that use the hosted API. It reads
//! `{"op": "<operation>", "body": {}}` from standard input, signs the request
//! with NIP-98, sends it to your service, and prints the JSON answer.
//!
//! The key belongs to this computer only. `--setup <url>` makes it and saves
//! it with the address of the service. The service accepts a request after you
//! add the public key of the computer there.

#[cfg(unix)]
#[path = "../../common/config.rs"]
mod config;
#[path = "../../common/store.rs"]
mod store;

use std::io::{self, Read, Write};
use std::process::ExitCode;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::blocking;
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE};
use reqwest::{Url, redirect};
use secp256k1::{Keypair, Secp256k1, SecretKey};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

const USAGE: &str = "Usage: buzz-remote-hosted --setup <https URL of the service>
       buzz-remote-hosted --remove-key
Without an option, the program reads one request from standard input.";
const OPS: [&str; 8] = [
    "setups",
    "provision",
    "activate",
    "profile",
    "restart",
    "remove",
    "attention",
    "view",
];
/// The address of the service and the key of this computer, as JSON.
const SAVED: store::Place = store::Place {
    program: "buzz-remote-hosted",
    file: "client.json",
};
/// Buzz stops a host command after five seconds.
const TIMEOUT: Duration = Duration::from_secs(4);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// The input limit in the manifest of the plugin is 8192 bytes.
const MAX_INPUT: u64 = 64 * 1024;
/// Above the output limit in the manifest of the plugin, 1 MiB.
const MAX_ANSWER: u64 = 2 * 1024 * 1024;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn public_key(key: &Keypair) -> String {
    hex(&key.x_only_public_key().0.serialize())
}

fn new_key(secret: [u8; 32]) -> Option<Keypair> {
    let secret = SecretKey::from_byte_array(secret).ok()?;
    Some(Keypair::from_secret_key(
        &Secp256k1::signing_only(),
        &secret,
    ))
}

fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|error| format!("no random numbers: {error}"))?;
    Ok(bytes)
}

fn parse_key(text: &str) -> Result<Keypair, String> {
    let bytes: Option<Vec<u8>> = (text.len() == 64 && text.is_ascii())
        .then(|| {
            (0..64)
                .step_by(2)
                .map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok())
                .collect()
        })
        .flatten();
    bytes
        .and_then(|bytes| new_key(bytes.try_into().ok()?))
        .ok_or_else(|| "the saved key is not valid".into())
}

/// The value of the Authorization header: one signed NIP-98 event.
fn authorization(key: &Keypair, url: &str, body: &[u8], now: u64) -> Result<String, String> {
    // Without the nonce, two equal requests in one second have the same event
    // ID, and the service refuses the second one as a replay.
    let nonce: [u8; 16] = random()?;
    let tags = json!([
        ["u", url],
        ["method", "POST"],
        ["payload", hex(&Sha256::digest(body))],
        ["nonce", hex(&nonce)],
    ]);
    let pubkey = public_key(key);
    let id = Sha256::digest(json!([0, pubkey, now, 27235, tags, ""]).to_string());
    let signature = Secp256k1::signing_only().sign_schnorr_with_aux_rand(&id, key, &random()?);
    let event = json!({
        "id": hex(&id), "pubkey": pubkey, "created_at": now, "kind": 27235,
        "tags": tags, "content": "", "sig": hex(&signature.to_byte_array()),
    });
    Ok(format!("Nostr {}", STANDARD.encode(event.to_string())))
}

/// The operation and the exact body bytes of a request of the plugin.
fn parse_request(input: &[u8]) -> Result<(String, String), String> {
    let request: Value = serde_json::from_slice(input).map_err(|_| "the request is not JSON")?;
    let op = request["op"].as_str().unwrap_or("none");
    if !OPS.contains(&op) {
        return Err(format!("unknown op: {op}"));
    }
    let body = match &request["body"] {
        Value::Null => json!({}),
        body => body.clone(),
    };
    Ok((op.into(), body.to_string()))
}

/// The answer for the plugin. A refusal of the service gets its HTTP status, so
/// the plugin can tell a refusal from a request with no answer.
fn answer(op: &str, status: u16, text: &str) -> Result<Value, String> {
    let parsed: Option<Map<String, Value>> = serde_json::from_str(text).ok();
    if status == 502 && matches!(op, "attention" | "view") {
        let error = parsed
            .and_then(|mut object| object.remove("error"))
            .filter(|error| !matches!(error, Value::Null | Value::Bool(false)))
            .unwrap_or_else(|| "the service returned HTTP 502".into());
        return Ok(json!({"ok": false, "status": 502, "error": error}));
    }
    let mut object = parsed.ok_or_else(|| {
        let start: String = text.chars().take(500).collect();
        format!("the service answered HTTP {status} with no JSON object: {start}")
    })?;
    if object.get("ok") != Some(&Value::Bool(true)) && status >= 300 {
        object.insert("status".into(), status.into());
    }
    Ok(object.into())
}

/// The text of an error and of each cause. The first text of reqwest does not
/// give the reason, for example a refused connection.
fn reason(error: &dyn std::error::Error) -> String {
    let causes = std::iter::successors(Some(error), |cause| cause.source());
    causes
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(": ")
}

/// The settings of this computer.
struct Client {
    /// The address of the service, with no final slash. The service compares
    /// the signed address of a request with its own, as text.
    url: String,
    key: Keypair,
}

impl Client {
    fn parse(text: &str) -> Result<Self, String> {
        let saved: Value = serde_json::from_str(text).unwrap_or_default();
        Ok(Self {
            url: saved["url"]
                .as_str()
                .ok_or("the saved settings are not valid")?
                .into(),
            key: parse_key(saved["key"].as_str().unwrap_or_default())?,
        })
    }

    fn text(&self) -> String {
        json!({"url": self.url, "key": hex(&self.key.secret_bytes())}).to_string()
    }
}

/// The address of the service in the form that the program saves.
fn service_url(text: &str) -> Result<String, String> {
    Url::parse(text)
        .ok()
        .filter(|url| {
            url.scheme() == "https" && url.username().is_empty() && url.password().is_none()
        })
        .filter(|url| url.query().is_none() && url.fragment().is_none())
        .map(|_| text.trim_end_matches('/').into())
        .ok_or_else(|| format!("not an https URL of a service: {text}"))
}

fn run(input: &[u8], client: impl FnOnce() -> Result<Client, String>) -> Result<Value, String> {
    let (op, body) = parse_request(input)?;
    let client = client()?;
    let url = format!("{}/hosted/{op}", client.url);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "the clock of this computer is wrong")?
        .as_secs();
    let authorization = authorization(&client.key, &url, body.as_bytes(), now)?;
    let failed =
        |error: &dyn std::error::Error| format!("request to {url} failed: {}", reason(error));
    // An error here means that a provider is already installed.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let response = blocking::Client::builder()
        .redirect(redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(TIMEOUT)
        .build()
        .map_err(|error| failed(&error))?
        .post(&url)
        .header(AUTHORIZATION, authorization)
        .header(CONTENT_TYPE, "application/json")
        .body(body)
        .send()
        .map_err(|error| failed(&error))?;
    let status = response.status().as_u16();
    let mut text = String::new();
    response
        .take(MAX_ANSWER)
        .read_to_string(&mut text)
        .map_err(|error| failed(&error))?;
    answer(&op, status, &text)
}

/// Saves the address of the service, and gives the public key of this computer.
/// The key stays the same if the computer already has one.
fn setup(url: &str) -> Result<String, String> {
    let url = service_url(url)?;
    let key = match store::load(&SAVED)? {
        Some(saved) => Client::parse(&saved)?.key,
        // Almost each 32 bytes are a key. The chance of the error is below 2^-127.
        None => new_key(random()?).ok_or("cannot make a key. Try again")?,
    };
    store::save(&SAVED, &Client { url, key }.text())?;
    Ok(public_key(&key))
}

fn read_input() -> Result<Vec<u8>, String> {
    let mut input = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_INPUT)
        .read_to_end(&mut input)
        .map_err(|error| format!("cannot read the request: {error}"))?;
    Ok(input)
}

fn saved_client() -> Result<Client, String> {
    let saved = store::load(&SAVED)?;
    Client::parse(&saved.ok_or("this computer has no key. Run buzz-remote-hosted --setup")?)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = match args[..] {
        // The exit code of a request is always 0. Buzz drops the output of a
        // command that fails, and the plugin then cannot show the reason.
        [] => Ok(read_input()
            .and_then(|input| run(&input, saved_client))
            .unwrap_or_else(|error| json!({"ok": false, "error": error}))
            .to_string()),
        ["--setup", url] => setup(url).map(|key| format!("Public key of this computer: {key}")),
        ["--remove-key"] => {
            store::remove(&SAVED).map(|()| "The key of this computer is removed.".into())
        }
        _ => Err(USAGE.into()),
    };
    match result {
        Ok(text) if writeln!(io::stdout(), "{text}").is_ok() => ExitCode::SUCCESS,
        Ok(_) => ExitCode::FAILURE,
        Err(error) => {
            // Nothing more can be done if this write fails.
            let _ = writeln!(io::stderr(), "{error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests;
