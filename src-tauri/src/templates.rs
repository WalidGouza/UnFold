//! Templates: a project's resources and launch profiles, saved to set up other projects.
//!
//! A template is one JSON document. Paths inside the project stay relative, so they follow
//! the new project's folder. History, decisions, approvals, activity, pins, status and run
//! records are never copied.

use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, types::Json};

use crate::{
    error::{AppError, Result},
    launch::{Item, Kind, checked, resolve},
    library::{Library, ProjectForm, insert_project, normalize_root, now_ms},
};

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
pub struct Body {
    pub resources: Vec<Item>,
    pub profiles: Vec<TemplateProfile>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateProfile {
    pub name: String,
    pub is_default: bool,
    pub actions: Vec<TemplateAction>,
}

/// Opens one of the template's resources, by position, or an item of its own.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TemplateAction {
    pub resource: Option<usize>,
    pub item: Option<Item>,
}

impl Body {
    /// Every action points at exactly one thing, and every resource it uses exists.
    pub fn is_consistent(&self) -> bool {
        self.profiles.iter().flat_map(|p| &p.actions).all(|action| {
            match (action.resource, &action.item) {
                (Some(index), None) => index < self.resources.len(),
                (None, Some(_)) => true,
                _ => false,
            }
        })
    }
}

#[derive(Debug, Serialize, FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub id: i64,
    pub name: String,
    pub category_id: Option<i64>,
    pub cover: i64,
}

/// One item of a project, as Save as template lists it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftItem {
    pub key: String,
    /// It points outside the project, at the web, or carries arguments: the user decides.
    pub review: bool,
    #[serde(flatten)]
    pub item: Item,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    Keep,
    /// Saved without its target, which each new project fills in.
    Slot,
    Omit,
}

/// How one template item resolves in a folder, before anything is created.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewItem {
    pub key: String,
    pub name: String,
    pub kind: Kind,
    pub target: String,
    pub problem: Option<String>,
    /// Profile actions that open this resource, and go if it's left out.
    pub used_by: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct TemplatePreview {
    /// The project that already uses this folder.
    pub duplicate: Option<String>,
    pub items: Vec<PreviewItem>,
}

fn needs_review(item: &Item) -> bool {
    let inside = |path: &str| Path::new(path).is_relative();
    match item.kind {
        Kind::Terminal => false,
        Kind::Link => true,
        Kind::Command => !inside(&item.target) || !inside(&item.folder) || !item.args.0.is_empty(),
        _ => !inside(&item.target) || item.app.as_deref().is_some_and(|app| !inside(app)),
    }
}

/// The item as the template keeps it, or `None` when it's left out.
fn choose(item: &Item, key: &str, choices: &HashMap<String, Choice>) -> Result<Option<Item>> {
    Ok(match choices.get(key) {
        Some(Choice::Omit) => None,
        Some(Choice::Slot) => Some(Item {
            target: String::new(),
            ..item.clone()
        }),
        Some(Choice::Keep) => Some(item.clone()),
        None if needs_review(item) => {
            return Err(AppError::Invalid(
                "Choose what to do with each item marked for review.",
            ));
        }
        None => Some(item.clone()),
    })
}

fn problem(root: &Path, item: &Item) -> Option<String> {
    if item.target.is_empty() && item.kind != Kind::Terminal {
        return Some("Choose what it opens in this project.".into());
    }
    resolve(root, item).err().map(|error| error.to_string())
}

/// The keys of every item a new project can fix or leave out.
fn keys(body: &Body) -> HashSet<String> {
    let resources = (0..body.resources.len()).map(|i| format!("r{i}"));
    let actions = body.profiles.iter().enumerate().flat_map(|(i, profile)| {
        let own = profile.actions.iter().enumerate();
        own.filter(|(_, action)| action.item.is_some())
            .map(move |(j, _)| format!("p{i}a{j}"))
    });
    resources.chain(actions).collect()
}

impl Library {
    pub async fn templates(&self) -> Result<Vec<Template>> {
        Ok(
            sqlx::query_as("SELECT id, name, category_id, cover FROM templates ORDER BY name")
                .fetch_all(&self.db)
                .await?,
        )
    }

