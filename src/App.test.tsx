import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import type { Checkpoint, Project } from "./api";
import { timeAgo } from "./ui";

const { invoke, appWindow } = vi.hoisted(() => ({
  invoke: vi.fn(),
  appWindow: { onCloseRequested: vi.fn(), destroy: vi.fn() },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => appWindow }));

// jsdom may lack modal dialogs, and its version can't trap focus anyway.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};

const storefront: Project = {
  id: 1,
  name: "Storefront",
  rootPath: "D:\\Projects\\Storefront",
  categoryName: "Work",
  categoryColor: "#649AFB",
  status: "active",
  lastActivityAt: Date.now(),
  progress: "Registration works",
  nextStep: "Fix login validation",
};
const checkpoint: Checkpoint = { id: 1, progress: "Connected database", nextStep: "Add login", createdAt: 0 };

let commands: Record<string, (args: any) => unknown>;
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);

beforeEach(() => {
  commands = {
    list_projects: () => [storefront],
    list_categories: () => [{ id: 3, name: "Work", color: "#649AFB" }],
    list_checkpoints: () => [checkpoint],
  };
  invoke.mockReset().mockImplementation(async (name: string, args: unknown) => commands[name]?.(args));
  appWindow.onCloseRequested.mockReset().mockResolvedValue(() => {});
  appWindow.destroy.mockReset();
});
afterEach(cleanup);

async function openWorkspace() {
  await userEvent.click(await screen.findByRole("button", { name: "Storefront" }));
  await screen.findByRole("heading", { name: "Storefront", level: 1 });
}

test("an empty library offers the first project and no Continue", async () => {
  commands.list_projects = () => [];
  render(<App />);
  await screen.findByRole("button", { name: "Add your first project" });
  expect(screen.queryByText("Continue")).toBeNull();
});

test("A03: opening a card runs nothing, and a double-click on Resume dispatches once", async () => {
  render(<App />);
  await openWorkspace();
  expect([...calls("resume_project"), ...calls("open_folder"), ...calls("open_terminal")]).toEqual([]);

  await userEvent.dblClick(screen.getByRole("button", { name: "Resume" }));
  expect(calls("resume_project")).toEqual([["resume_project", { projectId: 1 }]]);
  screen.getByText("Fix login validation");
});

test("the folder name is only suggested, and a duplicate needs a second confirmation", async () => {
  let created: any;
  commands.pick_folder = () => "D:\\Cours\\Été 2026";
  commands.create_project = ({ project }) => {
    if (!project.allowDuplicate) {
      throw {
        kind: "duplicate",
        message: "This folder already belongs to Storefront.",
        projectId: 1,
        projectName: "Storefront",
      };
    }
    created = project;
    return 1;
  };
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "New project" }));
  const name = screen.getByLabelText<HTMLInputElement>("Project name");
  await userEvent.click(screen.getByRole("button", { name: "Browse" }));
  await waitFor(() => expect(name.value).toBe("Été 2026"));
  await userEvent.clear(name);
  await userEvent.type(name, "Data analysis");
  await userEvent.click(screen.getByRole("button", { name: "Browse" }));
  expect(name.value).toBe("Data analysis");

  await userEvent.click(screen.getByRole("button", { name: "Create project" }));
  await screen.findByRole("button", { name: "Open Storefront" });
  expect(created).toBeUndefined();
  await userEvent.click(screen.getByRole("button", { name: "Create anyway" }));
  await waitFor(() => expect(created?.name).toBe("Data analysis"));
});

test("A04: an older checkpoint becomes a draft and saves as a new entry", async () => {
  render(<App />);
  await openWorkspace();
  await userEvent.click(await screen.findByRole("button", { name: /Connected database/ }));
  await userEvent.click(screen.getByRole("button", { name: "Reuse as draft" }));
  await userEvent.click(screen.getByRole("button", { name: "Save checkpoint" }));
  expect(calls("save_checkpoint")[0][1]).toEqual({
    projectId: 1,
    progress: "Connected database",
    nextStep: "Add login",
    status: "active",
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a failed save keeps the draft, and leaving with edits asks first", async () => {
  commands.save_checkpoint = () => {
    throw { kind: "storage", message: "Disk full" };
  };
  render(<App />);
  await openWorkspace();
  await userEvent.click(screen.getByRole("button", { name: "Wrap up" }));
  const next = screen.getByLabelText<HTMLInputElement>("Next step");
  await userEvent.clear(next);
  await userEvent.type(next, "Add a test");
  await userEvent.click(screen.getByRole("button", { name: "Save checkpoint" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Disk full");
  expect(document.activeElement).toBe(alert);
  screen.getByRole("button", { name: "Retry" });

  fireEvent.keyDown(next, { key: "Escape" });
  const stay = screen.getByRole("button", { name: "Stay" });
  await userEvent.click(stay);
  expect(next.value).toBe("Add a test");
  // If React reused this element as the submit button, a real browser would save on "Stay".
  expect(stay.isConnected).toBe(false);

  // Closing the window goes through the same question.
  const event = { preventDefault: vi.fn() };
  appWindow.onCloseRequested.mock.lastCall![0](event);
  expect(event.preventDefault).toHaveBeenCalled();
  const question = await screen.findByRole("group", { name: "Unsaved changes" });
  await userEvent.click(within(question).getByRole("button", { name: "Discard" }));
  expect(appWindow.destroy).toHaveBeenCalled();
});

test("a failed action explains itself and can be retried", async () => {
  commands.open_folder = () => {
    throw { kind: "folderMissing", message: "UnFold can't open D:\\Projects" };
  };
  render(<App />);
  await openWorkspace();
  await userEvent.click(screen.getByRole("button", { name: "Open folder" }));
  await screen.findByText(/can't open/);
  screen.getByText("Registration works");
  commands.open_folder = () => {};
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("relative times", () => {
  const hour = 3_600_000;
  const now = 100 * 24 * hour;
  expect([0, 2, 30, 72].map((hours) => timeAgo(now - hours * hour, now))).toEqual([
    "Just now",
    "2h ago",
    "Yesterday",
    "3d ago",
  ]);
});
