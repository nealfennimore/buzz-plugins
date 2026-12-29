//! Runs the real programs with the real place of their keys.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use base64::{Engine, engine::general_purpose::STANDARD};

const DECIDE: &str = env!("CARGO_BIN_EXE_buzz-gomodel-decide");
const SPEAK: &str = env!("CARGO_BIN_EXE_buzz-gomodel-speak");
const TRANSCRIBE: &str = env!("CARGO_BIN_EXE_buzz-gomodel-transcribe");
const PROGRAMS: [&str; 3] = [DECIDE, SPEAK, TRANSCRIBE];

/// A new folder for the settings, with the name of the test.
fn folder(name: &str) -> PathBuf {
    let folder = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    folder
}

/// A good input for a program.
fn input(program: &str) -> String {
    match program {
        DECIDE => r#"{"state": "text", "questions": {}}"#.into(),
        SPEAK => "hello".into(),
        _ => {
            let mut wav = b"RIFF\0\0\0\0WAVE".to_vec();
            wav.resize(44, 0);
            STANDARD.encode(wav)
        }
    }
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
    // A check and a request fail with the same code.
    let fails = |program, code| {
        for args in [&["--check"][..], &[]] {
            let output = run(program, &config, args, &input(program));
            assert_eq!(output.status.code(), Some(code), "{output:?}");
            assert!(output.stdout.is_empty());
            let reason = String::from_utf8(output.stderr).unwrap();
            assert_eq!(reason.contains("--set-key"), code == 10, "{reason}");
        }
    };

    for program in PROGRAMS {
        passes(program, &["--remove-key"], "");
    }
    // Only the program that received a key has one. The answer does not contain it.
    for (index, program) in PROGRAMS.into_iter().enumerate() {
        fails(program, 10);
        assert!(!passes(program, &["--set-key"], "first\r\n").contains("first"));
        fails(program, 17);
        for other in &PROGRAMS[index + 1..] {
            fails(other, 10);
        }
    }
    let output = run(DECIDE, &config, &["--set-key"], "two words");
    assert!(!output.status.success());

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let file = config.join("buzz-gomodel-decide/key");
        assert_eq!(fs::read_to_string(&file).unwrap().trim(), "first");
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    }

    // The settings are wrong, then correct. No server has the name in the
    // correct settings.
    let settings = config.join("buzz-plugins/settings.json");
    fs::create_dir(settings.parent().unwrap()).unwrap();
    for text in ["{}", r#"{"gatewayOrigin": "https://one.invalid"}"#] {
        fs::write(&settings, text).unwrap();
        for program in PROGRAMS {
            fails(program, 17);
        }
    }
    let text = r#"{"gatewayOrigin": "https://one.invalid", "decisionModel": "one",
        "transcriptionModel": "one", "speechModel": "one", "voices": {"default": "one"}}"#;
    fs::write(&settings, text).unwrap();
    for program in PROGRAMS {
        assert_eq!(passes(program, &["--check"], "").trim(), "ready");
        let output = run(program, &config, &[], &input(program));
        assert_eq!(output.status.code(), Some(12), "{output:?}");
    }

    for program in PROGRAMS {
        passes(program, &["--remove-key"], "");
        passes(program, &["--remove-key"], "");
        fails(program, 10);
    }
}

#[test]
fn refuses_an_input_before_it_reads_the_key() {
    let config = folder("input");
    for program in PROGRAMS {
        let output = run(program, &config, &[], " ");
        assert_eq!(output.status.code(), Some(16), "{output:?}");
    }
}

#[test]
fn refuses_other_options() {
    let config = folder("options");
    for program in PROGRAMS {
        for args in [&["--other"][..], &["--set-key", "sample"]] {
            let output = run(program, &config, args, "");
            assert_eq!(output.status.code(), Some(1));
            assert!(String::from_utf8(output.stderr).unwrap().contains("Usage"));
        }
        assert!(run(program, &config, &["--help"], "").status.success());
    }
    for program in [DECIDE, TRANSCRIBE] {
        let output = run(program, &config, &["other"], &input(program));
        assert_eq!(output.status.code(), Some(16));
    }
}
