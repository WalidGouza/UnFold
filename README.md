# UnFold

Pick up where you left off. A local Windows app that remembers your projects and where you stopped.

Requirements, scope and mockups are in [docs/](docs/PRD.md). Milestone 1 is implemented.

## Run it

Needs Node, pnpm, Rust (stable, MSVC) and the Visual Studio C++ Build Tools.

```powershell
pnpm install
pnpm tauri dev
```

## Check it

```powershell
pnpm build
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml
```

Tests use temporary folders and a fake platform, so they never open a window.

Your data is in `%LOCALAPPDATA%\app.unfold.desktop\unfold.db`. To try things on separate data:

```powershell
pnpm tauri dev --config src-tauri/tauri.test.conf.json
```
