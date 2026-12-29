//! The place of the settings of this computer: the address of the service and
//! the key. Windows keeps them in the Credential Manager, which encrypts an
//! entry for the user that made it. Other systems keep them in a file that only
//! the user can read.

#[cfg(windows)]
mod system {
    use std::io::Error;
    use std::ptr::null_mut;
    use std::slice;

    use windows_sys::Win32::Foundation::ERROR_NOT_FOUND;
    use windows_sys::Win32::Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree,
        CredReadW, CredWriteW,
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    /// The name of the entry in the Credential Manager.
    fn target() -> Vec<u16> {
        wide("buzz-remote-hosted")
    }

    /// The last error of Windows. An entry that is absent is not a failure.
    fn failed<T>(absent: T) -> Result<T, String> {
        let error = Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_NOT_FOUND as i32) {
            return Ok(absent);
        }
        Err(format!("the Windows Credential Manager failed: {error}"))
    }

    pub fn load() -> Result<Option<String>, String> {
        let mut entry: *mut CREDENTIALW = null_mut();
        // SAFETY: the name ends with a zero, and `entry` is a valid place for
        // the pointer that the call writes.
        if unsafe { CredReadW(target().as_ptr(), CRED_TYPE_GENERIC, 0, &mut entry) } == 0 {
            return failed(None);
        }
        // SAFETY: the call succeeded, so `entry` points to a credential until
        // CredFree. The pointer of an empty blob can be null.
        let bytes = unsafe {
            let (blob, size) = (
                (*entry).CredentialBlob,
                (*entry).CredentialBlobSize as usize,
            );
            let bytes = if blob.is_null() {
                Vec::new()
            } else {
                slice::from_raw_parts(blob, size).to_vec()
            };
            CredFree(entry.cast());
            bytes
        };
        String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| "the saved settings are not valid".into())
    }

    pub fn save(text: &str) -> Result<(), String> {
        let mut name = target();
        let mut user = wide("client key");
        let mut blob = text.as_bytes().to_vec();
        let entry = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: name.as_mut_ptr(),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            // Not the enterprise type, which copies the key to other computers
            // of a domain.
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            UserName: user.as_mut_ptr(),
            Comment: null_mut(),
            Attributes: null_mut(),
            TargetAlias: null_mut(),
            ..Default::default()
        };
        // SAFETY: each pointer in `entry` is null or points to a buffer that
        // lives until the end of this function.
        if unsafe { CredWriteW(&entry, 0) } == 0 {
            let error = Error::last_os_error();
            return Err(format!("the Windows Credential Manager failed: {error}"));
        }
        Ok(())
    }

    pub fn remove() -> Result<(), String> {
        // SAFETY: the name ends with a zero.
        if unsafe { CredDeleteW(target().as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
            return failed(());
        }
        Ok(())
    }
}

#[cfg(unix)]
mod system {
    use std::env;
    use std::fs::{self, DirBuilder, OpenOptions};
    use std::io::{ErrorKind, Write};
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    use std::path::PathBuf;

    /// `$XDG_CONFIG_HOME/buzz-remote-hosted/client.json`, or the same path in
    /// `~/.config`.
    fn path() -> Result<PathBuf, String> {
        let folder = |name| {
            env::var_os(name)
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
        };
        folder("XDG_CONFIG_HOME")
            .or_else(|| Some(folder("HOME")?.join(".config")))
            .map(|config| config.join("buzz-remote-hosted/client.json"))
            .ok_or_else(|| "HOME is not set".into())
    }

    pub fn load() -> Result<Option<String>, String> {
        let path = path()?;
        match fs::read_to_string(&path) {
            Ok(text) => Ok(Some(text)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("cannot read {}: {error}", path.display())),
        }
    }

    pub fn save(text: &str) -> Result<(), String> {
        let path = path()?;
        // A new file and a rename, so a failure never leaves half a key.
        let new = path.with_extension("new");
        let write = || {
            if let Some(folder) = path.parent() {
                DirBuilder::new()
                    .recursive(true)
                    .mode(0o700)
                    .create(folder)?;
            }
            match fs::remove_file(&new) {
                Err(error) if error.kind() != ErrorKind::NotFound => return Err(error),
                _ => {}
            }
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&new)?;
            file.write_all(text.as_bytes())?;
            file.sync_all()?;
            fs::rename(&new, &path)
        };
        write().map_err(|error| format!("cannot write {}: {error}", path.display()))
    }

    pub fn remove() -> Result<(), String> {
        let path = path()?;
        match fs::remove_file(&path) {
            Err(error) if error.kind() != ErrorKind::NotFound => {
                Err(format!("cannot remove {}: {error}", path.display()))
            }
            _ => Ok(()),
        }
    }
}

pub use system::{load, remove, save};
