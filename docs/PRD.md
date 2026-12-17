# UnFold · Product requirements

**Pick up where you left off.**

Draft 0.1 · 16 December 2026 · Desktop MVP · Proposed repository location `docs/PRD.md`

## 1. Product promise

After two weeks away, someone should be able to find a project, see the last decision they made, identify the first thing to do and open the tools for that work in one click. When they stop, a short checkpoint should make the next return easier.

UnFold stores what the user tells it and opens resources they configure. It does not reconstruct unsaved documents, window positions, terminal history or arbitrary application state.

### Basis and decision status

This draft translates the founder's project brief, MVP discussion, stack selection and UnFold identity review into proposed behavior. Examples are fictional. No performance or usability results are claimed.

| Status | Decisions |
|---|---|
| Agreed direction | Personal daily use first, portfolio quality, possible commercial release. Local project library, checkpoints with history, next step, folder and terminal access, reusable resources and multiple manual launch profiles. |
| Working identity | UnFold, with the folded U as the first letter. Commercial name clearance remains open. |
| Proposed defaults | Windows first. Library doubles as Home. Each project has one existing root folder. A default profile makes Resume a single click. Archive is separate from status. Wrap up saves context without closing apps. |
| Review after the pilot | Need for folderless projects, separate dashboard, cross-platform support and automation. |

Unless marked as later or optional, the following requirements define the proposed v1 release.

## 2. Two workflows the product must serve

### Developer returning to Storefront

The library card says **Fix login validation**. The latest checkpoint explains that registration works and login rejects a valid token. The developer selects **Resume**. The Development profile opens the project in VS Code, starts Docker Desktop and opens the local site. The site can still be unavailable while Docker starts. The user can reopen just the site. A Testing profile opens a different set of tools.

At the end of the session the developer records “Fixed token expiry handling” and “Add a test for expired tokens.” The next visit starts with that test.

### Student returning to Data analysis

The student filters by University and sees **Review outliers**. The Analysis profile opens the workbook in Excel, a reference PDF and the course page. The student opens the data folder separately. After class they save which rows they excluded and what still needs checking. No terminal, repository or command configuration is required.

## 3. Interaction model

| Surface | What the user sees | Primary action |
|---|---|---|
| Library | Recent projects, search, category and status filters, grid/list switch, New project | Resume a project directly |
| Workspace | Next step, latest checkpoint, status, folder, profile selector, resources and history | Resume with the selected profile |
| Profile editor | Ordered actions, resolved targets, default choice and validation errors | Save profile |
| Wrap up | Current context, editable progress and next step, optional status change | Save checkpoint |
| Settings | Theme, default terminal, backup and restore | Manage local preferences and data |

Favorites and Archive are filtered library views. Opening a card shows the workspace without running anything. The separate Resume button launches the default profile and displays the workspace with the next step visible. Keyboard users must be able to reach these actions independently.

### First launch

1. Show an empty library with **Add your first project**. No account or onboarding wizard.
2. Select an existing folder. Prefill its name, allow editing, default to Active and allow an uncategorized project.
3. Save immediately. The workspace offers **Add next step** and **Create launch profile**. Both are optional.
4. Until a profile exists, Resume opens the workspace and its folder. Explain this fallback beside the button.

## 4. Functional requirements

### LIB · Projects and discovery

- **LIB-01** Create, rename, edit and relink a project. Require a nonblank name and an accessible directory on creation or relinking. Warn on a duplicate folder and offer to open the existing project. Never rename or move the physical directory.
- **LIB-02** Support Active, Paused, Blocked and Completed. Only an explicit user selection changes status. Allow one editable category per project. Seed Personal, University and Work. Removing a category leaves its projects uncategorized.
- **LIB-03** Search names and current next steps without case sensitivity. Combine text, category and status filters by intersection. Provide Clear filters. Distinguish an empty library from no matches.
- **LIB-04** Cards and list rows show name, category, labeled status, last activity and next step. Fall back to a checkpoint excerpt, then “No checkpoint yet.” Keep full text in the workspace. Sort newest activity first. Count creation, a successful Resume dispatch and saving a checkpoint as activity. Viewing, searching and starring leave this timestamp unchanged.
- **LIB-05** Allow favorites, archive and restore. Archive hides a project from normal views and preserves status, history and profiles. Require restore before launching it. Permanent removal requires confirmation identifying the project and local records to be erased. Project files and installed applications remain untouched.

