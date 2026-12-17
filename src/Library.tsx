import { FolderOpen, LayoutGrid, List, Plus } from "lucide-react";
import { type Project, type Status, statuses } from "./api";
import { Cover } from "./Cover";
import { Hero } from "./Hero";
import { type ProjectActions, ProjectTools, ResumeButton } from "./ProjectTools";
import { StatusBadge, Time, statusLabel } from "./ui";

export type Query = {
  view: "library" | "favorites" | "archive";
  text: string;
  /** `null` shows every category, and `uncategorized` the projects without one. */
  categoryId: number | null;
  status: Status | null;
  sort: "recent" | "name";
};

/** Real category IDs start at 1. */
export const uncategorized = 0;

export const noFilters = { text: "", categoryId: null, status: null };

const isFiltered = (query: Query) => Boolean(query.text.trim() || query.categoryId !== null || query.status);

/** `projects` arrives newest activity first, so "recent" keeps the order. */
export function findProjects(projects: Project[], query: Query) {
  const text = query.text.trim().toLowerCase();
  const found = projects.filter(
    (project) =>
      project.archived === (query.view === "archive") &&
      (query.view !== "favorites" || project.favorite) &&
      (query.categoryId === null || (project.categoryId ?? uncategorized) === query.categoryId) &&
      (query.status === null || project.status === query.status) &&
      (project.name.toLowerCase().includes(text) || (project.nextStep ?? "").toLowerCase().includes(text)),
  );
  return query.sort === "name" ? found.sort((a, b) => a.name.localeCompare(b.name)) : found;
}

const views = {
  library: { title: "Project library", empty: "Your active library is empty." },
  favorites: { title: "Favorites", empty: "Star a project to add it here." },
  archive: { title: "Archive", empty: "No archived projects." },
};

type Props = {
  projects: Project[];
  query: Query;
  categoryName?: string;
  layout: "grid" | "list";
  resuming: boolean;
  actions: ProjectActions;
  onQuery: (change: Partial<Query>) => void;
  onLayout: (layout: "grid" | "list") => void;
  onNew: () => void;
};

export function Library(props: Props) {
  const { projects, query, categoryName, layout, resuming, actions, onQuery, onLayout, onNew } = props;
  const found = findProjects(projects, query);
  const filtered = isFiltered(query);
  const latest =
    query.view === "library" &&
    !filtered &&
    projects.find((project) => !project.archived && project.status !== "completed");

  return (
    <div className="enter">
      <h1 tabIndex={-1}>{views[query.view].title}</h1>

      {latest && (
        <Hero project={latest} eyebrow="CONTINUE" title={<h2>{latest.name}</h2>}>
          <ResumeButton project={latest} actions={actions} resuming={resuming} />
          <button onClick={() => actions.onOpen(latest)}>View workspace</button>
        </Hero>
      )}

      <div className="line">
        <h2>{categoryName ?? (filtered ? "Results" : "All projects")}</h2>
        <span role="status" className="sr-only">
          {found.length === 1 ? "1 project" : `${found.length} projects`}
        </span>
        {filtered && <button onClick={() => onQuery(noFilters)}>Clear filters</button>}
        <select
          aria-label="Filter by status"
          value={query.status ?? ""}
          onChange={(e) => onQuery({ status: (e.target.value || null) as Status | null })}
        >
          <option value="">All statuses</option>
          {statuses.map((status) => (
            <option key={status} value={status}>
              {statusLabel[status]}
            </option>
          ))}
        </select>
        <select
          aria-label="Sort by"
          value={query.sort}
          onChange={(e) => onQuery({ sort: e.target.value as Query["sort"] })}
        >
          <option value="recent">Recent</option>
          <option value="name">Name</option>
        </select>
        <div className="tools" role="group" aria-label="Layout">
          <button
            title="Grid"
            aria-label="Grid"
            aria-pressed={layout === "grid"}
            className={layout === "grid" ? "on" : ""}
            onClick={() => onLayout("grid")}
          >
            <LayoutGrid />
          </button>
          <button
            title="List"
            aria-label="List"
            aria-pressed={layout === "list"}
            className={layout === "list" ? "on" : ""}
            onClick={() => onLayout("list")}
          >
            <List />
          </button>
        </div>
      </div>

      {projects.length === 0 ? (
        <section className="line">
          Choose a folder you already work in. UnFold never changes your files.
          <button className="primary" onClick={onNew}>
            <Plus />
            Add your first project
          </button>
        </section>
      ) : (
        found.length === 0 && (
          <section>
            {filtered ? "No matching projects. Try clearing the filters." : views[query.view].empty}
          </section>
        )
      )}

      <div className={layout}>
        {found.map((project) => (
          <ProjectCard key={project.id} project={project} resuming={resuming} actions={actions} />
        ))}
      </div>
    </div>
  );
}

/** The same markup serves the grid and the list; CSS lays it out. */
function ProjectCard(props: { project: Project; resuming: boolean; actions: ProjectActions }) {
  const { project, resuming, actions } = props;
  return (
    <article>
      <button id={`project-${project.id}`} className="card" title="Open workspace" onClick={() => actions.onOpen(project)}>
        <Cover index={project.cover} />
        <b>{project.name}</b> <span className="snippet">{project.nextStep || project.progress || "No checkpoint yet"}</span>{" "}
        <small>
          {project.categoryName ?? "Uncategorized"} · <Time at={project.lastActivityAt} />
        </small>{" "}
        <StatusBadge status={project.status} />
      </button>
      {!project.archived && (
        <button
          className="shortcut"
          title="Open folder"
          aria-label={`Open folder of ${project.name}`}
          onClick={() => actions.onOpenFolder(project)}
        >
          <FolderOpen />
        </button>
      )}
      <div className="line">
        {project.archived ? (
          <button onClick={() => actions.onArchive(project)}>Restore</button>
        ) : (
          <ResumeButton project={project} actions={actions} resuming={resuming} label={`Resume ${project.name}`} />
        )}
        <ProjectTools project={project} actions={actions} />
      </div>
    </article>
  );
}
