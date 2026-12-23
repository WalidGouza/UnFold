//! What kind of project a folder looks like, from the names in its list. No model is involved.
//! Each suggestion shows the files behind it. Only the user's own correction is stored.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use sqlx::QueryBuilder;

use crate::{
    error::{AppError, Result},
    inventory::{Entry, Kind, MAX_BYTES},
    library::Library,
};

/// Enough for a large monorepo, and still a list the user can review.
const MAX_MANIFESTS: usize = 50;
const MAX_NAME: usize = 100;

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, sqlx::Type,
)]
#[serde(rename_all = "lowercase")]
#[sqlx(rename_all = "lowercase")]
pub enum Type {
    Software,
    Data,
    Writing,
    Research,
    Coursework,
    Design,
    /// Only the user can say this one.
    Other,
}

/// A suggestion, never a fact.
#[derive(Debug, Serialize)]
pub struct Guess {
    #[serde(rename = "type")]
    pub kind: Type,
    /// Several signs, or one that rarely misleads. Otherwise it's only possible.
    pub likely: bool,
    pub reason: &'static str,
    /// The first few files behind it, and how many there are.
    pub evidence: Vec<String>,
    pub total: usize,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Tool {
    pub name: &'static str,
    pub evidence: String,
}

/// A part of the project with its own package file, or the project folder itself.
#[derive(Debug, Serialize)]
pub struct Component {
    /// Empty for the project folder.
    pub path: String,
    pub tools: Vec<Tool>,
}

#[derive(Debug, Default, Serialize)]
pub struct Identity {
    pub types: Vec<Guess>,
    pub components: Vec<Component>,
    /// Files UnFold can read for declared dependencies, if the user agrees.
    pub manifests: Vec<String>,
}

/// What one package file declares. Nothing says it is installed or used.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Manifest {
    pub path: String,
    pub tools: BTreeSet<&'static str>,
    pub dependencies: BTreeSet<String>,
    /// Why it couldn't be read.
    pub problem: Option<&'static str>,
}

fn extension(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let found = name.rsplit_once('.').map_or("", |(_, extension)| extension);
    found.to_lowercase()
}

/// The words of a name: `Lecture-01`, `lecture_1` and `myLecture` all hold `lecture`.
fn words(path: &str) -> Vec<String> {
    let name = path.rsplit('/').next().unwrap_or(path);
    let mut words = vec![String::new()];
    let mut after_lower = false;
    for letter in name.chars() {
        if !letter.is_alphabetic() || (letter.is_uppercase() && after_lower) {
            words.push(String::new());
        }
        if letter.is_alphabetic() {
            words
                .last_mut()
                .expect("never empty")
                .extend(letter.to_lowercase());
        }
        after_lower = letter.is_lowercase();
    }
    words
}

/// The tool a file name points to, and whether the file marks a component of its own.
fn tool(name: &str) -> Option<(&'static str, bool)> {
    let name = name.to_lowercase();
    Some(match name.as_str() {
        "cargo.toml" => ("Rust", true),
        "package.json" => ("Node.js", true),
        "pyproject.toml" | "requirements.txt" | "setup.py" | "pipfile" => ("Python", true),
        "go.mod" => ("Go", true),
        "pom.xml" => ("Maven", true),
        "build.gradle" | "build.gradle.kts" => ("Gradle", true),
        "gemfile" => ("Ruby", true),
        "composer.json" => ("PHP", true),
        "pubspec.yaml" => ("Dart", true),
        "package.swift" => ("Swift", true),
        "cmakelists.txt" => ("CMake", true),
        "package-lock.json" => ("npm", false),
        "pnpm-lock.yaml" | "pnpm-workspace.yaml" => ("pnpm", false),
        "yarn.lock" => ("Yarn", false),
        "bun.lock" | "bun.lockb" => ("Bun", false),
        "uv.lock" => ("uv", false),
        "poetry.lock" => ("Poetry", false),
        "tsconfig.json" => ("TypeScript", false),
        "angular.json" => ("Angular", false),
        "tauri.conf.json" => ("Tauri", false),
        "dockerfile"
        | "compose.yaml"
        | "compose.yml"
        | "docker-compose.yml"
        | "docker-compose.yaml" => ("Docker", false),
        _ if name.starts_with("vite.config.") => ("Vite", false),
        _ if name.starts_with("next.config.") => ("Next.js", false),
        _ if name.starts_with("svelte.config.") => ("Svelte", false),
        _ => match extension(&name).as_str() {
            "csproj" | "fsproj" | "sln" | "slnx" => (".NET", true),
            "tsx" | "jsx" => ("JSX (often React)", false),
            "vue" => ("Vue", false),
            _ => return None,
        },
    })
}

