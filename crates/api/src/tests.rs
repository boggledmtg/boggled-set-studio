//! HTTP coverage for the edits a person can make, and for undoing each one.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use base64::{engine::general_purpose::STANDARD, Engine};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use store::SetRoot;
use tower::ServiceExt;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use crate::{router, App};

struct Api {
    app: Arc<App>,
    home: PathBuf,
}

struct Reply {
    status: StatusCode,
    revision: Option<String>,
    body: Value,
    bytes: Vec<u8>,
}

impl Api {
    fn new() -> Self {
        let home = std::env::temp_dir().join(format!("boggled-api-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&home).unwrap();
        Self {
            app: App::new(home.clone(), "test-token".into()),
            home,
        }
    }

    async fn send(
        &self,
        method: &str,
        uri: &str,
        set: Option<&Path>,
        if_match: Option<&str>,
        body: Option<Value>,
        auth: bool,
    ) -> Reply {
        self.request(method, uri, set, if_match, body, auth, false).await
    }

    async fn editor(&self, method: &str, uri: &str, set: &Path, revision: Option<&str>, body: Option<Value>) -> Reply {
        self.request(method, uri, Some(set), revision, body, true, true).await
    }

    async fn request(
        &self,
        method: &str,
        uri: &str,
        set: Option<&Path>,
        if_match: Option<&str>,
        body: Option<Value>,
        auth: bool,
        editor: bool,
    ) -> Reply {
        let mut builder = Request::builder().method(method).uri(uri);
        if auth {
            builder = builder.header(header::AUTHORIZATION, "Bearer test-token");
        }
        if editor {
            builder = builder.header("x-boggled-workspace", "editor");
        }
        if let Some(set) = set {
            builder = builder.header("x-boggled-set", set.display().to_string());
        }
        if let Some(revision) = if_match {
            builder = builder.header(header::IF_MATCH, revision);
        }
        let request = match body {
            Some(body) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&body).unwrap()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };
        let response = router(self.app.clone()).oneshot(request).await.unwrap();
        let status = response.status();
        let revision = response
            .headers()
            .get("x-revision")
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Reply {
            status,
            revision,
            body,
            bytes: bytes.to_vec(),
        }
    }

    fn render_requests(&self) -> usize {
        self.app.renderer.lock().unwrap().requests
    }

    async fn picture(&self, set: &Path, uuid: &str) -> Reply {
        let reply = self.send("GET", &format!("/api/cards/{uuid}/picture"), Some(set), None, None, true).await;
        assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
        assert!(reply.bytes.starts_with(b"\x89PNG"));
        reply
    }

    async fn init(&self, name: &str, code: &str) -> PathBuf {
        let path = self.home.join(code);
        let reply = self
            .send(
                "POST",
                "/api/sets/init",
                None,
                None,
                Some(json!({ "path": path, "name": name, "code": code })),
                true,
            )
            .await;
        assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
        let path = PathBuf::from(reply.body["path"].as_str().unwrap());
        let root = SetRoot::open(&path).unwrap();
        let faces = root.list_faces().unwrap();
        assert_eq!(faces.len(), 1);
        assert_eq!(faces[0].value["name"], "Grizzly Bear");
        root.delete_face(&faces[0].uuid).unwrap();
        path
    }

    async fn create(&self, set: &Path, name: &str) -> (String, String) {
        let reply = self
            .send(
                "POST",
                "/api/cards",
                Some(set),
                None,
                Some(json!({
                    "name": name,
                    "manaCost": "{2}{U}",
                    "type": "Artifact Creature — Bird",
                    "power": "1",
                    "toughness": "3",
                })),
                true,
            )
            .await;
        assert_eq!(reply.status, StatusCode::CREATED, "{}", reply.body);
        (
            reply.body["uuid"].as_str().unwrap().to_string(),
            reply.revision.expect("revision"),
        )
    }

    async fn history(&self, set: &Path) -> (Vec<String>, Vec<String>) {
        let reply = self
            .send("GET", "/api/history", Some(set), None, None, true)
            .await;
        assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
        (strings(&reply.body["undo"]), strings(&reply.body["redo"]))
    }

    async fn undo(&self, set: &Path) -> Reply {
        self.send("POST", "/api/history/undo", Some(set), None, None, true)
            .await
    }

    async fn redo(&self, set: &Path) -> Reply {
        self.send("POST", "/api/history/redo", Some(set), None, None, true)
            .await
    }
}

#[tokio::test]
async fn editor_warms_existing_cards_and_serves_ready_images_without_the_render_worker() {
    let api = Api::new();
    let set = api.init("Warm previews", "WRM").await;
    let root = SetRoot::open(&set).unwrap();
    for uuid in ["first", "second"] {
        root.write_face("cards", uuid, &json!({
            "uuid": uuid, "name": uuid, "layout": "normal", "type": "Creature",
        }), None).unwrap();
    }
    let mut state = api.editor("GET", "/api/workspace", &set, None, None).await;
    assert_eq!(state.status, StatusCode::OK);
    tokio::time::timeout(std::time::Duration::from_secs(4), async {
        while state.body["ready"] != 2 {
            tokio::time::sleep(std::time::Duration::from_millis(15)).await;
            state = api.editor("GET", "/api/workspace", &set, None, None).await;
        }
    }).await.expect("both previews warm in background");
    assert_eq!(state.body["dirty"], false);
    assert_eq!(api.render_requests(), 2);
    assert!(!set.join("renders/first.png").exists());

    let worker = api.app.renderer.lock().unwrap();
    let preview = tokio::time::timeout(std::time::Duration::from_millis(500),
        api.editor("GET", "/api/cards/first/picture", &set, None, None))
        .await.expect("ready PNG waits for neither a worker nor a render job");
    assert_eq!(preview.status, StatusCode::OK);
    assert!(preview.bytes.starts_with(b"\x89PNG"));
    assert_eq!(worker.requests, 2);
}

#[tokio::test]
async fn editor_save_flushes_card_creation_deletion_illustration_and_set_info_together() {
    let api = Api::new();
    let set = api.init("Original", "SAV").await;
    let (old, _) = api.create(&set, "Delete on save").await;
    let root = SetRoot::open(&set).unwrap();
    assert_eq!(api.editor("GET", "/api/workspace", &set, None, None).await.body["dirty"], false);
    let created = api.editor("POST", "/api/cards", &set, None, Some(json!({ "name": "New draft", "layout": "transform" }))).await;
    assert_eq!(created.status, StatusCode::CREATED);
    let uuid = created.body["uuid"].as_str().unwrap();
    let back = created.body["otherFaceIds"][0].as_str().unwrap();
    let art = api.home.join("source.png");
    std::fs::write(&art, STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP8z4AdMOEQH6QSAM1BAQ/oQeJvAAAAAElFTkSuQmCC").unwrap()).unwrap();
    let assigned = api.editor("POST", &format!("/api/cards/{uuid}/art"), &set, created.revision.as_deref(),
        Some(json!({ "path": art }))).await;
    assert_eq!(assigned.status, StatusCode::OK);
    let rel = assigned.body["boggled"]["artFile"].as_str().unwrap();
    assert_eq!(api.editor("DELETE", &format!("/api/cards/{old}"), &set, None, None).await.status, StatusCode::OK);
    let changed = api.editor("PUT", "/api/set", &set, Some(&root.read_set().unwrap().1),
        Some(json!({ "name": "Changed in editor", "code": "SAV" }))).await;
    assert_eq!(changed.status, StatusCode::OK);
    assert_eq!(api.editor("GET", "/api/workspace", &set, None, None).await.body["dirty"], true);
    assert_eq!(root.read_set().unwrap().0["name"], "Original");
    assert!(root.read_face(&old).is_ok());
    assert!(root.read_face(uuid).is_err());
    assert!(root.read_bytes(rel).is_err());
    assert!(root.read_bytes(&format!("renders/{uuid}.png")).is_err());

    let saved = api.editor("POST", "/api/workspace/save", &set, None, None).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
    assert_eq!(saved.body["dirty"], false);
    assert_eq!(root.read_set().unwrap().0["name"], "Changed in editor");
    assert!(root.read_face(&old).is_err());
    assert!(root.read_bytes(&format!("renders/{old}.png")).is_err());
    assert!(root.read_face(uuid).is_ok());
    assert!(root.read_face(back).is_ok());
    assert_eq!(root.read_bytes(rel).unwrap(), std::fs::read(art).unwrap());
    assert!(root.read_bytes(&format!("renders/{uuid}.png")).unwrap().starts_with(b"\x89PNG"));
    assert_eq!(api.history(&set).await.0[0], "Save editor changes");
    assert_eq!(api.editor("POST", "/api/history/undo", &set, None, None).await.status, StatusCode::OK);
    assert_eq!(api.editor("GET", "/api/set", &set, None, None).await.body["name"], "Original");
    assert_eq!(root.read_set().unwrap().0["name"], "Changed in editor");
}

#[tokio::test]
async fn disk_and_api_changes_replace_staged_editor_files_and_win_a_save_race() {
    let api = Api::new();
    let set = api.init("Agent edits", "AGT").await;
    let (one, original) = api.create(&set, "First").await;
    let (two, second) = api.create(&set, "Second").await;
    let first = format!("/api/cards/{one}");
    let other = format!("/api/cards/{two}");
    let root = SetRoot::open(&set).unwrap();
    api.editor("GET", "/api/workspace", &set, None, None).await;
    for (path, rev) in [(&first, &original), (&other, &second)] {
        let edit = api.editor("PUT", path, &set, Some(rev), Some(json!({ "name": "Draft" }))).await;
        assert_eq!(edit.status, StatusCode::OK);
    }
    assert_eq!(root.read_face(&one).unwrap().value["name"], "First");
    let agent = api.send("PUT", &first, Some(&set), Some(&original), Some(json!({ "name": "Agent" })), true).await;
    assert_eq!(agent.status, StatusCode::OK);
    assert_eq!(api.editor("GET", &first, &set, None, None).await.body["name"], "Agent");
    assert_eq!(api.editor("GET", &other, &set, None, None).await.body["name"], "Draft");
    assert_eq!(api.editor("GET", "/api/workspace", &set, None, None).await.body["dirty"], true);

    let mut face = root.read_face(&two).unwrap().value;
    face["name"] = json!("Disk version");
    root.write_face("cards", &two, &face, None).unwrap();
    let saved = api.editor("POST", "/api/workspace/save", &set, None, None).await;
    assert_eq!(saved.status, StatusCode::OK);
    assert_eq!(saved.body["dirty"], false);
    assert_eq!(root.read_face(&two).unwrap().value["name"], "Disk version");
    assert_eq!(api.editor("GET", &other, &set, None, None).await.body["name"], "Disk version");
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item.as_str().unwrap().to_string())
        .collect()
}

fn card_file(set: &Path, uuid: &str) -> PathBuf {
    set.join("cards").join(format!("{uuid}.json"))
}

#[tokio::test]
async fn a_missing_token_is_rejected() {
    let api = Api::new();
    let reply = api
        .send("GET", "/api/health", None, None, None, false)
        .await;
    assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
    let ok = api.send("GET", "/api/health", None, None, None, true).await;
    assert_eq!(ok.status, StatusCode::OK);
    assert_eq!(ok.body["os"], std::env::consts::OS);
}

#[tokio::test]
async fn auto_import_detects_sources_and_seeds_only_empty_sets() {
    let api = Api::new();
    let browse = api.send("GET", "/api/import/browse", None, None, None, false).await;
    assert_eq!(browse.status, StatusCode::UNAUTHORIZED);
    let folder = api.home.join("Empty BSS");
    let root = SetRoot::init(&folder, "Empty BSS", "BSS").unwrap();
    let opened = api.send("POST", "/api/sets/open", None, None, Some(json!({ "path": folder })), true).await;
    assert_eq!(opened.status, StatusCode::OK);
    assert!(root.list_faces().unwrap().is_empty());
    for _ in 0..2 {
        let imported = api.send("POST", "/api/import", None, None,
            Some(json!({ "source": folder, "format": "auto" })), true).await;
        assert_eq!(imported.status, StatusCode::OK, "{}", imported.body);
        assert_eq!(PathBuf::from(imported.body["setPath"].as_str().unwrap()), folder);
        let faces = root.list_faces().unwrap();
        assert_eq!(faces.len(), 1);
        assert_eq!(faces[0].value["name"], "Grizzly Bear");
        assert!(faces[0].value["boggled"]["artFile"].is_null());
    }

    let source = api.home.join("empty.mse-set");
    let mut zip = ZipWriter::new(std::fs::File::create(&source).unwrap());
    zip.start_file("set", SimpleFileOptions::default()).unwrap();
    zip.write_all(b"mse version: 2.0.2\ngame: magic\nset info:\n\ttitle: Empty MSE\n\tset code: MSE\n").unwrap();
    zip.finish().unwrap();
    let reply = api.send("POST", "/api/import", None, None,
        Some(json!({ "source": source, "format": "auto" })), true).await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert_eq!(reply.body["cards"], 1);
    let path = PathBuf::from(reply.body["setPath"].as_str().unwrap());
    let faces = SetRoot::open(&path).unwrap().list_faces().unwrap();
    assert_eq!(faces.len(), 1);
    assert_eq!(faces[0].value["name"], "Grizzly Bear");
    assert!(faces[0].value["boggled"]["artFile"].is_null());
    assert_eq!(api.undo(&path).await.status, StatusCode::OK);
    assert!(!path.exists());
}

#[tokio::test]
async fn text_fields_stage_values_and_schema_across_faces_and_support_undo() {
    let api = Api::new();
    api.app.config.lock().unwrap().auto_render = false;
    let set = api.init("Managed text", "TXT").await;
    let (card, _) = api.create(&set, "Brass Owl").await;
    let linked = api.send("POST", "/api/cards", Some(&set), None, Some(json!({ "layout": "transform" })), true).await;
    let token = api.send("POST", "/api/cards", Some(&set), None, Some(json!({ "layout": "token" })), true).await;
    let ids = [card.as_str(), linked.body["uuid"].as_str().unwrap(),
        linked.body["otherFaceIds"][0].as_str().unwrap(), token.body["uuid"].as_str().unwrap()];
    let card_url = format!("/api/cards/{card}");
    api.editor("GET", "/api/workspace", &set, None, None).await;
    let defaults = api.editor("GET", "/api/text-fields", &set, None, None).await;
    assert_eq!(defaults.body["set"].as_array().unwrap().len(), 3);
    assert_eq!(defaults.body["cards"].as_array().unwrap().len(), 3);

    for (scope, label) in [("cards", "Balance notes"), ("set", "World history")] {
        let path = format!("/api/text-fields/{scope}");
        let response = api.editor("POST", &path, &set, None, Some(json!({ "label": label }))).await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let duplicate = api.editor("POST", &path, &set, None, Some(json!({ "label": label }))).await;
        assert_eq!(duplicate.status, StatusCode::BAD_REQUEST);
    }
    let disk = SetRoot::open(&set).unwrap();
    assert!(disk.read_set().unwrap().0["boggled"]["textFields"].is_null());
    for id in ids {
        assert!(disk.read_face(id).unwrap().value["boggled"]["customText"].is_null());
        let face = api.editor("GET", &format!("/api/cards/{id}"), &set, None, None).await;
        assert_eq!(face.body["boggled"]["customText"]["balanceNotes"], "");
    }
    let document = api.editor("GET", "/api/set", &set, None, None).await;
    let written = api.editor("PUT", "/api/set", &set, document.revision.as_deref(),
        Some(json!({ "boggled": { "lore": "Set lore", "customText": { "worldHistory": "The old empire" } } }))).await;
    assert_eq!(written.status, StatusCode::OK, "{}", written.body);
    let document = api.editor("GET", &card_url, &set, None, None).await;
    let written = api.editor("PUT", &card_url, &set, document.revision.as_deref(),
        Some(json!({ "boggled": { "lore": "Card lore", "artDirection": "Ink", "customText": { "balanceNotes": "Try three mana" } } }))).await;
    assert_eq!(written.status, StatusCode::OK, "{}", written.body);
    let copy = api.editor("POST", "/api/workspace/cards/copy", &set, None,
        Some(json!({ "ids": [card] }))).await;
    assert_eq!(copy.status, StatusCode::OK);

    let removed = api.editor("DELETE", "/api/text-fields/cards/lore", &set, None, None).await;
    assert_eq!(removed.status, StatusCode::OK);
    assert!(api.editor("GET", &card_url, &set, None, None).await.body["boggled"].get("lore").is_none());
    assert_eq!(api.editor("POST", "/api/history/undo", &set, None, None).await.status, StatusCode::OK);
    assert_eq!(api.editor("GET", &card_url, &set, None, None).await.body["boggled"]["lore"], "Card lore");
    assert_eq!(api.editor("POST", "/api/history/redo", &set, None, None).await.status, StatusCode::OK);
    assert_eq!(api.editor("DELETE", "/api/text-fields/cards/balanceNotes", &set, None, None).await.status, StatusCode::OK);
    let paste = api.editor("POST", "/api/workspace/cards/paste", &set, None, None).await;
    let clone = paste.body["ids"][0].as_str().unwrap();
    let pasted = api.editor("GET", &format!("/api/cards/{clone}"), &set, None, None).await;
    assert!(pasted.body["boggled"].get("lore").is_none());
    assert!(pasted.body["boggled"].get("customText").is_none());
    assert_eq!(pasted.body["boggled"]["artDirection"], "Ink");
    let created = api.editor("POST", "/api/cards", &set, None, Some(json!({}))).await;
    assert_eq!(created.status, StatusCode::CREATED);
    assert!(created.body["boggled"].get("lore").is_none());

    let mut external = disk.read_face(ids[1]).unwrap();
    external.value["boggled"]["lore"] = json!("External update");
    external.value["name"] = json!("External name");
    disk.write_face(&external.folder, &external.uuid, &external.value, None).unwrap();
    let saved = api.editor("POST", "/api/workspace/save", &set, None, None).await;
    assert_eq!(saved.status, StatusCode::OK, "{}", saved.body);
    for face in disk.list_faces().unwrap() {
        assert!(face.value["boggled"].get("lore").is_none(), "{}", face.value);
        assert!(face.value["boggled"].get("customText").is_none(), "{}", face.value);
    }
    assert_eq!(disk.read_face(&external.uuid).unwrap().value["name"], "External name");
    let stored_set = disk.read_set().unwrap().0;
    assert_eq!(stored_set["boggled"]["lore"], "Set lore");
    assert_eq!(stored_set["boggled"]["customText"]["worldHistory"], "The old empire");
}

#[tokio::test]
async fn the_set_library_persists_open_order_and_prunes_invalid_sets() {
    let api = Api::new();
    let legacy = api.home.join("legacy");
    let old = SetRoot::init(&legacy, "Legacy", "LEG").unwrap();
    let mut set = old.read_set().unwrap().0;
    set["boggled"]["lastModified"] = json!("2001-01-01T00:00:00Z");
    old.write_set(&set, None).unwrap();
    let folder = api.send("POST", "/api/import", None, None, Some(json!({
        "source": legacy, "format": "bss",
    })), true).await;
    assert_eq!(folder.status, StatusCode::OK, "{}", folder.body);
    assert_eq!(PathBuf::from(folder.body["setPath"].as_str().unwrap()), legacy);

    let managed = api.send("POST", "/api/sets/init", None, None, Some(json!({})), true).await;
    assert_eq!(managed.status, StatusCode::OK, "{}", managed.body);
    let path = PathBuf::from(managed.body["path"].as_str().unwrap());
    assert_eq!(path.parent().unwrap(), api.home.join("sets"));
    assert!(uuid::Uuid::parse_str(path.file_name().unwrap().to_str().unwrap()).is_ok());
    let mut document = SetRoot::open(&path).unwrap().read_set().unwrap().0;
    assert_eq!(document["name"], "Untitled Set");
    assert_eq!(document["code"], "SET");
    document["boggled"].as_object_mut().unwrap().remove("lastModified");
    SetRoot::open(&path).unwrap().write_set(&document, None).unwrap();
    let linked = api.send("POST", "/api/cards", Some(&path), None, Some(json!({
        "layout": "transform", "name": "Both Faces"
    })), true).await;
    assert_eq!(linked.status, StatusCode::CREATED);
    api.send("POST", "/api/sets/open", None, None, Some(json!({ "path": legacy })), true).await;

    let invalid = api.init("Invalidated Set", "BAD").await;
    std::fs::write(invalid.join("set.json"), "{}").unwrap();
    let recent = api.send("GET", "/api/sets/recent", None, None, None, true).await;
    let tiles = recent.body["sets"].as_array().unwrap();
    assert_eq!(tiles.len(), 2);
    assert_eq!(tiles[0]["name"], "Legacy");
    assert_eq!(tiles[0]["lastModified"], "2001-01-01T00:00:00Z");
    assert_eq!(tiles[1]["name"], "Untitled Set");
    assert_eq!(tiles[1]["cards"], 2);
    assert!(tiles[1]["lastModified"].is_number());
    assert_eq!(SetRoot::open(&path).unwrap().read_set().unwrap().0["boggled"]["lastModified"], tiles[1]["lastModified"]);
    let reopened = App::new(api.home.clone(), "test-token".into());
    assert_eq!(crate::set_library::recent(&reopened), *tiles);
    assert_eq!(reopened.config.lock().unwrap().recent_sets.len(), 2);
}

#[tokio::test]
async fn rarity_icons_change_renders_and_stay_with_their_set() {
    let api = Api::new();
    let set = api.init("Symbols", "SYM").await;
    let (uuid, _) = api.create(&set, "Brass Owl").await;
    let default = api.picture(&set, &uuid).await.bytes;
    let icon = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP8z4AdMOEQH6QSAM1BAQ/oQeJvAAAAAElFTkSuQmCC";
    let file = api.home.join("upload.png");
    std::fs::write(&file, STANDARD.decode(icon).unwrap()).unwrap();
    for rarity in crate::set_library::RARITIES {
        let uploaded = api.send("PUT", &format!("/api/set/icons/{rarity}"), Some(&set), None,
            Some(json!({ "path": file })), true).await;
        assert_eq!(uploaded.status, StatusCode::OK, "{}", uploaded.body);
        assert_eq!(std::fs::read(set.join(format!("symbols/set-{rarity}.png"))).unwrap(), STANDARD.decode(icon).unwrap());
    }
    let icons = api.send("GET", "/api/set/icons", Some(&set), None, None, true).await;
    assert_eq!(icons.body["icons"].as_object().unwrap().len(), 4);
    let custom = api.picture(&set, &uuid).await.bytes;
    assert_ne!(custom, default);
    let another = api.init("Separate Set", "SEP").await;
    let (unrelated, _) = api.create(&another, "Brass Owl").await;
    let icons = api.send("GET", "/api/set/icons", Some(&another), None, None, true).await;
    assert_eq!(icons.body["icons"], json!({}));
    assert!(!api.picture(&another, &unrelated).await.bytes.is_empty());
    assert_eq!(api.picture(&set, &uuid).await.bytes, custom);
    let invalid = api.send("PUT", "/api/set/icons/common", Some(&set), None,
        Some(json!({ "png": "bm90IGEgcG5n" })), true).await;
    assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn pasting_copied_cards_stages_new_faces_and_art_in_one_history_step() {
    let api = Api::new();
    api.app.config.lock().unwrap().auto_render = false;
    let set = api.init("Duplicate", "DUP").await;
    let root = SetRoot::open(&set).unwrap();
    let linked = api
        .send(
            "POST",
            "/api/cards",
            Some(&set),
            None,
            Some(json!({
                "name": "Front", "layout": "transform", "number": "27a",
                "custom": { "note": "preserved" }
            })),
            true,
        )
        .await;
    assert_eq!(linked.status, StatusCode::CREATED);
    let front = linked.body["uuid"].as_str().unwrap();
    let back = linked.body["otherFaceIds"][0].as_str().unwrap();
    let token = api
        .send(
            "POST",
            "/api/cards",
            Some(&set),
            None,
            Some(json!({
                "name": "Token", "layout": "token", "number": "4"
            })),
            true,
        )
        .await;
    assert_eq!(token.status, StatusCode::CREATED);
    let token_id = token.body["uuid"].as_str().unwrap();
    let (single, _) = api.create(&set, "Single").await;
    let front_path = format!("/api/cards/{front}");
    api.editor("GET", "/api/workspace", &set, None, None).await;
    let front_art = api.home.join("source.png");
    let art_bytes = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP8z4AdMOEQH6QSAM1BAQ/oQeJvAAAAAElFTkSuQmCC").unwrap();
    std::fs::write(&front_art, &art_bytes).unwrap();
    let art = api
        .editor(
            "POST",
            &format!("{front_path}/art"),
            &set,
            linked.revision.as_deref(),
            Some(json!({ "path": front_art })),
        )
        .await;
    assert_eq!(art.status, StatusCode::OK, "{}", art.body);
    let draft = api.editor("GET", &front_path, &set, None, None).await;
    let edited = api
        .editor(
            "PUT",
            &front_path,
            &set,
            draft.revision.as_deref(),
            Some(json!({ "name": "Draft front" })),
        )
        .await;
    assert_eq!(edited.status, StatusCode::OK, "{}", edited.body);

    let copy_path = "/api/workspace/cards/copy";
    let paste_path = "/api/workspace/cards/paste";
    assert_eq!(
        api.editor("POST", paste_path, &set, None, None)
            .await
            .status,
        StatusCode::BAD_REQUEST
    );
    let selection = Some(json!({ "ids": [back, front, token_id, single] }));
    assert_eq!(
        api.send("POST", copy_path, Some(&set), None, selection.clone(), true)
            .await
            .status,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        api.editor("POST", copy_path, &set, None, selection)
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        api.editor("GET", "/api/workspace", &set, None, None)
            .await
            .body["hasCopiedCards"],
        true
    );
    let removed = api.editor("DELETE", &front_path, &set, None, None).await;
    assert_eq!(removed.status, StatusCode::OK);

    let pasted = api.editor("POST", paste_path, &set, None, None).await;
    assert_eq!(pasted.status, StatusCode::CREATED, "{}", pasted.body);
    let ids = strings(&pasted.body["ids"]);
    assert_eq!(ids.len(), 3);
    let mut new_faces = Vec::new();
    for id in &ids {
        let face = api
            .editor("GET", &format!("/api/cards/{id}"), &set, None, None)
            .await;
        assert_eq!(face.status, StatusCode::OK);
        assert!(matches!(
            root.read_face(id),
            Err(store::StoreError::NotFound)
        ));
        new_faces.push(face.body);
    }
    assert_eq!(new_faces[0]["name"], "Draft front");
    assert_eq!(new_faces[0]["number"], "29");
    assert_eq!(new_faces[0]["custom"], json!({ "note": "preserved" }));
    assert_eq!(new_faces[0]["side"], "a");
    assert_eq!(
        new_faces[0]["boggled"]["artFile"],
        format!("art/{}.png", ids[0])
    );
    let new_art = new_faces[0]["boggled"]["artFile"].as_str().unwrap();
    assert!(!set.join(new_art).exists());
    let new_back = new_faces[0]["otherFaceIds"][0].as_str().unwrap();
    assert_ne!(new_back, back);
    let paired = api
        .editor("GET", &format!("/api/cards/{new_back}"), &set, None, None)
        .await
        .body;
    assert_eq!(paired["otherFaceIds"], json!([ids[0]]));
    assert_eq!(paired["side"], "b");
    assert_eq!(paired["number"], new_faces[0]["number"]);
    assert_eq!(new_faces[1]["number"], "5");
    assert_eq!(new_faces[2]["number"], "30");

    let history = api.editor("GET", "/api/history", &set, None, None).await;
    assert_eq!(history.body["undo"][0], "Paste cards");
    assert_eq!(
        api.editor("POST", "/api/history/undo", &set, None, None)
            .await
            .status,
        StatusCode::OK
    );
    for id in ids.iter().map(String::as_str).chain([new_back]) {
        assert_eq!(
            api.editor("GET", &format!("/api/cards/{id}"), &set, None, None)
                .await
                .status,
            StatusCode::NOT_FOUND
        );
    }
    assert_eq!(
        api.editor("POST", "/api/history/redo", &set, None, None)
            .await
            .status,
        StatusCode::OK
    );
    let again = api.editor("POST", paste_path, &set, None, None).await;
    let repeated = strings(&again.body["ids"]);
    assert_eq!(repeated.len(), 3);
    let extra = api
        .editor(
            "GET",
            &format!("/api/cards/{}", repeated[0]),
            &set,
            None,
            None,
        )
        .await;
    assert_eq!(extra.body["number"], "31");
    assert_eq!(
        api.editor("POST", "/api/workspace/save", &set, None, None)
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(root.read_face(&ids[1]).unwrap().folder, "tokens");
    assert_eq!(root.read_face(new_back).unwrap().value, paired);
    assert_eq!(root.read_bytes(new_art).unwrap(), art_bytes);
}

#[tokio::test]
async fn draft_preview_uses_the_base_revision_and_leaves_saved_files_untouched() {
    let api = Api::new();
    let set = api.init("Preview", "PRV").await;
    let (uuid, revision) = api.create(&set, "First Name").await;
    let picture = format!("/api/cards/{uuid}/picture");
    let json_path = card_file(&set, &uuid);
    let png_path = set.join("renders").join(format!("{uuid}.png"));
    let (before_card, before_png) = (std::fs::read(&json_path).unwrap(), std::fs::read(&png_path).unwrap());
    let before_history = api.history(&set).await;

    let patch = json!({ "name": "Draft Name" });
    let draft = api.send("POST", &picture, Some(&set), Some(&revision), Some(patch.clone()), true).await;
    assert_eq!(draft.status, StatusCode::OK);
    assert_eq!(draft.revision.as_deref(), Some(revision.as_str()));
    let stale = api.send("POST", &picture, Some(&set), Some("old"), Some(patch), true).await;
    assert_eq!(stale.status, StatusCode::CONFLICT);
    assert_eq!(std::fs::read(json_path).unwrap(), before_card);
    assert_eq!(std::fs::read(png_path).unwrap(), before_png);
    assert_eq!(api.history(&set).await, before_history);
}

#[tokio::test]
async fn saved_picture_cache_survives_restart_and_ignores_notes_and_unknown_fields() {
    let api = Api::new();
    let set = api.init("Render cache", "RCH").await;
    let (uuid, revision) = api.create(&set, "Cached Owl").await;
    assert_eq!(api.render_requests(), 1);
    let root = SetRoot::open(&set).unwrap();
    let png_path = format!("renders/{uuid}.png");
    let original = root.read_bytes(&png_path).unwrap();
    let stamp_path = format!(".boggled/render-cache/{uuid}.json");
    let original_stamp = root.read_bytes(&stamp_path).unwrap();
    root.write_face("cards", "unselected", &json!({
        "uuid": "unselected", "name": "Unselected", "layout": "normal", "type": "Instant",
    }), None).unwrap();
    let pic = api.picture(&set, &uuid).await;
    assert_eq!(pic.bytes, original);
    assert_eq!(pic.revision.as_deref(), Some(revision.as_str()));
    assert_eq!(api.render_requests(), 1);
    assert!(!set.join("renders/unselected.png").exists());

    let notes = api.send("PUT", &format!("/api/cards/{uuid}"), Some(&set), Some(&revision), Some(json!({
        "loyalty": "", "defense": "", "colorIndicator": [],
        "boggled": { "designNotes": "Only a note", "crucible": {
            "template": null, "frameEffect": null, "textStyles": []
        }}
    })), true).await;
    assert_eq!(notes.status, StatusCode::OK, "{}", notes.body);
    assert_eq!(api.render_requests(), 1, "notes-only autosave sent a render request");
    assert_eq!(root.read_bytes(&stamp_path).unwrap(), original_stamp);

    let mut card = root.read_face(&uuid).unwrap().value;
    card["boggled"]["lore"] = json!("Private lore");
    card["boggled"]["custom"] = json!({ "notes": "Card metadata" });
    card["boggled"]["crucible"]["custom"] = json!("Unconsumed option");
    card["boggled"]["crucible"]["structuredAbilities"] = json!({ "kind": "saga", "chapters": [] });
    card["boggled"]["crucible"]["oracleText"] = json!("Stale rules text");
    card["colors"] = json!(["R"]);
    card["notes"] = json!("More notes");
    let revision = root.write_face("cards", &uuid, &card, None).unwrap();

    let home = api.home.clone();
    drop(api);
    let api = Api { app: App::new(home.clone(), "test-token".into()), home };
    let opened = api.send("POST", "/api/sets/open", None, None, Some(json!({ "path": set })), true).await;
    assert_eq!(opened.status, StatusCode::OK, "{}", opened.body);
    let pic = api.picture(&set, &uuid).await;
    assert_eq!(pic.bytes, original);
    assert_eq!(pic.revision.as_deref(), Some(revision.as_str()));
    let draft = api.send("POST", &format!("/api/cards/{uuid}/picture"), Some(&set), Some(&revision),
        Some(json!({})), true).await;
    assert_eq!(draft.status, StatusCode::OK);
    assert_eq!(draft.bytes, original);
    assert_eq!(api.render_requests(), 0, "a current saved PNG must bypass the worker");
    assert_eq!(root.read_bytes(&stamp_path).unwrap(), original_stamp);

    card["name"] = json!("Changed Owl");
    root.write_face("cards", &uuid, &card, None).unwrap();
    let (first, second) = tokio::join!(api.picture(&set, &uuid), api.picture(&set, &uuid));
    assert_eq!(api.render_requests(), 1, "concurrent reads should share one cache miss");
    assert_ne!(first.bytes, original);
    assert_eq!(first.bytes, second.bytes);
    assert_eq!(root.read_bytes(&png_path).unwrap(), first.bytes);

    root.write_bytes(&png_path, b"replaced PNG").unwrap();
    assert_eq!(api.picture(&set, &uuid).await.bytes, first.bytes);
    assert_eq!(api.render_requests(), 2);
    assert_eq!(root.read_bytes(&png_path).unwrap(), first.bytes);

    root.remove_rel(&stamp_path).unwrap();
    assert_eq!(api.picture(&set, &uuid).await.bytes, first.bytes);
    assert!(root.read_bytes(&stamp_path).is_ok());
    assert_eq!(api.render_requests(), 3, "an unverified PNG needs a cache record");
    api.picture(&set, &uuid).await;
    assert_eq!(api.render_requests(), 3);
}

#[tokio::test]
async fn saved_render_key_tracks_linked_faces_styles_and_illustration_bytes() {
    let api = Api::new();
    let set = api.init("Linked renders", "LNK").await;
    let created = api.send("POST", "/api/cards", Some(&set), None, Some(json!({
        "layout": "transform", "name": "Front", "text": "Flying",
    })), true).await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    let front = created.body["uuid"].as_str().unwrap();
    let back = created.body["otherFaceIds"][0].as_str().unwrap();
    let root = SetRoot::open(&set).unwrap();
    let front_path = format!("renders/{front}.png");
    let back_path = format!("renders/{back}.png");
    let front_png = root.read_bytes(&front_path).unwrap();
    let back_png = root.read_bytes(&back_path).unwrap();
    let initial = api.render_requests();
    assert_eq!(api.picture(&set, front).await.bytes, front_png);
    assert_eq!(api.picture(&set, back).await.bytes, back_png);
    assert_eq!(api.render_requests(), initial);

    let mut second = root.read_face(back).unwrap().value;
    second["name"] = json!("Changed back");
    root.write_face("cards", back, &second, None).unwrap();
    api.picture(&set, front).await;
    assert_eq!(api.render_requests(), initial + 1, "both faces are render inputs");
    assert_eq!(root.read_bytes(&back_path).unwrap(), back_png, "GET saves only the requested face");
    assert_ne!(api.picture(&set, back).await.bytes, back_png);
    assert_eq!(api.render_requests(), initial + 2);

    let mut first = root.read_face(front).unwrap().value;
    first["boggled"]["crucible"]["textStyles"] = json!([
        { "field": "text", "text": "Flying", "markup": "<b>Flying</b>" }
    ]);
    root.write_face("cards", front, &first, None).unwrap();
    let styled = api.picture(&set, front).await.bytes;
    assert_ne!(styled, front_png);
    assert_eq!(api.render_requests(), initial + 3);
    first["boggled"]["crucible"]["textStyles"][0]["notes"] = json!("No visual change");
    root.write_face("cards", front, &first, None).unwrap();
    assert_eq!(api.picture(&set, front).await.bytes, styled);
    assert_eq!(api.render_requests(), initial + 3);

    let art = "art/front.png";
    let red = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP8z4AdMOEQH6QSAM1BAQ/oQeJvAAAAAElFTkSuQmCC").unwrap();
    let blue = STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGNkYPjPgA0wYRUdtBIAy0MBD1YkjLoAAAAASUVORK5CYII=").unwrap();
    root.write_bytes(art, &red).unwrap();
    first["boggled"]["artFile"] = json!(art);
    let revision = root.write_face("cards", front, &first, None).unwrap();
    let red_png = api.picture(&set, front).await.bytes;
    root.write_bytes(art, &blue).unwrap();
    let changed_art = api.picture(&set, front).await;
    assert_ne!(changed_art.bytes, red_png);
    assert_eq!(changed_art.revision.as_deref(), Some(revision.as_str()));
    assert_eq!(api.render_requests(), initial + 5);
}

#[tokio::test]
async fn set_init_does_not_start_history() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    assert_eq!(api.history(&set).await, (vec![], vec![]));
    let reply = api.undo(&set).await;
    assert_eq!(reply.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn creating_a_card_undoes_and_redoes() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    let (uuid, _) = api.create(&set, "Brass Owl").await;
    assert!(card_file(&set, &uuid).is_file());
    assert!(set.join("renders").join(format!("{uuid}.png")).is_file());
    assert_eq!(
        api.history(&set).await.0,
        vec!["Create Brass Owl".to_string()]
    );

    let undone = api.undo(&set).await;
    assert_eq!(undone.status, StatusCode::OK, "{}", undone.body);
    assert!(!card_file(&set, &uuid).is_file());
    assert!(!set.join("renders").join(format!("{uuid}.png")).is_file());
    assert_eq!(undone.body["redo"][0], json!("Create Brass Owl"));

    let redone = api.redo(&set).await;
    assert_eq!(redone.status, StatusCode::OK, "{}", redone.body);
    let card: Value =
        serde_json::from_slice(&std::fs::read(card_file(&set, &uuid)).unwrap()).unwrap();
    assert_eq!(card["name"], json!("Brass Owl"));
    assert_eq!(card["manaCost"], json!("{2}{U}"));
    assert!(set.join("renders").join(format!("{uuid}.png")).is_file());
}

#[tokio::test]
async fn editing_a_card_undoes_and_redoes() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    let (uuid, revision) = api.create(&set, "Brass Owl").await;
    let reply = api
        .send(
            "PUT",
            &format!("/api/cards/{uuid}"),
            Some(&set),
            Some(&revision),
            Some(json!({ "name": "Copper Owl", "text": "Flying" })),
            true,
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert_eq!(reply.body["name"], json!("Copper Owl"));
    assert_eq!(reply.body["colors"], json!(["U"]));

    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    let current = api
        .send("GET", &format!("/api/cards/{uuid}"), Some(&set), None, None, true)
        .await;
    assert_eq!(current.body["name"], json!("Brass Owl"));

    assert_eq!(api.redo(&set).await.status, StatusCode::OK);
    let current = api
        .send("GET", &format!("/api/cards/{uuid}"), Some(&set), None, None, true)
        .await;
    assert_eq!(current.body["name"], json!("Copper Owl"));
    assert_eq!(current.body["text"], json!("Flying"));
}

#[tokio::test]
async fn a_stale_revision_is_rejected() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    let (uuid, _) = api.create(&set, "Brass Owl").await;
    let missing = api
        .send(
            "PUT",
            &format!("/api/cards/{uuid}"),
            Some(&set),
            None,
            Some(json!({ "name": "Nope" })),
            true,
        )
        .await;
    assert_eq!(missing.status, StatusCode::PRECONDITION_REQUIRED);
    let stale = api
        .send(
            "PUT",
            &format!("/api/cards/{uuid}"),
            Some(&set),
            Some("not-the-revision"),
            Some(json!({ "name": "Nope" })),
            true,
        )
        .await;
    assert_eq!(stale.status, StatusCode::CONFLICT);
    assert_eq!(api.history(&set).await.0, vec!["Create Brass Owl".to_string()]);
}

#[tokio::test]
async fn deleting_a_card_undoes_and_redoes() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    let (uuid, _) = api.create(&set, "Brass Owl").await;
    let reply = api
        .send(
            "DELETE",
            &format!("/api/cards/{uuid}"),
            Some(&set),
            None,
            None,
            true,
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert!(!card_file(&set, &uuid).is_file());

    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    assert!(card_file(&set, &uuid).is_file());
    assert_eq!(api.redo(&set).await.status, StatusCode::OK);
    assert!(!card_file(&set, &uuid).is_file());
    let (undo, redo) = api.history(&set).await;
    assert_eq!(undo[0], "Delete Brass Owl");
    assert!(redo.is_empty());
}

#[tokio::test]
async fn setting_art_undoes_and_redoes() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    let (uuid, revision) = api.create(&set, "Brass Owl").await;
    let picture = api.home.join("owl.png");
    std::fs::write(&picture, [137, 80, 78, 71, 1, 2, 3]).unwrap();
    let reply = api
        .send(
            "POST",
            &format!("/api/cards/{uuid}/art"),
            Some(&set),
            Some(&revision),
            Some(json!({ "path": picture })),
            true,
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    let art = set.join("art").join(format!("{uuid}.png"));
    assert_eq!(std::fs::read(&art).unwrap(), vec![137, 80, 78, 71, 1, 2, 3]);

    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    assert!(!art.exists());
    let current = api
        .send("GET", &format!("/api/cards/{uuid}"), Some(&set), None, None, true)
        .await;
    assert!(current.body["boggled"].get("artFile").is_none());

    assert_eq!(api.redo(&set).await.status, StatusCode::OK);
    assert_eq!(std::fs::read(&art).unwrap(), vec![137, 80, 78, 71, 1, 2, 3]);
    assert_eq!(api.history(&set).await.0[0], "Set illustration");
}

#[tokio::test]
async fn editing_set_info_undoes_and_redoes() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    let current = api.send("GET", "/api/set", Some(&set), None, None, true).await;
    let reply = api
        .send(
            "PUT",
            "/api/set",
            Some(&set),
            current.revision.as_deref(),
            Some(json!({
                "name": "Steam Age",
                "boggled": { "designBrief": "Gears and birds" }
            })),
            true,
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert_eq!(reply.body["name"], json!("Steam Age"));
    assert_eq!(reply.body["boggled"]["designBrief"], json!("Gears and birds"));
    assert_eq!(reply.body["code"], json!("STM"));

    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    let restored = api.send("GET", "/api/set", Some(&set), None, None, true).await;
    assert_eq!(restored.body["name"], json!("Steam"));
    assert_eq!(restored.body["boggled"]["designBrief"], json!(""));

    assert_eq!(api.redo(&set).await.status, StatusCode::OK);
    let again = api.send("GET", "/api/set", Some(&set), None, None, true).await;
    assert_eq!(again.body["boggled"]["designBrief"], json!("Gears and birds"));
    assert_eq!(api.history(&set).await.0[0], "Edit set");
}

#[tokio::test]
async fn exporting_creates_a_file_that_undo_removes() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    api.create(&set, "Brass Owl").await;
    let reply = api
        .send(
            "POST",
            "/api/export",
            Some(&set),
            None,
            Some(json!({})),
            true,
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    let dest = set.join("export").join("STM.json");
    assert!(dest.is_file());
    assert!(std::fs::read_to_string(&dest).unwrap().contains("Brass Owl"));
    assert!(!std::fs::read_to_string(&dest).unwrap().contains("boggled"));

    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    assert!(!dest.exists());
    assert_eq!(api.redo(&set).await.status, StatusCode::OK);
    assert!(std::fs::read_to_string(&dest).unwrap().contains("Brass Owl"));
    assert_eq!(api.history(&set).await.0[0], "Export mtgjson");
}

#[tokio::test]
async fn exporting_over_an_existing_file_restores_those_bytes() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    let dest = set.join("export").join("STM.json");
    std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
    std::fs::write(&dest, b"previous-export").unwrap();
    let reply = api
        .send("POST", "/api/export", Some(&set), None, Some(json!({})), true)
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert_ne!(std::fs::read(&dest).unwrap(), b"previous-export");

    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    assert_eq!(std::fs::read(&dest).unwrap(), b"previous-export");
    assert_eq!(api.redo(&set).await.status, StatusCode::OK);
    assert!(std::fs::read_to_string(&dest).unwrap().contains("\"code\": \"STM\""));
}

#[tokio::test]
async fn keyword_writes_undo_and_redo() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    let created = api
        .send(
            "POST",
            "/api/keywords",
            Some(&set),
            None,
            Some(json!({ "name": "Flying", "reminder": "Flies." })),
            true,
        )
        .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
    let path = set.join("keywords").join("flying.json");
    assert!(path.is_file());

    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    assert!(!path.exists());
    assert_eq!(api.redo(&set).await.status, StatusCode::OK);
    assert!(path.is_file());

