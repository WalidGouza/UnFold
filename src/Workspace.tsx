import { ArchiveRestore, ArrowUpRight, BookOpen, Check, ChevronLeft, CircleArrowRight, Copy, Eye, FolderOpen, FolderSearch, History, LayoutGrid, MessageCircleQuestion, NotebookPen, Paperclip, Pin, Plus, Rocket, Scale, Settings, Sparkles, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Change, type Checkpoint, type FileChange, type LastRun, type LaunchItem, type Profile, type Project, type Provider, type RepositoryReport, type Resource, type Setup, api } from "./api";
import type { Launch, View } from "./App";
import { type About, Ask } from "./Ask";
import { FolderInventory } from "./FolderInventory";
import { RepositoryPanel } from "./RepositoryPanel";
import { Hero } from "./Hero";
import { KindIcon, kinds } from "./items";
import { LaunchPanel, isReview, launchSummary, states } from "./LaunchPanel";
import { ProfileDialog, ProfilesDialog, RemoveProfileDialog, ResumeWithDialog, countActions } from "./ProfileDialogs";
import { HandoffDialog } from "./HandoffDialog";
import { KnowledgeCard, RecentChanges } from "./OverviewCards";
import { type ProjectActions, ProjectTools, ResumeButton } from "./ProjectTools";
import { Briefing, RecapButton } from "./Recap";
import { RemoveResourceDialog, ResourceDialog, ResourcesDialog } from "./ResourceDialogs";
import { Dot, Time } from "./ui";

/** `back` is the list a dialog was opened from, and returns to. */
type OpenDialog =
  | { kind: "resources" | "profiles" }
  | { kind: "resource"; resource?: Resource; back: boolean }
  | { kind: "removeResource"; resource: Resource }
  | { kind: "profile"; profile?: Profile; copy?: boolean; actionId?: number; back: boolean }
  | { kind: "removeProfile"; profile: Profile }
  | { kind: "resumeWith" };

const changeText: Record<Change, [string, string]> = {
  metadataChanged: ["Metadata changed", "Its size or date differs from the last checkpoint."],
  noMetadataChange: ["No metadata change", "Same size and date as at the last checkpoint."],
  missing: ["Missing", "It's no longer in its folder."],
  unavailable: ["Unavailable", "Its folder or drive can't be reached."],
  noBaseline: ["No baseline", "Save a checkpoint to compare from there."],
};

function gitText({ problem, branch, head, total }: NonNullable<Checkpoint["git"]>) {
  if (problem) return `Unavailable. ${problem}`;
  const changed = total === 1 ? "1 changed path" : `${total} changed paths`;
  return [branch ?? "Detached HEAD", head?.slice(0, 8) ?? "No commits yet", changed].join(" · ");
}

type Props = {
  project: Project;
  view: View;
  onView: (view: View) => void;
  onSettings: () => void;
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
  /** Where Catch me up runs, and its model, or nothing while it's off. */
  provider: Provider;
  model: string | null;
  /** Without a checkpoint, the draft starts from the latest values. */
  onWrapUp: (checkpoint: Checkpoint | undefined, hasPinned: boolean, suggest: boolean) => void;
};

/** Not for normal use before its answers were measured. */
const ASK = import.meta.env.DEV;

