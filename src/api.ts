import { invoke } from "@tauri-apps/api/core";

// These types mirror the Rust structs in src-tauri/src/library.rs and error.rs.

export const statuses = ["active", "paused", "blocked", "completed"] as const;
export type Status = (typeof statuses)[number];

export type Category = { id: number; name: string; color: string };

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
  cover: number;
  nextStep: string;
  allowDuplicate: boolean;
};

export type ProjectChanges = Pick<Project, "name" | "categoryId" | "status" | "cover">;

export type Draft = { progress: string; nextStep: string; status: Status };

export type AppError =
  | { kind: "duplicate"; message: string; projectId: number; projectName: string }
  | { kind: "invalid" | "folderMissing" | "notFound" | "archived" | "launch" | "storage" | "unknown"; message: string };

export function toAppError(error: unknown): AppError {
  if (typeof error === "object" && error && "kind" in error) return error as AppError;
  return { kind: "unknown", message: String(error) };
}

export const api = {
  listCategories: () => invoke<Category[]>("list_categories"),
  saveCategories: (categories: { id: number | null; name: string }[]) =>
    invoke<void>("save_categories", { categories }),
  listProjects: () => invoke<Project[]>("list_projects"),
  createProject: (project: NewProject) => invoke<number>("create_project", { project }),
  updateProject: (projectId: number, changes: ProjectChanges) =>
    invoke<void>("update_project", { projectId, ...changes }),
  setFavorite: (projectId: number, favorite: boolean) => invoke<void>("set_favorite", { projectId, favorite }),
  setArchived: (projectId: number, archived: boolean) => invoke<void>("set_archived", { projectId, archived }),
  removeProject: (projectId: number) => invoke<void>("remove_project", { projectId }),
  listCheckpoints: (projectId: number) => invoke<Checkpoint[]>("list_checkpoints", { projectId }),
  saveCheckpoint: (projectId: number, draft: Draft) =>
    invoke<void>("save_checkpoint", { projectId, ...draft }),
  openFolder: (projectId: number) => invoke<void>("open_folder", { projectId }),
  openTerminal: (projectId: number) => invoke<void>("open_terminal", { projectId }),
  resumeProject: (projectId: number) => invoke<void>("resume_project", { projectId }),
  pickFolder: () => invoke<string | null>("pick_folder"),
};
