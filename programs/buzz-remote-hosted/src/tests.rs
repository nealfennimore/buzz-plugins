use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::process::{Command, Stdio};
use std::thread;

use secp256k1::schnorr;

use super::*;

/// The number 3.
const KEY: &str = concat!(
    "0000000000000000",
    "0000000000000000",
    "0000000000000000",
    "0000000000000003"
);
// The public key of test vector 0 of BIP 340.
const PUBKEY: &str = "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9";

/// Answers one request, and gives its head and its body.
fn serve(
    status: &'static str,
    answer: &'static str,
) -> (String, thread::JoinHandle<(String, String)>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(stream);
        let mut head = String::new();
        while !head.ends_with("\r\n\r\n") {
            reader.read_line(&mut head).unwrap();
        }
        let length = head
            .lines()
            .find_map(|line| {
                line.to_lowercase()
                    .strip_prefix("content-length: ")
                    .map(|n| n.parse().unwrap())
            })
            .unwrap();
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        let length = answer.len();
        write!(
            reader.get_mut(),
            "HTTP/1.1 {status}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{answer}"
        )
        .unwrap();
        (head, String::from_utf8(body).unwrap())
    });
    (base, server)
}

fn header<'a>(head: &'a str, name: &str) -> &'a str {
    head.lines()
        .find_map(|line| {
            line.split_once(": ")
                .filter(|(key, _)| key.eq_ignore_ascii_case(name))
        })
        .unwrap()
        .1
}

fn event(authorization: &str) -> Value {
    let raw = STANDARD
        .decode(authorization.strip_prefix("Nostr ").unwrap())
        .unwrap();
    serde_json::from_slice(&raw).unwrap()
}

fn client(base: &str) -> impl FnOnce() -> Result<Client, String> {
    let client = Client {
        url: base.into(),
        key: parse_key(KEY).unwrap(),
    };
    || Ok(client)
}

/// Verifies the ID and the signature of an event. The Nix check sets `NAK`,
/// and a separate Nostr program must then agree.
fn is_valid(event: &Value) -> bool {
    let fields = ["pubkey", "created_at", "kind", "tags", "content"].map(|name| &event[name]);
    let id = Sha256::digest(
        json!([0, fields[0], fields[1], fields[2], fields[3], fields[4]]).to_string(),
    );
    let bytes: Vec<u8> = (event["sig"].as_str().unwrap().as_bytes().chunks(2))
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect();
    let signature = schnorr::Signature::from_byte_array(bytes.try_into().unwrap());
    let key = parse_key(KEY).unwrap().x_only_public_key().0;
    let valid = event["id"] == hex(&id)
        && Secp256k1::verification_only()
            .verify_schnorr(&signature, &id, &key)
            .is_ok();
    if let Some(program) = std::env::var_os("NAK") {
        let mut nak = Command::new(program)
            .arg("verify")
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        nak.stdin
            .take()
            .unwrap()
            .write_all(event.to_string().as_bytes())
            .unwrap();
        assert_eq!(nak.wait().unwrap().success(), valid);
    }
    valid
}

#[test]
fn sends_the_signed_body() {
    let (base, server) = serve("200 OK", r#"{"ok":true,"n":1}"#);
    let input = r#"{"op":"view","body":{"name":"ledger","text":"ü \"x\""}}"#;
    let result = run(input.as_bytes(), client(&base)).unwrap();
    assert_eq!(result, json!({"ok": true, "n": 1}));

    let (head, body) = server.join().unwrap();
    assert!(head.starts_with("POST /hosted/view HTTP/1.1\r\n"));
    assert_eq!(header(&head, "content-type"), "application/json");
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap(),
        json!({"name": "ledger", "text": "ü \"x\""})
    );

    let mut event = event(header(&head, "authorization"));
    assert_eq!(event["kind"], 27235);
    assert_eq!(event["pubkey"], PUBKEY);
    let tags = event["tags"].as_array().unwrap();
    assert_eq!(tags[0], json!(["u", format!("{base}/hosted/view")]));
    assert_eq!(tags[1], json!(["method", "POST"]));
    assert_eq!(tags[2], json!(["payload", hex(&Sha256::digest(&body))]));
    assert!(is_valid(&event));
    event["created_at"] = json!(1);
    assert!(!is_valid(&event));
}

