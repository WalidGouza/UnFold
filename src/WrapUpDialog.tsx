import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Draft, type Project, type Provider, api } from "./api";
import { FormDialog } from "./Dialog";
import { Proposal, type Suggested, SuggestPanel } from "./Suggestion";
import { Field, StatusField } from "./ui";

type Props = {
  project: Project;
  initial: Draft;
  /** The project already has a pinned decision, which a new one can replace. */
  hasPinned: boolean;
  provider: Provider;
  /** Without one, nothing is suggested. */
  model: string | null;
  /** Opened to get a suggestion. */
  suggest: boolean;
  onClose: () => void;
  /** With the reason when the Git state couldn't be saved too. */
  onSaved: (gitProblem: string | null) => void;
};

export function WrapUpDialog({ project, initial, hasPinned, provider, model, suggest, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState(initial);
  const gitProblem = useRef<string | null>(null);
  const change = (part: Partial<Draft>) => setDraft({ ...draft, ...part });
  const [suggesting, setSuggesting] = useState(suggest);
  const [suggested, setSuggested] = useState<Suggested | null>(null);
  const note = useRef<HTMLTextAreaElement>(null);
  const step = useRef<HTMLInputElement>(null);
  // It appears above the button that asked for it. Someone typing keeps their place.
  useEffect(() => {
    if (suggested && !document.activeElement?.matches("textarea, input:not([type=checkbox]), select"))
      note.current?.form?.querySelector<HTMLElement>(".proposal")?.focus();
  }, [suggested]);
  const dirty = (Object.keys(draft) as (keyof Draft)[]).some((key) => draft[key] !== initial[key]);
  /** Each answer starts with fresh choices. */
  const asked = useRef(0);
  const hasDecision = Boolean(draft.decision.trim());

  return (
    <FormDialog
      title="Wrap up"
      dirty={dirty}
      complete={Boolean(draft.progress.trim() || draft.nextStep.trim() || hasDecision)}
      submitLabel="Save checkpoint"
      onSave={async () => {
        gitProblem.current = await api.saveCheckpoint(project.id, { ...draft, pin: hasDecision ? draft.pin : "no" });
      }}
      onSaved={() => onSaved(gitProblem.current)}
      onClose={onClose}
    >
      <Field label="Where I left off">
        <textarea ref={note} rows={5} value={draft.progress} onChange={(e) => change({ progress: e.target.value })} />
      </Field>
      {suggested && (
        <Proposal
          key={`note-${asked.current}`}
          label="note"
          suggested={suggested}
          value={draft.progress}
          field={note}
          onChange={(progress) => change({ progress })}
        />
      )}
      <Field label="Next step">
        <input ref={step} value={draft.nextStep} onChange={(e) => change({ nextStep: e.target.value })} />
      </Field>
      {suggested && (
        <Proposal
          key={`step-${asked.current}`}
          label="next step"
          suggested={suggested}
          value={draft.nextStep}
          field={step}
          onChange={(nextStep) => change({ nextStep })}
        />
      )}
      <Field label="Decision (optional)">
        <textarea
          rows={3}
          placeholder="What you chose, and why"
          value={draft.decision}
          onChange={(e) => change({ decision: e.target.value })}
        />
      </Field>
      {hasDecision && (
        <label className="choice">
          <input
            type="checkbox"
            checked={draft.pin !== "no"}
            onChange={(e) => change({ pin: e.target.checked ? (hasPinned ? "replace" : "add") : "no" })}
          />
          Pin it to the workspace
        </label>
      )}
      {hasDecision && hasPinned && draft.pin !== "no" && (
        <label className="choice">
          <input
            type="checkbox"
            checked={draft.pin === "replace"}
            onChange={(e) => change({ pin: e.target.checked ? "replace" : "add" })}
          />
          Replace the pinned decision. Its checkpoint stays as saved.
        </label>
      )}
      {model &&
        (suggesting ? (
          <SuggestPanel
            project={project}
            provider={provider}
            model={model}
            draft={draft}
            onSuggested={(next) => {
              asked.current++;
              setSuggested(next);
            }}
          />
        ) : (
          <button type="button" className="suggest-button" onClick={() => setSuggesting(true)}>
            <Sparkles />
            Suggest checkpoint
          </button>
        ))}
      <StatusField value={draft.status} onChange={(status) => change({ status })} />
      <small>
        Your applications will stay open.
        {project.gitSnapshots && " The Git branch, commit and changed file names are saved too."}
      </small>
    </FormDialog>
  );
}