export function Workspace(props: Props) {
  const { project, backLabel, resuming, actions, run, launch, notify, onCopyPath, onBack, onView } = props;
  // An archived project only has its Workspace.
  const view = project.archived ? "workspace" : props.view;
  /** The Intelligence tab to go back to. */
  const tab = useRef<View>("overview");
  if (view !== "workspace") tab.current = view;
  /** Nothing until Intelligence is first opened. Then it stays, so choices survive a visit to Workspace. */
  const [brief, setBrief] = useState<{ selected?: string[]; overview?: number } | null>(null);
  if (view === "overview" && !brief) setBrief({});
  const [knowledge, setKnowledge] = useState(false);
  if (view === "knowledge" && !knowledge) setKnowledge(true);
  const model = project.analysis ? props.model : null;
  /** A passage of the Overview to ask about. A new object each time, so the same one can be asked again. */
  const [about, setAbout] = useState<About | null>(null);
  const [asking, setAsking] = useState(false);
  if (view === "ask" && !asking) setAsking(true);
  const [report, setReport] = useState<RepositoryReport>();
  const [working, setWorking] = useState<string>();
  useEffect(() => setWorking(undefined), [project.rootPath]);
  const [loaded, setLoaded] = useState(false);
  const showOverview = () => {
    setBrief({ ...brief, overview: (brief?.overview ?? 0) + 1 });
    onView("overview");
  };
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [setup, setSetup] = useState<Setup>({ resources: [], profiles: [] });
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [handoff, setHandoff] = useState(false);
  /** A profile picked for the next launch only. */
  const [chosenId, setChosenId] = useState<number>();
  const [historyText, setHistoryText] = useState("");
  /** The last on-demand check. A new checkpoint or setup makes it stale. */
  const [changes, setChanges] = useState<FileChange[] | null>(null);
  const [decisionsOnly, setDecisionsOnly] = useState(false);
  const [lastRun, setLastRun] = useState<LastRun | null>(null);
  /** What to unfold or focus once it is in the page. */
  const [goal, setGoal] = useState<{ kind: string; id: number | null } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current!.focus({ preventScroll: true }), []);

  // Saving a checkpoint moves lastActivityAt, which reloads the history.
  useEffect(() => {
    let live = true;
    run(async () => {
      const rows = await api.listCheckpoints(project.id);
      if (live) { setCheckpoints(rows); setLoaded(true); }
    });
    return () => { live = false; };
  }, [project.id, project.lastActivityAt]);

  // A new checkpoint is new evidence: the next visit to Intelligence starts from it.
  const latestId = checkpoints[0]?.id;
  useEffect(() => {
    if (view !== "overview") setBrief(null);
  }, [latestId, project.analysis]);

  const loadSetup = () => run(async () => setSetup(await api.getSetup(project.id)), project.id);
  useEffect(() => void loadSetup(), [project.id, project.rootPath, project.lastActivityAt]);

  // Saving the first profile removes the button that opened its dialog: focus moves to the gear.
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    const gear = document.querySelector<HTMLElement>('[aria-label="Manage launch profiles"]');
    (gear ?? heading.current!).focus({ preventScroll: true });
  }, [setup]);

  // A search result or a pinned decision opens at its source: the checkpoint unfolds, a resource or profile takes focus.
  useEffect(() => {
    if (props.target) reveal(props.target);
  }, [props.target]);
  useEffect(() => {
    if (!goal || goal.id === null) return;
    const checkpoint = ["note", "nextStep", "decision"].includes(goal.kind);
    const element = document.getElementById(`${checkpoint ? "checkpoint" : goal.kind}-${goal.id}`);
    if (!element) return;
    setGoal(null);
    if (element instanceof HTMLDetailsElement) element.open = true;
    element.scrollIntoView?.({ block: "center" });
    (element.querySelector<HTMLElement>("summary") ?? element).focus({ preventScroll: true });
  }, [goal, checkpoints, setup, historyText, decisionsOnly]);

  /** The history filters could hide it, so they are cleared first. */
  function reveal(target: { kind: string; id: number | null }) {
    setHistoryText("");
    setDecisionsOnly(false);
    setGoal(target);
  }

  const pinnedDecisions = checkpoints.filter(({ decisionPinned }) => decisionPinned);
  const decisions = pinnedDecisions.length ? pinnedDecisions : checkpoints.filter(({ decision }) => decision).slice(0, 1);
  const wrapUp = (checkpoint?: Checkpoint, suggest = false) =>
    props.onWrapUp(checkpoint, pinnedDecisions.length > 0, suggest);
  const needle = historyText.trim().toLowerCase();
  const history = checkpoints.filter(
    ({ progress, nextStep, decision }) =>
      (!decisionsOnly || decision) && [progress, nextStep, decision].join("\n").toLowerCase().includes(needle),
  );

  /** Pinning changes no checkpoint text and no activity. */
  const pinDecision = (checkpoint: Checkpoint, pinned: boolean) =>
    run(async () => {
      await api.setDecisionPinned(checkpoint.id, pinned);
      setCheckpoints(await api.listCheckpoints(project.id));
      notify(pinned ? "Decision pinned" : "Decision unpinned");
    }, project.id);

  useEffect(() => setChanges(null), [setup, project.lastActivityAt, project.trackChanges]);

  // Once something was launched, Resume goes back to the default.
  useEffect(() => {
    if (launch && !isReview(launch.items)) setChosenId(undefined);
  }, [launch]);

  useEffect(() => {
    run(async () => setLastRun(await api.lastRun(project.id)));
  }, [project.id, launch]);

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
    <div className={view === "workspace" ? "enter" : "enter intelligence"}>
      <div className="line crumb">
        <button onClick={onBack}>
          <ChevronLeft />
          {backLabel}
        </button>
        {!project.archived && (
          <div className="views" role="group" aria-label="Project view">
            <button aria-pressed={view === "workspace"} onClick={() => onView("workspace")}>
              <LayoutGrid />
              Workspace
            </button>
            <button aria-pressed={view !== "workspace"} onClick={() => onView(tab.current)}>
              <Sparkles />
              Intelligence
            </button>
          </div>
        )}
        <ProjectTools project={project} actions={actions} />
      </div>

      <Hero
        project={project}
        eyebrow={view === "workspace" ? (project.categoryName ?? "Uncategorized") : "Project intelligence"}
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
            <div className="contents" hidden={view !== "workspace"}>
            <ResumeButton project={project} actions={actions} resuming={resuming} profileId={chosenId} />
            <RecapButton project={project} onClick={() => onView("overview")} />
            <button onClick={() => wrapUp()}><Check />Wrap up</button>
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
            {usable.length > 0 && (
              <button aria-disabled={resuming} onClick={() => !resuming && setDialog({ kind: "resumeWith" })}>
                Resume with…
              </button>
            )}
            <small>{explain()}</small>
            </div>
            {view !== "workspace" && (
              <button onClick={() => onView("workspace")}>
                <ChevronLeft />
                Back to Workspace
              </button>
            )}
            {view !== "workspace" && model && (
              <button onClick={() => wrapUp(undefined, true)}>
                <Sparkles />
                Suggest checkpoint
              </button>
            )}
            {view === "overview" && (
              <button onClick={() => setHandoff(true)}>
                <Copy />
                Copy for Agent
              </button>
            )}
          </>
        )}
      </Hero>

      {view !== "workspace" && (
        <div className="views tabs" role="group" aria-label="Intelligence">
          <button aria-pressed={view === "overview"} onClick={() => onView("overview")}>
            <Sparkles />
            Overview
          </button>
          <button aria-pressed={view === "knowledge"} onClick={() => onView("knowledge")}>
            <BookOpen />
            Knowledge
          </button>
          {ASK && (
            <button aria-pressed={view === "ask"} onClick={() => onView("ask")}>
              <MessageCircleQuestion />
              Ask UnFold
            </button>
          )}
        </div>
      )}

      {ASK && asking && !project.archived && (
        <div className="view" hidden={view !== "ask"}>
          <Ask
            key={project.rootPath}
            projectId={project.id}
            root={project.rootPath}
            shown={view === "ask"}
            analysis={project.analysis}
            writer={model ? { provider: props.provider, model, filesOnline: project.filesOnline } : null}
            about={about}
            onAnalysis={() => actions.onAnalysis(project, true)}
            onSettings={props.onSettings}
          />
        </div>
      )}

      {knowledge && !project.archived && (
        <div className="view" hidden={view !== "knowledge"}>
          <FolderInventory
            key={project.rootPath}
            projectId={project.id}
            root={project.rootPath}
            shown={view === "knowledge"}
            analysis={project.analysis}
            latest={latestId}
            onAnalysis={(on) => actions.onAnalysis(project, on)}
            types={project.types}
            onTypes={(types) => actions.onTypes(project, types)}
            onOverview={showOverview}
            onLeave={() => onView("workspace")}
          />
        </div>
      )}

      {brief && !project.archived && (
        <div className="view columns split" hidden={view !== "overview"}>
          {loaded ? (
            <Briefing
              key={JSON.stringify([project.rootPath, props.provider, model, brief.selected, latestId])}
              shown={view === "overview"}
              selected={brief.selected}
              overview={brief.overview}
              root={project.rootPath}
              types={project.types}
              onUnderstand={() => onView("knowledge")}
              onAsk={
                ASK
                  ? (about) => {
                      setAbout({ ...about });
                      onView("ask");
                    }
                  : undefined
              }
              analysis={project.analysis}
              onAnalysis={() => actions.onAnalysis(project, true)}
              onSettings={props.onSettings}
              filesOnline={project.filesOnline}
              onFilesOnline={(on) => actions.onFilesOnline(project, on)}
              projectId={project.id}
              checkpoints={checkpoints}
              provider={props.provider}
              model={model}
              onLeave={() => onView("workspace")}
              working={working}
            />
          ) : (
            <p role="status">Loading checkpoints…</p>
          )}
          <div className="aside">
            {report && (
              <RecentChanges projectId={project.id} checkpoints={checkpoints} remember={project.gitSnapshots} report={report} />
            )}
            <KnowledgeCard
              projectId={project.id}
              checkpoints={checkpoints.length}
              shown={view === "overview"}
              analysis={project.analysis}
              onOpen={() => onView("knowledge")}
            />
          </div>
        </div>
      )}

      {handoff && (
        <HandoffDialog
          project={project}
          onClose={() => setHandoff(false)}
          onDone={(done) => {
            setHandoff(false);
            notify(done);
          }}
        />
      )}

      <div className="view" hidden={view !== "workspace"}>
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

      <div className="columns overview-row">
        <section>
          <h2>
            <NotebookPen aria-hidden />
            Where I left off
          </h2>
          <div className="pin">
            <small>
              <CircleArrowRight aria-hidden />
              Next step
            </small>
            {project.nextStep || (
              <span className="line">
                No next step saved
                {!project.archived && <button onClick={() => wrapUp()}>Edit next step</button>}
              </span>
            )}
          </div>
          <p>{project.progress || "No progress note yet."}</p>
          {loaded && !checkpoints.length && !project.archived && (
            <button onClick={showOverview}>
              <FolderSearch />
              What is this project?
            </button>
          )}
          {decisions.map((checkpoint) => (
            <div key={checkpoint.id} className="decision">
              <small>
                <Scale aria-hidden />
                {checkpoint.decisionPinned ? "Pinned decision" : "Latest decision"}
                <button
                  className="link"
                  title="Show its checkpoint"
                  onClick={() => reveal({ kind: "decision", id: checkpoint.id })}
                >
                  <Time at={checkpoint.createdAt} />
                </button>
              </small>
              <p>{checkpoint.decision}</p>
              {!project.archived && checkpoint.decisionPinned && (
                <button onClick={() => pinDecision(checkpoint, false)}>Unpin</button>
              )}
            </div>
          ))}
          {!project.archived && (
            <button className="add" onClick={() => wrapUp()}>
              <Plus />
              Add checkpoint
            </button>
          )}
        </section>
      {!project.archived && (
        <RepositoryPanel
          key={JSON.stringify([project.id, project.rootPath])}
          projectId={project.id}
          checkpoints={checkpoints}
          remember={project.gitSnapshots}
          onRemember={(on) => actions.onRememberGit(project, on)}
          onChecked={setWorking}
          onReport={setReport}
          onRecap={
            model
              ? (selected) => {
                  setBrief({ selected });
                  onView("overview");
                }
              : undefined
          }
        />
      )}
      </div>
      <div className="columns">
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
          {lastRun && (
            <details className="last-run">
              <summary>
                Last run · {lastRun.profile} · {launchSummary(lastRun.items)} · <Time at={lastRun.ranAt} relative />
              </summary>
              <ul className="rows" aria-label="Last run">
                {lastRun.items.map((item) => (
                  <li key={item.actionId}>
                    <KindIcon kind={item.kind} />
                    <span>
                      <b>{item.name}</b>
                      {item.message && <small>{item.message}</small>}
                    </span>
                    <span className="state">
                      <Dot color={states[item.state].color} />
                      {states[item.state].label}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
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
                    {project.trackChanges && resource.kind === "file" && (
                      <button
                        title={resource.tracked ? "Stop comparing this file" : "Compare this file at each checkpoint"}
                        aria-label={`Track changes of ${resource.name}`}
                        aria-pressed={resource.tracked}
                        className={resource.tracked ? "on" : ""}
                        onClick={() =>
                          run(async () => {
                            await api.setResourceTracked(project.id, resource.id, !resource.tracked);
                            setSetup(await api.getSetup(project.id));
                          }, project.id)
                        }
                      >
                        <Eye />
                      </button>
                    )}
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
          {!project.archived && (
            <div className="changes">
              <h3>Changes since the last checkpoint</h3>
              {project.trackChanges ? (
                <>
                  {!resources.some(({ tracked }) => tracked) && (
                    <p>Pick files with the eye button. Their size and date are kept with each checkpoint.</p>
                  )}
                  {changes && (
                    <ul className="rows" aria-label="Changes since the last checkpoint">
                      {changes.map(({ resourceId, name, change }) => (
                        <li key={resourceId} className={change}>
                          <span>
                            <b>{name}</b>
                            <small>{changeText[change][1]}</small>
                          </span>
                          <em>{changeText[change][0]}</em>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p role="status" className="sr-only">
                    {changes && (changes.length === 1 ? "1 file checked" : `${changes.length} files checked`)}
                  </p>
                  <div className="flex">
                    <button onClick={() => run(async () => setChanges(await api.checkChanges(project.id)), project.id)}>
                      Check changes
                    </button>
                    <button onClick={() => actions.onTrack(project, false)}>Stop tracking</button>
                  </div>
                  <small>Same size and date can’t prove a file is unchanged. UnFold never reads what’s inside.</small>
                </>
              ) : (
                <>
                  <p>Compare the size and date of files you pick with your last checkpoint. Only those files are read, and never what’s inside.</p>
                  <button onClick={() => actions.onTrack(project, true)}>Track file changes</button>
                </>
              )}
            </div>
          )}
        </section>
        <section className="history-panel">
          <h2>
            <History aria-hidden />
            Checkpoint history
          </h2>
          {checkpoints.length === 0 && <p>Your saved notes will appear here.</p>}
          {checkpoints.length > 0 && (
            <div className="line filters">
              <input
                type="search"
                aria-label="Filter history"
                placeholder="Filter history"
                value={historyText}
                onChange={(e) => setHistoryText(e.target.value)}
              />
              <button
                aria-pressed={decisionsOnly}
                className={decisionsOnly ? "on" : ""}
                onClick={() => setDecisionsOnly(!decisionsOnly)}
              >
                <Scale />
                Decisions
              </button>

            </div>
          )}
          {checkpoints.length > 0 && history.length === 0 && <p>No checkpoints match.</p>}
          {history.map((checkpoint) => (
            <details key={checkpoint.id} id={`checkpoint-${checkpoint.id}`}>
              <summary>
                <Time at={checkpoint.createdAt} />
              </summary>
              {checkpoint.progress && <p>{checkpoint.progress}</p>}
              <p>Next step · {checkpoint.nextStep || "None"}</p>
              {checkpoint.decision && <p>Decision · {checkpoint.decision}</p>}
              {checkpoint.git && <p>Git · {gitText(checkpoint.git)}</p>}
              {!project.archived && (
                <div className="flex">
                  <button onClick={() => wrapUp(checkpoint)}>Reuse as draft</button>
                  {checkpoint.decision && (
                    <button aria-pressed={checkpoint.decisionPinned} onClick={() => pinDecision(checkpoint, !checkpoint.decisionPinned)}>
                      <Pin />
                      {checkpoint.decisionPinned ? "Pinned" : "Pin decision"}
                    </button>
                  )}
                </div>
              )}
            </details>
          ))}
        </section>
      </div>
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
      {dialog?.kind === "resumeWith" && (
        <ResumeWithDialog
          project={project}
          profiles={usable}
          profileId={(selected ?? usable[0]).id}
          onRun={(profileId, actionIds) => {
            setDialog(null);
            actions.onResume(project, profileId, actionIds);
          }}
          onClose={() => setDialog(null)}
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
