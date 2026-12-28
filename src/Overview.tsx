import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { About } from "./Ask";
import { factLabel } from "./ProjectMemory";
import { typeLabel } from "./ProjectType";
import { type FactKind, type Memory, type Overview, type Point, type ProjectType, api, toAppError } from "./api";
import { Field, Time } from "./ui";

const HEADINGS_SHOWN = 12;

export type Suggested = { kind: FactKind; about: string; text: string };

/**
 * Makes a sentence the user's own fact, as it is or corrected. Until then it stays what a file or
 * a model said.
 */
export function Pin({ projectId, item, facts, onSaved }: {
  projectId: number;
  item: Suggested;
  facts: Memory["facts"];
  onSaved: () => Promise<void>;
}) {
  const [text, setText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const said = facts.find((fact) => fact.kind === item.kind && fact.about === item.about);

  async function save(value: string) {
    if (saving) return;
    setSaving(true);
    setProblem("");
    try {
      if (said) await api.editFact(projectId, said.id, value);
      else await api.addFact(projectId, item.kind, item.about, value);
      setText(null);
      await onSaved();
    } catch (error) {
      setProblem(toAppError(error).message);
    }
    setSaving(false);
  }

  if (said?.text === item.text) return <small>Pinned as project context</small>;
  return (
    <>
      {text === null ? (
        <div className="flex">
          {!said && (
            <button disabled={saving} onClick={() => save(item.text)} aria-label={`Pin as project context: ${item.text}`}>
              Pin as project context
            </button>
          )}
          <button disabled={saving} onClick={() => setText(item.text)} aria-label={`Correct: ${item.text}`}>
            Correct
          </button>
        </div>
      ) : (
        <form
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void save(text);
          }}
        >
          <Field label={`${factLabel(item)}, in your words`}>
            <textarea autoFocus required rows={2} maxLength={500} data-saved={item.text} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          {said && <small>This replaces what you said: {said.text}</small>}
          <div className="flex">
            <button className="primary" disabled={saving || !text.trim()}>
              Save fact
            </button>
            <button type="button" onClick={() => setText(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {problem && <p role="alert">{problem}</p>}
    </>
  );
}

/** Where a statement comes from. It opens the excerpt itself when that was read. */
export function Evidence({ path, place, excerpts, stale, onOpen }: {
  path: string;
  place: string;
  excerpts: Overview["excerpts"];
  /** Why the file no longer says this for sure. */
  stale?: string;
  onOpen?: () => void;
}) {
  const part = excerpts.find((part) => part.path === path && part.place === place);
  const label = (
    <>
      From <code>{path}</code>, {place}
      {stale && ` · ${stale}`}
    </>
  );
  if (!part) return <small>{label}</small>;
  return (
    <details onToggle={(e) => e.currentTarget.open && onOpen?.()}>
      <summary>
        <span>{label}</span>
      </summary>
      <pre tabIndex={0} aria-label={`${path}, ${place}`}>
        {part.text}
      </pre>
    </details>
  );
}

type Props = {
  projectId: number;
  root: string;
  /** The user's own project type, which stands above any suggestion. */
  types: ProjectType[];
  onLoaded: (found: Overview | null, facts: Memory["facts"]) => void;
  /** Opens the panel where files are chosen, refreshed and forgotten. */
  onUnderstand: () => void;
  onAsk?: (about: About) => void;
  /** Goes up when a fact was saved elsewhere in the briefing. */
  revision: number;
};

/** What the approved files say about the project, by fixed rules. No model has a part in it. */
export function ProjectOverview({ projectId, root, types, onLoaded, onUnderstand, onAsk, revision }: Props) {
  const [found, setFound] = useState<Overview | null>(null);
  const [memory, setMemory] = useState<Memory | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState("");
  const run = useRef(0);
  const reading = useRef(false);

  async function load() {
    const mine = ++run.current;
    reading.current = true;
    setLoading(true);
    setProblem("");
    try {
      const overview = await api.projectOverview(projectId, root);
      const known = await api.projectMemory(projectId);
      if (run.current !== mine) return;
      setFound(overview);
      setMemory(known);
      onLoaded(overview, known.facts);
    } catch (error) {
      if (run.current !== mine) return;
      const { kind, message } = toAppError(error);
      setProblem(kind === "cancelled" ? "Reading stopped, because something else started to read this folder." : message);
    }
    reading.current = false;
    setLoading(false);
  }

  useEffect(() => {
    void load();
    return () => {
      run.current++;
      if (reading.current) void api.stopListing();
    };
  }, [projectId, root]);

  async function reloadFacts() {
    const mine = run.current;
    const known = await api.projectMemory(projectId);
    if (run.current !== mine) return;
    // Other files were approved, or read again, since this was read.
    if (known.analysis?.observedAt !== memory?.analysis?.observedAt) return load();
    setMemory(known);
    onLoaded(found, known.facts);
  }
  useEffect(() => {
    if (revision && !reading.current) reloadFacts().catch((error) => setProblem(toAppError(error).message));
  }, [revision]);

  if (loading) return <p role="status">Reading the files you approved…</p>;
  if (problem)
    return (
      <div className="flex">
        <p role="alert">{problem}</p>
        <button onClick={load}>Try again</button>
      </div>
    );
  const facts = memory?.facts ?? [];
  const ask = (text: string, path = "") =>
    onAsk && (
      <button aria-label={`Ask about this: ${text}`} onClick={() => onAsk({ text, path })}>
        Ask about this
      </button>
    );
  const said = facts.length > 0 && (
    <Group title="What you said">
      {facts.map((fact) => (
        <li key={fact.id}>
          <small>{factLabel(fact)}</small>
          <p>{fact.text}</p>
          {ask(fact.text)}
        </li>
      ))}
    </Group>
  );
  if (!found)
    return (
      <div className="overview">
        {said}
        <p>
          You haven’t approved any file of this project yet, so UnFold can’t say what it is for. Choose a few, such as a
          readme or a brief. No checkpoint or Git repository is needed.
        </p>
        <button className={said ? undefined : "primary"} onClick={onUnderstand}>
          Choose files
        </button>
      </div>
    );

  const claims = memory?.analysis?.claims ?? [];
  // A changed file isn't quoted, so neither is what it said before.
  const changed = new Set(found.skipped.map(({ path }) => path));
  const current = claims.filter((claim) => !changed.has(claim.path));
  const purposes = [
    ...current.filter(({ kind }) => kind === "purpose"),
    ...found.openings.map((point) => ({ ...point, kind: "purpose" as const, about: "" })),
  ];
  const parts = current.filter(({ kind }) => kind !== "purpose");
  const type = types.length
    ? types.map((type) => typeLabel[type]).join(", ")
    : found.types.map(({ type, likely }) => `${typeLabel[type]} (${likely ? "likely" : "possible"})`).join(", ");
  const points = (list: Point[], code = false) =>
    list.map((point, i) => (
      <li key={i}>
        <p>{code ? <code>{point.text}</code> : point.text}</p>
        <Evidence {...point} excerpts={found.excerpts} />
        {ask(point.text, point.path)}
      </li>
    ));

  return (
    <div className="overview">
      <p>
        <b>{types.length ? "You said it is" : "It looks like"}</b> {type || "nothing UnFold recognizes"}
        {!types.length && type && <small> · From file names</small>}
      </p>
      {said}
      {purposes.length > 0 && (
        <Group
          title="What it is for"
          note={
            purposes.length > 1
              ? "More than one file describes it. If they disagree, pin or correct the right one."
              : undefined
          }
        >
          {purposes.map((item, i) => (
            <li key={i}>
              <p>{item.text}</p>
              <Evidence {...item} excerpts={found.excerpts} />
              <Pin projectId={projectId} item={item} facts={facts} onSaved={reloadFacts} />
              {ask(item.text, item.path)}
            </li>
          ))}
        </Group>
      )}
      {parts.length > 0 && (
        <Group title="What it is made with" note="Declared in these files. Nothing says it is installed.">
          {parts.map((item) => (
            <li key={item.id}>
              <small>{factLabel(item)}</small>
              <p>{item.text}</p>
              <Evidence {...item} excerpts={found.excerpts} />
              <Pin projectId={projectId} item={item} facts={facts} onSaved={reloadFacts} />
              {ask(item.text, item.path)}
            </li>
          ))}
        </Group>
      )}
      {found.startup.length > 0 && (
        <Group title="How its files say to start it" note="Shown as text. UnFold doesn’t run any of this.">
          {points(found.startup, true)}
        </Group>
      )}
      {found.questions.length > 0 && <Group title="Left open in the files">{points(found.questions)}</Group>}
      {found.gaps.length > 0 && (
        <Group title="Not found in what you approved">
          {found.gaps.map(({ missing, suggest }) => (
            <li key={missing}>
              <p>{missing}</p>
              <small>
                {suggest.length ? (
                  <>
                    You could add <code>{suggest.join(", ")}</code>
                  </>
                ) : (
                  "No other file looks like it would say. You can write it yourself."
                )}
              </small>
            </li>
          ))}
        </Group>
      )}
      {found.skipped.length > 0 && (
        <Group title="Not used" note="Refresh what UnFold remembers to read these again.">
          {found.skipped.map(({ path, why }) => (
            <li key={path}>
              <code>{path}</code>
              <small>{why}.</small>
            </li>
          ))}
        </Group>
      )}
      <details>
        <summary>How it is organized</summary>
        <dl>
          <dt>Files</dt>
          <dd>
            {found.map.map(([folder, count]) => `${folder || "Project folder"} (${count.toLocaleString()})`).join(" · ") ||
              "None"}
            {found.partial && " · This list is partial"}
          </dd>
          {found.entries.length > 0 && (
            <>
              <dt>Where programs usually start, from file names</dt>
              <dd>{found.entries.join(", ")}</dd>
            </>
          )}
          {found.recent.length > 0 && (
            <>
              <dt>Latest file dates, which don’t say what was done</dt>
              <dd>
                {found.recent.map(([path, modified]) => (
                  <div key={path}>
                    {path} · <Time at={modified} />
                  </div>
                ))}
              </dd>
            </>
          )}
        </dl>
        {found.headings.length > 0 && (
          <Group title="Headings">
            {points(found.headings.slice(0, HEADINGS_SHOWN))}
            {found.headings.length > HEADINGS_SHOWN && (
              <li>
                <small>{found.headings.length - HEADINGS_SHOWN} more in the excerpts you approved.</small>
              </li>
            )}
          </Group>
        )}
      </details>
      <button onClick={onUnderstand}>Choose or refresh files</button>
    </div>
  );
}

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title}>
      <h3>{title}</h3>
      {note && <small>{note}</small>}
      <ul className="facts">{children}</ul>
    </div>
  );
}
