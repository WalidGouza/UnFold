//! Resources and launch profiles: what Resume opens, and the checks that come before.

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{self, Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqliteConnection, types::Json};
use tauri::Url;

use crate::{
    error::{AppError, Result},
    library::{Library, check_folder, now_ms, path_text},
};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(rename_all = "lowercase")]
pub enum Kind {
    File,
    Folder,
    App,
    Link,
    Terminal,
    Command,
}

/// Something UnFold can open. Paths inside the project are relative to its folder.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, FromRow)]
pub struct Item {
    pub name: String,
    pub kind: Kind,
    pub target: String,
    pub app: Option<String>,
    pub args: Json<Vec<String>>,
    pub folder: String,
}

#[derive(Debug, Serialize, FromRow)]
pub struct Resource {
    pub id: i64,
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub item: Item,
    /// Why it can't be opened right now.
    #[sqlx(skip)]
    pub problem: Option<String>,
    /// Its size and date are compared at each checkpoint, if the project allows it.
    pub tracked: bool,
}

#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    pub id: i64,
    #[serde(skip)]
    profile_id: i64,
    pub resource_id: Option<i64>,
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub item: Item,
    #[serde(skip)]
    approved: Option<String>,
}

#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: i64,
    pub name: String,
    pub is_default: bool,
    /// Came from a backup or a shared file and hasn't run since: its actions need a look first.
    #[serde(skip)]
    restored: bool,
    /// Without actions, the profile can't be launched or be the default.
    #[sqlx(skip)]
    pub actions: Vec<Action>,
}

#[derive(Debug, Serialize)]
pub struct Setup {
    pub resources: Vec<Resource>,
    pub profiles: Vec<Profile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileForm {
    pub name: String,
    pub is_default: bool,
    pub actions: Vec<ActionForm>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionForm {
    /// Set for an action the profile already has.
    pub id: Option<i64>,
    /// When set, the resource says what to open and `item` is ignored.
    pub resource_id: Option<i64>,
    #[serde(flatten)]
    pub item: Item,
}

/// A program exactly as it will run. The user approves this, not the form they filled in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Command {
    pub program: String,
    pub args: Vec<String>,
    pub folder: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// Passed every check, but nothing has been opened.
    Ready,
    /// Can't run as it is, and nothing has been opened.
    Blocked,
    /// Windows accepted the request. The app may still be starting.
    Requested,
    Failed,
    /// Not run because another action was blocked.
    Skipped,
    /// Left out by the user for this run.
    Excluded,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchItem {
    pub action_id: i64,
    pub name: String,
    pub kind: Kind,
    pub target: String,
    pub state: State,
    pub message: Option<String>,
    /// Set when the command still needs the user's approval.
    pub command: Option<Command>,
    /// What Windows would be asked to open, once the action passed its checks.
    pub detail: Option<String>,
}

/// One action of the last run, as kept for the project: no arguments, no program output.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRecord {
    pub action_id: i64,
    pub name: String,
    pub kind: Kind,
    pub state: State,
    pub message: Option<String>,
}

impl From<&LaunchItem> for RunRecord {
    fn from(item: &LaunchItem) -> Self {
        RunRecord {
            action_id: item.action_id,
            name: item.name.clone(),
            kind: item.kind,
            state: item.state,
            message: item.message.clone(),
        }
    }
}

#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct LastRun {
    pub ran_at: i64,
    pub profile: String,
    pub items: Json<Vec<RunRecord>>,
}

const PROFILE_FORMAT: &str = "UnFold launch profile";
const PROFILE_VERSION: u32 = 1;

/// A profile as a file to share. Approvals stay behind, and resources travel as plain actions.
#[derive(Debug, Serialize, Deserialize)]
struct SharedProfile {
    format: String,
    version: u32,
    name: String,
    actions: Vec<Item>,
}

/// A target that passed its checks, ready to hand to Windows.
pub(crate) enum Launch {
    Open(String),
    Folder(PathBuf),
    Terminal,
    Start(Command),
}

impl Library {
    pub async fn setup(&self, project_id: i64) -> Result<Setup> {
        let root: String = sqlx::query_scalar("SELECT root_path FROM projects WHERE id = ?")
            .bind(project_id)
            .fetch_optional(&self.db)
            .await?
            .ok_or(AppError::NotFound)?;
        let mut resources = self.resources(project_id).await?;
        for resource in &mut resources {
            resource.problem = resolve(Path::new(&root), &resource.item)
                .err()
                .map(|error| error.to_string());
        }
        let mut profiles: Vec<Profile> = sqlx::query_as(
            "SELECT id, name, is_default, restored FROM profiles WHERE project_id = ? ORDER BY id",
        )
        .bind(project_id)
        .fetch_all(&self.db)
        .await?;
        for action in self.actions(project_id).await? {
            if let Some(profile) = profiles.iter_mut().find(|p| p.id == action.profile_id) {
                profile.actions.push(action);
            }
        }
        Ok(Setup {
            resources,
            profiles,
        })
    }

    pub async fn save_resource(
        &self,
        project_id: i64,
        resource_id: Option<i64>,
        item: Item,
    ) -> Result<()> {
        let root = self.active_root(project_id).await?;
        if matches!(item.kind, Kind::Terminal | Kind::Command) {
            return Err(AppError::Invalid("Add this to a launch profile instead."));
        }
        let resources = self.resources(project_id).await?;
        let previous = match resource_id {
            Some(id) => Some(find_resource(&resources, id)?),
            None => None,
        };
        let item = checked(Path::new(&root), item, previous.map(|r| &r.item))?;
        // An existing ID updates its row, and no ID adds one.
        sqlx::query(
            "INSERT INTO resources (id, project_id, name, kind, target, app) VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE
                SET name = excluded.name, kind = excluded.kind, target = excluded.target, app = excluded.app,
                    tracked = iif(excluded.kind = 'file', resources.tracked, 0)",
        )
        .bind(resource_id)
        .bind(project_id)
        .bind(item.name)
        .bind(item.kind)
        .bind(item.target)
        .bind(item.app)
        .execute(&self.db)
        .await?;
        Ok(())
    }

