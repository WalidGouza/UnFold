import { getCurrentWindow } from "@tauri-apps/api/window";
import { Folder, Minus, Square, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Category, type Checkpoint, type Draft, type Project, api, toAppError } from "./api";
import { Dialog } from "./Dialog";
import { Library } from "./Library";
import { NewProjectDialog } from "./NewProjectDialog";
import { Logo, Time } from "./ui";
import { Workspace } from "./Workspace";
import { WrapUpDialog } from "./WrapUpDialog";

type OpenDialog =
  | { kind: "newProject" }
  | { kind: "wrapUp"; initial: Draft }
  | { kind: "checkpoint"; checkpoint: Checkpoint };

export function App() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [failure, setFailure] = useState<{ message: string; retry: () => void } | null>(null);
  const [resuming, setResuming] = useState(false);

  const main = useRef<HTMLElement>(null);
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

  useEffect(() => {
    run(async () => {
      setCategories(await api.listCategories());
      await reload();
    });
  }, []);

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

  async function resume(projectId: number) {
    if (resuming) return;
    setResuming(true);
    openProject(projectId);
    // Resume also sits under the pointer in the workspace: the pause absorbs a double-click.
    const pause = new Promise((done) => setTimeout(done, 500));
    await run(async () => {
      await api.resumeProject(projectId);
      await reload();
    });
    await pause;
    setResuming(false);
  }

  const project = projects?.find((p) => p.id === openId);
  const appWindow = getCurrentWindow();

  return (
    <div className="app">
      <aside>
        <button className="logo-link" aria-label="UnFold, go to library" onClick={showLibrary}>
          <Logo />
        </button>
        <nav aria-label="Main">
          <button className="nav-item" aria-current="page" aria-label="Library" onClick={showLibrary}>
            <Folder /> <span>Library</span>
          </button>
        </nav>
      </aside>

      <div className="content">
        <div className="top-bar" data-tauri-drag-region>
          <button aria-label="Minimize" onClick={() => appWindow.minimize()}>
            <Minus />
          </button>
          <button aria-label="Maximize or restore" onClick={() => appWindow.toggleMaximize()}>
            <Square />
          </button>
          <button aria-label="Close UnFold" className="close" onClick={() => appWindow.close()}>
            <X />
          </button>
        </div>

        <main ref={main}>
          {failure && (
            <div className="notice" role="alert">
              <p>{failure.message}</p>
              <button onClick={failure.retry}>Retry</button>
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
              run={run}
              onBack={showLibrary}
              onResume={() => resume(project.id)}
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
                resuming={resuming}
                onNew={() => setDialog({ kind: "newProject" })}
                onOpen={openProject}
                onResume={resume}
                onOpenFolder={(id) => run(() => api.openFolder(id))}
              />
            )
          )}
        </main>
      </div>

      {dialog?.kind === "newProject" && (
        <NewProjectDialog
          categories={categories}
          onClose={() => setDialog(null)}
          onOpenExisting={openProject}
          onCreated={(id) => {
            openProject(id);
            run(reload);
          }}
        />
      )}
      {dialog?.kind === "wrapUp" && project && (
        <WrapUpDialog
          project={project}
          initial={dialog.initial}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            run(reload);
          }}
        />
      )}
      {dialog?.kind === "checkpoint" && project && (
        <Dialog title="Checkpoint" onClose={() => setDialog(null)}>
          <div className="dialog-body">
            <p className="hint">
              Saved <Time at={dialog.checkpoint.createdAt} />
            </p>
            <h3>Next step</h3>
            <p>{dialog.checkpoint.nextStep || "None"}</p>
            <h3>Where I left off</h3>
            <p className="notes">{dialog.checkpoint.progress || "No progress note"}</p>
          </div>
          <footer>
            <button onClick={() => setDialog(null)}>Close</button>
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
