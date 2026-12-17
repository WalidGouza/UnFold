import { Info } from "lucide-react";
import { useState } from "react";
import { type Draft, type Project, api } from "./api";
import { Cover } from "./Cover";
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
      submitLabel="Save checkpoint"
      onSave={() => api.saveCheckpoint(project.id, draft)}
      onSaved={onSaved}
      onClose={onClose}
    >
      <div className="project-label">
        <Cover index={project.id} />
        <strong>{project.name}</strong>
      </div>
      <Field label="Where I left off">
        <textarea rows={3} value={draft.progress} onChange={(e) => change({ progress: e.target.value })} />
      </Field>
      <Field label="Next step">
        <input value={draft.nextStep} onChange={(e) => change({ nextStep: e.target.value })} />
      </Field>
      <StatusField label="Project status" value={draft.status} onChange={(status) => change({ status })} />
      <p className="hint">
        <Info /> Your apps will stay open.
      </p>
    </FormDialog>
  );
}