    let edited = api
        .send(
            "PUT",
            "/api/keywords/flying",
            Some(&set),
            created.revision.as_deref(),
            Some(json!({ "reminder": "Can't be blocked except by fliers." })),
            true,
        )
        .await;
    assert_eq!(edited.status, StatusCode::OK, "{}", edited.body);
    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    let current = api
        .send("GET", "/api/keywords/flying", Some(&set), None, None, true)
        .await;
    assert_eq!(current.body["reminder"], json!("Flies."));
    assert_eq!(api.redo(&set).await.status, StatusCode::OK);

    let removed = api
        .send(
            "DELETE",
            "/api/keywords/flying",
            Some(&set),
            None,
            None,
            true,
        )
        .await;
    assert_eq!(removed.status, StatusCode::OK, "{}", removed.body);
    assert!(!path.exists());
    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    assert!(path.is_file());
    let (undo, redo) = api.history(&set).await;
    assert_eq!(
        undo,
        vec![
            "Edit keyword Flying".to_string(),
            "Create keyword Flying".to_string(),
        ]
    );
    assert_eq!(redo, vec!["Delete keyword flying".to_string()]);
}

#[tokio::test]
async fn importing_a_set_undoes_by_deleting_the_folder() {
    let api = Api::new();
    let source = mse_package(&api.home);
    let dest = api.home.join("Imported");
    let reply = api
        .send(
            "POST",
            "/api/import",
            None,
            None,
            Some(json!({ "source": source, "dest": dest })),
            true,
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    let set = PathBuf::from(reply.body["setPath"].as_str().unwrap());
    assert!(set.join("set.json").is_file());
    assert_eq!(api.history(&set).await.0, vec!["Import set".to_string()]);

    // Local render metadata can remain after a generated PNG has been removed.
    let root = SetRoot::open(&set).unwrap();
    let uuid = &root.list_faces().unwrap()[0].uuid;
    root.write_bytes(&format!(".boggled/render-cache/{uuid}.json"), b"{}").unwrap();
    let undone = api.undo(&set).await;
    assert_eq!(undone.status, StatusCode::OK, "{}", undone.body);
    assert!(!set.exists());
    assert_eq!(undone.body["redo"][0], json!("Import set"));

    let redone = api.redo(&set).await;
    assert_eq!(redone.status, StatusCode::OK, "{}", redone.body);
    assert!(set.join("set.json").is_file());
    let root = SetRoot::open(&set).unwrap();
    assert!(root
        .list_faces()
        .unwrap()
        .iter()
        .any(|face| face.value["name"] == json!("Brass Owl")));
}

#[tokio::test]
async fn a_changed_import_refuses_undo_and_keeps_the_step() {
    let api = Api::new();
    let source = mse_package(&api.home);
    let reply = api
        .send(
            "POST",
            "/api/import",
            None,
            None,
            Some(json!({ "source": source, "dest": api.home.join("Imported") })),
            true,
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    let set = PathBuf::from(reply.body["setPath"].as_str().unwrap());
    let current = api.send("GET", "/api/set", Some(&set), None, None, true).await;
    let edited = api
        .send(
            "PUT",
            "/api/set",
            Some(&set),
            current.revision.as_deref(),
            Some(json!({ "name": "Touched" })),
            true,
        )
        .await;
    assert_eq!(edited.status, StatusCode::OK, "{}", edited.body);
    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    assert_eq!(api.history(&set).await.1, vec!["Edit set".to_string()]);

    std::fs::write(set.join("extra.txt"), b"notes").unwrap();
    let refused = api.undo(&set).await;
    assert_eq!(refused.status, StatusCode::CONFLICT, "{}", refused.body);
    assert!(set.join("set.json").is_file());
    assert!(set.join("extra.txt").is_file());
    let (undo, redo) = api.history(&set).await;
    assert_eq!(undo, vec!["Import set".to_string()]);
    assert!(redo.is_empty());

    std::fs::remove_file(set.join("extra.txt")).unwrap();
    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    assert!(!set.exists());
}

#[tokio::test]
async fn an_external_edit_blocks_undo_until_the_bytes_match() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    let (uuid, revision) = api.create(&set, "Brass Owl").await;
    let renamed = api
        .send(
            "PUT",
            &format!("/api/cards/{uuid}"),
            Some(&set),
            Some(&revision),
            Some(json!({ "name": "Copper Owl" })),
            true,
        )
        .await;
    assert_eq!(renamed.status, StatusCode::OK, "{}", renamed.body);
    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    let (undo, redo) = api.history(&set).await;
    assert_eq!(undo, vec!["Create Brass Owl".to_string()]);
    assert_eq!(redo, vec!["Edit Copper Owl".to_string()]);

    let path = card_file(&set, &uuid);
    let saved = std::fs::read(&path).unwrap();
    std::fs::write(&path, b"tampered").unwrap();
    let refused = api.undo(&set).await;
    assert_eq!(refused.status, StatusCode::CONFLICT, "{}", refused.body);
    assert_eq!(std::fs::read(&path).unwrap(), b"tampered");
    let (undo, redo) = api.history(&set).await;
    assert_eq!(undo, vec!["Create Brass Owl".to_string()]);
    assert!(redo.is_empty());

    let again = api.undo(&set).await;
    assert_eq!(again.status, StatusCode::CONFLICT);

    std::fs::write(&path, &saved).unwrap();
    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    assert!(!path.exists());
}

#[tokio::test]
async fn a_direct_disk_edit_is_not_a_history_step() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    let (uuid, _) = api.create(&set, "Brass Owl").await;
    let before = api.history(&set).await;
    std::fs::write(set.join("scratch.txt"), b"agent note").unwrap();
    let root = SetRoot::open(&set).unwrap();
    root.write_face(
        "cards",
        "instant01",
        &json!({
            "uuid": "instant01",
            "name": "Zap",
            "layout": "normal",
            "setCode": "STM",
            "type": "Instant",
            "manaCost": "{R}"
        }),
        None,
    )
    .unwrap();
    assert_eq!(api.history(&set).await, before);
    assert!(card_file(&set, &uuid).is_file());
    assert!(card_file(&set, "instant01").is_file());
}

