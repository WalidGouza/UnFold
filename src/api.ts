import { invoke } from "@tauri-apps/api/core";

// These types mirror the Rust structs in src-tauri/src/library.rs and error.rs.

export const statuses = ["active", "paused", "blocked", "completed"] as const;
export type Status = (typeof statuses)[number];

export type Category = { id: number; name: string; color: string };

export type Project = {
  id: number;
  name: string;
  rootPath: string;
  categoryName: string | null;
  categoryColor: string | null;
  status: Status;
  lastActivityAt: number;
  progress: string | null;
  nextStep: string | null;
};

export type Checkpoint = { id: number; progress: string; nextStep: string; createdAt: number };

export type NewProject = {
  name: string;
  rootPath: string;
  categoryId: number | null;
  status: Status;
  nextStep: string;
  allowDuplicate: boolean;
};

export type Draft = { progress: string; nextStep: string; status: Status };

export type AppError =
  | { kind: "duplicate"; message: string; projectId: number; projectName: string }
  | { kind: "invalid" | "folderMissing" | "notFound" | "launch" | "storage" | "unknown"; message: string };

export function toAppError(error: unknown): AppError {
  if (typeof error === "object" && error && "kind" in error) return error as AppError;
  return { kind: "unknown", message: String(error) };
}

export const api = {
  listCategories: () => invoke<Category[]>("list_categories"),
  listProjects: () => invoke<Project[]>("list_projects"),
  createProject: (project: NewProject) => invoke<number>("create_project", { project }),
  listCheckpoints: (projectId: number) => invoke<Checkpoint[]>("list_checkpoints", { projectId }),
  saveCheckpoint: (projectId: number, draft: Draft) =>
    invoke<void>("save_checkpoint", { projectId, ...draft }),
  openFolder: (projectId: number) => invoke<void>("open_folder", { projectId }),
  openTerminal: (projectId: number) => invoke<void>("open_terminal", { projectId }),
  resumeProject: (projectId: number) => invoke<void>("resume_project", { projectId }),
  pickFolder: () => invoke<string | null>("pick_folder"),
};
