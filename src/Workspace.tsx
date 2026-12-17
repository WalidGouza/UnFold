import {
  ArchiveRestore,
  ArrowLeft,
  Check,
  Clock,
  Copy,
  Folder,
  GitCommitVertical,
  Pencil,
  Play,
  Plus,
  Terminal,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Checkpoint, type Project, api } from "./api";
import { Cover } from "./Cover";
import { MenuButton, type ProjectActions } from "./ProjectMenu";
import { StatusBadge, Time } from "./ui";

type Props = {
  project: Project;
  resuming: boolean;
  actions: ProjectActions;
  /** Runs an action and shows its failure with a Retry button. */
  run: (action: () => Promise<void>) => void;
  onCopyPath: () => void;
  onBack: () => void;
  onWrapUp: () => void;
  onRead: (checkpoint: Checkpoint) => void;
};

export function Workspace({ project, resuming, actions, run, onCopyPath, onBack, onWrapUp, onRead }: Props) {
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current!.focus(), []);

  // Saving a checkpoint moves lastActivityAt, which reloads the history.
  useEffect(() => {
    run(async () => setCheckpoints(await api.listCheckpoints(project.id)));
  }, [project.id, project.lastActivityAt]);

  const latest = checkpoints[0];
  return (
    <>
      <div className="page-heading">
        <nav className="breadcrumb" aria-label="Breadcrumb">
          <button onClick={onBack}>
            <ArrowLeft /> Library
          </button>
          <span aria-hidden>/</span>
          <span aria-current="page" className="truncate">
            {project.name}
          </span>
        </nav>
        <div className="heading-actions">
          <button className="outlined" onClick={onWrapUp}>
            <Check /> Wrap up
          </button>
          <MenuButton project={project} actions={actions} />
        </div>
      </div>

      <section className="hero" aria-label="Project">
        <Cover index={project.cover} hero />
        <div className="title-row">
          <h1 ref={heading} tabIndex={-1}>
            {project.name}
          </h1>
          <StatusBadge status={project.status} />
        </div>
        <p className="next truncate">
          <span>Next step</span>{" "}
          {project.nextStep || (
            <button className="link" onClick={onWrapUp}>
              <Plus /> Add next step
            </button>
          )}
        </p>
        <div className="actions">
          {project.archived ? (
            <>
              <button className="primary" onClick={() => actions.onArchive(project)}>
                <ArchiveRestore /> Restore
              </button>
              <p>This project is archived. Restore it to resume.</p>
            </>
          ) : (
            <>
              <button className="primary" aria-disabled={resuming} onClick={() => actions.onResume(project)}>
                <Play fill="currentColor" /> Resume
              </button>
              <span className="profile">Project folder</span>
            </>
          )}
        </div>
      </section>

      <section className="path-bar" aria-label="Project folder">
        <Folder />
        <code className="truncate" title={project.rootPath}>
          {project.rootPath}
        </code>
        <button className="icon" aria-label="Copy path" title="Copy path" onClick={onCopyPath}>
          <Copy />
        </button>
        <button className="outlined" onClick={() => actions.onOpenFolder(project)}>
          <Folder /> Open folder
        </button>
        <button className="outlined" onClick={() => run(() => api.openTerminal(project.id))}>
          <Terminal /> Terminal
        </button>
      </section>

      <div className="columns">
        <section className="panel">
          <div className="panel-heading">
            <h2>Where I left off</h2>
            <button className="icon" aria-label="Write a checkpoint" title="Write a checkpoint" onClick={onWrapUp}>
              <Pencil />
            </button>
          </div>
          <p className="notes">{project.progress || "No progress note yet."}</p>
          {latest && (
            <p className="hint">
              <Clock /> Saved <Time at={latest.createdAt} />
            </p>
          )}
        </section>

        <section className="panel">
          <div className="panel-heading">
            <h2>Checkpoint history</h2>
          </div>
          {checkpoints.length === 0 && <small>Your saved checkpoints will appear here.</small>}
          <ol className="history">
            {checkpoints.map((checkpoint) => (
              <li key={checkpoint.id}>
                <button className="item" onClick={() => onRead(checkpoint)}>
                  <GitCommitVertical />
                  <span className="truncate">{checkpoint.progress || `Next: ${checkpoint.nextStep}`}</span>
                  <Time at={checkpoint.createdAt} />
                </button>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}
