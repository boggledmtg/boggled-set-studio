use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::Path;
use std::sync::Arc;

use domain::text_fields::{self, TextField, TextScope};
use serde_json::Value;

use crate::{atomic_write, card_clipboard::ClipboardCard, StoreError};

type Bytes = Arc<[u8]>;
pub type EditFiles = Vec<(String, Option<Vec<u8>>)>;

pub enum TextFieldChange {
    Add { key: Option<String>, label: String },
    Remove(String),
}

struct Edit {
    label: String,
    before: BTreeMap<String, Option<Bytes>>,
    after: BTreeMap<String, Option<Bytes>>,
}

#[derive(Default)]
pub(crate) struct Workspace {
    pub(crate) clipboard: Arc<[ClipboardCard]>,
    disk: BTreeMap<String, Bytes>,
    staged: BTreeMap<String, Option<Bytes>>,
    derived: BTreeMap<String, Option<Bytes>>,
    previews: HashSet<String>,
    epoch: u64,
    undo: Vec<Edit>,
    redo: Vec<Edit>,
}

const FOLDERS: &[&str] = &["cards", "tokens", "art", "symbols", "renders", ".boggled/render-cache"];

impl Workspace {
    fn document(&self, path: &str) -> Result<Value, StoreError> {
        let bytes = self.read(path).ok_or(StoreError::NotFound)?;
        let document: Value = serde_json::from_slice(&bytes)
            .map_err(|error| StoreError::Message(format!("{path} is not valid JSON: {error}")))?;
        if !document.is_object() {
            return Err(StoreError::Message(format!("{path} must contain a JSON object")));
        }
        Ok(document)
    }

    pub fn change_text_fields(&mut self, scope: TextScope, change: TextFieldChange) -> Result<(), StoreError> {
        let mut set = self.document("set.json")?;
        let mut fields = text_fields::definitions(&set, scope);
        let label = match change {
            TextFieldChange::Add { key, label } => {
                let label = label.trim().to_owned();
                let key = key.unwrap_or_else(|| scope.key_for(&label));
                if label.is_empty() || label.chars().any(char::is_control)
                    || key.is_empty() || !key.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-')
                    || matches!(key.as_str(), "__proto__" | "constructor" | "prototype")
                {
                    return Err(StoreError::Message("enter a field label and a key made of letters, numbers, hyphens, or underscores".into()));
                }
                if fields.iter().any(|field| field.key.eq_ignore_ascii_case(&key) || field.label.eq_ignore_ascii_case(&label)) {
                    return Err(StoreError::Message("a field with that name or key already exists".into()));
                }
                let result = format!("Add {label} field");
                fields.push(TextField { key, label });
                result
            }
            TextFieldChange::Remove(key) => {
                let index = fields.iter().position(|field| field.key == key).ok_or(StoreError::NotFound)?;
                format!("Remove {} field", fields.remove(index).label)
            }
        };
        text_fields::write_definitions(&mut set, scope, &fields);
        let mut writes = if scope == TextScope::Cards {
            self.card_text_writes(&fields)?
        } else {
            text_fields::apply(&mut set, scope, &fields);
            Vec::new()
        };
        writes.push(("set.json".into(), Arc::from(domain::canonical_set(&set).as_bytes())));
        let before = writes.iter().map(|(path, _)| (path.clone(), self.read(path).map(|bytes| bytes.to_vec()))).collect();
        for (path, bytes) in writes {
            self.write(path, Some(bytes));
        }
        self.record(label, before);
        Ok(())
    }

    fn card_text_writes(&self, fields: &[TextField]) -> Result<Vec<(String, Bytes)>, StoreError> {
        let mut writes = Vec::new();
        for folder in ["cards", "tokens"] {
            for file in self.paths(folder).into_iter().filter(|file| file.ends_with(".json")) {
                let path = format!("{folder}/{file}");
                let original = self.document(&path)?;
                let mut document = original.clone();
                text_fields::apply(&mut document, TextScope::Cards, fields);
                if document != original {
                    writes.push((path, Arc::from(domain::canonical_face(&document).as_bytes())));
                }
            }
        }
        Ok(writes)
    }

