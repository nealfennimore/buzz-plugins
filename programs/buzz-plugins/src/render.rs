//! The settings of one installation, and the plugins with these settings.

use std::collections::BTreeSet;

use regex::Regex;
use serde_json::{Map, Value};

/// A plugin as the repository has it.
pub struct Plugin {
    pub name: &'static str,
    manifest: &'static str,
    source: &'static str,
    /// The setting for the program of each host command or process, by its ID.
    programs: &'static [(&'static str, &'static str)],
    /// The manifest permits requests to the gateway.
    origin: bool,
    /// The settings for the end of the plugin ID and for the plugin name.
    agent_type: Option<(&'static str, &'static str)>,
}

macro_rules! plugin {
    ($name:literal, $programs:expr, $origin:expr, $agent_type:expr) => {
        Plugin {
            name: $name,
            manifest: include_str!(concat!("../../../plugins/", $name, "/manifest.json")),
            source: include_str!(concat!("../../../plugins/", $name, "/plugin.js")),
            programs: $programs,
            origin: $origin,
            agent_type: $agent_type,
        }
    };
}

const HOSTED: &[(&str, &str)] = &[("hosted", "hostedCommand")];

pub const PLUGINS: [Plugin; 10] = [
    plugin!("attention", HOSTED, false, None),
    plugin!("builds", HOSTED, false, None),
    plugin!("deployments", HOSTED, false, None),
    plugin!("gate", HOSTED, false, None),
    plugin!(
        "gomodel-decisions",
        &[("key", "gatewayKeyCommand")],
        true,
        None
    ),
    plugin!(
        "gomodel-dictation",
        &[("key", "dictationKeyCommand")],
        true,
        None
    ),
    plugin!(
        "gomodel-read-aloud",
        &[("key", "gatewayKeyCommand"), ("speak", "speechCommand")],
        true,
        None
    ),
    plugin!(
        "hosted-agents",
        HOSTED,
        false,
        Some(("agentTypeId", "agentTypeTitle"))
    ),
    plugin!("ledger", HOSTED, false, None),
    plugin!("my-tasks", HOSTED, false, None),
];

/// The settings file of the example installation.
pub const EXAMPLE: &str = include_str!("../../../settings.example.json");

// Buzz permits these forms in a manifest: a bare program name, an ID with
// lowercase letters, and an HTTPS origin with no path.
type Form = (&'static str, &'static str);
const PROGRAM: Form = (r"[A-Za-z0-9._-]{1,80}", "a program name with no path");
const ID: Form = (
    r"[a-z][a-z0-9]*([.-][a-z0-9]+)*",
    "lowercase letters, digits, dots and hyphens",
);
const TEXT: Form = (r"[^\p{C}]{1,60}", "text of 1 to 60 characters on one line");
const MODEL: Form = (r"[A-Za-z0-9._:/-]{1,120}", "a model name");

const FORMS: [(&str, Form); 16] = [
    ("namespace", ID),
    ("hostedCommand", PROGRAM),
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
    ("gatewayKeyCommand", PROGRAM),
    ("dictationKeyCommand", PROGRAM),
    ("speechCommand", PROGRAM),
    (
        "communityHost",
        (
            r"[a-z0-9.-]+(:[0-9]+)?",
            "a host name, with a port if necessary",
        ),
    ),
    (
        "agentTypeId",
        (
            r"[a-z0-9]+(-[a-z0-9]+)*",
            "lowercase letters and digits, with single hyphens between them",
        ),
    ),
    ("agentTypeTitle", TEXT),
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

/// The settings of the program `buzz-gomodel-speak`. It reads them from the
/// settings file. No plugin needs them, because you can use a different speech
/// command. If they are present, they must have the correct form.
const SPEECH: [&str; 2] = ["speechModel", "voices"];
const VOICE: &str = r"[A-Za-z0-9._:/+-]{1,120}";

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
                    && voice.as_str().is_some_and(|voice| matches(VOICE, voice))
            })
    })
}

/// The limit of Buzz for the ID and for the name of a plugin.
const MANIFEST_BYTES: usize = 80;

