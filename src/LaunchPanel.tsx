import { useEffect, useRef } from "react";
import type { LaunchItem } from "./api";
import { KindIcon, kinds } from "./items";
import { Dot } from "./ui";

export const states = {
  ready: { label: "Ready", color: "var(--active)" },
  blocked: { label: "Needs attention", color: "var(--blocked)" },
  requested: { label: "Requested", color: "var(--active)" },
  failed: { label: "Failed", color: "var(--blocked)" },
  skipped: { label: "Not run", color: "var(--paused)" },
  excluded: { label: "Skipped by you", color: "var(--line)" },
};

/** A launch that stopped before anything opened, so the user can decide. */
export const isReview = (items: LaunchItem[]) => items.some(({ state }) => state === "ready" || state === "blocked");

export function launchSummary(items: Pick<LaunchItem, "state">[]) {
  const chosen = items.filter(({ state }) => state !== "excluded");
  return `${chosen.filter(({ state }) => state === "requested").length} of ${chosen.length} actions requested`;
}

type Props = {
  items: LaunchItem[];
  busy: boolean;
  onRunAvailable: () => void;
  /** Runs these actions again, and only these. */
  onRun: (actionIds: number[]) => void;
  onApprove: (item: LaunchItem) => void;
  onEdit: (item: LaunchItem) => void;
  onClose: () => void;
};

export function LaunchPanel({ items, busy, onRunAvailable, onRun, onApprove, onEdit, onClose }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const review = isReview(items);
  const failed = items.filter(({ state }) => state === "failed").map(({ actionId }) => actionId);

  // A launch that needs a decision takes focus. A successful one is only announced.
  useEffect(() => {
    if (items.some(({ state }) => state !== "requested")) heading.current!.focus();
  }, [items]);

  return (
    <section className="launch" aria-label="Launch">
      <div className="line">
        <h2 ref={heading} tabIndex={-1}>
          {review ? "Nothing has opened yet" : launchSummary(items)}
        </h2>
        {review && items.some(({ state }) => state === "ready") && (
          <button aria-disabled={busy} onClick={onRunAvailable}>
            Run available actions
          </button>
        )}
        {failed.length > 1 && (
          <button aria-disabled={busy} onClick={() => onRun(failed)}>
            Retry failed
          </button>
        )}
        <button onClick={onClose}>{review ? "Cancel" : "Dismiss"}</button>
      </div>
      <ul className="rows">
        {items.map((item) => (
          <li key={item.actionId}>
            <KindIcon kind={item.kind} />
            <span>
              <b>{item.name}</b>
              <small>{item.message ?? kinds[item.kind].label}</small>
            </span>
            <span className="state">
              <Dot color={states[item.state].color} />
              {states[item.state].label}
            </span>
            {item.state === "excluded" ? null : item.command ? (
              <button aria-disabled={busy} onClick={() => onApprove(item)}>
                {review ? "Approve and resume" : "Approve and run"}
              </button>
            ) : (
              !review && (
                <button
                  aria-disabled={busy}
                  aria-label={`${item.state === "requested" ? "Open" : "Retry"} ${item.name}`}
                  onClick={() => onRun([item.actionId])}
                >
                  {item.state === "requested" ? "Open again" : "Retry"}
                </button>
              )
            )}
            {!["requested", "ready", "excluded"].includes(item.state) && (
              <button aria-label={`Edit ${item.name}`} onClick={() => onEdit(item)}>
                Edit
              </button>
            )}
            {item.command && (
              <dl>
                <dt>Program</dt>
                <dd>{item.command.program}</dd>
                <dt>Arguments</dt>
                <dd>
                  {item.command.args.length === 0 && "None"}
                  {item.command.args.map((arg, i) => (
                    <code key={i}>{arg}</code>
                  ))}
                </dd>
                <dt>Folder</dt>
                <dd>{item.command.folder}</dd>
              </dl>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
