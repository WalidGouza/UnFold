import { Save } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Overview, type Project, api, toAppError } from "./api";
import { FormDialog } from "./Dialog";
import { type Item, build, groups, itemsFrom, revise } from "./handoff";
import { Field } from "./ui";

type Props = {
  project: Project;
  onClose: () => void;
  /** With what to say about it. */
  onDone: (text: string) => void;
};

const fromFiles = ({ group }: Item) => group === "Quoted from the files" || group === "Open questions in the files";

/** Everything that can go in, read now. The files themselves are only opened when asked. */
async function collect(project: Project, withFiles: boolean) {
  const [checkpoints, memory, hasGit] = await Promise.all([
    api.listCheckpoints(project.id),
    api.projectMemory(project.id),
    api.repositoryMarker(project.id),
  ]);
  const git = hasGit ? await api.repositoryReport(project.id) : null;
  const files: Overview | null = withFiles && project.analysis ? await api.projectOverview(project.id, project.rootPath) : null;
  return itemsFrom({ root: project.rootPath, checkpoints, memory, git, files });
}

/** Builds a text for a coding agent. The box holds exactly what is copied, and nothing is sent. */
export function HandoffDialog({ project, onClose, onDone }: Props) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [chosen, setChosen] = useState(() => new Set<string>());
  const [objective, setObjective] = useState("");
  const [text, setText] = useState(() => build(project.name, []));
  /** What `text` was made from. */
  const [built, setBuilt] = useState<Item[]>([]);
  /** A choice that couldn't be applied, because the user edited the part it changes. */
  const [blocked, setBlocked] = useState(false);
  /** What changed since the preview was built, with what is true now. */
  const [stale, setStale] = useState<{ labels: string[]; items: Item[] } | null>(null);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState("");
  const live = useRef(true);
  const busy = useRef(false);
  const target = useRef<"copy" | "file">("copy");
  const alert = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLTextAreaElement>(null);

  const wanted = (from: Item[], ids: Set<string>, goal: string): Item[] => [
    ...(goal.trim()
      ? [{ id: "objective", group: "Objective" as const, label: "Objective", block: goal.trim(), on: true }]
      : []),
    ...from.filter(({ id }) => ids.has(id)),
  ];

  /** Applies a change to the preview, and keeps the user's edits. */
  function apply(from: Item[], ids: Set<string>, goal: string, rebuild = false) {
    const next = wanted(from, ids, goal);
    const revised = rebuild || text === build(project.name, built) ? build(project.name, next) : revise(text, built, next);
    setItems(from);
    setChosen(ids);
    setObjective(goal);
    setBlocked(revised === null);
    if (revised === null) return;
    setText(revised);
    setBuilt(next);
  }

  async function read(withFiles: boolean) {
    if (busy.current) return;
    busy.current = true;
    setReading(true);
    setProblem("");
    try {
      const found = await collect(project, withFiles);
      if (!live.current) return;
      const known = new Set(items?.map(({ id }) => id));
      const fresh = found.filter(({ id, on }) => on && !known.has(id)).map(({ id }) => id);
      latest.current(found, new Set([...chosenNow.current, ...fresh]));
      if (withFiles && !found.some(fromFiles)) setProblem("There is nothing to quote. Choose or refresh files in Knowledge.");
    } catch (error) {
      if (live.current) setProblem(toAppError(error).message);
    }
    busy.current = false;
    if (live.current) setReading(false);
  }
  // Someone can type or tick while the files are read, so the answer meets the form as it is then.
  const chosenNow = useRef(chosen);
  const latest = useRef((_: Item[], __: Set<string>) => {});
  useEffect(() => {
    chosenNow.current = chosen;
    latest.current = (from, ids) => apply(from, ids, objective);
  });

  useEffect(() => {
    live.current = true;
    void read(false);
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (stale || blocked) alert.current?.focus();
  }, [stale, blocked]);

  /** Reads the sources again just before anything leaves, and stops when a chosen one is different. */
  async function deliver() {
    const to = target.current;
    target.current = "copy";
    const used = built.filter(({ id }) => id !== "objective");
    const now = await collect(project, used.some(fromFiles));
    const same = (item: Item) => now.some(({ id, block }) => id === item.id && block === item.block);
    const labels = used.filter((item) => !same(item)).map(({ label }) => label);
    if (labels.length) {
      setStale({ labels, items: now });
      return false;
    }
    if (to === "copy") {
      await navigator.clipboard.writeText(text);
      return;
    }
    try {
      // Closing the file chooser saves nothing, so the preview stays.
      return (await api.exportHandoff(project.name, text)) ? undefined : false;
    } catch (error) {
      // Retry means the file again, not the clipboard.
      if (toAppError(error).kind === "storage") target.current = "file";
      throw error;
    }
  }

  const saved = useRef("");
  const edited = objective.trim() !== "" || (items !== null && text !== build(project.name, built));
  return (
    <FormDialog
      title="Copy for Agent"
      dirty={edited}
      complete={Boolean(items && text.trim()) && !blocked && !stale}
      submitLabel="Copy"
      leaveLabel="Copy and close"
      onSave={async () => {
        saved.current = target.current === "copy" ? "Handoff copied" : "Handoff saved";
        return deliver();
      }}
      onSaved={() => onDone(saved.current)}
      onClose={onClose}
    >
      <small>
        Made from what UnFold already knows, without a model. UnFold sends it nowhere, but once you paste it, it can leave
        this computer.
      </small>
      <Field label="Objective (optional)">
        <textarea
          rows={2}
          placeholder="What the agent should do"
          readOnly={Boolean(stale)}
          value={objective}
          onChange={(e) => (items ? apply(items, chosen, e.target.value) : setObjective(e.target.value))}
        />
      </Field>
      {reading && <small role="status">Reading…</small>}
      {items && (
        <fieldset
          className="checklist"
          disabled={Boolean(stale)}
          onKeyDown={(e) => {
            // Enter on a tick box would copy.
            if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault();
          }}
        >
          <legend>What goes in</legend>
          <div className="suggest-list">
            {groups.map((group) => {
              const found = items.filter((item) => item.group === group);
              return (
                found.length > 0 && (
                  <div key={group} role="group" aria-label={group} className="checklist">
                    <b>{group}</b>
                    {found.map(({ id, label }) => (
                      <label key={id} className="choice">
                        <input
                          type="checkbox"
                          checked={chosen.has(id)}
                          onChange={(e) => {
                            const next = new Set(chosen);
                            if (e.target.checked) next.add(id);
                            else next.delete(id);
                            apply(items, next, objective);
                          }}
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                )
              );
            })}
          </div>
          {project.analysis && items.some(({ group }) => group === "Files to look at") && !items.some(fromFiles) && (
            <div className="line">
              <button type="button" disabled={reading} onClick={() => read(true)}>
                Offer quotes from files
              </button>
              <small>Opens only the files you approved. No quote is ticked until you tick it.</small>
            </div>
          )}
        </fieldset>
      )}
      {problem && (
        <div className="line">
          <p role="alert">{problem}</p>
          {!items && (
            <button type="button" onClick={() => read(false)}>
              Try again
            </button>
          )}
        </div>
      )}
      {(stale || blocked) && (
        <div className="brief-hint" role="alert" tabIndex={-1} ref={alert}>
          <p>
            {stale
              ? `Not copied. These are different now, or no longer allowed: ${stale.labels.join(", ")}. Rebuilding uses what is true now, and drops what is gone.`
              : "You edited the part this choice changes. Undo the choice, or rebuild the preview. Rebuilding replaces your edits."}
          </p>
          <button
            type="button"
            onClick={() => {
              const from = stale?.items ?? items!;
              const there = new Set(from.map(({ id }) => id));
              setStale(null);
              // Edits elsewhere survive a source that changed. An edited part of it is only gone after a full rebuild.
              const ids = new Set([...chosen].filter((id) => there.has(id)));
              apply(from, ids, objective, blocked || revise(text, built, wanted(from, ids, objective)) === null);
              preview.current?.focus();
            }}
          >
            Rebuild preview
          </button>
        </div>
      )}
      <Field label="Preview. Exactly this is copied, and you can edit it.">
        <textarea
          ref={preview}
          className="handoff"
          rows={14}
          spellCheck={false}
          readOnly={!items || Boolean(stale)}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <div className="line">
        <small>
          {text.length.toLocaleString()} characters. Launch commands and approvals are never added, and absolute paths start left
          out. Read your own notes for anything private.
        </small>
        <button disabled={!items || !text.trim() || blocked || Boolean(stale)} onClick={() => (target.current = "file")}>
          <Save />
          Save as file…
        </button>
      </div>
    </FormDialog>
  );
}
