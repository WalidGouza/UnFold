import { ArrowLeft, Folder, LayoutGrid, List, Play, Plus } from "lucide-react";
import { type Project, type Status, statuses } from "./api";
import { Cover } from "./Cover";
import { MenuButton, type ProjectActions } from "./ProjectMenu";
import { StatusBadge, Time, statusLabel } from "./ui";

export type Query = {
  view: "library" | "favorites" | "archive";
  text: string;
  categoryId: number | null;
  status: Status | null;
  sort: "recent" | "name";
};

export const noFilters = { text: "", categoryId: null, status: null };

const isFiltered = (query: Query) => Boolean(query.text.trim() || query.categoryId || query.status);

/** `projects` arrives newest activity first, so "recent" keeps the order. */
export function findProjects(projects: Project[], query: Query) {
  const text = query.text.trim().toLowerCase();
  const found = projects.filter(
    (project) =>
      project.archived === (query.view === "archive") &&
      (query.view !== "favorites" || project.favorite) &&
      (query.categoryId === null || project.categoryId === query.categoryId) &&
      (query.status === null || project.status === query.status) &&
      (project.name.toLowerCase().includes(text) || (project.nextStep ?? "").toLowerCase().includes(text)),
  );
  return query.sort === "name" ? found.sort((a, b) => a.name.localeCompare(b.name)) : found;
}

const views = {
  library: { title: "Project library", empty: "Your projects are all archived." },
  favorites: { title: "Favorites", empty: "Add a project to your favorites from its actions menu." },
  archive: { title: "Archive", empty: "Projects you archive wait here until you restore them." },
};

const summary = (project: Project) => project.nextStep || project.progress || "No checkpoint yet";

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
  if (projects.length === 0) {
    return (
      <section className="empty">
        <Cover index={0} hero />
        <h1 tabIndex={-1}>Pick up where you left off</h1>
        <p>Choose a folder you already work in. UnFold remembers your place and never changes your files.</p>
        <button className="primary" onClick={onNew}>
          <Plus /> Add your first project
        </button>
      </section>
    );
  }

  const found = findProjects(projects, query);
  const filtered = isFiltered(query);
  const latest =
    query.view === "library" &&
    !filtered &&
    projects.find((project) => !project.archived && project.status !== "completed");

  return (
    <>
      <div className="page-heading">
        <h1 tabIndex={-1}>{categoryName ?? views[query.view].title}</h1>
        <button className="primary" onClick={onNew}>
          <Plus /> New project
        </button>
      </div>

      {latest && (
        <section className="hero" aria-label={`Continue ${latest.name}`}>
          <Cover index={latest.cover} hero />
          <p className="eyebrow">
            Continue &nbsp; · &nbsp; <Time at={latest.lastActivityAt} />
          </p>
          <h2>{latest.name}</h2>
          <p className="next truncate">
            {latest.nextStep && <span>Next</span>} {summary(latest)}
          </p>
          <div className="actions">
            <button className="primary" aria-disabled={resuming} onClick={() => actions.onResume(latest)}>
              <Play fill="currentColor" /> Resume
            </button>
            <button
              className="icon outlined"
              aria-label="Open folder"
              title="Open folder"
              onClick={() => actions.onOpenFolder(latest)}
            >
              <Folder />
            </button>
            <span className="profile">Project folder</span>
          </div>
        </section>
      )}

      <div className="toolbar">
        <h2>{query.text.trim() || query.status ? `Results (${found.length})` : "All projects"}</h2>
        <span role="status" className="sr-only">
          {found.length === 1 ? "1 project" : `${found.length} projects`}
        </span>
        <div className="toolbar-controls">
          {filtered && (
            <button className="outlined" onClick={() => onQuery(noFilters)}>
              Clear filters
            </button>
          )}
          <select
            aria-label="Status"
            value={query.status ?? ""}
            onChange={(e) => onQuery({ status: (e.target.value || null) as Status | null })}
          >
            <option value="">Status</option>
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
          <div className="toggle" role="group" aria-label="Layout">
            <button aria-label="Grid" title="Grid" aria-pressed={layout === "grid"} onClick={() => onLayout("grid")}>
              <LayoutGrid />
            </button>
            <button aria-label="List" title="List" aria-pressed={layout === "list"} onClick={() => onLayout("list")}>
              <List />
            </button>
          </div>
        </div>
      </div>

      {found.length === 0 ? (
        <div className="empty">
          <h2>{filtered ? "No matching projects" : "Nothing here yet"}</h2>
          {!filtered && <p>{views[query.view].empty}</p>}
          <button className="outlined" onClick={() => onQuery({ view: "library", ...noFilters })}>
            <ArrowLeft /> Back to library
          </button>
        </div>
      ) : (
        <div className={layout}>
          {layout === "list" && (
            <div className="list-head" aria-hidden>
              <span>Project</span>
              <span>Next step</span>
              <span>Status</span>
              <span>Last active</span>
            </div>
          )}
          <ul>
            {found.map((project) => (
              <ProjectCard key={project.id} project={project} actions={actions} />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** The same markup serves the grid and the list; CSS lays it out. */
function ProjectCard({ project, actions }: { project: Project; actions: ProjectActions }) {
  return (
    <li className="card">
      <Cover index={project.cover} />
      <div className="card-body">
        <div className="card-title">
          <h3>
            {/* Its ::after covers the whole card, so one real button makes the card clickable. */}
            <button id={`project-${project.id}`} className="card-link" onClick={() => actions.onOpen(project)}>
              {project.name}
            </button>
          </h3>
          <MenuButton project={project} actions={actions} />
        </div>
        <p className="truncate">{summary(project)}</p>
        <div className="meta">
          <StatusBadge status={project.status} />
          <Time at={project.lastActivityAt} />
        </div>
      </div>
    </li>
  );
}