const BLOCK_START: &str = "// BEGIN SETTINGS.";
const BLOCK_END: &str = "};\n// END SETTINGS\n";

/// True if a text is the code of a plugin of this repository.
pub fn is_ours(source: &str) -> bool {
    source.contains(BLOCK_START)
}

/// The two files of a plugin with the settings in them.
#[derive(Debug)]
pub struct Rendered {
    pub name: &'static str,
    pub manifest: String,
    pub source: String,
}

impl Plugin {
    /// The code before the settings, the names of the settings, and the code
    /// after them.
    fn block(&self) -> (&'static str, Vec<&'static str>, &'static str) {
        let parts = self.source.find(BLOCK_START).and_then(|start| {
            let open = "const SETTINGS = {\n";
            let first = start + self.source[start..].find(open)? + open.len();
            let last = first + self.source[first..].find(BLOCK_END)?;
            Some((first, last))
        });
        let (first, last) =
            parts.unwrap_or_else(|| panic!("{}/plugin.js has no settings block", self.name));
        let names = self.source[first..last]
            .lines()
            .map(|line| {
                line.strip_prefix("  ")
                    .and_then(|line| line.strip_suffix(": \"\","))
                    .unwrap_or_else(|| panic!("{}/plugin.js: not a setting: {line}", self.name))
            })
            .collect();
        (&self.source[..first], names, &self.source[last..])
    }

    /// The settings that the plugin needs, in its code and in its manifest.
    fn settings(&self) -> BTreeSet<&'static str> {
        let mut names = BTreeSet::from(["namespace"]);
        names.extend(self.block().1);
        names.extend(self.programs.iter().map(|(_, name)| name));
        if self.origin {
            names.insert("gatewayOrigin");
        }
        if let Some((id, title)) = self.agent_type {
            names.extend([id, title]);
        }
        names
    }

    fn render(&self, settings: &Map<String, Value>) -> Rendered {
        // `problems_of` refused each value that is absent or is not a string.
        let text = |name: &str| settings[name].as_str().unwrap();

        let mut manifest: Value = serde_json::from_str(self.manifest).unwrap();
        let end = self.agent_type.map_or(self.name, |(id, _)| text(id));
        manifest["id"] = format!("{}.{end}", text("namespace")).into();
        if let Some((_, title)) = self.agent_type {
            manifest["name"] = format!("{} agents", text(title)).into();
        }
        for list in ["commands", "processes"] {
            let entries = manifest["host"].get_mut(list).and_then(Value::as_array_mut);
            for entry in entries.into_iter().flatten() {
                let (_, name) = self
                    .programs
                    .iter()
                    .find(|(id, _)| entry["id"] == *id)
                    .unwrap_or_else(|| panic!("{}: no setting for a program", self.name));
                entry["program"] = text(name).into();
            }
        }
        if self.origin {
            manifest["host"]["networkOrigins"] = Value::from(vec![text("gatewayOrigin")]);
        }

        let (before, names, after) = self.block();
        let values: String = names
            .iter()
            .map(|name| format!("  {name}: {},\n", settings[*name]))
            .collect();
        Rendered {
            name: self.name,
            manifest: format!("{manifest:#}\n"),
            source: format!("{before}{values}{after}"),
        }
    }
}

/// The problems of the settings for these plugins.
fn problems_of(settings: &Map<String, Value>, plugins: &[&Plugin]) -> Vec<String> {
    let mut problems = Vec::new();
    for name in settings.keys() {
        if !FORMS.iter().any(|(known, _)| known == name) && !SPEECH.contains(&name.as_str()) {
            problems.push(format!("{name}: not a setting"));
        }
    }
    for (name, (form, words)) in FORMS {
        let users: Vec<&str> = plugins
            .iter()
            .filter(|plugin| plugin.settings().contains(name))
            .map(|plugin| plugin.name)
            .collect();
        if users.is_empty() {
            continue;
        }
        match settings.get(name) {
            None => problems.push(format!("{name}: no value. Needed by: {}", users.join(", "))),
            Some(Value::String(value)) if value.is_empty() => {
                problems.push(format!("{name}: no value. Needed by: {}", users.join(", ")));
            }
            Some(Value::String(value)) if matches(form, value) => {}
            Some(_) => problems.push(format!("{name}: must be {words}")),
        }
    }
    let [model, voices] = SPEECH;
    if let Some(value) = settings.get(model)
        && !value.as_str().is_some_and(|value| matches(MODEL.0, value))
    {
        problems.push(format!("{model}: must be {}", MODEL.1));
    }
    if let Some(value) = settings.get(voices)
        && !is_voices(value)
    {
        problems.push(format!(
            "{voices}: must be an object with a voice for \"default\", and with a voice for each public key of 64 lowercase hex characters"
        ));
    }
    problems
}

