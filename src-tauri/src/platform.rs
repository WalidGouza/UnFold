//! Everything that talks to the operating system. Tests swap in a fake, so they never open a window.

use std::{io, os::windows::process::CommandExt, path::Path, process};

use crate::{launch::Command, settings::Terminal};

const CREATE_NEW_CONSOLE: u32 = 0x10;

pub trait Platform: Send + Sync {
    fn open_folder(&self, folder: &Path) -> io::Result<()>;
    fn open_terminal(&self, folder: &Path, terminal: Terminal) -> io::Result<()>;
    /// Opens a file or web link with the app Windows has for it.
    fn open(&self, target: &str) -> io::Result<()>;
    /// Starts a program without waiting for it to finish.
    fn start(&self, command: &Command) -> io::Result<()>;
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
}
