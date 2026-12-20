//! Everything that talks to the operating system. Tests swap in a fake, so they never open a window.

use std::{fs, io, os::windows::process::CommandExt, path::Path, process, time::UNIX_EPOCH};

use crate::{changes::Stamp, launch::Command, settings::Terminal};

const CREATE_NEW_CONSOLE: u32 = 0x10;

pub trait Platform: Send + Sync {
    fn open_folder(&self, folder: &Path) -> io::Result<()>;
    fn open_terminal(&self, folder: &Path, terminal: Terminal) -> io::Result<()>;
    /// Opens a file or web link with the app Windows has for it.
    fn open(&self, target: &str) -> io::Result<()>;
    /// Starts a program without waiting for it to finish.
    fn start(&self, command: &Command) -> io::Result<()>;
    /// Reads one file's size and date, never its contents.
    fn stamp(&self, file: &Path) -> Stamp;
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
}