    /// Profiles that use the resource need a decision first: another resource, or no action at all.
    pub async fn remove_resource(
        &self,
        project_id: i64,
        resource_id: i64,
        replacement: Option<i64>,
        remove_actions: bool,
    ) -> Result<()> {
        self.active_root(project_id).await?;
        let resources = self.resources(project_id).await?;
        find_resource(&resources, resource_id)?;
        if let Some(id) = replacement {
            find_resource(&resources, id)?;
        }
        let actions = self.actions(project_id).await?;
        let in_use = actions.iter().any(|a| a.resource_id == Some(resource_id));

        let mut tx = self.db.begin().await?;
        if let Some(replacement) = replacement.filter(|id| *id != resource_id) {
            sqlx::query("UPDATE actions SET resource_id = ? WHERE resource_id = ?")
                .bind(replacement)
                .bind(resource_id)
                .execute(&mut *tx)
                .await?;
        } else if remove_actions {
            sqlx::query("DELETE FROM actions WHERE resource_id = ?")
                .bind(resource_id)
                .execute(&mut *tx)
                .await?;
        } else if in_use {
            return Err(AppError::Invalid(
                "Launch profiles use this resource. Choose what happens to their actions.",
            ));
        }
        sqlx::query("DELETE FROM resources WHERE id = ?")
            .bind(resource_id)
            .execute(&mut *tx)
            .await?;
        clear_empty_defaults(&mut tx).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn open_resource(&self, project_id: i64, resource_id: i64) -> Result<()> {
        // Only the resource is checked: a web link still opens while the project folder is away.
        let root = self.active_root(project_id).await?;
        let resources = self.resources(project_id).await?;
        let resource = find_resource(&resources, resource_id)?;
        let launch = resolve(Path::new(&root), &resource.item)?;
        self.dispatch(Path::new(&root), &launch).await
    }

    pub async fn save_profile(
        &self,
        project_id: i64,
        profile_id: Option<i64>,
        form: ProfileForm,
    ) -> Result<()> {
        let root = self.active_root(project_id).await?;
        let root = Path::new(&root);
        let name = form.name.trim();
        if name.is_empty() {
            return Err(AppError::Invalid("Enter a profile name."));
        }
        let Setup {
            resources,
            mut profiles,
        } = self.setup(project_id).await?;
        let previous = match profile_id {
            Some(id) => {
                let index = profiles
                    .iter()
                    .position(|profile| profile.id == id)
                    .ok_or(AppError::Invalid("This profile no longer exists."))?;
                Some(profiles.remove(index))
            }
            None => None,
        };
        if profiles
            .iter()
            .any(|other| other.name.to_lowercase() == name.to_lowercase())
        {
            return Err(AppError::Invalid(
                "Another profile already has this name. Choose a different one.",
            ));
        }
        // The first profile that can launch becomes the default without being asked.
        let is_first = profiles.iter().all(|other| other.actions.is_empty())
            && previous.as_ref().is_none_or(|old| old.actions.is_empty());
        let is_default = !form.actions.is_empty() && (form.is_default || is_first);

        let mut old_actions: HashMap<i64, Action> = previous
            .into_iter()
            .flat_map(|profile| profile.actions)
            .map(|action| (action.id, action))
            .collect();
        let mut actions = Vec::new();
        for (index, action) in form.actions.into_iter().enumerate() {
            let old = action.id.and_then(|id| old_actions.remove(&id));
            let item = match action.resource_id {
                Some(id) => {
                    find_resource(&resources, id)?;
                    None
                }
                None => {
                    let item = checked(root, action.item, old.as_ref().map(|a| &a.item));
                    Some(item.map_err(|error| AppError::Action {
                        position: index + 1,
                        error: Box::new(error),
                    })?)
                }
            };
            actions.push((old, action.resource_id, item));
        }

        let mut tx = self.db.begin().await?;
        if is_default {
            sqlx::query("UPDATE profiles SET is_default = 0 WHERE project_id = ?")
                .bind(project_id)
                .execute(&mut *tx)
                .await?;
        }
        let profile_id: i64 = sqlx::query_scalar(
            "INSERT INTO profiles (id, project_id, name, is_default) VALUES (?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET name = excluded.name, is_default = excluded.is_default
             RETURNING id",
        )
        .bind(profile_id)
        .bind(project_id)
        .bind(name)
        .bind(is_default)
        .fetch_one(&mut *tx)
        .await?;
        // Rewriting the list keeps the order simple. Known actions keep their ID and approval.
        sqlx::query("DELETE FROM actions WHERE profile_id = ?")
            .bind(profile_id)
            .execute(&mut *tx)
            .await?;
        for (position, (old, resource_id, item)) in actions.into_iter().enumerate() {
            let (id, approved) = old.map(|a| (a.id, a.approved)).unzip();
            let item = item.as_ref();
            sqlx::query(
                "INSERT INTO actions (id, profile_id, position, resource_id, name, kind, target, app, args, folder, approved)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(id)
            .bind(profile_id)
            .bind(position as i64)
            .bind(resource_id)
            .bind(item.map(|i| &i.name))
            .bind(item.map(|i| i.kind))
            .bind(item.map(|i| &i.target))
            .bind(item.and_then(|i| i.app.as_ref()))
            .bind(item.map(|i| &i.args))
            .bind(item.map(|i| &i.folder))
            .bind(approved.flatten())
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Writes the profile to `file`, without approvals. Paths inside the project stay relative.
    pub async fn export_profile(
        &self,
        project_id: i64,
        profile_id: i64,
        file: &Path,
    ) -> Result<()> {
        let profile = self
            .setup(project_id)
            .await?
            .profiles
            .into_iter()
            .find(|profile| profile.id == profile_id)
            .ok_or(AppError::Invalid("This profile no longer exists."))?;
        let shared = SharedProfile {
            format: PROFILE_FORMAT.into(),
            version: PROFILE_VERSION,
            name: profile.name,
            actions: profile
                .actions
                .into_iter()
                .map(|action| action.item)
                .collect(),
        };
        let text = serde_json::to_vec_pretty(&shared).expect("values always serialize");
        fs::write(file, text)?;
        Ok(())
    }

    /// Adds a profile from a shared file and gives back its name. Nothing in it is approved,
    /// and it comes back for review before it first runs. A target this computer lacks is kept
    /// so the review can show it for repair.
    pub async fn import_profile(&self, project_id: i64, file: &Path) -> Result<String> {
        let root = self.active_root(project_id).await?;
        let root = Path::new(&root);
        let invalid = |reason: String| AppError::ProfileFile(reason);
        let shared: SharedProfile = fs::read_to_string(file)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .filter(|shared: &SharedProfile| shared.format == PROFILE_FORMAT)
            .ok_or_else(|| invalid("This file isn't an UnFold launch profile.".into()))?;
        if shared.version > PROFILE_VERSION {
            return Err(invalid("It comes from a newer version of UnFold.".into()));
        }
        if shared.actions.is_empty() {
            return Err(invalid("It has no actions.".into()));
        }
        let mut actions = Vec::new();
        for (index, item) in shared.actions.into_iter().enumerate() {
            let item = cleaned(root, item).and_then(|item| match resolve(root, &item) {
                Ok(_) | Err(AppError::TargetMissing(_) | AppError::FolderMissing(_)) => Ok(item),
                Err(error) => Err(error),
            });
            actions.push(item.map_err(|error| invalid(format!("Action {}: {error}", index + 1)))?);
        }

        let profiles = self.setup(project_id).await?.profiles;
        let base = match shared.name.trim() {
            "" => "Imported profile",
            name => name,
        };
        let taken = |name: &str| {
            let name = name.to_lowercase();
            profiles
                .iter()
                .any(|other| other.name.to_lowercase() == name)
        };
        let name = (1..)
            .map(|n| match n {
                1 => base.to_string(),
                n => format!("{base} {n}"),
            })
            .find(|name| !taken(name))
            .expect("some number is free");
        let is_default = profiles.iter().all(|other| other.actions.is_empty());

        let mut tx = self.db.begin().await?;
        let profile_id: i64 = sqlx::query_scalar(
            "INSERT INTO profiles (project_id, name, is_default, restored) VALUES (?, ?, ?, 1)
             RETURNING id",
        )
        .bind(project_id)
        .bind(&name)
        .bind(is_default)
        .fetch_one(&mut *tx)
        .await?;
        for (position, item) in actions.iter().enumerate() {
            sqlx::query(
                "INSERT INTO actions (profile_id, position, name, kind, target, app, args, folder)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(profile_id)
            .bind(position as i64)
            .bind(&item.name)
            .bind(item.kind)
            .bind(&item.target)
            .bind(&item.app)
            .bind(&item.args)
            .bind(&item.folder)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(name)
    }

    /// Deleting the default leaves none, so Resume opens the folder until the user picks another.
    pub async fn delete_profile(&self, project_id: i64, profile_id: i64) -> Result<()> {
        self.active_root(project_id).await?;
        sqlx::query("DELETE FROM profiles WHERE id = ? AND project_id = ?")
            .bind(profile_id)
            .bind(project_id)
            .execute(&self.db)
            .await?;
        Ok(())
    }

    /// Opens the chosen profile, or the default one. Without either, opens the project folder.
    /// `selected` limits this run to some of the profile's actions; the others are skipped.
    ///
    /// Every action is checked before the first one runs. If any is blocked, nothing opens and
    /// the list comes back for review, unless the user already chose to `run_available`.
    /// A restored or imported profile always comes back for review the first time.
    pub async fn resume(
        &self,
        project_id: i64,
        profile_id: Option<i64>,
        selected: Option<Vec<i64>>,
        run_available: bool,
    ) -> Result<Vec<LaunchItem>> {
        let root = self.accessible_root(project_id).await?;
        let plan = self.plan(&root, project_id, profile_id, selected).await?;
        let Some((profile, checks)) = plan else {
            self.platform.open_folder(&root)?;
            self.start_session(project_id, &root).await?;
            return Ok(Vec::new());
        };
        let blocked = checks.iter().any(|(item, _)| item.state == State::Blocked);
        if !run_available && (blocked || profile.restored) {
            return Ok(review(&profile, checks));
        }
        let items = self.run(&root, checks).await;
        if profile.restored {
            sqlx::query("UPDATE profiles SET restored = 0 WHERE id = ?")
                .bind(profile.id)
                .execute(&self.db)
                .await?;
        }
        self.record(project_id, &profile.name, &items, false)
            .await?;
        if items.iter().any(|item| item.state == State::Requested) {
            self.start_session(project_id, &root).await?;
        }
        Ok(items)
    }

    /// A dry run of `resume`: the same checks, and nothing opens, runs or changes.
    pub async fn check_setup(
        &self,
        project_id: i64,
        profile_id: i64,
        selected: Vec<i64>,
    ) -> Result<Vec<LaunchItem>> {
        let root = self.accessible_root(project_id).await?;
        let plan = self.plan(&root, project_id, Some(profile_id), Some(selected));
        let (profile, checks) = plan.await?.ok_or(AppError::NotFound)?;
        Ok(review(&profile, checks))
    }

    /// The profile and a check of each action in stored order, or `None` when there is no
    /// profile to run. Actions left out of `selected` are not checked.
    async fn plan(
        &self,
        root: &Path,
        project_id: i64,
        profile_id: Option<i64>,
        selected: Option<Vec<i64>>,
    ) -> Result<Option<(Profile, Vec<(LaunchItem, Option<Launch>)>)>> {
        let profiles = self.setup(project_id).await?.profiles;
        let profile = match profile_id {
            Some(id) => Some(
                profiles
                    .into_iter()
                    .find(|profile| profile.id == id)
                    .ok_or(AppError::Invalid("This profile no longer exists."))?,
            ),
            None => profiles.into_iter().find(|profile| profile.is_default),
        };
        let Some(profile) = profile else {
            return Ok(None);
        };
        if profile.actions.is_empty() {
            return Err(AppError::Invalid("This profile has no actions yet."));
        }
        if let Some(ids) = &selected {
            let known: HashSet<i64> = profile.actions.iter().map(|action| action.id).collect();
            let chosen: HashSet<i64> = ids.iter().copied().collect();
            // A removed action, or one from another profile, means the choice was made on an older list.
            if chosen.len() != ids.len() || !chosen.is_subset(&known) {
                return Err(AppError::Invalid(
                    "This profile changed since you chose its actions. Check it again.",
                ));
            }
            if chosen.is_empty() {
                return Err(AppError::Invalid("Choose at least one action to run."));
            }
        }
        let checks = profile
            .actions
            .iter()
            .map(|action| match &selected {
                Some(ids) if !ids.contains(&action.id) => {
                    (launch_item(action, State::Excluded), None)
                }
                _ => check(root, action),
            })
            .collect();
        Ok(Some((profile, checks)))
    }

    /// Keeps what this run did. A retry updates its own actions in the last run of that profile.
    async fn record(
        &self,
        project_id: i64,
        profile: &str,
        items: &[LaunchItem],
        retry: bool,
    ) -> Result<()> {
        let mut records: Vec<RunRecord> = items.iter().map(RunRecord::from).collect();
        let last = self.last_run(project_id).await?;
        if let Some(last) = last.filter(|last| retry && last.profile == profile) {
            let mut merged = last.items.0;
            for record in records {
                match merged
                    .iter_mut()
                    .find(|old| old.action_id == record.action_id)
                {
                    Some(old) => *old = record,
                    None => merged.push(record),
                }
            }
            records = merged;
        }
        sqlx::query(
            "INSERT INTO last_runs (project_id, ran_at, profile, items) VALUES (?, ?, ?, ?)
             ON CONFLICT (project_id) DO UPDATE
             SET ran_at = excluded.ran_at, profile = excluded.profile, items = excluded.items",
        )
        .bind(project_id)
        .bind(now_ms())
        .bind(profile)
        .bind(Json(records))
        .execute(&self.db)
        .await?;
        Ok(())
    }

    pub async fn last_run(&self, project_id: i64) -> Result<Option<LastRun>> {
        Ok(
            sqlx::query_as("SELECT ran_at, profile, items FROM last_runs WHERE project_id = ?")
                .bind(project_id)
                .fetch_optional(&self.db)
                .await?,
        )
    }

    /// Runs single actions again, after a failure or when the user asks. The rest stay untouched.
    pub async fn run_actions(
        &self,
        project_id: i64,
        action_ids: Vec<i64>,
    ) -> Result<Vec<LaunchItem>> {
        let root = self.accessible_root(project_id).await?;
        let actions = self.actions(project_id).await?;
        let profile: Option<String> = match actions.iter().find(|a| action_ids.contains(&a.id)) {
            Some(action) => {
                sqlx::query_scalar("SELECT name FROM profiles WHERE id = ?")
                    .bind(action.profile_id)
                    .fetch_optional(&self.db)
                    .await?
            }
            None => None,
        };
        let checks: Vec<_> = actions
            .iter()
            .filter(|action| action_ids.contains(&action.id))
            .map(|action| check(&root, action))
            .collect();
        if checks.len() != action_ids.len() {
            return Err(AppError::Invalid(
                "This action is no longer in the profile. Resume again to use the current one.",
            ));
        }
        let items = self.run(&root, checks).await;
        if let Some(profile) = profile {
            self.record(project_id, &profile, &items, true).await?;
        }
        Ok(items)
    }

    /// `seen` is what the approval showed. Anything else means the command changed meanwhile.
    pub async fn approve_command(
        &self,
        project_id: i64,
        action_id: i64,
        seen: Command,
    ) -> Result<()> {
        let root = self.accessible_root(project_id).await?;
        let actions = self.actions(project_id).await?;
        let current = actions
            .iter()
            .find(|action| action.id == action_id && action.item.kind == Kind::Command)
            .map(|action| resolve(&root, &action.item))
            .transpose()?;
        match current {
            Some(Launch::Start(command)) if command == seen => {
                sqlx::query("UPDATE actions SET approved = ? WHERE id = ?")
                    .bind(fingerprint(&command))
                    .bind(action_id)
                    .execute(&self.db)
                    .await?;
                Ok(())
            }
            _ => Err(AppError::Invalid(
                "This command changed. Resume again to review it.",
            )),
        }
    }

    /// Lists what would follow the project to `folder`, with a problem for each missing target.
    pub async fn preview_relink(&self, project_id: i64, folder: &str) -> Result<Vec<Resource>> {
        let folder = Path::new(folder);
        check_folder(folder)?;
        let resources = self.resources(project_id).await?.into_iter();
        let actions = self.actions(project_id).await?.into_iter();
        Ok(resources
            .map(|resource| (resource.id, resource.item))
            .chain(
                actions
                    .filter(|action| action.resource_id.is_none())
                    .map(|action| (action.id, action.item)),
            )
            .filter(|(_, item)| follows_project(item))
            .map(|(id, item)| Resource {
                id,
                problem: resolve(folder, &item).err().map(|error| error.to_string()),
                item,
                tracked: false,
            })
            .collect())
    }

    async fn resources(&self, project_id: i64) -> Result<Vec<Resource>> {
        Ok(sqlx::query_as(
            "SELECT id, name, kind, target, app, '[]' AS args, '' AS folder, tracked
             FROM resources WHERE project_id = ? ORDER BY id",
        )
        .bind(project_id)
        .fetch_all(&self.db)
        .await?)
    }

    async fn actions(&self, project_id: i64) -> Result<Vec<Action>> {
        Ok(sqlx::query_as(
            "SELECT a.id, a.profile_id, a.resource_id, a.approved,
                    coalesce(r.name, a.name) AS name, coalesce(r.kind, a.kind) AS kind,
                    coalesce(r.target, a.target) AS target, coalesce(r.app, a.app) AS app,
                    coalesce(a.args, '[]') AS args, coalesce(a.folder, '') AS folder
             FROM actions a
             JOIN profiles p ON p.id = a.profile_id
             LEFT JOIN resources r ON r.id = a.resource_id
             WHERE p.project_id = ?
             ORDER BY a.profile_id, a.position",
        )
        .bind(project_id)
        .fetch_all(&self.db)
        .await?)
    }

    /// One failure doesn't stop the actions after it.
    async fn run(&self, root: &Path, checks: Vec<(LaunchItem, Option<Launch>)>) -> Vec<LaunchItem> {
        let mut items = Vec::new();
        for (mut item, launch) in checks {
            item.state = match launch {
                None if item.state == State::Excluded => State::Excluded,
                None => State::Skipped,
                Some(launch) => match self.dispatch(root, &launch).await {
                    Ok(()) => State::Requested,
                    Err(error) => {
                        item.message = Some(error.to_string());
                        State::Failed
                    }
                },
            };
            items.push(item);
        }
        items
    }

    async fn dispatch(&self, root: &Path, launch: &Launch) -> Result<()> {
        Ok(match launch {
            Launch::Open(target) => self.platform.open(target),
            Launch::Folder(folder) => self.platform.open_folder(folder),
            Launch::Terminal => return self.terminal(root).await,
            Launch::Start(command) => self.platform.start(command),
        }?)
    }
}

fn find_resource(resources: &[Resource], id: i64) -> Result<&Resource> {
    resources
        .iter()
        .find(|resource| resource.id == id)
        .ok_or(AppError::Invalid("This resource no longer exists."))
}

async fn clear_empty_defaults(db: &mut SqliteConnection) -> Result<()> {
    sqlx::query(
        "UPDATE profiles SET is_default = 0
         WHERE is_default = 1 AND id NOT IN (SELECT profile_id FROM actions)",
    )
    .execute(db)
    .await?;
    Ok(())
}

fn launch_item(action: &Action, state: State) -> LaunchItem {
    LaunchItem {
        action_id: action.id,
        name: action.item.name.clone(),
        kind: action.item.kind,
        target: action.item.target.clone(),
        state,
        message: None,
        command: None,
        detail: None,
    }
}

/// The checked actions as a list to review. Nothing in it has run.
fn review(profile: &Profile, checks: Vec<(LaunchItem, Option<Launch>)>) -> Vec<LaunchItem> {
    let mut items: Vec<_> = checks.into_iter().map(|(item, _)| item).collect();
    if profile.restored {
        for item in items.iter_mut().filter(|item| item.state == State::Ready) {
            item.message = Some("This came from a file. Check it before it first runs.".into());
        }
    }
    items
}

/// Checks one action without opening anything. A blocked action comes back without a launch.
fn check(root: &Path, action: &Action) -> (LaunchItem, Option<Launch>) {
    let mut item = launch_item(action, State::Blocked);
    match resolve(root, &action.item) {
        Err(error) => item.message = Some(error.to_string()),
        Ok(Launch::Start(command))
            if action.item.kind == Kind::Command
                && action.approved.as_deref() != Some(&fingerprint(&command)) =>
        {
            item.message = Some("Review this command before it runs.".into());
            item.command = Some(command);
        }
        Ok(launch) => {
            item.state = State::Ready;
            item.detail = describe(action.item.kind, &launch);
            return (item, Some(launch));
        }
    }
    (item, None)
}

/// What Windows will be asked to open. Command arguments stay in the approval.
fn describe(kind: Kind, launch: &Launch) -> Option<String> {
    match launch {
        Launch::Open(target) => Some(target.clone()),
        Launch::Folder(folder) => Some(folder.display().to_string()),
        Launch::Terminal => None,
        Launch::Start(Command {
            program, folder, ..
        }) if kind == Kind::Command => Some(format!("{program} in {folder}")),
        Launch::Start(Command { program, args, .. }) => Some(match args.as_slice() {
            [target] => format!("{target} with {program}"),
            _ => program.clone(),
        }),
    }
}

/// Any change to the program, its arguments or its folder gives different text.
fn fingerprint(command: &Command) -> String {
    serde_json::to_string(command).expect("strings always serialize")
}

/// Finds what the item points at, starting from the project folder, and checks that it can open.
pub(crate) fn resolve(root: &Path, item: &Item) -> Result<Launch> {
    match item.kind {
        Kind::Link => Ok(Launch::Open(web_link(&item.target)?)),
        Kind::Terminal => Ok(Launch::Terminal),
        Kind::App => start(program(root, &item.target)?, Vec::new()),
        Kind::Command => {
            let folder = locate(root, &item.folder);
            check_folder(&folder)?;
            Ok(Launch::Start(Command {
                program: program(root, &item.target)?,
                args: item.args.0.clone(),
                folder: path_text(folder)?,
            }))
        }
        Kind::File => {
            let file = locate(root, &item.target);
            if !file.is_file() {
                return Err(AppError::TargetMissing(file.display().to_string()));
            }
            match &item.app {
                Some(app) => start(program(root, app)?, vec![path_text(file)?]),
                None if has_extension(&file, RUNNABLE) => Err(AppError::Invalid(
                    "Windows would run this file instead of showing it. Choose an app to open it with.",
                )),
                None => Ok(Launch::Open(path_text(file)?)),
            }
        }
        Kind::Folder => {
            let folder = locate(root, &item.target);
            check_folder(&folder)?;
            match &item.app {
                Some(app) => start(program(root, app)?, vec![path_text(folder)?]),
                None => Ok(Launch::Folder(folder)),
            }
        }
    }
}

/// An app starts in its own folder, as it would from its shortcut.
fn start(program: String, args: Vec<String>) -> Result<Launch> {
    let folder = Path::new(&program).parent().unwrap_or(Path::new(""));
    let folder = path_text(folder.to_owned())?;
    Ok(Launch::Start(Command {
        program,
        args,
        folder,
    }))
}

/// Joining an absolute path replaces the root, so both stored forms go through here.
pub(crate) fn locate(root: &Path, stored: &str) -> PathBuf {
    root.join(stored).components().collect()
}

/// Files that Windows executes when they are "opened".
const RUNNABLE: &[&str] = &[
    "exe", "com", "bat", "cmd", "scr", "pif", "msi", "msp", "ps1", "vbs", "vbe", "js", "jse",
    "wsf", "wsh", "hta", "cpl", "msc", "reg", "lnk", "url", "jar",
];

/// These run whatever text they are given, which would make an approval meaningless.
const INTERPRETERS: &[&str] = &[
    "cmd",
    "powershell",
    "powershell_ise",
    "pwsh",
    "wscript",
    "cscript",
    "mshta",
    "rundll32",
    "regsvr32",
    "bash",
    "sh",
    "wsl",
    "wt",
];

fn has_extension(path: &Path, extensions: &[&str]) -> bool {
    path.extension()
        .is_some_and(|found| extensions.iter().any(|e| found.eq_ignore_ascii_case(e)))
}

fn program(root: &Path, stored: &str) -> Result<String> {
    let program = locate(root, stored);
    // Apps from the Microsoft Store are links that only Windows can follow, so don't follow them.
    if !fs::symlink_metadata(&program).is_ok_and(|found| !found.is_dir()) {
        return Err(AppError::TargetMissing(program.display().to_string()));
    }
    if !has_extension(&program, &["exe"]) {
        return Err(AppError::Invalid("Choose a program that ends in .exe."));
    }
    if program.file_stem().is_some_and(|stem| {
        INTERPRETERS
            .iter()
            .any(|name| stem.eq_ignore_ascii_case(name))
    }) {
        return Err(AppError::Invalid(
            "UnFold doesn't run command shells. Choose the program itself, or use a Terminal action.",
        ));
    }
    path_text(program)
}

fn web_link(text: &str) -> Result<String> {
    let link = Url::parse(text.trim())
        .ok()
        .filter(|link| matches!(link.scheme(), "http" | "https"))
        .ok_or(AppError::Invalid(
            "Enter a web address that starts with http:// or https://.",
        ))?;
    if !link.username().is_empty() || link.password().is_some() {
        return Err(AppError::Invalid(
            "Remove the user name and password from this address.",
        ));
    }
    Ok(link.into())
}

/// Cleans up what the user entered and checks it, unless it still says what was saved before.
/// That exception lets someone rename an item while its drive is disconnected.
pub(crate) fn checked(root: &Path, item: Item, previous: Option<&Item>) -> Result<Item> {
    let item = cleaned(root, item)?;
    let renamed = previous.map(|old| Item {
        name: item.name.clone(),
        ..old.clone()
    });
    if renamed.as_ref() != Some(&item) {
        resolve(root, &item)?;
    }
    Ok(item)
}

/// Puts what the user entered in its stored form, without checking that the target exists.
fn cleaned(root: &Path, mut item: Item) -> Result<Item> {
    item.name = item.name.trim().into();
    if item.name.is_empty() {
        return Err(AppError::Invalid("Enter a name."));
    }
    match item.kind {
        Kind::Link => item.target = web_link(&item.target)?,
        Kind::Terminal => item.target.clear(),
        _ => item.target = stored(root, &item.target)?,
    }
    item.app = match item.app {
        Some(app) if matches!(item.kind, Kind::File | Kind::Folder) => Some(stored(root, &app)?),
        _ => None,
    };
    if item.kind == Kind::Command {
        item.folder = stored(root, &item.folder)?;
        item.args.0.retain(|arg| !arg.trim().is_empty());
    } else {
        item.folder.clear();
        item.args.0.clear();
    }
    Ok(item)
}

/// The form a path is saved in: relative inside the project, absolute outside.
fn stored(root: &Path, input: &str) -> Result<String> {
    if input.trim().is_empty() {
        return Err(AppError::Invalid("Choose what to open."));
    }
    let path = path::absolute(root.join(input.trim()))?;
    path_text(relative_to(root, &path).unwrap_or(path))
}

/// Like `strip_prefix`, but ignores case as Windows does. The root itself becomes `.`.
fn relative_to(root: &Path, path: &Path) -> Option<PathBuf> {
    let lowercase = |part: path::Component| part.as_os_str().to_string_lossy().to_lowercase();
    let mut rest = path.components();
    for part in root.components() {
        if lowercase(rest.next()?) != lowercase(part) {
            return None;
        }
    }
    let rest = rest.as_path();
    Some(if rest.as_os_str().is_empty() {
        ".".into()
    } else {
        rest.into()
    })
}

fn follows_project(item: &Item) -> bool {
    let relative = |path: &str| Path::new(path).is_relative();
    match item.kind {
        Kind::Link | Kind::Terminal => false,
        Kind::Command => relative(&item.target) || relative(&item.folder),
        _ => relative(&item.target) || item.app.as_deref().is_some_and(relative),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::{FakePlatform, folder, new_project, open};
    use tempfile::TempDir;

    /// A project in `root` with a few files. The "programs" are empty and never run.
    struct Bench {
        dir: TempDir,
        root: PathBuf,
        platform: FakePlatform,
        library: Library,
        project: i64,
    }

    impl Bench {
        async fn new() -> Self {
            let dir = TempDir::new().unwrap();
            let root = folder(&dir, "Été à Paris");
            for name in ["notes.pdf", "site.exe"] {
                fs::write(root.join(name), "").unwrap();
            }
            for name in ["editor.exe", "broken.exe", "cmd.exe", "run.bat"] {
                fs::write(dir.path().join(name), "").unwrap();
            }
            let platform = FakePlatform::default();
            let library = open(&dir, &platform).await;
            let project = library.create_project(new_project(&root), "").await;
            let project = project.unwrap();
            Bench {
                dir,
                root,
                platform,
                library,
                project,
            }
        }

        fn outside(&self, name: &str) -> String {
            path_text(self.dir.path().join(name)).unwrap()
        }

        /// Saves a profile and returns it as stored.
        async fn profile(&self, id: Option<i64>, name: &str, actions: Vec<ActionForm>) -> Profile {
            let form = ProfileForm {
                name: name.into(),
                // Like the editor, saving the same profile again keeps it the default.
                is_default: id.is_some(),
                actions,
            };
            self.library
                .save_profile(self.project, id, form)
                .await
                .unwrap();
            let profiles = self.library.setup(self.project).await.unwrap().profiles;
            profiles.into_iter().find(|p| p.name == name).unwrap()
        }

        async fn resume(&self, profile: Option<i64>, run_available: bool) -> Vec<LaunchItem> {
            self.library
                .resume(self.project, profile, None, run_available)
                .await
                .unwrap()
        }

        /// What was requested since the last call, without the temporary folder.
        fn requests(&self) -> Vec<String> {
            let mut calls = self.platform.calls_mut();
            calls
                .drain(..)
                .map(|(kind, target)| {
                    let target = target.display().to_string();
                    let start = format!("{}\\", self.dir.path().display());
                    format!("{kind} {}", target.replace(&start, ""))
                })
                .collect()
        }
    }

    fn item(kind: Kind, target: &str) -> Item {
        Item {
            name: format!("{kind:?} {target}"),
            kind,
            target: target.into(),
            app: None,
            args: Json(Vec::new()),
            folder: ".".into(),
        }
    }

    fn action(kind: Kind, target: &str) -> ActionForm {
        ActionForm {
            id: None,
            resource_id: None,
            item: item(kind, target),
        }
    }

    /// The editor sends saved actions back like this.
    fn edit(action: Action) -> ActionForm {
        ActionForm {
            id: Some(action.id),
            resource_id: action.resource_id,
            item: action.item,
        }
    }

    fn states(items: &[LaunchItem]) -> Vec<State> {
        items.iter().map(|item| item.state).collect()
    }

    #[tokio::test]
    async fn a05_a_one_time_profile_leaves_the_default_alone() {
        let bench = Bench::new().await;
        let link = |port| action(Kind::Link, &format!("http://localhost:{port}"));
        let development = bench.profile(None, "Development", vec![link(3000)]).await;
        let testing = bench.profile(None, "Testing", vec![link(4000)]).await;
        assert!(development.is_default && !testing.is_default);

        bench.resume(Some(testing.id), false).await;
        assert_eq!(bench.requests(), ["open http://localhost:4000/"]);
        bench.resume(None, false).await;
        assert_eq!(bench.requests(), ["open http://localhost:3000/"]);

        // Names are unique in a project, whatever their case.
        let form = ProfileForm {
            name: " testing ".into(),
            is_default: false,
            actions: Vec::new(),
        };
        let result = bench.library.save_profile(bench.project, None, form).await;
        assert!(matches!(result, Err(AppError::Invalid(_))));

        // Without the default, Resume falls back to the folder until another is chosen.
        let (library, project) = (&bench.library, bench.project);
        library
            .delete_profile(project, development.id)
            .await
            .unwrap();
        assert!(bench.resume(None, false).await.is_empty());
        assert_eq!(bench.requests(), ["folder Été à Paris"]);
        let actions = testing.actions.into_iter().map(edit).collect();
        bench.profile(Some(testing.id), "Testing", actions).await;
        bench.resume(None, false).await;
        assert_eq!(bench.requests(), ["open http://localhost:4000/"]);
    }

    #[tokio::test]
    async fn a06_relinking_moves_project_targets_only() {
        let bench = Bench::new().await;
        let (library, project) = (&bench.library, bench.project);
        let notes = path_text(bench.root.join("notes.pdf")).unwrap();
        // Windows ignores case, so this is still inside the project.
        let root = path_text(bench.root.clone()).unwrap().to_uppercase();
        let mut in_editor = action(Kind::Folder, &root);
        in_editor.item.app = Some(bench.outside("editor.exe"));
        let actions = vec![action(Kind::File, &notes), in_editor];
        let saved = bench.profile(None, "Development", actions).await;
        assert_eq!(saved.actions[0].item.target, "notes.pdf");
        assert_eq!(saved.actions[1].item.target, ".");

        let moved = bench.dir.path().join("moved");
        fs::rename(&bench.root, &moved).unwrap();
        let blocked = library.resume(project, None, None, true).await;
        assert!(matches!(blocked, Err(AppError::FolderMissing(_))));
        assert!(bench.requests().is_empty());

        let preview = library.preview_relink(project, moved.to_str().unwrap());
        let preview = preview.await.unwrap();
        assert_eq!(preview.len(), 2);
        assert!(preview.iter().all(|found| found.problem.is_none()));
        fs::remove_file(moved.join("notes.pdf")).unwrap();
        let preview = library.preview_relink(project, moved.to_str().unwrap());
        assert!(preview.await.unwrap()[0].problem.is_some());
        fs::write(moved.join("notes.pdf"), "").unwrap();

        library
            .update_project(project, new_project(&moved))
            .await
            .unwrap();
        bench.resume(None, false).await;
        let editor = "start editor.exe|moved";
        assert_eq!(bench.requests(), [r"open moved\notes.pdf", editor]);
    }

    #[tokio::test]
    async fn a07_available_actions_run_and_a_repair_retries_only_itself() {
        let bench = Bench::new().await;
        let editor = bench.outside("editor.exe");
        let actions = vec![
            action(Kind::App, &editor),
            action(Kind::File, "notes.pdf"),
            action(Kind::Link, "https://example.com"),
        ];
        let saved = bench.profile(None, "Analysis", actions).await;
        fs::remove_file(&editor).unwrap();

        use State::*;
        let review = bench.resume(None, false).await;
        assert_eq!(states(&review), [Blocked, Ready, Ready]);
        assert!(bench.requests().is_empty());

        let results = bench.resume(None, true).await;
        assert_eq!(states(&results), [Skipped, Requested, Requested]);
        let expected = [r"open Été à Paris\notes.pdf", "open https://example.com/"];
        assert_eq!(bench.requests(), expected);

        // Pointing the same action at another app keeps its ID, so it can be retried.
        let missing = saved.actions[0].id;
        let mut actions: Vec<_> = saved.actions.into_iter().map(edit).collect();
        actions[0].item.target = "site.exe".into();
        bench.profile(Some(saved.id), "Analysis", actions).await;
        let retry = bench.library.run_actions(bench.project, vec![missing]);
        assert_eq!(states(&retry.await.unwrap()), [Requested]);
        assert_eq!(bench.requests(), [r"start Été à Paris\site.exe"]);
    }

    #[tokio::test]
    async fn a08_a_failed_app_does_not_stop_the_others() {
        let bench = Bench::new().await;
        let actions = vec![
            action(Kind::App, &bench.outside("broken.exe")),
            action(Kind::Terminal, ""),
        ];
        bench.profile(None, "Development", actions).await;
        let results = bench.resume(None, false).await;
        assert_eq!(states(&results), [State::Failed, State::Requested]);
        assert!(results[0].message.as_ref().unwrap().contains("damaged"));
        assert_eq!(
            bench.requests(),
            ["start broken.exe", "terminal Été à Paris"]
        );
    }

    #[tokio::test]
    async fn a09_a_changed_command_needs_a_new_approval() {
        let bench = Bench::new().await;
        let (library, project) = (&bench.library, bench.project);
        let mut serve = action(Kind::Command, "site.exe");
        serve.item.args.0 = vec!["--port".into(), "30 & del *".into()];
        let saved = bench.profile(None, "Development", vec![serve]).await;
        let id = saved.actions[0].id;

        let review = bench.resume(None, false).await.remove(0);
        let command = review.command.unwrap();
        assert_eq!(Path::new(&command.program), bench.root.join("site.exe"));
        assert_eq!(Path::new(&command.folder), bench.root);
        library
            .approve_command(project, id, command.clone())
            .await
            .unwrap();
        bench.resume(None, false).await;
        // The argument stays one argument, whatever characters it holds.
        let request = r"start Été à Paris\site.exe|--port|30 & del *";
        assert_eq!(bench.requests(), [request]);

        // Saving the profile without touching the command keeps the approval.
        let actions: Vec<_> = saved.actions.into_iter().map(edit).collect();
        let saved = bench.profile(Some(saved.id), "Development", actions).await;
        bench.resume(None, false).await;
        assert_eq!(bench.requests(), [request]);

        let mut actions: Vec<_> = saved.actions.into_iter().map(edit).collect();
        actions[0].item.args.0[1] = "4000".into();
        bench.profile(Some(saved.id), "Development", actions).await;
        for run_available in [false, true] {
            let items = bench.resume(None, run_available).await;
            assert!(items[0].command.is_some());
        }
        library.run_actions(project, vec![id]).await.unwrap();
        // Approving the old text doesn't approve the new one.
        assert!(library.approve_command(project, id, command).await.is_err());
        assert!(bench.requests().is_empty());
    }

    #[tokio::test]
    async fn unsafe_or_missing_targets_are_rejected() {
        let bench = Bench::new().await;
        for (kind, target) in [
            (Kind::Link, "javascript:alert(1)"),
            (Kind::Link, "file:///C:/Windows/notepad.exe"),
            (Kind::Link, "localhost:3000"),
            (Kind::Link, "https://me:secret@example.com"),
            (Kind::File, &bench.outside("run.bat")),
            (Kind::File, "site.exe"),
            (Kind::File, "missing.pdf"),
            (Kind::File, ""),
            (Kind::Folder, "notes.pdf"),
            (Kind::App, "notes.pdf"),
            (Kind::App, &bench.outside("cmd.exe")),
            (Kind::Command, &bench.outside("CMD.EXE")),
            (Kind::Command, &bench.outside("run.bat")),
        ] {
            let form = ProfileForm {
                name: "Bad".into(),
                is_default: false,
                actions: vec![action(kind, target)],
            };
            let result = bench.library.save_profile(bench.project, None, form).await;
            assert!(result.is_err(), "{kind:?} {target} was accepted");
        }
        let setup = bench.library.setup(bench.project).await.unwrap();
        assert!(setup.profiles.is_empty());
    }

    #[tokio::test]
    async fn removing_a_used_resource_needs_a_decision() {
        let bench = Bench::new().await;
        let (library, project) = (&bench.library, bench.project);
        for target in ["https://example.com/a", "https://example.com/b"] {
            library
                .save_resource(project, None, item(Kind::Link, target))
                .await
                .unwrap();
        }
        let resources = library.setup(project).await.unwrap().resources;
        let [a, b] = [resources[0].id, resources[1].id];
        let mut uses_a = action(Kind::Link, "");
        uses_a.resource_id = Some(a);
        bench.profile(None, "Reading", vec![uses_a]).await;

        // A renamed resource is the same resource.
        let mut renamed = item(Kind::Link, "https://example.com/a");
        renamed.name = "Course page".into();
        library
            .save_resource(project, Some(a), renamed)
            .await
            .unwrap();
        assert_eq!(bench.resume(None, false).await[0].name, "Course page");
        assert_eq!(bench.requests(), ["open https://example.com/a"]);

        let undecided = library.remove_resource(project, a, None, false).await;
        assert!(matches!(undecided, Err(AppError::Invalid(_))));
        library
            .remove_resource(project, a, Some(b), false)
            .await
            .unwrap();
        bench.resume(None, false).await;
        assert_eq!(bench.requests(), ["open https://example.com/b"]);

        // The profile is left empty: it stays, but it's no longer the default.
        library
            .remove_resource(project, b, None, true)
            .await
            .unwrap();
        let profile = library.setup(project).await.unwrap().profiles.remove(0);
        assert!(profile.actions.is_empty() && !profile.is_default);
        assert!(
            library
                .resume(project, Some(profile.id), None, true)
                .await
                .is_err()
        );
        bench.resume(None, false).await;
        assert_eq!(bench.requests(), ["folder Été à Paris"]);
    }

    #[tokio::test]
    async fn an_archived_project_launches_nothing_and_removal_clears_its_setup() {
        let bench = Bench::new().await;
        let (library, project) = (&bench.library, bench.project);
        let link = item(Kind::Link, "https://example.com");
        library.save_resource(project, None, link).await.unwrap();
        let resource = library.setup(project).await.unwrap().resources[0].id;
        let mut uses_link = action(Kind::Link, "");
        uses_link.resource_id = Some(resource);
        let saved = bench.profile(None, "Reading", vec![uses_link]).await;

        library.set_archived(project, true).await.unwrap();
        let actions = vec![saved.actions[0].id];
        assert!(library.resume(project, None, None, true).await.is_err());
        assert!(library.run_actions(project, actions).await.is_err());
        assert!(library.open_resource(project, resource).await.is_err());
        assert!(bench.requests().is_empty());
        assert_eq!(library.setup(project).await.unwrap().profiles.len(), 1);

        library.remove_project(project).await.unwrap();
        let left: i64 = sqlx::query_scalar(
            "SELECT (SELECT count(*) FROM resources) + (SELECT count(*) FROM profiles)
                  + (SELECT count(*) FROM actions)",
        )
        .fetch_one(&library.db)
        .await
        .unwrap();
        assert_eq!(left, 0);
    }

    #[tokio::test]
    async fn a_shared_profile_imports_unapproved_and_for_review() {
        let bench = Bench::new().await;
        let (library, project) = (&bench.library, bench.project);
        let mut serve = action(Kind::Command, "site.exe");
        serve.item.args.0 = vec!["--port".into(), "4000".into()];
        let mut editor = action(Kind::Folder, ".");
        editor.item.app = Some(bench.outside("editor.exe"));
        let link = action(Kind::Link, "http://localhost:4000/");
        let saved = bench.profile(None, "Dev", vec![serve, editor, link]).await;
        let review = bench.resume(None, false).await.remove(0);
        let command = review.command.unwrap();
        library
            .approve_command(project, saved.actions[0].id, command)
            .await
            .unwrap();

        let file = bench.dir.path().join("Dev.json");
        library
            .export_profile(project, saved.id, &file)
            .await
            .unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert!(!text.contains("approved") && text.contains("\"target\": \"site.exe\""));
        let missing = text.replace("editor.exe", "elsewhere.exe");
        fs::write(&file, missing).unwrap();

        assert_eq!(
            library.import_profile(project, &file).await.unwrap(),
            "Dev 2"
        );
        let profiles = library.setup(project).await.unwrap().profiles;
        let imported = profiles.iter().find(|p| p.name == "Dev 2").unwrap();
        assert!(!imported.is_default, "Dev stays the default");
        let items = bench.resume(Some(imported.id), false).await;
        assert_eq!(
            states(&items),
            [State::Blocked, State::Blocked, State::Ready]
        );
        assert!(items[0].command.is_some(), "approvals don't travel");
        assert!(items[2].message.is_some());
        assert!(
            bench.requests().is_empty(),
            "importing and reviewing open nothing"
        );

        let bad = [
            "{}".to_string(),
            text.replace("\"version\": 1", "\"version\": 2"),
            text.replace("site.exe", &bench.outside("cmd.exe").replace('\\', "\\\\")),
            text.replace("http://localhost:4000/", "file:///C:/Windows"),
        ];
        for content in bad {
            fs::write(&file, content).unwrap();
            let error = library.import_profile(project, &file).await.unwrap_err();
            assert!(matches!(error, AppError::ProfileFile(_)), "{error}");
        }
        assert_eq!(library.setup(project).await.unwrap().profiles.len(), 2);
    }

    #[tokio::test]
    async fn m4_a_one_time_choice_runs_only_the_selected_actions() {
        use State::*;
        let bench = Bench::new().await;
        let (library, project) = (&bench.library, bench.project);
        let notes = path_text(bench.root.join("notes.pdf")).unwrap();
        let writing = vec![action(Kind::Link, "http://localhost:3000")];
        let writing = bench.profile(None, "Writing", writing).await;
        let analysis = vec![
            action(Kind::File, &notes),
            action(Kind::App, &bench.outside("editor.exe")),
            action(Kind::Link, "https://example.org"),
        ];
        let analysis = bench.profile(None, "Analysis", analysis).await;
        let ids: Vec<i64> = analysis.actions.iter().map(|a| a.id).collect();
        let activity = || async { library.projects().await.unwrap()[0].last_activity_at };
        let before = activity().await;
        // The app is left out. The order sent doesn't matter: stored order wins.
        let chosen = vec![ids[2], ids[0]];
        let resume = |run_available| {
            library.resume(
                project,
                Some(analysis.id),
                Some(chosen.clone()),
                run_available,
            )
        };

        // Check setup shows what would open, and opens, records and touches nothing.
        let checked = library.check_setup(project, analysis.id, chosen.clone());
        let checked = checked.await.unwrap();
        assert_eq!(states(&checked), [Ready, Excluded, Ready]);
        assert_eq!(checked[0].detail.as_deref(), Some(notes.as_str()));
        assert!(bench.requests().is_empty());
        assert!(library.last_run(project).await.unwrap().is_none());
        assert_eq!(activity().await, before);

        // The file goes missing after the check: nothing opens and the new problem shows.
        fs::rename(bench.root.join("notes.pdf"), bench.root.join("away.pdf")).unwrap();
        assert_eq!(
            states(&resume(false).await.unwrap()),
            [Blocked, Excluded, Ready]
        );
        assert!(bench.requests().is_empty());
        // Running the rest takes the user's choice, and the app stays out.
        let items = resume(true).await.unwrap();
        assert_eq!(states(&items), [Skipped, Excluded, Requested]);
        assert_eq!(bench.requests(), ["open https://example.org/"]);

        let last = library.last_run(project).await.unwrap().unwrap();
        assert_eq!(last.profile, "Analysis");
        let kept: Vec<_> = last
            .items
            .0
            .iter()
            .map(|r| (r.action_id, r.state))
            .collect();
        assert_eq!(
            kept,
            [(ids[0], Skipped), (ids[1], Excluded), (ids[2], Requested)]
        );
        // A retry updates its own action in that record and nothing else.
        fs::rename(bench.root.join("away.pdf"), bench.root.join("notes.pdf")).unwrap();
        library.run_actions(project, vec![ids[0]]).await.unwrap();
        assert_eq!(bench.requests().len(), 1);
        let last = library.last_run(project).await.unwrap().unwrap();
        let kept: Vec<_> = last.items.0.iter().map(|r| r.state).collect();
        assert_eq!(kept, [Requested, Excluded, Requested]);

        // Writing is still the default.
        bench.resume(None, false).await;
        assert_eq!(bench.requests(), ["open http://localhost:3000/"]);

        // Choices made on an older list, or on another profile's actions, are refused.
        let writing_id = writing.actions[0].id;
        for stale in [vec![writing_id], vec![ids[0], ids[0]], vec![]] {
            let result = library.resume(project, Some(analysis.id), Some(stale.clone()), true);
            assert!(matches!(result.await, Err(AppError::Invalid(_))));
            let result = library.check_setup(project, analysis.id, stale);
            assert!(matches!(result.await, Err(AppError::Invalid(_))));
        }
        assert!(bench.requests().is_empty());

        // Without the project folder, nothing starts.
        fs::rename(&bench.root, bench.dir.path().join("moved")).unwrap();
        for run_available in [false, true] {
            let result = resume(run_available).await;
            assert!(matches!(result, Err(AppError::FolderMissing(_))));
        }
        assert!(
            library
                .check_setup(project, analysis.id, chosen.clone())
                .await
                .is_err()
        );
        assert!(bench.requests().is_empty());
    }

    #[tokio::test]
    async fn m4_moving_a_command_keeps_its_approval_and_editing_it_does_not() {
        let bench = Bench::new().await;
        let (library, project) = (&bench.library, bench.project);
        let mut serve = action(Kind::Command, "site.exe");
        serve.item.args.0 = vec!["--port".into(), "3000".into()];
        let link = action(Kind::Link, "http://localhost:3000");
        let saved = bench.profile(None, "Development", vec![serve, link]).await;
        let id = saved.actions[0].id;
        let review = bench.resume(None, false).await.remove(0);
        library
            .approve_command(project, id, review.command.unwrap())
            .await
            .unwrap();

        // Moved below the link, unchanged: still approved, and it runs second.
        let mut actions: Vec<_> = saved.actions.into_iter().map(edit).collect();
        actions.reverse();
        let saved = bench.profile(Some(saved.id), "Development", actions).await;
        let items = bench.resume(None, false).await;
        assert_eq!(states(&items), [State::Requested, State::Requested]);
        let start = r"start Été à Paris\site.exe|--port|3000";
        assert_eq!(bench.requests(), ["open http://localhost:3000/", start]);

        // A new argument needs a new approval.
        let mut actions: Vec<_> = saved.actions.into_iter().map(edit).collect();
        actions[1].item.args.0[1] = "4000".into();
        bench.profile(Some(saved.id), "Development", actions).await;
        let items = bench.resume(None, false).await;
        assert!(items[1].command.is_some());
        assert!(bench.requests().is_empty());
    }
}
