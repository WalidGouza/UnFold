import { Archive, ArchiveRestore, Ellipsis, FolderOpen, LayoutTemplate, Pencil, Pin, PinOff, Sparkles, Play, Star, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Project, ProjectType } from "./api";

export type ProjectActions = {
  /** Opens Intelligence. */
  onRecap: (project: Project) => void;
  onOpen: (project: Project) => void;
  /** Without a profile, the project's default one opens. `actionIds` runs only those of its actions. */
  onResume: (project: Project, profileId?: number, actionIds?: number[]) => void;
  onOpenFolder: (project: Project) => void;
  onFavorite: (project: Project) => void;
  /** Pins or unpins it above the library. Independent of favorites. */
  onPin: (project: Project) => void;
  /** Turns change tracking on or off. Off forgets every baseline. */
  onTrack: (project: Project, on: boolean) => void;
  /** The user's own project type. An empty list goes back to suggestions. */
  onTypes: (project: Project, types: ProjectType[]) => void;
  onRememberGit: (project: Project, on: boolean) => void;
  onAnalysis: (project: Project, on: boolean) => void;
  onFilesOnline: (project: Project, on: boolean) => void;
  onArchive: (project: Project) => void;
  onEdit: (project: Project) => void;
  onSaveTemplate: (project: Project) => void;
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

/** On cards, `menu` gathers the less frequent actions behind a "More actions" button. */
export function ProjectTools({ project, actions, menu = false }: Props & { menu?: boolean }) {
  const { name, favorite, archived } = project;
  if (menu && !archived) return <CardTools project={project} actions={actions} />;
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
          <button
            title={project.pin ? "Unpin" : "Pin to the library"}
            aria-label={`Pin ${name}`}
            aria-pressed={project.pin !== null}
            onClick={() => actions.onPin(project)}
          >
            <Pin />
          </button>
          <button title="Edit project" aria-label={`Edit ${name}`} onClick={() => actions.onEdit(project)}>
            <Pencil />
          </button>
          <button title="Save as template" aria-label={`Save ${name} as template`} onClick={() => actions.onSaveTemplate(project)}>
            <LayoutTemplate />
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

function CardTools({ project, actions }: Props) {
  const { name, favorite } = project;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  // Closes on a click or focus elsewhere, and on Escape, which gives focus back to the button.
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      toggle.current!.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const item = (label: string, Icon: typeof Pencil, run: (project: Project) => void) => (
    <button
      aria-label={`${label} ${name}`}
      onClick={() => {
        setOpen(false);
        run(project);
      }}
    >
      <Icon />
      {label}
    </button>
  );

  return (
    <div className="tools actions" ref={root}>
      <button
        title={favorite ? "Unfavorite" : "Favorite"}
        aria-label={`Favorite ${name}`}
        aria-pressed={favorite}
        onClick={() => actions.onFavorite(project)}
      >
        <Star fill={favorite ? "#ffc568" : "none"} />
      </button>
      <button
        ref={toggle}
        title="More actions"
        aria-label={`More actions for ${name}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Ellipsis />
      </button>
      {open && (
        <div className="popup" role="group" aria-label={`Actions for ${name}`}>
          {!project.archived && item("Catch me up", Sparkles, actions.onRecap)}
          {item("Open folder", FolderOpen, actions.onOpenFolder)}
          {project.pin ? item("Unpin", PinOff, actions.onPin) : item("Pin", Pin, actions.onPin)}
          {item("Edit", Pencil, actions.onEdit)}
          {item("Save as template", LayoutTemplate, actions.onSaveTemplate)}
          {item("Archive", Archive, actions.onArchive)}
          {item("Remove", Trash2, actions.onRemove)}
        </div>
      )}
    </div>
  );
}
