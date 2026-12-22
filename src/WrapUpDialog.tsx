import { useRef, useState } from "react";
import { type Draft, type Project, api } from "./api";
import { FormDialog } from "./Dialog";
import { Field, StatusField } from "./ui";

type Props = {
  project: Project;
  initial: Draft;
  /** The project already has a pinned decision, which a new one can replace. */
  hasPinned: boolean;
  onClose: () => void;
  /** With the reason when the Git state couldn't be saved too. */
  onSaved: (gitProblem: string | null) => void;
};

export function WrapUpDialog({ project, initial, hasPinned, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState(initial);
  const gitProblem = useRef<string | null>(null);
  const change = (part: Partial<Draft>) => setDraft({ ...draft, ...part });
  const dirty = (Object.keys(draft) as (keyof Draft)[]).some((key) => draft[key] !== initial[key]);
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
        <textarea rows={5} value={draft.progress} onChange={(e) => change({ progress: e.target.value })} />
      </Field>
      <Field label="Next step">
        <input value={draft.nextStep} onChange={(e) => change({ nextStep: e.target.value })} />
      </Field>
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
      <StatusField value={draft.status} onChange={(status) => change({ status })} />
      <small>
        Your applications will stay open.
        {project.gitSnapshots && " The Git branch, commit and changed file names are saved too."}
      </small>
    </FormDialog>
  );
}
