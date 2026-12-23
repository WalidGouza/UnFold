//! What a project folder holds: names, sizes and dates, listed when the user asks and kept nowhere.
//! Listing opens only `.gitignore` and `.unfoldignore`, to respect them. Other files are read one
//! by one, after a separate consent, and only if the list would include them.

use std::{
    collections::VecDeque,
    fs::File,
    io::{self, Read},
    path::{Path, PathBuf},
    rc::Rc,
    sync::{
        Arc, LazyLock,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use ignore::{
    Match,
    gitignore::{Gitignore, GitignoreBuilder},
};
use serde::Serialize;

use crate::{
    error::{AppError, Result},
    extract::{Source, sources},
    identify::{Identity, identify},
    library::Library,
};

const MAX_ENTRIES: usize = 10_000;
const MAX_LEVELS: usize = 20;
/// For ignore rules and package files, which are far smaller.
pub(crate) const MAX_BYTES: u64 = 1_000_000;

const NOT_THERE: &str =
    "That folder isn’t in the project. Write it from the project folder, like docs/drafts.";
const READ_WAIT: Duration = Duration::from_secs(60);

/// In one folder, a later file wins over an earlier one.
const RULE_FILES: [&str; 2] = [".gitignore", ".unfoldignore"];

/// May hold secrets, or is Git's own data. No ignore rule can bring these back.
static SAFETY: LazyLock<Gitignore> = LazyLock::new(|| {
    rules(
        ".git .hg .svn
        .env* *.env
        *.pem *.key *.pfx *.p12 *.ppk *.jks *.keystore *.kdb *.kdbx *.gpg *.pgp *.asc
        id_rsa* id_dsa* id_ecdsa* id_ed25519*
        .ssh .gnupg .aws .azure .gcloud .kube .docker
        .netrc _netrc .npmrc .pypirc .git-credentials .pgpass .htpasswd
        credentials credentials.* client_secret*.json service-account*.json service_account*.json
        secret.* secrets secrets.* *.tfstate *.tfstate.* *.tfvars wallet.dat"
            .split_whitespace(),
    )
});

/// Skipped unless the project's own rules keep them, as with `!build/`.
static GENERATED: LazyLock<Gitignore> = LazyLock::new(|| {
    rules(
        "node_modules/ bower_components/ .pnpm-store/ .yarn/ .venv/ venv/ __pycache__/ .tox/
        .mypy_cache/ .pytest_cache/ .ruff_cache/ .ipynb_checkpoints/ .cache/ .parcel-cache/
        .turbo/ .gradle/ .terraform/ target/ dist/ build/ out/ obj/ coverage/ .next/ .nuxt/
        .output/ .svelte-kit/"
            .split_whitespace(),
    )
});

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    File,
    Folder,
    Link,
}

#[derive(Debug, Serialize)]
pub struct Entry {
    /// Inside the project folder, with `/` between names.
    pub path: String,
    pub kind: Kind,
    pub size: Option<i64>,
    pub modified: i64,
    pub included: bool,
    /// Why it is included or skipped.
    pub reason: String,
}

#[derive(Debug, Serialize)]
pub struct Inventory {
    pub entries: Vec<Entry>,
    /// Why this isn't the whole folder. Empty only when every eligible folder was listed.
    pub partial: Vec<String>,
    /// What the included names suggest.
    pub identity: Identity,
    /// Which files can be read, if the user agrees.
    pub sources: Vec<Source>,
}

/// The rules of one file, for everything below its folder.
struct Rules {
    /// How much of a relative path belongs to that folder.
    prefix: usize,
    file: String,
    matcher: Gitignore,
}

struct Pending {
    path: PathBuf,
    relative: String,
    depth: usize,
    /// Its place in the list, or `None` for the project folder.
    entry: Option<usize>,
    /// From the project folder down to its parent.
    rules: Vec<Rc<Rules>>,
}

/// An unreadable line is skipped, as Git does.
fn rules<'a>(lines: impl Iterator<Item = &'a str>) -> Gitignore {
    let mut builder = GitignoreBuilder::new("");
    // Windows names ignore case. This only fails for a bad glob, never for this option.
    let _ = builder.case_insensitive(true);
    for line in lines {
        let _ = builder.add_line(None, line);
    }
    builder.build().unwrap_or_else(|_| Gitignore::empty())
}

