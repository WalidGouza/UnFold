import { type FormEvent, useEffect, useRef, useState } from "react";
import { Answer, type Writer, kinds } from "./Answer";
import { type Gathered, type Scope, api, toAppError } from "./api";
import { Field, Time } from "./ui";

type Props = {
  projectId: number;
  root: string;
  /** The approved ones. */
  files: string[];
  /** Another one means other approvals, facts or notes, so earlier results are dropped. */
  revision: string;
  /** Writes answers. Nothing while AI is off. */
  writer: Writer | null;
  disabled: boolean;
};

/** Stands for notes, facts and Git in the list of places. No file has an empty path. */
const RECORDS = "";

/** Finds what can answer a question, on this computer and without a model. */
export function EvidenceSearch({ projectId, root, files, revision, writer, disabled }: Props) {
  const [text, setText] = useState("");
  /** Places the user doesn't want to look in. */
  const [without, setWithout] = useState(() => new Set<string>());
  const [found, setFound] = useState<(Gathered & { asked: string; scope: Scope }) | null>(null);
  const [searching, setSearching] = useState(false);
  const [problem, setProblem] = useState("");
  /** Only the latest answer counts. */
  const run = useRef(0);
  const busy = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const chosen = files.filter((path) => !without.has(path));
  const records = !without.has(RECORDS);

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
      const scope = { records, files: chosen.length === files.length ? null : chosen };
      const answer = await api.findEvidence(projectId, root, text, scope);
      if (run.current !== mine) return;
      setFound({ ...answer, asked: text.trim(), scope });
    } catch (error) {
      if (run.current !== mine) return;
      const { kind, message } = toAppError(error);
      setProblem(kind === "cancelled" ? "The search stopped, because something else started to read this folder." : message);
      if (kind !== "cancelled") setFound(null);
    }
    busy.current = false;
    setSearching(false);
  }

  const place = (path: string, label: string) => (
    <label key={path} className="choice">
      <input
        type="checkbox"
        checked={!without.has(path)}
        onChange={(e) => {
          const next = new Set(without);
          if (e.target.checked) next.delete(path);
          else next.add(path);
          setWithout(next);
        }}
      />
      <span>{label}</span>
    </label>
  );

  return (
    <div className="passages" role="search" aria-label="This project">
      <form onSubmit={search}>
        <Field label="Search this project">
          <input
            ref={input}
            type="search"
            required
            maxLength={500}
            placeholder="Where did I stop?"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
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
          <button key="search" disabled={disabled || !text.trim() || !(records || chosen.length)}>
            Search
          </button>
        )}
      </form>
      <small>
        Looks in your notes, facts and Git, and in the parts of files you approved. No model reads them. The searchable
        text of files stays in memory until UnFold closes.
      </small>
      {files.length > 0 && (
        <details>
          <summary>
            Where to look ({chosen.length + Number(records)} of {files.length + 1})
          </summary>
          <div className="checklist">
            {place(RECORDS, "Notes, facts and Git")}
            {files.map((path) => place(path, path))}
          </div>
        </details>
      )}
      {problem && <p role="alert">{problem}</p>}
      <div role="status">
        {searching
          ? "Searching…"
          : found && (
              <small>
                {found.evidence.length ? `Best matches for “${found.asked}”` : `Nothing found for “${found.asked}”`}
                {found.files > 0 &&
                  `, also in ${found.passages.toLocaleString()} ${found.passages === 1 ? "passage" : "passages"} of ${found.files} ${found.files === 1 ? "file" : "files"}`}
                {" · "}Checked <Time at={found.checkedAt} />
              </small>
            )}
      </div>
      {found && found.gaps.length > 0 && (
        <ul className="gaps" aria-label="Not available">
          {found.gaps.map((gap) => (
            <li key={gap}>
              <small>{gap}</small>
            </li>
          ))}
        </ul>
      )}
      {found && found.evidence.length > 0 && (
        <>
          {/* Not for normal use before its quality was measured. */}
          {import.meta.env.DEV && writer && (
            <Answer
              key={JSON.stringify([found.stamp, found.checkedAt, writer])}
              projectId={projectId}
              root={root}
              found={found}
              writer={writer}
              disabled={disabled || searching}
            />
          )}
          <ul className="git-items" aria-label="Evidence found" tabIndex={0}>
            {found.evidence.map((piece) => (
              <li key={piece.key}>
                <small>
                  <b>{kinds[piece.kind]}</b>
                  {piece.path && (
                    <>
                      {" "}
                      <code>{piece.path}</code>
                    </>
                  )}
                  {[piece.title, piece.place].filter(Boolean).map((part) => ` · ${part}`)}
                  {piece.at !== null && (
                    <>
                      {" · "}
                      <Time at={piece.at} />
                    </>
                  )}
                  {piece.past && piece.kind !== "commit" && " · From an earlier checkpoint"}
                </small>
                <p>
                  {piece.text
                    ? piece.text.split(/\u0001(.*?)\u0002/s).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))
                    : "Left blank"}
                </p>
                <small>{piece.why}.</small>
              </li>
            ))}
          </ul>
          <small>
            {found.used.toLocaleString()} of at most {found.limit.toLocaleString()} characters
            {found.omitted > 0 && `. ${found.omitted.toLocaleString()} more ${found.omitted === 1 ? "match" : "matches"} didn’t fit`}.
          </small>
        </>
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
