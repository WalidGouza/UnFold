import { Brain, FileText } from "lucide-react";
import { type FormEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { type Fact, type FactKind, type Freshness, type Memory, type RefreshOutcome, type Refreshed, api, toAppError } from "./api";
import type { Writer } from "./Answer";
import { EvidenceSearch } from "./EvidenceSearch";
import { Field, Time } from "./ui";

export function factLabel({ kind, about }: { kind: FactKind; about: string }) {
  if (kind === "purpose") return "Purpose";
  if (kind === "constraint") return "Constraint";
  return about || "Project folder";
}

export const freshness: Record<Freshness, string> = {
  current: "Unchanged since",
  changed: "The file changed since",
  deleted: "The file was deleted or moved",
  excluded: "The file is excluded now",
  unreachable: "The file can’t be reached now",
};
/** In the order shown. */
const outcomes: { id: RefreshOutcome; name: string; means: string }[] = [
  { id: "updated", name: "updated", means: "Read again" },
  { id: "unchanged", name: "unchanged", means: "" },
  { id: "review", name: "to review", means: "Changed, and you had left some of it out. Review it again" },
  { id: "deleted", name: "deleted", means: "Not in its folder any more, so what it said was removed" },
  { id: "excluded", name: "excluded", means: "A rule skips it now, so what it said was removed" },
  { id: "failed", name: "failed", means: "Couldn’t be read, so what it said before stays" },
];
const NEW_SHOWN = 20;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

type Draft = { id: number | null; kind: FactKind; about: string; text: string };
type Props = {
  projectId: number;
  root: string;
  /** Goes up each time an analysis is remembered. */
  revision: number;
  /** Facts can change in the other views, so they are read again when this one is back. */
  shown: boolean;
  analysis: boolean;
  /** The latest checkpoint. */
  latest?: number;
  writer: Writer | null;
  onOverview: () => void;
  /** Shown with what the user said. */
  children: ReactNode;
};

/** What the user said, and what the remembered files say. Shown apart, because either can be wrong. */
export function ProjectMemory({ projectId, root, revision, shown, analysis: allowed, latest, writer, onOverview, children }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const files = useRef<HTMLHeadingElement>(null);
  const [memory, setMemory] = useState<Memory | null>(null);
  const [states, setStates] = useState<Record<string, Freshness>>({});
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [refreshed, setRefreshed] = useState<Refreshed | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  /** Goes up to drop the answer of a refresh. */
  const refresher = useRef({ run: 0, busy: false });
  const [problem, setProblem] = useState("");
  /** Only the latest answer counts. */
  const run = useRef(0);

  async function load() {
    const mine = ++run.current;
    try {
      const found = await api.projectMemory(projectId);
      if (run.current !== mine) return;
      setMemory(found);
      setStates({});
      if (!found.analysis) return;
      // After the facts, because a missing drive can be slow to answer.
      const checked = await api.checkSources(projectId);
      if (run.current === mine) setStates(Object.fromEntries(checked));
    } catch (error) {
      if (run.current === mine) setProblem(toAppError(error).message);
    }
  }

  useEffect(() => {
    if (shown) void load();
    return () => void run.current++;
  }, [projectId, revision, shown, allowed]);
  useEffect(() => {
    setRefreshed(null);
    if (revision) files.current?.focus();
  }, [revision, allowed]);

  function stop() {
    refresher.current.run++;
    if (!refresher.current.busy) return;
    refresher.current.busy = false;
    void api.stopListing();
  }
  useEffect(() => stop, []);

  async function refresh(verify: boolean) {
    const mine = ++refresher.current.run;
    refresher.current.busy = true;
    setRefreshing(true);
    setRefreshed(null);
    setProblem("");
    try {
      const found = await api.refreshAnalysis(projectId, root, verify);
      if (refresher.current.run !== mine) return;
      setRefreshed(found);
      await load();
    } catch (error) {
      if (refresher.current.run !== mine) return;
      setProblem(`${toAppError(error).message} What UnFold remembered is unchanged.`);
    }
    refresher.current.busy = false;
    setRefreshing(false);
    files.current?.focus();
  }

  async function change(action: () => Promise<void>, back: RefObject<HTMLHeadingElement | null> = heading) {
    if (saving || refreshing) return;
    setSaving(true);
    setProblem("");
    try {
      await action();
      setDraft(null);
      await load();
      back.current?.focus();
    } catch (error) {
      setProblem(toAppError(error).message);
    }
    setSaving(false);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const { id, kind, about, text } = draft!;
    void change(() =>
      id === null ? api.addFact(projectId, kind, about, text) : api.editFact(projectId, id, text),
    );
  }

  if (!memory) return problem ? <p role="alert">{problem}</p> : null;
  const { facts, analysis } = memory;
  const claims = analysis?.claims ?? [];
  const about = (fact: Fact) => claims.filter((claim) => claim.kind === fact.kind && claim.about === fact.about);
  const unanswered = claims.filter(
    (claim) => !facts.some((fact) => fact.kind === claim.kind && fact.about === claim.about),
  );
  const from = (claim: { path: string; place: string }) => (
    <small>
      From <code>{claim.path}</code>, {claim.place}
      {states[claim.path] && states[claim.path] !== "current" && ` · ${freshness[states[claim.path]]}`}
    </small>
  );

  return (
    <>
      {problem && (
        <p role="alert" className="wide">
          {problem}
        </p>
      )}
      <div className="part sources">
        <h2 ref={files} tabIndex={-1}>
          <FileText aria-hidden />
          Knowledge sources
        </h2>
        {!analysis && (
          <small>
            {allowed
              ? "No approved file yet. List the folder and review excerpts of its files."
              : "Analysis is off, so no file is used."}
          </small>
        )}
      {analysis && (
        <div className="flex">
          {refreshing ? (
            <button
              key="stop"
              onClick={() => {
                stop();
                setRefreshing(false);
                files.current!.focus();
              }}
            >
              Stop
            </button>
          ) : (
            <>
              <button key="refresh" disabled={saving} onClick={() => refresh(false)}>
                Refresh
              </button>
              <button disabled={saving} onClick={() => refresh(true)}>
                Verify all files
              </button>
              <button onClick={onOverview}>See the overview</button>
            </>
          )}
          <small>
            Refresh reads the files whose size or date changed. Verify reads all of them, which takes longer.
          </small>
        </div>
      )}
      <div role="status">
        {refreshing && "Reading…"}
        {refreshed &&
          [
            ...outcomes.map(({ id, name }) => [refreshed.files.filter(([, outcome]) => outcome === id).length, name]),
            [refreshed.added.length, "new"],
          ]
            .filter(([count]) => count)
            .map(([count, name]) => `${count.toLocaleString()} ${name}`)
            .join(" · ")}
      </div>
      {refreshed && (
        <>
          {refreshed.files.some(([, outcome]) => outcome !== "unchanged") && (
            <ul className="git-items" aria-label="Refreshed files" tabIndex={0}>
              {outcomes.map(({ id, means }) =>
                refreshed.files
                  .filter(([, outcome]) => outcome === id && id !== "unchanged")
                  .map(([path]) => (
                    <li key={path}>
                      <code>{path}</code>
                      <small>{means}.</small>
                    </li>
                  )),
              )}
            </ul>
          )}
          {refreshed.added.length > 0 && (
            <p>
              New since your last review, and not opened: {refreshed.added.slice(0, NEW_SHOWN).join(", ")}
              {refreshed.added.length > NEW_SHOWN && ` and ${(refreshed.added.length - NEW_SHOWN).toLocaleString()} more`}
              . List the folder to choose from them.
            </p>
          )}
          {refreshed.partial && <small>The folder couldn’t be listed in full, so some new files may be missing.</small>}
        </>
      )}
      {analysis && (
        <>
          <small>
            {analysis.sources.length} {analysis.sources.length === 1 ? "file" : "files"} remembered.{" "}
            Last checked <Time at={analysis.observedAt} />
            {analysis.outdated && ". An earlier version of UnFold read them, so reviewing them again may find more"}.
          </small>
          <ul className="git-items" aria-label="Remembered files" tabIndex={0}>
            {analysis.sources.map(({ path, places, readAt }) => (
              <li key={path}>
                <code>{path}</code>
                <small>
                  {places.join(", ")} · Read <Time at={readAt} /> ·{" "}
                  {states[path] ? freshness[states[path]] : "Checking…"}
                </small>
                <button
                  disabled={saving || refreshing}
                  aria-label={`Stop using ${path}`}
                  onClick={() => change(() => api.revokeSource(projectId, path), files)}
                >
                  Stop using
                </button>
              </li>
            ))}
          </ul>
          <small>
            Forgetting removes these files and what they say. What you said stays until you remove it yourself. Your
            notes, launch settings and files aren’t touched.
          </small>
          <button disabled={saving || refreshing} onClick={() => change(() => api.forgetAnalysis(projectId), files)}>
            Forget analysis
          </button>
        </>
      )}
      </div>
      {allowed && (
        <div className="part wide">
          <EvidenceSearch
            projectId={projectId}
            root={root}
            files={analysis?.sources.map(({ path }) => path) ?? []}
            revision={JSON.stringify([analysis?.observedAt, facts, latest])}
            writer={writer}
            disabled={saving || refreshing}
          />
        </div>
      )}
      <div className="part memory">
        <h2 ref={heading} tabIndex={-1}>
          <Brain aria-hidden />
          Project memory
        </h2>
        {children}
        {!facts.length && !unanswered.length && <small>Nothing yet. A fact you write here stays yours.</small>}
      {facts.length > 0 && (
        <ul className="facts" aria-label="What you said">
          {facts.map((fact) => (
            <li key={fact.id}>
              <small>{factLabel(fact)} · You said</small>
              <p>{fact.text}</p>
              {about(fact)
                .filter((claim) => !same(claim.text, fact.text))
                .map((claim) => (
                  <div className="conflict" key={claim.id}>
                    <b>Your files say something else</b>
                    <p>{claim.text}</p>
                    {from(claim)}
                  </div>
                ))}
              <div className="flex">
                <button disabled={saving} onClick={() => setDraft(fact)} aria-label={`Edit: ${fact.text}`}>
                  Edit
                </button>
                <button
                  disabled={saving}
                  onClick={() => change(() => api.removeFact(projectId, fact.id))}
                  aria-label={`Remove: ${fact.text}`}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {unanswered.length > 0 && (
        <ul className="facts" aria-label="What your files say">
          {unanswered.map((claim) => (
            <li key={claim.id}>
              <small>{factLabel(claim)} · Your files say</small>
              <p>{claim.text}</p>
              {from(claim)}
              <div className="flex">
                <button
                  disabled={saving}
                  onClick={() => change(() => api.addFact(projectId, claim.kind, claim.about, claim.text))}
                  aria-label={`Confirm: ${claim.text}`}
                >
                  Confirm
                </button>
                <button
                  disabled={saving}
                  onClick={() => setDraft({ ...claim, id: null })}
                  aria-label={`Correct: ${claim.text}`}
                >
                  Correct
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {draft ? (
        <form onSubmit={save}>
          {draft.id === null && (
            <Field label="This is about">
              <select
                value={draft.kind}
                onChange={(e) => setDraft({ ...draft, kind: e.target.value as FactKind, about: "" })}
              >
                <option value="purpose">The purpose</option>
                <option value="component">A component</option>
                <option value="constraint">A constraint</option>
              </select>
            </Field>
          )}
          {draft.id === null && draft.kind === "component" && (
            <Field label="Its folder (empty for the project folder)">
              <input value={draft.about} onChange={(e) => setDraft({ ...draft, about: e.target.value })} />
            </Field>
          )}
          <Field label={draft.id === null ? "What should UnFold remember?" : factLabel(draft)}>
            <textarea
              autoFocus
              required
              rows={2}
              maxLength={500}
              data-saved={facts.find(({ id }) => id === draft.id)?.text ?? ""}
              value={draft.text}
              onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            />
          </Field>
          <div className="flex">
            <button className="primary" disabled={saving || !draft.text.trim()}>
              Save fact
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(null);
                heading.current!.focus();
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button onClick={() => setDraft({ id: null, kind: "constraint", about: "", text: "" })}>Write a fact</button>
      )}
      </div>
    </>
  );
}
