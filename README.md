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
- **Stays on your computer.** There is no account, cloud or tracking. Everything is in a local SQLite file.

![The Storefront workspace, showing its next step, checkpoints, launch profiles and resources](images/workspace.png)

## Status

UnFold is in early development. There is no installer yet, so you run it from source.

- [x] **1. Remember a project:** create, reopen, open the folder and terminal, save checkpoints
- [x] **2. Manage the library:** search, filter, edit, favorite, archive, remove
- [x] **3. Launch a workspace:** open your apps, files and links together with launch profiles
- [ ] **4. Prepare the pilot:** backups, light theme, installer

## Run it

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
| [`src-tauri/src/platform.rs`](src-tauri/src/platform.rs) | Everything that talks to Windows |
| [`src-tauri/migrations/`](src-tauri/migrations) | The database schema |
| [`notices/`](notices) | Licenses of Geist, Lucide and React |

Check your changes:

```powershell
pnpm check
```

The tests use temporary folders and never open a window or an app.

Your projects are saved in `%LOCALAPPDATA%\app.unfold.desktop\unfold.db`. To experiment without touching them, use separate data:

```powershell
pnpm tauri dev --config src-tauri/tauri.test.conf.json
```