#[tokio::test]
async fn rendering_paints_a_creature_and_reports_an_unsupported_card() {
    let api = Api::new();
    let set = api.init("Steam", "STM").await;
    let (uuid, _) = api.create(&set, "Brass Owl").await;
    let root = SetRoot::open(&set).unwrap();
    root.write_face(
        "cards",
        "instant01",
        &json!({
            "uuid": "instant01",
            "name": "Zap",
            "layout": "normal",
            "setCode": "STM",
            "type": "Instant",
            "manaCost": "{R}"
        }),
        None,
    )
    .unwrap();
    root.write_face("cards", "unsupported01", &json!({
        "uuid": "unsupported01", "name": "Unsupported", "layout": "unknown", "type": "Instant",
    }), None).unwrap();
    let before = api.history(&set).await;
    let reply = api
        .send("POST", "/api/render", Some(&set), None, None, true)
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    let rendered = strings(&reply.body["rendered"]);
    assert!(rendered.contains(&uuid));
    assert!(rendered.contains(&"instant01".to_string()));
    let failed = reply.body["failed"].as_array().unwrap();
    assert!(failed.iter().any(|item| {
        item["uuid"] == json!("unsupported01") && item["error"].as_str().unwrap().contains("unsupported")
    }));
    let png = std::fs::read(set.join("renders").join(format!("{uuid}.png"))).unwrap();
    assert_eq!(&png[..4], &[137, 80, 78, 71]);
    assert_eq!(api.history(&set).await, before);

    let created = api
        .send(
            "POST",
            "/api/cards",
            Some(&set),
            None,
            Some(json!({ "name": "Shock", "type": "Instant" })),
            true,
        )
        .await;
    assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
}

