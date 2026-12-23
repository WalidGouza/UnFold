import { useEffect, useState } from "react";
import { type Checkpoint, type RepositoryReport, type Since, api, toAppError } from "./api";

type Props = {
  projectId: number;
  /** Newest first. */
  checkpoints: Checkpoint[];
  /** The Git state is saved with each checkpoint. */
  remember: boolean;
  /** The last reading of the repository. A new one compares again. */
  report: RepositoryReport;
};

/** Why this checkpoint can't be compared with, or nothing if it can. */
function obstacle({ git }: Checkpoint, remember: boolean) {
  if (!git)
    return remember
      ? "No Git state was saved with this checkpoint. The next one you save will have it."
      : "No Git state was saved with this checkpoint. Turn on “Remember Git state at checkpoints” in Workspace, then save one.";
  if (git.problem) return `Git couldn’t be read at this checkpoint. ${git.problem}`;
  if (git.moved) return "The project’s folder has changed since. Save a new checkpoint to compare from.";
}

const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? "" : "s"}`;

function summary({ relation, ahead, behind }: Since) {
  switch (relation.kind) {
    case "same":
      return "No new commits since this checkpoint.";
    case "ahead":
      return `${count(ahead, "commit")} since this checkpoint.`;
    case "behind":
      return `The current commit is ${count(behind, "commit")} behind the saved one.`;
    case "diverged":
      return `The history split. ${count(ahead, "commit")} only on the current side, ${count(behind, "commit")} only on the saved side. This happens on another branch, or after a rebase or reset.`;
    case "unavailable":
      return `The commits can’t be compared. ${relation.reason}`;
  }
}

function Paths({ title, note, items }: { title: string; note?: string; items: Since["changes"] }) {
  return (
    <>
      <h3>{title}</h3>
      {items.length === 0 && <small>None.</small>}
      <ul className="git-items">
        {items.map(({ path, staged, unstaged, untracked, conflict, unreadable }) => (
          <li key={path}>
            <code>{path}</code>
            <small>
              {[staged && "Staged", unstaged && "Unstaged", untracked && "Untracked", conflict && "Conflict", unreadable && "Unreadable"]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </li>
        ))}
      </ul>
      {note && <small>{note}</small>}
    </>
  );
}

/** Compares the repository with a checkpoint's Git state. The latest one, unless the user picks another. */
export function SinceCheckpoint({ projectId, checkpoints, remember, report }: Props) {
  const [chosenId, setChosenId] = useState<number>();
  const [since, setSince] = useState<Since>();
  const [error, setError] = useState("");
  const latest = checkpoints[0];
  const checkpoint = checkpoints.find(({ id }) => id === chosenId) ?? latest;
  const problem = checkpoint && obstacle(checkpoint, remember);
  const id = problem ? undefined : checkpoint?.id;

  useEffect(() => {
    let live = true;
    setSince(undefined);
    setError("");
    if (id === undefined) return;
    api
      .sinceCheckpoint(projectId, id)
      .then((found) => live && setSince(found))
      .catch((e) => live && setError(toAppError(e).message));
    return () => {
      live = false;
    };
  }, [projectId, id, report]);

  if (!checkpoint) return <small>Save a checkpoint to compare from there.</small>;
  const place = (branch: string | null, head: string | null) =>
    `${branch ?? "Detached HEAD"} · ${head?.slice(0, 8) ?? "no commits"}`;
  const hidden = since && since.total - since.changes.length;
  return (
    <div className="since">
      <label className="line">
        Compare with
        <select value={checkpoint.id} onChange={(e) => setChosenId(Number(e.target.value))}>
          {checkpoints
            .filter((c) => c === latest || !obstacle(c, remember))
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c === latest && "Latest · "}
                {new Date(c.createdAt).toLocaleString()}
              </option>
            ))}
        </select>
      </label>
      {problem && <p>{problem}</p>}
      {error && <p role="alert">{error}</p>}
      {id !== undefined && !since && !error && <p role="status">Comparing…</p>}
      {since && (
        <>
          <small>
            Then: {place(since.savedBranch, since.savedHead)}
            <br />
            Now: {place(since.branch, since.head)}
          </small>
          <h3>Committed changes</h3>
          <p role="status">{summary(since)}</p>
          {since.relation.kind === "ahead" && (
            <>
              <small>
                {count(since.fileTotal, "file")} changed · +{since.added} −{since.removed} lines
                {since.uncounted > 0 && ` · lines not counted in ${count(since.uncounted, "file")}`}
                {since.fileTotal > since.files.length && ` · showing the first ${since.files.length}`}
              </small>
              <ul className="git-items">
                {since.files.map(({ path, oldPath, status, lines, dirtyAtCheckpoint }) => (
                  <li key={path}>
                    <code>{oldPath ? `${oldPath} → ${path}` : path}</code>
                    <small>
                      {status} · {lines ? `+${lines[0]} −${lines[1]}` : "lines not counted"}
                      {dirtyAtCheckpoint && " · already being edited at the checkpoint"}
                    </small>
                  </li>
                ))}
              </ul>
              <small>Commits may include other people’s work.</small>
            </>
          )}
          <Paths
            title="Working tree now"
            items={since.changes.filter(({ already }) => !already)}
            note={
              [
                hidden && `${count(hidden, "more path")} not shown.`,
                since.unreadable && `${count(since.unreadable, "path")} couldn’t be read.`,
                since.savedTruncated && "The checkpoint kept only its first paths, so some of these may not be new.",
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
          />
          <Paths
            title="Already present at checkpoint"
            items={since.changes.filter(({ already }) => already)}
            note="Same status as then. Later edits inside these files can’t be seen."
          />
        </>
      )}
    </div>
  );
}
