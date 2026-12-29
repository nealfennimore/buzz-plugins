//! The place of a secret of a program. Windows keeps it in the Credential
//! Manager, which encrypts an entry for the user that made it. Other systems
//! keep it in a file that only the user can read. More than one program uses
//! this file.

/// One secret. A change of a value loses the secrets that a computer has.
pub struct Place {
    /// The name of the entry in the Credential Manager, and of the folder in
    /// `~/.config` on other systems.
    pub program: &'static str,
    /// The name of the file. Windows does not use it.
    #[cfg_attr(windows, allow(dead_code))]
    pub file: &'static str,
}

#[cfg(windows)]
mod system {
    use std::io::Error;
    use std::ptr::null_mut;
    use std::slice;

    use super::Place;
    use windows_sys::Win32::Foundation::ERROR_NOT_FOUND;
    use windows_sys::Win32::Security::Credentials::{
        CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree,
        CredReadW, CredWriteW,
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    /// The last error of Windows. An entry that is absent is not a failure.
    fn failed<T>(absent: T) -> Result<T, String> {
        let error = Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_NOT_FOUND as i32) {
            return Ok(absent);
        }
        Err(format!("the Windows Credential Manager failed: {error}"))
    }

    pub fn load(place: &Place) -> Result<Option<String>, String> {
        let name = wide(place.program);
        let mut entry: *mut CREDENTIALW = null_mut();
        // SAFETY: the name ends with a zero, and `entry` is a valid place for
        // the pointer that the call writes.
        if unsafe { CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut entry) } == 0 {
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
            .map_err(|_| "the entry in the Windows Credential Manager is not valid".into())
    }

    pub fn save(place: &Place, text: &str) -> Result<(), String> {
        let mut name = wide(place.program);
        let mut user = wide("key");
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

    pub fn remove(place: &Place) -> Result<(), String> {
        let name = wide(place.program);
        // SAFETY: the name ends with a zero.
        if unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
            return failed(());
        }
        Ok(())
    }
}

#[cfg(unix)]
mod system {
    use std::fs::{self, DirBuilder, OpenOptions};
    use std::io::{ErrorKind, Write};
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    use std::path::PathBuf;

    use super::Place;
    use crate::config;

    fn path(place: &Place) -> Result<PathBuf, String> {
        Ok(config::folder(place.program)?.join(place.file))
    }

    pub fn load(place: &Place) -> Result<Option<String>, String> {
        let path = path(place)?;
        match fs::read_to_string(&path) {
            Ok(text) => Ok(Some(text)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("cannot read {}: {error}", path.display())),
        }
    }

    pub fn save(place: &Place, text: &str) -> Result<(), String> {
        let path = path(place)?;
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

    pub fn remove(place: &Place) -> Result<(), String> {
        let path = path(place)?;
        match fs::remove_file(&path) {
            Err(error) if error.kind() != ErrorKind::NotFound => {
                Err(format!("cannot remove {}: {error}", path.display()))
            }
            _ => Ok(()),
        }
    }
}

pub use system::{load, remove, save};
