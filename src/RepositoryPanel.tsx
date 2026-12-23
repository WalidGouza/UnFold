import { useEffect, useState } from "react";
import { GitBranch, GitCommitHorizontal, RefreshCw } from "lucide-react";
import { SinceCheckpoint } from "./SinceCheckpoint";
import { api, type Checkpoint, type RepositoryReport, toAppError } from "./api";

const views = ["Overview", "Since checkpoint", "Changes", "Commit history"] as const;

type Props = {
  projectId: number;
  checkpoints: Checkpoint[];
  /** The Git state is saved with each checkpoint. */
  remember: boolean;
  onRemember: (on: boolean) => void;
  onChecked: (text?: string) => void;
  /** The same object while nothing changed. */
  onReport: (report?: RepositoryReport) => void;
  onRecap?: (ids: string[]) => void;
};

/** Mounted per project/root pair. Reads Git when the workspace opens and when the window gets focus again. */
export function RepositoryPanel({ projectId, checkpoints, remember, onRemember, onRecap, onChecked, onReport }: Props) {
  const [present, setPresent] = useState(false);
  const [report, setReport] = useState<RepositoryReport>();
  const [error, setError] = useState("");
  const [checked, setChecked] = useState("");
  const [view, setView] = useState<(typeof views)[number]>("Overview");
  const [selected, setSelected] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    let running = false;
    async function check() {
      if (running) return;
      running = true;
      try {
        const found = await api.repositoryMarker(projectId);
        const next = found ? await api.repositoryReport(projectId) : undefined;
        if (!live) return;
        setPresent(found);
        setError("");
        // An unchanged report keeps its identity, so an open comparison isn't run again for nothing.
        setReport((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
        setSelected((ids) => ids.filter((id) => next?.commits.some((c) => c.id === id)));
        const at = new Date().toLocaleTimeString();
        setChecked(at);
        onChecked(next && `${next.branch ?? "Detached HEAD"} · ${next.total} changed paths · ${next.conflicts} conflicts · checked ${at}`);
      } catch (e) {
        if (!live) return;
        onChecked();
        setReport(undefined);
        setError(toAppError(e).message);
      } finally {
        running = false;
      }
    }
    void check();
    // Coming back from an editor or a terminal is when the repository may have changed.
    window.addEventListener("focus", check);
    return () => {
      live = false;
      window.removeEventListener("focus", check);
    };
  }, [projectId, attempt]);

  useEffect(() => onReport(report), [report]);

  // Shown without a repository too while it's remembered, so it can always be turned off.
  if (!present && !error && !remember) return null;
  const latest = report?.commits[0];
  return (
    <section className="repository" aria-label="Repository">
      <div className="line">
        <h2>
          <GitBranch aria-hidden />
          Repository
        </h2>
        {report && <small>Checked {checked}</small>}
        {error && (
          <button onClick={() => setAttempt(attempt + 1)}>
            <RefreshCw aria-hidden />
            Retry
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!report && !error && <small>{checked ? "No Git repository in the project folder." : "Checking…"}</small>}
      {report && (
        <>
          <div className="flex" role="group" aria-label="Repository view">
            {views.map((v) => (
              <button key={v} aria-pressed={view === v} onClick={() => setView(v)}>
                {v}
              </button>
            ))}
          </div>
          <div className="git-facts">
            <strong>
              <GitBranch aria-hidden /> {report.branch ?? "Detached HEAD"}
            </strong>
            {latest ? (
              <span>
                <code>{latest.id.slice(0, 8)}</code> {latest.subject}
              </span>
            ) : (
              <span>No commits yet</span>
            )}
          </div>
          {view === "Overview" && (
            <>
              <div className="git-counts">
                {(["staged", "unstaged", "untracked", "conflicts", "unreadable"] as const).map((k) => (
                  <span key={k}>
                    <b>{report[k]}</b> {k}
                  </span>
                ))}
              </div>
              <small>
                {report.total === 0
                  ? "No changes detected."
                  : report.total + " changed paths. A path can have both staged and unstaged edits."}
              </small>
            </>
          )}
          {view === "Since checkpoint" && (
            <SinceCheckpoint projectId={projectId} checkpoints={checkpoints} remember={remember} report={report} />
          )}
          {view === "Changes" && (
            <>
              <small>
                {report.total
                  ? "Showing " + report.changes.length + " of " + report.total + " paths"
                  : "No changes detected."}
              </small>
              <ul className="git-items">
                {report.changes.map((c, i) => (
                  <li key={i}>
                    <code>{c.path}</code>
                    <small>
                      {[
                        c.staged && "Staged",
                        c.unstaged && "Unstaged",
                        c.untracked && "Untracked",
                        c.conflict && "Conflict",
                        c.unreadable && "Unreadable",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </li>
                ))}
              </ul>
            </>
          )}
          {view === "Commit history" && latest && (
            <>
              <small>
                Up to 10 recent commits from HEAD{onRecap ? ". Select subjects to review in Catch me up." : ""}
              </small>
              <ul className="git-items">
                {report.commits.map((c) => (
                  <li key={c.id}>
                    <label>
                      {onRecap ? (
                        <input
                          type="checkbox"
                          checked={selected.includes(c.id)}
                          onChange={(e) =>
                            setSelected(e.target.checked ? [...selected, c.id] : selected.filter((id) => id !== c.id))
                          }
                        />
                      ) : (
                        <GitCommitHorizontal aria-hidden />
                      )}
                      <code title={c.id}>{c.id.slice(0, 8)}</code> {c.subject}
                    </label>
                    <small>{new Date(c.timestamp * 1000).toLocaleDateString()}</small>
                  </li>
                ))}
              </ul>
              {onRecap && (
                <button disabled={!selected.length} onClick={() => onRecap(selected)}>
                  Review in Catch me up ({selected.length})
                </button>
              )}
            </>
          )}
        </>
      )}
      <label className="choice">
        <input type="checkbox" checked={remember} onChange={(e) => onRemember(e.target.checked)} />
        <span>
          Remember Git state at checkpoints
          <small>
            {remember
              ? "Turning this off deletes the Git states already saved for this project."
              : "Reads this repository each time you save a checkpoint or resume, and keeps the branch, commit and changed file names. Never their contents."}
          </small>
        </span>
      </label>
    </section>
  );
}
