import { getCurrentWindow } from "@tauri-apps/api/window";
import { Archive, Folder, Menu, Minus, Pencil, Search, Square, Star, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type Category, type Checkpoint, type Draft, type Project, api, toAppError } from "./api";
import { CategoriesDialog } from "./CategoriesDialog";
import { Dialog } from "./Dialog";
import { Library, type Query, noFilters } from "./Library";
import { NewProjectDialog } from "./NewProjectDialog";
import { EditProjectDialog, RemoveProjectDialog } from "./ProjectDialogs";
import { type ProjectActions, ProjectMenu } from "./ProjectMenu";
import { Dot, Logo } from "./ui";
import { Workspace } from "./Workspace";
import { WrapUpDialog } from "./WrapUpDialog";

type OpenDialog =
  | { kind: "newProject" }
  | { kind: "menu" | "edit" | "remove"; project: Project }
  | { kind: "categories" }
  | { kind: "wrapUp"; initial: Draft }
  | { kind: "checkpoint"; checkpoint: Checkpoint };

const navigation = [
  { view: "library", label: "Library", Icon: Folder },
  { view: "favorites", label: "Favorites", Icon: Star },
  { view: "archive", label: "Archive", Icon: Archive },
] as const;

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The cover glides between its card and the workspace hero while the rest of the page fades. */
function morphCover(projectId: number, update: () => void) {
  if (!document.startViewTransition || reducedMotion()) return update();
  const find = () =>
    document.querySelector<HTMLElement>(`.card:has(#project-${projectId}) .cover`) ??
    document.querySelector<HTMLElement>(".hero .cover");
  const name = (cover: HTMLElement | null, value: string) => cover && (cover.style.viewTransitionName = value);

  name(find(), "cover");
  let end: HTMLElement | null = null;
  const transition = document.startViewTransition(() => {
    // The browser compares the page before and after this callback, so React can't update later.
    flushSync(update);
    end = find();
    name(end, "cover");
  });
  transition.ready.catch(() => {}); // Rejects when a newer transition takes over.
  transition.finished.finally(() => name(end, ""));
}