fn read_bytes(file: File, most: u64) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.take(most + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > most {
        return Err(io::ErrorKind::FileTooLarge.into());
    }
    Ok(bytes)
}

/// Where one file stands now.
pub(crate) enum Look {
    /// A list of the folder would include it.
    Here(Entry),
    /// A rule skips it, or a folder above it.
    Excluded,
    /// Its folder was listed, and there is no such file.
    Deleted,
    /// Can't tell: a folder on the way couldn't be read, or it is a link or an online-only file.
    Unreachable,
}

pub(crate) fn look(root: &Path, path: &str) -> Look {
    let found = match scan(root, path, MAX_LEVELS, &AtomicBool::new(false), |_| {}) {
        Ok(found) => found,
        Err(AppError::Invalid(NOT_THERE)) => return Look::Deleted,
        Err(_) => return Look::Unreachable,
    };
    // Everything on the way is listed first, so a skipped entry is where the way ends.
    if let Some(end) = found.entries.iter().find(|entry| !entry.included) {
        return match end.kind {
            Kind::Link => Look::Unreachable,
            _ if !found.partial.is_empty() => Look::Unreachable,
            _ => Look::Excluded,
        };
    }
    let mut entries = found.entries.into_iter();
    match entries.find(|entry| entry.path == path && entry.kind == Kind::File) {
        Some(entry) => Look::Here(entry),
        None => Look::Deleted,
    }
}

pub(crate) fn scan_all(root: &Path, stop: &AtomicBool) -> Result<Inventory> {
    scan(root, "", MAX_ENTRIES, stop, |_| {})
}

/// The files that could be read, and whether the folder holds more than one list can.
pub(crate) fn file_names(root: &Path, stop: &AtomicBool) -> Result<(Vec<String>, bool)> {
    let found = scan_all(root, stop)?;
    let readable = found.sources.into_iter().filter(|source| source.readable);
    Ok((
        readable.map(|source| source.path).collect(),
        !found.partial.is_empty(),
    ))
}

pub(crate) fn read_one(
    root: &Path,
    path: &str,
    most: u64,
) -> std::result::Result<Vec<u8>, &'static str> {
    if !matches!(look(root, path), Look::Here(_)) {
        return Err("It’s no longer in the list");
    }
    let read = handle::root(root).and_then(|real| {
        let real = real.ok_or(io::ErrorKind::NotFound)?;
        // Windows' own separator, so the path compares equal to the real one.
        read_bytes(handle::open(&real.join(path.replace('/', "\\")))?, most)
    });
    read.map_err(|error| match error.kind() {
        io::ErrorKind::FileTooLarge => "It’s too large for this level",
        _ => unreadable(&error),
    })
}

/// The rule files of one folder. Any that exists but can't be read is an error, because
/// listing the folder without it could show what the user excluded.
fn read_rules(folder: &Pending) -> io::Result<Vec<Rc<Rules>>> {
    let mut all = folder.rules.clone();
    for name in RULE_FILES {
        let file = match handle::open(&folder.path.join(name)) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        if file.metadata()?.is_dir() {
            continue;
        }
        let text = String::from_utf8_lossy(&read_bytes(file, MAX_BYTES)?).into_owned();
        all.push(Rc::new(Rules {
            prefix: folder.relative.len(),
            file: format!("{}{name}", folder.relative),
            matcher: rules(text.trim_start_matches('\u{feff}').lines()),
        }));
    }
    Ok(all)
}

/// Whether an entry is included, and why. Safety comes first and defaults last.
fn judge(path: &str, name: &str, kind: Kind, rules: &[Rc<Rules>]) -> (bool, String) {
    let folder = kind == Kind::Folder;
    if kind == Kind::Link {
        return (false, "Link or cloud item, never followed".into());
    }
    if SAFETY.matched(name, folder).is_ignore() {
        return (false, "May hold secrets or Git’s own data".into());
    }
    // The deepest folder decides.
    for rule in rules.iter().rev() {
        match rule.matcher.matched(&path[rule.prefix..], folder) {
            Match::Ignore(_) => return (false, format!("Ignored by {}", rule.file)),
            Match::Whitelist(_) => return (true, format!("Kept by a rule in {}", rule.file)),
            Match::None => {}
        }
    }
    if GENERATED.matched(name, folder).is_ignore() {
        return (false, "Dependencies, cache or build output".into());
    }
    (true, "No rule excludes it".into())
}

