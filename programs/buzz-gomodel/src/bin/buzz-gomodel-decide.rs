//! Answers the questions of the plugins `gomodel-decisions` and
//! `gomodel-read-aloud` with the decision model of the gateway.

use std::io;
use std::process::ExitCode;
use std::time::Duration;

use buzz_gomodel::gateway::{Code, Failure, Gateway, Program, json_object, read_input};
use serde_json::{Value, json};

const PROGRAM: Program = Program {
    name: "buzz-gomodel-decide",
    usage: "Usage: buzz-gomodel-decide
       buzz-gomodel-decide --check
       buzz-gomodel-decide --set-key
       buzz-gomodel-decide --remove-key
Without an option, the program reads a JSON object with \"state\" and
\"questions\" from standard input and prints the answer of the gateway. It reads
the settings gatewayOrigin and decisionModel from
~/.config/buzz-plugins/settings.json.
--check prints \"ready\" if the program has a key and its settings. It sends no
request.
--set-key reads the gateway key from the terminal or from standard input.",
    timeout: Duration::from_secs(30),
};

/// Buzz writes at most this number of bytes to a program.
const MAX_INPUT: usize = 1024 * 1024;
const MAX_ANSWER: usize = 1024 * 1024;

/// The request for the gateway, with no model.
fn parse(input: &[u8]) -> Result<Value, Failure> {
    let input: Value = serde_json::from_slice(input)
        .map_err(|error| (Code::Input, format!("the input is not JSON: {error}")))?;
    if !input["state"].is_string() || !input["questions"].is_object() {
        let reason = "the input must have \"state\" and \"questions\"";
        return Err((Code::Input, reason.into()));
    }
    Ok(json!({ "state": input["state"], "questions": input["questions"] }))
}

fn main() -> ExitCode {
    PROGRAM.main(|argument| {
        let check = argument == "--check";
        if !check && !argument.is_empty() {
            return Err((Code::Input, PROGRAM.usage.into()));
        }
        let mut request = if check {
            Value::Null
        } else {
            parse(&read_input(io::stdin().lock(), MAX_INPUT)?)?
        };
        let gateway = Gateway::load(&PROGRAM)?;
        let model = gateway.setting("decisionModel")?;
        if check {
            return Ok("ready\n".into());
        }
        // Only the settings select the model.
        request["model"] = model.into();
        let body = request.to_string().into();
        json_object(gateway.post("/v1/systemone", "application/json", body, MAX_ANSWER)?)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_input_does_not_select_the_model() {
        let input = br#"{"model": "other", "state": "text", "questions": {"one": {}}}"#;
        assert_eq!(
            parse(input).unwrap(),
            json!({"state": "text", "questions": {"one": {}}})
        );
        for input in [
            "",
            "{}",
            r#"{"state": "text"}"#,
            r#"{"state": 1, "questions": {}}"#,
        ] {
            let error = parse(input.as_bytes()).unwrap_err();
            assert_eq!(error.0, Code::Input);
        }
    }
}
