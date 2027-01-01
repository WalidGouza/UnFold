import { Channel, invoke } from "@tauri-apps/api/core";

// These types mirror the Rust structs in src-tauri/src/library.rs, launch.rs and error.rs.

export const statuses = ["active", "paused", "blocked", "completed"] as const;
export type Status = (typeof statuses)[number];

export type Category = { id: number; name: string; color: string };

export const projectTypes = ["software", "data", "writing", "research", "coursework", "design", "other"] as const;
export type ProjectType = (typeof projectTypes)[number];

export type Project = {
  id: number;
  name: string;
  rootPath: string;
  categoryId: number | null;
  categoryName: string | null;
  categoryColor: string | null;
  status: Status;
  cover: number;
  favorite: boolean;
  archived: boolean;
  /** The user agreed to compare chosen files at each checkpoint. */
  trackChanges: boolean;
  /** The user agreed to read the Git state at each checkpoint. */
  gitSnapshots: boolean;
  /** The user agreed that ticked file excerpts and project facts can go to Groq. */
  filesOnline: boolean;
  /** Off: nothing reads its files to describe it, and nothing goes to a model. */
  analysis: boolean;
  /** What the user says it is. Empty without a correction. */
  types: ProjectType[];
  lastActivityAt: number;
  /** Place in the Pinned strip, 1 to 3. */
  pin: number | null;
  progress: string | null;
  nextStep: string | null;
};

export type Checkpoint = {
  id: number;
  progress: string;
  nextStep: string;
  createdAt: number;
  /** What was chosen and why. Empty when none was saved. */
  decision: string;
  decisionPinned: boolean;
  /** The Git state saved with it. `problem` says why it couldn't be read; `head` is empty before the first commit. */
  git: { problem: string | null; branch: string | null; head: string | null; total: number | null; moved: boolean } | null;
};

export type ProjectForm = {
  name: string;
  rootPath: string;
  categoryId: number | null;
  status: Status;
  cover: number;
  allowDuplicate: boolean;
};

/** `replace` pins the new decision and unpins the older ones, whose checkpoints stay as saved. */
export type Pin = "no" | "add" | "replace";

export type Draft = { progress: string; nextStep: string; status: Status; decision: string; pin: Pin };

export type Kind = "file" | "folder" | "app" | "link" | "terminal" | "command";

/** Paths inside the project are relative to its folder. */
export type Item = {
  name: string;
  kind: Kind;
  target: string;
  app: string | null;
  args: string[];
  folder: string;
};

export type Resource = Item & { id: number; problem: string | null; tracked: boolean };

/** Size and date only: the same values can't prove the content is the same. */
export type Change = "metadataChanged" | "noMetadataChange" | "missing" | "unavailable" | "noBaseline";
export type FileChange = { resourceId: number; name: string; change: Change };
export type Action = Item & { id: number; resourceId: number | null };
export type ActionForm = Item & { id: number | null; resourceId: number | null };
export type Profile = { id: number; name: string; isDefault: boolean; actions: Action[] };
export type Setup = { resources: Resource[]; profiles: Profile[] };

export type Command = { program: string; args: string[]; folder: string };

export type LaunchItem = {
  actionId: number;
  name: string;
  kind: Kind;
  target: string;
  /** `skipped`: not run because another action was blocked. `excluded`: left out by the user. */
  state: "ready" | "blocked" | "requested" | "failed" | "skipped" | "excluded";
  message: string | null;
  command: Command | null;
  /** What Windows would be asked to open, once the action passed its checks. */
  detail: string | null;
};

/** What the project's last launch did, without command arguments or program output. */
export type LastRun = {
  ranAt: number;
  profile: string;
  items: Pick<LaunchItem, "actionId" | "name" | "kind" | "state" | "message">[];
};

export type Lighting = "theme" | "localTime" | "morning" | "day" | "evening" | "night";

/** Where Catch me up runs: Ollama on this computer, or Groq online. */
export type Provider = "local" | "groq";

export type Settings = {
  theme: "light" | "dark" | "system";
  lighting: Lighting;
  reduceMotion: boolean;
  terminal: "windowsTerminal" | "powerShell" | "commandPrompt";
  layout: "grid" | "list";
  /** Catch me up, off until turned on. */
  aiRecap: boolean;
  aiModel: string;
  aiProvider: Provider;
  groqModel: string;
  /** Asks GitHub for a newer version at each start. */
  checkUpdates: boolean;
};

