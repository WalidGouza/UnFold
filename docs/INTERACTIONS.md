# Interaction guide

## Frames and navigation

- 00 is the identity reference. Use the folded U once in the wordmark. The sidebar logo links to the library.
- 01, 02 and 09 share one library query, sort order, selection and view preference. Ctrl+K focuses search. Escape clears search when no dialog is open. Search names and next steps. Category, status, favorites and archive are query filters. Preserve scroll position on return.
- 03 opens from New project. Browse pre-fills the display name until the user edits it. Check directory access again on submit. The Storefront entry behind the dialog is illustrative. Warn about a duplicate path before inserting. Store an optional initial next step as a checkpoint. Do not create or rename folders.
- 04 opens from a card or row. Selecting it never launches tools. Expose Resume, Open folder and Favorite on focus as well as hover. Resume with no profile opens the workspace and directory. A temporary profile selection stays synchronized in both selectors, then resets after dispatch. Manage profiles via the gear, resources via the plus control or section heading. Select a history entry to read it or copy it to a fresh draft.
- 05 opens for an existing or new profile. Add action first selects the kind, then a target and any parameters. Require unique names per project. Support both handles and keyboard Move up / Move down. Saving only persists. On Resume, show individual results and disable duplicate dispatch. Expose an explicit retry for failed actions. Opening localhost may require a separate manual retry.
- 06 accepts name, kind, target and optional app association. Validate the target by kind. The overflow menu offers Open, Edit and Remove. Preview affected profiles before removal. A PDF and an Excel workbook must work without developer tools.
- 07 pre-fills the latest values. A save adds history, updates the library and closes the dialog. Keep a deliberately empty next step empty. Never close other apps. A write failure leaves the dialog and draft intact.
- 08 persists each preference. Follow system theme while System is selected. Honor reduced motion from either the OS or the app. Validate restore data, show counts and confirm replacement. After restore require review before launch.
- 09 uses the same component tree as 01. Keep the cover dark and its copy white in both themes.

## States beyond the images

| Trigger | Expected behavior |
|---|---|
| Empty collection | Offer Add your first project. Hide Continue. |
| No matches | Retain query and offer Clear filters. |
| Missing root | Block all profile actions. Offer Locate folder, Retry and Cancel. Preserve independent resources and notes. |
| Invalid items | List affected actions. Offer Edit, Cancel or Run available actions. |
| Command review | Show executable, individual arguments and directory. A change invalidates prior approval. Pass stored IDs through the bridge. |
| Duplicate Resume | Ignore repeated activation while dispatching. Report requested, failed or skipped for each action. |
| Dirty dialog | Offer Save, Discard or Stay. Trap focus while open and restore focus on close. |
| Archive | Restore before launching. Removing metadata must leave all files intact. |
| Invalid backup | Keep the current database unchanged. Explain the validation error. |

## Layout and QA

Use the 1586 × 992 library reference for proportions. Tokens are proposed CSS values rather than pixel measurements of the PNGs. Let the grid fit available width with one to three columns. Stack workspace sections when two columns no longer fit. Collapse the rail before hiding any primary action. Keep dialog footers reachable with a scrollable body. Check keyboard navigation, focus, readable contrast, zoom, narrow widths, long paths and names, both themes and missing artwork. Include category text in card and row metadata as required by LIB-04, even though the examples show categories primarily in the sidebar. For status use both a dot and a label. Archive stays independent of status.