/// The plugins with these names, or each plugin if there is no name. The error
/// lists all problems.
pub fn render(settings: &str, names: &[String]) -> Result<Vec<Rendered>, String> {
    // Some editors on Windows write this mark at the start of a file.
    let settings = settings.strip_prefix('\u{feff}').unwrap_or(settings);
    let settings: Map<String, Value> = serde_json::from_str(settings)
        .map_err(|error| format!("the settings are not a JSON object: {error}"))?;

    let mut problems: Vec<String> = names
        .iter()
        .filter(|name| !PLUGINS.iter().any(|plugin| plugin.name == **name))
        .map(|name| format!("{name}: not a plugin"))
        .collect();
    let plugins: Vec<&Plugin> = PLUGINS
        .iter()
        .filter(|plugin| names.is_empty() || names.iter().any(|name| name == plugin.name))
        .collect();
    problems.extend(problems_of(&settings, &plugins));
    if !problems.is_empty() {
        return Err(problems.join("\n"));
    }

    let rendered: Vec<Rendered> = plugins
        .iter()
        .map(|plugin| plugin.render(&settings))
        .collect();
    for plugin in &rendered {
        let manifest: Value = serde_json::from_str(&plugin.manifest).unwrap();
        for field in ["id", "name"] {
            let value = manifest[field].as_str().unwrap();
            if value.len() > MANIFEST_BYTES {
                problems.push(format!(
                    "{}: the {field} in the manifest is longer than {MANIFEST_BYTES} bytes: {value}",
                    plugin.name
                ));
            }
        }
    }
    if problems.is_empty() {
        Ok(rendered)
    } else {
        Err(problems.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn example() -> Map<String, Value> {
        serde_json::from_str(EXAMPLE).unwrap()
    }

    fn with(name: &str, value: impl Into<Value>) -> String {
        let mut settings = example();
        settings.insert(name.into(), value.into());
        Value::from(settings).to_string()
    }

    fn only(name: &str) -> [String; 1] {
        [name.to_owned()]
    }

    #[test]
    fn contains_each_plugin_of_the_repository() {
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
        let mut known: BTreeSet<&str> = FORMS.iter().map(|(name, _)| *name).collect();
        let used: BTreeSet<&str> = PLUGINS.iter().flat_map(Plugin::settings).collect();
        assert_eq!(used, known);
        known.extend(SPEECH);
        let example = example();
        assert_eq!(
            example.keys().map(String::as_str).collect::<BTreeSet<_>>(),
            known
        );
    }

    #[test]
    fn each_manifest_has_the_example_settings() {
        for (plugin, rendered) in PLUGINS.iter().zip(render(EXAMPLE, &[]).unwrap()) {
            assert_eq!(plugin.name, rendered.name);
            assert_eq!(plugin.manifest, rendered.manifest);
            assert_ne!(plugin.source, rendered.source);
        }
    }

    #[test]
    fn needs_each_setting_of_a_plugin() {
        for plugin in &PLUGINS {
            for name in plugin.settings() {
                let mut absent = example();
                absent.shift_remove(name);
                for settings in [Value::from(absent).to_string(), with(name, "")] {
                    let error = render(&settings, &only(plugin.name)).unwrap_err();
                    assert_eq!(
                        error,
                        format!("{name}: no value. Needed by: {}", plugin.name)
                    );
                }
            }
        }
    }

    #[test]
    fn needs_only_the_settings_of_the_plugin() {
        let settings = r#"{"namespace":"example","hostedCommand":"client","hostLabel":"host"}"#;
        assert_eq!(render(settings, &only("gate")).unwrap().len(), 1);
        let error = render(settings, &[]).unwrap_err();
        assert!(error.contains(
            "gatewayOrigin: no value. Needed by: gomodel-decisions, gomodel-dictation, gomodel-read-aloud"
        ));
    }

    #[test]
    fn refuses_a_wrong_form() {
        for (name, value) in [
            ("namespace", "Example"),
            ("namespace", "example\n"),
            ("hostedCommand", "/bin/client"),
            ("hostLabel", "two\nlines"),
            ("hostLabel", "a\u{202e}b"),
            ("gatewayOrigin", "https://gateway.example.org/v1"),
            ("gatewayOrigin", "http://gateway.example.org"),
            ("operatorPubkey", "npub1"),
            ("communityHost", "wss://relay.example"),
            ("agentTypeId", "Agent Host"),
            ("agentTypeId", "agent-"),
            ("agentTypeId", "agent--host"),
            ("agentTypeId", "-agent"),
        ] {
            let error = render(&with(name, value), &[]).unwrap_err();
            assert!(
                error.starts_with(&format!("{name}: must be ")),
                "{value:?}: {error}"
            );
        }
        assert!(
            render(&with("hostLabel", 1), &[])
                .unwrap_err()
                .contains("must be")
        );
    }

    #[test]
    fn checks_the_speech_settings_only_if_they_are_present() {
        let mut absent = example();
        for name in SPEECH {
            absent.shift_remove(name);
        }
        assert!(render(&Value::from(absent).to_string(), &[]).is_ok());

        let author = "a".repeat(64);
        let voices = serde_json::json!({"default": "one", author.as_str(): "two"});
        assert!(render(&with("voices", voices), &[]).is_ok());
        for voices in [
            serde_json::json!("one"),
            serde_json::json!({}),
            serde_json::json!({ author.as_str(): "two" }),
            serde_json::json!({"default": ""}),
            serde_json::json!({"default": 1}),
            serde_json::json!({"default": "one", "Robin": "two"}),
            serde_json::json!({"default": "one", author.to_uppercase(): "two"}),
        ] {
            let error = render(&with("voices", voices), &only("gate")).unwrap_err();
            assert!(error.starts_with("voices: must be "), "{error}");
        }
        for model in ["", "two words"] {
            let error = render(&with("speechModel", model), &[]).unwrap_err();
            assert_eq!(error, "speechModel: must be a model name");
        }
    }

    #[test]
    fn refuses_an_unknown_name() {
        assert_eq!(
            render(&with("apiKey", "x"), &[]).unwrap_err(),
            "apiKey: not a setting"
        );
        assert_eq!(
            render(EXAMPLE, &only("absent")).unwrap_err(),
            "absent: not a plugin"
        );
        assert!(render("[]", &[]).unwrap_err().contains("not a JSON object"));
    }

    #[test]
    fn refuses_an_id_or_a_name_that_buzz_refuses() {
        // The ID is the namespace, a dot and `gate`.
        assert!(render(&with("namespace", "a".repeat(75)), &only("gate")).is_ok());
        let error = render(&with("namespace", "a".repeat(76)), &only("gate")).unwrap_err();
        assert!(error.starts_with("gate: the id in the manifest is longer than 80 bytes"));
        // The limit counts bytes, not characters.
        let title = with("agentTypeTitle", "\u{e9}".repeat(40));
        let error = render(&title, &only("hosted-agents")).unwrap_err();
        assert!(error.starts_with("hosted-agents: the name in the manifest is longer"));
    }

    #[test]
    fn a_value_stays_a_string() {
        let name = r#"Robin "$&" \ `${1}`"#;
        let rendered = render(&with("operatorName", name), &only("my-tasks")).unwrap();
        let line = format!("  operatorName: {},\n", Value::from(name));
        assert!(rendered[0].source.contains(&line));
        assert!(line.contains(r#"\"$&\" \\ "#));
    }

    #[test]
    fn accepts_the_mark_of_a_windows_editor() {
        assert!(render(&format!("\u{feff}{EXAMPLE}"), &[]).is_ok());
    }
}
