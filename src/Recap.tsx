import { useEffect, useRef, useState } from "react";
import { type Project, type Provider, type RecapMode, type Checkpoint, type GitHistory, type Statement, api, toAppError } from "./api";
import { Sparkles, ArrowRightCircle, X, SlidersHorizontal, GitCommitHorizontal, Clock3 } from "lucide-react";
import { Time } from "./ui";

export function RecapButton({
  project,
  expanded,
  onClick,
}: {
  project: Project;
  expanded?: boolean;
  onClick: () => void;
}) {
  const days = Math.floor((Date.now() - project.lastActivityAt) / 86400000);
  return (
    <button
      id={expanded === undefined ? undefined : "recap-trigger"}
      className={"catch-action" + (days >= 7 ? " returning" : "")}
      aria-label="Catch me up"
      aria-expanded={expanded}
      onClick={onClick}
    >
      <Sparkles aria-hidden /> Catch me up{days >= 30 && <span>{days} days away</span>}
    </button>
  );
}

const modes = {
  quick: ["Quick", "Up to three takeaways from your selected sources."],
  detailed: ["Detailed", "Changes, decisions, blockers and a possible next move."],
  overview: ["Project overview", "Purpose and milestones across the checkpoints you select."],
} as const;
const headings = {
  progress: "Where you left off",
  changes: "What changed",
  decisions: "Decisions",
  blockers: "Blockers",
  inconsistencies: "Worth checking",
  suggestion: "Suggested next step",
};
type Props = {
  selected?: string[];
  working?: string;
  projectId: number;
  /** Newest first, as the history shows them. */
  checkpoints: Checkpoint[];
  provider: Provider;
  model: string;
  onClose: () => void;
};

function Note({ checkpoint }: { checkpoint: Checkpoint }) {
  const { progress, nextStep, decision } = checkpoint;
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
export function Briefing({ projectId, checkpoints, provider, model, onClose, selected, working }: Props) {
  const key = "unfold.recap.mode." + projectId;
  const [mode, setMode] = useState<RecapMode>(() => {
    const stored = localStorage.getItem(key);
    return stored === "detailed" || stored === "overview" ? stored : "quick";
  });
  const offered = checkpoints.slice(0, 3);
  const panel = useRef<HTMLElement>(null);
  const groq = provider === "groq";
  // Online, the text is open from the start: it leaves this computer.
  const [custom, setCustom] = useState(groq || !!selected || !offered.length);
  const [older, setOlder] = useState(false);
  const [loading, setLoading] = useState(!!selected?.length);
  const active = useRef(false);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  const candidates = checkpoints.filter((c, i) => older || i < 3 || c.decisionPinned);

  const [chosen, setChosen] = useState(() => new Set(offered.map(({ id }) => id)));
  const [recap, setRecap] = useState<Statement[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [git, setGit] = useState<GitHistory | null>(null);
  const [gitProblem, setGitProblem] = useState<string | null>(null);
  const [chosenCommits, setChosenCommits] = useState(() => new Set<string>());
  /** A newer run, a change of choice or closing makes an answer stale. */
  const run = useRef(0);
  const ids = checkpoints.filter(({ id }) => chosen.has(id)).map(({ id }) => id);
  const byId = new Map(checkpoints.map((checkpoint) => [checkpoint.id, checkpoint]));
  const nextStep = checkpoints[0]?.nextStep ?? "";
  const commitIds = git?.commits.filter(({ id }) => chosenCommits.has(id)).map(({ id }) => id) ?? [];
  const subjects = new Map(git?.commits.map((commit) => [commit.id, commit.subject]));
  const anything = ids.length > 0 || commitIds.length > 0;

  useEffect(
    () => () => {
      run.current++;
      if (active.current) void api.stopRecap();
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
    if (loading || writing || !anything) return;
    const mine = ++run.current;
    active.current = true;
    setWriting(true);
    setCustom(false);
    setRecap(null);
    setProblem(null);
    try {
      const statements = await api.catchMeUp(projectId, ids, commitIds, mode, provider);
      if (run.current === mine) setRecap(statements);
    } catch (error) {
      const { kind, message } = toAppError(error);
      if (run.current === mine && kind !== "cancelled") {
        setCustom(true);
        setProblem(message);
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

  const decisions = checkpoints.filter((c) => chosen.has(c.id) && c.decision);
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
          onClose();
        }
      }}
    >
      <div className="line">
        <h2>
          <Sparkles aria-hidden />
          Catch me up
        </h2>
        <small>
          {groq ? "Online · Groq" : "Local"} · {model}
        </small>
        <button onClick={onClose} aria-label="Close recap">
          <X />
        </button>
      </div>
      <div className="brief-options">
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
      </div>
      <div className="brief-step">
        <ArrowRightCircle aria-hidden />
        <b>Saved next step</b>
        <span>{nextStep || "None saved."}</span>
      </div>
      {working && <small>Working tree · {working} · Displayed locally only</small>}
      {mode === "overview" && checkpoints.length > 3 && !older && (
        <small>
          Only the latest three checkpoints are preselected. Choose older milestones in Customize context for a broader
          overview.
        </small>
      )}
      <div className="line brief-controls">
        <small>
          <Clock3 aria-hidden />
          {count(ids.length, "checkpoint")} · {count(decisions.length, "decision")}
        </small>
        <small>
          <GitCommitHorizontal aria-hidden />
          {count(commitIds.length, "commit")}
        </small>
        <button disabled={writing} aria-expanded={custom} onClick={() => setCustom(!custom)}>
          <SlidersHorizontal />
          Customize context
        </button>
        {writing ? (
          <button onClick={stop}>Stop</button>
        ) : (
          <button className="primary" disabled={loading || !anything} onClick={write}>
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
      {groq && <small>Generating a recap sends the selected notes and commit messages to Groq, online.</small>}
      {problem && <p role="alert">{problem}</p>}
      {gitProblem && <p role="alert">{gitProblem}</p>}
      {custom && (
        <div className="brief-sources">
          <fieldset className="checklist" disabled={writing}>
            <legend>
              Notes sent to {model} {groq ? "on Groq, online" : "on this computer"}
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
                  {checkpoint.decisionPinned && " · Pinned decision"}
                  <Note checkpoint={checkpoint} />
                </span>
              </label>
            ))}
            {!candidates.length && <small>No checkpoints yet. Wrap up a session or select commits.</small>}
            {!older && candidates.length < checkpoints.length && (
              <button onClick={() => setOlder(true)}>Show older checkpoints</button>
            )}
            <small>
              Only checked notes and decisions go to {groq ? "Groq" : "the local model"}. The latest three checkpoints are selected by
              default.
            </small>
          </fieldset>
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
                      type="checkbox"
                      checked={chosenCommits.has(commit.id)}
                      onChange={(e) => setChosenCommits(toggle(chosenCommits, commit.id, e.target.checked))}
                    />
                    <span>
                      <code>{commit.id}</code> {commit.subject} <small>{commit.date}</small>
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
          <small>Generated by {model}. Verify each statement against its sources.</small>
          <ul>
            {recap.map((statement, i) => (
              <li key={i}>
                <small>{headings[statement.section ?? (statement.commits?.length ? "changes" : "progress")]}</small>
                <span>{statement.text}</span>
                {statement.sources.map((id) => (
                  <details key={id}>
                    <summary>
                      Source · <Time at={byId.get(id)!.createdAt} />
                    </summary>
                    <Note checkpoint={byId.get(id)!} />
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
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
