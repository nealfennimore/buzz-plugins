//! Gives each plugin its settings from the settings file of the user.

#[path = "../../common/config.rs"]
mod config;
mod settings;

use std::env;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use serde_json::{Map, Value, json};
use settings::{EXAMPLE, PLUGINS, Plugin, parse, problems};

const USAGE: &str = "Usage: buzz-plugins [plugin ...]
       buzz-plugins --init
       buzz-plugins --print <plugin>

The settings are in ~/.config/buzz-plugins/settings.json.
Without an option, the program checks the settings of these plugins, or of each
plugin if you give no name.

  --init   Write a settings file with example values.
  --print  Print the settings of one plugin as JSON. The plugins use this option.

Plugins:";

/// Reads the settings file.
fn read(path: &Path) -> Result<Map<String, Value>, String> {
    fs::read_to_string(path)
        .map_err(|error| {
            if error.kind() == ErrorKind::NotFound {
                format!("{} is absent. Run buzz-plugins --init", path.display())
            } else {
                format!("cannot read {}: {error}", path.display())
            }
        })
        .and_then(|text| parse(&text).map_err(|error| format!("{}: {error}", path.display())))
}

/// The answer for a plugin: its settings, or each problem. Buzz gives a plugin
/// no output of a command that fails, so a problem is not a failure here.
fn answer(plugin: &Plugin, path: &Path) -> Value {
    let (settings, mut found) = match read(path) {
        Ok(settings) => (settings, Vec::new()),
        Err(error) => (Map::new(), vec![error]),
    };
    match plugin.settings(&settings) {
        Ok(settings) if found.is_empty() => json!({ "settings": settings }),
        result => {
            found.extend(result.err().into_iter().flatten());
            json!({ "problems": found })
        }
    }
}

/// Checks the settings of these plugins.
fn check(names: &[&str], path: &Path) -> Result<String, String> {
    let plugins: Vec<&Plugin> = if names.is_empty() {
        PLUGINS.iter().collect()
    } else {
        names
            .iter()
            .map(|name| Plugin::find(name))
            .collect::<Result<_, _>>()?
    };
    let found = problems(&read(path)?, &plugins);
    if found.is_empty() {
        let names: Vec<&str> = plugins.iter().map(|plugin| plugin.name).collect();
        Ok(format!(
            "{} is correct for these plugins: {}.",
            path.display(),
            names.join(", ")
        ))
    } else {
        Err(format!("{}:\n{}", path.display(), found.join("\n")))
    }
}

/// Writes the example settings into a new file.
fn init(path: &Path) -> Result<String, String> {
    let write = || {
        if let Some(folder) = path.parent() {
            fs::create_dir_all(folder)?;
        }
        fs::File::create_new(path)?.write_all(EXAMPLE.as_bytes())
    };
    match write() {
        Ok(()) => Ok(format!(
            "The example settings are in {}. Change the values, then run buzz-plugins to check them.",
            path.display()
        )),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => Err(format!(
            "{} exists. The program did not change it.",
            path.display()
        )),
        Err(error) => Err(format!("cannot write {}: {error}", path.display())),
    }
}

fn run(args: &[&str]) -> Result<String, String> {
    let path =
        || -> Result<PathBuf, String> { Ok(config::folder("buzz-plugins")?.join("settings.json")) };
    let usage = || {
        let names = PLUGINS
            .map(|plugin| format!("  {}", plugin.name))
            .join("\n");
        format!("{USAGE}\n{names}")
    };
    match args {
        ["--help" | "-h"] => Ok(usage()),
        ["--init"] => init(&path()?),
        ["--print", name] => Ok(answer(Plugin::find(name)?, &path()?).to_string()),
        names if !names.iter().any(|name| name.starts_with('-')) => check(names, &path()?),
        _ => Err(usage()),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args_os()
        .skip(1)
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match run(&args) {
        Ok(text) => {
            println!("{text}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