    fn pending_card_fields(&self) -> Option<Vec<TextField>> {
        let staged: Value = serde_json::from_slice(self.staged.get("set.json")?.as_deref()?).ok()?;
        let disk: Value = serde_json::from_slice(self.disk.get("set.json")?.as_ref()).ok()?;
        let next = text_fields::definitions(&staged, TextScope::Cards);
        (next != text_fields::definitions(&disk, TextScope::Cards)).then_some(next)
    }

    fn restore_card_fields(&mut self, fields: &[TextField]) {
        let paths: Vec<_> = self.staged.keys().filter(|path| card_uuid(path).is_some()).cloned().collect();
        for path in paths {
            let Ok(mut document) = self.document(&path) else { continue };
            let fallback = self.disk.get(&path).and_then(|bytes| serde_json::from_slice(bytes).ok()).unwrap_or(Value::Null);
            text_fields::apply_with_fallback(&mut document, TextScope::Cards, fields, &fallback);
            self.write(path, Some(Arc::from(domain::canonical_face(&document).as_bytes())));
        }
    }

    pub fn load(root: &Path) -> Result<Self, StoreError> {
        Ok(Self {
            disk: scan(root)?,
            ..Self::default()
        })
    }

    pub fn read(&self, path: &str) -> Option<Bytes> {
        self.staged
            .get(path)
            .or_else(|| self.derived.get(path))
            .map_or_else(|| self.disk.get(path).cloned(), Clone::clone)
    }

    pub fn paths(&self, folder: &str) -> Vec<String> {
        let prefix = format!("{folder}/");
        self.disk
            .keys()
            .chain(self.staged.keys())
            .filter_map(|path| {
                let name = path.strip_prefix(&prefix)?;
                (!name.contains('/') && self.read(path).is_some()).then(|| name.to_owned())
            })
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }

    pub fn write(&mut self, path: String, bytes: Option<Bytes>) {
        if render_path(&path) {
            self.derived.insert(path.clone(), bytes);
            if let Some(uuid) = path
                .strip_prefix("renders/")
                .and_then(|path| path.strip_suffix(".png"))
            {
                self.previews.remove(uuid);
            }
            return;
        }
        if bytes.as_deref() == self.read(&path).as_deref() {
            return;
        }
        self.invalidate(&path);
        if bytes.as_deref() == self.disk.get(&path).map(AsRef::as_ref) {
            self.staged.remove(&path);
        } else {
            self.staged.insert(path, bytes);
        }
    }

    pub fn dirty(&self) -> bool {
        !self.staged.is_empty()
    }
    pub fn epoch(&self) -> u64 {
        self.epoch
    }
    pub fn picture(&self, uuid: &str) -> Option<(Bytes, String)> {
        if !self.previews.contains(uuid) {
            return None;
        }
        let image = self.read(&format!("renders/{uuid}.png"))?;
        let face = self
            .read(&format!("cards/{uuid}.json"))
            .or_else(|| self.read(&format!("tokens/{uuid}.json")))?;
        Some((image, domain::content_hash(&face)))
    }
    pub fn ready_previews(&self) -> usize {
        self.previews.len()
    }

    pub fn remember(&mut self, uuid: String, epoch: u64) {
        if epoch == self.epoch {
            self.previews.insert(uuid);
        }
    }

    pub fn record(&mut self, label: String, before: EditFiles) {
        let mut edit = Edit {
            label,
            before: BTreeMap::new(),
            after: BTreeMap::new(),
        };
        for (path, bytes) in before {
            let after = self.read(&path);
            if bytes.as_deref() != after.as_deref() {
                edit.before.insert(path.clone(), bytes.map(Arc::from));
                edit.after.insert(path, after);
            }
        }
        if !edit.before.is_empty() {
            self.undo.push(edit);
            self.redo.clear();
        }
    }

    pub fn labels(&self) -> (Vec<String>, Vec<String>) {
        let labels = |stack: &[Edit]| stack.iter().rev().map(|item| item.label.clone()).collect();
        (labels(&self.undo), labels(&self.redo))
    }

    pub fn step(&mut self, undo: bool) -> bool {
        let Some(edit) = (if undo { &mut self.undo } else { &mut self.redo }).pop() else {
            return false;
        };
        for (path, value) in if undo { &edit.before } else { &edit.after } {
            self.write(path.clone(), value.clone());
        }
        (if undo { &mut self.redo } else { &mut self.undo }).push(edit);
        true
    }

