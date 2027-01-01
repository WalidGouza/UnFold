import { Archive, LayoutGrid, Menu, Moon, Plus, Search, Settings as Gear, Star, Sun, Tags, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type Category,
  type Draft,
  type Hit,
  type LaunchItem,
  type Project,
  type Settings,
  type Template,
  api,
  defaultSettings,
  toAppError,
} from "./api";
import { CategoriesDialog } from "./CategoriesDialog";
import { coverCount } from "./Cover";
import { FormDialog } from "./Dialog";
import { isReview, launchSummary } from "./LaunchPanel";
import { Library, type Query, noFilters, uncategorized } from "./Library";
import { ProjectDialog, RemoveProjectDialog, ReplacePinDialog, SaveTemplateDialog } from "./ProjectDialogs";
import { QuickSwitch } from "./QuickSwitch";
import { SettingsPage } from "./Settings";
import type { ProjectActions } from "./ProjectTools";
import logo from "./logo.svg";
import { Dot } from "./ui";
import { Workspace } from "./Workspace";
import { WrapUpDialog } from "./WrapUpDialog";

type OpenDialog =
  | { kind: "project"; project?: Project }
  | { kind: "saveTemplate"; project: Project }
  | { kind: "remove"; project: Project }
  | { kind: "categories" }
  | { kind: "pins"; project: Project }
  | { kind: "update"; version: string }
  /** A fact being written would be lost. `go` leaves anyway. */
  | { kind: "leave"; go: () => void }
  | { kind: "wrapUp"; initial: Draft; hasPinned: boolean; suggest: boolean };

const navigation = [
  { view: "library", label: "Library", Icon: LayoutGrid },
  { view: "favorites", label: "Favorites", Icon: Star },
  { view: "archive", label: "Archive", Icon: Archive },
] as const;

/** Workspace, and the tabs of Intelligence. */
export type View = "workspace" | "overview" | "knowledge" | "ask";

/** What the last Resume did, or why it stopped. */
export type Launch = { projectId: number; profileId: number | null; actionIds: number[] | null; items: LaunchItem[] };

