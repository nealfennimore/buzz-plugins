//! The folder of the settings of a user. More than one program uses this file.

use std::env;
use std::path::PathBuf;

/// `$XDG_CONFIG_HOME/<program>`, or `~/.config/<program>`. On Windows, `~` is
/// the folder of the user.
pub fn folder(program: &str) -> Result<PathBuf, String> {
    let folder = |name| {
        env::var_os(name)
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
    };
    let home = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    folder("XDG_CONFIG_HOME")
        .or_else(|| Some(folder(home)?.join(".config")))
        .map(|config| config.join(program))
        .ok_or_else(|| format!("{home} is not set"))
}