### CTX · Checkpoints

- **CTX-01** Put **Next step** above **Where I left off**. Allow either field to be empty. Keep the next step to one line and support multiline progress notes.
- **CTX-02** Save both fields as a timestamped snapshot in one transaction. Require at least one nonblank field for a new checkpoint. Allow status changes separately. An intentionally cleared next step must stay empty. Never silently repopulate it from history.
- **CTX-03** Show newest snapshots first. Reusing an older snapshot copies it into an editable draft. Saving creates a new entry. Cancellation preserves all saved snapshots.
- **CTX-04** Wrap up is available even when work began outside UnFold. Save the checkpoint and any selected status change together. Keep external tools running. On failure retain the draft and offer Retry. On navigation or exit with unsaved edits, offer Save, Discard or Stay.

### RES · Directory and resources

- **RES-01** Open the folder, copy its path or open the configured terminal with the project root as working directory. If no terminal is available, offer to choose one.
- **RES-02** Add, rename, open and remove named files, subfolders, applications and HTTP(S) links. Permit an explicit app for a file or folder, such as Excel for a workbook or VS Code for the root. Otherwise use the system default.
- **RES-03** Store project-contained targets relative to the root. Preserve external absolute targets. Relinking previews affected references, revalidates targets and flags unresolved items. Never search for or execute a guessed replacement.
- **RES-04** Before removing a referenced resource, list affected profiles. Require replacement or explicit removal of those actions. If a profile becomes empty, disable it and ask the user to choose a valid default or use the folder fallback.

### RUN · Launch profiles

- **RUN-01** Create, rename, duplicate, reorder actions in and delete named profiles. Require a unique name within the project and at least one valid action to enable a profile. First valid profile becomes default. A one-time selection does not change that default.
- **RUN-02** Build actions from resources or add them inline. Support opening a file, folder, URL, app, terminal, a target in a selected app, or an explicitly approved executable with separate arguments and working directory. Provide Move up and Move down controls in addition to any drag handles.
- **RUN-03** Before launch, resolve the project root, targets and approvals. A missing root blocks the bundle before any action starts. Offer Locate folder, Retry and Cancel. Keep notes, history and independently accessible resources available.
- **RUN-04** If only individual actions are invalid, show the affected items before dispatch. Offer Edit, Cancel or Run available actions. Never silently skip an action. Disable repeated launch clicks while dispatch is in progress.
- **RUN-05** Dispatch in displayed order. A successful handoff means that the operating system accepted the request. It does not guarantee the application or service is ready. Do not wait for a desktop app to exit. A runtime failure leaves independent actions eligible to run.
- **RUN-06** Show a result for each action, distinguishing requested, failed and skipped. Display a reason and remedy for failures. Retry failed actions only on explicit request and revalidate them first. Allow an individual successful handoff to be repeated manually, for example when localhost becomes ready.

### DATA · Local ownership and execution boundaries

- **DATA-01** Store project metadata, preferences, checkpoints and profile definitions locally. Support offline use of all local features. Web links and external apps may need connectivity. No accounts, analytics uploads, background directory scans or automatic startup launches.
- **DATA-02** The Rust backend resolves stored action IDs and validates targets. Keep arbitrary shell text out of the UI bridge. Treat notes as plain text. Allow only HTTP(S) web links. Show the resolved executable, arguments and working directory for explicit command approval. Invalidate approval when these change. Reject shell-interpreter command strings in v1. Do not store credentials in profiles.
- **DATA-03** Export a versioned local backup of metadata and settings. Explain that it includes notes and paths and excludes actual project files and execution approvals. Validate a restore before applying it. Show counts, require confirmation of replacement and preserve a rollback copy. Invalid or unsupported backups leave current data intact.
- **DATA-04** Restoring never launches anything. Require review of restored launch targets before first execution and fresh command approvals. Missing folders remain listed for repair. Failed storage migrations preserve a recoverable copy and show an actionable error.

## 5. Experience and implementation constraints