#[test]
fn equal_requests_have_different_events() {
    let key = parse_key(KEY).unwrap();
    let id = || {
        event(&authorization(&key, "https://host.example/hosted/view", b"{}", 1).unwrap())["id"]
            .clone()
    };
    assert_ne!(id(), id());
}

#[test]
fn refuses_a_bad_request_before_it_reads_the_key() {
    let error = |input: &str| run(input.as_bytes(), || panic!("read the key")).unwrap_err();
    assert_eq!(error("x"), "the request is not JSON");
    assert_eq!(error("{}"), "unknown op: none");
    assert_eq!(error(r#"{"op":"../x"}"#), "unknown op: ../x");
}

#[test]
fn an_absent_body_is_an_empty_object() {
    assert_eq!(
        parse_request(br#"{"op":"setups"}"#).unwrap(),
        ("setups".into(), "{}".into())
    );
}

#[test]
fn reports_a_connection_that_fails() {
    let error = run(br#"{"op":"setups"}"#, client("http://localhost:1")).unwrap_err();
    assert!(
        error.starts_with("request to http://localhost:1/hosted/setups failed: "),
        "{error}"
    );
    assert!(!error.contains("builder error"), "{error}");
    assert!(!error.contains(KEY));
}

#[test]
fn adds_the_status_of_a_refusal() {
    assert_eq!(
        answer("view", 200, r#"{"ok":true}"#).unwrap(),
        json!({"ok": true})
    );
    assert_eq!(
        answer("view", 200, r#"{"ok":false}"#).unwrap(),
        json!({"ok": false})
    );
    assert_eq!(
        answer("setups", 403, r#"{"ok":false,"error":"no"}"#).unwrap(),
        json!({"ok": false, "error": "no", "status": 403})
    );
    let gateway = json!({"ok": false, "status": 502, "error": "the service returned HTTP 502"});
    assert_eq!(answer("view", 502, "<html>").unwrap(), gateway);
    assert_eq!(
        answer("attention", 502, r#"{"error":"why"}"#).unwrap()["error"],
        "why"
    );
    assert!(answer("setups", 502, "<html>").is_err());
    assert!(answer("setups", 200, "[]").is_err());
}

#[test]
fn refuses_a_key_that_is_not_valid() {
    assert_eq!(public_key(&parse_key(KEY).unwrap()), PUBKEY);
    let zero = "0".repeat(64);
    for key in ["", "3", zero.as_str(), &"g".repeat(64), &"é".repeat(32)] {
        assert_eq!(parse_key(key).unwrap_err(), "the saved key is not valid");
    }
}

#[test]
fn accepts_only_the_address_of_a_service() {
    assert_eq!(
        service_url("https://host.example:8443/").unwrap(),
        "https://host.example:8443"
    );
    assert_eq!(
        service_url("https://host.example/api").unwrap(),
        "https://host.example/api"
    );
    for url in [
        "",
        "host.example",
        "http://host.example",
        "https://",
        "https://a@host.example",
        "https://host.example/?a",
        "https://host.example/#a",
    ] {
        assert!(service_url(url).is_err(), "{url}");
    }
}

#[test]
fn reads_the_settings_that_it_saved() {
    let saved = client("https://host.example")().unwrap().text();
    let read = Client::parse(&saved).unwrap();
    assert_eq!(
        (read.url.as_str(), public_key(&read.key).as_str()),
        ("https://host.example", PUBKEY)
    );
    for text in ["", "{}", r#"{"url":"https://host.example"}"#] {
        assert!(Client::parse(text).is_err(), "{text}");
    }
}
