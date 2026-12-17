import { ArrowLeft, Check, Clock, Copy, Folder, Pencil, Play, Plus, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Checkpoint, type Project, api } from "./api";
import { Cover } from "./Cover";
import { StatusBadge, Time } from "./ui";

type Props = {
  project: Project;
  resuming: boolean;
  /** Runs an action and shows its failure with a Retry button. */
  run: (action: () => Promise<void>) => void;
  onBack: () => void;
  onResume: () => void;
  onWrapUp: () => void;
  onRead: (checkpoint: Checkpoint) => void;
};

export function Workspace({ project, resuming, run, onBack, onResume, onWrapUp, onRead }: Props) {
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [copied, setCopied] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current!.focus(), []);

  // Saving a checkpoint moves lastActivityAt, which reloads the history.
  useEffect(() => {
    run(async () => setCheckpoints(await api.listCheckpoints(project.id)));
  }, [project.id, project.lastActivityAt]);

  async function copyPath() {
    await navigator.clipboard.writeText(project.rootPath);
    setCopied(true);
  }

  const latest = checkpoints[0];
  return (
    <>
      <div className="page-heading">
        <nav className="breadcrumb" aria-label="Breadcrumb">
          <button className="link" onClick={onBack}>
            <ArrowLeft /> Library
          </button>
          <span aria-hidden>/</span>
          <span aria-current="page" className="truncate">
            {project.name}
          </span>
        </nav>
        <button onClick={onWrapUp}>
          <Check /> Wrap up
        </button>
      </div>

      <section className="hero" aria-label="Project">
        <Cover index={project.id} />
        <div className="title-row">
          <h1 ref={heading} tabIndex={-1}>
            {project.name}
          </h1>
          <StatusBadge status={project.status} />
        </div>
        <p className="next">
          <span>Next step</span>{" "}
          {project.nextStep || (
            <button className="link" onClick={onWrapUp}>
              <Plus /> Add next step
            </button>
          )}
        </p>
        <div className="actions">
          <button className="primary" aria-disabled={resuming} onClick={onResume}>
            <Play fill="currentColor" /> Resume
          </button>
          <p>With no launch profile, Resume opens the project folder.</p>
        </div>
      </section>

      <section className="panel path-bar" aria-label="Project folder">
        <div className="path-text">
          <Folder />
          <span className="path">{project.rootPath}</span>
          <button className="icon" aria-label="Copy path" title="Copy path" onClick={() => run(copyPath)}>
            {copied ? <Check /> : <Copy />}
          </button>
        </div>
        <span role="status" className="sr-only">
          {copied && "Path copied"}
        </span>
        <div className="path-actions">
          <button onClick={() => run(() => api.openFolder(project.id))}>
            <Folder /> Open folder
          </button>
          <button onClick={() => run(() => api.openTerminal(project.id))}>
            <Terminal /> Terminal
          </button>
        </div>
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
          <h2>Checkpoint history</h2>
          {checkpoints.length === 0 && <p>No checkpoint yet. Wrap up to save the first one.</p>}
          <ol className="history">
            {checkpoints.map((checkpoint) => (
              <li key={checkpoint.id}>
                <button onClick={() => onRead(checkpoint)}>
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
