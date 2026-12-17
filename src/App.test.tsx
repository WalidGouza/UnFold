import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App";
import type { Checkpoint, Project } from "./api";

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

// A card's name starts with the project and goes on with its summary.
const card = (name: string) => screen.findByRole("button", { name: new RegExp(`^${name} `) });

async function openWorkspace() {
  await userEvent.click(await card("Storefront"));
  await screen.findByRole("heading", { name: "Storefront", level: 1 });
}

test("an empty library offers the first project and no Continue", async () => {
  commands.list_projects = () => [];
  render(<App />);
  await screen.findByRole("button", { name: "Add your first project" });
  expect(screen.queryByText(/^CONTINUE/)).toBeNull();
});

test("A03: opening a card runs nothing, and a double-click on Resume dispatches once", async () => {
  render(<App />);
  await openWorkspace();
  expect([...calls("resume_project"), ...calls("open_folder"), ...calls("open_terminal")]).toEqual([]);

  await userEvent.dblClick(screen.getByRole("button", { name: "Resume" }));
  expect(calls("resume_project")).toEqual([["resume_project", { projectId: 1 }]]);
  screen.getByText("Next step · Fix login validation");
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
  await userEvent.click(screen.getByRole("button", { name: "Choose folder" }));
  await waitFor(() => expect(name.value).toBe("Été 2026"));
  await userEvent.clear(name);
  await userEvent.type(name, "Data analysis");
  await userEvent.click(screen.getByRole("button", { name: "Change folder" }));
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
  await screen.findByText("Connected database");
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
const listed = () => [...document.querySelectorAll(".card b")].map((name) => name.textContent);

test("A02: search, category and status combine, and clearing restores every unarchived project", async () => {
  commands.list_projects = () => samples;
  commands.list_categories = () => [{ id: 2, name: "University", color: "#41D285" }];
  render(<App />);
  await screen.findByText(/^CONTINUE/);
  const everything = ["Storefront", "Data analysis", "Thesis", "Outlier report"];
  expect(listed()).toEqual(everything);

  await userEvent.keyboard("{Control>}k{/Control}outlier");
  expect(listed()).toEqual(["Data analysis", "Outlier report"]);
  expect(screen.queryByText(/^CONTINUE/)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "University" }));
  await userEvent.selectOptions(screen.getByLabelText("Filter by status"), "paused");
  expect(listed()).toEqual(["Data analysis"]);

  // Switching the layout keeps the query.
  await userEvent.click(screen.getByRole("button", { name: "List" }));
  expect(listed()).toEqual(["Data analysis"]);
  expect(localStorage.layout).toBe("list");

  await userEvent.selectOptions(screen.getByLabelText("Filter by status"), "blocked");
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
  screen.getByRole("button", { name: "Restore" });
  expect(screen.queryByRole("button", { name: /^Resume/ })).toBeNull();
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

test("the sidebar drawer takes focus, and closes on Escape or a choice", async () => {
  render(<App />);
  await card("Storefront");
  const menu = screen.getByRole("button", { name: "Menu" });
  const sidebar = screen.getByRole("complementary");
  await userEvent.click(menu);
  expect(sidebar.className).toBe("open");
  expect(sidebar.contains(document.activeElement)).toBe(true);
  await userEvent.keyboard("{Escape}");
  expect(sidebar.className).toBe("");
  expect(document.activeElement).toBe(menu);

  await userEvent.click(menu);
  await userEvent.click(screen.getByRole("button", { name: "Favorites" }));
  expect(sidebar.className).toBe("");
  screen.getByRole("heading", { name: "Favorites", level: 1 });
});

test("A11: archive, restore, then remove only after confirmation", async () => {
  let project: Project | null = storefront;
  commands.list_projects = () => (project ? [project] : []);
  commands.set_archived = ({ archived }) => void (project = { ...storefront, archived });
  commands.remove_project = () => void (project = null);
  render(<App />);
  await openWorkspace();
  const workspace = within(screen.getByRole("main"));

  await userEvent.click(workspace.getByRole("button", { name: "Archive Storefront" }));
  await screen.findByText("Project archived");
  await workspace.findByText(/This project is archived/);
  for (const name of ["Resume", "Open folder", "Terminal", "Wrap up"]) {
    expect(workspace.queryByRole("button", { name })).toBeNull();
  }
  await userEvent.click(workspace.getByRole("button", { name: "Restore" }));
  await workspace.findByRole("button", { name: "Resume" });

  await userEvent.click(workspace.getByRole("button", { name: "Remove Storefront" }));
  const dialog = within(screen.getByRole("dialog", { name: "Remove project?" }));
  dialog.getByText(/Delete “Storefront” and all its local checkpoints.*D:\\Projects\\Storefront will stay untouched/);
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
  await userEvent.click(await screen.findByRole("button", { name: "Edit Storefront" }));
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
    project: {
      name: "Storefront 2",
      rootPath: "D:\\Projects\\Storefront",
      categoryId: 3,
      status: "active",
      cover: 2,
      allowDuplicate: false,
    },
  });
});

