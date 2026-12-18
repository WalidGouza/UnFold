import { ArrowUpRight, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { type Kind, type Project, type Resource, type Setup, api, toAppError } from "./api";
import { FormDialog } from "./Dialog";
import { ItemFields, KindIcon, blankItem, isComplete, kinds, resourceKinds, summary } from "./items";
import { Field } from "./ui";

type Props = {
  project: Project;
  setup: Setup;
  onEdit: (resource?: Resource) => void;
  onRemove: (resource: Resource) => void;
  onClose: () => void;
};

export function ResourcesDialog({ project, setup, onEdit, onRemove, onClose }: Props) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const wanted = text.trim().toLowerCase();
  const shown = setup.resources.filter(({ name, target }) => `${name}\n${target}`.toLowerCase().includes(wanted));

  async function open(resource: Resource) {
    setError("");
    try {
      await api.openResource(project.id, resource.id);
    } catch (error) {
      setError(toAppError(error).message);
    }
  }

  return (
    <FormDialog
      title="Manage resources"
      dirty={false}
      submitLabel="Done"
      submitOnly
      onSave={async () => {}}
      onSaved={onClose}
      onClose={onClose}
    >
      <div className="path">
        <input
          type="search"
          aria-label="Find resources"
          placeholder="Find resources"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="button" className="primary" onClick={() => onEdit()}>
          <Plus />
          Add resource
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
      {shown.length === 0 && <p>{wanted ? "No resource matches." : "No resources yet."}</p>}
      <ul className="rows">
        {shown.map((resource) => (
          <li key={resource.id}>
            <KindIcon kind={resource.kind} />
            <span>
              <b>{resource.name}</b>
              <small>{resource.problem ?? summary(resource)}</small>
            </span>
            <small>{kinds[resource.kind].label}</small>
            <div className="tools">
              <button type="button" title="Open" aria-label={`Open ${resource.name}`} onClick={() => open(resource)}>
                <ArrowUpRight />
              </button>
              <button type="button" title="Edit" aria-label={`Edit ${resource.name}`} onClick={() => onEdit(resource)}>
                <Pencil />
              </button>
              <button
                type="button"
                title="Remove"
                aria-label={`Remove ${resource.name}`}
                onClick={() => onRemove(resource)}
              >
                <Trash2 />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </FormDialog>
  );
}

type ResourceProps = { project: Project; resource?: Resource; onClose: () => void; onSaved: () => void };

export function ResourceDialog({ project, resource, onClose, onSaved }: ResourceProps) {
  const [initial] = useState(() => resource ?? blankItem("file"));
  const [item, setItem] = useState(initial);
  return (
    <FormDialog
      title={resource ? "Edit resource" : "Add resource"}
      dirty={JSON.stringify(item) !== JSON.stringify(initial)}
      complete={isComplete(item)}
      submitLabel={resource ? "Save resource" : "Add resource"}
      onSave={() => api.saveResource(project.id, resource?.id ?? null, item)}
      onSaved={onSaved}
      onClose={onClose}
    >
      <ItemFields item={item} root={project.rootPath} onChange={setItem}>
        <Field label="Kind">
          <select value={item.kind} onChange={(e) => setItem(blankItem(e.target.value as Kind))}>
            {resourceKinds.map((kind) => (
              <option key={kind} value={kind}>
                {kinds[kind].label}
              </option>
            ))}
          </select>
        </Field>
      </ItemFields>
    </FormDialog>
  );
}

type RemoveProps = { project: Project; setup: Setup; resource: Resource; onClose: () => void; onSaved: () => void };

export function RemoveResourceDialog({ project, setup, resource, onClose, onSaved }: RemoveProps) {
  // Either another resource's ID, or "remove" to drop the actions.
  const [choice, setChoice] = useState("");
  const others = setup.resources.filter(({ id }) => id !== resource.id);
  const affected = setup.profiles.filter(({ actions }) => actions.some((a) => a.resourceId === resource.id));
  const emptied = affected.filter(({ actions }) => actions.every((a) => a.resourceId === resource.id));

  return (
    <FormDialog
      title="Remove resource?"
      dirty={false}
      danger
      complete={!affected.length || Boolean(choice)}
      submitLabel="Remove resource"
      onSave={() =>
        api.removeResource(
          project.id,
          resource.id,
          choice && choice !== "remove" ? Number(choice) : null,
          choice === "remove",
        )
      }
      onSaved={onSaved}
      onClose={onClose}
    >
      <p>Remove “{resource.name}” from this project? What it opens stays untouched.</p>
      {affected.length > 0 && (
        <>
          <p>These launch profiles use it: {affected.map(({ name }) => name).join(", ")}.</p>
          <Field label="In these profiles">
            <select required value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="" disabled>
                Choose what happens
              </option>
              {others.map(({ id, name }) => (
                <option key={id} value={id}>
                  Open {name} instead
                </option>
              ))}
              <option value="remove">Remove its actions</option>
            </select>
          </Field>
          {choice === "remove" && emptied.length > 0 && (
            <p>
              {emptied.map(({ name }) => name).join(", ")} will have no actions left and can’t be launched until you add
              one.
              {emptied.some(({ isDefault }) => isDefault) &&
                " Resume will open the project folder until you choose another default."}
            </p>
          )}
        </>
      )}
    </FormDialog>
  );
}