/// Without the path: Windows' own message could be logged or shown elsewhere.
fn unreadable(error: &io::Error) -> &'static str {
    match error.kind() {
        io::ErrorKind::PermissionDenied => "Windows denied access",
        io::ErrorKind::NotFound => "It was moved or removed during the listing",
        _ => "It couldn’t be opened safely",
    }
}

/// Lists the folder level by level, so a capped list still shows its shape.
/// `scope` names one folder inside it, and everything beside the way there is left out.
fn scan(
    root: &Path,
    scope: &str,
    max_entries: usize,
    stop: &AtomicBool,
    mut progress: impl FnMut(usize),
) -> Result<Inventory> {
    let missing = |_| AppError::FolderMissing(root.display().to_string());
    let scope: Vec<String> = scope
        .split(['/', '\\'])
        .map(|name| name.trim().to_lowercase())
        .filter(|name| !name.is_empty() && name != ".")
        .collect();
    let mut entries: Vec<Entry> = Vec::new();
    let (mut capped, mut deep, mut failed) = (false, 0, 0);
    let mut queue = VecDeque::from([Pending {
        path: handle::root(root).map_err(missing)?.ok_or(AppError::Invalid(
            "The project folder is a link or a cloud folder. Relink the project to the real folder.",
        ))?,
        relative: String::new(),
        depth: 0,
        entry: None,
        rules: Vec::new(),
    }]);
    while let Some(folder) = queue.pop_front() {
        if stop.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled);
        }
        if capped {
            break;
        }
        // On the way to the scope, only the next name matters.
        let next = scope.get(folder.depth);
        let room = match next {
            Some(_) => usize::MAX,
            None => max_entries - entries.len(),
        };
        let listed = handle::open(&folder.path)
            .and_then(|opened| handle::list(&opened, room, stop))
            .map_err(|error| unreadable(&error))
            .and_then(|listed| {
                let rules = read_rules(&folder).map_err(|_| "Its ignore rules couldn’t be read")?;
                Ok((listed, rules))
            });
        let ((found, more), rules) = match (listed, folder.entry) {
            (Ok(listed), _) => listed,
            (Err(reason), Some(entry)) => {
                failed += 1;
                entries[entry].included = false;
                entries[entry].reason = reason.into();
                continue;
            }
            (Err(_), None) => {
                return Err(AppError::Invalid(
                    "UnFold can’t read the project folder or its ignore rules, so nothing was listed.",
                ));
            }
        };
        capped = more;
        let mut on_the_way = false;
        for item in found {
            let name = item.name.to_string_lossy();
            if next.is_some_and(|next| *next != name.to_lowercase()) {
                continue;
            }
            on_the_way = true;
            if entries.len() == max_entries {
                capped = true;
                break;
            }
            let path = format!("{}{name}", folder.relative);
            let depth = folder.depth + 1;
            let (mut included, mut reason) = judge(&path, &name, item.kind, &rules);
            if included && item.kind == Kind::Folder {
                if depth < MAX_LEVELS {
                    queue.push_back(Pending {
                        path: folder.path.join(&item.name),
                        relative: format!("{path}/"),
                        depth,
                        entry: Some(entries.len()),
                        rules: rules.clone(),
                    });
                } else {
                    deep += 1;
                    (included, reason) = (false, "Too deep to open".into());
                }
            }
            entries.push(Entry {
                path,
                kind: item.kind,
                size: (item.kind == Kind::File).then_some(item.size),
                modified: item.modified,
                included,
                reason,
            });
        }
        if next.is_some() && !on_the_way {
            return Err(AppError::Invalid(NOT_THERE));
        }
        progress(entries.len());
    }
    if stop.load(Ordering::Relaxed) {
        return Err(AppError::Cancelled);
    }

    let mut partial = Vec::new();
    if capped {
        partial.push("It stopped at the entry limit.".into());
    }
    if deep > 0 {
        partial.push(format!(
            "Folders more than {MAX_LEVELS} levels deep weren’t opened: {deep}."
        ));
    }
    if failed > 0 {
        partial.push(format!("Folders that couldn’t be read: {failed}."));
    }
    Ok(Inventory {
        identity: identify(&entries),
        sources: sources(&entries),
        entries,
        partial,
    })
}

