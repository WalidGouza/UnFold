//! Everything that talks to the operating system. Tests swap in a fake, so they never open a window.

use std::{io, os::windows::process::CommandExt, path::Path, process::Command};

pub trait Platform: Send + Sync {
    fn open_folder(&self, folder: &Path) -> io::Result<()>;
    fn open_terminal(&self, folder: &Path) -> io::Result<()>;
}

pub struct Windows;

impl Platform for Windows {
    fn open_folder(&self, folder: &Path) -> io::Result<()> {
        // The trailing separator stops Windows from running a sibling `name.exe` instead of opening `name`.
        open::that_detached(folder.join(""))
    }

    fn open_terminal(&self, folder: &Path) -> io::Result<()> {
        const CREATE_NEW_CONSOLE: u32 = 0x10;
        // The path travels as the working directory, not as an argument: Windows Terminal
        // treats `;` in its arguments as "run another command".
        let windows_terminal = Command::new("wt.exe")
            .args(["-d", "."])
            .current_dir(folder)
            .spawn();
        match windows_terminal {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Command::new("powershell.exe")
                .current_dir(folder)
                .creation_flags(CREATE_NEW_CONSOLE)
                .spawn(),
            result => result,
        }
        .map(drop)
    }
}
