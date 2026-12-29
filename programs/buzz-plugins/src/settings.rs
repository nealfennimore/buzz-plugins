//! The settings of one installation, and the settings that each plugin needs.

use regex::Regex;
use serde_json::{Map, Value};

/// A plugin, and the settings that the plugin or one of its programs needs.
pub struct Plugin {
    pub name: &'static str,
    settings: &'static [&'static str],
}

const HOST: &[&str] = &["hostLabel"];

pub const PLUGINS: [Plugin; 10] = [
    Plugin {
        name: "attention",
        settings: HOST,
    },
    Plugin {
        name: "builds",
        settings: HOST,
    },
    Plugin {
        name: "deployments",
        settings: HOST,
    },
    Plugin {
        name: "gate",
        settings: HOST,
    },
    Plugin {
        name: "gomodel-decisions",
        settings: &["gatewayOrigin", "decisionModel"],
    },
    Plugin {
        name: "gomodel-dictation",
        settings: &["namespace", "gatewayOrigin", "transcriptionModel"],
    },
    Plugin {
        name: "gomodel-read-aloud",
        settings: &[
            "namespace",
            "gatewayOrigin",
            "decisionModel",
            "speechModel",
            "voices",
            "operatorPubkey",
            "operatorName",
        ],
    },
    Plugin {
        name: "hosted-agents",
        settings: &["hostLabel", "communityHost"],
    },
    Plugin {
        name: "ledger",
        settings: &["hostLabel", "defaultRepository"],
    },
    Plugin {
        name: "my-tasks",
        settings: &[
            "hostLabel",
            "operatorPubkey",
            "operatorName",
            "decisionField",
        ],
    },
];

/// The settings file of the example installation.
pub const EXAMPLE: &str = include_str!("../../../settings.example.json");

/// A setting that can be absent, and its value in that case.
const DEFAULT: (&str, &str) = ("namespace", "buzz-plugins");

const VOICES: &str = "voices";
const VOICES_WORDS: &str = "an object with a voice for \"default\", and with a voice for each public key of 64 lowercase hex characters";

type Form = (&'static str, &'static str);
const TEXT: Form = (r"[^\p{C}]{1,60}", "text of 1 to 60 characters on one line");
const MODEL: Form = (r"[A-Za-z0-9._:/-]{1,120}", "a model name");

/// The form of each setting with a text. `voices` is an object.
const FORMS: [(&str, Form); 11] = [
    (
        "namespace",
        (
            r"[a-z][a-z0-9]*([.-][a-z0-9]+)*",
            "lowercase letters, digits, dots and hyphens",
        ),
    ),
    ("hostLabel", TEXT),
    (
        "gatewayOrigin",
        (
            r"https://[a-z0-9.-]+(:[0-9]+)?",
            "an HTTPS origin with no path and no final slash",
        ),
    ),
    ("decisionModel", MODEL),
    ("transcriptionModel", MODEL),
    ("speechModel", MODEL),
    (
        "communityHost",
        (
            r"[a-z0-9.-]+(:[0-9]+)?",
            "a host name, with a port if necessary",
        ),
    ),
    (
        "operatorPubkey",
        (
            r"[0-9a-f]{64}",
            "a public key of 64 lowercase hex characters",
        ),
    ),
    ("operatorName", TEXT),
    (
        "decisionField",
        (r"[A-Za-z_][A-Za-z0-9_]*", "a JSON field name"),
    ),
    (
        "defaultRepository",
        (
            r"[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}",
            "a repository identifier",
        ),
    ),
];

fn matches(form: &str, value: &str) -> bool {
    Regex::new(&format!(r"\A(?:{form})\z"))
        .unwrap()
        .is_match(value)
}

/// True for an object with a voice in `default`, and with a voice for each
/// public key.
fn is_voices(value: &Value) -> bool {
    value.as_object().is_some_and(|voices| {
        voices.contains_key("default")
            && voices.iter().all(|(author, voice)| {
                (author == "default" || matches("[0-9a-f]{64}", author))
                    && voice
                        .as_str()
                        .is_some_and(|voice| matches(r"[A-Za-z0-9._:/+-]{1,120}", voice))
            })
    })
}