#[tokio::test]
async fn crucible_renders_supported_layouts_and_keeps_linked_faces_in_history() {
    let api = Api::new();
    let set = api.init("Layouts", "LAY").await;
    let mut linked = None;
    for layout in [
        "normal", "planeswalker", "planeswalker_tall", "saga", "class", "battle", "case",
        "mutate", "prototype", "leveler", "adventure", "transform", "modal_dfc", "split",
        "fuse", "flip", "aftermath", "prepare", "omen", "room",
    ] {
        let created = api.send("POST", "/api/cards", Some(&set), None, Some(json!({
            "layout": layout, "name": format!("Card {layout}"),
        })), true).await;
        assert_eq!(created.status, StatusCode::CREATED, "{layout}: {}", created.body);
        let first = created.body["uuid"].as_str().unwrap();
        let other = created.body["otherFaceIds"][0].as_str();
        let front = std::fs::read(set.join(format!("renders/{first}.png")))
            .unwrap_or_else(|err| panic!("{layout} front did not render: {err}"));
        assert!(front.starts_with(b"\x89PNG"), "{layout}");
        if let Some(second) = other {
            let back = std::fs::read(set.join(format!("renders/{second}.png")))
                .unwrap_or_else(|err| panic!("{layout} second face did not render: {err}"));
            if matches!(layout, "transform" | "modal_dfc") {
                assert_ne!(front, back, "{layout} has two distinct images");
            } else {
                assert_eq!(front, back, "{layout} combines both faces");
            }
            linked = Some((first.to_owned(), second.to_owned()));
        }
    }
    let (first, second) = linked.unwrap();
    let deleted = api.send("DELETE", &format!("/api/cards/{second}"), Some(&set), None, None, true).await;
    assert_eq!(deleted.status, StatusCode::OK);
    assert!(!card_file(&set, &first).is_file());
    assert!(!card_file(&set, &second).is_file());
    assert_eq!(api.undo(&set).await.status, StatusCode::OK);
    assert!(card_file(&set, &first).is_file());
    assert!(card_file(&set, &second).is_file());
}

fn mse_package(dir: &Path) -> PathBuf {
    let path = dir.join("sample.mse-set");
    let mut zip = ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default();
    zip.start_file("set", opts).unwrap();
    zip.write_all(
        b"\
mse version: 2.0.2
game: magic
stylesheet: magic-m15-altered.mse-style
set info:
\ttitle: Steam Test
\tset code: stm
keyword:
\tkeyword: Flying
\treminder: Flies.
card:
\tname: Brass Owl
\tcasting cost: 2U
\ttype: Creature - Bird
\tpower: 1
\ttoughness: 1
",
    )
    .unwrap();
    let bytes = zip.finish().unwrap().into_inner();
    std::fs::write(&path, bytes).unwrap();
    path
}