    pub fn discard(&mut self) {
        self.staged.clear();
        self.derived.clear();
        self.previews.clear();
        self.undo.clear();
        self.redo.clear();
        self.epoch += 1;
    }

    fn invalidate(&mut self, path: &str) {
        if let Some(uuid) = card_uuid(path) {
            let mut affected = vec![uuid.to_owned()];
            if let Some(doc) = self
                .read(path)
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
            {
                if let Some(ids) = doc["otherFaceIds"].as_array() {
                    affected.extend(ids.iter().filter_map(|id| id.as_str().map(str::to_owned)));
                }
            }
            for id in affected {
                self.previews.remove(&id);
            }
            self.epoch += 1;
        } else if let Some(uuid) = render_uuid(path) {
            self.previews.remove(uuid);
            self.epoch += 1;
        } else if path.starts_with("art/") || path.starts_with("symbols/") {
            self.previews.clear();
            self.epoch += 1;
        }
    }

    fn replace_disk(&mut self, path: String, next: Option<Bytes>) -> bool {
        if self.disk.get(&path).map(AsRef::as_ref) == next.as_deref() {
            return false;
        }
        let replaced_schema = path == "set.json" && self.pending_card_fields().is_some();
        self.invalidate(&path);
        self.derived.remove(&path);
        self.staged.remove(&path);
        if let Some(uuid) = card_uuid(&path) {
            // The illustration operation stages the card reference and bytes together.
            self.staged.retain(|file, _| {
                !file.starts_with("art/")
                    || Path::new(file).file_stem().and_then(|stem| stem.to_str()) != Some(uuid)
            });
        }
        if !render_path(&path) {
            self.undo.retain(|edit| {
                !edit.before.contains_key(&path)
                    && edit.before.keys().all(|key| {
                        card_uuid(&path).is_none_or(|uuid| {
                            !key.starts_with("art/")
                                || Path::new(key).file_stem().and_then(|stem| stem.to_str())
                                    != Some(uuid)
                        })
                    })
            });
            self.redo.clear();
        }
        if let Some(bytes) = next {
            self.disk.insert(path.clone(), bytes);
        } else {
            self.disk.remove(&path);
        }
        // A replacement can point to a different linked face.
        if card_uuid(&path).is_some() {
            self.invalidate(&path);
        }
        if replaced_schema {
            if let Ok(set) = self.document("set.json") {
                self.restore_card_fields(&text_fields::definitions(&set, TextScope::Cards));
            }
        }
        true
    }

    pub fn refresh(&mut self, root: &Path, paths: &[String]) -> Result<Vec<String>, StoreError> {
        let mut changed = Vec::new();
        if paths
            .iter()
            .any(|path| path == "*" || FOLDERS.contains(&path.as_str()))
        {
            let mut current = scan(root)?;
            let paths: BTreeSet<_> = self.disk.keys().chain(current.keys()).cloned().collect();
            for path in paths {
                let bytes = current.remove(&path);
                if self.replace_disk(path.clone(), bytes) {
                    changed.push(path);
                }
            }
        } else {
            for path in paths.iter().filter(|path| tracked(path)) {
                if self.replace_disk(path.clone(), disk_bytes(&root.join(path))?) {
                    changed.push(path.clone());
                }
            }
        }
        Ok(changed)
    }

