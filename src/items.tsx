import { AppWindow, FileText, Folder, Globe, SquareChevronRight, Terminal } from "lucide-react";
import { type ReactNode, useState } from "react";
import { type Item, type Kind, api, toAppError } from "./api";
import { Field } from "./ui";

// What resources and profile actions share: how they look, and the form that describes one.

export const kinds = {
  file: { label: "File", Icon: FileText },
  folder: { label: "Folder", Icon: Folder },
  app: { label: "Application", Icon: AppWindow },
  link: { label: "Link", Icon: Globe },
  terminal: { label: "Terminal", Icon: Terminal },
  command: { label: "Command", Icon: SquareChevronRight },
} satisfies Record<Kind, unknown>;

export const resourceKinds: Kind[] = ["file", "folder", "app", "link"];

export function KindIcon({ kind }: { kind: Kind }) {
  const { Icon } = kinds[kind];
  return <Icon aria-hidden />;
}

const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
const programName = (path: string) => fileName(path).replace(/\.exe$/i, "");

/** One line about what the item opens. */
export function summary({ kind, target, app, args }: Item) {
  if (kind === "terminal" || (target === "." && !app)) return "Project folder";
  if (!target) return "Nothing chosen yet";
  if (kind === "command") return [target, ...args].join(" ");
  const what = target === "." ? "Project folder" : target;
  return app ? `${what} · in ${programName(app)}` : what;
}

function suggestedName({ kind, target }: Item) {
  if (kind === "terminal") return "Terminal";
  if (target === ".") return "Project folder";
  if (kind === "link") return target.replace(/^https?:\/\//i, "").split("/")[0];
  return kind === "file" ? fileName(target) : programName(target);
}

export function blankItem(kind: Kind): Item {
  const item = { name: "", kind, target: kind === "folder" ? "." : "", app: null, args: [], folder: "." };
  return { ...item, name: suggestedName(item) };
}

export const isComplete = (item: Item) => Boolean(item.name.trim() && (item.target || item.kind === "terminal"));

type PathFieldProps = {
  label: string;
  value: string;
  placeholder?: string;
  required?: boolean;
  pick: () => Promise<string | null>;
  onChange: (path: string) => void;
};

export function PathField({ label, value, placeholder, required, pick, onChange }: PathFieldProps) {
  const [error, setError] = useState("");

  async function browse() {
    setError("");
    try {
      const path = await pick();
      if (path) onChange(path);
    } catch (error) {
      setError(toAppError(error).message);
    }
  }

  return (
    <>
      <div className="path">
        <Field label={label}>
          <input
            required={required}
            placeholder={placeholder}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        </Field>
        <button type="button" aria-label={`Browse: ${label}`} onClick={browse}>
          Browse
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
    </>
  );
}

type ItemFieldsProps = {
  item: Item;
  /** The project folder, where the pickers start. */
  root: string;
  onChange: (item: Item) => void;
  /** The kind selector, which differs between resources and actions. */
  children: ReactNode;
};

export function ItemFields({ item, root, onChange, children }: ItemFieldsProps) {
  const { kind, target } = item;
  const change = (part: Partial<Item>) => onChange({ ...item, ...part });

  // The name follows the target until the user writes their own.
  function retarget(target: string) {
    const suggested = !item.name || item.name === suggestedName(item);
    change({ target, name: suggested ? suggestedName({ ...item, target }) : item.name });
  }

  const pickTarget = {
    file: () => api.pickFile(root),
    folder: () => api.pickFolder(root),
    app: api.pickProgram,
    command: api.pickProgram,
  };
  return (
    <>
      {children}
      {kind === "link" && (
        <Field label="Web address">
          <input required placeholder="https://" value={target} onChange={(e) => retarget(e.target.value)} />
        </Field>
      )}
      {kind !== "link" && kind !== "terminal" && (
        <PathField
          key={kind}
          label={kind === "command" ? "Program" : kinds[kind].label}
          required
          value={target}
          pick={pickTarget[kind]}
          onChange={retarget}
        />
      )}
      {(kind === "file" || kind === "folder") && (
        <PathField
          label="Open with (optional)"
          placeholder={kind === "file" ? "The app Windows uses" : "File Explorer"}
          value={item.app ?? ""}
          pick={api.pickProgram}
          onChange={(app) => change({ app: app || null })}
        />
      )}
      {kind === "command" && (
        <>
          <Field label="Arguments, one per line">
            <textarea
              rows={3}
              spellCheck={false}
              value={item.args.join("\n")}
              onChange={(e) => change({ args: e.target.value ? e.target.value.split("\n") : [] })}
            />
          </Field>
          <PathField
            label="Run in folder"
            required
            value={item.folder}
            pick={() => api.pickFolder(root)}
            onChange={(folder) => change({ folder })}
          />
          <small>
            UnFold shows you the exact command before it first runs, and again whenever it changes. Don’t put passwords
            or keys here.
          </small>
        </>
      )}
      <Field label="Name">
        <input required value={item.name} onChange={(e) => change({ name: e.target.value })} />
      </Field>
    </>
  );
}
