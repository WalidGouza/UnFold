import { useEffect, useRef, useState } from "react";
import { type Memory, type Overview, type Project, type ProjectType, type Provider, type RepositoryReport, type RecapMode, type Checkpoint, type GitHistory, type Statement, type Freshness, api, toAppError } from "./api";
import { Sparkles, ArrowRightCircle, SlidersHorizontal, FileText, GitCommitHorizontal, Clock3 } from "lucide-react";
import { Evidence, Pin, ProjectOverview } from "./Overview";
import { factLabel, freshness } from "./ProjectMemory";
import { MAX_TEXT, aboutStep, leaveOut, placeOf, startsFirst } from "./context";
import { SinceCheckpoint } from "./SinceCheckpoint";
import { Time } from "./ui";

export function RecapButton({
  project,
  onClick,
}: {
  project: Project;
  onClick: () => void;
}) {
  const days = Math.floor((Date.now() - project.lastActivityAt) / 86400000);
  return (
    <button
      className={"catch-action" + (days >= 7 ? " returning" : "")}
      aria-label="Catch me up"
      onClick={onClick}
    >
      <Sparkles aria-hidden /> Catch me up{days >= 30 && <span>{days} days away</span>}
    </button>
  );
}

const modes = {
  quick: ["Quick", "Up to three takeaways from your selected sources."],
  detailed: ["Detailed", "Changes, decisions, blockers and a possible next move."],
  overview: ["Project overview", "Purpose, structure and milestones, from the files you approved and the notes you select."],
} as const;
const headings = {
  progress: "Where you left off",
  changes: "What changed",
  decisions: "Decisions",
  blockers: "Blockers",
  inconsistencies: "Worth checking",
  suggestion: "Suggested next step",
  purpose: "What it is for",
  structure: "How it is organized",
  startup: "How its files say to start it",
  questions: "Left open",
};
type Props = {
  selected?: string[];
  working?: string;
  projectId: number;
  /** Newest first, as the history shows them. */
  checkpoints: Checkpoint[];
  provider: Provider;
  /** Nothing without AI recaps, or without analysis. The overview works without it. */
  model: string | null;
  /** Opens on the project overview, whatever mode was used last. */
  overview?: number;
  root: string;
  types: ProjectType[];
  onUnderstand: () => void;
  analysis: boolean;
  onAnalysis: () => void;
  onSettings: () => void;
  /** The last reading of the repository, if there is one. */
  report?: RepositoryReport;
  remember: boolean;
  /** The user agreed to send ticked files and facts of this project to Groq. */
  filesOnline: boolean;
  onFilesOnline: (on: boolean) => void;
  /** False while Workspace is in front. The choices and a running recap stay. */
  shown: boolean;
  onLeave: () => void;
};

function Note({ progress, nextStep, decision }: Partial<Checkpoint>) {
  return (
    <dl>
      {progress && (
        <>
          <dt>Progress</dt>
          <dd>{progress}</dd>
        </>
      )}
      {nextStep && (
        <>
          <dt>Next step</dt>
          <dd>{nextStep}</dd>
        </>
      )}
      {decision && (
        <>
          <dt>Decision</dt>
          <dd>{decision}</dd>
        </>
      )}
    </dl>
  );
}

/**
 * Shows exactly what goes to the model, and where, before anything is sent. The recap is kept in
 * memory only, and the chosen notes stay on screen whatever the model does.
 */
