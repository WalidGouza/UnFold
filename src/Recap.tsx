import { useEffect, useRef, useState } from "react";
import { type Checkpoint, type GitHistory, type Statement, api, toAppError } from "./api";
import { FormDialog } from "./Dialog";
import { Time } from "./ui";

type Props = {
  selected?: string[];
  projectId: number;
  /** Newest first, as the history shows them. */
  checkpoints: Checkpoint[];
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
 * Shows exactly what goes to the local model before anything is sent. The recap is kept in
 * memory only, and the chosen notes stay on screen whatever the model does.
 */
export function CatchMeUpDialog({ projectId, checkpoints, model, onClose, selected }: Props) {
  const offered = checkpoints.slice(0, 3);
  const [chosen, setChosen] = useState(() => new Set(offered.map(({ id }) => id)));
  const [recap, setRecap] = useState<Statement[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [git, setGit] = useState<GitHistory | null>(null);
  const [gitProblem, setGitProblem] = useState<string | null>(null);
  const [chosenCommits, setChosenCommits] = useState(() => new Set<string>());
  /** A newer run, a change of choice or closing makes an answer stale. */
  const run = useRef(0);
  const ids = offered.filter(({ id }) => chosen.has(id)).map(({ id }) => id);
  const byId = new Map(offered.map((checkpoint) => [checkpoint.id, checkpoint]));
  const nextStep = checkpoints[0]?.nextStep ?? "";
  const commitIds = git?.commits.filter(({ id }) => chosenCommits.has(id)).map(({ id }) => id) ?? [];
  const subjects = new Map(git?.commits.map((commit) => [commit.id, commit.subject]));
  const anything = ids.length > 0 || commitIds.length > 0;

  useEffect(
    () => () => {
      run.current++;
      void api.stopRecap();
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
    api.gitHistory(projectId).then((history) => {
      if (!current) return;
      const matched = history.commits.filter(c => selected.some(id => id.startsWith(c.id)));
      setGit(history);
      setChosenCommits(new Set(matched.map(c => c.id)));
      if (matched.length !== selected.length) setGitProblem("Some selections left the recent history. Review the list before writing.");
    }).catch(error => { if (current) setGitProblem(toAppError(error).message); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [projectId, selected]);
  const [loading,setLoading] = useState(!!selected?.length);

  async function readGit() {
    setGitProblem(null);
    try {
      const history = await api.gitHistory(projectId);
      setGit(history);
      // The latest few: enough context without slowing a small model down.
      setChosenCommits(new Set(history.commits.slice(0, 5).map(({ id }) => id)));
    } catch (error) {
      setGitProblem(toAppError(error).message);
    }
  }

  async function write() {
    if (loading || writing || !anything) return;
    const mine = ++run.current;
    setWriting(true);
    setRecap(null);
    setProblem(null);
    try {
      const statements = await api.catchMeUp(projectId, ids, commitIds);
      if (run.current === mine) setRecap(statements);
    } catch (error) {
      const { kind, message } = toAppError(error);
      if (run.current === mine && kind !== "cancelled") setProblem(message);
    }
    if (run.current === mine) setWriting(false);
  }

  function stop() {
    run.current++;
    setWriting(false);
    void api.stopRecap();
  }

  return (
    <FormDialog title="Catch me up" dirty={false} submitOnly submitLabel="Done" onSave={async () => {}} onSaved={onClose} onClose={onClose}>
      <p className="next-step">
        <b>Next step, as you saved it:</b> {nextStep || "None saved."}
      </p>
      <fieldset className="checklist" disabled={writing}>
        <legend>Notes sent to {model} on this computer</legend>
        {offered.map((checkpoint) => (
          <label key={checkpoint.id} className="choice note">
            <input type="checkbox" checked={chosen.has(checkpoint.id)} onChange={(e) => setChosen(toggle(chosen, checkpoint.id, e.target.checked))} />
            <span>
              <Time at={checkpoint.createdAt} />
              <Note checkpoint={checkpoint} />
            </span>
          </label>
        ))}
        <small>Only this text is sent. No files, paths, commands or other projects.</small>
      </fieldset>
      <fieldset className="checklist" disabled={writing}>
        <legend>Commits sent to {model}</legend>
        {loading ? <small role="status">Checking recent commits…</small> : git ? (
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
        {gitProblem && <small role="alert">{gitProblem}</small>}
      </fieldset>
      <div className="line">
        {writing ? (
          <button type="button" onClick={stop}>
            Stop
          </button>
        ) : (
          <button type="button" aria-disabled={loading || !anything} onClick={write}>
            Write recap
          </button>
        )}
        <small role="status">{writing ? "Writing on this computer…" : anything ? "" : "Choose at least one note or commit."}</small>
      </div>
      {problem && <p role="alert">{problem}</p>}
      {recap && (
        <section className="recap" aria-label="Generated recap">
          <small>Generated by {model}. Check each statement against its notes: a source doesn’t prove it’s right.</small>
          <ul>
            {recap.map((statement, i) => (
              <li key={i}>
                {statement.text}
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
    </FormDialog>
  );
}
