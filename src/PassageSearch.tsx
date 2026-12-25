import { type FormEvent, useEffect, useRef, useState } from "react";
import { type PassagesFound, api, toAppError } from "./api";
import { Field, Time } from "./ui";

type Props = {
  projectId: number;
  root: string;
  /** Another one means other approvals or other text, so earlier results are dropped. */
  revision: number;
  disabled: boolean;
};

/** Finds words in the approved parts of the files, on this computer and without a model. */
export function PassageSearch({ projectId, root, revision, disabled }: Props) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<(PassagesFound & { asked: string }) | null>(null);
  const [searching, setSearching] = useState(false);
  const [problem, setProblem] = useState("");
  /** Only the latest answer counts. */
  const run = useRef(0);
  const busy = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  function stop() {
    run.current++;
    if (busy.current) void api.stopListing();
    busy.current = false;
    setSearching(false);
  }
  useEffect(() => {
    setFound(null);
    setProblem("");
    return stop;
  }, [projectId, root, revision]);

  async function search(event: FormEvent) {
    event.preventDefault();
    if (disabled || busy.current) return;
    const mine = ++run.current;
    busy.current = true;
    setSearching(true);
    setProblem("");
    try {
      const answer = await api.searchPassages(projectId, root, text);
      if (run.current !== mine) return;
      setFound({ ...answer, asked: text.trim() });
    } catch (error) {
      if (run.current !== mine) return;
      const { kind, message } = toAppError(error);
      setProblem(kind === "cancelled" ? "The search stopped, because something else started to read this folder." : message);
      if (kind !== "cancelled") setFound(null);
    }
    busy.current = false;
    setSearching(false);
  }

  return (
    <div className="passages" role="search" aria-label="Approved files">
      <form onSubmit={search}>
        <Field label="Search what you approved">
          <input ref={input} type="search" required maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        {searching ? (
          <button
            key="stop"
            type="button"
            onClick={() => {
              stop();
              setProblem("You stopped the search.");
              input.current!.focus();
            }}
          >
            Stop
          </button>
        ) : (
          <button key="search" disabled={disabled || !text.trim()}>
            Search
          </button>
        )}
      </form>
      <small>
        Finds words, not meanings, and only in the parts you approved. The searchable text stays in memory until UnFold
        closes.
      </small>
      {problem && <p role="alert">{problem}</p>}
      <div role="status">
        {searching
          ? "Searching…"
          : found && (
              <small>
                {found.hits.length ? `Best matches for “${found.asked}”` : `Nothing found for “${found.asked}”`} in{" "}
                {found.passages.toLocaleString()} {found.passages === 1 ? "passage" : "passages"} of {found.files} of{" "}
                {found.files + found.skipped.length} files · Checked <Time at={found.checkedAt} />
              </small>
            )}
      </div>
      {found && found.hits.length > 0 && (
        <ul className="git-items" aria-label="Passages found" tabIndex={0}>
          {found.hits.map((hit) => (
            <li key={hit.id}>
              <code>{hit.path}</code>
              <small>
                {hit.title && `${hit.title} · `}
                {hit.place}
              </small>
              <p>{hit.text.split(/\u0001(.*?)\u0002/s).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}</p>
            </li>
          ))}
        </ul>
      )}
      {found && found.skipped.length > 0 && (
        <>
          <small>Not searched. Refresh, or review these files again:</small>
          <ul className="git-items" aria-label="Files not searched" tabIndex={0}>
            {found.skipped.map(({ path, why }) => (
              <li key={path}>
                <code>{path}</code>
                <small>{why}.</small>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