/// The files UnFold can read for declared dependencies.
pub(crate) fn is_manifest(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_lowercase();
    matches!(
        name.as_str(),
        "cargo.toml" | "package.json" | "pyproject.toml" | "requirements.txt"
    )
}

const SOURCE: &[&str] = &[
    "rs", "py", "js", "mjs", "ts", "tsx", "jsx", "vue", "svelte", "java", "kt", "c", "h", "cpp",
    "hpp", "cs", "go", "rb", "php", "swift", "dart", "lua", "sh", "ps1", "sql",
];
const NOTEBOOKS: &[&str] = &["ipynb", "rmd", "qmd"];
const DATA: &[&str] = &[
    "csv", "tsv", "xlsx", "xls", "ods", "parquet", "feather", "sav", "dta", "rds",
];
const WRITTEN: &[&str] = &["docx", "doc", "odt", "tex", "rtf", "pages", "scrivx"];
const DOCUMENTS: &[&str] = &[
    "docx", "doc", "odt", "tex", "rtf", "pages", "pdf", "pptx", "ppt", "odp", "md", "txt",
];
const LIBRARIES: &[&str] = &["bib", "ris", "nbib", "enl"];
const DESIGN: &[&str] = &[
    "fig", "sketch", "psd", "ai", "xd", "indd", "afdesign", "afphoto", "blend", "kra", "xcf",
];
// English and French, as they appear in file names.
const WRITING_WORDS: &[&str] = &[
    "chapter",
    "draft",
    "manuscript",
    "essay",
    "novel",
    "report",
    "article",
    "chapitre",
    "brouillon",
    "rapport",
    "roman",
];
const RESEARCH_WORDS: &[&str] = &[
    "thesis",
    "dissertation",
    "literature",
    "methodology",
    "hypothesis",
    "bibliography",
    "paper",
    "thèse",
    "mémoire",
    "méthodologie",
    "bibliographie",
];
const COURSE_WORDS: &[&str] = &[
    "assignment",
    "homework",
    "syllabus",
    "lecture",
    "exam",
    "coursework",
    "course",
    "quiz",
    "tutorial",
    "devoir",
    "cours",
    "examen",
    "exercice",
];