impl Library {
    /// Calling this is the user's consent, for one listing of `shown`, the folder the window named.
    /// A new listing stops the one before.
    pub async fn inventory(
        &self,
        project_id: i64,
        shown: &str,
        scope: String,
        progress: impl FnMut(usize) + Send + 'static,
    ) -> Result<Inventory> {
        // Before the check, so turning the analysis off always stops this or refuses it.
        let stop = self.begin();
        let root = self.shown_root(project_id, shown).await?;
        tokio::task::spawn_blocking(move || {
            scan(Path::new(&root), &scope, MAX_ENTRIES, &stop, progress)
        })
        .await
        .map_err(|_| AppError::Invalid("The listing stopped unexpectedly. Try again."))?
    }

    /// The flag that stops this work. It also stops the work before it.
    fn begin(&self) -> Arc<AtomicBool> {
        let stop = Arc::new(AtomicBool::new(false));
        let mut running = self.stop_inventory.lock().expect("no panic while held");
        std::mem::replace(&mut *running, stop.clone()).store(true, Ordering::Relaxed);
        stop
    }

    /// Calling this is the user's consent to read exactly these files, once. `each` gets one file
    /// at a time, so they are never all in memory.
    pub(crate) async fn read_included<T: Send + 'static>(
        &self,
        project_id: i64,
        shown: &str,
        paths: Vec<String>,
        most: u64,
        mut each: impl FnMut(&Path, String, std::result::Result<Vec<u8>, &'static str>) -> T
        + Send
        + 'static,
    ) -> Result<Vec<T>> {
        self.reading(project_id, shown, move |root, stop| {
            let read = |path: String| {
                if stop.load(Ordering::Relaxed) {
                    return Err(AppError::Cancelled);
                }
                let bytes = read_one(root, &path, most);
                Ok(each(root, path, bytes))
            };
            paths.into_iter().map(read).collect()
        })
        .await
    }

    /// Runs `job` on the project folder, away from the window. It stops the job before it.
    pub(crate) async fn reading<T: Send + 'static>(
        &self,
        project_id: i64,
        shown: &str,
        job: impl FnOnce(&Path, &Arc<AtomicBool>) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let stop = self.begin();
        let root = PathBuf::from(self.shown_root(project_id, shown).await?);
        let reading = tokio::task::spawn_blocking(move || job(&root, &stop));
        // A thread can't be killed, so a stuck one is left behind and its answer dropped.
        tokio::time::timeout(READ_WAIT, reading)
            .await
            .map_err(|_| {
                self.stop_inventory();
                AppError::Invalid("Reading took too long. Try again, or choose fewer files.")
            })?
            .map_err(|_| AppError::Invalid("The reading stopped unexpectedly. Try again."))?
    }

    /// The project folder, if it is still the one the window named when the user agreed.
    async fn shown_root(&self, project_id: i64, shown: &str) -> Result<String> {
        let root = self.analysis_root(project_id).await?;
        if root != shown {
            return Err(AppError::Invalid(
                "The project folder changed. Close this and open it again.",
            ));
        }
        Ok(root)
    }

    pub fn stop_inventory(&self) {
        let running = self.stop_inventory.lock().expect("no panic while held");
        running.store(true, Ordering::Relaxed);
    }
}

/// Files and folders opened without following links. A path can be swapped between a check and
/// its use, but an open handle can't: every check here is on the handle.
mod handle {
    use std::{
        ffi::OsString,
        fs::{File, OpenOptions},
        io,
        os::windows::{
            ffi::OsStringExt,
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        },
        path::{Path, PathBuf},
        sync::atomic::{AtomicBool, Ordering},
    };

    use windows::Win32::{
        Foundation::{ERROR_NO_MORE_FILES, HANDLE},
        Storage::FileSystem::{
            FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_FULL_DIR_INFO, FILE_NAME_NORMALIZED,
            FileFullDirectoryInfo, GetFileInformationByHandleEx, GetFinalPathNameByHandleW,
        },
    };

    use super::Kind;

    pub struct Item {
        pub name: OsString,
        pub kind: Kind,
        pub size: i64,
        pub modified: i64,
    }

    /// Opens the item itself, even a link. The backup flag is how Windows opens folders. It gives
    /// no extra access.
    fn open_itself(path: &Path) -> io::Result<File> {
        OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0 | FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(path)
    }

    fn is_link(file: &File) -> io::Result<bool> {
        Ok(file.metadata()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0)
    }

