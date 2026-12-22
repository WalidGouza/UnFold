import { useEffect, useState } from "react";
import { GitBranch, GitCommitHorizontal, RefreshCw } from "lucide-react";
import { api, type RepositoryReport, toAppError } from "./api";

const views = ["Overview", "Changes", "Commit history"] as const;

type Props = {
  projectId: number;
  /** The Git state is saved with each checkpoint. */
  remember: boolean;
  onRemember: (on: boolean) => void;
  onChecked: (text?: string) => void;
  onRecap?: (ids: string[]) => void;
};

/** Mounted per project/root pair. No worktree inspection until the user requests it. */
export function RepositoryPanel({ projectId, remember, onRemember, onRecap, onChecked }: Props) {
  const [present, setPresent] = useState(false);
  const [report, setReport] = useState<RepositoryReport>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState("");
  const [view, setView] = useState<(typeof views)[number]>("Overview");
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    api
      .repositoryMarker(projectId)
      .then((found) => {
        if (live) setPresent(found);
      })
      .catch(() => {
        if (live) setError("Could not check for Git.");
      });
    return () => {
      live = false;
    };
  }, [projectId]);
  async function inspect() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await api.repositoryReport(projectId);
      setPresent(true);
      setReport(next);
      setSelected((ids) => ids.filter((id) => next.commits.some((c) => c.id === id)));
      const at = new Date().toLocaleTimeString();
      setChecked(at);
      onChecked(`${next.branch ?? "Detached HEAD"} · ${next.total} changed paths · ${next.conflicts} conflicts · checked ${at}`);
    } catch (e) {
      onChecked();
      setReport(undefined);
      setError(toAppError(e).message);
    } finally {
      setBusy(false);
    }
  }
  // Shown without a repository too while it's remembered, so it can always be turned off.
  if (!present && !error && !busy && !remember) return null;
  const latest = report?.commits[0];
  return (
    <section className="repository" aria-label="Repository">
      <div className="line">
        <h2>
          <GitBranch aria-hidden />
          Repository
        </h2>
        {report && <small>Checked {checked}</small>}
        <button disabled={busy} onClick={inspect}>
          <RefreshCw aria-hidden />
          {busy ? "Checking…" : error ? "Retry" : report ? "Refresh Git" : "Check Git"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!report && !error && (
        <small>
          Inspect local commits and file changes on demand. Ignored files and submodule contents are excluded.
        </small>
      )}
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
                <button disabled={busy || !selected.length} onClick={() => onRecap(selected)}>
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
              : "Reads this repository each time you save a checkpoint, and keeps the branch, commit and changed file names. Never their contents."}
          </small>
        </span>
      </label>
    </section>
  );
}
