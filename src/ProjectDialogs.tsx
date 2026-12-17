import { useEffect, useState } from "react";
import { type Category, type Project, api } from "./api";
import { CoverField } from "./Cover";
import { FormDialog } from "./Dialog";
import { CategoryField, Field, StatusField } from "./ui";

type Props = { project: Project; onClose: () => void; onSaved: () => void };

export function EditProjectDialog({ project, categories, onClose, onSaved }: Props & { categories: Category[] }) {
  const [name, setName] = useState(project.name);
  const [categoryId, setCategoryId] = useState(project.categoryId);
  const [status, setStatus] = useState(project.status);
  const [cover, setCover] = useState(project.cover);
  const dirty =
    name !== project.name ||
    categoryId !== project.categoryId ||
    status !== project.status ||
    cover !== project.cover;

  return (
    <FormDialog
      title="Edit project"
      dirty={dirty}
      submitLabel="Save changes"
      onSave={() => api.updateProject(project.id, { name, categoryId, status, cover })}
      onSaved={onSaved}
      onClose={onClose}
    >
      <CoverField value={cover} onChange={setCover} />
      <Field label="Project name">
        <input required value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="two-fields">
        <CategoryField categories={categories} value={categoryId} onChange={setCategoryId} />
        <StatusField label="Status" value={status} onChange={setStatus} />
      </div>
      <p className="hint">This changes the project in UnFold. The folder keeps its name.</p>
    </FormDialog>
  );
}

export function RemoveProjectDialog({ project, onClose, onSaved }: Props) {
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    // Without the count, the text below still says that every checkpoint goes.
    api.listCheckpoints(project.id).then((checkpoints) => setCount(checkpoints.length), () => {});
  }, [project.id]);

  return (
    <FormDialog
      title={`Remove ${project.name}?`}
      dirty={false}
      submitLabel="Remove permanently"
      onSave={() => api.removeProject(project.id)}
      onSaved={onSaved}
      onClose={onClose}
    >
      <p>
        UnFold will erase this project's name, category, status and{" "}
        {count === null ? "all of its checkpoints" : count === 1 ? "1 checkpoint" : `${count} checkpoints`}. You can't
        undo this.
      </p>
      <p>The folder and every file in it stay where they are:</p>
      <p className="path">{project.rootPath}</p>
      {!project.archived && <p className="hint">To hide the project and keep its history, archive it instead.</p>}
    </FormDialog>
  );
}
