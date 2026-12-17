import type { ReactNode } from "react";
import { type Category, type Status, statuses } from "./api";
import logo from "./logo.svg";

export function Logo() {
  return (
    <span className="logo">
      <img src={logo} alt="" />
      <span>nFold</span>
    </span>
  );
}

export const statusLabel: Record<Status, string> = {
  active: "Active",
  paused: "Paused",
  blocked: "Blocked",
  completed: "Completed",
};

export function Dot({ color }: { color: string }) {
  return <span className="dot" style={{ background: color }} aria-hidden />;
}

export function StatusBadge({ status }: { status: Status }) {
  return (
    <span className="status">
      <Dot color={`var(--${status})`} />
      {statusLabel[status]}
    </span>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>
        {label} {hint && <small>{hint}</small>}
      </span>
      {children}
    </label>
  );
}

export function StatusField(props: { label: string; value: Status; onChange: (status: Status) => void }) {
  return (
    <Field label={props.label}>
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

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

export function timeAgo(timestamp: number, now = Date.now()) {
  const age = now - timestamp;
  if (age < minute) return "Just now";
  if (age < hour) return `${Math.floor(age / minute)}m ago`;
  if (age < day) return `${Math.floor(age / hour)}h ago`;
  if (age < 2 * day) return "Yesterday";
  if (age < 30 * day) return `${Math.floor(age / day)}d ago`;
  return new Date(timestamp).toLocaleDateString("en", { dateStyle: "medium" });
}

export function Time({ at }: { at: number }) {
  const date = new Date(at);
  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString()}>
      {timeAgo(at)}
    </time>
  );
}
