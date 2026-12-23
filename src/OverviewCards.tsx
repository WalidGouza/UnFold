import { BookOpen, ChevronRight, GitCommitHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import { type Checkpoint, type Memory, type RepositoryReport, api } from "./api";
import { SinceCheckpoint } from "./SinceCheckpoint";
import { Time } from "./ui";

type ChangesProps = {
  projectId: number;
  checkpoints: Checkpoint[];
  remember: boolean;
  report: RepositoryReport;
};

/** The latest commit apart from the edits nobody committed yet. Compares only when opened. */
export function RecentChanges({ projectId, checkpoints, remember, report }: ChangesProps) {
  const [comparing, setComparing] = useState(false);
  const latest = report.commits[0];
  return (
    <section aria-label="Recent changes">
      <h2>
        <GitCommitHorizontal aria-hidden />
        Recent changes
      </h2>
      <ul className="facts-list">
        <li>
          {latest?.subject ?? "No commits yet"}
          {latest && (
            <small>
              Latest commit · <Time at={latest.timestamp * 1000} relative />
            </small>
          )}
        </li>
        <li>
          {report.total === 1 ? "1 uncommitted path" : `${report.total} uncommitted paths`}
          <small>{report.branch ?? "Detached HEAD"}</small>
        </li>
      </ul>
      <details onToggle={(e) => setComparing(e.currentTarget.open)}>
        <summary>What changed in Git since a checkpoint</summary>
        {comparing && (
          <SinceCheckpoint projectId={projectId} checkpoints={checkpoints} remember={remember} report={report} />
        )}
      </details>
    </section>
  );
}

/** Counts of what is really there. Nothing is shown until it was counted. */
export function KnowledgeCard({ projectId, checkpoints, shown, analysis, onOpen }: {
  projectId: number;
  checkpoints: number;
  shown: boolean;
  analysis: boolean;
  onOpen: () => void;
}) {
  const [memory, setMemory] = useState<Memory | null>(null);
  useEffect(() => {
    if (!shown) return;
    let live = true;
    // The briefing beside it reports a failure, so this only leaves the counts out.
    api.projectMemory(projectId).then((found) => live && setMemory(found), () => live && setMemory(null));
    return () => void (live = false);
  }, [projectId, shown, analysis]);
  const counts = [
    ...(memory
      ? [
          [memory.analysis?.sources.length ?? 0, "Approved files"],
          [memory.facts.length, "Your facts"],
        ]
      : []),
    [checkpoints, "Checkpoints"],
  ];
  return (
    <section aria-label="Knowledge summary">
      <h2>
        <BookOpen aria-hidden />
        Project knowledge
      </h2>
      <dl className="counts">
        {counts.map(([count, label]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{count.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
      <button className="add" onClick={onOpen}>
        Explore knowledge
        <ChevronRight />
      </button>
    </section>
  );
}
