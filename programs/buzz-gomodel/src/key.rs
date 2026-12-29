//! The gateway key of a program. Each program has its own key, so each key can
//! have access to only one model.

use std::io::{self, IsTerminal, Read, Write};
use std::process::ExitCode;

use crate::store::{self, Place};

/// The manifests of the plugins permit 1024 bytes of output.
const MAX_KEY: usize = 1000;

const fn place(program: &'static str) -> Place {
    Place {
        program,
        file: "key",
    }
}

/// A key is one word of printable ASCII, because it goes into an HTTP header.
fn parse(text: &str) -> Result<&str, String> {
    // Some editors on Windows write this mark at the start of a file.
    let key = text.trim_start_matches('\u{feff}').trim();
    if key.is_empty() {
        Err("the key is empty".into())
    } else if key.len() > MAX_KEY || !key.bytes().all(|byte| byte.is_ascii_graphic()) {
        Err("the text is not a key".into())
    } else {
        Ok(key)
    }
}

/// The saved key of a program.
pub fn load(program: &'static str) -> Result<String, String> {
    let saved = store::load(&place(program))?
        .ok_or_else(|| format!("this computer has no key. Run {program} --set-key"))?;
    parse(&saved).map(Into::into)
}

/// Turns the echo of the terminal off or on.
#[cfg(unix)]
fn echo(on: bool) -> bool {
    std::process::Command::new("stty")
        .arg(if on { "echo" } else { "-echo" })
        .status()
        .is_ok_and(|status| status.success())
}

/// Turns the echo of the console off or on.
#[cfg(windows)]
fn echo(on: bool) -> bool {
    use windows_sys::Win32::System::Console::{
        ENABLE_ECHO_INPUT, GetConsoleMode, GetStdHandle, STD_INPUT_HANDLE, SetConsoleMode,
    };
    let mut mode = 0;
    // SAFETY: `mode` is a valid place for the number that the call writes. The
    // calls refuse a handle that is not a console.
    unsafe {
        let input = GetStdHandle(STD_INPUT_HANDLE);
        if GetConsoleMode(input, &mut mode) == 0 {
            return false;
        }
        let mode = if on {
            mode | ENABLE_ECHO_INPUT
        } else {
            mode & !ENABLE_ECHO_INPUT
        };
        SetConsoleMode(input, mode) != 0
    }
}

/// Reads a key from standard input. A terminal does not show it.
fn read() -> Result<String, String> {
    let failed = |error: io::Error| format!("cannot read the key: {error}");
    let mut text = String::new();
    let input = io::stdin();
    if input.is_terminal() {
        if !echo(false) {
            return Err("cannot hide the key on this terminal. Send it to standard input".into());
        }
        eprint!("Paste the key, then press Enter. The program does not show it: ");
        let result = input.read_line(&mut text);
        echo(true);
        eprintln!();
        result.map_err(failed)?;
    } else {
        // One more byte than a valid key with a line end shows a text that is
        // too long.
        input
            .lock()
            .take(MAX_KEY as u64 + 8)
            .read_to_string(&mut text)
            .map_err(failed)?;
    }
    Ok(text)
}

/// Does `--set-key` or `--remove-key`. The answer for other options is the usage.
pub fn manage(program: &'static str, args: &[&str], usage: &str) -> Result<String, String> {
    match args {
        ["--set-key"] => {
            store::save(&place(program), parse(&read()?)?)?;
            Ok(format!("The key of {program} is saved."))
        }
        ["--remove-key"] => {
            store::remove(&place(program))?;
            Ok(format!("The key of {program} is removed."))
        }
        ["--help" | "-h"] => Ok(usage.into()),
        _ => Err(usage.into()),
    }
}

/// Prints the result of a program.
pub fn print(result: Result<String, String>) -> ExitCode {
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

/// A program that prints its key. If it has no key, it prints nothing to
/// standard output and fails.
pub fn main(program: &'static str) -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let usage = format!(
        "Usage: {program}
       {program} --set-key
       {program} --remove-key
Without an option, the program prints the gateway key.
--set-key reads the key from the terminal or from standard input."
    );
    print(match args[..] {
        [] => load(program),
        _ => manage(program, &args, &usage),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_one_word() {
        assert_eq!(parse(" sample-key\r\n"), Ok("sample-key"));
        assert_eq!(parse("\u{feff}sample-key"), Ok("sample-key"));
        assert!(parse(&"k".repeat(MAX_KEY)).is_ok());
        for text in ["", "\n", "two words", "two\nlines", "key\u{7f}", "k\u{e9}y"] {
            assert!(parse(text).is_err(), "{text:?}");
        }
        assert!(parse(&"k".repeat(MAX_KEY + 1)).is_err());
    }
}
