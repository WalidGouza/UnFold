import { Archive, ArchiveRestore, Ellipsis, Pencil, Play, Star, Trash2 } from "lucide-react";
import type { Project } from "./api";
import { Dialog } from "./Dialog";

export type ProjectActions = {
  onOpen: (project: Project) => void;
  onMenu: (project: Project) => void;
  onResume: (project: Project) => void;
  onOpenFolder: (project: Project) => void;
  onFavorite: (project: Project) => void;
  onArchive: (project: Project) => void;
  onEdit: (project: Project) => void;
  onRemove: (project: Project) => void;
};

export function MenuButton({ project, actions }: { project: Project; actions: ProjectActions }) {
  const label = `Actions for ${project.name}`;
  return (
    <button className="icon" aria-label={label} title={label} aria-haspopup="dialog" onClick={() => actions.onMenu(project)}>
      <Ellipsis />
    </button>
  );
}

export function ProjectMenu(props: { project: Project; actions: ProjectActions; onClose: () => void }) {
  const { project, actions, onClose } = props;
  const pick = (action: (project: Project) => void) => () => {
    onClose();
    action(project);
  };

  return (
    <Dialog title={project.name} onClose={onClose}>
      <div className="dialog-body menu">
        {!project.archived && (
          <button className="item" onClick={pick(actions.onResume)}>
            <Play /> Resume
          </button>
        )}
        <button className="item" onClick={pick(actions.onEdit)}>
          <Pencil /> Edit project
        </button>
        <button className="item" onClick={pick(actions.onFavorite)}>
          <Star /> {project.favorite ? "Remove from favorites" : "Add to favorites"}
        </button>
        <button className="item" onClick={pick(actions.onArchive)}>
          {project.archived ? <ArchiveRestore /> : <Archive />} {project.archived ? "Restore" : "Archive"}
        </button>
        <button className="item danger" onClick={pick(actions.onRemove)}>
          <Trash2 /> Remove project
        </button>
      </div>
    </Dialog>
  );
}