/// Suggests from what the list includes. What it skipped never counts.
pub fn identify(entries: &[Entry]) -> Identity {
    let kept = |kind| {
        let same = entries.iter().filter(move |e| e.included && e.kind == kind);
        same.map(|entry| entry.path.as_str())
    };
    let files: Vec<&str> = kept(Kind::File).collect();
    let typed = |extensions: &[&str]| -> Vec<&str> {
        let same = files
            .iter()
            .filter(|file| extensions.contains(&extension(file).as_str()));
        same.copied().collect()
    };
    let documents = typed(DOCUMENTS);
    let named = |list: &[&str]| -> Vec<&str> {
        let named = |path: &str| {
            words(path).iter().any(|word| {
                list.contains(&word.as_str())
                    || word
                        .strip_suffix('s')
                        .is_some_and(|one| list.contains(&one))
            })
        };
        let all = documents.iter().copied().chain(kept(Kind::Folder));
        all.filter(|path| named(path)).collect()
    };

    let mut types = Vec::new();
    // The strongest evidence comes first, because only the first few are shown.
    let mut suggest = |kind, likely, reason, evidence: &[&[&str]]| {
        let evidence: Vec<&str> = evidence.concat();
        if !evidence.is_empty() {
            types.push(Guess {
                kind,
                likely,
                reason,
                total: evidence.len(),
                evidence: evidence.iter().take(3).map(|path| (*path).into()).collect(),
            });
        }
    };

    let mut components: BTreeMap<&str, Vec<Tool>> = BTreeMap::new();
    let mut packages = Vec::new();
    for path in &files {
        let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
        if let Some((_, true)) = tool(name) {
            packages.push(*path);
            components.entry(folder).or_default();
        }
    }
    for path in &files {
        let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
        let Some((name, _)) = tool(name) else {
            continue;
        };
        // It belongs to the closest component around it, or to the project folder.
        let mut owner = folder;
        while !owner.is_empty() && !components.contains_key(owner) {
            owner = owner.rsplit_once('/').map_or("", |(parent, _)| parent);
        }
        let tools = components.entry(owner).or_default();
        if tools.iter().all(|tool| tool.name != name) {
            tools.push(Tool {
                name,
                evidence: (*path).into(),
            });
        }
    }

    let source = typed(SOURCE);
    if !packages.is_empty() {
        suggest(Type::Software, true, "Package or build files", &[&packages]);
    } else if source.len() >= 3 {
        suggest(
            Type::Software,
            false,
            "Source files, but no package file",
            &[&source],
        );
    }
    let (notebooks, data) = (typed(NOTEBOOKS), typed(DATA));
    if !notebooks.is_empty() && !data.is_empty() {
        suggest(
            Type::Data,
            true,
            "Notebooks next to data files",
            &[&notebooks, &data],
        );
    } else if !notebooks.is_empty() || data.len() >= 3 {
        suggest(
            Type::Data,
            false,
            "Notebooks or data files",
            &[&notebooks, &data],
        );
    }
    let (libraries, research) = (typed(LIBRARIES), named(RESEARCH_WORDS));
    if !libraries.is_empty() || research.len() >= 2 {
        suggest(
            Type::Research,
            true,
            "Reference lists or research names",
            &[&libraries, &research],
        );
    } else if !research.is_empty() {
        suggest(Type::Research, false, "A research name", &[&research]);
    }
    let course = named(COURSE_WORDS);
    suggest(
        Type::Coursework,
        course.len() >= 2,
        "Course names",
        &[&course],
    );
    let writing = named(WRITING_WORDS);
    if writing.len() >= 2 {
        suggest(
            Type::Writing,
            true,
            "Drafts, chapters or reports",
            &[&writing],
        );
    } else {
        let written: Vec<&str> = typed(WRITTEN)
            .into_iter()
            .filter(|path| !writing.contains(path))
            .collect();
        suggest(
            Type::Writing,
            false,
            "Text documents",
            &[&writing, &written],
        );
    }
    let design = typed(DESIGN);
    suggest(Type::Design, design.len() >= 2, "Design files", &[&design]);
    types.sort_by_key(|guess| !guess.likely);

    Identity {
        types,
        components: components
            .into_iter()
            .map(|(path, tools)| Component {
                path: path.into(),
                tools,
            })
            .collect(),
        manifests: files
            .iter()
            .filter(|path| is_manifest(path))
            .take(MAX_MANIFESTS)
            .map(|path| (*path).into())
            .collect(),
    }
}

/// The start of `serde[derive]>=1`, up to the first character a package name can't have.
fn python_name(requirement: &str) -> Option<&str> {
    let requirement = requirement.trim();
    let end = requirement
        .find(|c: char| !c.is_ascii_alphanumeric() && !"-_.".contains(c))
        .unwrap_or(requirement.len());
    let name = &requirement[..end];
    name.starts_with(|c: char| c.is_ascii_alphanumeric())
        .then_some(name)
}

/// The dependency names of one package file, and nothing else in it. `None` when it isn't valid.
pub(crate) fn declared(path: &str, text: &str) -> Option<BTreeSet<String>> {
    let mut names = BTreeSet::new();
    if path.to_lowercase().ends_with("package.json") {
        let json: serde_json::Value = serde_json::from_str(text).ok()?;
        for field in ["dependencies", "devDependencies", "peerDependencies"] {
            let list = json.get(field).and_then(|list| list.as_object());
            names.extend(list.into_iter().flatten().map(|(name, _)| name.clone()));
        }
    } else if path.to_lowercase().ends_with(".toml") {
        let toml: toml::Table = text.parse().ok()?;
        let at = |keys: &[&str]| {
            let (first, rest) = keys.split_first()?;
            rest.iter()
                .try_fold(toml.get(*first)?, |value, key| value.get(key))
        };
        for keys in [
            &["dependencies"][..],
            &["dev-dependencies"],
            &["build-dependencies"],
            &["workspace", "dependencies"],
            &["tool", "poetry", "dependencies"],
        ] {
            let list = at(keys).and_then(|list| list.as_table());
            names.extend(list.into_iter().flatten().map(|(name, _)| name.clone()));
        }
        let list = at(&["project", "dependencies"]).and_then(|list| list.as_array());
        let list = list.into_iter().flatten().filter_map(|item| item.as_str());
        names.extend(list.filter_map(python_name).map(Into::into));
        // Poetry lists the language itself as a dependency.
        names.remove("python");
    } else {
        // Options such as `-r other.txt` and comments don't start like a name.
        names.extend(text.lines().filter_map(python_name).map(Into::into));
    }
    names.retain(|name| name.len() <= MAX_NAME);
    Some(names)
}