/** One generated sentence and the checkpoints it cites. */
export type RecapMode = "quick" | "detailed" | "overview";
/** `note` and `next` are the two fields of a checkpoint draft. Source 0 is what the user typed, and `W1` the first path sent. */
export type Statement = { section?: "progress" | "changes" | "decisions" | "blockers" | "inconsistencies" | "suggestion" | "purpose" | "structure" | "startup" | "questions" | "note" | "next"; text: string; sources: number[]; commits?: string[]; /** `F1` is the first excerpt sent. */ files?: string[]; facts?: number[]; changes?: string[] };
/** What goes to the model. Rust reads the text itself, and refuses what changed since it was shown. */
export type Selection = {
  /** Progress and next step. */
  checkpointIds: number[];
  /** The checkpoints whose decision goes. */
  decisionIds: number[];
  commitIds: string[];
  facts: { id: number; updatedAt: number }[];
  files: { path: string; place: string }[];
  revision: number | null;
  /** Only while wrapping up: the form as it is, and paths of uncommitted changes. */
  draft?: Pick<Draft, "progress" | "nextStep" | "decision">;
  changes?: string[];
};
export type Commit = { id: string; date: string; subject: string };
/** What Git can add to a checkpoint draft. Without `since`, nothing tells old from new, and `why` says so. */
export type Evidence = {
  branch: string | null;
  commits: (Commit & { isNew: boolean })[];
  changes: Since["changes"];
  total: number;
  since: { session: boolean; at: number } | null;
  why: string | null;
};
export type RepositoryReport = {
  branch: string | null;
  commits: { id: string; timestamp: number; subject: string }[];
  changes: { path: string; staged: boolean; unstaged: boolean; conflict: boolean; untracked: boolean; unreadable: boolean }[];
  total: number;
  staged: number;
  unstaged: number;
  conflicts: number;
  untracked: number;
  unreadable: number;
};
/** The repository now, against a checkpoint's Git state. `ahead` and `behind` count commits on each side. */
export type Since = {
  relation: { kind: "same" | "ahead" | "behind" | "diverged" } | { kind: "unavailable"; reason: string };
  ahead: number;
  behind: number;
  savedBranch: string | null;
  savedHead: string | null;
  branch: string | null;
  head: string | null;
  files: {
    path: string;
    oldPath: string | null;
    status: string;
    /** Added and removed. Empty when they can't be counted. */
    lines: [number, number] | null;
    dirtyAtCheckpoint: boolean;
  }[];
  fileTotal: number;
  added: number;
  removed: number;
  uncounted: number;
  /** `already`: same path and status at the checkpoint. */
  changes: (RepositoryReport["changes"][number] & { already: boolean })[];
  total: number;
  unreadable: number;
  savedTruncated: boolean;
};
/** One thing in the project folder, included or skipped, and why. */
export type FolderEntry = {
  path: string;
  kind: "file" | "folder" | "link";
  size: number | null;
  modified: number;
  included: boolean;
  reason: string;
};
/** `partial` says why this isn't the whole folder. */
export type Inventory = { entries: FolderEntry[]; partial: string[]; identity: Identity; sources: Source[] };
/** How much the user agrees to read. Each level includes the ones before. */
export type Level = "quick" | "standard" | "deep";
/** `level` suggests the file from that level on. `needs` is the first level that allows its size. */
export type Source = { path: string; size: number; level: Level | null; needs: Level; why: string; readable: boolean };
/** Likely secrets are already hidden. `place` says where in the file, as in `lines 3–18`. */
export type SourceDocument = {
  path: string;
  fingerprint: string;
  /** What the excerpt at `place` says about the project. */
  claims: Claim[];
  excerpts: { place: string; text: string; cut: boolean }[];
  omitted: number;
  hidden: number;
  problem: string | null;
};
/** Suggested from included names only. `manifests` can be read for dependencies, if the user agrees. */
export type Identity = {
  types: { type: ProjectType; likely: boolean; reason: string; evidence: string[]; total: number }[];
  components: { path: string; tools: { name: string; evidence: string }[] }[];
  manifests: string[];
};
export type Manifest = { path: string; tools: string[]; dependencies: string[]; problem: string | null };
export type FactKind = "purpose" | "component" | "constraint";
/** `about` is a component's folder. Empty is the project folder. */
export type Claim = { kind: FactKind; about: string; text: string; place: string };
export type Fact = { id: number; kind: FactKind; about: string; text: string; updatedAt: number };
export type Freshness = "current" | "changed" | "deleted" | "excluded" | "unreachable";
export type RefreshOutcome = "updated" | "unchanged" | "review" | "deleted" | "excluded" | "failed";
/** `added` files are only named. `partial` means some may be missing from it. */
export type Refreshed = { files: [string, RefreshOutcome][]; added: string[]; partial: boolean };
/** What the user said, and what the files they approved say. Neither replaces the other. */
export type Memory = {
  facts: Fact[];
  analysis: {
    level: Level;
    observedAt: number;
    outdated: boolean;
    sources: { path: string; places: string[]; readAt: number }[];
    claims: (Claim & { id: number; path: string })[];
  } | null;
};
/** A quote from an approved file, and where it is. */
export type Point = { text: string; path: string; place: string };
/** What the approved files say, by fixed rules. Built again each time, and never stored. */
export type Overview = {
  /** Which review of the files this quotes. */
  revision: number;
  types: Identity["types"];
  /** Folders directly in the project, with their file counts. The empty name is the project folder. */
  map: [string, number][];
  entries: string[];
  recent: [string, number][];
  partial: boolean;
  openings: Point[];
  headings: Point[];
  startup: Point[];
  questions: Point[];
  gaps: { missing: string; suggest: string[] }[];
  skipped: { path: string; why: string }[];
  excerpts: Point[];
};
/** One piece that can answer a question. Words found are between U+0001 and U+0002 in `text`. */
export type Piece = {
  key: string;
  kind: "nextStep" | "note" | "decision" | "fact" | "status" | "changes" | "commit" | "claim" | "passage";
  /** Empty is a field the user left blank. */
  text: string;
  path: string;
  title: string;
  place: string;
  at: number | null;
  /** True then, and maybe not now. */
  past: boolean;
  why: string;
};
/** The most relevant first. `gaps` were asked for and aren't there, `omitted` didn't fit the limit. */
export type Gathered = {
  evidence: Piece[];
  gaps: string[];
  omitted: number;
  used: number;
  limit: number;
  files: number;
  passages: number;
  skipped: Overview["skipped"];
  checkedAt: number;
  /** Of the evidence, to ask for an answer from exactly that. */
  stamp: string;
};
/** Sentences whose sources were all sent. Nobody checked that the sources say it. */
export type Answered = {
  claims: {
    basis: "said" | "observed" | "both" | "interpretation" | "recommendation";
    text: string;
    /** Keys of the evidence. */
    evidence: string[];
  }[];
  complete: "yes" | "partly" | "no";
  /** Names and other words of the question that nothing it was given mentions. */
  unknown: string[];
  withheld: number;
  /** Left out of what went to Groq. */
  kept: number;
};
/** Narrows where to look. Without `files`, every approved one. */
export type Scope = { records: boolean; files: string[] | null };
export type GitHistory = { branch: string | null; commits: Commit[] };