/// The settings in the text of a settings file.
pub fn parse(text: &str) -> Result<Map<String, Value>, String> {
    // Some editors on Windows write this mark at the start of a file.
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    serde_json::from_str(text)
        .map_err(|error| format!("the settings are not a JSON object: {error}"))
}

/// The value of a setting, or the problem with it.
fn value(settings: &Map<String, Value>, name: &str) -> Result<Value, String> {
    let value = match settings.get(name) {
        None if name == DEFAULT.0 => return Ok(DEFAULT.1.into()),
        None => return Err(format!("{name}: no value")),
        Some(Value::String(value)) if value.is_empty() => {
            return Err(format!("{name}: no value"));
        }
        Some(value) => value,
    };
    let (valid, words) = if name == VOICES {
        (is_voices(value), VOICES_WORDS)
    } else {
        let (_, (form, words)) = FORMS.iter().find(|(known, _)| *known == name).unwrap();
        (
            value.as_str().is_some_and(|text| matches(form, text)),
            *words,
        )
    };
    if valid {
        Ok(value.clone())
    } else {
        Err(format!("{name}: must be {words}"))
    }
}

impl Plugin {
    pub fn find(name: &str) -> Result<&'static Self, String> {
        PLUGINS
            .iter()
            .find(|plugin| plugin.name == name)
            .ok_or_else(|| format!("{name}: not a plugin"))
    }

    /// The settings that the plugin needs, or each problem with them.
    pub fn settings(
        &self,
        settings: &Map<String, Value>,
    ) -> Result<Map<String, Value>, Vec<String>> {
        let mut found = Map::new();
        let mut problems = Vec::new();
        for name in self.settings {
            match value(settings, name) {
                Ok(value) => {
                    found.insert((*name).into(), value);
                }
                Err(problem) => problems.push(problem),
            }
        }
        if problems.is_empty() {
            Ok(found)
        } else {
            Err(problems)
        }
    }
}

