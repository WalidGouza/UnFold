//! Everything that talks to the operating system. Tests swap in a fake, so they never open a window.

use std::{fs, io, os::windows::process::CommandExt, path::Path, process, time::UNIX_EPOCH};

use crate::{
    changes::Stamp,
    launch::Command,
    repository::{self, Snapshot},
    settings::Terminal,
};

const CREATE_NEW_CONSOLE: u32 = 0x10;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub trait Platform: Send + Sync {
    fn open_folder(&self, folder: &Path) -> io::Result<()>;
    fn open_terminal(&self, folder: &Path, terminal: Terminal) -> io::Result<()>;
    /// Opens a file or web link with the app Windows has for it.
    fn open(&self, target: &str) -> io::Result<()>;
    /// Starts a program without waiting for it to finish.
    fn start(&self, command: &Command) -> io::Result<()>;
    /// Reads one file's size and date, never its contents.
    fn stamp(&self, file: &Path) -> Stamp;
    /// Runs a read-only `git` command in the folder and returns what it prints.
    fn git(&self, folder: &Path, args: &[&str]) -> io::Result<String>;
    /// Reads the repository at this exact folder, or says why it can't.
    fn snapshot(&self, root: &Path) -> Result<Snapshot, String> {
        repository::snapshot(root)
    }
    /// The user's Groq key, kept by Windows for this Windows account.
    fn groq_key(&self) -> io::Result<Option<String>>;
    /// Replaces the key, or deletes it.
    fn set_groq_key(&self, key: Option<&str>) -> io::Result<()>;
}

pub fn read_stamp(file: &Path) -> Stamp {
    match fs::metadata(file) {
        Ok(metadata) if metadata.is_file() => {
            let modified = metadata
                .modified()
                .ok()
                .and_then(|at| at.duration_since(UNIX_EPOCH).ok());
            Stamp::Found {
                modified: modified.map_or(0, |at| at.as_millis() as i64),
                size: metadata.len() as i64,
            }
        }
        // Something else took the file's place.
        Ok(_) => Stamp::Missing,
        // Windows error 2: the file is gone from a folder that is still there. Error 3 and the
        // others mean the folder or drive can't be reached, which doesn't say the file is gone.
        Err(error) if error.raw_os_error() == Some(2) => Stamp::Missing,
        Err(_) => Stamp::Unavailable,
    }
}

const GROQ_KEY: &str = "UnFold/Groq API key";

/// Passwords in Windows Credential Manager, one per name.
mod credential {
    use std::{io, ptr, slice};

    use windows::{
        Win32::{
            Foundation::ERROR_NOT_FOUND,
            Security::Credentials::{
                CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredFree,
                CredReadW, CredWriteW,
            },
        },
        core::{Error, HSTRING, PWSTR},
    };

