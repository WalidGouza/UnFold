import { useState } from "react";
import { type Draft, type Project, api } from "./api";
import { FormDialog } from "./Dialog";
import { Field, StatusField } from "./ui";

type Props = { project: Project; initial: Draft; onClose: () => void; onSaved: () => void };

export function WrapUpDialog({ project, initial, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState(initial);
  const change = (part: Partial<Draft>) => setDraft({ ...draft, ...part });
  const dirty =
    draft.progress !== initial.progress || draft.nextStep !== initial.nextStep || draft.status !== initial.status;

  return (
    <FormDialog
      title="Wrap up"
      dirty={dirty}
      complete={Boolean(draft.progress.trim() || draft.nextStep.trim())}
      submitLabel="Save checkpoint"
      onSave={() => api.saveCheckpoint(project.id, draft)}
      onSaved={onSaved}
      onClose={onClose}
    >
      <Field label="Where I left off">
        <textarea rows={5} value={draft.progress} onChange={(e) => change({ progress: e.target.value })} />
      </Field>
      <Field label="Next step">
        <input value={draft.nextStep} onChange={(e) => change({ nextStep: e.target.value })} />
      </Field>
      <StatusField value={draft.status} onChange={(status) => change({ status })} />
      <small>Your applications will stay open.</small>
    </FormDialog>
  );
}