    /// The project's resources and own profile actions, each marked when it needs a review.
    pub async fn template_draft(&self, project_id: i64) -> Result<Vec<DraftItem>> {
        let setup = self.setup(project_id).await?;
        let resources = setup.resources.into_iter().map(|resource| DraftItem {
            key: format!("r{}", resource.id),
            review: needs_review(&resource.item),
            item: resource.item,
        });
        let actions = setup
            .profiles
            .into_iter()
            .flat_map(|profile| profile.actions)
            .filter(|action| action.resource_id.is_none())
            .map(|action| DraftItem {
                key: format!("a{}", action.id),
                review: needs_review(&action.item),
                item: action.item,
            });
        Ok(resources.chain(actions).collect())
    }

    /// Saves the project's setup as a template. `choices` must cover every item that needs a
    /// review, and may leave out any other. Actions follow the resources they open.
    pub async fn save_template(
        &self,
        project_id: i64,
        name: &str,
        choices: HashMap<String, Choice>,
    ) -> Result<()> {
        let name = name.trim();
        if name.is_empty() {
            return Err(AppError::Invalid("Enter a template name."));
        }
        let (category_id, cover): (Option<i64>, i64) =
            sqlx::query_as("SELECT category_id, cover FROM projects WHERE id = ?")
                .bind(project_id)
                .fetch_optional(&self.db)
                .await?
                .ok_or(AppError::NotFound)?;
        let setup = self.setup(project_id).await?;

        let mut body = Body::default();
        let mut index = HashMap::new();
        for resource in &setup.resources {
            let key = format!("r{}", resource.id);
            if let Some(item) = choose(&resource.item, &key, &choices)? {
                index.insert(resource.id, body.resources.len());
                body.resources.push(item);
            }
        }
        for profile in &setup.profiles {
            let mut actions = Vec::new();
            for action in &profile.actions {
                actions.extend(match action.resource_id {
                    Some(id) => index.get(&id).map(|&i| TemplateAction {
                        resource: Some(i),
                        item: None,
                    }),
                    None => {
                        choose(&action.item, &format!("a{}", action.id), &choices)?.map(|item| {
                            TemplateAction {
                                resource: None,
                                item: Some(item),
                            }
                        })
                    }
                });
            }
            if !actions.is_empty() {
                body.profiles.push(TemplateProfile {
                    name: profile.name.clone(),
                    is_default: profile.is_default,
                    actions,
                });
            }
        }
        if body.resources.is_empty() && body.profiles.is_empty() {
            return Err(AppError::Invalid("Keep at least one item in the template."));
        }

        sqlx::query(
            "INSERT INTO templates (name, category_id, cover, created_at, body) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(name)
        .bind(category_id)
        .bind(cover)
        .bind(now_ms())
        .bind(Json(body))
        .execute(&self.db)
        .await
        .map_err(|error| match error {
            sqlx::Error::Database(error) if error.is_unique_violation() => {
                AppError::Invalid("Another template already has this name.")
            }
            error => error.into(),
        })?;
        Ok(())
    }

    /// Projects made from it keep their own copies.
    pub async fn delete_template(&self, template_id: i64) -> Result<()> {
        sqlx::query("DELETE FROM templates WHERE id = ?")
            .bind(template_id)
            .execute(&self.db)
            .await?;
        Ok(())
    }

    async fn template_body(&self, template_id: i64) -> Result<Body> {
        let body: Option<Json<Body>> =
            sqlx::query_scalar("SELECT body FROM templates WHERE id = ?")
                .bind(template_id)
                .fetch_optional(&self.db)
                .await?;
        body.map(|json| json.0)
            .ok_or(AppError::Invalid("This template no longer exists."))
    }

    /// How every item would resolve in `folder`. Reads only: nothing is created or opened.
    pub async fn preview_template(
        &self,
        template_id: i64,
        folder: &str,
    ) -> Result<TemplatePreview> {
        let body = self.template_body(template_id).await?;
        let root = normalize_root(folder)?;
        let duplicate = match self.reject_duplicate(&root, None).await {
            Ok(()) => None,
            Err(AppError::Duplicate { name, .. }) => Some(name),
            Err(error) => return Err(error),
        };

        let mut items = Vec::new();
        for (i, item) in body.resources.iter().enumerate() {
            let used_by = body.profiles.iter().flat_map(|profile| {
                let users = profile.actions.iter().filter(|a| a.resource == Some(i));
                users.map(|_| format!("{} › {}", profile.name, item.name))
            });
            items.push(PreviewItem {
                key: format!("r{i}"),
                name: item.name.clone(),
                kind: item.kind,
                target: item.target.clone(),
                problem: problem(&root, item),
                used_by: used_by.collect(),
            });
        }
        for (i, profile) in body.profiles.iter().enumerate() {
            for (j, action) in profile.actions.iter().enumerate() {
                let Some(item) = &action.item else { continue };
                items.push(PreviewItem {
                    key: format!("p{i}a{j}"),
                    name: format!("{} › {}", profile.name, item.name),
                    kind: item.kind,
                    target: item.target.clone(),
                    problem: problem(&root, item),
                    used_by: Vec::new(),
                });
            }
        }
        Ok(TemplatePreview { duplicate, items })
    }

    /// Creates a project with independent copies of the template's items. `fixes` gives a
    /// new target for an item, or `None` to leave it out. Every item must then resolve.
    /// Profiles wait for a review before they first run, and commands for a new approval.
    pub async fn create_from_template(
        &self,
        template_id: i64,
        form: ProjectForm,
        next_step: &str,
        fixes: HashMap<String, Option<String>>,
    ) -> Result<i64> {
        let body = self.template_body(template_id).await?;
        if !fixes.keys().all(|key| keys(&body).contains(key)) {
            return Err(AppError::Invalid(
                "This template changed. Choose the folder again.",
            ));
        }
        let new = self.check_new_project(form, next_step).await?;
        let root = Path::new(&new.root);
        let fix = |key: String, item: &Item| -> Result<Option<Item>> {
            let item = match fixes.get(&key) {
                Some(None) => return Ok(None),
                Some(Some(target)) => Item {
                    target: target.clone(),
                    ..item.clone()
                },
                None => item.clone(),
            };
            let name = item.name.clone();
            checked(root, item, None)
                .map(Some)
                .map_err(|error| AppError::Item {
                    name,
                    error: Box::new(error),
                })
        };

        let mut resources = Vec::new();
        for (i, item) in body.resources.iter().enumerate() {
            resources.push(fix(format!("r{i}"), item)?);
        }
        let mut profiles = Vec::new();
        for (i, profile) in body.profiles.iter().enumerate() {
            let mut actions = Vec::new();
            for (j, action) in profile.actions.iter().enumerate() {
                match (action.resource, &action.item) {
                    // An action leaves with the resource it opens.
                    (Some(r), _) if resources[r].is_some() => actions.push((Some(r), None)),
                    (None, Some(item)) => {
                        if let Some(item) = fix(format!("p{i}a{j}"), item)? {
                            actions.push((None, Some(item)));
                        }
                    }
                    _ => {}
                }
            }
            if !actions.is_empty() {
                profiles.push((profile, actions));
            }
        }

        let mut tx = self.db.begin().await?;
        let project_id = insert_project(&mut tx, &new).await?;
        let mut resource_ids = HashMap::new();
        for (i, item) in resources.iter().enumerate() {
            let Some(item) = item else { continue };
            let id: i64 = sqlx::query_scalar(
                "INSERT INTO resources (project_id, name, kind, target, app) VALUES (?, ?, ?, ?, ?)
                 RETURNING id",
            )
            .bind(project_id)
            .bind(&item.name)
            .bind(item.kind)
            .bind(&item.target)
            .bind(&item.app)
            .fetch_one(&mut *tx)
            .await?;
            resource_ids.insert(i, id);
        }
        let mut has_default = false;
        for (profile, actions) in profiles {
            let is_default = profile.is_default && !has_default;
            has_default |= is_default;
            let profile_id: i64 = sqlx::query_scalar(
                "INSERT INTO profiles (project_id, name, is_default, restored) VALUES (?, ?, ?, 1)
                 RETURNING id",
            )
            .bind(project_id)
            .bind(&profile.name)
            .bind(is_default)
            .fetch_one(&mut *tx)
            .await?;
            for (position, (resource, item)) in actions.iter().enumerate() {
                sqlx::query(
                    "INSERT INTO actions (profile_id, position, resource_id, name, kind, target, app, args, folder)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                )
                .bind(profile_id)
                .bind(position as i64)
                .bind(resource.map(|r| resource_ids[&r]))
                .bind(item.as_ref().map(|i| &i.name))
                .bind(item.as_ref().map(|i| i.kind))
                .bind(item.as_ref().map(|i| &i.target))
                .bind(item.as_ref().and_then(|i| i.app.as_ref()))
                .bind(item.as_ref().map(|i| &i.args))
                .bind(item.as_ref().map(|i| &i.folder))
                .execute(&mut *tx)
                .await?;
            }
        }
        tx.commit().await?;
        Ok(project_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        launch::{ActionForm, ProfileForm, State},
        library::{
            Pin, Status,
            tests::{FakePlatform, folder, new_project, open},
        },
    };
    use std::fs;
    use tempfile::TempDir;

    fn item(name: &str, kind: Kind, target: &str) -> Item {
        Item {
            name: name.into(),
            kind,
            target: target.into(),
            app: None,
            args: Json(Vec::new()),
            folder: String::new(),
        }
    }

    async fn resource_names(library: &Library, id: i64) -> Vec<String> {
        let setup = library.setup(id).await.unwrap();
        setup.resources.into_iter().map(|r| r.item.name).collect()
    }

    fn form(root: &Path, name: &str) -> ProjectForm {
        ProjectForm {
            name: name.into(),
            ..new_project(root)
        }
    }

    #[tokio::test]
    async fn m5_two_projects_from_one_template_stay_independent() {
        let dir = TempDir::new().unwrap();
        let platform = FakePlatform::default();
        let library = open(&dir, &platform).await;
        let statistics = folder(&dir, "Statistics");
        fs::write(statistics.join("syllabus.pdf"), "").unwrap();
        let handbook = dir.path().join("handbook.pdf");
        fs::write(&handbook, "").unwrap();
        let editor = dir.path().join("editor.exe");
        fs::write(&editor, "").unwrap();

        // A project with history, a pinned decision, a pin and an approval-free profile.
        let source = form(&statistics, "Statistics");
        let source = library
            .create_project(source, "Read chapter 1")
            .await
            .unwrap();
        let (syllabus, handbook_text) = (
            statistics.join("syllabus.pdf"),
            handbook.display().to_string(),
        );
        for resource in [
            item("Syllabus", Kind::File, syllabus.to_str().unwrap()),
            item("Handbook", Kind::File, &handbook_text),
            item("Course page", Kind::Link, "https://course.example.org"),
        ] {
            library.save_resource(source, None, resource).await.unwrap();
        }
        let resources = library.setup(source).await.unwrap().resources;
        let by_resource = |id: i64| ActionForm {
            id: None,
            resource_id: Some(id),
            item: item("", Kind::File, ""),
        };
        let own = |item| ActionForm {
            id: None,
            resource_id: None,
            item,
        };
        let actions = vec![
            by_resource(resources[0].id),
            by_resource(resources[2].id),
            own(item("Editor", Kind::App, editor.to_str().unwrap())),
            own(item("Terminal", Kind::Terminal, "")),
        ];
        let study = ProfileForm {
            name: "Study".into(),
            is_default: true,
            actions,
        };
        library.save_profile(source, None, study).await.unwrap();
        let decision = "Use the 2024 edition";
        let save = library.save_checkpoint(
            source,
            "",
            "Read chapter 2",
            Status::Active,
            decision,
            Pin::Add,
        );
        save.await.unwrap();
        library.set_pins(&[source]).await.unwrap();

        // Items outside the project, on the web or with arguments need an explicit choice.
        let draft = library.template_draft(source).await.unwrap();
        let review: Vec<_> = draft
            .iter()
            .map(|d| (d.item.name.as_str(), d.review))
            .collect();
        assert_eq!(
            review,
            [
                ("Syllabus", false),
                ("Handbook", true),
                ("Course page", true),
                ("Editor", true),
                ("Terminal", false)
            ]
        );
        let result = library
            .save_template(source, "Course", HashMap::new())
            .await;
        assert!(matches!(result, Err(AppError::Invalid(_))));
        let choices = HashMap::from([
            (draft[1].key.clone(), Choice::Slot),
            (draft[2].key.clone(), Choice::Keep),
            (draft[3].key.clone(), Choice::Keep),
        ]);
        library
            .save_template(source, "Course", choices.clone())
            .await
            .unwrap();
        let again = library.save_template(source, " course ", choices).await;
        assert!(
            matches!(again, Err(AppError::Invalid(_))),
            "names are unique"
        );
        let template = library.templates().await.unwrap().remove(0);
        let body = library.template_body(template.id).await.unwrap();
        assert_eq!(
            body.resources[0].target, "syllabus.pdf",
            "inside paths stay relative"
        );
        assert_eq!(body.resources[1].target, "", "the handbook is a slot");

        // One folder has the syllabus, the other doesn't. Previewing reads only.
        let algebra = folder(&dir, "Algebra");
        fs::write(algebra.join("syllabus.pdf"), "").unwrap();
        let geometry = folder(&dir, "Geometry");
        let preview = library
            .preview_template(template.id, algebra.to_str().unwrap())
            .await
            .unwrap();
        let problems: Vec<_> = preview
            .items
            .iter()
            .map(|i| (i.key.as_str(), i.problem.is_some()))
            .collect();
        assert_eq!(
            problems,
            [
                ("r0", false),
                ("r1", true),
                ("r2", false),
                ("p0a2", false),
                ("p0a3", false)
            ]
        );
        assert!(preview.duplicate.is_none());
        let preview = library
            .preview_template(template.id, geometry.to_str().unwrap())
            .await
            .unwrap();
        assert!(preview.items[0].problem.is_some());
        assert_eq!(preview.items[0].used_by, ["Study › Syllabus"]);
        assert!(platform.calls().is_empty());

        // Unfixed slots and unknown items are refused, and nothing is created.
        let create = |root: &Path, name: &str, fixes: Vec<(&str, Option<String>)>| {
            let fixes = fixes.into_iter().map(|(k, v)| (k.to_string(), v)).collect();
            library.create_from_template(template.id, form(root, name), "", fixes)
        };
        assert!(matches!(
            create(&algebra, "Algebra", vec![]).await,
            Err(AppError::Item { .. })
        ));
        let unknown = create(&algebra, "Algebra", vec![("r9", None)]).await;
        assert!(matches!(unknown, Err(AppError::Invalid(_))));
        assert_eq!(library.projects().await.unwrap().len(), 1);

        let algebra_id = create(
            &algebra,
            "Algebra",
            vec![("r1", Some(handbook_text.clone()))],
        );
        let algebra_id = algebra_id.await.unwrap();
        let geometry_id = create(&geometry, "Geometry", vec![("r0", None), ("r1", None)]);
        let geometry_id = geometry_id.await.unwrap();

        // Fresh copies: no history, decision, pin or approval, and profiles wait for a review.
        let setup = library.setup(algebra_id).await.unwrap();
        assert_eq!(setup.resources.len(), 3);
        assert_eq!(setup.resources[0].item.target, "syllabus.pdf");
        assert_eq!(setup.profiles[0].actions.len(), 4);
        assert!(setup.profiles[0].is_default);
        assert!(library.checkpoints(algebra_id).await.unwrap().is_empty());
        let projects = library.projects().await.unwrap();
        let algebra_project = projects.iter().find(|p| p.id == algebra_id).unwrap();
        assert_eq!(algebra_project.pin, None);
        let review = library.resume(algebra_id, None, None, false).await.unwrap();
        assert!(
            review
                .iter()
                .all(|i| i.state == State::Ready && i.message.is_some())
        );
        assert!(platform.calls().is_empty());
        // Leaving out the syllabus took its action along.
        let setup = library.setup(geometry_id).await.unwrap();
        let names: Vec<_> = setup.profiles[0]
            .actions
            .iter()
            .map(|a| a.item.name.as_str())
            .collect();
        assert_eq!(names, ["Course page", "Editor", "Terminal"]);

        // Editing one project changes neither the other nor the template.
        let link = setup.resources[0].id;
        let renamed = item("Old course page", Kind::Link, "https://course.example.org");
        library
            .save_resource(geometry_id, Some(link), renamed)
            .await
            .unwrap();
        let moved = folder(&dir, "Algebra 2");
        fs::write(moved.join("syllabus.pdf"), "").unwrap();
        library
            .update_project(algebra_id, form(&moved, "Algebra"))
            .await
            .unwrap();
        assert_eq!(
            resource_names(&library, algebra_id).await,
            ["Syllabus", "Handbook", "Course page"]
        );
        assert_eq!(library.template_body(template.id).await.unwrap(), body);
        library.delete_template(template.id).await.unwrap();
        assert_eq!(
            resource_names(&library, geometry_id).await,
            ["Old course page"]
        );

        // A folder that belongs to a project is reported before anything is created.
        let source_body = Body {
            resources: vec![item("Notes", Kind::File, "syllabus.pdf")],
            profiles: Vec::new(),
        };
        sqlx::query(
            "INSERT INTO templates (name, cover, created_at, body) VALUES ('Notes', 0, 0, ?)",
        )
        .bind(Json(source_body))
        .execute(&library.db)
        .await
        .unwrap();
        let notes = library.templates().await.unwrap().remove(0).id;
        let preview = library
            .preview_template(notes, statistics.to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(preview.duplicate.as_deref(), Some("Statistics"));
        let duplicate =
            library.create_from_template(notes, form(&statistics, "Copy"), "", HashMap::new());
        assert!(matches!(duplicate.await, Err(AppError::Duplicate { .. })));
    }

    #[tokio::test]
    async fn m5_backups_carry_templates_and_reject_broken_ones() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "Course");
        let project = library
            .create_project(form(&root, "Course"), "")
            .await
            .unwrap();
        library.set_tracking(project, true).await.unwrap();
        let link = item("Course page", Kind::Link, "https://course.example.org");
        library.save_resource(project, None, link).await.unwrap();
        let resource = library.setup(project).await.unwrap().resources[0].id;
        let action = ActionForm {
            id: None,
            resource_id: Some(resource),
            item: item("", Kind::Link, ""),
        };
        let study = ProfileForm {
            name: "Study".into(),
            is_default: true,
            actions: vec![action],
        };
        library.save_profile(project, None, study).await.unwrap();
        let key = library.template_draft(project).await.unwrap().remove(0).key;
        let choices = HashMap::from([(key, Choice::Keep)]);
        library
            .save_template(project, "Course", choices)
            .await
            .unwrap();

        let file = dir.path().join("backup.json");
        library.export_backup(&file).await.unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.contains("\"version\": 3") && text.contains("\"templates\""));
        assert!(!text.contains("last_runs") && !text.contains("baselines"));

        // A V2 backup round-trips, and watching files needs consent again.
        let summary = library.restore_backup(&file, true).await.unwrap();
        assert_eq!(
            (summary.templates, summary.projects, summary.resources),
            (1, 1, 1)
        );
        assert!(!library.projects().await.unwrap()[0].track_changes);
        assert_eq!(library.templates().await.unwrap()[0].name, "Course");

        // A template action pointing at a resource it doesn't have is refused, and the
        // library stays as it was.
        let dangling = text.replace(r#"\"resource\":0"#, r#"\"resource\":7"#);
        assert_ne!(
            dangling, text,
            "the backup holds a template action to change"
        );
        let broken = dir.path().join("dangling.json");
        fs::write(&broken, dangling).unwrap();
        library.delete_template(1).await.unwrap();
        for apply in [false, true] {
            let result = library.restore_backup(&broken, apply).await;
            assert!(matches!(result, Err(AppError::Backup(_))), "{result:?}");
        }
        assert!(library.templates().await.unwrap().is_empty());

        // A version 1 backup has no templates: it restores with none.
        let mut old: serde_json::Value = serde_json::from_str(&text).unwrap();
        old["version"] = 1.into();
        old["tables"].as_object_mut().unwrap().remove("templates");
        let old_file = dir.path().join("old.json");
        fs::write(&old_file, old.to_string()).unwrap();
        let summary = library.restore_backup(&old_file, true).await.unwrap();
        assert_eq!((summary.templates, summary.projects), (0, 1));
    }
}