    /// No entry is a normal answer, not a failure.
    fn or_missing<T>(result: Result<T, Error>) -> io::Result<Option<T>> {
        match result {
            Ok(value) => Ok(Some(value)),
            Err(error) if error.code() == ERROR_NOT_FOUND.to_hresult() => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn read(name: &str) -> io::Result<Option<String>> {
        let mut found = ptr::null_mut();
        // SAFETY: Windows fills `found` only on success. It is copied once, then freed once.
        unsafe {
            let result = CredReadW(&HSTRING::from(name), CRED_TYPE_GENERIC, None, &mut found);
            if or_missing(result)?.is_none() {
                return Ok(None);
            }
            let (blob, size) = ((*found).CredentialBlob, (*found).CredentialBlobSize);
            let secret = if size == 0 {
                Vec::new()
            } else {
                slice::from_raw_parts(blob, size as usize).to_vec()
            };
            CredFree(found.cast());
            String::from_utf8(secret)
                .map(Some)
                .map_err(io::Error::other)
        }
    }

    pub fn write(name: &str, secret: &str) -> io::Result<()> {
        let mut name: Vec<u16> = name.encode_utf16().chain([0]).collect();
        let mut secret = secret.as_bytes().to_vec();
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(name.as_mut_ptr()),
            CredentialBlobSize: secret.len() as u32,
            CredentialBlob: secret.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        // SAFETY: `name` and `secret` outlive the call, and Windows copies them.
        unsafe { CredWriteW(&credential, 0) }.map_err(Into::into)
    }

    pub fn delete(name: &str) -> io::Result<()> {
        // SAFETY: the name is a valid string for the whole call.
        let result = unsafe { CredDeleteW(&HSTRING::from(name), CRED_TYPE_GENERIC, None) };
        or_missing(result).map(drop)
    }

    #[test]
    fn a_secret_is_saved_replaced_and_deleted() {
        // Its own name, so the user's key is never touched.
        let name = format!("UnFold/test {}", std::process::id());
        assert_eq!(read(&name).unwrap(), None);
        write(&name, "first").unwrap();
        write(&name, "second é").unwrap();
        let saved = read(&name);
        delete(&name).unwrap();
        assert_eq!(saved.unwrap().as_deref(), Some("second é"));
        assert_eq!(read(&name).unwrap(), None);
        delete(&name).unwrap();
    }
}

pub struct Windows;

impl Platform for Windows {
    fn open_folder(&self, folder: &Path) -> io::Result<()> {
        // The trailing separator stops Windows from running a sibling `name.exe` instead of opening `name`.
        open::that_detached(folder.join(""))
    }

    fn open_terminal(&self, folder: &Path, terminal: Terminal) -> io::Result<()> {
        let mut command = match terminal {
            Terminal::WindowsTerminal => {
                let mut command = process::Command::new("wt.exe");
                // The path travels as the working directory, not as an argument: Windows
                // Terminal treats `;` in its arguments as "run another command".
                command.args(["-d", "."]);
                command
            }
            Terminal::PowerShell => process::Command::new("powershell.exe"),
            Terminal::CommandPrompt => process::Command::new("cmd.exe"),
        };
        // Windows Terminal opens its own window; the shells need a console to show in.
        if terminal != Terminal::WindowsTerminal {
            command.creation_flags(CREATE_NEW_CONSOLE);
        }
        command.current_dir(folder).spawn().map(drop)
    }

    fn open(&self, target: &str) -> io::Result<()> {
        open::that_detached(target)
    }

    fn start(&self, command: &Command) -> io::Result<()> {
        // Each argument is passed on its own and no shell reads them. The console is for
        // command-line tools; other apps ignore it.
        process::Command::new(&command.program)
            .args(&command.args)
            .current_dir(&command.folder)
            .creation_flags(CREATE_NEW_CONSOLE)
            .spawn()
            .map(drop)
    }

    fn stamp(&self, file: &Path) -> Stamp {
        read_stamp(file)
    }

    fn groq_key(&self) -> io::Result<Option<String>> {
        credential::read(GROQ_KEY)
    }

    fn set_groq_key(&self, key: Option<&str>) -> io::Result<()> {
        match key {
            Some(key) => credential::write(GROQ_KEY, key),
            None => credential::delete(GROQ_KEY),
        }
    }

    fn git(&self, folder: &Path, args: &[&str]) -> io::Result<String> {
        // shortcut: waits for git on the calling thread; fine for a short log, move to
        // spawn_blocking if slow drives make it stall.
        // Settings that could start other programs (signature checks, file monitors) are off,
        // git never asks for a password, and no console window flashes.
        let output = process::Command::new("git")
            .arg("-C")
            .arg(folder)
            .args([
                "--no-pager",
                "-c",
                "log.showSignature=false",
                "-c",
                "core.fsmonitor=false",
            ])
            .args(args)
            .env("GIT_TERMINAL_PROMPT", "0")
            .creation_flags(CREATE_NO_WINDOW)
            .output()?;
        if !output.status.success() {
            let error = String::from_utf8_lossy(&output.stderr);
            let first = error.lines().next().unwrap_or("").trim();
            return Err(io::Error::other(
                first.trim_start_matches("fatal: ").to_string(),
            ));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into())
    }
}