export const defaultSettings: Settings = {
  theme: "system",
  lighting: "theme",
  reduceMotion: false,
  terminal: "windowsTerminal",
  layout: "grid",
  aiRecap: false,
  aiModel: "qwen3:4b",
  aiProvider: "local",
  groqModel: "openai/gpt-oss-120b",
  checkUpdates: true,
};

export type BackupSummary = { templates: number; projects: number; checkpoints: number; resources: number; profiles: number };

/** A reusable setup: resources, ordered profile actions, a cover and a suggested category. */
export type Template = { id: number; name: string; categoryId: number | null; cover: number };
/** `review`: it points outside the project, at the web, or carries arguments. */
export type DraftItem = Item & { key: string; review: boolean };
/** `slot` saves it without its target, which each new project fills in. */
export type Choice = "keep" | "slot" | "omit";
export type PreviewItem = { key: string; name: string; kind: Kind; target: string; problem: string | null; usedBy: string[] };
export type TemplatePreview = { duplicate: string | null; items: PreviewItem[] };

/** Where Quick Switch found the text. `sourceId` and `at` belong to that checkpoint, resource or profile. */
export type Hit = {
  projectId: number;
  projectName: string;
  archived: boolean;
  kind: "project" | "nextStep" | "note" | "decision" | "resource" | "profile";
  sourceId: number | null;
  text: string;
  at: number | null;
};