/// Each problem with the settings of these plugins, and each name that is not
/// a setting.
pub fn problems(settings: &Map<String, Value>, plugins: &[&Plugin]) -> Vec<String> {
    let mut problems: Vec<String> = settings
        .keys()
        .filter(|name| *name != VOICES && !FORMS.iter().any(|(known, _)| known == name))
        .map(|name| format!("{name}: not a setting"))
        .collect();
    for name in FORMS.iter().map(|(name, _)| *name).chain([VOICES]) {
        let users: Vec<&str> = plugins
            .iter()
            .filter(|plugin| plugin.settings.contains(&name))
            .map(|plugin| plugin.name)
            .collect();
        if !users.is_empty()
            && let Err(problem) = value(settings, name)
        {
            problems.push(format!("{problem}. Needed by: {}", users.join(", ")));
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::*;

    fn example() -> Map<String, Value> {
        parse(EXAMPLE).unwrap()
    }

    fn with(name: &str, value: impl Into<Value>) -> Map<String, Value> {
        let mut settings = example();
        settings.insert(name.into(), value.into());
        settings
    }

    fn all() -> Vec<&'static Plugin> {
        PLUGINS.iter().collect()
    }

    #[test]
    fn knows_each_plugin_of_the_repository() {
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../plugins");
        let mut names: Vec<String> = std::fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, PLUGINS.map(|plugin| plugin.name));
    }

    #[test]
    fn each_setting_is_used_and_is_in_the_example() {
        let known: BTreeSet<&str> = FORMS
            .iter()
            .map(|(name, _)| *name)
            .chain([VOICES])
            .collect();
        let used: BTreeSet<&str> = PLUGINS
            .iter()
            .flat_map(|plugin| plugin.settings.iter().copied())
            .collect();
        assert_eq!(used, known);
        let example = example();
        assert_eq!(
            example.keys().map(String::as_str).collect::<BTreeSet<_>>(),
            known
        );
        assert!(problems(&example, &all()).is_empty());
    }

    #[test]
    fn a_plugin_gets_only_its_own_settings() {
        for plugin in &PLUGINS {
            let found = plugin.settings(&example()).unwrap();
            assert_eq!(found.keys().collect::<Vec<_>>(), plugin.settings);
            for (name, value) in found {
                assert_eq!(value, example()[&name]);
            }
        }
    }

    #[test]
    fn names_each_setting_that_is_absent() {
        for plugin in &PLUGINS {
            for name in plugin.settings.iter().filter(|name| **name != DEFAULT.0) {
                let mut absent = example();
                absent.shift_remove(*name);
                for settings in [absent, with(name, "")] {
                    let problem = format!("{name}: no value");
                    assert_eq!(plugin.settings(&settings).unwrap_err(), [problem.as_str()]);
                    assert_eq!(
                        problems(&settings, &[plugin]),
                        [format!("{problem}. Needed by: {}", plugin.name)]
                    );
                }
            }
        }
        let error = Plugin::find("ledger")
            .unwrap()
            .settings(&Map::new())
            .unwrap_err();
        assert_eq!(
            error,
            ["hostLabel: no value", "defaultRepository: no value"]
        );
    }

    #[test]
    fn the_namespace_has_a_default() {
        let mut settings = example();
        settings.shift_remove("namespace");
        assert!(problems(&settings, &all()).is_empty());
        let found = Plugin::find("gomodel-dictation")
            .unwrap()
            .settings(&settings)
            .unwrap();
        assert_eq!(found["namespace"], "buzz-plugins");
    }

    #[test]
    fn a_problem_of_a_different_plugin_does_not_stop_a_plugin() {
        let mut settings = with("operatorPubkey", "npub1");
        settings.insert("apiKey".into(), "x".into());
        let gate = Plugin::find("gate").unwrap();
        assert!(gate.settings(&settings).is_ok());
        assert_eq!(problems(&settings, &[gate]), ["apiKey: not a setting"]);
        assert_eq!(problems(&settings, &all()).len(), 2);
    }

    #[test]
    fn refuses_a_wrong_form() {
        for (name, value) in [
            ("namespace", "Example"),
            ("namespace", "example\n"),
            ("hostLabel", "two\nlines"),
            ("hostLabel", "a\u{202e}b"),
            ("gatewayOrigin", "https://gateway.example.org/v1"),
            ("gatewayOrigin", "http://gateway.example.org"),
            ("speechModel", "two words"),
            ("operatorPubkey", "npub1"),
            ("communityHost", "wss://relay.example"),
        ] {
            let found = problems(&with(name, value), &all());
            assert_eq!(found.len(), 1);
            assert!(
                found[0].starts_with(&format!("{name}: must be ")),
                "{value:?}: {found:?}"
            );
        }
        assert!(problems(&with("hostLabel", 1), &all())[0].contains("must be"));
    }

    #[test]
    fn a_voice_has_an_author() {
        let author = "a".repeat(64);
        let voices = serde_json::json!({"default": "one", author.as_str(): "two"});
        assert!(problems(&with("voices", voices), &all()).is_empty());
        for voices in [
            serde_json::json!("one"),
            serde_json::json!({}),
            serde_json::json!({ author.as_str(): "two" }),
            serde_json::json!({"default": ""}),
            serde_json::json!({"default": 1}),
            serde_json::json!({"default": "one", "Robin": "two"}),
            serde_json::json!({"default": "one", author.to_uppercase(): "two"}),
        ] {
            let found = problems(&with("voices", voices), &all());
            assert!(found[0].starts_with("voices: must be "), "{found:?}");
        }
    }

    #[test]
    fn reads_only_a_json_object() {
        assert!(parse("[]").unwrap_err().contains("not a JSON object"));
        assert!(parse(&format!("\u{feff}{EXAMPLE}")).is_ok());
    }
}