Use the folded U once in the wordmark and alone in the taskbar. Start with midnight #101322, indigo #4954EB and periwinkle #A1B3FF. Use Geist for interface text and Geist Mono for paths and arguments. Provide light, dark and system themes. Validate contrast in each. Pair colors with text or icons, keep focus visible and honor reduced motion. Animations must never delay Resume.

Use Tauri 2, React, TypeScript and Vite. Rust owns storage and native actions. Use SQLite through SQLx with migrations. Keep operating system differences behind a platform module. UI preferences may use Zustand. Persisted project records have one authoritative copy in SQLite. Use stable IDs for references, including when names change.

## 6. Acceptance scenarios

Run on a disposable project and test profile. These scenarios are specifications, not completed test results.

| ID | Action | Observable pass condition |
|---|---|---|
| A01 | Create a project in a folder with spaces and accented characters, save a note, quit and reopen offline. | Name, path and note survive. Folder and terminal open at the chosen location. |
| A02 | Filter by University and Paused, search a next step, then clear filters. | Only matching records appear first. Clearing restores all unarchived records. |
| A03 | Open a card, then select Resume with no profile. | Viewing runs nothing. Resume opens the folder once and keeps context visible. |
| A04 | Save two checkpoints, clear the next step in the second and reuse the first. | The second shows an empty next step. Saving the reused draft produces a third record. |
| A05 | Set Development as default, run Testing once, then Resume from Library. | Only Testing runs first. Development runs next, exactly once. |
| A06 | Move the root directory, try Resume, then relink. | No action starts before repair. Relative targets follow the new root. External references stay unchanged. |
| A07 | Remove one app from a three-action profile and choose Run available actions. | Two valid actions dispatch. Repairing and retrying the missing item leaves those two untouched. |
| A08 | Double-click Resume and simulate an app launch failure after validation. | One run is created. The failed action is identified. Other independent actions are dispatched once. |
| A09 | Change an approved command argument and cancel the new approval. | The changed command never runs. An unsupported URL scheme is also rejected. |
| A10 | Simulate a failed checkpoint write during Wrap up. | Draft remains editable, old history and status survive, and external tools remain open. |
| A11 | Archive, restore and permanently remove a test project. | The library updates correctly after each step. A sentinel file in the original directory remains byte-for-byte unchanged. |
| A12 | Restore an invalid backup, then a valid backup. | Invalid input changes nothing. Valid input restores metadata without launching anything or carrying over approval. |
| A13 | Complete creation, profile reordering, Resume and Wrap up by keyboard in each theme. | Focus stays visible and returns to the invoking control after a dialog closes. |

## 7. Delivery sequence

| Milestone | Demonstration | Verification |
|---|---|---|
| 1 · Remember a project | Create, persist, reopen, open folder and terminal, save a checkpoint and recover history. | A01, A03, A04 |
| 2 · Manage the library | Search, filter, edit, favorite, archive and remove. Handle failed saves. | A02, A10, A11 |
| 3 · Launch a workspace | Configure resources, profiles and approvals. Repair paths and retry partial failures. | A05–A09 |
| 4 · Prepare the pilot | Verify backup recovery, keyboard use, themes and installation on a clean Windows account. | A12, A13 and rerun the entire suite |

For each milestone, use Rust tests for persistence and execution rules, frontend tests for interactions and a manual Windows check for actual application handoffs. Record what was tested and any failures. Never run real user profiles in automated tests.

## 8. Pilot and scope boundary

Run a two-week personal pilot with at least one development project and one university project. Record the following manually for ten returns, including some after several days away. These are proposed decision thresholds.

- On at least eight returns, identify the next action within ten seconds of opening the library.
- On at least eight returns, request all intended tools with one Resume click. Record external app startup time separately.
- Save a useful checkpoint within thirty seconds on at least eight of ten wrap-ups.
- Investigate every unexpected launch, missing checkpoint or damaged reference before expanding the pilot.

If recovery is slow, check whether the last checkpoint was useful and visible. If setup is slow, identify the specific missing action or service dependency. Prioritize improvements from those observations.

**Later candidates** include Git and recent-file signals, dependency and readiness checks, controlled Docker teardown, session duration, project templates, a command palette, stale-project reminders and deadline views.

**Outside v1** are team collaboration, accounts, cloud sync, billing, AI-generated checkpoints, Kanban boards, Gantt charts, task hierarchies and automatic restoration of live operating-system sessions.
