import { Sparkles } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { type Checkpoint, type Draft, type Evidence, type Project, type Provider, type Statement, api, toAppError } from "./api";
import { MAX_TEXT, leaveOut } from "./context";
import { Time } from "./ui";

type Sent = { decisions: Checkpoint[]; commits: Evidence["commits"]; changes: Evidence["changes"] };
/** What the model wrote, the evidence it had, and the form as it was then. */
export type Suggested = { statements: Statement[]; sent: Sent; from: Draft };

type Props = {
  project: Project;
  provider: Provider;
  model: string;
  draft: Draft;
  onSuggested: (suggested: Suggested) => void;
};

const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/**
 * Chooses the evidence and asks for a draft. It never touches the form: the answer is shown beside
 * the user's text, and only they can move it there.
 */
export function SuggestPanel({ project, provider, model, draft, onSuggested }: Props) {
  const groq = provider === "groq";
  /** Names of changed files go online only after a yes for this project. */
  const withChanges = !groq || project.filesOnline;
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  const [gitProblem, setGitProblem] = useState("");
  const [decided, setDecided] = useState<Checkpoint[]>([]);
  const [chosen, setChosen] = useState(() => new Set<string>());
  const [loading, setLoading] = useState(true);
  const [writing, setWriting] = useState(false);
  const [problem, setProblem] = useState("");
  /** A stop or a closed dialog makes an answer stale. */
  const run = useRef(0);
  const active = useRef(false);

  async function load() {
    const mine = ++run.current;
    setLoading(true);
    setProblem("");
    const [git, notes] = await Promise.allSettled([api.checkpointEvidence(project.id), api.listCheckpoints(project.id)]);
    if (run.current !== mine) return;
    const found = git.status === "fulfilled" ? git.value : null;
    const decisions =
      notes.status === "fulfilled" ? notes.value.filter((c, i) => c.decision && (i < 3 || c.decisionPinned)) : [];
    setEvidence(found);
    setGitProblem(git.status === "rejected" ? toAppError(git.reason).message : "");
    setDecided(decisions);
    setChosen(
      new Set([
        ...decisions.map(({ id }) => `decision-${id}`),
        // Only what is new since a known moment. Without one, the user picks.
        ...(found?.commits.filter(({ isNew }) => isNew).map(({ id }) => `commit-${id}`) ?? []),
        ...(found?.since ? found.changes.filter(({ already }) => !already).map(({ path }) => `change-${path}`) : []),
      ]),
    );
    setLoading(false);
  }
  useEffect(() => {
    void load();
    return () => {
      run.current++;
      if (active.current) void api.stopRecap();
    };
  }, []);

  const ticked = {
    decisions: decided.filter(({ id }) => chosen.has(`decision-${id}`)),
    commits: evidence?.commits.filter(({ id }) => chosen.has(`commit-${id}`)) ?? [],
    changes: withChanges ? (evidence?.changes.filter(({ path }) => chosen.has(`change-${path}`)) ?? []) : [],
  };
  const typed = [draft.progress, draft.nextStep, draft.decision].map((text) => text.trim()).join("");
  const { reasons, used } = leaveOut([
    { key: "typed", text: typed },
    ...ticked.decisions.map(({ id, decision }) => ({ key: `decision-${id}`, text: decision })),
    ...ticked.commits.map(({ id, subject }) => ({ key: `commit-${id}`, text: subject })),
    ...ticked.changes.map(({ path }) => ({ key: `change-${path}`, text: path })),
  ]);
  const sent: Sent = {
    decisions: ticked.decisions.filter(({ id }) => !reasons.has(`decision-${id}`)),
    commits: ticked.commits.filter(({ id }) => !reasons.has(`commit-${id}`)),
    changes: ticked.changes.filter(({ path }) => !reasons.has(`change-${path}`)),
  };
  const tooLong = reasons.has("typed");
  const included = [
    typed && "what you typed",
    sent.decisions.length && count(sent.decisions.length, "decision"),
    sent.commits.length && count(sent.commits.length, "commit message"),
    sent.changes.length && count(sent.changes.length, "name of a changed file", "names of changed files"),
  ].filter(Boolean);

  async function write() {
    if (loading || writing || tooLong || !included.length) return;
    const mine = ++run.current;
    active.current = true;
    setWriting(true);
    setProblem("");
    try {
      const statements = await api.catchMeUp(
        project.id,
        {
          checkpointIds: [],
          decisionIds: sent.decisions.map(({ id }) => id),
          commitIds: sent.commits.map(({ id }) => id),
          facts: [],
          files: [],
          revision: null,
          draft: { progress: draft.progress, nextStep: draft.nextStep, decision: draft.decision },
          changes: sent.changes.map(({ path }) => path),
        },
        "wrapUp",
        provider,
      );
      if (run.current === mine) onSuggested({ statements, sent, from: draft });
    } catch (error) {
      const { kind, message } = toAppError(error);
      if (run.current === mine && kind !== "cancelled") setProblem(message);
    }
    if (run.current === mine) {
      active.current = false;
      setWriting(false);
    }
  }

  function stop() {
    run.current++;
    active.current = false;
    setWriting(false);
    void api.stopRecap();
  }

  // A function, not a component: a component made here would be new each time and lose the focus.
  const choice = (id: string, children: ReactNode) => (
    <label key={id} className="choice">
      <input
        type="checkbox"
        checked={chosen.has(id)}
        onChange={(e) => {
          const next = new Set(chosen);
          if (e.target.checked) next.add(id);
          else next.delete(id);
          setChosen(next);
        }}
      />
      <span>
        {children}
        {reasons.has(id) && <small>{reasons.get(id) === "room" ? "Not sent: over the limit" : "Not sent: the same text is already there"}</small>}
      </span>
    </label>
  );

  return (
    <section className="suggest" aria-label="Suggest checkpoint">
      <div className="line">
        <b>Suggest checkpoint</b>
        <small>{`${groq ? "Online · Groq" : "Local"} · ${model}`}</small>
      </div>
      <small>
        {included.length
          ? `Goes to ${groq ? "Groq, online" : "the model on this computer"}: ${included.join(", ")}.`
          : "Type something or tick some evidence first."}{" "}
        No file contents. {used.toLocaleString()} of {MAX_TEXT.toLocaleString()} characters.
      </small>
      {tooLong && <p role="alert">Your text is over the limit. Shorten it to get a suggestion. You can still save it as it is.</p>}
      {loading ? (
        <small role="status">Reading Git and your decisions…</small>
      ) : (
        <>
          {evidence && (
            <small>
              {evidence.since ? (
                <>
                  Ticked: what is new since {evidence.since.session ? "you resumed" : "your last checkpoint"}, <Time at={evidence.since.at} />.
                </>
              ) : (
                `${evidence.why} Nothing from Git is ticked.`
              )}{" "}
              Commits and changes can be someone else’s work.
            </small>
          )}
          {gitProblem && <small>Without Git: {gitProblem}</small>}
          <div className="suggest-list">
            {decided.length > 0 && (
              <fieldset className="checklist" disabled={writing}>
                <legend>Decisions</legend>
                {decided.map(({ id, decision }) => choice(`decision-${id}`, decision))}
              </fieldset>
            )}
            {evidence && evidence.commits.length > 0 && (
              <fieldset className="checklist" disabled={writing}>
                <legend>Commits on {evidence.branch ?? "no branch"}</legend>
                {evidence.commits.map(({ id, subject, date }) =>
                  choice(
                    `commit-${id}`,
                    <>
                      {subject} <small>{id} · {date}</small>
                    </>,
                  ),
                )}
              </fieldset>
            )}
            {evidence && evidence.changes.length > 0 && (
              <fieldset className="checklist" disabled={writing}>
                <legend>Uncommitted changes</legend>
                {withChanges ? (
                  evidence.changes.map(({ path, already }) =>
                    choice(
                      `change-${path}`,
                      <>
                        {path}
                        {already && evidence.since && <small>Already there then</small>}
                      </>,
                    ),
                  )
                ) : (
                  <small>Names of changed files aren’t sent to Groq. You can allow files for this project in Intelligence.</small>
                )}
                {evidence.total > evidence.changes.length && (
                  <small>{count(evidence.total - evidence.changes.length, "more path")} not listed.</small>
                )}
              </fieldset>
            )}
          </div>
        </>
      )}
      {problem && <p role="alert">{problem} Your text is untouched, and you can save it without a suggestion.</p>}
      <div className="flex">
        {writing ? (
          <button type="button" onClick={stop}>Stop</button>
        ) : (
          <button type="button" disabled={loading || tooLong || !included.length} onClick={write}>
            <Sparkles />
            {problem ? "Try again" : "Write a suggestion"}
          </button>
        )}
        {!writing && !loading && (
          <button type="button" onClick={load}>Read Git again</button>
        )}
        <small role="status">{writing && (groq ? "Groq is writing. You can keep typing." : "Writing on this computer. You can keep typing.")}</small>
      </div>
    </section>
  );
}