/// Well-known dependencies worth naming.
pub(crate) fn known(name: &str) -> Option<&'static str> {
    Some(match name.to_lowercase().as_str() {
        "react" => "React",
        "next" => "Next.js",
        "vue" => "Vue",
        "svelte" => "Svelte",
        "@angular/core" => "Angular",
        "vite" => "Vite",
        "typescript" => "TypeScript",
        "tailwindcss" => "Tailwind CSS",
        "express" => "Express",
        "electron" => "Electron",
        "@tauri-apps/api" | "tauri" => "Tauri",
        "vitest" => "Vitest",
        "jest" => "Jest",
        "axum" => "Axum",
        "actix-web" => "Actix Web",
        "sqlx" => "SQLx",
        "tokio" => "Tokio",
        "bevy" => "Bevy",
        "django" => "Django",
        "flask" => "Flask",
        "fastapi" => "FastAPI",
        "pandas" => "pandas",
        "numpy" => "NumPy",
        "scikit-learn" => "scikit-learn",
        "torch" => "PyTorch",
        "tensorflow" => "TensorFlow",
        "pytest" => "pytest",
        _ => return None,
    })
}

fn parse(path: String, text: std::result::Result<String, &'static str>) -> Manifest {
    let found = text.and_then(|text| {
        declared(&path, text.trim_start_matches('\u{feff}')).ok_or("It isn’t valid")
    });
    match found {
        Ok(dependencies) => Manifest {
            path,
            tools: dependencies.iter().filter_map(|name| known(name)).collect(),
            dependencies,
            problem: None,
        },
        Err(problem) => Manifest {
            path,
            problem: Some(problem),
            ..Manifest::default()
        },
    }
}

impl Library {
    /// Calling this is the user's consent to read these package files once. Each must still be
    /// one the folder list would include.
    pub async fn read_manifests(
        &self,
        project_id: i64,
        shown: &str,
        paths: Vec<String>,
    ) -> Result<Vec<Manifest>> {
        if paths.len() > MAX_MANIFESTS || !paths.iter().all(|path| is_manifest(path)) {
            return Err(AppError::Invalid("UnFold can’t read these files."));
        }
        self.read_included(project_id, shown, paths, MAX_BYTES, |_, path, bytes| {
            let text = bytes.map(|bytes| String::from_utf8_lossy(&bytes).into_owned());
            parse(path, text)
        })
        .await
    }

    /// Replaces the user's correction. An empty one goes back to the suggestions.
    pub async fn set_project_types(&self, project_id: i64, types: BTreeSet<Type>) -> Result<()> {
        self.active_root(project_id).await?;
        let mut tx = self.db.begin().await?;
        sqlx::query("DELETE FROM project_types WHERE project_id = ?")
            .bind(project_id)
            .execute(&mut *tx)
            .await?;
        if !types.is_empty() {
            QueryBuilder::new("INSERT INTO project_types (project_id, type) ")
                .push_values(types, |mut row, kind| {
                    row.push_bind(project_id).push_bind(kind);
                })
                .build()
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use tempfile::TempDir;

    use super::*;
    use crate::library::tests::{FakePlatform, folder, new_project, open};

    fn list(paths: &[&str]) -> Vec<Entry> {
        let entry = |path: &&str| Entry {
            path: path.trim_end_matches('/').into(),
            kind: if path.ends_with('/') {
                Kind::Folder
            } else {
                Kind::File
            },
            size: None,
            modified: 0,
            included: true,
            reason: String::new(),
        };
        paths.iter().map(entry).collect()
    }

    fn types(paths: &[&str]) -> Vec<(Type, bool)> {
        let types = identify(&list(paths)).types;
        types
            .iter()
            .map(|guess| (guess.kind, guess.likely))
            .collect()
    }

    fn tools<'a>(identity: &'a Identity, path: &str) -> Vec<&'a str> {
        let part = identity.components.iter().find(|part| part.path == path);
        part.unwrap().tools.iter().map(|tool| tool.name).collect()
    }

