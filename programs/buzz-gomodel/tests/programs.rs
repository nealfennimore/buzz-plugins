//! Runs the real programs with the real place of their keys.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

const KEY: &str = env!("CARGO_BIN_EXE_buzz-gomodel-key");
const DICTATION: &str = env!("CARGO_BIN_EXE_buzz-gomodel-dictation-key");
const SPEAK: &str = env!("CARGO_BIN_EXE_buzz-gomodel-speak");

/// A new folder for the settings, with the name of the test.
fn folder(name: &str) -> PathBuf {
    let folder = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    folder
}

fn run(program: &str, config: &Path, args: &[&str], input: &str) -> Output {
    let mut program = Command::new(program)
        .args(args)
        .env("XDG_CONFIG_HOME", config)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // The program does not always read its input.
    let _ = program.stdin.take().unwrap().write_all(input.as_bytes());
    program.wait_with_output().unwrap()
}

#[test]
#[cfg_attr(
    windows,
    ignore = "replaces the keys of this computer in the Credential Manager"
)]
fn each_program_keeps_its_own_key() {
    let config = folder("keys");
    let passes = |program, args: &[&str], input| {
        let output = run(program, &config, args, input);
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap()
    };
    let speak = || {
        let output = run(SPEAK, &config, &[""], "hello");
        assert!(output.stdout.is_empty());
        output.status.code().unwrap()
    };
    let has_no_key = |program| {
        let output = run(program, &config, &[], "");
        assert!(output.stdout.is_empty());
        assert!(
            String::from_utf8(output.stderr)
                .unwrap()
                .contains("--set-key")
        );
        assert_eq!(output.status.code(), Some(1));
    };

    for program in [KEY, DICTATION, SPEAK] {
        passes(program, &["--remove-key"], "");
    }
    has_no_key(KEY);
    assert_eq!(speak(), 10);

    // The answer does not contain the key.
    assert!(!passes(KEY, &["--set-key"], "first\r\n").contains("first"));
    assert_eq!(passes(KEY, &[], "").trim(), "first");
    has_no_key(DICTATION);
    assert_eq!(speak(), 10);

    passes(DICTATION, &["--set-key"], "second");
    passes(KEY, &["--set-key"], "third");
    assert!(
        !run(KEY, &config, &["--set-key"], "two words")
            .status
            .success()
    );
    assert_eq!(passes(KEY, &[], "").trim(), "third");
    assert_eq!(passes(DICTATION, &[], "").trim(), "second");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let file = config.join("buzz-gomodel-key/key");
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    }

    // The settings are absent, then wrong, then correct. No server has the
    // name in the correct settings.
    passes(SPEAK, &["--set-key"], "fourth");
    assert_eq!(speak(), 17);
    let settings = config.join("buzz-plugins/settings.json");
    fs::create_dir(settings.parent().unwrap()).unwrap();
    fs::write(&settings, "{}").unwrap();
    assert_eq!(speak(), 17);
    let text = r#"{"gatewayOrigin": "https://one.invalid", "speechModel": "speech-model", "voices": {"default": "one"}}"#;
    fs::write(&settings, text).unwrap();
    assert_eq!(speak(), 12);

    for program in [KEY, DICTATION, SPEAK] {
        passes(program, &["--remove-key"], "");
        passes(program, &["--remove-key"], "");
    }
    has_no_key(KEY);
    has_no_key(DICTATION);
    assert_eq!(speak(), 10);
}

#[test]
fn refuses_a_text_before_it_reads_the_key() {
    let config = folder("text");
    assert_eq!(run(SPEAK, &config, &[], " ").status.code(), Some(16));
}

#[test]
fn refuses_other_options() {
    let config = folder("options");
    for program in [KEY, DICTATION, SPEAK] {
        for args in [&["--other"][..], &["--set-key", "sample"]] {
            let output = run(program, &config, args, "");
            assert_eq!(output.status.code(), Some(1));
            assert!(String::from_utf8(output.stderr).unwrap().contains("Usage"));
        }
        assert!(run(program, &config, &["--help"], "").status.success());
    }
}
