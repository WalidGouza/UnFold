import { MessageCircleQuestion } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { type Answered, type Gathered, type Piece, type Provider, api, toAppError } from "./api";
import { FoundList, kinds } from "./EvidenceSearch";
import { Field, Time } from "./ui";

const bases: Record<Answered["claims"][number]["basis"], string> = {
  said: "You said",
  observed: "Files or Git say",
  both: "You and files or Git say",
  interpretation: "Interpretation",
  recommendation: "Recommendation",
};
const completeness: Record<Answered["complete"], string> = {
  yes: "Answer ready, checked against its sources.",
  partly: "What UnFold found answers only part of this.",
  no: "What UnFold found doesn’t answer this.",
};
const suggestions = [
  "Where did I stop?",
  "What changed since then?",
  "What should I do next?",
  "What did I decide, and why?",
  "What is this project for?",
];
const MAX_QUESTION = 500;
const MAX_QUOTE = 300;

/** The model the user chose, and whether this project's files and facts may go to Groq. */
export type Writer = { provider: Provider; model: string; filesOnline: boolean };
/** A passage of the Overview to ask about. Without a file, the user said it. */
export type About = { text: string; path: string };

type Turn = {
  id: number;
  asked: string;
  /** Files are limited to this one. */
  from: string;
  model: string;
  /** `review` waits for a yes before anything goes online. */
  state: "searching" | "review" | "writing" | "done" | "stopped" | "failed";
  found?: Gathered;
  draft: string[];
  answer?: Answered;
  problem?: string;
};

type Props = {
  projectId: number;
  root: string;
  /** False while another view is in front. The chat stays until the project closes. */
  shown: boolean;
  analysis: boolean;
  /** Nothing while AI is off. */
  writer: Writer | null;
  about: About | null;
  onAnalysis: () => void;
  onSettings: () => void;
};

/**
 * Questions about one project. UnFold finds the evidence, and the model answers from that only.
 * Nothing runs until the user asks, and nothing is saved. Mounted per project and folder.
 */
