import { type FormEvent, useState } from "react";
import { type Identity, type Manifest, type ProjectType, api, projectTypes, toAppError } from "./api";

export const typeLabel: Record<ProjectType, string> = {
  software: "Software",
  data: "Data analysis",
  writing: "Writing",
  research: "Research",
  coursework: "Coursework",
  design: "Design",
  other: "Something else",
};

/** What the user says the project is. It stands above any suggestion until they undo it. */
export function Correction({ types, onSave }: { types: ProjectType[]; onSave: (types: ProjectType[]) => void }) {
  const [draft, setDraft] = useState<ProjectType[] | null>(null);
  if (!draft)
    return (
      <div className="flex">
        {types.length > 0 && (
          <span>
            You said: <b>{types.map((type) => typeLabel[type]).join(", ")}</b>
          </span>
        )}
        <button onClick={() => setDraft(types)}>{types.length ? "Change" : "Set the type yourself"}</button>
        {types.length > 0 && <button onClick={() => onSave([])}>Use suggestions</button>}
      </div>
    );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave(draft);
        setDraft(null);
      }}
    >
      <fieldset className="checklist types">
        <legend>This project is</legend>
        {projectTypes.map((type) => (
          <label key={type}>
            <input
              type="checkbox"
              checked={draft.includes(type)}
              onChange={(e) => setDraft(e.target.checked ? [...draft, type] : draft.filter((t) => t !== type))}
            />
            {typeLabel[type]}
          </label>
        ))}
      </fieldset>
      <button className="primary" disabled={!draft.length}>
        Save type
      </button>
      <button type="button" onClick={() => setDraft(null)}>
        Cancel
      </button>
    </form>
  );
}

type Props = { projectId: number; root: string; identity: Identity; corrected: boolean };

/** Suggestions from file names, each with the files behind it. Mounted per folder list. */
export function ProjectIdentity({ projectId, root, identity, corrected }: Props) {
  const { types, components, manifests } = identity;
  const [chosen, setChosen] = useState(manifests);
  const [read, setRead] = useState<Manifest[] | null>(null);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState("");

  async function readManifests(event: FormEvent) {
    event.preventDefault();
    if (reading) return;
    setReading(true);
    setProblem("");
    try {
      setRead(await api.readManifests(projectId, root, chosen));
    } catch (error) {
      setProblem(toAppError(error).message);
    }
    setReading(false);
  }

  return (
    <div className="identity">
      <h3>{corrected ? "What the file names suggest" : "What this looks like"}</h3>
      {!types.length && <p>UnFold can’t tell from the file names. You can set the type yourself.</p>}
      <ul className="git-items" aria-label="Suggested types">
        {types.map((guess) => (
          <li key={guess.type}>
            <span>
              <b>{typeLabel[guess.type]}</b> {guess.likely ? "Likely" : "Possible"}
            </span>
            <small>
              {guess.reason}: {guess.evidence.join(", ")}
              {guess.total > guess.evidence.length && ` and ${guess.total - guess.evidence.length} more`}
            </small>
          </li>
        ))}
      </ul>
      {components.length > 0 && (
        <>
          <h3>Tools its files point to</h3>
          <ul className="git-items" aria-label="Tools">
            {components.map((part) => (
              <li key={part.path}>
                <span>
                  <b>{part.path || "Project folder"}</b>
                </span>
                <small>
                  {part.tools.map((tool) => (
                    <span key={tool.name} title={tool.evidence}>
                      {tool.name} <code>{tool.evidence.slice(part.path ? part.path.length + 1 : 0)}</code>
                    </span>
                  ))}
                </small>
              </li>
            ))}
          </ul>
        </>
      )}
      {manifests.length > 0 && !read && (
        <form onSubmit={readManifests}>
          <fieldset className="checklist types" disabled={reading}>
            <legend>Read declared dependencies</legend>
            <small>UnFold opens only the files you tick, once, and takes only the dependency names. Nothing runs.</small>
            {manifests.map((path) => (
              <label key={path}>
                <input
                  type="checkbox"
                  checked={chosen.includes(path)}
                  onChange={(e) => setChosen(e.target.checked ? [...chosen, path] : chosen.filter((p) => p !== path))}
                />
                <code>{path}</code>
              </label>
            ))}
          </fieldset>
          <button disabled={reading || !chosen.length}>{reading ? "Reading…" : "Read these files"}</button>
        </form>
      )}
      {problem && <p role="alert">{problem}</p>}
      {read && (
        <>
          <h3>Declared dependencies</h3>
          <small>Declared doesn’t mean installed or used.</small>
          <ul className="git-items" aria-label="Declared dependencies">
            {read.map((file) => (
              <li key={file.path}>
                <code>{file.path}</code>
                {file.problem ? (
                  <small>Not read. {file.problem}.</small>
                ) : (
                  <details>
                    <summary>
                      {[...file.tools, `${file.dependencies.length} declared`].join(" · ")}
                    </summary>
                    <p>{file.dependencies.join(", ") || "None."}</p>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