test("a moved folder is located, keeps the project's name and warns about duplicates", async () => {
  commands.resume_project = () => {
    throw { kind: "folderMissing", message: "UnFold can't open D:\\Projects\\Storefront" };
  };
  commands.pick_folder = () => "E:\\Moved";
  commands.update_project = ({ project }) => {
    if (!project.allowDuplicate)
      throw { kind: "duplicate", message: "This folder already belongs to Thesis.", projectId: 3, projectName: "Thesis" };
  };
  commands.list_projects = () => samples;
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Resume Storefront" }));
  await userEvent.click(await screen.findByRole("button", { name: "Locate folder" }));
  await userEvent.click(screen.getByRole("button", { name: "Change folder" }));
  await screen.findByText("E:\\Moved");
  expect(screen.getByLabelText<HTMLInputElement>("Project name").value).toBe("Storefront");

  await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByRole("button", { name: "Open Thesis" });
  await userEvent.click(screen.getByRole("button", { name: "Save anyway" }));
  await screen.findByText("Project saved");
  expect(calls("update_project").at(-1)![1].project).toMatchObject({ rootPath: "E:\\Moved", allowDuplicate: true });
});

test("Uncategorized lists only projects without a category", async () => {
  commands.list_projects = () => [storefront, { ...samples[1], categoryId: null, categoryName: null }];
  render(<App />);
  await card("Storefront");
  await userEvent.click(screen.getByRole("button", { name: "Uncategorized" }));
  expect(listed()).toEqual(["Data analysis"]);
  await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(listed()).toEqual(["Storefront", "Data analysis"]);
});

test("categories are added, renamed, and removed after a confirmation", async () => {
  const university = { id: 2, name: "University", color: "#41D285" };
  const work = { id: 3, name: "Work", color: "#649AFB" };
  commands.list_categories = () => [university, work];
  render(<App />);
  await screen.findByRole("button", { name: "Work" });
  const open = () => userEvent.click(screen.getByRole("button", { name: "Manage categories" }));
  const saved = async () => {
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    return calls("save_categories").at(-1)![1].categories;
  };

  await open();
  await userEvent.type(screen.getByLabelText("New category"), "Clients");
  await userEvent.click(screen.getByRole("button", { name: "Add category" }));
  expect(await saved()).toEqual([university, work, { id: null, name: "Clients" }]);

  await open();
  await userEvent.click(screen.getByRole("button", { name: "Rename Work" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Rename Work" }), "shop");
  await userEvent.click(screen.getByRole("button", { name: "Save category" }));
  expect(await saved()).toEqual([university, { ...work, name: "Workshop" }]);

  await open();
  await userEvent.click(screen.getByRole("button", { name: "Delete University" }));
  screen.getByText(/Its projects will become uncategorized/);
  expect(calls("save_categories")).toHaveLength(2);
  await userEvent.click(screen.getByRole("button", { name: "Remove category" }));
  expect(await saved()).toEqual([work]);
});
