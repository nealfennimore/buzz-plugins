//! Runs the real program in a folder of its own.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

/// A new folder, with the name of the test.
fn folder(name: &str) -> PathBuf {
    let folder = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    folder
}

/// Runs the program for a user whose home is this folder.
fn run(home: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_buzz-plugins"))
        .args(args)
        .env_remove("XDG_CONFIG_HOME")
        .env("HOME", home)
        .env("USERPROFILE", home)
        .output()
        .unwrap()
}

fn passes(home: &Path, args: &[&str]) -> String {
    let output = run(home, args);
    assert!(output.status.success(), "{output:?}");
    String::from_utf8(output.stdout).unwrap()
}

/// The error of a run that fails.
fn error(home: &Path, args: &[&str]) -> String {
    let output = run(home, args);
    assert!(!output.status.success(), "{output:?}");
    String::from_utf8(output.stderr).unwrap()
}

#[test]
fn gives_a_plugin_its_settings() {
    let home = folder("user");
    let settings = home.join(".config/buzz-plugins/settings.json");
    assert!(error(&home, &[]).contains("--init"));
    // The plugin can show this text only if the program does not fail.
    let answer = passes(&home, &["--print", "gate"]);
    assert!(answer.starts_with(r#"{"problems":["#), "{answer}");
    assert!(answer.contains("--init") && answer.contains(r#""hostLabel: no value"]"#));

    passes(&home, &["--init"]);
    assert!(error(&home, &["--init"]).contains("exists"));
    assert!(passes(&home, &[]).contains("my-tasks"));
    assert_eq!(
        passes(&home, &["--print", "gate"]).trim(),
        r#"{"settings":{"hostLabel":"the agent host"}}"#
    );

    // The program reads the file each time.
    let text = fs::read_to_string(&settings).unwrap();
    fs::write(&settings, text.replace("the agent host", "")).unwrap();
    assert_eq!(
        passes(&home, &["--print", "gate"]).trim(),
        r#"{"problems":["hostLabel: no value"]}"#
    );
    assert!(error(&home, &["gate"]).contains("hostLabel: no value. Needed by: gate"));
    passes(&home, &["gomodel-decisions"]);
    fs::write(&settings, "{").unwrap();
    assert!(passes(&home, &["--print", "gate"]).contains("not a JSON object"));
}

#[test]
fn refuses_wrong_options() {
    let home = folder("options");
    passes(&home, &["--help"]);
    for args in [&["--other"][..], &["--print"], &["--init", "gate"]] {
        assert!(error(&home, args).contains("Usage"));
    }
    for args in [&["absent"][..], &["--print", "absent"]] {
        assert!(error(&home, args).contains("absent: not a plugin"));
    }
}