type ProposalProps = {
  label: "note" | "next step";
  suggested: Suggested;
  value: string;
  field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  onChange: (value: string) => void;
};

/** One field's suggestion, under the user's own text. */
export function Proposal({ label, suggested, value, field, onChange }: ProposalProps) {
  const { statements, sent, from } = suggested;
  const note = label === "note";
  const mine = statements.filter(({ section }) => section === (note ? "note" : "next"));
  const text = mine.map((statement) => statement.text.trim()).join("\n");
  const [state, setState] = useState<"open" | "taken" | "dismissed">("open");
  /** What the suggestion replaced. */
  const before = useRef("");
  const moved = value !== (note ? from.progress : from.nextStep);

  function put(next: string, then: typeof state) {
    onChange(next);
    setState(then);
    field.current?.focus();
  }

  if (state === "taken")
    return value === text ? (
      <div className="flex">
        <small role="status">The suggestion replaced your {label}. Edit it as you like.</small>
        <button type="button" onClick={() => put(before.current, "open")}>Put mine back</button>
      </div>
    ) : null;
  if (state === "dismissed") return null;
  if (!text) return <small>No {label} suggested. Yours stays.</small>;

  const cited = (pick: (statement: Statement) => (string | number)[] | undefined) => new Set(mine.flatMap((s) => pick(s) ?? []));
  const [notes, commits, changes] = [cited((s) => s.sources), cited((s) => s.commits), cited((s) => s.changes)];
  const sources = [
    ...(notes.has(0) ? ["What you typed"] : []),
    ...sent.decisions.filter(({ id }) => notes.has(id)).map(({ decision }) => `Decision: ${decision}`),
    ...sent.commits.filter(({ id }) => commits.has(id)).map(({ id, subject }) => `Commit ${id}: ${subject}`),
    ...sent.changes.filter((_, i) => changes.has(`W${i + 1}`)).map(({ path }) => `Changed file: ${path}`),
  ];
  return (
    <div className="proposal" role="group" aria-label={`Suggested ${label}`} tabIndex={-1}>
      <small>
        Suggested {label}
        {moved && " · You changed yours while it was being written"}
      </small>
      <p>{text}</p>
      <details>
        <summary>Based on {count(sources.length, "source")}</summary>
        <ul>
          {sources.map((source) => (
            <li key={source}>{source}</li>
          ))}
        </ul>
      </details>
      <div className="flex">
        <button
          type="button"
          onClick={() => {
            before.current = value;
            put(text, "taken");
          }}
        >
          {value.trim() ? `Replace my ${label}` : `Use this ${label}`}
        </button>
        <button type="button" onClick={() => put(value, "dismissed")}>Dismiss</button>
      </div>
    </div>
  );
}