    #[test]
    fn f03_rust_plus_react_and_a_monorepo_keep_their_parts() {
        let app = [
            "package.json",
            "pnpm-lock.yaml",
            "src/App.tsx",
            "src-tauri/Cargo.toml",
            "src-tauri/tauri.conf.json",
            "src-tauri/src/main.rs",
        ];
        let identity = identify(&list(&app));
        assert_eq!(types(&app), [(Type::Software, true)]);
        assert_eq!(
            identity.types[0].evidence,
            ["package.json", "src-tauri/Cargo.toml"]
        );
        assert_eq!(
            tools(&identity, ""),
            ["Node.js", "pnpm", "JSX (often React)"]
        );
        assert_eq!(tools(&identity, "src-tauri"), ["Rust", "Tauri"]);
        assert_eq!(identity.manifests, ["package.json", "src-tauri/Cargo.toml"]);

        let monorepo = identify(&list(&[
            "pnpm-workspace.yaml",
            "apps/web/package.json",
            "apps/web/next.config.mjs",
            "services/api/go.mod",
            "services/ml/pyproject.toml",
        ]));
        let parts: Vec<_> = monorepo
            .components
            .iter()
            .map(|part| part.path.as_str())
            .collect();
        assert_eq!(parts, ["", "apps/web", "services/api", "services/ml"]);
        assert_eq!(tools(&monorepo, "apps/web"), ["Node.js", "Next.js"]);
    }

    #[test]
    fn f03_other_folders_are_suggested_from_what_they_hold() {
        let thesis = [
            "Thesis-final.pdf",
            "defense.pptx",
            "sources/refs.bib",
            "chapters/",
            "Chapter1.docx",
        ];
        assert_eq!(
            types(&thesis),
            [(Type::Research, true), (Type::Writing, true)]
        );
        // Without its strongest file, the suggestion weakens, then goes.
        assert_eq!(
            types(&["Thesis-final.pdf", "defense.pptx"]),
            [(Type::Research, false)]
        );
        assert_eq!(types(&["defense.pptx"]), []);

        assert_eq!(
            types(&["explore.ipynb", "data/sales.csv"]),
            [(Type::Data, true)]
        );
        assert_eq!(types(&["explore.ipynb"]), [(Type::Data, false)]);
        assert_eq!(types(&["data/sales.csv"]), []);
        assert_eq!(
            types(&["Homework 3.pdf", "lectures/"]),
            [(Type::Coursework, true)]
        );
        assert_eq!(types(&["logo.fig"]), [(Type::Design, false)]);
        assert_eq!(types(&["a.py", "b.py", "c.py"]), [(Type::Software, false)]);
        assert_eq!(types(&["photo.jpg", "report.py"]), []);
        let empty = identify(&[]);
        assert!(empty.types.is_empty() && empty.components.is_empty());

        // What the list skipped never counts.
        let mut skipped = list(&["package.json"]);
        skipped[0].included = false;
        let skipped = identify(&skipped);
        assert!(skipped.types.is_empty() && skipped.manifests.is_empty());
    }