    /// Where Windows says the open file really is.
    fn real_path(file: &File) -> io::Result<PathBuf> {
        let mut buffer = vec![0; 1024];
        loop {
            // SAFETY: the handle is open for the whole call, and Windows gets the buffer's length.
            let length = unsafe {
                GetFinalPathNameByHandleW(
                    HANDLE(file.as_raw_handle()),
                    &mut buffer,
                    FILE_NAME_NORMALIZED,
                )
            } as usize;
            match length {
                0 => return Err(io::Error::last_os_error()),
                // Too small: this is the length it needs.
                _ if length > buffer.len() => buffer.resize(length, 0),
                _ => return Ok(OsString::from_wide(&buffer[..length]).into()),
            }
        }
    }

    /// The real path of the project folder, or `None` if it is a link.
    pub fn root(path: &Path) -> io::Result<Option<PathBuf>> {
        let file = open_itself(path)?;
        if is_link(&file)? {
            return Ok(None);
        }
        real_path(&file).map(Some)
    }

    /// Opens `path`, built from the real root and names Windows listed. If any part of it was
    /// swapped for a link since then, the handle is somewhere else and is refused.
    pub fn open(path: &Path) -> io::Result<File> {
        let file = open_itself(path)?;
        if is_link(&file)? || real_path(&file)? != path {
            return Err(io::Error::other("not where it should be"));
        }
        Ok(file)
    }

    /// Up to `room` items of an open folder, and whether it has more. Opens none of them.
    pub fn list(folder: &File, room: usize, stop: &AtomicBool) -> io::Result<(Vec<Item>, bool)> {
        let mut items = Vec::new();
        // Each entry starts on 8 bytes, which `u64` guarantees for the first one.
        let mut buffer = vec![0u64; 8192];
        while !stop.load(Ordering::Relaxed) {
            // SAFETY: the handle is open, and Windows gets the buffer's size in bytes.
            let read = unsafe {
                GetFileInformationByHandleEx(
                    HANDLE(folder.as_raw_handle()),
                    FileFullDirectoryInfo,
                    buffer.as_mut_ptr().cast(),
                    size_of_val(&buffer[..]) as u32,
                )
            };
            match read {
                Ok(()) => {}
                Err(error) if error.code() == ERROR_NO_MORE_FILES.to_hresult() => break,
                Err(error) => return Err(error.into()),
            }
            let mut offset = 0;
            loop {
                // SAFETY: Windows filled the buffer with entries. Each gives the distance to the
                // next, and 0 for the last. The name follows its entry, with its length in bytes.
                let (next, name, attributes, size, written) = unsafe {
                    let entry = buffer
                        .as_ptr()
                        .cast::<u8>()
                        .add(offset)
                        .cast::<FILE_FULL_DIR_INFO>();
                    let name = std::slice::from_raw_parts(
                        (&raw const (*entry).FileName).cast::<u16>(),
                        (*entry).FileNameLength as usize / 2,
                    );
                    (
                        (*entry).NextEntryOffset as usize,
                        OsString::from_wide(name),
                        (*entry).FileAttributes,
                        (*entry).EndOfFile,
                        (*entry).LastWriteTime,
                    )
                };
                if name != "." && name != ".." {
                    if items.len() == room {
                        return Ok((items, true));
                    }
                    items.push(Item {
                        name,
                        kind: if attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                            Kind::Link
                        } else if attributes & FILE_ATTRIBUTE_DIRECTORY.0 != 0 {
                            Kind::Folder
                        } else {
                            Kind::File
                        },
                        size,
                        // From 100 ns steps since 1601 to milliseconds since 1970.
                        modified: written / 10_000 - 11_644_473_600_000,
                    });
                }
                if next == 0 {
                    break;
                }
                offset += next;
            }
        }
        Ok((items, false))
    }
}

#[cfg(test)]
mod tests {
    use std::{fs, os::windows::process::CommandExt, process::Command};

    use tempfile::TempDir;

    use super::*;
    use crate::library::tests::{FakePlatform, folder, new_project, open};

