import { useRef, useState } from "react";
import { type Category, type Status, api, toAppError } from "./api";
import { FormDialog } from "./Dialog";
import { Dot, Field, StatusField } from "./ui";

type Props = {
  categories: Category[];
  onClose: () => void;
  onCreated: (projectId: number) => void;
  onOpenExisting: (projectId: number) => void;
};

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";

export function NewProjectDialog({ categories, onClose, onCreated, onOpenExisting }: Props) {
  const [rootPath, setRootPath] = useState("");
  const [typedName, setTypedName] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [status, setStatus] = useState<Status>("active");
  const [nextStep, setNextStep] = useState("");
  const [duplicate, setDuplicate] = useState<{ id: number; name: string } | null>(null);
  const createdId = useRef(0);
  const [pickError, setPickError] = useState("");

  // The folder name is only a suggestion: once the user edits the name, it wins.
  const name = typedName ?? folderName(rootPath);

  function changeFolder(path: string) {
    setRootPath(path);
    setDuplicate(null);
  }

  async function browse() {
    setPickError("");
    try {
      const folder = await api.pickFolder();
      if (folder) changeFolder(folder);
    } catch (error) {
      setPickError(toAppError(error).message);
    }
  }

  async function save() {
    try {
      const project = { name, rootPath, categoryId, status, nextStep, allowDuplicate: duplicate !== null };
      createdId.current = await api.createProject(project);
    } catch (error) {
      const appError = toAppError(error);
      if (appError.kind === "duplicate") {
        setDuplicate({ id: appError.projectId, name: appError.projectName });
      }
      throw error;
    }
  }

  return (
    <FormDialog
      title="New project"
      dirty={Boolean(rootPath || typedName || nextStep)}
      submitLabel={duplicate ? "Create anyway" : "Create project"}
      errorAction={
        duplicate && (
          <button type="button" onClick={() => onOpenExisting(duplicate.id)}>
            Open {duplicate.name}
          </button>
        )
      }
      onSave={save}
      onSaved={() => onCreated(createdId.current)}
      onClose={onClose}
    >
      <div className="with-button">
        <Field label="Project folder">
          <input
            className="path"
            required
            spellCheck={false}
            value={rootPath}
            onChange={(e) => changeFolder(e.target.value)}
          />
        </Field>
        <button type="button" onClick={browse}>
          Browse
        </button>
      </div>
      {pickError && <p role="alert">{pickError}</p>}
      <Field label="Project name">
        <input required value={name} onChange={(e) => setTypedName(e.target.value)} />
      </Field>
      <div className="two-fields">
        <Field label="Category">
          <span className="select">
            <Dot color={categories.find((c) => c.id === categoryId)?.color ?? "var(--border)"} />
            <select
              value={categoryId ?? ""}
              onChange={(e) => setCategoryId(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">Uncategorized</option>
              {categories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </span>
        </Field>
        <StatusField label="Status" value={status} onChange={setStatus} />
      </div>
      <Field label="Next step" hint="(optional)">
        <input value={nextStep} onChange={(e) => setNextStep(e.target.value)} />
      </Field>
    </FormDialog>
  );
}