export type AppError =
  | { kind: "duplicate"; message: string; projectId: number; projectName: string }
  | {
      kind:
        | "invalid"
        | "folderMissing"
        | "targetMissing"
        | "noTerminal"
        | "notFound"
        | "archived"
        | "launch"
        | "storage"
        | "recap"
        | "answer"
        | "cancelled"
        | "unknown";
      message: string;
    };

export function toAppError(error: unknown): AppError {
  if (typeof error === "object" && error && "kind" in error) return error as AppError;
  return { kind: "unknown", message: String(error) };
}

export const api = {
  repositoryMarker: (projectId: number) => invoke<boolean>("repository_marker", { projectId }),
  repositoryReport: (projectId: number) => invoke<RepositoryReport>("repository_report", { projectId }),
  listCategories: () => invoke<Category[]>("list_categories"),
  /** Reads names, next steps, notes, resources and profiles saved in UnFold. Changes nothing. */
  search: (text: string, archived: boolean) => invoke<Hit[]>("search", { text, archived }),
  saveCategories: (categories: { id: number | null; name: string }[]) =>
    invoke<void>("save_categories", { categories }),
  listProjects: () => invoke<Project[]>("list_projects"),
  createProject: (project: ProjectForm, nextStep: string) =>
    invoke<number>("create_project", { project, nextStep }),
  updateProject: (projectId: number, project: ProjectForm) =>
    invoke<void>("update_project", { projectId, project }),
  setFavorite: (projectId: number, favorite: boolean) => invoke<void>("set_favorite", { projectId, favorite }),
  setArchived: (projectId: number, archived: boolean) => invoke<void>("set_archived", { projectId, archived }),
  /** The whole Pinned strip, in order. */
  setPins: (projectIds: number[]) => invoke<void>("set_pins", { projectIds }),
  setDecisionPinned: (checkpointId: number, pinned: boolean) =>
    invoke<void>("set_decision_pinned", { checkpointId, pinned }),
  removeProject: (projectId: number) => invoke<void>("remove_project", { projectId }),
  listCheckpoints: (projectId: number) => invoke<Checkpoint[]>("list_checkpoints", { projectId }),
  /** Gives back why the Git state couldn't be saved with it, if there was a problem. */
  saveCheckpoint: (projectId: number, draft: Draft) =>
    invoke<string | null>("save_checkpoint", { projectId, ...draft }),
  openFolder: (projectId: number) => invoke<void>("open_folder", { projectId }),
  openTerminal: (projectId: number) => invoke<void>("open_terminal", { projectId }),
  /**
   * Without a profile, uses the default one. If an action is blocked, nothing opens unless `runAvailable`.
   * `actionIds` limits this run to some of the profile's actions.
   */
  resumeProject: (projectId: number, profileId: number | null, runAvailable: boolean, actionIds: number[] | null = null) =>
    invoke<LaunchItem[]>("resume_project", { projectId, profileId, actionIds, runAvailable }),
  /** The checks Resume would make. Nothing opens or changes. */
  checkSetup: (projectId: number, profileId: number, actionIds: number[]) =>
    invoke<LaunchItem[]>("check_setup", { projectId, profileId, actionIds }),
  lastRun: (projectId: number) => invoke<LastRun | null>("last_run", { projectId }),
  runActions: (projectId: number, actionIds: number[]) =>
    invoke<LaunchItem[]>("run_actions", { projectId, actionIds }),
  approveCommand: (projectId: number, actionId: number, seen: Command) =>
    invoke<void>("approve_command", { projectId, actionId, seen }),
  getSetup: (projectId: number) => invoke<Setup>("get_setup", { projectId }),
  setTracking: (projectId: number, on: boolean) => invoke<void>("set_tracking", { projectId, on }),
  setFilesOnline: (projectId: number, on: boolean) => invoke<void>("set_files_online", { projectId, on }),
  /** Turning it off also stops what is being read or written. */
  setAnalysis: (projectId: number, on: boolean) => invoke<void>("set_analysis", { projectId, on }),
  /** Turning it off forgets the project's saved Git states. */
  setGitSnapshots: (projectId: number, on: boolean) => invoke<void>("set_git_snapshots", { projectId, on }),
  /** Reads the repository only. Never moves the baseline. */
  sinceCheckpoint: (projectId: number, checkpointId: number) => invoke<Since>("since_checkpoint", { projectId, checkpointId }),
  setResourceTracked: (projectId: number, resourceId: number, tracked: boolean) =>
    invoke<void>("set_resource_tracked", { projectId, resourceId, tracked }),
  /** Reads the size and date of the tracked files only. Never moves the baseline. */
  checkChanges: (projectId: number) => invoke<FileChange[]>("check_changes", { projectId }),
  saveResource: (projectId: number, resourceId: number | null, item: Item) =>
    invoke<void>("save_resource", { projectId, resourceId, item }),
  removeResource: (projectId: number, resourceId: number, replacement: number | null, removeActions: boolean) =>
    invoke<void>("remove_resource", { projectId, resourceId, replacement, removeActions }),
  openResource: (projectId: number, resourceId: number) => invoke<void>("open_resource", { projectId, resourceId }),
  saveProfile: (
    projectId: number,
    profileId: number | null,
    profile: { name: string; isDefault: boolean; actions: ActionForm[] },
  ) => invoke<void>("save_profile", { projectId, profileId, profile }),
  /** Asks where to save it. Gives back the file, or nothing if the user cancelled. */
  exportProfile: (projectId: number, profileId: number, name: string) =>
    invoke<string | null>("export_profile", { projectId, profileId, name }),
  /** Asks for a shared profile and adds it. Gives back its name, or nothing if the user cancelled. */
  importProfile: (projectId: number) => invoke<string | null>("import_profile", { projectId }),
  deleteProfile: (projectId: number, profileId: number) => invoke<void>("delete_profile", { projectId, profileId }),
  previewRelink: (projectId: number, folder: string) =>
    invoke<Resource[]>("preview_relink", { projectId, folder }),
  /** The pickers open in `start`. */
  pickFolder: (start?: string) => invoke<string | null>("pick_folder", { start }),
  pickFile: (start?: string) => invoke<string | null>("pick_file", { start }),
  pickProgram: () => invoke<string | null>("pick_program"),
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke<void>("save_settings", { settings }),
  /** The number of a newer version, if there is one. */
  checkUpdate: () => invoke<string | null>("check_update"),
  /** Closes UnFold and opens the new version, so it only returns when that failed. */
  installUpdate: () => invoke<void>("install_update"),
  /** Asks where to save it. Gives back the file, or nothing if the user cancelled. */
  /** Asks where, then writes this exact text. Nothing when the user cancelled. */
  exportHandoff: (name: string, text: string) => invoke<string | null>("export_handoff", { name, text }),
  exportBackup: () => invoke<string | null>("export_backup"),
  pickBackup: () => invoke<string | null>("pick_backup"),
  /** Checks the whole backup and counts what it holds, without changing anything. */
  /** Reads only and keeps nothing. */
  catchMeUp: (projectId: number, selection: Selection, mode: RecapMode | "wrapUp", provider: Provider) =>
    invoke<Statement[]>("catch_me_up", { projectId, selection, mode, provider }),
  /** The key itself never comes back. An empty key deletes the saved one. */
  hasGroqKey: () => invoke<boolean>("has_groq_key"),
  saveGroqKey: (key: string) => invoke<void>("save_groq_key", { key }),
  /** Runs `git log` in the project folder, only when the user asks. */
  gitHistory: (projectId: number) => invoke<GitHistory>("git_history", { projectId }),
  checkpointEvidence: (projectId: number) => invoke<Evidence>("checkpoint_evidence", { projectId }),
  stopRecap: () => invoke<void>("stop_recap"),
  /** Only after the user agreed to list `root`. `scope` is one folder inside it, or empty. */
  listFolder: (projectId: number, root: string, scope: string, onCount: (count: number) => void) => {
    const progress = new Channel<number>();
    progress.onmessage = onCount;
    return invoke<Inventory>("list_folder", { projectId, root, scope, progress });
  },
  stopListing: () => invoke<void>("stop_listing"),
  /** Only the files the user ticked. */
  readManifests: (projectId: number, root: string, paths: string[]) =>
    invoke<Manifest[]>("read_manifests", { projectId, root, paths }),
  /** Excerpts of only the files the user ticked. `stopListing` stops it. */
  previewSources: (projectId: number, root: string, paths: string[], level: Level) =>
    invoke<SourceDocument[]>("preview_sources", { projectId, root, paths, level }),
  projectMemory: (projectId: number) => invoke<Memory>("project_memory", { projectId }),
  /** Opens the approved files again. Null until there are some. */
  projectOverview: (projectId: number, root: string) => invoke<Overview | null>("project_overview", { projectId, root }),
  /** Compares sizes and dates of the remembered files. */
  checkSources: (projectId: number) => invoke<[string, Freshness][]>("check_sources", { projectId }),
  /** Replaces what was remembered with these reviewed excerpts. */
  rememberAnalysis: (
    projectId: number,
    root: string,
    level: Level,
    files: { path: string; fingerprint: string; places: string[] }[],
  ) => invoke<void>("remember_analysis", { projectId, root, level, files }),
  /** Reads only the remembered files that changed, or all of them with `verify`. */
  refreshAnalysis: (projectId: number, root: string, verify: boolean) =>
    invoke<Refreshed>("refresh_analysis", { projectId, root, verify }),
  /** Takes back the approval of one file. */
  /** Reads the approved files that are new or changed first. `stopListing` stops it. */
  findEvidence: (projectId: number, root: string, text: string, scope: Scope) =>
    invoke<Gathered>("find_evidence", { projectId, root, text, scope }),
  /**
   * Asks the model that `provider` names. `stopRecap` stops it. `onDraft` gets all sentences so far:
   * they can still change or go.
   */
  answer: (
    projectId: number,
    root: string,
    text: string,
    scope: Scope,
    stamp: string,
    provider: Provider,
    onDraft: (sentences: string[]) => void,
  ) => {
    const draft = new Channel<string[]>();
    draft.onmessage = onDraft;
    return invoke<Answered>("answer_question", { projectId, root, text, scope, stamp, provider, draft });
  },
  revokeSource: (projectId: number, path: string) => invoke<void>("revoke_source", { projectId, path }),
  forgetAnalysis: (projectId: number) => invoke<void>("forget_analysis", { projectId }),
  addFact: (projectId: number, kind: FactKind, about: string, text: string) =>
    invoke<void>("add_fact", { projectId, kind, about, text }),
  editFact: (projectId: number, factId: number, text: string) =>
    invoke<void>("edit_fact", { projectId, factId, text }),
  removeFact: (projectId: number, factId: number) => invoke<void>("remove_fact", { projectId, factId }),
  /** An empty list removes the correction. */
  setProjectTypes: (projectId: number, types: ProjectType[]) => invoke<void>("set_project_types", { projectId, types }),
  listTemplates: () => invoke<Template[]>("list_templates"),
  templateDraft: (projectId: number) => invoke<DraftItem[]>("template_draft", { projectId }),
  saveTemplate: (projectId: number, name: string, choices: Record<string, Choice>) =>
    invoke<void>("save_template", { projectId, name, choices }),
  deleteTemplate: (templateId: number) => invoke<void>("delete_template", { templateId }),
  /** Reads only: how each item would resolve in `folder`. */
  previewTemplate: (templateId: number, folder: string) => invoke<TemplatePreview>("preview_template", { templateId, folder }),
  /** `fixes` gives an item a new target, or `null` to leave it out. */
  createFromTemplate: (templateId: number, project: ProjectForm, nextStep: string, fixes: Record<string, string | null>) =>
    invoke<number>("create_from_template", { templateId, project, nextStep, fixes }),
  previewBackup: (file: string) => invoke<BackupSummary>("preview_backup", { file }),
  restoreBackup: (file: string) => invoke<BackupSummary>("restore_backup", { file }),
};
