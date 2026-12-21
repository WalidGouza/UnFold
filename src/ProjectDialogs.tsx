import { FolderOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  type Category,
  type Choice,
  type DraftItem,
  type PreviewItem,
  type Project,
  type Resource,
  type Template,
  type TemplatePreview,
  api,
  toAppError,
} from "./api";
import { CoverField } from "./Cover";
import { FormDialog } from "./Dialog";
import { KindIcon, PathField, summary } from "./items";
import { CategoryField, Field, StatusField } from "./ui";

type Props = {
  /** The project to edit, or nothing to create one. */
  project?: Project;
  defaultCover: number;
  categories: Category[];
  /** Offered when creating a project. */
  templates?: Template[];
  onTemplatesChanged?: () => void;
  onClose: () => void;
  onSaved: (projectId: number) => void;
  onOpenExisting: (projectId: number) => void;
};

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";

export function ProjectDialog({ project, defaultCover, categories, templates = [], onClose, onSaved, onOpenExisting, ...props }: Props) {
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

  // A template's items are checked against the chosen folder. Nothing is created until Create.
  const [templateId, setTemplateId] = useState<number | null>(null);
  const [preview, setPreview] = useState<TemplatePreview | null>(null);
  const [previewError, setPreviewError] = useState("");
  /** A new target for an item, or `null` to leave it out. */
  const [fixes, setFixes] = useState<Record<string, string | null>>({});
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    setPreview(null);
    setPreviewError("");
    setFixes({});
    if (templateId === null || !form.rootPath) return;
    let current = true;
    api.previewTemplate(templateId, form.rootPath).then(
      (found) => current && setPreview(found),
      (error) => current && setPreviewError(toAppError(error).message),
    );
    return () => void (current = false);
  }, [templateId, form.rootPath]);
  const resolved = (item: PreviewItem) => !item.problem || fixes[item.key] === null || Boolean(fixes[item.key]?.trim());
  const templateReady = templateId === null || (preview !== null && preview.items.every(resolved));

  function chooseTemplate(id: number | null) {
    setTemplateId(id);
    setDeleting(false);
    const template = templates.find((t) => t.id === id);
    if (template) change({ cover: template.cover, categoryId: template.categoryId });
  }

  async function deleteTemplate() {
    if (!deleting) return setDeleting(true);
    await api.deleteTemplate(templateId!);
    chooseTemplate(null);
    props.onTemplatesChanged?.();
  }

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
      else if (templateId !== null) savedId.current = await api.createFromTemplate(templateId, values, nextStep, fixes);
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
      complete={Boolean(name.trim() && form.rootPath) && templateReady}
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
      {!project && templates.length > 0 && (
        <div className="path">
          <Field label="Start from">
            <select value={templateId ?? ""} onChange={(e) => chooseTemplate(Number(e.target.value) || null)}>
              <option value="">An empty project</option>
              {templates.map(({ id, name }) => (
                <option key={id} value={id}>
                  Template: {name}
                </option>
              ))}
            </select>
          </Field>
          {templateId !== null && (
            <button type="button" className={deleting ? "danger" : undefined} onClick={deleteTemplate}>
              {deleting ? "Delete permanently" : "Delete template"}
            </button>
          )}
        </div>
      )}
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
      {templateId !== null && !form.rootPath && <small>Choose the folder to see how the template fits it.</small>}
      {previewError && <div role="alert">{previewError}</div>}
      {preview && (
        <TemplateFit
          preview={preview}
          root={form.rootPath}
          fixes={fixes}
          onFix={(key, value) => {
            const next = { ...fixes };
            if (value === undefined) delete next[key];
            else next[key] = value;
            setFixes(next);
          }}
        />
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

/** Each template item in the chosen folder. What doesn't resolve is fixed or left out before Create. */
function TemplateFit(props: {
  preview: TemplatePreview;
  root: string;
  fixes: Record<string, string | null>;
  onFix: (key: string, value: string | null | undefined) => void;
}) {
  const { preview, root, fixes, onFix } = props;
  const pick = (item: PreviewItem) =>
    item.kind === "file" ? () => api.pickFile(root) : item.kind === "folder" ? () => api.pickFolder(root) : api.pickProgram;
  const open = preview.items.filter((item) => item.problem && fixes[item.key] !== null && !fixes[item.key]?.trim());
  return (
    <div role="status" className="fit">
      {preview.duplicate && <small>This folder already belongs to {preview.duplicate}.</small>}
      <small>
        {preview.items.length - preview.items.filter((i) => i.problem).length} of {preview.items.length} items are ready.
        {open.length > 0 && " Fix or leave out the others. Nothing is guessed or created for you."}
      </small>
      <ul className="rows" aria-label="Template items">
        {preview.items.map((item) => (
          <li key={item.key}>
            <KindIcon kind={item.kind} />
            <span>
              <b>{item.name}</b>
              <small>{item.problem ?? (item.target || "Project folder")}</small>
            </span>
            {item.problem && (
              <>
                <label className="choice">
                  <input
                    type="checkbox"
                    checked={fixes[item.key] === null}
                    onChange={(e) => onFix(item.key, e.target.checked ? null : undefined)}
                  />
                  <span>Leave out</span>
                </label>
                {fixes[item.key] !== null &&
                  (item.kind === "link" ? (
                    <Field label={`New address for ${item.name}`}>
                      <input placeholder="https://" value={fixes[item.key] ?? ""} onChange={(e) => onFix(item.key, e.target.value)} />
                    </Field>
                  ) : (
                    <PathField
                      label={`New target for ${item.name}`}
                      value={fixes[item.key] ?? ""}
                      pick={pick(item)}
                      onChange={(value) => onFix(item.key, value)}
                    />
                  ))}
                {fixes[item.key] === null && item.usedBy.length > 0 && (
                  <small className="fields">Also leaves out {item.usedBy.join(", ")}.</small>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Saves the project's setup for other projects. Each item that points outside it needs a decision. */
export function SaveTemplateDialog({ project, onClose, onSaved }: { project: Project; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(project.name);
  const [items, setItems] = useState<DraftItem[] | null>(null);
  const [error, setError] = useState("");
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  useEffect(() => {
    api.templateDraft(project.id).then(setItems, (error) => setError(toAppError(error).message));
  }, [project.id]);

  function choose(key: string, choice: Choice | undefined) {
    const next = { ...choices };
    if (choice) next[key] = choice;
    else delete next[key];
    setChoices(next);
  }

  const reviewed = items !== null && items.every(({ key, review }) => !review || choices[key]);
  return (
    <FormDialog
      title="Save as template"
      dirty={name !== project.name || Object.keys(choices).length > 0}
      complete={Boolean(name.trim()) && reviewed}
      submitLabel="Save template"
      onSave={() => api.saveTemplate(project.id, name, choices)}
      onSaved={onSaved}
      onClose={onClose}
    >
      <p>
        Keeps the resources, launch profiles, cover and category, so another project can start from them. Never its
        notes, decisions, pins, status, approvals or history.
      </p>
      <Field label="Template name">
        <input required value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {error && <div role="alert">{error}</div>}
      {items?.length === 0 && <p>This project has no resources or launch profile actions to keep yet.</p>}
      {items && items.length > 0 && (
        <ul className="rows" aria-label="Template items">
          {items.map((item) => (
            <li key={item.key}>
              <KindIcon kind={item.kind} />
              <span>
                <b>{item.name}</b>
                <small>{summary(item)}</small>
              </span>
              {item.review ? (
                <select
                  aria-label={`What to keep of ${item.name}`}
                  value={choices[item.key] ?? ""}
                  onChange={(e) => choose(item.key, e.target.value as Choice)}
                >
                  <option value="" disabled>
                    Review…
                  </option>
                  <option value="keep">Keep as is</option>
                  <option value="slot">Ask for each project</option>
                  <option value="omit">Leave out</option>
                </select>
              ) : (
                <label className="choice">
                  <input
                    type="checkbox"
                    checked={choices[item.key] !== "omit"}
                    onChange={(e) => choose(item.key, e.target.checked ? undefined : "omit")}
                  />
                  <span>Keep</span>
                </label>
              )}
            </li>
          ))}
        </ul>
      )}
      {items?.some(({ review }) => review) && (
        <small>Items outside the project folder, web addresses and command arguments are kept only if you choose.</small>
      )}
    </FormDialog>
  );
}
