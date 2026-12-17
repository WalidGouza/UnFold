import { Folder, Play, Plus } from "lucide-react";
import type { Project } from "./api";
import { Cover } from "./Cover";
import { Dot, StatusBadge, Time } from "./ui";

type Actions = {
  resuming: boolean;
  onOpen: (projectId: number) => void;
  onResume: (projectId: number) => void;
  onOpenFolder: (projectId: number) => void;
};

const summary = (project: Project) => project.nextStep || project.progress || "No checkpoint yet";

export function Library({ projects, onNew, ...actions }: Actions & { projects: Project[]; onNew: () => void }) {
  if (projects.length === 0) {
    return (
      <section className="empty">
        <Cover index={1} />
        <h1>Pick up where you left off</h1>
        <p>Choose a folder you already work in. UnFold remembers your place and never changes your files.</p>
        <button className="primary" onClick={onNew}>
          <Plus /> Add your first project
        </button>
      </section>
    );
  }

  const latest = projects[0];
  return (
    <>
      <div className="page-heading">
        <h1>Project library</h1>
        <button className="primary" onClick={onNew}>
          <Plus /> New project
        </button>
      </div>

      <section className="hero" aria-label={`Continue ${latest.name}`}>
        <Cover index={latest.id} />
        <p className="eyebrow">
          <b>Continue</b> · <Time at={latest.lastActivityAt} />
        </p>
        <h2>{latest.name}</h2>
        <p className="next">
          {latest.nextStep && <span>Next</span>} {summary(latest)}
        </p>
        <div className="actions">
          <button className="primary" aria-disabled={actions.resuming} onClick={() => actions.onResume(latest.id)}>
            <Play fill="currentColor" /> Resume
          </button>
          <button
            className="icon outlined"
            aria-label="Open folder"
            title="Open folder"
            onClick={() => actions.onOpenFolder(latest.id)}
          >
            <Folder />
          </button>
        </div>
      </section>

      <h2>All projects</h2>
      <ul className="grid">
        {projects.map((project) => (
          <ProjectCard key={project.id} project={project} {...actions} />
        ))}
      </ul>
    </>
  );
}

function ProjectCard({ project, resuming, onOpen, onResume, onOpenFolder }: Actions & { project: Project }) {
  return (
    <li className="card">
      <Cover index={project.id} />
      <div className="card-body">
        <h3>
          {/* Its ::after covers the whole card, so one real button makes the card clickable. */}
          <button id={`project-${project.id}`} className="card-link" onClick={() => onOpen(project.id)}>
            {project.name}
          </button>
        </h3>
        <p className="truncate">{summary(project)}</p>
        <div className="meta">
          <StatusBadge status={project.status} />
          {project.categoryName && (
            <span className="status truncate">
              <Dot color={project.categoryColor!} />
              {project.categoryName}
            </span>
          )}
          <Time at={project.lastActivityAt} />
        </div>
      </div>
      <div className="card-actions">
        <button
          className="icon"
          aria-label={`Resume ${project.name}`}
          title="Resume"
          aria-disabled={resuming}
          onClick={() => onResume(project.id)}
        >
          <Play fill="currentColor" />
        </button>
        <button
          className="icon"
          aria-label={`Open folder of ${project.name}`}
          title="Open folder"
          onClick={() => onOpenFolder(project.id)}
        >
          <Folder />
        </button>
      </div>
    </li>
  );
}
