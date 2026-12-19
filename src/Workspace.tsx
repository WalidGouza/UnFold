import { ArchiveRestore, ArrowUpRight, Check, ChevronLeft, CircleArrowRight, Copy, FolderOpen, History, NotebookPen, Paperclip, Plus, Rocket, Settings, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Checkpoint, type LaunchItem, type Profile, type Project, type Resource, type Setup, api } from "./api";
import type { Launch } from "./App";
import { Hero } from "./Hero";
import { KindIcon, kinds } from "./items";
import { LaunchPanel, isReview } from "./LaunchPanel";
import { ProfileDialog, ProfilesDialog, RemoveProfileDialog, countActions } from "./ProfileDialogs";
import { type ProjectActions, ProjectTools, ResumeButton } from "./ProjectTools";
import { RemoveResourceDialog, ResourceDialog, ResourcesDialog } from "./ResourceDialogs";
import { Time } from "./ui";

/** `back` is the list a dialog was opened from, and returns to. */
type OpenDialog =
  | { kind: "resources" | "profiles" }
  | { kind: "resource"; resource?: Resource; back: boolean }
  | { kind: "removeResource"; resource: Resource }
  | { kind: "profile"; profile?: Profile; copy?: boolean; actionId?: number; back: boolean }
  | { kind: "removeProfile"; profile: Profile };

type Props = {
  project: Project;
  backLabel: string;
  resuming: boolean;
  actions: ProjectActions;
  /** Runs an action and shows its failure with a Retry button. */
  run: (action: () => Promise<void>, projectId?: number) => void;
  launch: Launch | null;
  onRunAvailable: () => void;
  onRun: (actionIds: number[]) => void;
  onApprove: (item: LaunchItem) => void;
  onCloseLaunch: () => void;
  notify: (text: string) => void;
  onCopyPath: () => void;
  onBack: () => void;
  /** Where a Quick Switch result was found, to show once it has loaded. */
  target?: { kind: string; id: number | null } | null;
  /** Without a checkpoint, the draft starts from the latest values. */
  onWrapUp: (checkpoint?: Checkpoint) => void;
};

