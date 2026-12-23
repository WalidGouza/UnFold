import type { ReactNode } from "react";
import { type Category, type Status, statuses } from "./api";

export const statusLabel: Record<Status, string> = {
  active: "Active",
  paused: "Paused",
  blocked: "Blocked",
  completed: "Completed",
};

export function Dot({ color }: { color: string }) {
  return <i style={{ background: color }} aria-hidden />;
}

export function StatusBadge({ status }: { status: Status }) {
  return (
    <span className="state" data-status={status}>
      <Dot color={`var(--${status})`} />
      {statusLabel[status]}
    </span>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label>
      {label}
      {children}
    </label>
  );
}

export function StatusField(props: { value: Status; onChange: (status: Status) => void }) {
  return (
    <Field label="Project status">
      <select value={props.value} onChange={(e) => props.onChange(e.target.value as Status)}>
        {statuses.map((status) => (
          <option key={status} value={status}>
            {statusLabel[status]}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function CategoryField(props: {
  categories: Category[];
  value: number | null;
  onChange: (categoryId: number | null) => void;
}) {
  return (
    <Field label="Category">
      <select
        value={props.value ?? ""}
        onChange={(e) => props.onChange(e.target.value ? Number(e.target.value) : null)}
      >
        <option value="">Uncategorized</option>
        {props.categories.map((category) => (
          <option key={category.id} value={category.id}>
            {category.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** `relative` reads "5m ago", "Yesterday"…, with the full date on hover. */
export function Time({ at, relative = false }: { at: number; relative?: boolean }) {
  const date = new Date(at);
  const full = date.toLocaleString();
  return (
    <time dateTime={date.toISOString()} title={relative ? full : undefined}>
      {relative ? ago(at) : full}
    </time>
  );
}

// shortcut: worked out when the page renders, so "Just now" can linger on an idle screen; add a timer if it matters.
function ago(at: number) {
  const minutes = Math.floor((Date.now() - at) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  if (minutes < 2880) return "Yesterday";
  if (minutes < 10080) return `${Math.floor(minutes / 1440)}d ago`;
  return new Date(at).toLocaleDateString();
}

export function size(bytes: number) {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte"];
  let n = bytes;
  let unit = 0;
  while (n >= 1000 && unit < units.length - 1) {
    n /= 1000;
    unit++;
  }
  return n.toLocaleString(undefined, { style: "unit", unit: units[unit], unitDisplay: "narrow", maximumFractionDigits: n < 10 ? 1 : 0 });
}
