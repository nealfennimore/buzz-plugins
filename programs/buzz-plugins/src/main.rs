//! Writes the plugins with the settings of one installation. The program
//! contains the plugins, so it needs no copy of the repository.

mod render;

use std::env;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use render::{EXAMPLE, PLUGINS, Rendered, is_ours, render};

const USAGE: &str = "Usage: buzz-plugins [--settings <file>] [--out <folder>] [plugin ...]
       buzz-plugins --init [--settings <file>]

The program writes a folder for each plugin, with your settings in it.
Without plugin names, it writes each plugin.

  --settings <file>  The settings. The default is ~/.config/buzz-plugins/settings.json.
  --out <folder>     The place of the plugins. The default is ~/.config/buzz-plugins/plugins.
  --init             Write a settings file with example values.

Plugins:";

/// `~/.config/buzz-plugins`. On Windows, `~` is the folder of the user.
fn config() -> Result<PathBuf, String> {
    let folder = |name| {
        env::var_os(name)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
    };
    let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    folder("XDG_CONFIG_HOME")
        .or_else(|| Some(folder(home)?.join(".config")))
        .map(|config| config.join("buzz-plugins"))
        .ok_or_else(|| format!("{home} is not set. Use --settings and --out."))
}

/// Replaces a file in one step, so Buzz never reads half a file.
fn replace(path: &Path, text: &str) -> Result<(), String> {
    let new = path.with_extension("new");
    fs::write(&new, text)
        .and_then(|()| fs::rename(&new, path))
        .map_err(|error| format!("cannot write {}: {error}", path.display()))
}

/// Writes the plugins. It replaces a plugin of an earlier run, but it does not
/// touch a folder that has other content.
fn write(plugins: &[Rendered], out: &Path) -> Result<(), String> {
    for plugin in plugins {
        let folder = out.join(plugin.name);
        let source = folder.join("plugin.js");
        let ours = match fs::read_to_string(&source) {
            Ok(text) => is_ours(&text),
            Err(error) if error.kind() == ErrorKind::NotFound => match fs::read_dir(&folder) {
                Ok(mut entries) => entries.next().is_none(),
                Err(error) => error.kind() == ErrorKind::NotFound,
            },
            Err(_) => false,
        };
        if !ours {
            return Err(format!(
                "{} has other content. The program did not write a plugin. Use a different folder with --out.",
                folder.display()
            ));
        }
    }
    for plugin in plugins {
        let folder = out.join(plugin.name);
        fs::create_dir_all(&folder)
            .map_err(|error| format!("cannot make {}: {error}", folder.display()))?;
        // The code comes first. A run that stops between the files thus leaves
        // a folder that the next run accepts.
        replace(&folder.join("plugin.js"), &plugin.source)?;
        replace(&folder.join("manifest.json"), &plugin.manifest)?;
    }
    Ok(())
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
            "The example settings are in {}. Change the values, then run buzz-plugins.",
            path.display()
        )),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => Err(format!(
            "{} exists. The program did not change it.",
            path.display()
        )),
        Err(error) => Err(format!("cannot write {}: {error}", path.display())),
    }
}

fn run(args: Vec<String>) -> Result<String, String> {
    let names = PLUGINS
        .map(|plugin| format!("  {}", plugin.name))
        .join("\n");
    let usage = format!("{USAGE}\n{names}");
    let (mut settings, mut out, mut example, mut plugins) = (None, None, false, Vec::new());
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        let mut path = || {
            args.next()
                .map(|path| Some(PathBuf::from(path)))
                .ok_or_else(|| format!("{arg} needs a path.\n\n{usage}"))
        };
        match arg.as_str() {
            "--settings" => settings = path()?,
            "--out" => out = path()?,
            "--init" => example = true,
            "--help" | "-h" => return Ok(usage),
            _ if arg.starts_with('-') => return Err(format!("Unknown option: {arg}\n\n{usage}")),
            _ => plugins.push(arg),
        }
    }
    let settings = match settings {
        Some(path) => path,
        None => config()?.join("settings.json"),
    };
    if example {
        if out.is_some() || !plugins.is_empty() {
            return Err(format!("--init writes no plugin.\n\n{usage}"));
        }
        return init(&settings);
    }

    let text = fs::read_to_string(&settings).map_err(|error| {
        let help = if error.kind() == ErrorKind::NotFound {
            " Run buzz-plugins --init to make the file."
        } else {
            ""
        };
        format!("cannot read {}: {error}.{help}", settings.display())
    })?;
    let rendered =
        render(&text, &plugins).map_err(|error| format!("{}:\n{error}", settings.display()))?;
    let out = match out {
        Some(path) => path,
        None => config()?.join("plugins"),
    };
    write(&rendered, &out)?;
    let names: Vec<&str> = rendered.iter().map(|plugin| plugin.name).collect();
    Ok(format!(
        "{} has these plugins: {}.\nIn Buzz, open Settings, Plugins, Manage plugins. Add a new plugin from its folder, or select Update.",
        out.display(),
        names.join(", ")
    ))
}

fn main() -> ExitCode {
    let args: Result<Vec<String>, String> = env::args_os()
        .skip(1)
        .map(|arg| {
            arg.into_string()
                .map_err(|arg| format!("not Unicode text: {}", arg.display()))
        })
        .collect();
    match args.and_then(run) {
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
