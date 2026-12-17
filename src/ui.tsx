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
    <span className="state">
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

export function Time({ at }: { at: number }) {
  const date = new Date(at);
  return <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>;
}