export function App() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [failure, setFailure] = useState<{ message: string; retry: () => void } | null>(null);
  const [resuming, setResuming] = useState(false);
  const [query, setQuery] = useState<Query>({ view: "library", ...noFilters, sort: "recent" });
  const [layout, setLayout] = useState<"grid" | "list">(localStorage.layout === "list" ? "list" : "grid");

  const [drawer, setDrawer] = useState(false);
  const [toast, setToast] = useState({ text: "" });

  const main = useRef<HTMLElement>(null);
  const rail = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const loaded = useRef(false);
  const leftLibraryAt = useRef<{ projectId: number; scroll: number } | null>(null);

  async function run(action: () => Promise<void>) {
    setFailure(null);
    try {
      await action();
    } catch (error) {
      setFailure({ message: toAppError(error).message, retry: () => run(action) });
    }
  }

  const reload = async () => setProjects(await api.listProjects());

  async function reloadAll() {
    setCategories(await api.listCategories());
    await reload();
  }

  const saveThenReload = (save: () => Promise<void>, done = "") =>
    run(async () => {
      await save();
      await reload();
      setToast({ text: done });
    });

  useEffect(() => {
    if (!toast.text) return;
    const timer = setTimeout(() => setToast({ text: "" }), 3400);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    run(reloadAll);
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // A dialog or menu that used the key has already claimed it.
      if (dialog || event.defaultPrevented) return;
      if (event.ctrlKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        search.current!.focus();
        search.current!.select();
      } else if (event.key === "Escape" && drawer) {
        setDrawer(false);
      } else if (event.key === "Escape") {
        setQuery((query) => ({ ...query, text: "" }));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dialog, drawer]);

  // On narrow windows the rail is a drawer: focus moves into it, and back when it closes.
  useEffect(() => {
    if (!drawer) return;
    rail.current!.querySelector("button")!.focus();
    return () => menuButton.current!.focus();
  }, [drawer]);

  // Archiving or removing can take the focused card away: move on to the page title.
  useEffect(() => {
    if (!projects) return;
    if (loaded.current && document.activeElement === document.body) main.current!.querySelector("h1")?.focus();
    loaded.current = true;
  }, [projects]);

  // Coming back to the library restores the focused card and the scroll position.
  useLayoutEffect(() => {
    if (openId !== null) {
      main.current!.scrollTop = 0;
    } else if (leftLibraryAt.current) {
      const { projectId, scroll } = leftLibraryAt.current;
      document.getElementById(`project-${projectId}`)?.focus();
      main.current!.scrollTop = scroll;
    }
  }, [openId]);

  function openProject(projectId: number) {
    if (openId === null) leftLibraryAt.current = { projectId, scroll: main.current!.scrollTop };
    setFailure(null);
    setDialog(null);
    setOpenId(projectId);
  }

  function showLibrary() {
    setFailure(null);
    setOpenId(null);
  }

  /** Changes what the library lists, and leaves the workspace if one is open. */
  function browse(change: Partial<Query>) {
    leftLibraryAt.current = null;
    main.current!.scrollTop = 0;
    setQuery({ ...query, ...change });
    showLibrary();
  }

  function closeDialogAnd(refresh: () => Promise<void>, done: string) {
    setDialog(null);
    setToast({ text: done });
    run(refresh);
  }

  async function resume(projectId: number) {
    if (resuming) return;
    setResuming(true);
    openProject(projectId);
    // Resume also sits under the pointer in the workspace: the pause absorbs a double-click.
    const pause = new Promise((done) => setTimeout(done, 500));
    await saveThenReload(() => api.resumeProject(projectId));
    await pause;
    setResuming(false);
  }

  const project = projects?.find((p) => p.id === openId);
  const appWindow = getCurrentWindow();

  const actions: ProjectActions = {
    onOpen: ({ id }) => morphCover(id, () => openProject(id)),
    onMenu: (project) => setDialog({ kind: "menu", project }),
    onResume: ({ id }) => resume(id),
    onOpenFolder: ({ id }) => run(() => api.openFolder(id)),
    onFavorite: ({ id, favorite }) => saveThenReload(() => api.setFavorite(id, !favorite), "Favorites updated"),
    onArchive: ({ id, archived }) =>
      saveThenReload(() => api.setArchived(id, !archived), archived ? "Project restored" : "Project archived"),
    onEdit: (project) => setDialog({ kind: "edit", project }),
    onRemove: (project) => setDialog({ kind: "remove", project }),
  };

  return (
    <div className={drawer ? "app drawer" : "app"}>
      {/* Any choice in the drawer closes it. */}
      <aside ref={rail} onClick={(e) => (e.target as Element).closest("button") && setDrawer(false)}>
        <button className="logo-link" aria-label="UnFold, go to library" onClick={showLibrary}>
          <Logo />
        </button>
        <nav aria-label="Main">
          {navigation.map(({ view, label, Icon }) => (
            <button
              key={view}
              className="nav-item"
              aria-current={query.view === view && query.categoryId === null ? "page" : undefined}
              aria-label={label}
              title={label}
              onClick={() => browse({ view, ...noFilters })}
            >
              <Icon /> <span>{label}</span>
            </button>
          ))}
        </nav>
        <section className="categories" aria-labelledby="categories">
          <div className="categories-heading">
            <h2 id="categories">Categories</h2>
            <button
              className="icon"
              aria-label="Edit categories"
              title="Edit categories"
              onClick={() => setDialog({ kind: "categories" })}
            >
              <Pencil />
            </button>
          </div>
          {categories.map(({ id, name, color }) => (
            <button
              key={id}
              className="nav-item"
              aria-pressed={query.categoryId === id}
              aria-label={name}
              title={name}
              onClick={() => browse({ view: "library", categoryId: query.categoryId === id ? null : id })}
            >
              <Dot color={color} /> <span className="truncate">{name}</span>
            </button>
          ))}
        </section>
      </aside>

      {drawer && <div className="shade" onClick={() => setDrawer(false)} />}

      <div className="content">
        <div className="top-bar" data-tauri-drag-region>
          <button ref={menuButton} className="icon menu-button" aria-label="Menu" aria-expanded={drawer} onClick={() => setDrawer(!drawer)}>
            <Menu />
          </button>
          <label className="search">
            <Search />
            <input
              ref={search}
              type="search"
              aria-label="Search projects"
              placeholder="Search projects"
              value={query.text}
              onChange={(e) => browse({ text: e.target.value })}
            />
            <kbd aria-hidden>Ctrl K</kbd>
          </label>
          <button className="window-button" aria-label="Minimize" onClick={() => appWindow.minimize()}>
            <Minus />
          </button>
          <button className="window-button" aria-label="Maximize or restore" onClick={() => appWindow.toggleMaximize()}>
            <Square />
          </button>
          <button aria-label="Close UnFold" className="window-button close" onClick={() => appWindow.close()}>
            <X />
          </button>
        </div>

        <main ref={main}>
          {failure && (
            <div className="notice" role="alert">
              <p>{failure.message}</p>
              <button className="outlined" onClick={failure.retry}>Retry</button>
              <button className="icon" aria-label="Dismiss" onClick={() => setFailure(null)}>
                <X />
              </button>
            </div>
          )}
          {project ? (
            <Workspace
              key={project.id}
              project={project}
              resuming={resuming}
              actions={actions}
              run={run}
              onCopyPath={() =>
                run(async () => {
                  await navigator.clipboard.writeText(project.rootPath);
                  setToast({ text: "Path copied" });
                })
              }
              onBack={() => morphCover(project.id, showLibrary)}
              onWrapUp={() =>
                setDialog({
                  kind: "wrapUp",
                  initial: {
                    progress: project.progress ?? "",
                    nextStep: project.nextStep ?? "",
                    status: project.status,
                  },
                })
              }
              onRead={(checkpoint) => setDialog({ kind: "checkpoint", checkpoint })}
            />
          ) : (
            projects && (
              <Library
                projects={projects}
                query={query}
                categoryName={categories.find(({ id }) => id === query.categoryId)?.name}
                layout={layout}
                resuming={resuming}
                actions={actions}
                onQuery={(change) => setQuery({ ...query, ...change })}
                onLayout={(layout) => {
                  localStorage.layout = layout;
                  flushSync(() => setLayout(layout));
                  if (reducedMotion()) return;
                  main.current!.querySelector(".grid, .list")?.animate(
                    [
                      { opacity: 0.3, transform: "translateY(6px)" },
                      { opacity: 1, transform: "none" },
                    ],
                    240,
                  );
                }}
                onNew={() => setDialog({ kind: "newProject" })}
              />
            )
          )}
        </main>
      </div>

      <output className="toast">{toast.text}</output>

      {dialog?.kind === "menu" && (
        <ProjectMenu project={dialog.project} actions={actions} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "newProject" && (
        <NewProjectDialog
          categories={categories}
          onClose={() => setDialog(null)}
          onOpenExisting={openProject}
          onCreated={(id) => {
            openProject(id);
            setToast({ text: "Project saved" });
            run(reload);
          }}
        />
      )}
      {dialog?.kind === "edit" && (
        <EditProjectDialog
          project={dialog.project}
          categories={categories}
          onClose={() => setDialog(null)}
          onSaved={() => closeDialogAnd(reload, "Project saved")}
        />
      )}
      {dialog?.kind === "remove" && (
        <RemoveProjectDialog
          project={dialog.project}
          onClose={() => setDialog(null)}
          onSaved={() => {
            if (openId !== null) browse({});
            closeDialogAnd(reload, "Project removed");
          }}
        />
      )}
      {dialog?.kind === "categories" && (
        <CategoriesDialog
          categories={categories}
          onClose={() => setDialog(null)}
          onSaved={() => {
            // The category being filtered may be gone.
            setQuery({ ...query, categoryId: null });
            closeDialogAnd(reloadAll, "Categories saved");
          }}
        />
      )}
      {dialog?.kind === "wrapUp" && project && (
        <WrapUpDialog
          project={project}
          initial={dialog.initial}
          onClose={() => setDialog(null)}
          onSaved={() => closeDialogAnd(reload, "Checkpoint saved")}
        />
      )}
      {dialog?.kind === "checkpoint" && project && (
        <Dialog title="Checkpoint" onClose={() => setDialog(null)}>
          <div className="dialog-body">
            <small>{new Date(dialog.checkpoint.createdAt).toLocaleString()}</small>
            <p className="notes">{dialog.checkpoint.progress || "No progress note"}</p>
            <strong>Next step</strong>
            <p>{dialog.checkpoint.nextStep || "None"}</p>
          </div>
          <footer>
            <button onClick={() => setDialog(null)}>Cancel</button>
            <button
              className="primary"
              onClick={() => {
                const { progress, nextStep } = dialog.checkpoint;
                setDialog({ kind: "wrapUp", initial: { progress, nextStep, status: project.status } });
              }}
            >
              Reuse as draft
            </button>
          </footer>
        </Dialog>
      )}
    </div>
  );
}
