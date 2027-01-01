<div align="center">

<img src="src/logo.svg" alt="" width="72">

# UnFold

**Pick up where you left off.**

A Windows desktop app that remembers your projects, where you stopped and what to do next.

![UnFold's project library, with Storefront ready to resume and six project cards](images/library.png)

</div>

Coming back to a project after two weeks usually starts with the same questions: where was I, and what's next? UnFold answers them in one place. When you stop working, you leave a short checkpoint. When you return, it's waiting beside the project's folder and terminal.

## What it does

- **Keeps your projects together.** Point UnFold at a folder you already use. It never renames, moves or edits your files, and if you move the folder you can point the project at its new place.
- **Starts with the next step.** Each project shows what to do next and where you left off.
- **Finds things quickly.** Search with Ctrl+K, filter by category or status, star favorites and archive what's finished.
- **Keeps every checkpoint.** Browse the history, or reuse an old checkpoint as a new draft.
- **Opens what you need.** A launch profile opens your folders, files, apps, links and terminal in order when you press Resume. UnFold checks everything first, tells you what's missing, and can retry one failed action without reopening the rest.
- **Asks before it runs a command.** You see the exact program, arguments and folder, and approve them again whenever they change.
- **Stays on your computer.** There is no account, cloud or tracking. Everything is in a local SQLite file, and you can export it as a backup and restore it. When it starts, UnFold asks GitHub for a newer version, which you can turn off in Settings. A restore never opens anything: restored profiles wait for your review.
- **Fits your setup.** Light, dark or system theme, banner lighting that can follow your clock, reduced motion, and the terminal you prefer.

![The Storefront workspace, showing its next step, checkpoints, launch profiles and resources](images/workspace.png)

## Status

UnFold is ready for a personal pilot.

- [x] **1. Remember a project:** create, reopen, open the folder and terminal, save checkpoints
- [x] **2. Manage the library:** search, filter, edit, favorite, archive, remove
- [x] **3. Launch a workspace:** open your apps, files and links together with launch profiles
- [x] **4. Prepare the pilot:** backups, light theme, settings, installer

## Install it

Download the `-setup.exe` file from the [latest release](https://github.com/WalidGouza/UnFold/releases/latest) and run it. It installs for your Windows account only and needs no administrator rights. Windows may warn about an unknown publisher, because the installer has no paid certificate.

UnFold tells you when a newer version exists, and installs it when you choose to. Your projects stay.

To build the installer yourself:

```powershell
pnpm install
pnpm tauri build
```

The installer is `src-tauri\target\release\bundle\nsis\UnFold_<version>_x64-setup.exe`.

## Publish a new version

Installed copies only accept updates signed with UnFold's own key. Set it up once:

1. Create the key, and back up the file and its password. Without them, installed copies can't be updated any more.

   ```powershell
   pnpm tauri signer generate -w $HOME\.tauri\unfold.key
   ```

2. Put the content of `unfold.key.pub` in `pubkey` in `src-tauri/tauri.conf.json`.
3. Save the key and its password as secrets of the GitHub repository, with the [GitHub CLI](https://cli.github.com). The second command asks for the password.

   ```powershell
   gh secret set TAURI_SIGNING_PRIVATE_KEY --body (Get-Content $HOME\.tauri\unfold.key -Raw -ErrorAction Stop).Trim()
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   ```

Then, for each version: raise `version` in `package.json`, run `pnpm check`, commit, and push a tag with the same number.

```powershell
git tag v0.2.2
git push origin v0.2.2
```

GitHub [builds, signs and publishes it](.github/workflows/release.yml), and UnFold offers it the next time it starts.

## Run it from source

You need Windows, [Node.js](https://nodejs.org), [pnpm](https://pnpm.io), [Rust](https://rustup.rs) and the [Visual Studio C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/).

```powershell
pnpm install
pnpm tauri dev
```

The first start compiles the Rust code and takes a few minutes.

## Development

Built with [Tauri 2](https://tauri.app), Rust, SQLx and SQLite, with a React and TypeScript interface.

| Path | Contents |
|---|---|
| [`src/`](src) | The interface |
| [`src-tauri/src/library.rs`](src-tauri/src/library.rs) | Projects, checkpoints and their rules |
| [`src-tauri/src/launch.rs`](src-tauri/src/launch.rs) | Resources, launch profiles and the checks before anything opens |
| [`src-tauri/src/settings.rs`](src-tauri/src/settings.rs) | Preferences, backup and restore |
| [`src-tauri/src/platform.rs`](src-tauri/src/platform.rs) | Everything that talks to Windows |
| [`src-tauri/migrations/`](src-tauri/migrations) | The database schema |
| [`notices/`](notices) | Licenses of Geist, Lucide and React |

Check your changes:

```powershell
pnpm check
```

The tests use temporary folders and never open a window or an app.

Your projects are saved in `%LOCALAPPDATA%\app.unfold.desktop\unfold.db`. Before an update changes its format, and before a restore, UnFold keeps a copy beside it. To experiment without touching them, use separate data:

```powershell
pnpm tauri dev --config src-tauri/tauri.test.conf.json
```
