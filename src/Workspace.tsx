import { ArchiveRestore, Check, ChevronLeft, Copy, FolderOpen, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Checkpoint, type Project, api } from "./api";
import { Hero } from "./Hero";
import { type ProjectActions, ProjectTools, ResumeButton } from "./ProjectTools";
import { Time } from "./ui";

type Props = {
  project: Project;
  backLabel: string;
  resuming: boolean;
  actions: ProjectActions;
  /** Runs an action and shows its failure with a Retry button. */
  run: (action: () => Promise<void>, projectId?: number) => void;
  onCopyPath: () => void;
  onBack: () => void;
  /** Without a checkpoint, the draft starts from the latest values. */
  onWrapUp: (checkpoint?: Checkpoint) => void;
};

export function Workspace(props: Props) {
  const { project, backLabel, resuming, actions, run, onCopyPath, onBack, onWrapUp } = props;
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current!.focus({ preventScroll: true }), []);

  // Saving a checkpoint moves lastActivityAt, which reloads the history.
  useEffect(() => {
    run(async () => setCheckpoints(await api.listCheckpoints(project.id)));
  }, [project.id, project.lastActivityAt]);

  return (
    <div className="enter">
      <div className="line">
        <button onClick={onBack}>
          <ChevronLeft />
          {backLabel}
        </button>
        <ProjectTools project={project} actions={actions} />
        {!project.archived && (
          <button onClick={() => onWrapUp()}>
            <Check />
            Wrap up
          </button>
        )}
      </div>

      <Hero
        project={project}
        eyebrow={project.categoryName ?? "Uncategorized"}
        title={
          <h1 ref={heading} tabIndex={-1}>
            {project.name}
          </h1>
        }
      >
        {project.archived ? (
          <>
            <button className="primary" onClick={() => actions.onArchive(project)}>
              <ArchiveRestore />
              Restore
            </button>
            <small>This project is archived. Restore it to work on it again.</small>
          </>
        ) : (
          <>
            <ResumeButton project={project} actions={actions} resuming={resuming} />
            {!project.nextStep && <button onClick={() => onWrapUp()}>Add next step</button>}
            <small>Opens the project folder</small>
          </>
        )}
      </Hero>

      <section className="line" aria-label="Project folder">
        <code>{project.rootPath}</code>
        <button title="Copy path" aria-label="Copy path" onClick={onCopyPath}>
          <Copy />
        </button>
        {!project.archived && (
          <>
            <button onClick={() => actions.onOpenFolder(project)}>
              <FolderOpen />
              Open folder
            </button>
            <button onClick={() => run(() => api.openTerminal(project.id), project.id)}>
              <Terminal />
              Terminal
            </button>
          </>
        )}
      </section>

      <div className="columns">
        <section>
          <h2>Where I left off</h2>
          <p>{project.progress || "No progress note yet."}</p>
          {!project.archived && <button onClick={() => onWrapUp()}>Add checkpoint</button>}
        </section>
        <section>
          <h2>Checkpoint history</h2>
          {checkpoints.length === 0 && <p>Your saved notes will appear here.</p>}
          {checkpoints.map((checkpoint) => (
            <details key={checkpoint.id}>
              <summary>
                <Time at={checkpoint.createdAt} />
              </summary>
              {checkpoint.progress && <p>{checkpoint.progress}</p>}
              <p>Next step · {checkpoint.nextStep || "None"}</p>
              {!project.archived && <button onClick={() => onWrapUp(checkpoint)}>Reuse as draft</button>}
            </details>
          ))}
        </section>
      </div>
    </div>
  );
}