    fn write(root: &Path, path: &str, text: &str) {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    fn run(root: &Path, scope: &str) -> Result<Inventory> {
        scan(root, scope, MAX_ENTRIES, &AtomicBool::new(false), |_| {})
    }

    fn entry<'a>(inventory: &'a Inventory, path: &str) -> &'a Entry {
        let found = inventory.entries.iter().find(|entry| entry.path == path);
        found.unwrap_or_else(|| panic!("{path} isn't in {:#?}", inventory.entries))
    }

    fn included(inventory: &Inventory) -> Vec<&str> {
        let kept = inventory.entries.iter().filter(|entry| entry.included);
        let mut paths: Vec<_> = kept.map(|entry| entry.path.as_str()).collect();
        paths.sort();
        paths
    }

    /// A junction needs no special right, unlike a symbolic link.
    fn junction(link: &Path, target: &Path) {
        let output = Command::new("cmd")
            .raw_arg(format!(
                "/c mklink /J \"{}\" \"{}\"",
                link.display(),
                target.display()
            ))
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
    }

    #[test]
    fn f01_nested_rules_apply_and_never_bring_back_a_secret() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        write(
            root,
            ".gitignore",
            "\u{feff}*.log\r\n/notes\r\n!.env\r\n!.git/\r\n",
        );
        write(root, "docs/.gitignore", "!keep.log\n!id_rsa\n");
        write(root, "docs/.unfoldignore", "private/\n!build/\n");
        for path in [
            "Été 2026/résumé 日本.md",
            "app.log",
            "notes/a.md",
            "docs/notes/b.md",
            "docs/keep.log",
            "docs/other.log",
            "docs/private/c.md",
            "docs/build/page.md",
            "docs/id_rsa",
            "build/output.js",
            "node_modules/x/index.js",
            ".git/config",
            ".ENV",
            "src/.env.local",
            "src/server.PEM",
            "src/main.rs",
        ] {
            write(root, path, "12345");
        }
        let inventory = run(root, "").unwrap();
        assert_eq!(
            included(&inventory),
            [
                ".gitignore",
                "docs",
                "docs/.gitignore",
                "docs/.unfoldignore",
                "docs/build",
                "docs/build/page.md",
                "docs/keep.log",
                "docs/notes",
                "docs/notes/b.md",
                "src",
                "src/main.rs",
                "Été 2026",
                "Été 2026/résumé 日本.md",
            ]
        );
        assert!(inventory.partial.is_empty());
        let reason = |path| entry(&inventory, path).reason.as_str();
        assert_eq!(reason("app.log"), "Ignored by .gitignore");
        assert_eq!(reason("docs/private"), "Ignored by docs/.unfoldignore");
        assert_eq!(reason("docs/keep.log"), "Kept by a rule in docs/.gitignore");
        for secret in [".ENV", ".git", "docs/id_rsa", "src/server.PEM"] {
            assert_eq!(reason(secret), "May hold secrets or Git’s own data");
        }
        // A skipped folder is never opened.
        assert!(!inventory.entries.iter().any(|e| e.path.contains("x/")));
        let main = entry(&inventory, "src/main.rs");
        assert_eq!((main.kind, main.size), (Kind::File, Some(5)));
        let real = fs::metadata(root.join("src/main.rs")).unwrap();
        let real = real.modified().unwrap();
        let real = real.duration_since(std::time::UNIX_EPOCH).unwrap();
        assert_eq!(main.modified, real.as_millis() as i64);

        // Narrowed, the rules above the scope still apply.
        let narrow = run(root, r"Docs\notes").unwrap();
        assert_eq!(included(&narrow), ["docs", "docs/notes", "docs/notes/b.md"]);
        assert_eq!(narrow.entries.len(), 3);
        assert!(!entry(&run(root, "node_modules/x").unwrap(), "node_modules").included);
        for outside in ["..", "../..", "missing", r"C:\Windows"] {
            assert!(matches!(run(root, outside), Err(AppError::Invalid(_))));
        }
    }

    #[test]
    fn f02_links_are_listed_and_never_followed_even_when_swapped_in() {
        let dir = TempDir::new().unwrap();
        let (root, outside) = (dir.path().join("project"), dir.path().join("outside"));
        write(&root, "a/inner/real.md", "");
        write(&root, "b.md", "");
        write(&outside, "sentinel.md", "");
        write(&outside, "inner/sentinel.md", "");
        junction(&root.join("loop"), &root);
        junction(&root.join("exit"), &outside);
        let inventory = run(&root, "").unwrap();
        assert_eq!(
            included(&inventory),
            ["a", "a/inner", "a/inner/real.md", "b.md"]
        );
        assert_eq!(entry(&inventory, "loop").kind, Kind::Link);
        assert_eq!(entry(&inventory, "exit").kind, Kind::Link);
        assert_eq!(inventory.entries.len(), 6);

        // The project folder's list is done, then `a` becomes a junction before it is opened.
        let swapped = scan(&root, "", 100, &AtomicBool::new(false), |_| {
            if !root.join("a.old").exists() {
                fs::rename(root.join("a"), root.join("a.old")).unwrap();
                junction(&root.join("a"), &outside);
            }
        })
        .unwrap();
        assert!(!swapped.entries.iter().any(|e| e.path.contains("sentinel")));
        assert!(!entry(&swapped, "a").included);
        assert_eq!(swapped.partial, ["Folders that couldn’t be read: 1."]);
        // The same with a real folder below the swapped one: only the handle gives it away.
        let real = handle::root(&root).unwrap().unwrap();
        assert!(handle::open(&real.join(r"a\inner")).is_err());
        assert!(handle::open(&real.join(r"a.old\inner")).is_ok());

        // Rules behind a link can't be trusted, so what they cover isn't listed.
        write(&root, "c/hidden.md", "");
        junction(&root.join(r"c\.gitignore"), &outside);
        let inventory = run(&root, "c").unwrap();
        assert_eq!(inventory.entries.len(), 1);
        assert_eq!(
            entry(&inventory, "c").reason,
            "Its ignore rules couldn’t be read"
        );
        // A project folder that is itself a link is refused.
        assert!(matches!(
            run(&root.join("exit"), ""),
            Err(AppError::Invalid(_))
        ));
    }

    #[test]
    fn f02_a_denied_folder_only_affects_itself() {
        let dir = TempDir::new().unwrap();
        write(dir.path(), "denied/secret.md", "");
        write(dir.path(), "open/a.md", "");
        let denied = dir.path().join("denied");
        let icacls = |change: &[&str]| {
            let output = Command::new("icacls").arg(&denied).args(change).output();
            assert!(output.unwrap().status.success());
        };
        icacls(&["/deny", "*S-1-1-0:(RD)"]);
        let inventory = run(dir.path(), "");
        icacls(&["/remove:d", "*S-1-1-0"]);
        let inventory = inventory.unwrap();
        assert_eq!(included(&inventory), ["open", "open/a.md"]);
        assert_eq!(entry(&inventory, "denied").reason, "Windows denied access");
        assert_eq!(inventory.partial, ["Folders that couldn’t be read: 1."]);
    }

    #[test]
    fn f02_a_capped_or_deep_list_says_so_and_a_stopped_one_gives_nothing() {
        let dir = TempDir::new().unwrap();
        for n in 0..12 {
            write(dir.path(), &format!("many/{n}.md"), "");
        }
        let capped = |max| scan(dir.path(), "", max, &AtomicBool::new(false), |_| {}).unwrap();
        assert_eq!(capped(5).entries.len(), 5);
        assert_eq!(capped(5).partial, ["It stopped at the entry limit."]);
        // Full at the end of a folder, with another one still waiting.
        assert_eq!(capped(1).partial, ["It stopped at the entry limit."]);
        assert_eq!(capped(13).entries.len(), 13);
        assert!(capped(13).partial.is_empty());

        let deep = TempDir::new().unwrap();
        write(deep.path(), &format!("{}end.md", "d/".repeat(21)), "");
        let inventory = run(deep.path(), "").unwrap();
        assert_eq!(inventory.entries.len(), 20);
        assert_eq!(inventory.entries[19].reason, "Too deep to open");
        assert_eq!(inventory.partial.len(), 1);

        let stop = AtomicBool::new(false);
        let stopped = scan(dir.path(), "", 100, &stop, |_| {
            stop.store(true, Ordering::Relaxed)
        });
        assert!(matches!(stopped, Err(AppError::Cancelled)));
    }

    #[tokio::test]
    async fn f01_only_the_folder_the_window_named_is_listed() {
        let dir = TempDir::new().unwrap();
        let library = open(&dir, &FakePlatform::default()).await;
        let root = folder(&dir, "Thesis");
        write(Path::new(&root), "draft.md", "");
        let id = library
            .create_project(new_project(&root), "")
            .await
            .unwrap();
        let shown = library.projects().await.unwrap()[0].root_path.clone();
        let ask = |shown| library.inventory(id, shown, String::new(), |_| {});
        assert_eq!(included(&ask(&shown).await.unwrap()), ["draft.md"]);
        assert!(matches!(ask(r"D:\Old").await, Err(AppError::Invalid(_))));
        library.set_archived(id, true).await.unwrap();
        assert!(matches!(ask(&shown).await, Err(AppError::Archived)));
    }
}
