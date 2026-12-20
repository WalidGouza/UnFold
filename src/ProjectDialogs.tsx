import { FolderOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Category, type Project, type Resource, api, toAppError } from "./api";
import { CoverField } from "./Cover";
import { FormDialog } from "./Dialog";
import { CategoryField, Field, StatusField } from "./ui";

type Props = {
  /** The project to edit, or nothing to create one. */
  project?: Project;
  defaultCover: number;
  categories: Category[];
  onClose: () => void;
  onSaved: (projectId: number) => void;
  onOpenExisting: (projectId: number) => void;
};

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";

export function ProjectDialog({ project, defaultCover, categories, onClose, onSaved, onOpenExisting }: Props) {
  const initial = {
    typedName: project?.name ?? null,
    rootPath: project?.rootPath ?? "",
    categoryId: project?.categoryId ?? null,
    status: project?.status ?? ("active" as const),
    cover: project?.cover ?? defaultCover,
    nextStep: "",
  };
  const [form, setForm] = useState<Omit<typeof initial, "status"> & Pick<Project, "status">>(initial);
  const [duplicate, setDuplicate] = useState<{ id: number; name: string } | null>(null);
  const [pickError, setPickError] = useState("");
  const savedId = useRef(project?.id ?? 0);

  const change = (part: Partial<typeof form>) => setForm({ ...form, ...part });
  // The folder name is only a suggestion: once the project has its own name, that one wins.
  const name = form.typedName ?? folderName(form.rootPath);

  // A moved project takes the files inside it along: show which ones are in the new folder.
  const [followers, setFollowers] = useState<Resource[]>([]);
  const movedTo = project && form.rootPath !== project.rootPath ? form.rootPath : "";
  useEffect(() => {
    setFollowers([]);
    if (!movedTo) return;
    let current = true;
    api.previewRelink(project!.id, movedTo).then(
      (found) => current && setFollowers(found),
      // Saving checks the folder again and explains the problem.
      () => {},
    );
    return () => void (current = false);
  }, [movedTo]);
  const missing = followers.filter(({ problem }) => problem);

  async function browse() {
    setPickError("");
    try {
      const folder = await api.pickFolder();
      if (!folder) return;
      change({ rootPath: folder });
      setDuplicate(null);
    } catch (error) {
      setPickError(toAppError(error).message);
    }
  }

  async function save() {
    const { rootPath, categoryId, status, cover, nextStep } = form;
    const values = { name, rootPath, categoryId, status, cover, allowDuplicate: duplicate !== null };
    try {
      if (project) await api.updateProject(project.id, values);
      else savedId.current = await api.createProject(values, nextStep);
    } catch (error) {
      const appError = toAppError(error);
      if (appError.kind === "duplicate") {
        setDuplicate({ id: appError.projectId, name: appError.projectName });
      }
      throw error;
    }
  }

  const submitLabel = project ? "Save changes" : "Create project";
  return (
    <FormDialog
      title={project ? "Edit project" : "New project"}
      dirty={(Object.keys(initial) as (keyof typeof initial)[]).some((key) => form[key] !== initial[key])}
      complete={Boolean(name.trim() && form.rootPath)}
      submitLabel={duplicate ? (project ? "Save anyway" : "Create anyway") : submitLabel}
      errorAction={
        duplicate && (
          <button type="button" onClick={() => onOpenExisting(duplicate.id)}>
            Open {duplicate.name}
          </button>
        )
      }
      onSave={save}
      onSaved={() => onSaved(savedId.current)}
      onClose={onClose}
    >
      <CoverField value={form.cover} onChange={(cover) => change({ cover })} />
      <button type="button" onClick={browse}>
        <FolderOpen />
        {form.rootPath ? "Change folder" : "Choose folder"}
      </button>
      <code>{form.rootPath}</code>
      {pickError && <div role="alert">{pickError}</div>}
      {followers.length > 0 && (
        <div role="status">
          <small>
            {followers.length - missing.length} of {followers.length} saved items inside the project are in this folder.
            {missing.length > 0 && " Missing, and left for you to repair:"}
          </small>
          {missing.map(({ kind, id, name, target }) => (
            <p key={`${kind} ${id}`}>
              {name} · {target}
            </p>
          ))}
        </div>
      )}
      <Field label="Project name">
        <input required value={name} onChange={(e) => change({ typedName: e.target.value })} />
      </Field>
      <CategoryField categories={categories} value={form.categoryId} onChange={(categoryId) => change({ categoryId })} />
      <StatusField value={form.status} onChange={(status) => change({ status })} />
      {!project && (
        <Field label="Next step (optional)">
          <input value={form.nextStep} onChange={(e) => change({ nextStep: e.target.value })} />
        </Field>
      )}
    </FormDialog>
  );
}

type RemoveProps = { project: Project; onClose: () => void; onSaved: () => void };

/** Three pins is the limit: a new one takes the place of the one the user picks. */
export function ReplacePinDialog(props: { project: Project; pinned: Project[]; onClose: () => void; onSaved: () => void }) {
  const { project, pinned, onClose, onSaved } = props;
  const [replaced, setReplaced] = useState<number>();
  return (
    <FormDialog
      title="Replace a pin?"
      dirty={false}
      complete={replaced !== undefined}
      submitLabel={`Pin ${project.name}`}
      onSave={() => api.setPins(pinned.map(({ id }) => (id === replaced ? project.id : id)))}
      onSaved={onSaved}
      onClose={onClose}
    >
      <p>Three projects are pinned. Choose the one “{project.name}” replaces.</p>
      {pinned.map(({ id, name }) => (
        <label key={id} className="choice">
          <input type="radio" name="replaced" checked={replaced === id} onChange={() => setReplaced(id)} />
          <span>{name}</span>
        </label>
      ))}
    </FormDialog>
  );
}

export function RemoveProjectDialog({ project, onClose, onSaved }: RemoveProps) {
  return (
    <FormDialog
      title="Remove project?"
      dirty={false}
      danger
      submitLabel="Remove permanently"
      onSave={() => api.removeProject(project.id)}
      onSaved={onSaved}
      onClose={onClose}
    >
      <p>
        Delete “{project.name}” and all its local checkpoints, resources and launch profiles from UnFold? You cannot undo this. Files in{" "}
        {project.rootPath} will stay untouched.
      </p>
    </FormDialog>
  );
}
