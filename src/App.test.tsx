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
  categoryId: 3,
  categoryName: "Work",
  categoryColor: "#649AFB",
  status: "active",
  cover: 0,
  favorite: false,
  archived: false,
  lastActivityAt: Date.now(),
  progress: "Registration works",
  nextStep: "Fix login validation",
};
const checkpoint: Checkpoint = { id: 1, progress: "Connected database", nextStep: "Add login", createdAt: 0 };

let commands: Record<string, (args: any) => unknown>;
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);

beforeEach(() => {
  localStorage.clear();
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

const openMenu = async (name: string) =>
  userEvent.click(await screen.findByRole("button", { name: `Actions for ${name}` }));

async function openWorkspace() {
  await userEvent.click(await screen.findByRole("button", { name: "Storefront" }));
  await screen.findByRole("heading", { name: "Storefront", level: 1 });
}

test("an empty library offers the first project and no Continue", async () => {
  commands.list_projects = () => [];
  render(<App />);
  await screen.findByRole("button", { name: "Add your first project" });
  expect(screen.queryByText(/^Continue/)).toBeNull();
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

const samples: Project[] = [
  storefront,
  { ...storefront, id: 2, name: "Data analysis", categoryId: 2, status: "paused", nextStep: "Review OUTLIERS" },
  { ...storefront, id: 3, name: "Thesis", categoryId: 2, status: "paused", nextStep: "Check citations" },
  { ...storefront, id: 4, name: "Outlier report", categoryId: 2, nextStep: null, favorite: true },
  { ...storefront, id: 5, name: "Old outliers", categoryId: 2, status: "paused", archived: true },
];
const listed = () => screen.queryAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);

test("A02: search, category and status combine, and clearing restores every unarchived project", async () => {
  commands.list_projects = () => samples;
  commands.list_categories = () => [{ id: 2, name: "University", color: "#41D285" }];
  render(<App />);
  await screen.findByText(/^Continue/);
  const everything = ["Storefront", "Data analysis", "Thesis", "Outlier report"];
  expect(listed()).toEqual(everything);

  await userEvent.keyboard("{Control>}k{/Control}outlier");
  expect(listed()).toEqual(["Data analysis", "Outlier report"]);
  expect(screen.queryByText(/^Continue/)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "University" }));
  await userEvent.selectOptions(screen.getByLabelText("Status"), "paused");
  expect(listed()).toEqual(["Data analysis"]);

  // Switching the layout keeps the query.
  await userEvent.click(screen.getByRole("button", { name: "List" }));
  expect(listed()).toEqual(["Data analysis"]);
  expect(localStorage.layout).toBe("list");

  await userEvent.selectOptions(screen.getByLabelText("Status"), "blocked");
  screen.getByText(/No matching projects/);
  expect(screen.getByLabelText<HTMLInputElement>("Search projects").value).toBe("outlier");
  await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(listed()).toEqual(everything);

  await userEvent.selectOptions(screen.getByLabelText("Sort by"), "name");
  expect(listed()).toEqual(["Data analysis", "Outlier report", "Storefront", "Thesis"]);
  await userEvent.click(screen.getByRole("button", { name: "Favorites" }));
  expect(listed()).toEqual(["Outlier report"]);
  await userEvent.click(screen.getByRole("button", { name: "Archive" }));
  expect(listed()).toEqual(["Old outliers"]);
  await openMenu("Old outliers");
  screen.getByRole("button", { name: "Restore" });
  expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
});

test("typing in the search box from a workspace returns to the library and keeps focus", async () => {
  commands.list_projects = () => samples;
  render(<App />);
  await openWorkspace();
  const search = screen.getByLabelText<HTMLInputElement>("Search projects");
  await userEvent.type(search, "thes");
  expect(search.value).toBe("thes");
  expect(listed()).toEqual(["Thesis"]);
  await userEvent.keyboard("{Escape}");
  expect(search.value).toBe("");
});

test("A11: archive, restore, then remove only after confirmation", async () => {
  let project: Project | null = storefront;
  commands.list_projects = () => (project ? [project] : []);
  commands.set_archived = ({ archived }) => void (project = { ...storefront, archived });
  commands.remove_project = () => void (project = null);
  render(<App />);
  await openWorkspace();
  const workspace = within(screen.getByRole("main"));

  await openMenu("Storefront");
  await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Archive" }));
  await screen.findByText("Project archived");
  await workspace.findByText(/This project is archived/);
  expect(workspace.queryByRole("button", { name: "Resume" })).toBeNull();
  await userEvent.click(workspace.getByRole("button", { name: "Restore" }));
  await workspace.findByRole("button", { name: "Resume" });

  await openMenu("Storefront");
  await userEvent.click(screen.getByRole("button", { name: "Remove project" }));
  const dialog = within(screen.getByRole("dialog", { name: "Remove Storefront?" }));
  await dialog.findByText(/1 checkpoint\./);
  dialog.getByText("D:\\Projects\\Storefront");
  expect(calls("remove_project")).toEqual([]);
  await userEvent.click(dialog.getByRole("button", { name: "Remove permanently" }));
  await screen.findByRole("button", { name: "Add your first project" });
  expect(calls("remove_project")).toEqual([["remove_project", { projectId: 1 }]]);
});

test("a failed edit keeps the changes for a retry", async () => {
  commands.update_project = () => {
    throw { kind: "storage", message: "Disk full" };
  };
  render(<App />);
  await openMenu("Storefront");
  await userEvent.click(screen.getByRole("button", { name: "Edit project" }));
  await userEvent.click(screen.getByRole("button", { name: "Cover 3" }));
  const name = screen.getByLabelText<HTMLInputElement>("Project name");
  await userEvent.type(name, " 2");
  await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Disk full");
  expect(name.value).toBe("Storefront 2");
  commands.update_project = () => {};
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(calls("update_project").at(-1)![1]).toEqual({
    projectId: 1,
    name: "Storefront 2",
    categoryId: 3,
    status: "active",
    cover: 2,
  });
});

test("categories are renamed, removed and added in one save", async () => {
  commands.list_categories = () => [
    { id: 2, name: "University", color: "#41D285" },
    { id: 3, name: "Work", color: "#649AFB" },
  ];
  render(<App />);
  await screen.findByRole("button", { name: "Work" });
  await userEvent.click(screen.getByRole("button", { name: "Edit categories" }));
  await userEvent.click(screen.getByRole("button", { name: "Remove University" }));
  await userEvent.type(screen.getByLabelText("Category name"), "shop");
  await userEvent.click(screen.getByRole("button", { name: "Add category" }));
  await userEvent.keyboard("Clients");
  await userEvent.click(screen.getByRole("button", { name: "Save categories" }));
  expect(calls("save_categories")[0][1]).toEqual({
    categories: [
      { id: 3, name: "Workshop" },
      { id: null, name: "Clients" },
    ],
  });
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
