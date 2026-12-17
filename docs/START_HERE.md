# UnFold desktop handoff

Open deck.html offline to review ten slides. Use Left and Right, click a screenshot for the full PNG, or print in landscape. The mockups illustrate the interface. They do not run the product.

## First prompt for Claude Code

Read START_HERE.md, PRD.md, INTERACTIONS.md, screens.json and tokens.json. Inspect the PNGs for grid, new project, workspace and wrap up. Inspect the existing repo and preserve its conventions and unrelated work. Outline a short plan and implement milestone 1 of PRD section 7 only. If starting fresh, use pnpm, Tauri 2, React, TypeScript, Vite and Rust with SQLx and SQLite. Use a real local database and native folder chooser. Build a minimal library for reopening projects. Keep launch profiles and other later features out of this first change. Use disposable test data and mock operating system calls in tests. Never launch the sample targets. Run relevant checks and report changed files, test outcomes, missing prerequisites and a short explanation of one Rust ownership or error-handling decision. Stop after the milestone review.

## How to use the files

1. PRD.md defines behavior and scope. All 13 acceptance scenarios are proposed checks. The four milestone groups are in section 7.
2. INTERACTIONS.md specifies UI states and reconciles visual details with the PRD. The Windows starting point and layout measurements are proposed defaults.
3. screens.json pairs every screenshot with slide copy and PRD references. The brand image is a visual reference. Use 01-grid and 04-workspace as the visual baseline when generated details vary.
4. tokens.json gives proposed CSS values. Recreate the interface as accessible components. Keep images for reference only. Do not ship full screenshots as UI. Final vector artwork, covers and font files are separate production tasks.

Suggested UI tools include Tailwind, shadcn/ui, Lucide, React Hook Form and Zod. Introduce Zustand or Motion only where needed. Use Vitest and Rust tests. Avoid extra services, remote analytics, automatic startup actions and shell-string execution. Keep examples fictional. No third-party service credentials are included.
