import { Archive, ArchiveRestore, Pencil, Play, Star, Trash2 } from "lucide-react";
import type { Project } from "./api";

export type ProjectActions = {
  onOpen: (project: Project) => void;
  /** Without a profile, the project's default one opens. */
  onResume: (project: Project, profileId?: number) => void;
  onOpenFolder: (project: Project) => void;
  onFavorite: (project: Project) => void;
  onArchive: (project: Project) => void;
  onEdit: (project: Project) => void;
  onRemove: (project: Project) => void;
};

type Props = { project: Project; actions: ProjectActions };

/** `label` names the project when several Resume buttons share the page. */
export function ResumeButton({
  project,
  actions,
  resuming,
  label,
  profileId,
}: Props & { resuming: boolean; label?: string; profileId?: number }) {
  return (
    <button
      className="primary"
      title="Open what this project needs"
      aria-label={label}
      aria-disabled={resuming}
      onClick={() => actions.onResume(project, profileId)}
    >
      <Play fill="currentColor" />
      Resume
    </button>
  );
}

export function ProjectTools({ project, actions }: Props) {
  const { name, favorite, archived } = project;
  return (
    <div className="tools">
      {!archived && (
        <>
          <button
            title={favorite ? "Unfavorite" : "Favorite"}
            aria-label={`Favorite ${name}`}
            aria-pressed={favorite}
            onClick={() => actions.onFavorite(project)}
          >
            <Star fill={favorite ? "#ffc568" : "none"} />
          </button>
          <button title="Edit project" aria-label={`Edit ${name}`} onClick={() => actions.onEdit(project)}>
            <Pencil />
          </button>
        </>
      )}
      <button
        title={archived ? "Restore" : "Archive project"}
        aria-label={`${archived ? "Restore" : "Archive"} ${name}`}
        onClick={() => actions.onArchive(project)}
      >
        {archived ? <ArchiveRestore /> : <Archive />}
      </button>
      <button title="Remove project" aria-label={`Remove ${name}`} onClick={() => actions.onRemove(project)}>
        <Trash2 />
      </button>
    </div>
  );
}