export function Workspace(props: Props) {
  const { project, backLabel, resuming, actions, run, launch, notify, onCopyPath, onBack, onWrapUp } = props;
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [setup, setSetup] = useState<Setup>({ resources: [], profiles: [] });
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  /** A profile picked for the next launch only. */
  const [chosenId, setChosenId] = useState<number>();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current!.focus({ preventScroll: true }), []);

  // Saving a checkpoint moves lastActivityAt, which reloads the history.
  useEffect(() => {
    run(async () => setCheckpoints(await api.listCheckpoints(project.id)));
  }, [project.id, project.lastActivityAt]);

  const loadSetup = () => run(async () => setSetup(await api.getSetup(project.id)), project.id);
  useEffect(() => void loadSetup(), [project.id, project.rootPath, project.lastActivityAt]);

  // Saving the first profile removes the button that opened its dialog: focus moves to the gear.
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    const gear = document.querySelector<HTMLElement>('[aria-label="Manage launch profiles"]');
    (gear ?? heading.current!).focus({ preventScroll: true });
  }, [setup]);

  // A search result opens at its source: the checkpoint unfolds, a resource or profile takes focus.
  const shown = useRef<object | null>(null);
  useEffect(() => {
    const { target } = props;
    if (!target || target === shown.current || target.id === null) return;
    const checkpoint = target.kind === "note" || target.kind === "nextStep";
    const element = document.getElementById(`${checkpoint ? "checkpoint" : target.kind}-${target.id}`);
    if (!element) return;
    shown.current = target;
    if (element instanceof HTMLDetailsElement) element.open = true;
    element.scrollIntoView?.({ block: "center" });
    (element.querySelector<HTMLElement>("summary") ?? element).focus({ preventScroll: true });
  }, [props.target, checkpoints, setup]);

  // Once something was launched, Resume goes back to the default.
  useEffect(() => {
    if (launch && !isReview(launch.items)) setChosenId(undefined);
  }, [launch]);

  const { resources, profiles } = setup;
  const usable = profiles.filter(({ actions }) => actions.length > 0);
  const standard = usable.find(({ isDefault }) => isDefault);
  const selected = usable.find(({ id }) => id === chosenId) ?? standard;

  function explain() {
    if (!selected) return "Opens the project folder";
    if (selected === standard) return `Runs ${countActions(selected.actions.length)}`;
    return standard ? `Only this time. ${standard.name} stays the default.` : "Only this time";
  }

  function changed(done: string, back: OpenDialog | null) {
    setDialog(back);
    notify(done);
    loadSetup();
    // What the review showed may no longer be true.
    if (launch && isReview(launch.items)) props.onCloseLaunch();
  }

  /** Opens the editor of whatever holds the target of this action. */
  function repair({ actionId }: LaunchItem) {
    const profile = profiles.find(({ actions }) => actions.some(({ id }) => id === actionId));
    const resourceId = profile?.actions.find(({ id }) => id === actionId)?.resourceId;
    const resource = resources.find(({ id }) => id === resourceId);
    if (resource) setDialog({ kind: "resource", resource, back: false });
    else if (profile) setDialog({ kind: "profile", profile, actionId, back: false });
  }

  const toResources = { kind: "resources" } as const;
  const toProfiles = { kind: "profiles" } as const;
  return (
    <div className="enter">
      <div className="line crumb">
        <button onClick={onBack}>
          <ChevronLeft />
          {backLabel}
        </button>
        <ProjectTools project={project} actions={actions} />
        {!project.archived && (
          <button onClick={() => onWrapUp()}>
            <Check />
            Wrap up
          </button>
        )}
      </div>

      <Hero
        project={project}
        eyebrow={project.categoryName ?? "Uncategorized"}
        title={
          <h1 ref={heading} tabIndex={-1}>
            {project.name}
          </h1>
        }
      >
        {project.archived ? (
          <>
            <button className="primary" onClick={() => actions.onArchive(project)}>
              <ArchiveRestore />
              Restore
            </button>
            <small>This project is archived. Restore it to work on it again.</small>
          </>
        ) : (
          <>
            <ResumeButton project={project} actions={actions} resuming={resuming} profileId={chosenId} />
            {usable.length > 0 && (
              <select
                aria-label="Launch profile"
                value={selected?.id ?? ""}
                onChange={(e) => setChosenId(Number(e.target.value) || undefined)}
              >
                {!standard && <option value="">Project folder</option>}
                {usable.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            )}
            {!project.nextStep && <button onClick={() => onWrapUp()}>Add next step</button>}
            <small>{explain()}</small>
          </>
        )}
      </Hero>

      {launch && !project.archived && (
        <LaunchPanel
          items={launch.items}
          busy={resuming}
          onRunAvailable={props.onRunAvailable}
          onRun={props.onRun}
          onApprove={props.onApprove}
          onEdit={repair}
          onClose={() => {
            props.onCloseLaunch();
            heading.current!.focus({ preventScroll: true });
          }}
        />
      )}

      <section className="line" aria-label="Project folder">
        <code>{project.rootPath}</code>
        <button title="Copy path" aria-label="Copy path" onClick={onCopyPath}>
          <Copy />
        </button>
        {!project.archived && (
          <>
            <button onClick={() => actions.onOpenFolder(project)}>
              <FolderOpen />
              Open folder
            </button>
            <button onClick={() => run(() => api.openTerminal(project.id), project.id)}>
              <Terminal />
              Terminal
            </button>
          </>
        )}
      </section>

      <div className="columns">
        <section>
          <h2>
            <NotebookPen aria-hidden />
            Where I left off
          </h2>
          <p>{project.progress || "No progress note yet."}</p>
          {project.nextStep && (
            <div className="pin">
              <small>
                <CircleArrowRight aria-hidden />
                Next step
              </small>
              {project.nextStep}
            </div>
          )}
          {!project.archived && (
            <button className="add" onClick={() => onWrapUp()}>
              <Plus />
              Add checkpoint
            </button>
          )}
        </section>
        <section>
          <div className="line">
            <h2>
              <Rocket aria-hidden />
              Launch profiles
            </h2>
            {!project.archived && profiles.length > 0 && (
              <button
                title="Manage launch profiles"
                aria-label="Manage launch profiles"
                onClick={() => setDialog(toProfiles)}
              >
                <Settings />
              </button>
            )}
          </div>
          {profiles.length === 0 && <p>A profile opens several things at once when you resume.</p>}
          {profiles.map((profile) => (
            <label key={profile.id} className={profile === selected ? "choice active" : "choice"}>
              <input
                id={`profile-${profile.id}`}
                type="radio"
                name="profile"
                disabled={project.archived || !profile.actions.length}
                checked={profile === selected}
                onChange={() => setChosenId(profile.id)}
              />
              <span>
                {profile.name}
                <small>
                  {profile.isDefault && " Default"}
                  {!profile.actions.length && " No actions"}
                </small>
              </span>
              {[...new Set(profile.actions.map(({ kind }) => kind))].map((kind) => (
                <KindIcon key={kind} kind={kind} />
              ))}
            </label>
          ))}
          {!project.archived && profiles.length === 0 && (
            <div className="flex">
              <button onClick={() => setDialog({ kind: "profile", back: false })}>Create launch profile</button>
              <button
                onClick={() =>
                  run(async () => {
                    const name = await api.importProfile(project.id);
                    if (name) changed(`${name} imported. It’s shown for review before it first runs.`, null);
                  }, project.id)
                }
              >
                Import profile
              </button>
            </div>
          )}
        </section>
        <section>
          <h2>
            <History aria-hidden />
            Checkpoint history
          </h2>
          {checkpoints.length === 0 && <p>Your saved notes will appear here.</p>}
          {checkpoints.map((checkpoint) => (
            <details key={checkpoint.id} id={`checkpoint-${checkpoint.id}`}>
              <summary>
                <Time at={checkpoint.createdAt} />
              </summary>
              {checkpoint.progress && <p>{checkpoint.progress}</p>}
              <p>Next step · {checkpoint.nextStep || "None"}</p>
              {!project.archived && <button onClick={() => onWrapUp(checkpoint)}>Reuse as draft</button>}
            </details>
          ))}
        </section>
        <section>
          <div className="line">
            <h2>
              <Paperclip aria-hidden />
              Resources
            </h2>
            {!project.archived && (
              <button title="Manage resources" aria-label="Manage resources" onClick={() => setDialog(toResources)}>
                <Plus />
              </button>
            )}
          </div>
          {resources.length === 0 && <p>Keep the files, folders, apps and links you need here.</p>}
          <ul className="rows">
            {resources.map((resource) => (
              <li key={resource.id} id={`resource-${resource.id}`} tabIndex={-1}>
                <KindIcon kind={resource.kind} />
                <span>
                  <b>{resource.name}</b>
                  <small>{resource.problem ? "Can’t be opened right now" : kinds[resource.kind].label}</small>
                </span>
                {!project.archived && (
                  <div className="tools">
                    <button
                      title="Open"
                      aria-label={`Open ${resource.name}`}
                      onClick={() => run(() => api.openResource(project.id, resource.id), project.id)}
                    >
                      <ArrowUpRight />
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* One dialog at a time: each kind is its own component, so changing the kind opens a new dialog. */}
      {dialog?.kind === "resources" && (
        <ResourcesDialog
          project={project}
          setup={setup}
          onEdit={(resource) => setDialog({ kind: "resource", resource, back: true })}
          onRemove={(resource) => setDialog({ kind: "removeResource", resource })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "resource" && (
        <ResourceDialog
          project={project}
          resource={dialog.resource}
          onClose={() => setDialog(dialog.back ? toResources : null)}
          onSaved={() => changed("Resource saved", dialog.back ? toResources : null)}
        />
      )}
      {dialog?.kind === "removeResource" && (
        <RemoveResourceDialog
          project={project}
          setup={setup}
          resource={dialog.resource}
          onClose={() => setDialog(toResources)}
          onSaved={() => changed("Resource removed", toResources)}
        />
      )}
      {dialog?.kind === "profiles" && (
        <ProfilesDialog
          project={project}
          setup={setup}
          onImported={loadSetup}
          onEdit={(profile, copy) => setDialog({ kind: "profile", profile, copy, back: true })}
          onRemove={(profile) => setDialog({ kind: "removeProfile", profile })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "profile" && (
        <ProfileDialog
          project={project}
          setup={setup}
          profile={dialog.profile}
          copy={dialog.copy}
          actionId={dialog.actionId}
          onClose={() => setDialog(dialog.back ? toProfiles : null)}
          onSaved={() => changed("Profile saved", dialog.back ? toProfiles : null)}
        />
      )}
      {dialog?.kind === "removeProfile" && (
        <RemoveProfileDialog
          project={project}
          profile={dialog.profile}
          onClose={() => setDialog(toProfiles)}
          onSaved={() => changed("Profile deleted", toProfiles)}
        />
      )}
    </div>
  );
}
