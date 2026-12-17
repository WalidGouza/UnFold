<div align="center">

<img src="src/logo.svg" alt="" width="72">

# UnFold

**Pick up where you left off.**

A Windows desktop app that remembers your projects, where you stopped and what to do next.

![UnFold's project library, with Storefront ready to resume and six project cards](docs/images/library.png)

</div>

Coming back to a project after two weeks usually starts with the same questions: where was I, and what's next? UnFold answers them in one place. When you stop working, you leave a short checkpoint. When you return, it's waiting beside the project's folder and terminal.

## What it does

- **Keeps your projects together.** Point UnFold at a folder you already use. It never renames, moves or edits your files.
- **Starts with the next step.** Each project shows what to do next and where you left off.
- **Finds things quickly.** Search with Ctrl+K, filter by category or status, star favorites and archive what's finished.
- **Keeps every checkpoint.** Browse the history, or reuse an old checkpoint as a new draft.
- **Gets you back to work.** Open the project's folder or a terminal in the right place with one click.
- **Stays on your computer.** There is no account, cloud or tracking. Everything is in a local SQLite file.

![The Storefront workspace, showing its next step, latest checkpoint and history](docs/images/workspace.png)

## Status

UnFold is in early development. There is no installer yet, so you run it from source.

- [x] **1. Remember a project:** create, reopen, open the folder and terminal, save checkpoints
- [x] **2. Manage the library:** search, filter, edit, favorite, archive, remove
- [ ] **3. Launch a workspace:** open your apps, files and links together with launch profiles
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
| [`src-tauri/src/platform.rs`](src-tauri/src/platform.rs) | Everything that talks to Windows |
| [`src-tauri/migrations/`](src-tauri/migrations) | The database schema |
| [`docs/`](docs/PRD.md) | Requirements, interaction guide and mockups |

Check your changes:

```powershell
pnpm build
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
```

The tests use temporary folders and never open a window.

Your projects are saved in `%LOCALAPPDATA%\app.unfold.desktop\unfold.db`. To experiment without touching them, use separate data:

```powershell
pnpm tauri dev --config src-tauri/tauri.test.conf.json
```
