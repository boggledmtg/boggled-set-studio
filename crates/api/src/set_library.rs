use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use store::{SetRoot, StoreError};
use uuid::Uuid;

use crate::App;

pub const RARITIES: [&str; 4] = ["common", "uncommon", "rare", "mythic"];

pub fn timestamp(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn managed_path(app: &App) -> Result<PathBuf, StoreError> {
    let sets = app.support.join("sets");
    fs::create_dir_all(&sets)?;
    Ok(sets.join(Uuid::new_v4().to_string()))
}

pub fn open_document(root: &SetRoot) -> Result<(Value, String), StoreError> {
    let (document, revision) = root.read_set()?;
    if ["name", "code"].iter().any(|key| {
        document[*key]
            .as_str()
            .is_none_or(|value| value.trim().is_empty())
    }) {
        return Err(StoreError::Message(
            "BSS set.json requires a name and code".into(),
        ));
    }
    Ok((document, revision))
}

pub fn mark_modified(document: &mut Value, time: SystemTime) {
    if document
        .get("lastModified")
        .is_some_and(|value| !value.is_null())
    {
        document["lastModified"] = json!(timestamp(time));
        return;
    }
    if !document["boggled"].is_object() {
        document["boggled"] = json!({});
    }
    document["boggled"]["lastModified"] = json!(timestamp(time));
}

pub fn ensure_modified(root: &SetRoot, document: &mut Value, revision: &str) -> Value {
    let existing = document
        .get("lastModified")
        .filter(|value| !value.is_null())
        .or_else(|| {
            document["boggled"]
                .get("lastModified")
                .filter(|value| !value.is_null())
        });
    if let Some(existing) = existing {
        return existing.clone();
    }
    let path = root.path().join("set.json");
    let mut time = fs::metadata(path)
        .and_then(|file| file.modified())
        .unwrap_or(UNIX_EPOCH);
    for folder in ["cards", "tokens", "art", "symbols"] {
        if let Ok(entries) = fs::read_dir(root.path().join(folder)) {
            for entry in entries.flatten() {
                if let Ok(modified) = entry.metadata().and_then(|file| file.modified()) {
                    time = time.max(modified);
                }
            }
        }
    }
    mark_modified(document, time);
    let _ = root.write_set(document, Some(revision));
    document["boggled"]["lastModified"].clone()
}

pub fn recent(app: &App) -> Vec<Value> {
    let mut config = app.config.lock().expect("config");
    let mut current = Vec::new();
    let mut tiles = Vec::new();
    for path in &config.recent_sets {
        let Ok(root) = SetRoot::open(Path::new(path)) else {
            continue;
        };
        let Ok((mut document, revision)) = open_document(&root) else {
            continue;
        };
        let last_modified = ensure_modified(&root, &mut document, &revision);
        let faces = root.list_faces().unwrap_or_default();
        let cards: std::collections::HashSet<_> = faces
            .iter()
            .map(|face| {
                face.value["otherFaceIds"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .fold(face.uuid.as_str(), std::cmp::min)
            })
            .collect();
        let icon = RARITIES
            .iter()
            .find_map(|rarity| icon_bytes(&root, rarity).ok().flatten())
            .map(data_url);
        tiles.push(json!({
            "path": path, "name": document["name"], "code": document["code"],
            "cards": cards.len(), "lastModified": last_modified,
            "lastOpened": config.last_opened.get(path), "icon": icon,
        }));
        current.push(path.clone());
    }
    tiles.sort_by_key(|tile| std::cmp::Reverse(tile["lastOpened"].as_u64().unwrap_or_default()));
    if current != config.recent_sets {
        config.last_opened.retain(|path, _| current.contains(path));
        config.recent_sets = current;
        config.save(&app.support);
    }
    tiles
}

pub fn icon_path(rarity: &str) -> Result<String, StoreError> {
    if !RARITIES.contains(&rarity) {
        return Err(StoreError::Message(
            "rarity must be common, uncommon, rare, or mythic".into(),
        ));
    }
    Ok(format!("symbols/set-{rarity}.png"))
}

pub fn icon_bytes(root: &SetRoot, rarity: &str) -> Result<Option<Vec<u8>>, StoreError> {
    match root.read_bytes(&icon_path(rarity)?) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(StoreError::NotFound) => Ok(None),
        Err(error) => Err(error),
    }
}

pub fn data_url(bytes: Vec<u8>) -> String {
    format!("data:image/png;base64,{}", STANDARD.encode(bytes))
}

pub fn validate_icon(bytes: &[u8]) -> Result<(), StoreError> {
    let error = || {
        StoreError::Message("set icon must be a valid PNG, at most 1 MiB and 1024 × 1024".into())
    };
    if bytes.len() > 1024 * 1024 {
        return Err(error());
    }
    let mut reader = png::Decoder::new(Cursor::new(bytes))
        .read_info()
        .map_err(|_| error())?;
    if reader.info().width > 1024 || reader.info().height > 1024 {
        return Err(error());
    }
    let mut pixels = vec![0; reader.output_buffer_size().ok_or_else(error)?];
    reader.next_frame(&mut pixels).map_err(|_| error())?;
    Ok(())
}
