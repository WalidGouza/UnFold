import { ChevronDown, ChevronUp, Copy, Download, GripVertical, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { useState } from "react";
import { type ActionForm, type Kind, type LaunchItem, type Profile, type Project, type Setup, api, toAppError } from "./api";
import { FormDialog } from "./Dialog";
import { ItemFields, KindIcon, blankItem, isComplete, kinds, summary } from "./items";
import { states } from "./LaunchPanel";
import { Dot, Field } from "./ui";

export const countActions = (count: number) => (count === 1 ? "1 action" : `${count || "No"} actions`);

type ListProps = {
  project: Project;
  setup: Setup;
  onEdit: (profile?: Profile, copy?: boolean) => void;
  onRemove: (profile: Profile) => void;
  onClose: () => void;
  onImported: (name: string) => void;
};

export function ProfilesDialog({ project, setup, onEdit, onRemove, onClose, onImported }: ListProps) {
  // Shown here: the page's notices sit behind the dialog.
  const [status, setStatus] = useState<{ text: string; failed?: boolean } | null>(null);
  const share = async (action: () => Promise<string | null>, done: (result: string) => string) => {
    setStatus(null);
    try {
      const result = await action();
      if (result) setStatus({ text: done(result) });
    } catch (error) {
      setStatus({ text: toAppError(error).message, failed: true });
    }
  };
  return (
    <FormDialog
      title="Manage launch profiles"
      dirty={false}
      submitLabel="Done"
      submitOnly
      onSave={async () => {}}
      onSaved={onClose}
      onClose={onClose}
    >
      <ul className="rows">
        {setup.profiles.map((profile) => (
          <li key={profile.id}>
            <span>
              <b>{profile.name}</b>
              <small>
                {countActions(profile.actions.length)}
                {profile.isDefault && " · Default"}
              </small>
            </span>
            <div className="tools">
              <button type="button" title="Edit" aria-label={`Edit ${profile.name}`} onClick={() => onEdit(profile)}>
                <Pencil />
              </button>
              <button
                type="button"
                title="Duplicate"
                aria-label={`Duplicate ${profile.name}`}
                onClick={() => onEdit(profile, true)}
              >
                <Copy />
              </button>
              <button
                type="button"
                title="Export"
                aria-label={`Export ${profile.name}`}
                onClick={() =>
                  share(() => api.exportProfile(project.id, profile.id, profile.name), () => `${profile.name} exported`)
                }
              >
                <Upload />
              </button>
              <button
                type="button"
                title="Delete"
                aria-label={`Delete ${profile.name}`}
                onClick={() => onRemove(profile)}
              >
                <Trash2 />
              </button>
            </div>
          </li>
        ))}
      </ul>
      {status?.failed ? <div role="alert">{status.text}</div> : <p role="status">{status?.text}</p>}
      <div className="flex">
        <button type="button" onClick={() => onEdit()}>
          <Plus />
          New profile
        </button>
        <button
          type="button"
          onClick={() =>
            share(
              () => api.importProfile(project.id),
              (name) => {
                onImported(name);
                return `${name} imported. It’s shown for review before it first runs.`;
              },
            )
          }
        >
          <Download />
          Import profile
        </button>
      </div>
      <small>
        An exported profile holds its actions, paths and commands, so others can import it. Your command approvals stay
        here: whoever imports it approves them again.
      </small>
    </FormDialog>
  );
}

type ProfileProps = {
  project: Project;
  setup: Setup;
  profile?: Profile;
  /** Starts a new profile from the given one. */
  copy?: boolean;
  /** The action to show opened. */
  actionId?: number;
  onClose: () => void;
  onSaved: () => void;
};

/** The key follows a row while it moves. New actions have no ID yet. */
type Row = ActionForm & { key: number };

export function ProfileDialog({ project, setup, profile, copy, actionId, onClose, onSaved }: ProfileProps) {
  const isFirst = setup.profiles.every(({ id, actions }) => id === profile?.id || !actions.length);
  const [initial] = useState(() => ({
    name: profile ? profile.name + (copy ? " copy" : "") : "",
    isDefault: profile && !copy ? profile.isDefault : isFirst,
    actions: (profile?.actions ?? []).map((action): Row => ({ ...action, id: copy ? null : action.id, key: action.id })),
  }));
  const [form, setForm] = useState(initial);
  const [opened, setOpened] = useState(actionId);
  const [dragged, setDragged] = useState<number | null>(null);

  const change = (part: Partial<typeof form>) => setForm({ ...form, ...part });
  const changeRow = (key: number, part: Partial<Row>) =>
    change({ actions: form.actions.map((row) => (row.key === key ? { ...row, ...part } : row)) });

  function add() {
    const key = -Date.now();
    change({ actions: [...form.actions, { ...blankItem("app"), id: null, resourceId: null, key }] });
    setOpened(key);
  }

  function move(key: number, to: number) {
    const from = form.actions.findIndex((row) => row.key === key);
    if (from === to || to < 0 || to >= form.actions.length) return;
    const actions = [...form.actions];
    actions.splice(to, 0, ...actions.splice(from, 1));
    change({ actions });
  }

  /** The value is a kind, or a resource's ID. */
  function choose(row: Row, value: string) {
    const resource = setup.resources.find(({ id }) => String(id) === value);
    if (!resource) changeRow(row.key, { ...blankItem(value as Kind), resourceId: null });
    else {
      const { name, kind, target, app, args, folder } = resource;
      changeRow(row.key, { name, kind, target, app, args, folder, resourceId: resource.id });
    }
  }

  function opens(row: Row) {
    return (
      <Field label="What to open">
        <select value={row.resourceId ?? row.kind} onChange={(e) => choose(row, e.target.value)}>
          {Object.entries(kinds).map(([kind, { label }]) => (
            <option key={kind} value={kind}>
              {label}
            </option>
          ))}
          {setup.resources.length > 0 && (
            <optgroup label="Resources">
              {setup.resources.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </Field>
    );
  }

  return (
    <FormDialog
      title={profile && !copy ? "Edit launch profile" : "New launch profile"}
      dirty={JSON.stringify(form) !== JSON.stringify(initial)}
      complete={Boolean(form.name.trim()) && form.actions.every(isComplete)}
      submitLabel="Save profile"
      onSave={() => api.saveProfile(project.id, profile && !copy ? profile.id : null, form)}
      onSaved={onSaved}
      onClose={onClose}
    >
      <Field label="Profile name">
        <input required value={form.name} onChange={(e) => change({ name: e.target.value })} />
      </Field>
      <label className="choice">
        <input
          type="checkbox"
          // The first profile that can launch is always the default.
          disabled={isFirst && !profile?.actions.length}
          checked={form.isDefault}
          onChange={(e) => change({ isDefault: e.target.checked })}
        />
        Set as default
      </label>
      <h3>Actions</h3>
      {form.actions.length === 0 && <p>Add what Resume should open. Actions run from top to bottom.</p>}
      {/* The list captures the pointer: a row that moves in the page would lose it. */}
      <ul
        className="rows"
        onPointerMove={(e) => {
          if (dragged === null) return;
          const rows = [...e.currentTarget.children];
          move(
            dragged,
            rows.findIndex((row) => e.clientY < row.getBoundingClientRect().bottom),
          );
        }}
        onLostPointerCapture={() => setDragged(null)}
      >
        {form.actions.map((row, index) => (
          <li key={row.key} className={row.key === dragged ? "active" : ""}>
            <span
              className="handle"
              title="Drag to reorder"
              aria-hidden
              onPointerDown={(e) => {
                e.currentTarget.closest("ul")!.setPointerCapture(e.pointerId);
                setOpened(undefined);
                setDragged(row.key);
              }}
            >
              <GripVertical />
            </span>
            <KindIcon kind={row.kind} />
            <span>
              <b>{row.name || "New action"}</b>
              <small>{summary(row)}</small>
            </span>
            <div className="tools">
              <button
                type="button"
                title="Move up"
                aria-label={`Move ${row.name} up`}
                aria-disabled={index === 0}
                onClick={() => move(row.key, index - 1)}
              >
                <ChevronUp />
              </button>
              <button
                type="button"
                title="Move down"
                aria-label={`Move ${row.name} down`}
                aria-disabled={index === form.actions.length - 1}
                onClick={() => move(row.key, index + 1)}
              >
                <ChevronDown />
              </button>
              <button
                type="button"
                title="Edit"
                aria-label={`Edit ${row.name}`}
                aria-expanded={opened === row.key}
                onClick={() => setOpened(opened === row.key ? undefined : row.key)}
              >
                <Pencil />
              </button>
              <button
                type="button"
                title="Remove"
                aria-label={`Remove ${row.name}`}
                onClick={() => change({ actions: form.actions.filter((other) => other !== row) })}
              >
                <Trash2 />
              </button>
            </div>
            {opened === row.key && (
              <div className="fields">
                {row.resourceId ? (
                  opens(row)
                ) : (
                  <ItemFields item={row} root={project.rootPath} onChange={(item) => changeRow(row.key, item)}>
                    {opens(row)}
                  </ItemFields>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <button type="button" onClick={add}>
        <Plus />
        Add action
      </button>
    </FormDialog>
  );
}

type RemoveProps = { project: Project; profile: Profile; onClose: () => void; onSaved: () => void };

export function RemoveProfileDialog({ project, profile, onClose, onSaved }: RemoveProps) {
  return (
    <FormDialog
      title="Delete launch profile?"
      dirty={false}
      danger
      submitLabel="Delete profile"
      onSave={() => api.deleteProfile(project.id, profile.id)}
      onSaved={onSaved}
      onClose={onClose}
    >
      <p>
        Delete “{profile.name}”? The files and apps it opens stay untouched.
        {profile.isDefault && " It’s the default: Resume will open the project folder until you choose another."}
      </p>
    </FormDialog>
  );
}

type ResumeWithProps = {
  project: Project;
  /** Profiles that have actions. */
  profiles: Profile[];
  profileId: number;
  onRun: (profileId: number, actionIds: number[]) => void;
  onClose: () => void;
};

/** Picks a profile and some of its actions for one run. Nothing here is saved. */
export function ResumeWithDialog({ project, profiles, onRun, onClose, ...props }: ResumeWithProps) {
  const [profileId, setProfileId] = useState(props.profileId);
  const profile = profiles.find(({ id }) => id === profileId)!;
  const standard = profiles.find(({ isDefault }) => isDefault);
  const [chosen, setChosen] = useState(() => new Set(profile.actions.map(({ id }) => id)));
  /** The last Check setup. Any change to the choice makes it stale. */
  const [checks, setChecks] = useState<LaunchItem[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const actionIds = profile.actions.filter(({ id }) => chosen.has(id)).map(({ id }) => id);

  function choose(next: Set<number>, id = profileId) {
    setProfileId(id);
    setChosen(next);
    setChecks(null);
    setProblem(null);
  }

  async function checkSetup() {
    if (checking || !actionIds.length) return;
    setChecking(true);
    setProblem(null);
    try {
      setChecks(await api.checkSetup(project.id, profileId, actionIds));
    } catch (error) {
      setProblem(toAppError(error).message);
    }
    setChecking(false);
  }

  return (
    <FormDialog
      title="Resume with…"
      dirty={false}
      complete={actionIds.length > 0}
      submitLabel={`Run ${countActions(actionIds.length)}`}
      onSave={async () => {}}
      onSaved={() => onRun(profileId, actionIds)}
      onClose={onClose}
    >
      <Field label="Profile">
        <select
          value={profileId}
          onChange={(e) => {
            const id = Number(e.target.value);
            choose(new Set(profiles.find((p) => p.id === id)!.actions.map((a) => a.id)), id);
          }}
        >
          {profiles.map(({ id, name, isDefault }) => (
            <option key={id} value={id}>
              {isDefault ? `${name} (default)` : name}
            </option>
          ))}
        </select>
      </Field>
      <fieldset className="checklist">
        <legend>Actions for this run</legend>
        {profile.actions.map((action) => {
          const check = checks?.find(({ actionId }) => actionId === action.id);
          return (
            <label key={action.id} className="choice">
              <input
                type="checkbox"
                checked={chosen.has(action.id)}
                onChange={(e) => {
                  const next = new Set(chosen);
                  if (e.target.checked) next.add(action.id);
                  else next.delete(action.id);
                  choose(next);
                }}
              />
              <KindIcon kind={action.kind} />
              <span>
                {action.name}
                <small>{check ? (check.message ?? check.detail ?? kinds[action.kind].label) : summary(action)}</small>
              </span>
              {check && (
                <span className="state">
                  <Dot color={states[check.state].color} />
                  {states[check.state].label}
                </span>
              )}
            </label>
          );
        })}
      </fieldset>
      <div className="line">
        <button type="button" aria-disabled={checking || !actionIds.length} onClick={checkSetup}>
          Check setup
        </button>
        <small>
          {actionIds.length
            ? "Checks every target and opens nothing."
            : "Choose at least one action."}
        </small>
      </div>
      {problem && <p role="alert">{problem}</p>}
      <small>
        {standard && standard !== profile ? `Only this time. ${standard.name} stays the default.` : "Only this time."}{" "}
        Unchecked actions are skipped.
      </small>
    </FormDialog>
  );
}