    #[test]
    fn package_files_give_names_only_and_bad_ones_say_so() {
        let read = |path: &str, text: &str| parse(path.into(), Ok(text.into()));
        let node = read(
            "package.json",
            "\u{feff}{\"scripts\":{\"x\":\"run evil\"},\"dependencies\":{\"react\":\"19\"},\"devDependencies\":{\"left-pad\":\"1\"}}",
        );
        assert_eq!(Vec::from_iter(node.tools), ["React"]);
        assert_eq!(Vec::from_iter(node.dependencies), ["left-pad", "react"]);
        let rust = "[dependencies]\ntokio = \"1\"\n[workspace.dependencies]\nserde = \"1\"";
        let rust = read("a/Cargo.toml", rust);
        assert_eq!(Vec::from_iter(rust.dependencies), ["serde", "tokio"]);
        let python = "[project]\ndependencies = [\"pandas>=2\", \"numpy[x]; os_name=='nt'\"]\n[tool.poetry.dependencies]\npython = \"3\"\nflask = \"3\"";
        let python = read("pyproject.toml", python);
        assert_eq!(
            Vec::from_iter(python.dependencies),
            ["flask", "numpy", "pandas"]
        );
        let plain = "# pandas\n-r other.txt\nFastAPI==1.0  # web\n\ntorch";
        let plain = read("requirements.txt", plain);
        assert_eq!(Vec::from_iter(plain.tools), ["FastAPI", "PyTorch"]);
        for (path, text) in [("package.json", "{"), ("Cargo.toml", "= 1")] {
            assert_eq!(read(path, text).problem, Some("It isn’t valid"));
        }
        // Valid JSON of the wrong shape declares nothing.
        assert!(read("package.json", "[1]").dependencies.is_empty());
    }

    #[tokio::test]
    async fn f03_only_included_package_files_are_read() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "App");
        let new = library.create_project(new_project(&root), "");
        let id = new.await.unwrap();
        for (path, text) in [
            (".gitignore", "private/"),
            ("package.json", r#"{"dependencies":{"react":"19"}}"#),
            (
                "private/package.json",
                r#"{"dependencies":{"sentinel":"1"}}"#,
            ),
            (
                "node_modules/x/package.json",
                r#"{"dependencies":{"sentinel":"1"}}"#,
            ),
        ] {
            let file = root.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
        fs::write(
            dir.path().join("package.json"),
            r#"{"dependencies":{"sentinel":"1"}}"#,
        )
        .unwrap();
        fs::create_dir(root.join("folder")).unwrap();
        fs::create_dir(root.join("folder/package.json")).unwrap();
        let shown = library.projects().await.unwrap()[0].root_path.clone();
        let read = |paths: &[&str]| {
            let paths = paths.iter().map(|path| (*path).into()).collect();
            library.read_manifests(id, &shown, paths)
        };
        let found = read(&[
            "package.json",
            "private/package.json",
            "node_modules/x/package.json",
            "../package.json",
            "folder/package.json",
            "gone/package.json",
        ]);
        let found = found.await.unwrap();
        assert_eq!(Vec::from_iter(&found[0].tools), [&"React"]);
        for refused in &found[1..] {
            assert!(refused.problem.is_some(), "{refused:?}");
            assert!(refused.dependencies.is_empty());
        }
        assert!(matches!(
            read(&[".gitignore"]).await,
            Err(AppError::Invalid(_))
        ));
    }

    #[tokio::test]
    async fn f03_a_correction_survives_a_backup_and_can_be_undone() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let new = library.create_project(new_project(&folder(&dir, "App")), "");
        let id = new.await.unwrap();
        let before = library.projects().await.unwrap()[0].last_activity_at;
        let saved = async || {
            let mut project = library.projects().await.unwrap().remove(0);
            project.types.sort();
            assert_eq!(project.last_activity_at, before);
            project.types.0
        };
        assert_eq!(saved().await, []);
        for types in [&[Type::Design][..], &[Type::Data, Type::Research]] {
            let types = types.iter().copied().collect();
            library.set_project_types(id, types).await.unwrap();
        }
        assert_eq!(saved().await, [Type::Data, Type::Research]);

        let file = dir.path().join("backup.json");
        library.export_backup(&file).await.unwrap();
        library
            .set_project_types(id, BTreeSet::new())
            .await
            .unwrap();
        assert_eq!(saved().await, []);
        // An unknown type can't get in through an edited backup.
        let text = fs::read_to_string(&file).unwrap();
        let bad = dir.path().join("bad.json");
        fs::write(&bad, text.replace("\"research\"", "\"spaceship\"")).unwrap();
        assert!(library.restore_backup(&bad, true).await.is_err());
        library.restore_backup(&file, true).await.unwrap();
        assert_eq!(saved().await, [Type::Data, Type::Research]);
        library.remove_project(id).await.unwrap();
    }
}