export function Ask({ projectId, root, shown, analysis, writer, about, onAnalysis, onSettings }: Props) {
  const [text, setText] = useState("");
  const [from, setFrom] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [notice, setNotice] = useState("");
  /** False until it's known that what the answers quote may still be shown. */
  const [ready, setReady] = useState(false);
  /** Only the latest question may change anything. */
  const run = useRef(0);
  const doing = useRef<"searching" | "writing" | null>(null);
  const nextId = useRef(1);
  const seen = useRef("");
  const input = useRef<HTMLTextAreaElement>(null);
  const thread = useRef<HTMLOListElement>(null);
  const groq = writer?.provider === "groq";
  const last = turns.at(-1);
  const busy = last?.state === "searching" || last?.state === "writing";

  /** Whatever still arrives is dropped. */
  function halt() {
    run.current++;
    if (doing.current === "searching") void api.stopListing();
    if (doing.current === "writing") void api.stopRecap();
    doing.current = null;
  }
  useEffect(() => halt, []);

  // Files can be revoked and facts removed in Knowledge. Answers that may quote them go too.
  useEffect(() => {
    if (!shown) return setReady(false);
    let live = true;
    const check = (now: string) => {
      if (!live) return;
      if (seen.current && seen.current !== now && turns.length) clear("What UnFold may use has changed, so the earlier answers were removed.");
      seen.current = now;
      setReady(true);
    };
    api.projectMemory(projectId).then(
      ({ analysis: read, facts }) => check(JSON.stringify([analysis, read?.observedAt, facts])),
      (error) => check(toAppError(error).message),
    );
    return () => {
      live = false;
    };
  }, [shown, analysis]);

  useEffect(() => {
    if (!about) return;
    const quote = about.text.length > MAX_QUOTE ? about.text.slice(0, MAX_QUOTE) + "…" : about.text;
    const start = `${about.path ? `${about.path} says` : "I said"} “${quote}”${/[.!?…]$/.test(quote) ? "" : "."} `;
    const question = "What else is known about this?";
    setText((start + question).slice(0, MAX_QUESTION));
    setFrom(about.path);
    // The question is selected, so typing replaces it and keeps the quote.
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(start.length, start.length + question.length);
    });
  }, [about]);

  useEffect(() => {
    if (last) thread.current?.lastElementChild?.scrollIntoView?.({ block: "nearest" });
  }, [last?.id, last?.state]);

  function clear(why: string) {
    halt();
    setTurns([]);
    setNotice(why);
  }

  const change = (id: number, next: Partial<Turn>) =>
    setTurns((all) => all.map((turn) => (turn.id === id ? { ...turn, ...next } : turn)));

  function fail(id: number, error: unknown) {
    const { kind, message } = toAppError(error);
    run.current++;
    doing.current = null;
    change(id, kind === "cancelled" ? { state: "stopped", draft: [] } : { state: "failed", draft: [], problem: message });
  }

  const scopeOf = (path: string) => ({ records: true, files: path ? [path] : null });

  async function ask(asked: string, path: string, id = nextId.current++) {
    const mine = ++run.current;
    const turn: Turn = { id, asked, from: path, model: writer?.model ?? "", state: "searching", draft: [] };
    setTurns((all) => (all.some((old) => old.id === id) ? all.map((old) => (old.id === id ? turn : old)) : [...all, turn]));
    setNotice("");
    doing.current = "searching";
    try {
      const found = await api.findEvidence(projectId, root, asked, scopeOf(path));
      if (run.current !== mine) return;
      doing.current = null;
      if (!writer || !found.evidence.length) return change(id, { found, state: "done" });
      // Nothing goes online before the user saw what it is.
      if (groq) return change(id, { found, state: "review" });
      await write({ ...turn, found }, found, writer);
    } catch (error) {
      if (run.current === mine) fail(id, error);
    }
  }

  async function write({ id, asked, from: path }: Turn, found: Gathered, { provider, model }: Writer) {
    const mine = ++run.current;
    change(id, { found, model, state: "writing" });
    doing.current = "writing";
    try {
      const answer = await api.answer(projectId, root, asked, scopeOf(path), found.stamp, provider, (draft) => {
        if (run.current === mine) change(id, { draft });
      });
      if (run.current !== mine) return;
      // Drafts come another way than the answer, so one can still arrive after it.
      run.current++;
      doing.current = null;
      change(id, { answer, draft: [], state: "done" });
    } catch (error) {
      if (run.current === mine) fail(id, error);
    }
  }

  function stop() {
    halt();
    change(last!.id, { state: "stopped", draft: [] });
    input.current!.focus();
  }

  const unable = !ready || !analysis || !text.trim();
  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (busy) return stop();
    if (unable) return;
    void ask(text.trim(), from);
    setText("");
    setFrom("");
  }

  return (
    <section className="part ask" aria-label="Ask UnFold">
      <div className="line">
        <h2>
          <MessageCircleQuestion aria-hidden />
          Ask UnFold
        </h2>
        <small>{writer ? `${groq ? "Online · Groq" : "Local"} · ${writer.model}` : "No model · Shows what UnFold finds"}</small>
        {turns.length > 0 && (
          <button
            onClick={() => {
              clear("");
              input.current!.focus();
            }}
          >
            New chat
          </button>
        )}
      </div>
      <small>
        In development: installed versions of UnFold don’t show this yet. Each question is answered on its own, and the
        chat is gone when you leave the project.
      </small>
      {!analysis ? (
        <div className="brief-hint">
          <p>Analysis is off for this project, so UnFold can’t look for an answer.</p>
          <button onClick={onAnalysis}>Turn on analysis</button>
        </div>
      ) : (
        !writer && (
          <div className="brief-hint">
            <p>
              Written answers need a model: Ollama on this computer, or Groq online. Without one, you still get the
              matching notes, commits and passages.
            </p>
            <button onClick={onSettings}>Open Settings</button>
          </div>
        )
      )}
      {notice && <p role="status">{notice}</p>}

      {ready && turns.length > 0 && (
        <ol className="thread" ref={thread} aria-label="Questions">
          {turns.map((turn) => (
            <li key={turn.id}>
              <p className="asked">{turn.asked}</p>
              {turn.from && (
                <small>
                  Looked only in <code>{turn.from}</code>, your notes, facts and Git.
                </small>
              )}
              <div role="status">
                {turn.state === "searching" && "Searching this project…"}
                {turn.state === "review" && "Ready to send. Look at what UnFold found first."}
                {turn.state === "writing" && (groq ? "Groq is writing…" : "Writing on this computer…")}
                {turn.state === "stopped" && "Stopped. Text that wasn’t checked isn’t kept."}
                {turn.state === "done" &&
                  (turn.answer
                    ? completeness[turn.answer.complete]
                    : turn.found!.evidence.length
                      ? "This is what UnFold found."
                      : "Nothing found. Use words from your notes, or approve more files in Knowledge.")}
              </div>
              {turn.problem && <p role="alert">{turn.problem}</p>}
              {turn.draft.length > 0 && (
                <div className="draft" aria-busy="true">
                  <small>Not checked yet. It can still change.</small>
                  {turn.draft.map((sentence, i) => (
                    <p key={i}>{sentence}</p>
                  ))}
                </div>
              )}
              {turn.answer && <Sentences answer={turn.answer} evidence={turn.found!.evidence} model={turn.model} />}
              {turn.found && turn.found.gaps.map((gap) => <small key={gap}>{gap}</small>)}
              {turn.found && turn.found.evidence.length > 0 && (
                <details key={turn.answer ? "answered" : "found"} open={!turn.answer && turn.state !== "writing"}>
                  <summary>What UnFold found ({turn.found.evidence.length})</summary>
                  <FoundList evidence={turn.found.evidence} />
                  <small>
                    Checked <Time at={turn.found.checkedAt} />
                    {turn.found.omitted > 0 && ` · ${turn.found.omitted.toLocaleString()} more didn’t fit`}
                    {turn.found.skipped.length > 0 &&
                      ` · Not searched, because they changed: ${turn.found.skipped.map(({ path }) => path).join(", ")}`}
                  </small>
                </details>
              )}
              {turn === last && !busy && (
                <div className="flex">
                  {turn.state === "review" && writer && (
                    <button className="primary" onClick={() => void write(turn, turn.found!, writer)}>
                      Send to Groq
                    </button>
                  )}
                  <button disabled={!analysis} onClick={() => void ask(turn.asked, turn.from, turn.id)}>
                    Retry
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}

      {analysis && !turns.length && (
        <div className="flex" role="group" aria-label="Suggested questions">
          {suggestions.map((question) => (
            <button key={question} disabled={!ready} onClick={() => void ask(question, "")}>
              {question}
            </button>
          ))}
        </div>
      )}

      <form className="composer" onSubmit={submit}>
        <Field label="Your question">
          <textarea
            ref={input}
            rows={2}
            maxLength={MAX_QUESTION}
            placeholder="Why did we choose SQLite?"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // Enter while composing a letter, as in Japanese, only ends that letter.
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              if (!busy) submit();
            }}
          />
        </Field>
        {/* One button that changes, so it keeps the focus. */}
        <button className={busy ? undefined : "primary"} aria-disabled={!busy && unable}>
          {busy ? "Stop" : "Ask"}
        </button>
        {from && (
          <small>
            Looks only in <code>{from}</code>, your notes, facts and Git.{" "}
            <button type="button" onClick={() => setFrom("")}>
              Look in all approved files
            </button>
          </small>
        )}
        {groq && (
          <small>
            You see what UnFold found before it goes to Groq, online.
            {!writer.filesOnline && " Files, facts and uncommitted file names stay here. You can allow them for this project in Overview."}
          </small>
        )}
      </form>
    </section>
  );
}

const source = ({ kind, path, title, at }: Piece) =>
  [kinds[kind], path || title, at !== null && new Date(at).toLocaleDateString()].filter(Boolean).join(" · ");

function Sentences({ answer, evidence, model }: { answer: Answered; evidence: Piece[]; model: string }) {
  const { claims, unknown, withheld, kept } = answer;
  return (
    <>
      {unknown.length > 0 && <small>Nothing it was given mentions {unknown.map((name) => `“${name}”`).join(" or ")}.</small>}
      {claims.length > 0 && (
        <ul className="facts" aria-label="Answer">
          {claims.map((claim, i) => (
            <li key={i}>
              <small>{bases[claim.basis]}</small>
              <p>{claim.text}</p>
              <small>
                From:{" "}
                {evidence
                  .filter(({ key }) => claim.evidence.includes(key))
                  .map(source)
                  .join("; ")}
              </small>
            </li>
          ))}
        </ul>
      )}
      {(withheld > 0 || kept > 0) && (
        <small>
          {withheld > 0 &&
            `${withheld} ${withheld === 1 ? "sentence was" : "sentences were"} left out, because nothing that was sent supports ${withheld === 1 ? "it" : "them"}. `}
          {kept > 0 && `${kept} ${kept === 1 ? "result wasn’t" : "results weren’t"} sent to Groq.`}
        </small>
      )}
      {claims.length > 0 && (
        <small>Written by {model}. UnFold checked that the sources exist, not that they say this.</small>
      )}
    </>
  );
}