export function App() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  /** The Pinned strip, in its manual order. */
  const pinned = (projects ?? []).filter(({ pin }) => pin !== null).sort((a, b) => a.pin! - b.pin!);
  const [categories, setCategories] = useState<Category[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [failure, setFailure] = useState<{
    message: string;
    retry: () => void;
    moved?: Project;
    noTerminal?: boolean;
  } | null>(null);
  const [launch, setLaunch] = useState<Launch | null>(null);
  const [resuming, setResuming] = useState(false);
  const [query, setQuery] = useState<Query>({ view: "library", ...noFilters, sort: "recent" });
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const [view, setView] = useState<View>("workspace");
  /** Where the user was in each view of the open project. */
  const places = useRef<Partial<Record<View, { scroll: number; focus: Element | null }>>>({});
  /** The checkpoint, resource or profile a Quick Switch result points to. */
  const [target, setTarget] = useState<{ kind: Hit["kind"]; id: number | null } | null>(null);

  const [drawer, setDrawer] = useState(false);
  const [toast, setToast] = useState({ text: "" });
  /** A newer version, found at the start. */
  const [newer, setNewer] = useState<string | null>(null);

  const main = useRef<HTMLElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const loaded = useRef(false);
  const leftLibraryAt = useRef<{ projectId: number; scroll: number } | null>(null);

  /** Shows a failure with Retry. With a project ID, a missing folder can also be located. */
  async function run(action: () => Promise<void>, projectId?: number) {
    setFailure(null);
    try {
      await action();
    } catch (error) {
      const { kind, message } = toAppError(error);
      setFailure({
        message,
        retry: () => run(action, projectId),
        moved: kind === "folderMissing" ? projects?.find(({ id }) => id === projectId) : undefined,
        noTerminal: kind === "noTerminal",
      });
    }
  }

  const reload = async () => setProjects(await api.listProjects());

  async function reloadAll() {
    setSettings(await api.getSettings());
    setCategories(await api.listCategories());
    setTemplates(await api.listTemplates());
    await reload();
  }

  const saveThenReload = (save: () => Promise<void>, done = "", projectId?: number) =>
    run(async () => {
      await save();
      await reload();
      setToast({ text: done });
    }, projectId);

  useEffect(() => {
    if (!toast.text) return;
    const timer = setTimeout(() => setToast({ text: "" }), 3400);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    run(reloadAll);
    // The saved choice decides, not the default. A failure, such as being offline, isn't worth a message.
    api
      .getSettings()
      .then((saved) => (saved.checkUpdates ? api.checkUpdate() : null))
      .then(setNewer, () => {});
  }, []);

  // System follows Windows, and changes with it.
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true);
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-color-scheme: dark)");
    const sync = () => setSystemDark(query!.matches);
    query?.addEventListener("change", sync);
    return () => query?.removeEventListener("change", sync);
  }, []);
  const model = !settings.aiRecap ? null : settings.aiProvider === "groq" ? settings.groqModel : settings.aiModel;
  const dark = settings.theme === "system" ? systemDark : settings.theme === "dark";

  // Local time checks the clock twice a minute and when the window comes back.
  const [hour, setHour] = useState(() => new Date().getHours());
  useEffect(() => {
    if (settings.lighting !== "localTime") return;
    const tick = () => setHour(new Date().getHours());
    tick();
    const timer = setInterval(tick, 30000);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, [settings.lighting]);

  useLayoutEffect(() => {
    const { lighting } = settings;
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.phase =
      lighting === "theme" ? (dark ? "night" : "day") : lighting === "localTime" ? period(hour) : lighting;
  }, [dark, settings.lighting, hour]);

  useEffect(() => {
    document.documentElement.classList.toggle("reduce-motion", settings.reduceMotion);
  }, [settings.reduceMotion]);

  const saveSettings = (next: Settings) =>
    run(async () => {
      await api.saveSettings(next);
      setSettings(next);
    });

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // A dialog that used the key has already claimed it.
      if (dialog || event.defaultPrevented) return;
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        // Another dialog keeps the keyboard.
        if (!document.querySelector("dialog[open]")) setSwitcher(true);
      } else if (event.ctrlKey && event.key.toLowerCase() === "k") {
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

  // On narrow windows the sidebar is a drawer: focus moves into it, and back when it closes.
  useEffect(() => {
    if (!drawer) return;
    sidebar.current!.querySelector("button")!.focus();
    return () => menuButton.current!.focus();
  }, [drawer]);

  // Archiving or removing can take the focused card away: move on to the page title.
  useEffect(() => {
    if (!projects) return;
    if (loaded.current && document.activeElement === document.body) main.current!.querySelector("h1")?.focus();
    loaded.current = true;
  }, [projects]);

  // The page scrolls as a whole. Coming back to the library restores the focused card and the scroll position.
  useLayoutEffect(() => {
    if (openId !== null) {
      const place = places.current[view];
      document.documentElement.scrollTop = place?.scroll ?? 0;
      // The switch keeps the focus it was pressed with. Any other way in goes back to where it was.
      if (document.activeElement?.closest(".views")) return;
      const last = place?.focus?.isConnected ? place.focus : main.current!.querySelector("h1");
      (last as HTMLElement | null)?.focus({ preventScroll: true });
    } else if (leftLibraryAt.current) {
      const { projectId, scroll } = leftLibraryAt.current;
      document.getElementById(`project-${projectId}`)?.focus();
      document.documentElement.scrollTop = scroll;
    }
  }, [openId, view]);

  /** Both views stay in the page, so only the scroll position and the focus have to be kept. */
  function showView(next: View) {
    if (next === view) return;
    places.current[view] = { scroll: document.documentElement.scrollTop, focus: document.activeElement };
    setView(next);
  }

  /** Leaving a project drops what was being written in it, so that is asked first. */
  function leave(go: () => void) {
    const draft = main.current!.querySelector<HTMLTextAreaElement>("textarea[data-saved]");
    if (draft && draft.value !== draft.dataset.saved) setDialog({ kind: "leave", go });
    else go();
  }

  function openProject(projectId: number, next: View = "workspace") {
    if (projectId === openId) showView(next);
    else {
      places.current = {};
      setView(next);
    }
    if (openId === null) leftLibraryAt.current = { projectId, scroll: document.documentElement.scrollTop };
    setFailure(null);
    setDialog(null);
    setLaunch(null);
    setSettingsOpen(false);
    setTarget(null);
    setOpenId(projectId);
  }

  /** A result opens where it was found. A project removed since then says so. */
  function openHit({ projectId, kind, sourceId }: Hit) {
    setSwitcher(false);
    if (!projects?.some(({ id }) => id === projectId)) {
      setFailure({ message: "This project no longer exists.", retry: () => run(reload) });
      run(reload);
      return;
    }
    const open = () => {
      openProject(projectId);
      setTarget({ kind, id: sourceId });
    };
    if (projectId === openId) open();
    else leave(open);
  }

  /** Installing closes UnFold, so what is being written is asked about first. */
  const updateTo = (version: string) => leave(() => setDialog({ kind: "update", version }));

  function showLibrary() {
    setFailure(null);
    setSettingsOpen(false);
    setOpenId(null);
  }

  function showSettings() {
    setFailure(null);
    setOpenId(null);
    setSettingsOpen(true);
  }

  /** Changes what the library lists, and leaves the workspace if one is open. */
  function browse(change: Partial<Query>) {
    leftLibraryAt.current = null;
    document.documentElement.scrollTop = 0;
    setQuery({ ...query, ...change });
    showLibrary();
  }

  function closeDialogAnd(refresh: () => Promise<void>, done: string) {
    setDialog(null);
    setToast({ text: done });
    run(refresh);
  }

  /** One launch at a time. The pause absorbs a double-click, even on the button that replaces this one. */
  async function launching(projectId: number, start: () => Promise<Omit<Launch, "projectId">>) {
    if (resuming) return;
    setResuming(true);
    const pause = new Promise((done) => setTimeout(done, 500));
    await run(async () => {
      const launch = await start();
      setLaunch(launch.items.length ? { ...launch, projectId } : null);
      if (launch.items.length && !isReview(launch.items)) setToast({ text: launchSummary(launch.items) });
      // On its own, so its Retry can't open everything again.
      run(reload);
    }, projectId);
    await pause;
    setResuming(false);
  }

  function resume(projectId: number, profileId: number | null = null, runAvailable = false, actionIds: number[] | null = null) {
    if (resuming) return;
    openProject(projectId);
    launching(projectId, async () => ({
      profileId,
      actionIds,
      items: await api.resumeProject(projectId, profileId, runAvailable, actionIds),
    }));
  }

  /** Runs only these actions, and leaves the other results as they are. */
  async function runAgain(projectId: number, launch: Launch, actionIds: number[]): Promise<Launch> {
    const again = await api.runActions(projectId, actionIds);
    return { ...launch, items: launch.items.map((item) => again.find((a) => a.actionId === item.actionId) ?? item) };
  }

  const project = projects?.find((p) => p.id === openId);
  /** A launch that ends after the user moved on never shows in another project. */
  const launched = launch?.projectId === openId ? launch : null;

  const actions: ProjectActions = {
    onRecap: ({ id }) => openProject(id, "overview"),
    onOpen: ({ id }) => openProject(id),
    onResume: ({ id }, profileId, actionIds) => resume(id, profileId, false, actionIds),
    onOpenFolder: ({ id }) => run(() => api.openFolder(id), id),
    onFavorite: ({ id, favorite }) => saveThenReload(() => api.setFavorite(id, !favorite), "Favorites updated"),
    onTrack: ({ id }, on) =>
      saveThenReload(
        () => api.setTracking(id, on),
        on ? "Change tracking on. Pick the files to compare." : "Change tracking off",
        id,
      ),
    onTypes: ({ id }, types) =>
      saveThenReload(
        () => api.setProjectTypes(id, types),
        types.length ? "Project type saved" : "Project type removed",
        id,
      ),
    onAnalysis: ({ id }, on) =>
      saveThenReload(
        () => api.setAnalysis(id, on),
        on ? "Analysis on. Nothing is read until you ask." : "Analysis off for this project",
        id,
      ),
    onFilesOnline: ({ id }, on) =>
      saveThenReload(
        () => api.setFilesOnline(id, on),
        on ? "Ticked files and facts can go to Groq" : "Files and facts stay on this computer",
        id,
      ),
    onRememberGit: ({ id }, on) =>
      saveThenReload(
        () => api.setGitSnapshots(id, on),
        on ? "Git state is saved from the next checkpoint" : "Saved Git states deleted",
        id,
      ),
    onPin: (project) => {
      const ids = pinned.map(({ id }) => id);
      if (project.pin) saveThenReload(() => api.setPins(ids.filter((id) => id !== project.id)), "Unpinned");
      else if (ids.length < 3) saveThenReload(() => api.setPins([...ids, project.id]), "Pinned");
      else setDialog({ kind: "pins", project });
    },
    onArchive: ({ id, archived }) =>
      saveThenReload(() => api.setArchived(id, !archived), archived ? "Project restored" : "Project archived"),
    onEdit: (project) => setDialog({ kind: "project", project }),
    onSaveTemplate: (project) => setDialog({ kind: "saveTemplate", project }),
    onRemove: (project) => setDialog({ kind: "remove", project }),
  };

  const uncategorizedRow = { id: uncategorized, name: "Uncategorized" };
  return (
    <>
      {/* Any choice in the drawer closes it. */}
      <aside
        ref={sidebar}
        className={drawer ? "open" : ""}
        onClick={(e) => (e.target as Element).closest("button") && setDrawer(false)}
      >
        <button className="logo" aria-label="UnFold, go to library" onClick={() => leave(() => browse({ view: "library", ...noFilters }))}>
          <img src={logo} alt="" />
          nFold
        </button>
        <nav aria-label="Main">
          {navigation.map(({ view, label, Icon }) => (
            <button
              key={view}
              className={query.view === view ? "on" : ""}
              aria-current={query.view === view ? "page" : undefined}
              onClick={() => leave(() => browse({ view, ...noFilters }))}
            >
              <Icon />
              {label}
            </button>
          ))}
        </nav>
        <hr />
        <small id="categories">Categories</small>
        <nav aria-labelledby="categories">
          {[...categories, uncategorizedRow].map(({ id, name }, i) => (
            <button
              key={id}
              className={query.categoryId === id ? "active" : ""}
              aria-pressed={query.categoryId === id}
              onClick={() => leave(() => browse({ categoryId: query.categoryId === id ? null : id }))}
            >
              <Dot color={`hsl(${(265 + i * 221) % 360} 80% 70%)`} />
              {name}
            </button>
          ))}
        </nav>
        <button className="manage" onClick={() => setDialog({ kind: "categories" })}>
          <Tags />
          Manage categories
        </button>
        <div className="preferences">
          <button
            className={settingsOpen ? "on" : ""}
            aria-current={settingsOpen ? "page" : undefined}
            onClick={() => leave(showSettings)}
          >
            <Gear />
            Settings
          </button>
          <button
            title={dark ? "Use light mode" : "Use dark mode"}
            aria-label={dark ? "Use light mode" : "Use dark mode"}
            onClick={() => saveSettings({ ...settings, theme: dark ? "light" : "dark" })}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
        </div>
      </aside>
      {drawer && <div className="shade" onClick={() => setDrawer(false)} />}

      <main ref={main}>
        {/* Above the header, because the page title is drawn inside it. */}
        {failure && (
          <div className="line" role="alert">
            <span>{failure.message}</span>
            {failure.moved && (
              <button
                onClick={() => {
                  setFailure(null);
                  setDialog({ kind: "project", project: failure.moved });
                }}
              >
                Locate folder
              </button>
            )}
            {failure.noTerminal && <button onClick={() => leave(showSettings)}>Choose a terminal</button>}
            <button onClick={failure.retry}>Retry</button>
            <button title="Dismiss" aria-label="Dismiss" onClick={() => setFailure(null)}>
              <X />
            </button>
          </div>
        )}

        {newer && (
          <div className="line newer" role="status">
            <span>UnFold {newer} is available.</span>
            <button onClick={() => updateTo(newer)}>Install and restart</button>
            <button title="Dismiss" aria-label="Dismiss new version" onClick={() => setNewer(null)}>
              <X />
            </button>
          </div>
        )}

        <header>
          <button
            ref={menuButton}
            className="menu-button"
            title="Menu"
            aria-label="Menu"
            aria-expanded={drawer}
            onClick={() => setDrawer(true)}
          >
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
              onChange={({ target: { value: text } }) => leave(() => browse({ text }))}
            />
            <kbd aria-hidden>Ctrl K</kbd>
          </label>
          <button className="primary" onClick={() => leave(() => setDialog({ kind: "project" }))}>
            <Plus />
            New project
          </button>
        </header>

        {settingsOpen ? (
          <SettingsPage
            settings={settings}
            onChange={saveSettings}
            run={run}
            notify={(text) => setToast({ text })}
            onUpdate={updateTo}
            onRestored={() => {
              browse({ view: "library", ...noFilters });
              closeDialogAnd(reloadAll, "Backup restored");
            }}
          />
        ) : project ? (
          <Workspace
            key={project.id}
            project={project}
            view={view}
            onView={showView}
            onSettings={() => leave(showSettings)}
            provider={settings.aiProvider}
            model={model}
            backLabel={navigation.find(({ view }) => view === query.view)!.label}
            target={target}
            resuming={resuming}
            actions={actions}
            run={run}
            launch={launched}
            onRunAvailable={() => resume(project.id, launch!.profileId, true, launch!.actionIds)}
            onRun={(actionIds) => launching(project.id, () => runAgain(project.id, launch!, actionIds))}
            onApprove={({ actionId, command }) =>
              launching(project.id, async () => {
                await api.approveCommand(project.id, actionId, command!);
                const { profileId, actionIds, items } = launch!;
                if (!isReview(items)) return runAgain(project.id, launch!, [actionId]);
                return { ...launch!, items: await api.resumeProject(project.id, profileId, false, actionIds) };
              })
            }
            onCloseLaunch={() => setLaunch(null)}
            notify={(text) => setToast({ text })}
            onCopyPath={() =>
              run(async () => {
                await navigator.clipboard.writeText(project.rootPath);
                setToast({ text: "Path copied" });
              })
            }
            onBack={() => leave(showLibrary)}
            onWrapUp={(checkpoint, hasPinned, suggest) => {
              const { progress, nextStep } = checkpoint ?? project;
              // A decision is carried over only from the checkpoint being reused.
              const decision = checkpoint?.decision ?? "";
              setDialog({
                kind: "wrapUp",
                hasPinned,
                suggest,
                initial: { progress: progress ?? "", nextStep: nextStep ?? "", status: project.status, decision, pin: "no" },
              });
            }}
          />
        ) : (
          projects && (
            <Library
              projects={projects}
              query={query}
              categoryName={[...categories, uncategorizedRow].find(({ id }) => id === query.categoryId)?.name}
              layout={settings.layout}
              resuming={resuming}
              actions={actions}
              onQuery={(change) => setQuery({ ...query, ...change })}
              onLayout={(layout) => saveSettings({ ...settings, layout })}
              onNew={() => setDialog({ kind: "project" })}
              pinned={pinned}
              onMovePin={(project, by) => {
                const ids = pinned.map(({ id }) => id);
                const from = ids.indexOf(project.id);
                const to = from + by;
                if (to < 0 || to >= ids.length) return;
                [ids[from], ids[to]] = [ids[to], ids[from]];
                saveThenReload(() => api.setPins(ids));
              }}
            />
          )
        )}
      </main>

      <output className="toast">{toast.text}</output>

      {switcher && (
        <QuickSwitch
          onOpen={openHit}
          onResume={({ projectId }) => {
            setSwitcher(false);
            if (projectId === openId) resume(projectId);
            else leave(() => resume(projectId));
          }}
          onRestore={(hit) => {
            openHit(hit);
            saveThenReload(() => api.setArchived(hit.projectId, false), "Project restored");
          }}
          onClose={() => setSwitcher(false)}
        />
      )}

      {dialog?.kind === "project" && (
        <ProjectDialog
          project={dialog.project}
          defaultCover={(projects?.length ?? 0) % coverCount}
          categories={categories}
          templates={templates}
          onTemplatesChanged={() => run(async () => setTemplates(await api.listTemplates()))}
          onClose={() => setDialog(null)}
          onOpenExisting={openProject}
          onSaved={(id) => {
            if (!dialog.project) openProject(id);
            closeDialogAnd(reload, "Project saved");
          }}
        />
      )}
      {dialog?.kind === "saveTemplate" && (
        <SaveTemplateDialog
          project={dialog.project}
          onClose={() => setDialog(null)}
          onSaved={() => closeDialogAnd(async () => setTemplates(await api.listTemplates()), "Template saved")}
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
      {dialog?.kind === "leave" && (
        <FormDialog
          title="Leave without saving?"
          dirty={false}
          submitLabel="Discard"
          danger
          onSave={async () => {}}
          onSaved={() => {
            setDialog(null);
            dialog.go();
          }}
          onClose={() => setDialog(null)}
        >
          <p>A project fact you were writing isn’t saved. Leaving this project discards it.</p>
        </FormDialog>
      )}
      {dialog?.kind === "update" && (
        <FormDialog
          title={`Install UnFold ${dialog.version}?`}
          dirty={false}
          submitLabel="Install and restart"
          onSave={api.installUpdate}
          onSaved={() => setDialog(null)}
          onClose={() => setDialog(null)}
        >
          <p>
            UnFold downloads it from GitHub and checks that it’s genuine. Then it closes, installs it and opens again.
            Your projects, notes and settings stay.
          </p>
        </FormDialog>
      )}
      {dialog?.kind === "pins" && (
        <ReplacePinDialog
          project={dialog.project}
          pinned={pinned}
          onClose={() => setDialog(null)}
          onSaved={() => closeDialogAnd(reload, "Pinned")}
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
          hasPinned={dialog.hasPinned}
          provider={settings.aiProvider}
          model={project.analysis ? model : null}
          suggest={dialog.suggest}
          onClose={() => setDialog(null)}
          onSaved={(gitProblem) =>
            closeDialogAnd(reload, gitProblem ? `Checkpoint saved, without its Git state. ${gitProblem}` : "Checkpoint saved")
          }
        />
      )}
    </>
  );
}

/** Morning from 06:00, day from 10:00, evening from 17:00 and night from 20:00, on this computer's clock. */
export function period(hour: number) {
  return hour < 6 || hour >= 20 ? "night" : hour < 10 ? "morning" : hour < 17 ? "day" : "evening";
}