export function Briefing({ projectId, checkpoints, provider, model, shown, onLeave, selected, working, overview, root, types, onUnderstand, analysis, onAnalysis, onSettings, report, remember, filesOnline, onFilesOnline }: Props) {
  const key = "unfold.recap.mode." + projectId;
  const [mode, setMode] = useState<RecapMode>(() => {
    if (overview || !model) return "overview";
    const stored = localStorage.getItem(key);
    return stored === "detailed" || stored === "overview" ? stored : "quick";
  });
  const offered = checkpoints.slice(0, 3);
  const panel = useRef<HTMLElement>(null);
  const groq = provider === "groq";
  /** Files, and facts that can quote them, go online only after a yes for this project. */
  const withFiles = !groq || filesOnline;
  const place = groq ? "on Groq, online" : "on this computer";
  // Online, the text is open from the start: it leaves this computer.
  const [custom, setCustom] = useState(groq || !!selected || !offered.length);
  const [older, setOlder] = useState(false);
  const [loading, setLoading] = useState(!!selected?.length);
  const active = useRef(false);
  useEffect(() => {
    if (!document.activeElement?.closest(".views")) panel.current?.focus({ preventScroll: true });
  }, [selected]);
  const candidates = checkpoints.filter((_, i) => older || i < 3);
  const decided = checkpoints.filter((c, i) => c.decision && (older || i < 3 || c.decisionPinned));

  const [chosen, setChosen] = useState(() => new Set(offered.map(({ id }) => id)));
  const [chosenDecisions, setChosenDecisions] = useState(
    () => new Set(checkpoints.filter((c, i) => c.decision && (i < 3 || c.decisionPinned)).map(({ id }) => id)),
  );
  /** The answer, with the excerpts and facts it was written from. */
  const [recap, setRecap] = useState<{ statements: Statement[]; excerpts: Overview["excerpts"]; facts: Memory["facts"]; at: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [git, setGit] = useState<GitHistory | null>(null);
  const [gitProblem, setGitProblem] = useState<string | null>(null);
  const [chosenCommits, setChosenCommits] = useState(() => new Set<string>());
  /** A newer run, a change of choice or closing makes an answer stale. */
  const run = useRef(0);
  const [found, setFound] = useState<Overview | null>(null);
  const [facts, setFacts] = useState<Memory["facts"]>([]);
  const [factRevision, setFactRevision] = useState(0);
  const [skippedFacts, setSkippedFacts] = useState(() => new Set<number>());
  const [skippedParts, setSkippedParts] = useState(() => new Set<string>());
  const [comparing, setComparing] = useState(false);
  const [stale, setStale] = useState<Record<string, Freshness>>({});
  const [reading, setReading] = useState(false);
  const [fileProblem, setFileProblem] = useState("");
  const readingNow = useRef(false);

  // Asked for again from Workspace, whatever mode is open.
  useEffect(() => {
    if (!overview || mode === "overview") return;
    setMode("overview");
    setRecap(null);
    setProblem(null);
  }, [overview]);
  // Facts and approved files can have changed in Workspace.
  const shownBefore = useRef(shown);
  useEffect(() => {
    if (shown && !shownBefore.current) {
      setFactRevision((n) => n + 1);
      if (recap?.excerpts.length) void checkFiles();
    }
    shownBefore.current = shown;
  }, [shown]);

  const latest = checkpoints[0];
  const nextStep = latest?.nextStep ?? "";
  const byId = new Map(checkpoints.map((checkpoint) => [checkpoint.id, checkpoint]));
  const subjects = new Map(git?.commits.map((commit) => [commit.id, commit.subject]));
  const ticked = {
    notes: checkpoints.filter((c) => chosen.has(c.id) && (c.progress || c.nextStep)),
    decisions: checkpoints.filter((c) => chosenDecisions.has(c.id) && c.decision),
    commits: git?.commits.filter(({ id }) => chosenCommits.has(id)) ?? [],
    facts: !withFiles ? [] : facts.filter(({ id }) => !skippedFacts.has(id)),
    parts: !withFiles || !found ? [] : startsFirst(found.excerpts).filter((part) => !skippedParts.has(placeOf(part))),
  };
  const noteItem = (c: Checkpoint) => ({ key: `note-${c.id}`, text: c.progress + c.nextStep });
  // The latest saved state and the user's corrections first, then what Git saw, then the rest.
  const { reasons, used } = leaveOut([
    ...ticked.notes.filter((c) => c === latest).map(noteItem),
    ...ticked.facts.map(({ id, text }) => ({ key: `fact-${id}`, text })),
    ...ticked.decisions.map(({ id, decision }) => ({ key: `decision-${id}`, text: decision })),
    ...ticked.commits.map(({ id, subject }) => ({ key: `commit-${id}`, text: subject })),
    ...ticked.notes.filter((c) => c !== latest).map(noteItem),
    ...ticked.parts.map((part) => ({ key: placeOf(part), text: part.text })),
  ]);
  const goes = (key: string) => !reasons.has(key);
  const sent = {
    notes: ticked.notes.filter(({ id }) => goes(`note-${id}`)),
    decisions: ticked.decisions.filter(({ id }) => goes(`decision-${id}`)),
    commits: ticked.commits.filter(({ id }) => goes(`commit-${id}`)),
    facts: ticked.facts.filter(({ id }) => goes(`fact-${id}`)),
    parts: ticked.parts.filter((part) => goes(placeOf(part))),
  };
  const leftOut = (why: string) => [...reasons.values()].filter((reason) => reason === why).length;
  const Left = ({ id }: { id: string }) =>
    reasons.has(id) && (
      <small>{reasons.get(id) === "room" ? "Not sent: over the limit" : "Not sent: the same text is already there"}</small>
    );
  const outdated = [...new Set(sent.parts.map(({ path }) => path))].filter((path) => stale[path]);
  const anything = Object.values(sent).some((list) => list.length > 0);
  const hints = aboutStep(latest, git?.commits ?? []);

  // What the user said is only read from UnFold's own data.
  useEffect(() => {
    let current = true;
    api
      .projectMemory(projectId)
      .then((memory) => {
        if (!current) return;
        setFacts(memory.facts);
        // Files were approved, revoked or read again: nothing quoted from before stays on screen.
        if (!found || found.revision === memory.analysis?.observedAt) return;
        showFiles(null);
        if (mode !== "overview") setFileProblem("What UnFold remembers changed. Read the approved files again.");
      })
      .catch((error) => current && setFileProblem(toAppError(error).message));
    return () => void (current = false);
  }, [projectId, factRevision]);

  function showFiles(next: Overview | null) {
    setFound(next);
    setStale({});
    setRecap(null);
  }

  async function readFiles() {
    if (reading || writing) return;
    readingNow.current = true;
    setReading(true);
    setFileProblem("");
    try {
      const next = await api.projectOverview(projectId, root);
      if (!readingNow.current) return;
      showFiles(next);
      if (!next) setFileProblem("You haven’t approved any file of this project yet.");
    } catch (error) {
      if (readingNow.current) setFileProblem(toAppError(error).message);
    }
    readingNow.current = false;
    setReading(false);
  }

  /** Marks the files that changed since they were quoted. */
  async function checkFiles() {
    const mine = run.current;
    try {
      const states = await api.checkSources(projectId);
      if (run.current === mine) setStale(Object.fromEntries(states.filter(([, state]) => state !== "current")));
    } catch {
      // Rust refuses a changed file anyway, so a failed check only loses the early warning.
    }
  }

  useEffect(
    () => () => {
      run.current++;
      if (active.current) void api.stopRecap();
      if (readingNow.current) void api.stopListing();
      readingNow.current = false;
    },
    [],
  );

  function toggle<T>(set: Set<T>, id: T, on: boolean) {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    setRecap(null);
    setProblem(null);
    return next;
  }

  // Re-read through the existing recap API. Never send the status paths or raw report.
  useEffect(() => {
    if (!selected?.length) return;
    let current = true;
    api
      .gitHistory(projectId)
      .then((history) => {
        if (!current) return;
        const matched = history.commits.filter((c) => selected.some((id) => id.startsWith(c.id)));
        setGit(history);
        setChosenCommits(new Set(matched.map((c) => c.id)));
        if (matched.length !== selected.length)
          setGitProblem("Some selections left the recent history. Review the list before writing.");
      })
      .catch((error) => {
        if (current) setGitProblem(toAppError(error).message);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [projectId, selected]);
  async function readGit() {
    if (loading || writing) return;
    setLoading(true);
    setRecap(null);
    setGitProblem(null);
    try {
      const history = await api.gitHistory(projectId);
      setGit(history);
      // The latest few: enough context without slowing a small model down.
      setChosenCommits(new Set(history.commits.slice(0, 5).map(({ id }) => id)));
    } catch (error) {
      setGitProblem(toAppError(error).message);
    } finally {
      setLoading(false);
    }
  }

  async function write() {
    if (loading || writing || !anything || outdated.length) return;
    const mine = ++run.current;
    active.current = true;
    setWriting(true);
    setCustom(false);
    setRecap(null);
    setProblem(null);
    try {
      const statements = await api.catchMeUp(
        projectId,
        {
          checkpointIds: sent.notes.map(({ id }) => id),
          decisionIds: sent.decisions.map(({ id }) => id),
          commitIds: sent.commits.map(({ id }) => id),
          facts: sent.facts.map(({ id, updatedAt }) => ({ id, updatedAt })),
          files: sent.parts.map(({ path, place }) => ({ path, place })),
          revision: sent.parts.length ? found!.revision : null,
        },
        mode,
        provider,
      );
      if (run.current === mine) {
        setRecap({ statements, excerpts: sent.parts, facts: sent.facts, at: Date.now() });
        if (sent.parts.length) void checkFiles();
      }
    } catch (error) {
      const { kind, message } = toAppError(error);
      if (run.current === mine && kind !== "cancelled") {
        setCustom(true);
        setProblem(message);
        if (sent.parts.length) void checkFiles();
      }
    }
    if (run.current === mine) {
      active.current = false;
      setWriting(false);
    }
  }

  function stop() {
    run.current++;
    active.current = false;
    setWriting(false);
    void api.stopRecap();
  }

  const count = (n: number, label: string) => n + " " + label + (n === 1 ? "" : "s");
  return (
    <section
      className="briefing"
      ref={panel}
      aria-label="Catch me up"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onLeave();
        }
      }}
    >
      <div className="line">
        <h2>
          <Sparkles aria-hidden />
          Catch me up
        </h2>
        <small>{model ? `${groq ? "Online · Groq" : "Local"} · ${model}` : "No model · From your notes and files"}</small>
      </div>
      {model && <div className="brief-options">
        <div role="group" aria-label="Recap mode">
          {(Object.keys(modes) as RecapMode[]).map((m) => (
            <button
              key={m}
              disabled={writing}
              aria-pressed={mode === m}
              onClick={() => {
                if (mode === m) return;
                setMode(m);
                localStorage.setItem(key, m);
                setRecap(null);
                setProblem(null);
              }}
            >
              {modes[m][0]}
            </button>
          ))}
        </div>
        <small>{modes[mode][1]}</small>
      </div>}
      <div className="brief-step">
        <ArrowRightCircle aria-hidden />
        <b>Saved next step</b>
        <span>
          {nextStep || (mode === "overview" ? "None saved, so where the work stopped is unknown." : "None saved.")}
        </span>
      </div>
      {!model && (
        <div className="stopped">
          {latest ? (
            <>
              <h3>Where you stopped</h3>
              <small>
                Checkpoint of <Time at={latest.createdAt} />
              </small>
              <Note progress={latest.progress || "No progress note was saved."} decision={latest.decision} />
            </>
          ) : (
            <p>No checkpoint yet. Save one with Wrap up in Workspace, and it shows here.</p>
          )}
        </div>
      )}
      {report && (
        <details onToggle={(e) => setComparing(e.currentTarget.open)}>
          <summary>What changed in Git since a checkpoint</summary>
          {comparing && (
            <SinceCheckpoint projectId={projectId} checkpoints={checkpoints} remember={remember} report={report} />
          )}
        </details>
      )}
      {!analysis ? (
        <div className="brief-hint">
          <p>
            Analysis is off for this project, so its files aren’t read and no recap is written. Your notes, launch
            profiles and Git panel work as usual.
          </p>
          <button onClick={onAnalysis}>Turn on analysis</button>
        </div>
      ) : (
        !model && (
          <div className="brief-hint">
            <p>
              Everything here comes from your notes, Git and the files you approved. A written recap is optional. It needs
              Ollama on this computer, or Groq online.
            </p>
            <button onClick={onSettings}>Set up AI recaps</button>
          </div>
        )
      )}
      {working && <small>Working tree · {working} · Displayed locally only</small>}
      {analysis && mode === "overview" && (
        <ProjectOverview
          projectId={projectId}
          root={root}
          types={types}
          revision={factRevision}
          onUnderstand={onUnderstand}
          onLoaded={(next, known) => {
            setFacts(known);
            if (next !== found) showFiles(next);
          }}
        />
      )}
      {model && mode === "overview" && checkpoints.length > 3 && !older && (
        <small>
          Only the latest three checkpoints are preselected. Choose older milestones in Customize context for a broader
          overview.
        </small>
      )}
      {model && <><div className="line brief-controls">
        <small>
          <Clock3 aria-hidden />
          {count(sent.notes.length, "checkpoint")} · {count(sent.decisions.length, "decision")}
        </small>
        <small>
          <GitCommitHorizontal aria-hidden />
          {count(sent.commits.length, "commit")}
        </small>
        {withFiles && (
          <small>
            <FileText aria-hidden />
            {count(sent.facts.length, "fact")} · {count(sent.parts.length, "excerpt")}
          </small>
        )}
        <button disabled={writing} aria-expanded={custom} onClick={() => setCustom(!custom)}>
          <SlidersHorizontal />
          Customize context
        </button>
        {writing ? (
          <button onClick={stop}>Stop</button>
        ) : (
          <button className="primary" disabled={loading || !anything || outdated.length > 0} onClick={write}>
            <Sparkles />
            {problem ? "Retry" : recap ? "Regenerate" : "Generate recap"}
          </button>
        )}
      </div>
      <div role="status" className={writing ? "writing" : ""}>
        {writing
          ? groq
            ? "Groq is writing…"
            : "Writing on this computer…"
          : !anything && !loading
            ? "Choose a checkpoint or read Git history to get started."
            : ""}
      </div>
      {groq && (
        <small>
          Generating a recap sends the selected notes and commit messages
          {filesOnline && ", and the ticked file excerpts and project facts,"} to Groq, online.
        </small>
      )}
      {groq && (
        <div className="brief-hint">
          <p>
            {filesOnline
              ? "You allowed ticked file excerpts and project facts of this project to go to Groq."
              : "Your files and what you said about the project aren’t sent to Groq. If you allow it, the excerpts and facts you tick leave this computer, with the files’ paths. Likely secrets are hidden, but some can be missed."}
          </p>
          <button
            disabled={writing}
            onClick={() => {
              setRecap(null);
              // What would go online is on screen before it can be sent.
              if (!filesOnline) setCustom(true);
              onFilesOnline(!filesOnline);
            }}
          >
            {filesOnline ? "Keep them on this computer" : "Allow for this project"}
          </button>
        </div>
      )}
      <small>
        {used.toLocaleString()} of {MAX_TEXT.toLocaleString()} characters
        {leftOut("room") > 0 && ` · ${leftOut("room")} left out, over the limit`}
        {leftOut("repeated") > 0 && ` · ${leftOut("repeated")} left out, repeated`}
      </small>
      {hints.length > 0 && (
        <div className="brief-hint">
          <p>
            A commit since your last checkpoint may be about your next step: “{hints[0].subject}”. It doesn’t show that
            the step is done.
          </p>
          <button
            disabled={writing}
            onClick={() => {
              setCustom(true);
              // After the list is on the page.
              setTimeout(() => document.getElementById(`brief-commit-${hints[0].id}`)?.focus());
            }}
          >
            Review evidence
          </button>
        </div>
      )}
      {outdated.length > 0 && (
        <div className="brief-hint">
          <p role="alert">
            {outdated.map((path) => `${path}: ${freshness[stale[path]].toLowerCase()}`).join(". ")}. Refresh your files, or
            untick these excerpts.
          </p>
          <button onClick={onUnderstand}>Refresh files</button>
        </div>
      )}
      {problem && (
        <div className="line">
          <p role="alert">{problem}</p>
          <button onClick={onSettings}>AI settings</button>
        </div>
      )}
      {gitProblem && <p role="alert">{gitProblem}</p>}
      {custom && (
        <div className="brief-sources">
          <fieldset className="checklist" disabled={writing}>
            <legend>
              Notes sent to {model} {place}
            </legend>
            {candidates.map((checkpoint) => (
              <label key={checkpoint.id} className="choice note">
                <input
                  type="checkbox"
                  checked={chosen.has(checkpoint.id)}
                  onChange={(e) => setChosen(toggle(chosen, checkpoint.id, e.target.checked))}
                />
                <span>
                  <Time at={checkpoint.createdAt} />
                  <Note progress={checkpoint.progress} nextStep={checkpoint.nextStep} />
                  <Left id={`note-${checkpoint.id}`} />
                </span>
              </label>
            ))}
            {!candidates.length && <small>No checkpoints yet. Wrap up a session or select commits.</small>}
            {!older && candidates.length < checkpoints.length && (
              <button onClick={() => setOlder(true)}>Show older checkpoints</button>
            )}
            <small>
              Only what is ticked goes to {groq ? "Groq" : "the local model"}. The latest three checkpoints and pinned
              decisions are selected by default. If it is too much, your latest checkpoint, facts and decisions go first,
              then commits, older notes and file excerpts.
            </small>
          </fieldset>
          {decided.length > 0 && (
            <fieldset className="checklist" disabled={writing}>
              <legend>Decisions sent to {model}</legend>
              {decided.map((checkpoint) => (
                <label key={checkpoint.id} className="choice note">
                  <input
                    type="checkbox"
                    checked={chosenDecisions.has(checkpoint.id)}
                    onChange={(e) => setChosenDecisions(toggle(chosenDecisions, checkpoint.id, e.target.checked))}
                  />
                  <span>
                    <Time at={checkpoint.createdAt} />
                    {checkpoint.decisionPinned && " · Pinned decision"}
                    <Note decision={checkpoint.decision} />
                    <Left id={`decision-${checkpoint.id}`} />
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {withFiles && facts.length > 0 && (
            <fieldset className="checklist" disabled={writing}>
              <legend>What you said about the project, sent to {model} {place}</legend>
              {facts.map((fact) => (
                <label key={fact.id} className="choice note">
                  <input
                    type="checkbox"
                    checked={!skippedFacts.has(fact.id)}
                    onChange={(e) => setSkippedFacts(toggle(skippedFacts, fact.id, !e.target.checked))}
                  />
                  <span>
                    {factLabel(fact)}
                    <span className="excerpt">{fact.text}</span>
                    <Left id={`fact-${fact.id}`} />
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {withFiles && (mode !== "overview" || found) && (
            <fieldset className="checklist" disabled={writing}>
              <legend>File excerpts sent to {model} {place}</legend>
              {found ? (
                <>
                  <small>These are the excerpts you approved. Files that changed since are left out.</small>
                  {found.excerpts.map((part) => (
                    <label key={placeOf(part)} className="choice note">
                      <input
                        type="checkbox"
                        checked={!skippedParts.has(placeOf(part))}
                        onChange={(e) => setSkippedParts(toggle(skippedParts, placeOf(part), !e.target.checked))}
                      />
                      <span>
                        <code>{part.path}</code> · {part.place}
                        {stale[part.path] && ` · ${freshness[stale[part.path]]}`}
                        <span className="excerpt">{part.text}</span>
                        <Left id={placeOf(part)} />
                      </span>
                    </label>
                  ))}
                  {found.skipped.map(({ path, why }) => (
                    <small key={path}>
                      <code>{path}</code> · Not sent: {why.toLowerCase()}
                    </small>
                  ))}
                </>
              ) : (
                <div className="line">
                  <button type="button" disabled={reading} onClick={readFiles}>
                    Read approved files
                  </button>
                  <small role={reading ? "status" : undefined}>
                    {reading ? "Reading the files you approved…" : "Opens only the files you approved. Nothing is sent until you write the recap."}
                  </small>
                </div>
              )}
              {fileProblem && (
                <div className="line">
                  <p role="alert">{fileProblem}</p>
                  <button type="button" onClick={onUnderstand}>
                    Choose files
                  </button>
                </div>
              )}
            </fieldset>
          )}
          <fieldset className="checklist" disabled={writing}>
            <legend>Commits sent to {model}</legend>
            {loading ? (
              <small role="status">Checking recent commits…</small>
            ) : git ? (
              <>
                <small>Branch: {git.branch ?? "none checked out"}</small>
                {git.commits.map((commit) => (
                  <label key={commit.id} className="choice">
                    <input
                      id={`brief-commit-${commit.id}`}
                      type="checkbox"
                      checked={chosenCommits.has(commit.id)}
                      onChange={(e) => setChosenCommits(toggle(chosenCommits, commit.id, e.target.checked))}
                    />
                    <span>
                      <code>{commit.id}</code> {commit.subject} <small>{commit.date}</small>
                      <Left id={`commit-${commit.id}`} />
                    </span>
                  </label>
                ))}
                {!git.commits.length && <small>No commits yet.</small>}
                <small>Only the branch name and the ticked commit messages are sent. No code or changes.</small>
              </>
            ) : (
              <div className="line">
                <button type="button" onClick={readGit}>
                  Read Git history
                </button>
                <small>Runs git log in this project's folder. Nothing is sent until you write the recap.</small>
              </div>
            )}
          </fieldset>
        </div>
      )}
      {recap && (
        <section className="recap" aria-label="Generated recap">
          <small>Generated by {model} · <Time at={recap.at} />. Verify each statement against its sources.</small>
          <ul>
            {recap.statements.map((statement, i) => (
              <li key={i}>
                <small>{headings[statement.section ?? (statement.commits?.length ? "changes" : "progress")]}</small>
                <span>{statement.text}</span>
                {statement.sources.map((id) => (
                  <details key={id}>
                    <summary>
                      Source · <Time at={byId.get(id)!.createdAt} />
                    </summary>
                    <Note {...byId.get(id)!} />
                  </details>
                ))}
                {statement.commits?.map((id) => (
                  <details key={id}>
                    <summary>
                      Commit · <code>{id}</code>
                    </summary>
                    <p>{subjects.get(id)}</p>
                  </details>
                ))}
                {statement.files?.map((id) => (
                  <FileSource key={id} part={recap.excerpts[Number(id.slice(1)) - 1]} stale={stale} onOpen={checkFiles} />
                ))}
                {recap.facts
                  .filter(({ id }) => statement.facts?.includes(id))
                  .map((fact) => (
                    <details key={fact.id}>
                      <summary>You said · {factLabel(fact)}</summary>
                      <p>{fact.text}</p>
                    </details>
                  ))}
                {statement.section === "purpose" && (
                  <Pin
                    projectId={projectId}
                    item={{ kind: "purpose", about: "", text: statement.text }}
                    facts={facts}
                    onSaved={async () => setFactRevision((n) => n + 1)}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}</>}
    </section>
  );
}

function FileSource({ part, stale, onOpen }: {
  part: Overview["excerpts"][number];
  stale: Record<string, Freshness>;
  onOpen: () => void;
}) {
  const state = stale[part.path];
  return <Evidence {...part} excerpts={[part]} stale={state && freshness[state]} onOpen={onOpen} />;
}
