//! Runs the real program with the real place of its settings.

use std::io::Write;
use std::path::Path;
use std::process::{Command, Output, Stdio};

fn run(config: &Path, args: &[&str], input: &str) -> Output {
    let mut program = Command::new(env!("CARGO_BIN_EXE_buzz-remote-hosted"))
        .args(args)
        .env("XDG_CONFIG_HOME", config)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // The program does not read its input if it has an option.
    let _ = program.stdin.take().unwrap().write_all(input.as_bytes());
    program.wait_with_output().unwrap()
}

#[test]
#[cfg_attr(
    windows,
    ignore = "removes the key of this computer from the Credential Manager"
)]
fn keeps_one_key_until_its_removal() {
    let config = Path::new(env!("CARGO_TARGET_TMPDIR")).join("config");
    let _ = std::fs::remove_dir_all(&config);
    let call = |args: &[&str], input: &str| {
        let output = run(&config, args, input);
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap()
    };
    let request = r#"{"op":"setups"}"#;

    call(&["--remove-key"], "");
    assert!(call(&[], request).contains("--setup"));

    let first = call(&["--setup", "https://one.invalid"], "");
    let key = first
        .trim()
        .strip_prefix("Public key of this computer: ")
        .unwrap();
    assert!(key.len() == 64 && key.bytes().all(|byte| byte.is_ascii_hexdigit()));
    assert_eq!(call(&["--setup", "https://two.invalid/"], ""), first);

    // No server has this name. The request thus stops after the program read
    // and used its settings.
    let answer = call(&[], request);
    assert!(
        answer.contains("request to https://two.invalid/hosted/setups failed"),
        "{answer}"
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let file = config.join("buzz-remote-hosted/client.json");
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
    }

    call(&["--remove-key"], "");
    call(&["--remove-key"], "");
    assert!(call(&[], request).contains("--setup"));
    assert_ne!(call(&["--setup", "https://one.invalid"], ""), first);
    call(&["--remove-key"], "");
}

#[test]
fn refuses_other_options() {
    for args in [
        &["--setup"][..],
        &["--setup", "http://one.invalid"],
        &["--other"],
    ] {
        let output = run(Path::new(env!("CARGO_TARGET_TMPDIR")), args, "");
        assert!(!output.status.success());
        assert!(!output.stderr.is_empty());
    }
}