    pub fn save(&mut self, root: &Path) -> Result<(EditFiles, Vec<String>), StoreError> {
        let mut schema_replaced = Vec::new();
        if self.pending_card_fields().is_some() {
            schema_replaced = self.refresh(root, &["cards".into(), "tokens".into()])?;
            if let Some(fields) = self.pending_card_fields() {
                for (path, bytes) in self.card_text_writes(&fields)? {
                    self.write(path, Some(bytes));
                }
            }
        }
        let paths = self.staged.keys().cloned().collect::<Vec<_>>();
        let mut replaced = schema_replaced;
        replaced.extend(self.refresh(root, &paths)?);
        let mut before = Vec::new();
        for path in paths {
            let result = (|| {
                let file = root.join(&path);
                if self.replace_disk(path.clone(), disk_bytes(&file)?) {
                    replaced.push(path.clone());
                }
                let Some(value) = self.staged.get(&path) else {
                    return Ok(());
                };
                let previous = self.disk.get(&path).map(|bytes| bytes.to_vec());
                write_disk(&file, value.as_deref())?;
                before.push((path.clone(), previous));
                Ok(())
            })();
            if let Err(error) = result {
                for (path, bytes) in before.iter().rev() {
                    let _ = write_disk(&root.join(path), bytes.as_deref());
                }
                return Err(error);
            }
        }
        for (path, value) in std::mem::take(&mut self.staged) {
            if let Some(bytes) = value {
                self.disk.insert(path, bytes);
            } else {
                self.disk.remove(&path);
            }
        }
        // The generated files are disposable. Publish only verified preview
        // pairs and remove the generated files of faces deleted by this save.
        if !before.is_empty() {
            let deleted: BTreeSet<_> = before
                .iter()
                .filter_map(|(file, _)| {
                    (!self.disk.contains_key(file))
                        .then(|| card_uuid(file))
                        .flatten()
                        .map(str::to_owned)
                })
                .collect();
            let mut renders: Vec<_> = self
                .derived
                .keys()
                .filter(|path| {
                    render_uuid(path)
                        .is_some_and(|uuid| self.previews.contains(uuid) || deleted.contains(uuid))
                })
                .cloned()
                .collect();
            renders.sort_by_key(|path| !path.starts_with("renders/"));
            for path in renders {
                let bytes = self.derived.get(&path).cloned().expect("derived file");
                if write_disk(&root.join(&path), bytes.as_deref()).is_ok() {
                    self.derived.remove(&path);
                    if let Some(bytes) = bytes {
                        self.disk.insert(path, bytes);
                    } else {
                        self.disk.remove(&path);
                    }
                }
            }
        }
        Ok((before, replaced))
    }
}

fn card_uuid(path: &str) -> Option<&str> {
    let (dir, name) = path.split_once('/')?;
    matches!(dir, "cards" | "tokens")
        .then_some(name)?
        .strip_suffix(".json")
}

fn render_path(path: &str) -> bool {
    path.starts_with("renders/") || path.starts_with(".boggled/render-cache/")
}

fn render_uuid(path: &str) -> Option<&str> {
    path.strip_prefix("renders/")
        .and_then(|name| name.strip_suffix(".png"))
        .or_else(|| {
            path.strip_prefix(".boggled/render-cache/")
                .and_then(|name| name.strip_suffix(".json"))
        })
}
pub(crate) fn tracked(path: &str) -> bool {
    path == "set.json"
        || (!path.ends_with(".tmp")
            && FOLDERS.iter().any(|dir| {
                path.strip_prefix(dir)
                    .is_some_and(|tail| tail.starts_with('/'))
            }))
}

fn disk_bytes(path: &Path) -> Result<Option<Bytes>, StoreError> {
    if path.is_dir() {
        return Ok(None);
    }
    match fs::read(path) {
        Ok(bytes) => Ok(Some(Arc::from(bytes))),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}

fn scan(root: &Path) -> Result<BTreeMap<String, Bytes>, StoreError> {
    fn visit(
        root: &Path,
        dir: &Path,
        files: &mut BTreeMap<String, Bytes>,
    ) -> Result<(), StoreError> {
        if !dir.exists() {
            return Ok(());
        }
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            let kind = entry.file_type()?;
            if kind.is_dir() {
                visit(root, &path, files)?;
            } else if kind.is_file() {
                let rel = path
                    .strip_prefix(root)
                    .expect("file under set")
                    .to_string_lossy()
                    .replace('\\', "/");
                if tracked(&rel) && !rel.ends_with("/.gitkeep") {
                    if let Some(bytes) = disk_bytes(&path)? {
                        files.insert(rel, bytes);
                    }
                }
            }
        }
        Ok(())
    }
    let mut files = BTreeMap::new();
    if let Some(bytes) = disk_bytes(&root.join("set.json"))? {
        files.insert("set.json".into(), bytes);
    }
    for folder in FOLDERS {
        visit(root, &root.join(folder), &mut files)?;
    }
    Ok(files)
}

fn write_disk(path: &Path, bytes: Option<&[u8]>) -> Result<(), StoreError> {
    if let Some(bytes) = bytes {
        return atomic_write(path, bytes);
    }
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.into()),
    }
}
