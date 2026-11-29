use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use domain::{canonical_face, crucible_link, next_collector_number};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{check_id, FaceRef, SetRoot, StoreError};

pub(crate) struct ClipboardCard {
    faces: Vec<ClipboardFace>,
}

struct ClipboardFace {
    face: FaceRef,
    art: Option<ClipboardArt>,
}

struct ClipboardArt {
    extension: String,
    bytes: Arc<[u8]>,
}

impl SetRoot {
    pub fn has_copied_cards(&self) -> bool {
        self.memory()
            .is_some_and(|workspace| !workspace.clipboard.is_empty())
    }

    pub fn copy_cards(&self, ids: &[String]) -> Result<(), StoreError> {
        if ids.is_empty() {
            return Err(StoreError::Message("select cards to copy".into()));
        }
        let mut copied = HashSet::new();
        let mut clipboard = Vec::new();
        for id in ids {
            check_id(id)?;
            if copied.contains(id) {
                continue;
            }
            let first = self.read_face(id)?;
            let other_ids = face_links(&first)?;
            let mut group_ids = HashSet::from([id.clone()]);
            let mut faces = Vec::with_capacity(other_ids.len() + 1);
            for other in other_ids {
                check_id(other)?;
                if !group_ids.insert(other.into()) {
                    return Err(invalid_links());
                }
                faces.push(self.read_face(other)?);
            }
            faces.push(first);
            for face in &faces {
                let links = face_links(face)?;
                if face.folder != faces[0].folder
                    || copied.contains(&face.uuid)
                    || links.len() + 1 != group_ids.len()
                    || links.iter().copied().collect::<HashSet<_>>().len() != links.len()
                    || links
                        .iter()
                        .any(|&id| id == face.uuid || !group_ids.contains(id))
                {
                    return Err(invalid_links());
                }
            }
            faces.sort_by(|a, b| a.value["side"].as_str().cmp(&b.value["side"].as_str()));
            let faces = faces
                .into_iter()
                .map(|face| {
                    let art = self.copy_illustration(&face)?;
                    Ok(ClipboardFace { face, art })
                })
                .collect::<Result<Vec<_>, StoreError>>()?;
            clipboard.push(ClipboardCard { faces });
            copied.extend(group_ids);
        }
        self.memory().expect("editor workspace").clipboard = clipboard.into();
        Ok(())
    }

    pub fn paste_cards(&self, auto_render: bool) -> Result<Vec<String>, StoreError> {
        let clipboard = Arc::clone(&self.memory().expect("editor workspace").clipboard);
        if clipboard.is_empty() {
            return Err(StoreError::Message("copy cards before pasting".into()));
        }
        let (set, _) = self.read_set()?;
        let fields = domain::text_fields::definitions(&set, domain::text_fields::TextScope::Cards);
        let mut numbers: HashMap<String, Vec<String>> = HashMap::new();
        for face in self.list_faces()? {
            if let Some(number) = face.value["number"].as_str() {
                numbers.entry(face.folder).or_default().push(number.into());
            }
        }
        let mut files = Vec::new();
        let mut selected = Vec::new();
        for card in clipboard.iter() {
            let folder = &card.faces[0].face.folder;
            let used = numbers.entry(folder.clone()).or_default();
            let number = next_collector_number(used);
            used.push(number.clone());
            let ids: HashMap<_, _> = card
                .faces
                .iter()
                .map(|source| (source.face.uuid.as_str(), Uuid::new_v4().to_string()))
                .collect();
            selected.push(ids[card.faces[0].face.uuid.as_str()].clone());
            for source in &card.faces {
                let uuid = &ids[source.face.uuid.as_str()];
                let mut doc = source.face.value.clone();
                domain::text_fields::apply(&mut doc, domain::text_fields::TextScope::Cards, &fields);
                doc["uuid"] = json!(uuid);
                doc["number"] = json!(number);
                doc["setCode"] = json!(set["code"].as_str().unwrap_or("SET"));
                if let Some(links) = doc.get_mut("otherFaceIds").and_then(Value::as_array_mut) {
                    for link in links {
                        *link = json!(ids[link.as_str().expect("validated link")]);
                    }
                }
                let studio = doc.get_mut("boggled").and_then(Value::as_object_mut);
                if let Some(studio) = studio {
                    studio.remove("renderFile");
                    studio.remove("artFile");
                }
                if let Some(art) = &source.art {
                    let path = format!("art/{uuid}.{}", art.extension);
                    doc["boggled"]["artFile"] = json!(path);
                    files.push((path, Arc::clone(&art.bytes)));
                }
                if auto_render
                    && domain::is_supported_frame(doc.as_object().expect("validated face"))
                {
                    if !doc["boggled"].is_object() {
                        doc["boggled"] = json!({});
                    }
                    doc["boggled"]["renderFile"] = json!(format!("renders/{uuid}.png"));
                }
                files.push((
                    format!("{folder}/{uuid}.json"),
                    Arc::from(canonical_face(&doc).as_bytes()),
                ));
            }
        }
        let mut workspace = self.memory().expect("editor workspace");
        if files.iter().any(|(path, _)| workspace.read(path).is_some()) {
            return Err(StoreError::Conflict);
        }
        let before = files.iter().map(|(path, _)| (path.clone(), None)).collect();
        for (path, bytes) in files {
            workspace.write(path, Some(bytes));
        }
        workspace.record("Paste cards".into(), before);
        Ok(selected)
    }

    fn copy_illustration(&self, face: &FaceRef) -> Result<Option<ClipboardArt>, StoreError> {
        let Some(path) = face.value["boggled"]["artFile"]
            .as_str()
            .filter(|p| !p.is_empty())
        else {
            return Ok(None);
        };
        let ext = Path::new(path)
            .extension()
            .and_then(|ext| ext.to_str())
            .filter(|ext| !ext.is_empty() && ext.bytes().all(|b| b.is_ascii_alphanumeric()))
            .unwrap_or("png");
        match self.read_bytes(path) {
            Ok(bytes) => Ok(Some(ClipboardArt {
                extension: ext.into(),
                bytes: bytes.into(),
            })),
            Err(StoreError::NotFound) => Ok(None),
            Err(error) => Err(error),
        }
    }
}

fn face_links(face: &FaceRef) -> Result<Vec<&str>, StoreError> {
    let doc = face
        .value
        .as_object()
        .ok_or_else(|| StoreError::Message("card must be a JSON object".into()))?;
    let links = match doc.get("otherFaceIds") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(links)) => links
            .iter()
            .map(|id| id.as_str().ok_or_else(invalid_links))
            .collect::<Result<Vec<_>, _>>()?,
        _ => return Err(invalid_links()),
    };
    if links.is_empty()
        && crucible_link(
            doc.get("layout")
                .and_then(Value::as_str)
                .unwrap_or_default(),
        )
        .is_some()
    {
        return Err(invalid_links());
    }
    Ok(links)
}

fn invalid_links() -> StoreError {
    StoreError::Message("linked card faces must reference each other".into())
}
