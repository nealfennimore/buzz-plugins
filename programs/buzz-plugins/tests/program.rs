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
        .current_dir(home)
        .env_remove("XDG_CONFIG_HOME")
        .env("HOME", home)
        .env("USERPROFILE", home)
        .output()
        .unwrap()
}

fn passes(home: &Path, args: &[&str]) {
    let output = run(home, args);
    assert!(output.status.success(), "{output:?}");
}

/// The error of a run that fails.
fn error(home: &Path, args: &[&str]) -> String {
    let output = run(home, args);
    assert!(!output.status.success(), "{output:?}");
    String::from_utf8(output.stderr).unwrap()
}

#[test]
fn uses_the_settings_of_the_user() {
    let home = folder("user");
    let config = home.join(".config/buzz-plugins");
    let settings = config.join("settings.json");
    assert!(error(&home, &[]).contains("--init"));

    passes(&home, &["--init"]);
    assert!(error(&home, &["--init"]).contains("exists"));
    passes(&home, &[]);
    assert_eq!(fs::read_dir(config.join("plugins")).unwrap().count(), 10);
    let manifest = config.join("plugins/gate/manifest.json");
    assert!(
        fs::read_to_string(&manifest)
            .unwrap()
            .contains(r#""example.gate""#)
    );

    // A second run replaces the files, because Buzz reads the same folder.
    let text = fs::read_to_string(&settings).unwrap();
    fs::write(&settings, text.replace(r#""example""#, r#""other""#)).unwrap();
    passes(&home, &["gate"]);
    assert!(
        fs::read_to_string(&manifest)
            .unwrap()
            .contains(r#""other.gate""#)
    );
    let mut files: Vec<_> = fs::read_dir(config.join("plugins/gate"))
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    files.sort();
    assert_eq!(files, ["manifest.json", "plugin.js"]);

    // A wrong value stops the run before it changes a file.
    fs::write(&settings, text.replace(r#""example""#, r#""Wrong""#)).unwrap();
    assert!(error(&home, &["gate"]).contains("namespace: must be"));
    assert!(
        fs::read_to_string(&manifest)
            .unwrap()
            .contains(r#""other.gate""#)
    );
}

#[test]
fn does_not_touch_other_content() {
    let home = folder("other");
    passes(&home, &["--init", "--settings", "mine.json"]);
    let args = ["--settings", "mine.json", "--out", "out", "builds", "gate"];
    for file in ["note.txt", "plugin.js"] {
        let _ = fs::remove_dir_all(home.join("out"));
        fs::create_dir_all(home.join("out/gate")).unwrap();
        fs::write(home.join("out/gate").join(file), "mine").unwrap();
        assert!(error(&home, &args).contains("other content"));
        assert_eq!(
            fs::read_to_string(home.join("out/gate").join(file)).unwrap(),
            "mine"
        );
        assert_eq!(fs::read_dir(home.join("out")).unwrap().count(), 1);
    }
    fs::remove_file(home.join("out/gate/plugin.js")).unwrap();
    passes(&home, &args);
    assert_eq!(fs::read_dir(home.join("out")).unwrap().count(), 2);
}

#[test]
fn refuses_wrong_options() {
    let home = folder("options");
    passes(&home, &["--help"]);
    for args in [&["--other"][..], &["--out"], &["--init", "gate"]] {
        assert!(error(&home, args).contains("Usage"));
    }
}
