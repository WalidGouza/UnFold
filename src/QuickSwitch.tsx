import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Hit, api, toAppError } from "./api";
import { Time } from "./ui";

const sources: Record<Hit["kind"], string> = {
  project: "Project",
  nextStep: "Next step",
  note: "Note",
  decision: "Decision",
  resource: "Resource",
  profile: "Launch profile",
};

type Props = {
  /** Shows the result where it was found. Opens nothing. */
  onOpen: (hit: Hit) => void;
  onResume: (hit: Hit) => void;
  /** Archived projects come back only through Restore. */
  onRestore: (hit: Hit) => void;
  onClose: () => void;
};

/** Ctrl+Shift+K: finds any project by what was saved in UnFold. */
export function QuickSwitch({ onOpen, onResume, onRestore, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const previous = useRef(document.activeElement as HTMLElement | null);
  const [text, setText] = useState("");
  const [archived, setArchived] = useState(false);
  const [found, setFound] = useState<{ hits: Hit[]; error?: string }>({ hits: [] });
  const [active, setActive] = useState(0);

  useEffect(() => {
    dialog.current!.showModal();
  }, []);

  // Only the latest answer counts, whatever order they arrive in.
  useEffect(() => {
    let current = true;
    api.search(text, archived).then(
      (hits) => current && (setFound({ hits }), setActive(0)),
      (error) => current && setFound({ hits: [], error: toAppError(error).message }),
    );
    return () => {
      current = false;
    };
  }, [text, archived]);

  const { hits, error } = found;
  const hit = hits[active] as Hit | undefined;

  function close() {
    onClose();
    previous.current?.focus();
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (move && hits.length) {
      event.preventDefault();
      setActive((active + move + hits.length) % hits.length);
    } else if (event.key === "Enter" && hit) {
      event.preventDefault();
      if (!event.ctrlKey) onOpen(hit);
      else if (!hit.archived) onResume(hit);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="switcher"
      aria-label="Quick Switch"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        close();
      }}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <label className="search">
        <Search />
        <input
          role="combobox"
          aria-label="Search everything"
          aria-expanded={hits.length > 0}
          aria-controls="switch-results"
          aria-activedescendant={hit ? `hit-${active}` : undefined}
          aria-autocomplete="list"
          placeholder="Search projects, notes, resources and profiles"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
      </label>
      <div className="tools" role="group" aria-label="Where to search">
        {[false, true].map((scope) => (
          <button
            key={String(scope)}
            className={archived === scope ? "on" : ""}
            aria-pressed={archived === scope}
            onClick={() => setArchived(scope)}
          >
            {scope ? "Archive" : "Projects"}
          </button>
        ))}
      </div>

      <ul id="switch-results" role="listbox" aria-label="Results">
        {hits.map((hit, index) => (
          <li
            key={`${hit.kind}-${hit.projectId}-${hit.sourceId}`}
            id={`hit-${index}`}
            role="option"
            aria-selected={index === active}
            // Keeps focus in the search box, so typing goes on.
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={() => setActive(index)}
            onClick={() => onOpen(hit)}
          >
            <b>{hit.projectName}</b>
            <small>
              {sources[hit.kind]}
              {hit.at !== null && (
                <>
                  {" · "}
                  <Time at={hit.at} />
                </>
              )}
            </small>
            {hit.kind !== "project" && <Snippet text={hit.text} needle={text} />}
          </li>
        ))}
      </ul>
      {error ? (
        <div role="alert">{error}</div>
      ) : (
        <p role="status">
          {!text.trim()
            ? "Search names, next steps, notes, resources and launch profiles."
            : hits.length
              ? `${hits.length === 1 ? "1 result" : `${hits.length} results`}${archived ? " in the archive" : ""}`
              : `No matches${archived ? " in the archive" : ""}.`}
        </p>
      )}

      <div className="line">
        <small>{hit?.archived ? "Enter opens it. Restore it to launch." : "Enter opens it. Ctrl+Enter resumes."}</small>
        {hit && (
          <>
            <button onClick={() => onOpen(hit)}>Open</button>
            {hit.archived ? (
              <button className="primary" onClick={() => onRestore(hit)}>
                Restore {hit.projectName}
              </button>
            ) : (
              <button className="primary" onClick={() => onResume(hit)}>
                Resume {hit.projectName}
              </button>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}

/** The matched words with a little of what surrounds them. */
function Snippet({ text, needle }: { text: string; needle: string }) {
  const flat = text.replace(/\s+/g, " ");
  const word = needle.trim();
  const at = flat.toLowerCase().indexOf(word.toLowerCase());
  if (at < 0) return <span className="snippet">{flat}</span>;
  const start = Math.max(0, at - 40);
  return (
    <span className="snippet">
      {start > 0 && "…"}
      {flat.slice(start, at)}
      <mark>{flat.slice(at, at + word.length)}</mark>
      {flat.slice(at + word.length)}
    </span>
  );
}
