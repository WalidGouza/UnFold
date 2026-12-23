import { type FormEvent, useEffect, useRef, useState } from "react";
import { type Level, type Source, type SourceDocument, api, toAppError } from "./api";
import { factLabel } from "./ProjectMemory";
import { Field, size } from "./ui";

const levels: { id: Level; name: string; reads: string; most: string }[] = [
  { id: "quick", name: "Quick", reads: "Readme and package files.", most: "Up to 1 MB a file and 20,000 characters in all." },
  {
    id: "standard",
    name: "Standard",
    reads: "Also documents, where programs start, and files changed recently.",
    most: "Up to 10 MB a file and 60,000 characters in all.",
  },
  {
    id: "deep",
    name: "Deep",
    reads: "Also lets you tick larger files, and shows what changed in ticked files since the last commit.",
    most: "Up to 50 MB a file and 200,000 characters in all.",
  },
];
const rank = (level: Level) => levels.findIndex(({ id }) => id === level);
const MOST_FILES = 50;
const SHOWN = 100;

type Props = { projectId: number; root: string; sources: Source[]; onRemembered: () => void };

/**
 * The user ticks files, then reviews exactly what was taken from them. The excerpts live here only.
 * Mounted per list.
 */
export function Excerpts({ projectId, root, sources, onRemembered }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [level, setLevel] = useState<Level>("standard");
  /** Only what the user ticked or unticked. The level decides the rest. */
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState("");
  const [documents, setDocuments] = useState<SourceDocument[] | null>(null);
  /** Excerpts the user left out, as `file:excerpt`. */
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const [remembering, setRemembering] = useState(false);
  /** Stopping makes an answer stale. */
  const run = useRef(0);

  useEffect(() => () => void run.current++, []);

  const { reads, most } = levels[rank(level)];
  const allowed = (source: Source) => source.readable && rank(source.needs) <= rank(level);
  const suggested = (source: Source) => source.level !== null && rank(source.level) <= rank(level);
  const ticked = sources.filter((source) => allowed(source) && (choices[source.path] ?? suggested(source)));
  const words = search.trim().toLowerCase();
  const others = sources.filter((source) => !suggested(source) && source.path.toLowerCase().includes(words));

  async function preview(event: FormEvent) {
    event.preventDefault();
    if (reading) return;
    const mine = ++run.current;
    setReading(true);
    setProblem("");
    try {
      const found = await api.previewSources(projectId, root, ticked.map(({ path }) => path), level);
      if (run.current !== mine) return;
      setDocuments(found);
      setLeftOut([]);
    } catch (error) {
      if (run.current !== mine) return;
      setProblem(toAppError(error).message);
    }
    setReading(false);
    heading.current?.focus();
  }

  function stop() {
    run.current++;
    setReading(false);
    void api.stopListing();
    heading.current?.focus();
  }

  const row = (source: Source) => (
    <li key={source.path}>
      <label>
        <input
          type="checkbox"
          disabled={!allowed(source)}
          checked={ticked.includes(source)}
          onChange={(e) => setChoices({ ...choices, [source.path]: e.target.checked })}
        />
        <code>{source.path}</code>
      </label>
      <small>
        {size(source.size)} · {source.readable && !allowed(source) ? "Too large for this level" : source.why}
      </small>
    </li>
  );

  if (documents) {
    const parts = documents.flatMap((file, f) => file.excerpts.map((part, p) => ({ key: `${f}:${p}`, part })));
    const kept = parts.filter(({ key }) => !leftOut.includes(key));
    const hidden = documents.reduce((sum, file) => sum + file.hidden, 0);
    const files = documents.flatMap(({ path, fingerprint, excerpts, claims }, f) => {
      const places = excerpts.filter((_, p) => !leftOut.includes(`${f}:${p}`)).map(({ place }) => place);
      const says = claims.filter(({ place }) => places.includes(place));
      return places.length ? [{ path, fingerprint, places, says }] : [];
    });
    const facts = files.flatMap(({ path, says }) => says.map((claim) => ({ ...claim, path })));

    async function remember() {
      const mine = run.current;
      setRemembering(true);
      setProblem("");
      try {
        const approved = files.map(({ path, fingerprint, places }) => ({ path, fingerprint, places }));
        // The level can't change here, so it is still the one of the preview.
        await api.rememberAnalysis(projectId, root, level, approved);
        if (run.current === mine) onRemembered();
      } catch (error) {
        if (run.current === mine) setProblem(toAppError(error).message);
      }
      setRemembering(false);
    }

    const secrets = !hidden
      ? "No likely secrets were found"
      : hidden === 1
        ? "1 likely secret was hidden"
        : `${hidden} likely secrets were hidden`;
    return (
      <div className="excerpts">
        <h3 ref={heading} tabIndex={-1}>
          Review what UnFold took
        </h3>
        <p>
          Read this before you use it. {secrets}, but some can be missed. Untick anything you don’t want used.
        </p>
        {documents.map((file, f) => (
          <div className="file" role="group" key={file.path} aria-label={file.path}>
            <h4>
              <code>{file.path}</code>
            </h4>
            {file.problem && <small>Not used. {file.problem}.</small>}
            {file.excerpts.map((part, p) => {
              const key = `${f}:${p}`;
              const out = leftOut.includes(key);
              return (
                <div key={key} className={out ? "out" : undefined}>
                  <label>
                    <input
                      type="checkbox"
                      checked={!out}
                      onChange={() => setLeftOut(out ? leftOut.filter((k) => k !== key) : [...leftOut, key])}
                    />
                    {part.place}
                    {part.cut && <small>Cut here, the file has more</small>}
                  </label>
                  <pre tabIndex={0} aria-label={`${file.path}, ${part.place}`}>
                    {part.text}
                  </pre>
                </div>
              );
            })}
            {!file.problem && file.omitted > 0 && (
              <small>{file.omitted.toLocaleString()} more parts of this file aren’t shown, because of the limits.</small>
            )}
          </div>
        ))}
        <p role="status">
          {kept.length.toLocaleString()} of {parts.length.toLocaleString()} excerpts kept ·{" "}
          {kept.reduce((sum, { part }) => sum + part.text.length, 0).toLocaleString()} characters
        </p>
        <h3>What UnFold can remember</h3>
        {facts.length > 0 ? (
          <ul className="facts" aria-label="Facts to remember">
            {facts.map((fact) => (
              <li key={`${fact.path}:${fact.kind}`}>
                <small>{factLabel(fact)}</small>
                <p>{fact.text}</p>
                <small>
                  From <code>{fact.path}</code>, {fact.place}
                </small>
              </li>
            ))}
          </ul>
        ) : (
          <p>These excerpts have no description or dependencies to take facts from.</p>
        )}
        <small>
          Remembering keeps these facts, the names, sizes and dates of the files, and where the excerpts are. It also keeps
          the names of the other readable files, to tell you about new ones. It never keeps the excerpts, and it
          replaces what was remembered from files before. From then on, opening this panel checks if those files
          changed, and Refresh reads the changed ones again. Catch me up can open the kept excerpts again to show
          them. Only if you generate a recap do the ones you tick go to the model chosen in
          Settings. If that is Groq, online, UnFold asks you for this project first. You can forget
          all of it at any time.
        </small>
        {problem && <p role="alert">{problem}</p>}
        <div className="flex">
          <button className="primary" disabled={remembering || !files.length} onClick={remember}>
            {remembering ? "Remembering…" : "Remember this"}
          </button>
          <button
            disabled={remembering}
            onClick={() => {
              setProblem("");
              setDocuments(null);
            }}
          >
            Choose other files
          </button>
        </div>
      </div>
    );
  }

  return (
    <form className="excerpts" onSubmit={preview}>
      <h3 ref={heading} tabIndex={-1}>
        Read parts of files
      </h3>
      <small>
        UnFold opens only the files you tick, takes short excerpts and shows them to you. Nothing in them runs, and
        nothing leaves this computer.
      </small>
      <fieldset className="choices" disabled={reading}>
        <legend>How much to read</legend>
        {levels.map(({ id, name }) => (
          <label key={id}>
            <input type="radio" name="level" checked={level === id} onChange={() => setLevel(id)} />
            {name}
          </label>
        ))}
      </fieldset>
      <small>
        {reads} {most}
      </small>
      <fieldset className="files" disabled={reading}>
        <legend>Suggested files</legend>
        <ul className="git-items">
          {sources.filter(suggested).map(row)}
          {!sources.some(suggested) && <li>None at this level. You can pick files below.</li>}
        </ul>
        <details>
          <summary>Other files</summary>
          <Field label="Find a file">
            <input value={search} onChange={(e) => setSearch(e.target.value)} />
          </Field>
          <ul className="git-items" aria-label="Other files">
            {others.slice(0, SHOWN).map(row)}
            {!others.length && <li>Nothing here.</li>}
          </ul>
          {others.length > SHOWN && (
            <small>{(others.length - SHOWN).toLocaleString()} more. Type part of a name to find them.</small>
          )}
        </details>
      </fieldset>
      {problem && <p role="alert">{problem}</p>}
      <div className="flex">
        {reading ? (
          <button key="stop" type="button" onClick={stop}>
            Stop
          </button>
        ) : (
          <button key="read" disabled={!ticked.length || ticked.length > MOST_FILES}>
            Preview excerpts
          </button>
        )}
        <small role="status">
          {reading
            ? "Reading…"
            : ticked.length > MOST_FILES
              ? `${ticked.length} files ticked. Tick at most ${MOST_FILES}.`
              : `${ticked.length} ${ticked.length === 1 ? "file" : "files"} ticked · ${size(ticked.reduce((sum, s) => sum + s.size, 0))}`}
        </small>
      </div>
    </form>
  );
}
