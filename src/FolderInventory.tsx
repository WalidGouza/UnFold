import { File, Folder, FolderSearch, Link2, X } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Excerpts } from "./Excerpts";
import { ProjectMemory } from "./ProjectMemory";
import { Correction, ProjectIdentity } from "./ProjectType";
import { type Inventory, type ProjectType, api, toAppError } from "./api";
import { Field, Time, size } from "./ui";

const icons = { file: File, folder: Folder, link: Link2 };
const PAGE = 200;

type Props = {
  projectId: number;
  root: string;
  /** The user's correction, which needs no list. */
  types: ProjectType[];
  onTypes: (types: ProjectType[]) => void;
  onOverview: () => void;
  onClose: () => void;
};

/**
 * Asks before the folder is read, then shows what was found and why. The list lives here only,
 * so closing forgets it. Mounted per project and folder.
 */
export function FolderInventory({ projectId, root, types, onTypes, onOverview, onClose }: Props) {
  const panel = useRef<HTMLElement>(null);
  const [scope, setScope] = useState("");
  const [count, setCount] = useState<number | null>(null);
  const [inventory, setInventory] = useState<Inventory | null>(null);
  /** Starts the suggestions afresh with each list. */
  const [lists, setLists] = useState(0);
  const [remembered, setRemembered] = useState(0);
  const [problem, setProblem] = useState("");
  const [included, setIncluded] = useState(true);
  const [shown, setShown] = useState(PAGE);
  /** Stopping, closing or a newer run makes an answer stale. */
  const run = useRef(0);
  const running = count !== null;

  useEffect(() => {
    panel.current!.focus({ preventScroll: true });
    panel.current!.scrollIntoView?.({ block: "nearest" });
    return () => {
      if (run.current++) void api.stopListing();
    };
  }, []);

  async function list(event: FormEvent) {
    event.preventDefault();
    if (running) return;
    const mine = ++run.current;
    setCount(0);
    setProblem("");
    try {
      const found = await api.listFolder(projectId, root, scope, (n) => run.current === mine && setCount(n));
      if (run.current !== mine) return;
      setInventory(found);
      setLists(mine);
      setIncluded(true);
      setShown(PAGE);
    } catch (error) {
      if (run.current !== mine) return;
      setProblem(toAppError(error).message);
    }
    setCount(null);
    panel.current!.focus({ preventScroll: true });
  }

  function stop() {
    run.current++;
    setCount(null);
    void api.stopListing();
    panel.current!.focus({ preventScroll: true });
  }

  const entries = inventory?.entries.filter((entry) => entry.included === included) ?? [];
  const kept = inventory?.entries.filter((entry) => entry.included).length ?? 0;
  const folders = inventory?.entries.filter((entry) => entry.included && entry.kind === "folder") ?? [];
  return (
    <section
      className="inventory"
      ref={panel}
      aria-label="Understand this project"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="line">
        <h2>
          <FolderSearch aria-hidden />
          Understand this project
        </h2>
        <button onClick={onClose} aria-label="Close folder list">
          <X />
        </button>
      </div>

      <Correction types={types} onSave={onTypes} />
      <ProjectMemory projectId={projectId} root={root} revision={remembered} onOverview={onOverview} />

      {!inventory && (
        <>
          <p>
            UnFold can list what is in <code>{root}</code>. It starts only when you say so.
          </p>
          <dl>
            <dt>Reads</dt>
            <dd>
              Names, sizes and dates. The only files it opens are .gitignore and .unfoldignore, to follow your rules.
            </dd>
            <dt>Skips</dt>
            <dd>
              Git’s own data, environment files, keys and other likely secrets, always. Dependencies, caches and build
              output, unless your rules keep them. Links are never followed.
            </dd>
            <dt>Limits</dt>
            <dd>10,000 entries and 20 levels.</dd>
            <dt>Keeps</dt>
            <dd>Nothing. The list is sent nowhere and is gone when you close it.</dd>
          </dl>
        </>
      )}

      <form className="flex" onSubmit={list}>
        <Field label="Only this folder (optional)">
          <input
            value={scope}
            disabled={running}
            list="inventory-folders"
            placeholder="docs/drafts"
            onChange={(e) => setScope(e.target.value)}
          />
        </Field>
        <datalist id="inventory-folders">
          {folders.slice(0, PAGE).map(({ path }) => (
            <option key={path} value={path} />
          ))}
        </datalist>
        {running ? (
          <button key="stop" type="button" onClick={stop}>
            Stop
          </button>
        ) : (
          <>
            <button key="list" className={inventory ? undefined : "primary"}>
              {inventory ? "List again" : "List the folder"}
            </button>
            {!inventory && (
              <button type="button" onClick={onClose}>
                Not now
              </button>
            )}
          </>
        )}
      </form>
      <div role="status">{running && `Listing… ${count.toLocaleString()} entries so far`}</div>
      {problem && <p role="alert">{problem}</p>}

      {inventory && !running && (
        <>
          {inventory.partial.length > 0 ? (
            <p role="alert">
              <b>This list is partial.</b> {inventory.partial.join(" ")} You can list one folder at a time.
            </p>
          ) : (
            <small>Everything your rules and UnFold’s allow is listed.</small>
          )}
          <ProjectIdentity
            key={lists}
            projectId={projectId}
            root={root}
            identity={inventory.identity}
            corrected={types.length > 0}
          />
          {inventory.sources.length > 0 && (
            <Excerpts key={`read-${lists}`} projectId={projectId} root={root} sources={inventory.sources} onRemembered={() => setRemembered((n) => n + 1)} />
          )}
          <div className="flex" role="group" aria-label="Entries shown">
            {[true, false].map((value) => (
              <button
                key={String(value)}
                aria-pressed={included === value}
                onClick={() => {
                  setIncluded(value);
                  setShown(PAGE);
                }}
              >
                {value ? "Included" : "Skipped"} ·{" "}
                {(value ? kept : inventory.entries.length - kept).toLocaleString()}
              </button>
            ))}
          </div>
          {!included && <small>Skipped folders weren’t opened, so what they hold isn’t counted.</small>}
          <ul className="git-items" aria-label={included ? "Included" : "Skipped"} tabIndex={0}>
            {entries.slice(0, shown).map((entry) => {
              const Icon = icons[entry.kind];
              return (
                <li key={entry.path}>
                  <span>
                    <Icon role="img" aria-label={entry.kind} />
                    <code>{entry.path}</code>
                  </span>
                  <small>
                    {entry.size !== null && <>{size(entry.size)} · </>}
                    <Time at={entry.modified} /> · {entry.reason}
                  </small>
                </li>
              );
            })}
            {!entries.length && <li>Nothing here.</li>}
          </ul>
          {entries.length > shown && (
            <button onClick={() => setShown(shown + PAGE)}>
              Show more · {(entries.length - shown).toLocaleString()} left
            </button>
          )}
        </>
      )}
    </section>
  );
}
