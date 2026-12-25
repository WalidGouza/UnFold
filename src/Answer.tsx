import { useEffect, useRef, useState } from "react";
import { type Answered, type Gathered, type Piece, type Provider, type Scope, api, toAppError } from "./api";

export const kinds: Record<Piece["kind"], string> = {
  nextStep: "Next step",
  note: "Note",
  decision: "Decision",
  fact: "You said",
  status: "Status",
  changes: "Working folder",
  commit: "Commit",
  claim: "File",
  passage: "File",
};
const bases: Record<Answered["claims"][number]["basis"], string> = {
  said: "You said",
  observed: "Files or Git say",
  both: "You and files or Git say",
  interpretation: "Interpretation",
  recommendation: "Recommendation",
};
/** The model the user chose, and whether this project's files and facts may go to Groq. */
export type Writer = { provider: Provider; model: string; filesOnline: boolean };

const source = ({ kind, path, title, at }: Piece) =>
  [kinds[kind], path || title, at !== null && new Date(at).toLocaleDateString()].filter(Boolean).join(" · ");

type Props = {
  projectId: number;
  root: string;
  found: Gathered & { asked: string; scope: Scope };
  writer: Writer;
  disabled: boolean;
};

/** An answer from exactly the evidence on screen. Mounted per search and per model. */
export function Answer({ projectId, root, found, writer, disabled }: Props) {
  const [answer, setAnswer] = useState<Answered | null>(null);
  const [writing, setWriting] = useState(false);
  const [problem, setProblem] = useState("");
  /** Only the latest answer counts. */
  const run = useRef(0);
  const active = useRef(false);
  const groq = writer.provider === "groq";

  function stop() {
    run.current++;
    if (active.current) void api.stopRecap();
    active.current = false;
    setWriting(false);
  }
  useEffect(() => stop, []);

  async function write() {
    const mine = ++run.current;
    active.current = true;
    setWriting(true);
    setProblem("");
    setAnswer(null);
    try {
      const written = await api.answer(projectId, root, found.asked, found.scope, found.stamp, writer.provider);
      if (run.current !== mine) return;
      setAnswer(written);
    } catch (error) {
      if (run.current !== mine) return;
      const { kind, message } = toAppError(error);
      setProblem(kind === "cancelled" ? "The answer was stopped." : message);
    }
    active.current = false;
    setWriting(false);
  }

  return (
    <section className="answer" aria-label="Answer">
      {/* One button that changes, so it keeps the focus. */}
      <button
        type="button"
        disabled={disabled && !writing}
        onClick={() => {
          if (!writing) return void write();
          stop();
          setProblem("You stopped the answer.");
        }}
      >
        {writing ? "Stop" : answer ? "Answer again" : "Answer from this"}
      </button>
      <small>
        {groq
          ? `Sends your question and the results below to Groq, online.${writer.filesOnline ? "" : " Files, facts and uncommitted file names stay here, because you haven’t allowed them for this project."}`
          : `${writer.model} writes on this computer, from your question and the results below only.`}{" "}
        In development: installed versions of UnFold don’t show this yet.
      </small>
      {problem && <p role="alert">{problem}</p>}
      <div role="status">
        {writing
          ? groq
            ? "Groq is writing…"
            : "Writing on this computer…"
          : answer &&
            { yes: "Answer ready", partly: "What UnFold found answers only part of this", no: "What UnFold found doesn’t answer this" }[
              answer.complete
            ] + "."}
      </div>
      {answer && answer.unknown.length > 0 && (
        <small>Nothing it was given mentions {answer.unknown.map((name) => `“${name}”`).join(" or ")}.</small>
      )}
      {answer && answer.claims.length > 0 && (
        <ul className="git-items" aria-label="Answer sentences" tabIndex={0}>
          {answer.claims.map(({ basis, text, evidence }, i) => (
            <li key={i}>
              <small>
                <b>{bases[basis]}</b>
              </small>
              <p>{text}</p>
              <small>
                From:{" "}
                {found.evidence
                  .filter(({ key }) => evidence.includes(key))
                  .map(source)
                  .join("; ")}
              </small>
            </li>
          ))}
        </ul>
      )}
      {answer && (answer.withheld > 0 || answer.kept > 0) && (
        <small>
          {answer.withheld > 0 &&
            `${answer.withheld} ${answer.withheld === 1 ? "sentence was" : "sentences were"} left out, because nothing that was sent supports ${answer.withheld === 1 ? "it" : "them"}. `}
          {answer.kept > 0 && `${answer.kept} ${answer.kept === 1 ? "result wasn’t" : "results weren’t"} sent to Groq.`}
        </small>
      )}
      {answer && answer.claims.length > 0 && (
        <small>Written by {writer.model}. UnFold checked that the sources exist, not that they say this.</small>
      )}
    </section>
  );
}
