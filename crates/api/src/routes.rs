//! HTTP routes. Handlers call the set folder, then record an undo step.

use std::convert::Infallible;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

use axum::body::{Body, Bytes};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path as UrlPath, Query, State};
use axum::http::{header, HeaderMap, Method, Request, StatusCode};
use axum::middleware::Next;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::{engine::general_purpose::STANDARD, Engine};
use domain::{
    content_hash, crucible_link, derive_face, is_supported_frame, new_creature, new_keyword, next_collector_number,
    object_map, string_field, validate_face, validate_set, DocumentError, NewCreature,
};
use domain::text_fields::{self, TextScope};
use futures_util::StreamExt;
use serde_json::{json, Map, Value};
use store::{FaceRef, SetRoot, StoreError, TextFieldChange};
use tokio_stream::wrappers::BroadcastStream;

use crate::history::{self, Action, ActionKind, FileSnap, History, StepError};
use crate::renderer::{cached_png, remove_png, save_png, RenderFace};
use crate::set_library;
use crate::{close_set, cors, open_set, refresh_open_workspace, workspace_changed, workspace_slot, App, Change};

pub struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

impl From<StoreError> for ApiError {
    fn from(err: StoreError) -> Self {
        match err {
            StoreError::Conflict => ApiError::new(StatusCode::CONFLICT, "revision conflict"),
            StoreError::NotFound => ApiError::new(StatusCode::NOT_FOUND, "not found"),
            StoreError::Message(message) => ApiError::new(StatusCode::BAD_REQUEST, message),
            StoreError::Io(err) => ApiError::new(StatusCode::BAD_REQUEST, err.to_string()),
            StoreError::Document(err) => ApiError::new(StatusCode::BAD_REQUEST, err.to_string()),
        }
    }
}

impl From<DocumentError> for ApiError {
    fn from(err: DocumentError) -> Self {
        ApiError::new(StatusCode::BAD_REQUEST, err.to_string())
    }
}

pub fn router(app: Arc<App>) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/sets/init", post(init_set))
        .route("/api/sets/open", post(open))
        .route("/api/sets/close", post(close))
        .route("/api/sets", get(list_sets))
        .route("/api/sets/recent", get(recent_sets))
        .route("/api/workspace", get(workspace))
        .route("/api/workspace/save", post(save_workspace))
        .route("/api/workspace/discard", post(discard_workspace))
        .route("/api/set", get(get_set).put(put_set))
        .route("/api/text-fields", get(get_text_fields))
        .route("/api/text-fields/{scope}", post(add_text_field))
        .route("/api/text-fields/{scope}/{key}", axum::routing::delete(remove_text_field))
        .route("/api/set/icons", get(set_icons))
        .route("/api/set/icons/{rarity}", axum::routing::put(put_set_icon))
        .route("/api/cards", get(list_cards).post(create_card))
        .route("/api/workspace/cards/copy", post(copy_cards))
        .route("/api/workspace/cards/paste", post(paste_cards))
        .route(
            "/api/cards/{uuid}",
            get(get_card).put(put_card).delete(delete_card),
        )
        .route("/api/cards/{uuid}/art", post(set_art))
        .route("/api/cards/{uuid}/picture", get(picture).post(draft_picture))
        .route("/api/keywords", get(list_keywords).post(create_keyword))
        .route(
            "/api/keywords/{id}",
            get(get_keyword).put(put_keyword).delete(delete_keyword),
        )
        .route("/api/render", post(render_all))
        .route("/api/render/{uuid}", post(render_one))
        .route("/api/validate", post(validate))
        .route("/api/import", post(import_set))
        .route("/api/import/browse", get(browse_import))
        .route("/api/import/mse", post(import_mse_upload).layer(DefaultBodyLimit::max(128 * 1024 * 1024)))
        .route("/api/export", post(export_set))
        .route("/api/export/formats", get(export_formats))
        .route("/api/history", get(get_history))
        .route("/api/history/undo", post(undo))
        .route("/api/history/redo", post(redo))
        .route("/events", get(events))
        .route("/terminal", get(terminal))
        .layer(axum::middleware::from_fn_with_state(app.clone(), require_auth))
        .layer(cors())
        .with_state(app)
}

pub async fn require_auth(
    State(app): State<Arc<App>>,
    request: Request<Body>,
    next: Next,
) -> Result<Response, ApiError> {
    app.touch();
    if request.method() == Method::OPTIONS || request.uri().path() == "/terminal" {
        return Ok(next.run(request).await);
    }
    let path = request.uri().path();
    if path != "/events" && !path.starts_with("/api") {
        return Ok(next.run(request).await);
    }
    let header = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "));
    match header {
        Some(token) if token == app.token => Ok(next.run(request).await),
        _ => Err(ApiError::new(StatusCode::UNAUTHORIZED, "missing bearer token")),
    }
}

async fn health() -> Json<Value> {
    Json(json!({ "ok": true, "os": std::env::consts::OS }))
}

async fn init_set(State(app): State<Arc<App>>, Json(body): Json<Value>) -> Result<Json<Value>, ApiError> {
    let path = if body.get("path").is_some() { required_path(&body, "path")? } else { set_library::managed_path(&app)? };
    let name = body.get("name").and_then(|value| value.as_str()).unwrap_or("Untitled Set");
    let code = body.get("code").and_then(|value| value.as_str()).unwrap_or("SET");
    let root = SetRoot::init(&path, name, code)?;
    seed_empty_set(&root)?;
    initialize_modified(&root)?;
    let path = open_set(&app, &path)?;
    Ok(Json(json!({ "path": path.display().to_string() })))
}

fn initialize_modified(root: &SetRoot) -> Result<(), ApiError> {
    let (mut document, revision) = root.read_set()?;
    set_library::mark_modified(&mut document, std::time::SystemTime::now());
    root.write_set(&document, Some(&revision))?;
    Ok(())
}

async fn open(State(app): State<Arc<App>>, Json(body): Json<Value>) -> Result<Json<Value>, ApiError> {
    let path = open_set(&app, &required_path(&body, "path")?)?;
    Ok(Json(json!({ "path": path.display().to_string() })))
}

async fn close(State(app): State<Arc<App>>, Json(body): Json<Value>) -> Result<Json<Value>, ApiError> {
    close_set(&app, &required_path(&body, "path")?);
    Ok(Json(json!({ "ok": true })))
}

async fn list_sets(State(app): State<Arc<App>>) -> Json<Value> {
    let sets = app
        .opened
        .lock()
        .expect("sets")
        .keys()
        .map(|path| path.display().to_string())
        .collect::<Vec<_>>();
    Json(json!({ "sets": sets }))
}

async fn recent_sets(State(app): State<Arc<App>>) -> Result<Json<Value>, ApiError> {
    render_request(move || {
        let _write = app.card_writes.lock().expect("card writes");
        Ok(Json(json!({ "sets": set_library::recent(&app) })))
    }).await
}

fn is_editor(headers: &HeaderMap) -> bool {
    headers.get("x-boggled-workspace").is_some_and(|value| value == "editor")
}

fn editor_root(app: &App, headers: &HeaderMap, set: &Path) -> Result<SetRoot, ApiError> {
    if !is_editor(headers) {
        return Ok(SetRoot::open(set)?);
    }
    let slot = workspace_slot(app, set).ok_or(StoreError::NotFound)?;
    let root = slot.lock().expect("workspace").clone();
    root.ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "editor workspace is not loaded"))
}

async fn workspace(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let set = opened(&app, &headers)?;
    let slot = workspace_slot(&app, &set).ok_or(StoreError::NotFound)?;
    let (root, created) = render_request(move || {
        let mut workspace = slot.lock().expect("workspace");
        if let Some(root) = workspace.as_ref() {
            return Ok((root.clone(), false));
        }
        let root = SetRoot::open_workspace(&set)?;
        *workspace = Some(root.clone());
        Ok((root, true))
    }).await?;
    if created {
        let root = root.clone();
        tokio::spawn(async move {
            let scan = root.clone();
            let Ok(uuids) = render_request(move || Ok(scan.list_faces()?.into_iter()
                .map(|face| face.uuid).collect::<Vec<_>>())).await else { return };
            for uuid in uuids {
                if workspace_slot(&app, root.path()).is_none() { break; }
                let app = app.clone();
                let root = root.clone();
                let _ = render_request(move || saved_picture(&app, &root, &uuid)).await;
                tokio::task::yield_now().await;
            }
        });
    }
    Ok(Json(json!({
        "dirty": root.dirty(),
        "ready": root.ready_previews(),
        "hasCopiedCards": root.has_copied_cards(),
    })))
}

async fn save_workspace(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let set = opened(&app, &headers)?;
    let root = editor_root(&app, &headers, &set)?;
    if !root.is_workspace() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "editor workspace required"));
    }
    render_request(move || {
        let _write = app.card_writes.lock().expect("card writes");
        let mut replaced = Vec::new();
        if root.dirty() {
            replaced = root.refresh_workspace(&["set.json".into()])?;
            if root.dirty() && replaced.is_empty() {
                initialize_modified(&root)?;
            }
        }
        let (files, during_save) = root.save_workspace()?;
        replaced.extend(during_save);
        if !files.is_empty() {
            let paths = files.iter().map(|(path, _)| root.resolve(path)).collect::<Result<Vec<_>, _>>()?;
            let before = paths.iter().cloned().zip(files.into_iter()).map(|(path, (_, bytes))| FileSnap {
                path, existed: bytes.is_some(), bytes: bytes.unwrap_or_default(),
            }).collect();
            record(&app, &set, "Save editor changes", &paths, before);
        }
        workspace_changed(&app, &root, &replaced);
        Ok(Json(json!({
            "dirty": root.dirty(), "replaced": replaced,
            "setRevision": root.read_set().ok().map(|(_, revision)| revision),
        })))
    }).await
}

async fn discard_workspace(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let set = opened(&app, &headers)?;
    let root = editor_root(&app, &headers, &set)?;
    if !root.is_workspace() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "editor workspace required"));
    }
    let _write = app.card_writes.lock().expect("card writes");
    root.discard_workspace();
    workspace_changed(&app, &root, &[]);
    Ok(Json(json!({ "dirty": false })))
}

async fn get_set(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Response, ApiError> {
    let set = opened(&app, &headers)?;
    let (value, revision) = editor_root(&app, &headers, &set)?.read_set()?;
    Ok(with_revision(value, &revision, StatusCode::OK))
}

async fn set_icons(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let root = editor_root(&app, &headers, &opened(&app, &headers)?)?;
    let mut icons = Map::new();
    for rarity in set_library::RARITIES {
        if let Some(bytes) = set_library::icon_bytes(&root, rarity)? {
            icons.insert(rarity.into(), json!(set_library::data_url(bytes)));
        }
    }
    Ok(Json(json!({ "icons": icons })))
}

async fn put_set_icon(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(rarity): UrlPath<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let root = editor_root(&app, &headers, &opened(&app, &headers)?)?;
    let file = set_library::icon_path(&rarity)?;
    if body.get("png").is_some() && body.get("path").is_some() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "send either png or path"));
    }
    let bytes = match body["png"].as_str() {
        Some(encoded) => STANDARD.decode(encoded)
            .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "png must be base64-encoded"))?,
        None => {
            let source = required_path(&body, "path")?;
            if fs::metadata(&source).map_err(StoreError::from)?.len() > 1024 * 1024 {
                return Err(ApiError::new(StatusCode::BAD_REQUEST, "set icon must be at most 1 MiB"));
            }
            fs::read(source).map_err(StoreError::from)?
        }
    };
    set_library::validate_icon(&bytes)?;
    let _write = app.card_writes.lock().expect("card writes");
    let path = root.resolve(&file)?;
    let before = edit_snaps(&root, std::slice::from_ref(&path));
    root.write_bytes(&file, &bytes)?;
    record_edit(&app, &root, format!("Set {rarity} icon"), &[path], before);
    Ok(Json(json!({ "rarity": rarity, "path": file })))
}

async fn put_set(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let set = opened(&app, &headers)?;
    let root = editor_root(&app, &headers, &set)?;
    let expected = if_match(&headers)?;
    let _write = app.card_writes.lock().expect("card writes");
    if root.is_workspace() { refresh_open_workspace(&app, &set, &["set.json".into()]); }
    let (current, revision) = root.read_set()?;
    if revision != expected {
        return Err(ApiError::new(StatusCode::CONFLICT, "revision conflict"));
    }
    let definitions = text_fields::definitions(&current, TextScope::Set);
    let mut document = object_map(current)?;
    if let Some(patch) = body.as_object() {
        if patch.get("boggled").and_then(|value| value.get("textFields")).is_some() {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "use the text fields routes to manage field definitions"));
        }
        validate_text_values(patch, TextScope::Set, &definitions)?;
        merge_object(&mut document, patch.clone());
    }
    let mut document = Value::Object(document);
    text_fields::apply(&mut document, TextScope::Set, &definitions);
    let path = root.resolve("set.json")?;
    let before = edit_snaps(&root, std::slice::from_ref(&path));
    let revision = root.write_set(&document, Some(&expected))?;
    record_edit(&app, &root, "Edit set", &[path], before);
    Ok(with_revision(document, &revision, StatusCode::OK))
}

async fn get_text_fields(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let root = editor_root(&app, &headers, &opened(&app, &headers)?)?;
    let (set, _) = root.read_set()?;
    Ok(Json(json!({
        "set": text_fields::definitions(&set, TextScope::Set),
        "cards": text_fields::definitions(&set, TextScope::Cards),
    })))
}

#[derive(serde::Deserialize)]
struct AddTextField {
    key: Option<String>,
    label: String,
}

async fn add_text_field(
    State(app): State<Arc<App>>, headers: HeaderMap, UrlPath(scope): UrlPath<TextScope>,
    Json(body): Json<AddTextField>,
) -> Result<Json<Value>, ApiError> {
    change_text_field(app, headers, scope, TextFieldChange::Add { key: body.key, label: body.label }).await
}

async fn remove_text_field(
    State(app): State<Arc<App>>, headers: HeaderMap, UrlPath((scope, key)): UrlPath<(TextScope, String)>,
) -> Result<Json<Value>, ApiError> {
    change_text_field(app, headers, scope, TextFieldChange::Remove(key)).await
}

async fn change_text_field(
    app: Arc<App>, headers: HeaderMap, scope: TextScope, change: TextFieldChange,
) -> Result<Json<Value>, ApiError> {
    let root = editor_root(&app, &headers, &opened(&app, &headers)?)?;
    if !root.is_workspace() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "editor workspace required"));
    }
    render_request(move || {
        let _write = app.card_writes.lock().expect("card writes");
        let paths = if scope == TextScope::Cards { vec!["cards".into(), "tokens".into()] } else { vec!["set.json".into()] };
        let replaced = root.refresh_workspace(&paths)?;
        if !replaced.is_empty() {
            workspace_changed(&app, &root, &replaced);
        }
        root.change_text_fields(scope, change)?;
        if let Some(set) = app.opened.lock().expect("sets").get(root.path()) {
            let _ = set.events.send(Change {
                name: "text-fields".into(),
                data: json!({ "dirty": root.dirty() }).to_string(),
            });
        }
        Ok(Json(json!({ "dirty": root.dirty() })))
    }).await
}

fn validate_text_values(
    patch: &Map<String, Value>, scope: TextScope, fields: &[text_fields::TextField],
) -> Result<(), ApiError> {
    let Some(studio) = patch.get("boggled").and_then(Value::as_object) else { return Ok(()); };
    let validate = |key: &str, value: &Value| {
        if !fields.iter().any(|field| field.key == key) || !value.is_string() {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, format!("{key} must be an enabled text field with a string value")));
        }
        Ok(())
    };
    for (key, value) in studio.iter().filter(|(key, _)| scope.default_key(key)) {
        validate(key, value)?;
    }
    if let Some(custom) = studio.get("customText") {
        let custom = custom.as_object().ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "customText must be an object"))?;
        for (key, value) in custom {
            if scope.default_key(key) {
                return Err(ApiError::new(StatusCode::BAD_REQUEST, format!("{key} belongs directly under boggled")));
            }
            validate(key, value)?;
        }
    }
    Ok(())
}

#[derive(serde::Deserialize)]
struct CardListQuery {
    include: Option<String>,
}

async fn list_cards(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<CardListQuery>,
) -> Result<Json<Value>, ApiError> {
    let root = editor_root(&app, &headers, &opened(&app, &headers)?)?;
    let include_document = query.include.as_deref() == Some("document");
    let mut cards = Vec::new();
    for face in root.list_faces()? {
        let mut row = summary(&face);
        if include_document {
            row["document"] = face.value;
        }
        cards.push(row);
    }
    Ok(Json(json!({ "cards": cards })))
}

async fn create_card(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let set = opened(&app, &headers)?;
    let root = editor_root(&app, &headers, &set)?;
    let write = app.card_writes.lock().expect("card writes");
    let (set_doc, _) = root.read_set()?;
    let definitions = text_fields::definitions(&set_doc, TextScope::Cards);
    let code = set_doc.get("code").and_then(|value| value.as_str()).unwrap_or("SET");
    let layout = body["layout"].as_str().unwrap_or("normal");
    let token = matches!(layout, "token" | "double_faced_token");
    let folder = if token { "tokens" } else { "cards" };
    let numbers = root
        .list_faces()?
        .into_iter()
        .filter(|face| face.folder == folder)
        .map(|face| string_field(face.value.as_object().expect("face"), "number"))
        .collect::<Vec<_>>();
    let mut fields = NewCreature::default();
    fields.number = next_collector_number(&numbers);
    if let Some(patch) = body.as_object() {
        let default_type = match layout {
            "planeswalker" | "planeswalker_tall" => "Planeswalker",
            "saga" => "Enchantment — Saga",
            "class" => "Enchantment — Class",
            "case" => "Enchantment — Case",
            "room" => "Enchantment — Room",
            "battle" => "Battle — Siege",
            "prototype" => "Artifact Creature",
            "token" | "double_faced_token" => "Token Creature",
            "split" | "fuse" => "Instant",
            "aftermath" => "Sorcery",
            _ => "Creature",
        };
        fields.type_line = default_type.into();
        if token {
            fields.name = "New Token".into();
            fields.mana_cost.clear();
        } else if layout != "normal" {
            fields.name = "New Card".into();
        }
        if !patch.get("type").and_then(Value::as_str).unwrap_or(default_type)
            .split_whitespace().any(|word| word.eq_ignore_ascii_case("creature"))
        {
            fields.power.clear();
            fields.toughness.clear();
        }
    }
    let mut card = object_map(new_creature(code, fields))?;
    if let Some(patch) = body.as_object() {
        let mut patch = patch.clone();
        patch.remove("otherFaceIds");
        patch.remove("side");
        validate_text_values(&patch, TextScope::Cards, &definitions)?;
        merge_card(&mut card, patch);
    }
    derive_face(&mut card).map_err(|err| ApiError::new(StatusCode::BAD_REQUEST, err.to_string()))?;
    if !is_supported_frame(&card) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "unsupported card layout",
        ));
    }
    if app.config.lock().expect("config").auto_render {
        mark_render(&mut card);
    }
    let uuid = string_field(&card, "uuid");
    let name = string_field(&card, "name");
    let layout = string_field(&card, "layout");
    let mut paths = vec![root.resolve(&format!("{folder}/{uuid}.json"))?];
    let mut paired = None;
    if let Some(link) = crucible_link(&layout) {
        let back_type = match link {
            "adventure" | "prepare" | "omen" | "split" | "fuse" => "Instant",
            "aftermath" => "Sorcery",
            "room" => "Enchantment — Room",
            _ => "Creature",
        };
        let fields = NewCreature {
            name: "Second face".into(), number: string_field(&card, "number"),
            type_line: back_type.into(), mana_cost: String::new(),
            power: String::new(), toughness: String::new(),
            rarity: string_field(&card, "rarity"),
            ..NewCreature::default()
        };
        let mut back = object_map(new_creature(code, fields))?;
        let back_id = string_field(&back, "uuid");
        card.insert("side".into(), json!("a"));
        card.insert("otherFaceIds".into(), json!([back_id]));
        back.insert("layout".into(), json!(layout));
        back.insert("side".into(), json!("b"));
        back.insert("otherFaceIds".into(), json!([uuid]));
        if app.config.lock().expect("config").auto_render {
            mark_render(&mut back);
        }
        paths.push(root.resolve(&format!("{folder}/{back_id}.json"))?);
        let mut back = Value::Object(back);
        text_fields::apply(&mut back, TextScope::Cards, &definitions);
        paired = Some((back_id, back));
    }
    let before = edit_snaps(&root, &paths);
    let mut document = Value::Object(card);
    text_fields::apply(&mut document, TextScope::Cards, &definitions);
    let revision = root.write_face(folder, &uuid, &document, None)?;
    if let Some((id, back)) = &paired {
        if let Err(err) = root.write_face(folder, id, back, None) {
            let _ = root.delete_face(&uuid);
            return Err(err.into());
        }
    }
    record_edit(&app, &root, format!("Create {name}"), &paths, before);
    drop(write);
    render_request(move || {
        paint(&app, &root, document.as_object().expect("face object"));
        Ok(with_revision(document, &revision, StatusCode::CREATED))
    }).await
}

#[derive(serde::Deserialize)]
struct CopyCards {
    ids: Vec<String>,
}

async fn copy_cards(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<CopyCards>,
) -> Result<Json<Value>, ApiError> {
    let root = editor_root(&app, &headers, &opened(&app, &headers)?)?;
    if !root.is_workspace() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "editor workspace required",
        ));
    }
    render_request(move || {
        let _write = app.card_writes.lock().expect("card writes");
        root.copy_cards(&body.ids)?;
        Ok(Json(json!({ "hasCopiedCards": true })))
    })
    .await
}

async fn paste_cards(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<impl IntoResponse, ApiError> {
    let root = editor_root(&app, &headers, &opened(&app, &headers)?)?;
    if !root.is_workspace() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "editor workspace required",
        ));
    }
    let paste = root.clone();
    let server = app.clone();
    let (ids, auto_render) = render_request(move || {
        let _write = server.card_writes.lock().expect("card writes");
        let auto_render = server.config.lock().expect("config").auto_render;
        let ids = paste.paste_cards(auto_render)?;
        workspace_changed(&server, &paste, &[]);
        Ok((ids, auto_render))
    })
    .await?;
    if auto_render {
        let ids = ids.clone();
        tokio::spawn(async move {
            for uuid in ids {
                if workspace_slot(&app, root.path()).is_none() {
                    break;
                }
                let app = app.clone();
                let root = root.clone();
                let _ = render_request(move || {
                    if let Ok(face) = root.read_face(&uuid) {
                        paint(&app, &root, &object_map(face.value)?);
                    }
                    Ok(())
                })
                .await;
            }
        });
    }
    Ok((StatusCode::CREATED, Json(json!({ "ids": ids }))))
}

async fn get_card(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(uuid): UrlPath<String>,
) -> Result<Response, ApiError> {
    let root = editor_root(&app, &headers, &opened(&app, &headers)?)?;
    let face = root.read_face(&uuid)?;
    Ok(with_revision(face.value, &face.revision, StatusCode::OK))
}

async fn put_card(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(uuid): UrlPath<String>,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let set = opened(&app, &headers)?;
    let root = editor_root(&app, &headers, &set)?;
    let write = app.card_writes.lock().expect("card writes");
    let expected = if_match(&headers)?;
    refresh_editor_face(&app, &root, &uuid);
    let face = root.read_face(&uuid)?;
    if face.revision != expected {
        return Err(ApiError::new(StatusCode::CONFLICT, "revision conflict"));
    }
    let mut card = object_map(face.value)?;
    let definitions = text_fields::definitions(&root.read_set()?.0, TextScope::Cards);
    let link = crucible_link(&string_field(&card, "layout"));
    let notes_only = if let Some(patch) = body.as_object() {
        let mut patch = patch.clone();
        patch.remove("otherFaceIds");
        patch.remove("side");
        validate_text_values(&patch, TextScope::Cards, &definitions)?;
        let notes_only = text_fields::text_only_patch(&patch);
        merge_card(&mut card, patch);
        notes_only
    } else {
        false
    };
    if !notes_only {
        derive_face(&mut card)?;
    }
    if !notes_only && (!is_supported_frame(&card) || link != crucible_link(&string_field(&card, "layout"))) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "unsupported card layout change"));
    }
    if is_supported_frame(&card) && app.config.lock().expect("config").auto_render {
        mark_render(&mut card);
    }
    let path = root.resolve(&format!("{}/{uuid}.json", face.folder))?;
    let before = edit_snaps(&root, std::slice::from_ref(&path));
    let name = string_field(&card, "name");
    let mut document = Value::Object(card);
    text_fields::apply(&mut document, TextScope::Cards, &definitions);
    let revision = root.write_face(&face.folder, &uuid, &document, Some(&expected))?;
    record_edit(&app, &root, format!("Edit {name}"), &[path], before);
    drop(write);
    render_request(move || {
        paint(&app, &root, document.as_object().expect("face object"));
        Ok(with_revision(document, &revision, StatusCode::OK))
    }).await
}

async fn delete_card(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(uuid): UrlPath<String>,
) -> Result<Json<Value>, ApiError> {
    let set = opened(&app, &headers)?;
    let root = editor_root(&app, &headers, &set)?;
    let _write = app.card_writes.lock().expect("card writes");
    refresh_editor_face(&app, &root, &uuid);
    let face = root.read_face(&uuid)?;
    let card = object_map(face.value.clone())?;
    let other = linked_face(&root, &card).ok().flatten();
    let mut paths = vec![root.resolve(&format!("{}/{uuid}.json", face.folder))?];
    if let Some(other) = &other {
        paths.push(root.resolve(&format!("{}/{}.json", other.folder, other.uuid))?);
    }
    let before = edit_snaps(&root, &paths);
    root.delete_face(&uuid)?;
    if let Some(other) = other {
        if let Err(err) = root.delete_face(&other.uuid) {
            let _ = root.write_face(&face.folder, &uuid, &face.value, None);
            return Err(err.into());
        }
        remove_png(&root, &other.uuid);
    }
    remove_png(&root, &uuid);
    record_edit(&app, &root, format!("Delete {}", string_field(&card, "name")), &paths, before);
    Ok(Json(json!({ "uuid": uuid })))
}

async fn set_art(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(uuid): UrlPath<String>,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let set = opened(&app, &headers)?;
    let root = editor_root(&app, &headers, &set)?;
    let write = app.card_writes.lock().expect("card writes");
    let expected = if_match(&headers)?;
    refresh_editor_face(&app, &root, &uuid);
    let source = body
        .get("path")
        .and_then(|value| value.as_str())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "path is required"))?;
    let bytes = fs::read(source).map_err(|_| {
        ApiError::new(StatusCode::BAD_REQUEST, format!("illustration {source} was not found"))
    })?;
    let ext = Path::new(source)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif") {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "illustration must be a png, jpg, webp, or gif",
        ));
    }
    let face = root.read_face(&uuid)?;
    if face.revision != expected {
        return Err(ApiError::new(StatusCode::CONFLICT, "revision conflict"));
    }
    let mut card = object_map(face.value)?;
    let new_rel = format!("art/{uuid}.{ext}");
    let old_rel = card
        .get("boggled")
        .and_then(|value| value.as_object())
        .and_then(|studio| studio.get("artFile"))
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let mut paths = vec![
        root.resolve(&format!("{}/{uuid}.json", face.folder))?,
        root.resolve(&new_rel)?,
    ];
    if let Some(old) = &old_rel {
        if old != &new_rel {
            paths.push(root.resolve(old)?);
        }
    }
    let before = edit_snaps(&root, &paths);
    root.write_bytes(&new_rel, &bytes)?;
    let studio = card
        .entry("boggled")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "boggled is not an object"))?;
    studio.insert("artFile".into(), json!(new_rel));
    if let Some(old) = old_rel {
        if old != format!("art/{uuid}.{ext}") {
            let _ = root.remove_rel(&old);
        }
    }
    let revision = root.write_face(&face.folder, &uuid, &Value::Object(card.clone()), Some(&expected))?;
    record_edit(&app, &root, "Set illustration", &paths, before);
    drop(write);
    render_request(move || {
        paint(&app, &root, &card);
        Ok(with_revision(Value::Object(card), &revision, StatusCode::OK))
    }).await
}

async fn picture(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(uuid): UrlPath<String>,
) -> Result<Response, ApiError> {
    let root = editor_root(&app, &headers, &opened(&app, &headers)?)?;
    if let Some((png, revision)) = root.memory_picture(&uuid) {
        return Ok(picture_response(Bytes::from_owner(png), &revision));
    }
    render_request(move || saved_picture(&app, &root, &uuid)).await
}

fn saved_picture(app: &App, root: &SetRoot, uuid: &str) -> Result<Response, ApiError> {
    if let Some((png, revision)) = root.memory_picture(uuid) {
        return Ok(picture_response(Bytes::from_owner(png), &revision));
    }
    let face = root.read_face(uuid)?;
    let card = object_map(face.value)?;
    let png = card_image(app, root, &card, &face.revision, true)?;
    Ok(picture_response(png, &face.revision))
}

async fn draft_picture(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(uuid): UrlPath<String>,
    Json(patch): Json<Map<String, Value>>,
) -> Result<Response, ApiError> {
    let root = editor_root(&app, &headers, &opened(&app, &headers)?)?;
    let expected = if_match(&headers)?;
    render_request(move || {
        let face = root.read_face(&uuid)?;
        if face.revision != expected {
            return Err(StoreError::Conflict.into());
        }
        let mut card = object_map(face.value)?;
        for (key, value) in &patch {
            match key.as_str() {
                "name" | "manaCost" | "type" | "text" | "flavorText" | "power" | "toughness"
                | "rarity" | "number" | "artist" | "loyalty" | "defense" | "layout" if value.is_string() => (),
                "colorIndicator" | "colors" if value.as_array().is_some_and(|colors| colors.iter().all(Value::is_string)) => (),
                "boggled" if value.as_object().is_some_and(|studio| {
                    studio.len() == 1 && studio.get("crucible").is_some_and(Value::is_object)
                }) => (),
                _ => return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid draft field")),
            }
        }
        merge_card(&mut card, patch);
        derive_face(&mut card)?;
        let png = card_image(&app, &root, &card, &expected, false)?;
        Ok(picture_response(png, &expected))
    }).await
}

fn picture_response(png: impl Into<Bytes>, revision: &str) -> Response {
    ([
        (header::CONTENT_TYPE, "image/png"),
        (header::CACHE_CONTROL, "no-store"),
        (header::HeaderName::from_static("x-revision"), revision),
    ], png.into()).into_response()
}

async fn render_request<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(task).await
        .map_err(|err| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()))?
}

async fn list_keywords(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let root = SetRoot::open(&opened(&app, &headers)?)?;
    let mut keywords = Vec::new();
    for (id, value, revision) in root.list_keywords()? {
        keywords.push(json!({ "id": id, "revision": revision, "keyword": value }));
    }
    Ok(Json(json!({ "keywords": keywords })))
}

async fn create_keyword(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let set = opened(&app, &headers)?;
    let root = SetRoot::open(&set)?;
    let name = body.get("name").and_then(|value| value.as_str()).unwrap_or("Keyword");
    let id = body
        .get("id")
        .and_then(|value| value.as_str())
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| slug(name));
    let value = new_keyword(
        &id,
        name,
        body.get("reminder").and_then(|value| value.as_str()).unwrap_or(""),
        body.get("rules").and_then(|value| value.as_str()).unwrap_or(""),
    );
    let path = root.resolve(&format!("keywords/{id}.json"))?;
    let before = vec![history::snap(&path)];
    let revision = root.write_keyword(&id, &value, None)?;
    record(&app, &set, format!("Create keyword {name}"), &[path], before);
    Ok(with_revision(value, &revision, StatusCode::CREATED))
}

async fn get_keyword(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
) -> Result<Response, ApiError> {
    let root = SetRoot::open(&opened(&app, &headers)?)?;
    let (value, revision) = root.read_keyword(&id)?;
    Ok(with_revision(value, &revision, StatusCode::OK))
}

async fn put_keyword(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let set = opened(&app, &headers)?;
    let root = SetRoot::open(&set)?;
    let expected = if_match(&headers)?;
    let (current, revision) = root.read_keyword(&id)?;
    if revision != expected {
        return Err(ApiError::new(StatusCode::CONFLICT, "revision conflict"));
    }
    let mut keyword = object_map(current)?;
    if let Some(patch) = body.as_object() {
        for (key, value) in patch {
            if key != "id" {
                keyword.insert(key.clone(), value.clone());
            }
        }
    }
    let path = root.resolve(&format!("keywords/{id}.json"))?;
    let before = vec![history::snap(&path)];
    let name = string_field(&keyword, "name");
    let revision = root.write_keyword(&id, &Value::Object(keyword.clone()), Some(&expected))?;
    record(&app, &set, format!("Edit keyword {name}"), &[path], before);
    Ok(with_revision(Value::Object(keyword), &revision, StatusCode::OK))
}

async fn delete_keyword(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
) -> Result<Json<Value>, ApiError> {
    let set = opened(&app, &headers)?;
    let root = SetRoot::open(&set)?;
    let path = root.resolve(&format!("keywords/{id}.json"))?;
    let before = vec![history::snap(&path)];
    root.delete_keyword(&id)?;
    record(&app, &set, format!("Delete keyword {id}"), &[path], before);
    Ok(Json(json!({ "id": id })))
}

async fn render_one(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(uuid): UrlPath<String>,
) -> Result<Json<Value>, ApiError> {
    let root = SetRoot::open(&opened(&app, &headers)?)?;
    render_request(move || {
        let face = root.read_face(&uuid)?;
        render_saved(&app, &root, &uuid, &object_map(face.value)?)?;
        Ok(Json(json!({ "rendered": [uuid], "failed": [] })))
    }).await
}

async fn render_all(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let root = SetRoot::open(&opened(&app, &headers)?)?;
    render_request(move || {
        let mut rendered = Vec::new();
        let mut failed = Vec::new();
        for face in root.list_faces()? {
            let uuid = face.uuid;
            match object_map(face.value).map_err(ApiError::from)
                .and_then(|card| render_saved(&app, &root, &uuid, &card))
            {
                Ok(()) => rendered.push(uuid),
                Err(err) => failed.push(json!({ "uuid": uuid, "error": err.message })),
            }
        }
        Ok(Json(json!({ "rendered": rendered, "failed": failed })))
    }).await
}

async fn validate(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let root = SetRoot::open(&opened(&app, &headers)?)?;
    let (set, _) = root.read_set()?;
    let mut warnings = Vec::new();
    if let Some(document) = set.as_object() {
        for warning in validate_set(document) {
            warnings.push(json!({ "path": format!("set.{}", warning.path), "message": warning.message }));
        }
    }
    let code = set.get("code").and_then(|value| value.as_str()).unwrap_or("");
    for face in root.list_faces()? {
        if let Some(card) = face.value.as_object() {
            for warning in validate_face(card, code) {
                warnings.push(json!({
                    "path": format!("{}/{}.{}", face.folder, face.uuid, warning.path),
                    "message": warning.message,
                }));
            }
        }
    }
    Ok(Json(json!({ "warnings": warnings })))
}

async fn import_set(State(app): State<Arc<App>>, Json(body): Json<Value>) -> Result<Json<Value>, ApiError> {
    let source = required_path(&body, "source")?;
    let format = body["format"].as_str().unwrap_or("mse");
    if format == "bss" || (format == "auto" && source.is_dir()) {
        if body.get("dest").is_some() {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "BSS import opens the source folder in place"));
        }
        return render_request(move || import_bss(&app, &source)).await;
    }
    if !matches!(format, "mse" | "auto") {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "import format must be auto, bss, or mse"));
    }
    let dest = if body.get("dest").is_some() { required_path(&body, "dest")? } else { set_library::managed_path(&app)? };
    render_request(move || import_mse(&app, &source, &dest)).await
}

#[derive(serde::Deserialize)]
struct ImportBrowse {
    path: Option<PathBuf>,
}

async fn browse_import(
    State(app): State<Arc<App>>,
    Query(query): Query<ImportBrowse>,
) -> Result<Json<crate::import_browser::Directory>, ApiError> {
    render_request(move || {
        let dir = crate::import_browser::browse(query.path.as_deref(), &app.support)
            .map_err(StoreError::from)?;
        Ok(Json(dir))
    }).await
}

fn seed_empty_set(root: &SetRoot) -> Result<Option<String>, ApiError> {
    if !root.list_faces()?.is_empty() {
        return Ok(None);
    }
    let (set, _) = set_library::open_document(root)?;
    let mut card = new_creature(set["code"].as_str().expect("validated set code"), NewCreature {
        name: "Grizzly Bear".into(),
        mana_cost: "{1}{G}".into(),
        type_line: "Creature — Bear".into(),
        power: "2".into(),
        toughness: "2".into(),
        ..NewCreature::default()
    });
    text_fields::apply(&mut card, TextScope::Cards, &text_fields::definitions(&set, TextScope::Cards));
    let uuid = card["uuid"].as_str().expect("new face UUID").to_owned();
    root.write_face("cards", &uuid, &card, Some(""))?;
    Ok(Some(uuid))
}

fn import_bss(app: &App, source: &Path) -> Result<Json<Value>, ApiError> {
    let path = crate::normalize(source);
    let _write = app.card_writes.lock().expect("card writes");
    let root = SetRoot::open(&path)?;
    let seeded = seed_empty_set(&root)?;
    let path = open_set(app, &path)?;
    if let Some(uuid) = seeded {
        let file = root.resolve(&format!("cards/{uuid}.json"))?;
        let before = FileSnap { path: file.clone(), existed: false, bytes: Vec::new() };
        record(app, &path, "Create Grizzly Bear", &[file], vec![before]);
    }
    Ok(Json(json!({ "setPath": path })))
}

#[derive(serde::Deserialize)]
struct ImportUpload {
    name: String,
}

async fn import_mse_upload(
    State(app): State<Arc<App>>,
    Query(query): Query<ImportUpload>,
    bytes: Bytes,
) -> Result<Json<Value>, ApiError> {
    if !is_mse_file(Path::new(&query.name)) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "choose a .mse-set file"));
    }
    render_request(move || {
        let dest = set_library::managed_path(&app)?;
        let source = Path::new(&query.name);
        let report = import::import_mse_bytes(&bytes, source, &dest)
            .map_err(|err| ApiError::new(StatusCode::BAD_REQUEST, err.to_string()))?;
        register_mse_import(&app, &dest, report)
    }).await
}

fn is_mse_file(source: &Path) -> bool {
    source.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("mse-set"))
}

fn import_mse(app: &App, source: &Path, dest: &Path) -> Result<Json<Value>, ApiError> {
    if !source.is_file() || !is_mse_file(source) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "choose a .mse-set file"));
    }
    let report = import::import_mse_set(source, dest).map_err(|err| ApiError::new(StatusCode::BAD_REQUEST, err.to_string()))?;
    register_mse_import(app, dest, report)
}

fn register_mse_import(app: &App, dest: &Path, report: import::ImportReport) -> Result<Json<Value>, ApiError> {
    let root = SetRoot::open(dest)?;
    let seeded = report.cards == 0 && report.tokens == 0 && seed_empty_set(&root)?.is_some();
    initialize_modified(&root)?;
    let dest = open_set(app, dest)?;
    let after = history::snapshot_tree(&dest);
    app.history.lock().expect("history").entry(dest.clone()).or_default().push(Action {
        label: "Import set".into(),
        kind: ActionKind::Tree { root: dest.clone() },
        before: Vec::new(),
        after,
    });
    Ok(Json(json!({
        "setPath": dest.display().to_string(),
        "cards": report.cards + usize::from(seeded),
        "tokens": report.tokens,
        "keywords": report.keywords,
        "warnings": report.warnings,
    })))
}

async fn export_set(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let set = opened(&app, &headers)?;
    let root = SetRoot::open(&set)?;
    let format = body.get("format").and_then(|value| value.as_str()).unwrap_or("mtgjson");
    let dest = if let Some(path) = body.get("path").and_then(|value| value.as_str()) {
        PathBuf::from(path)
    } else {
        let (document, _) = root.read_set()?;
        let code = document.get("code").and_then(|value| value.as_str()).unwrap_or("set");
        set.join("export").join(format!("{code}.json"))
    };
    let before = vec![history::snap(&dest)];
    export::export_set(&root, format, &dest).map_err(|err| ApiError::new(StatusCode::BAD_REQUEST, err.to_string()))?;
    record(&app, &set, format!("Export {format}"), &[dest.clone()], before);
    Ok(Json(json!({ "path": dest.display().to_string(), "format": format })))
}

async fn export_formats() -> Json<Value> {
    Json(json!({ "formats": export::formats() }))
}

async fn get_history(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let set = history_target(&app, &headers)?;
    if is_editor(&headers) {
        return Ok(Json(editor_history(&editor_root(&app, &headers, &set)?)));
    }
    Ok(Json(history_body(&app, &set)))
}

async fn undo(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    render_request(move || step(&app, &headers, true)).await
}

async fn redo(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    render_request(move || step(&app, &headers, false)).await
}

fn step(app: &App, headers: &HeaderMap, undoing: bool) -> Result<Json<Value>, ApiError> {
    let set = history_target(app, headers)?;
    let write = app.card_writes.lock().expect("card writes");
    if is_editor(headers) {
        let root = editor_root(app, headers, &set)?;
        if !root.step_workspace(undoing) {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, if undoing { "nothing to undo" } else { "nothing to redo" }));
        }
        workspace_changed(app, &root, &[]);
        return Ok(Json(editor_history(&root)));
    }
    if undoing {
        let root = {
            let stacks = app.history.lock().expect("history");
            stacks.get(&set).and_then(|stack| stack.undo.last()).and_then(|action| {
                match &action.kind {
                    ActionKind::Tree { root } => Some(root.clone()),
                    ActionKind::Files => None,
                }
            })
        };
        if let Some(root) = root {
            // Drop the directory watcher before deleting the imported folder.
            close_set(app, &root);
        }
    }
    let action = {
        let mut stacks = app.history.lock().expect("history");
        let stack = stacks.entry(set.clone()).or_default();
        let result = if undoing { stack.undo() } else { stack.redo() };
        match result {
            Ok(action) => action,
            Err(StepError::Empty) => {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    if undoing { "nothing to undo" } else { "nothing to redo" },
                ))
            }
            Err(StepError::Conflict) => {
                if undoing {
                    let _ = open_set(app, &set);
                }
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "the files changed outside this history",
                ))
            }
            Err(StepError::Io(message)) => return Err(ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, message)),
        }
    };
    drop(write);
    match &action.kind {
        ActionKind::Tree { root } => {
            if undoing {
                close_set(app, root);
            } else {
                let _ = open_set(app, root);
            }
        }
        ActionKind::Files => {
            let snaps = if undoing { &action.before } else { &action.after };
            let changed = snaps.iter().filter_map(|snap| relative(&set, &snap.path)).collect::<Vec<_>>();
            refresh_open_workspace(app, &set, &changed);
            if let Ok(root) = SetRoot::open(&set) {
                rerender(app, &root, snaps);
            }
        }
    }
    Ok(Json(history_body(app, &set)))
}

async fn events(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
) -> Result<Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let set = opened(&app, &headers)?;
    let rx = app
        .opened
        .lock()
        .expect("sets")
        .get(&set)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "set is not open"))?
        .events
        .subscribe();
    app.sse.fetch_add(1, Ordering::SeqCst);
    let guard = SseGuard(Arc::clone(&app));
    let stream = BroadcastStream::new(rx).map(move |item| {
        let _hold = &guard;
        let change = match item {
            Ok(change) => change,
            Err(_) => Change {
                name: "rescan".into(),
                data: "{}".into(),
            },
        };
        Ok(Event::default().event(change.name).data(change.data))
    });
    Ok(Sse::new(stream).keep_alive(KeepAlive::default()))
}

struct SseGuard(Arc<App>);

impl Drop for SseGuard {
    fn drop(&mut self) {
        self.0.sse.fetch_sub(1, Ordering::SeqCst);
    }
}

async fn terminal(State(app): State<Arc<App>>, upgrade: WebSocketUpgrade) -> impl IntoResponse {
    upgrade.on_upgrade(move |socket| terminal_session(socket, app))
}

async fn terminal_session(mut socket: WebSocket, app: Arc<App>) {
    let Some(Ok(Message::Text(text))) = socket.recv().await else {
        return;
    };
    let Ok(message) = serde_json::from_str::<Value>(&text.to_string()) else {
        return;
    };
    if message.get("token").and_then(|value| value.as_str()) != Some(app.token.as_str()) {
        let _ = socket
            .send(Message::Text(r#"{"type":"error","error":"bad bearer token"}"#.into()))
            .await;
        return;
    }
    let Some(set_text) = message.get("set").and_then(|value| value.as_str()) else {
        return;
    };
    let Ok(set) = open_set(&app, Path::new(set_text)) else {
        let _ = socket
            .send(Message::Text(r#"{"type":"error","error":"set is not open"}"#.into()))
            .await;
        return;
    };
    let cols = message.get("cols").and_then(|value| value.as_u64()).unwrap_or(80) as u16;
    let rows = message.get("rows").and_then(|value| value.as_u64()).unwrap_or(24) as u16;
    let existing = message.get("session").and_then(|value| value.as_str()).map(str::to_string);
    let session = if let Some(id) = existing {
        if app.terminal.output(&id).is_err() {
            return;
        }
        id
    } else {
        let command = app.config.lock().expect("config").terminal_command.clone();
        let (program, args) = terminal::split_command(&command);
        match app.terminal.open(&set, &program, &args, cols, rows) {
            Ok(id) => id,
            Err(err) => {
                let body = json!({ "type": "error", "error": err.to_string() }).to_string();
                let _ = socket.send(Message::Text(body.into())).await;
                return;
            }
        }
    };
    let started = json!({ "type": "started", "session": session }).to_string();
    if socket.send(Message::Text(started.into())).await.is_err() {
        return;
    }
    if let Ok(buffered) = app.terminal.output(&session) {
        if !buffered.is_empty() && socket.send(Message::Binary(Bytes::from(buffered))).await.is_err() {
            return;
        }
    }
    let Ok(mut live) = app.terminal.subscribe(&session) else {
        return;
    };
    loop {
        tokio::select! {
            incoming = socket.recv() => {
                let Some(Ok(frame)) = incoming else { break; };
                match frame {
                    Message::Binary(bytes) => { let _ = app.terminal.write(&session, &bytes); }
                    Message::Text(text) => {
                        let text = text.to_string();
                        if let Ok(control) = serde_json::from_str::<Value>(&text) {
                            match control.get("type").and_then(|value| value.as_str()) {
                                Some("resize") => {
                                    let cols = control.get("cols").and_then(|value| value.as_u64()).unwrap_or(80) as u16;
                                    let rows = control.get("rows").and_then(|value| value.as_u64()).unwrap_or(24) as u16;
                                    let _ = app.terminal.resize(&session, cols, rows);
                                }
                                Some("close") => {
                                    let _ = app.terminal.close(&session);
                                    break;
                                }
                                _ => { let _ = app.terminal.write(&session, text.as_bytes()); }
                            }
                        } else {
                            let _ = app.terminal.write(&session, text.as_bytes());
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
            chunk = live.recv() => {
                let Ok(chunk) = chunk else { break; };
                if socket.send(Message::Binary(Bytes::from(chunk))).await.is_err() {
                    break;
                }
            }
        }
    }
}

/// History survives closing a set, including an import undo that deletes the folder.
fn history_target(app: &App, headers: &HeaderMap) -> Result<PathBuf, ApiError> {
    let value = headers
        .get("x-boggled-set")
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "X-Boggled-Set is required"))?;
    let text = value
        .to_str()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "X-Boggled-Set is required"))?;
    let path = crate::normalize(Path::new(text));
    let open = app.opened.lock().expect("sets").contains_key(&path);
    let known = app.history.lock().expect("history").contains_key(&path);
    if open || known {
        Ok(path)
    } else {
        Err(ApiError::new(StatusCode::NOT_FOUND, "set is not open"))
    }
}

fn opened(app: &App, headers: &HeaderMap) -> Result<PathBuf, ApiError> {
    let value = headers
        .get("x-boggled-set")
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "X-Boggled-Set is required"))?;
    let text = value
        .to_str()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "X-Boggled-Set is required"))?;
    let path = crate::normalize(Path::new(text));
    if !app.opened.lock().expect("sets").contains_key(&path) {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "set is not open"));
    }
    Ok(path)
}

fn if_match(headers: &HeaderMap) -> Result<String, ApiError> {
    let value = headers.get(header::IF_MATCH).ok_or_else(|| {
        ApiError::new(StatusCode::PRECONDITION_REQUIRED, "If-Match is required")
    })?;
    let text = value
        .to_str()
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "If-Match is required"))?;
    Ok(text.trim().trim_matches('"').to_string())
}

fn required_path(body: &Value, key: &str) -> Result<PathBuf, ApiError> {
    body.get(key)
        .and_then(|value| value.as_str())
        .filter(|text| !text.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, format!("{key} is required")))
}

fn with_revision(body: Value, revision: &str, status: StatusCode) -> Response {
    let mut response = (status, Json(body)).into_response();
    if let Ok(value) = header::HeaderValue::from_str(&format!("\"{revision}\"")) {
        response.headers_mut().insert(header::ETAG, value);
    }
    if let Ok(value) = header::HeaderValue::from_str(revision) {
        response
            .headers_mut()
            .insert(header::HeaderName::from_static("x-revision"), value);
    }
    response
}

fn summary(face: &FaceRef) -> Value {
    let card = face.value.as_object();
    let text = |key: &str| {
        card.and_then(|card| card.get(key))
            .cloned()
            .unwrap_or(Value::String(String::new()))
    };
    json!({
        "folder": face.folder,
        "uuid": face.uuid,
        "revision": face.revision,
        "name": text("name"),
        "manaCost": text("manaCost"),
        "manaValue": card.and_then(|card| card.get("manaValue")).cloned().unwrap_or(json!(0)),
        "type": text("type"),
        "power": text("power"),
        "toughness": text("toughness"),
        "rarity": text("rarity"),
        "number": text("number"),
        "colors": card.and_then(|card| card.get("colors")).cloned().unwrap_or(json!([])),
        "layout": text("layout"),
        "side": text("side"),
        "otherFaceIds": card.and_then(|card| card.get("otherFaceIds")).cloned().unwrap_or(json!([])),
        "supported": card.map(is_supported_frame).unwrap_or(false),
    })
}

fn merge_card(card: &mut Map<String, Value>, patch: Map<String, Value>) {
    for (key, value) in patch {
        if key == "uuid" {
            continue;
        }
        if key == "boggled" {
            if let Some(src) = value.as_object() {
                let studio = card.entry("boggled").or_insert_with(|| json!({}));
                if let Some(dst) = studio.as_object_mut() {
                    for (child, child_value) in src {
                        if matches!(child.as_str(), "crucible" | "customText") {
                            if let (Some(current), Some(patch)) = (
                                dst.get_mut(child).and_then(Value::as_object_mut), child_value.as_object(),
                            ) {
                                current.extend(patch.clone());
                                continue;
                            }
                        }
                        dst.insert(child.clone(), child_value.clone());
                    }
                }
            }
            continue;
        }
        card.insert(key, value);
    }
}

fn merge_object(document: &mut Map<String, Value>, patch: Map<String, Value>) {
    merge_card(document, patch);
}

fn mark_render(card: &mut Map<String, Value>) {
    let uuid = string_field(card, "uuid");
    if let Some(studio) = card.get_mut("boggled").and_then(|value| value.as_object_mut()) {
        studio.insert("renderFile".into(), json!(format!("renders/{uuid}.png")));
    }
}

fn relative(root: &Path, path: &Path) -> Option<String> {
    Some(path.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/"))
}

fn refresh_editor_face(app: &App, root: &SetRoot, uuid: &str) {
    if root.is_workspace() && uuid.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_')) {
        refresh_open_workspace(app, root.path(), &[format!("cards/{uuid}.json"), format!("tokens/{uuid}.json")]);
    }
}

fn edit_snaps(root: &SetRoot, paths: &[PathBuf]) -> Vec<FileSnap> {
    if !root.is_workspace() { return history::snaps(paths); }
    paths.iter().map(|path| {
        let bytes = relative(root.path(), path).and_then(|path| root.read_bytes(&path).ok());
        FileSnap { path: path.clone(), existed: bytes.is_some(), bytes: bytes.unwrap_or_default() }
    }).collect()
}

fn record_edit(app: &App, root: &SetRoot, label: impl Into<String>, paths: &[PathBuf], before: Vec<FileSnap>) {
    if root.is_workspace() {
        let before = before.into_iter().filter_map(|snap| {
            Some((relative(root.path(), &snap.path)?, snap.existed.then_some(snap.bytes)))
        }).collect();
        root.record_workspace(label.into(), before);
        workspace_changed(app, root, &[]);
    } else {
        record(app, root.path(), label, paths, before);
    }
}

fn editor_history(root: &SetRoot) -> Value {
    let (undo, redo) = root.workspace_history();
    json!({ "undo": undo, "redo": redo })
}

fn record(app: &App, set: &Path, label: impl Into<String>, paths: &[PathBuf], before: Vec<FileSnap>) {
    let after = history::snaps(paths);
    app.history.lock().expect("history").entry(set.to_path_buf()).or_default().push(Action {
        label: label.into(),
        kind: ActionKind::Files,
        before,
        after,
    });
    let changed = paths.iter().filter_map(|path| relative(set, path)).collect::<Vec<_>>();
    refresh_open_workspace(app, set, &changed);
}

fn history_body(app: &App, set: &Path) -> Value {
    let stacks = app.history.lock().expect("history");
    let (undo, redo) = stacks.get(set).map(History::labels).unwrap_or_default();
    json!({
        "undo": undo.into_iter().rev().collect::<Vec<_>>(),
        "redo": redo.into_iter().rev().collect::<Vec<_>>(),
    })
}

fn paint(app: &App, root: &SetRoot, card: &Map<String, Value>) {
    if !app.config.lock().expect("config").auto_render || !is_supported_frame(card) {
        return;
    }
    let uuid = string_field(card, "uuid");
    if render_saved(app, root, &uuid, card).is_ok() {
        if let Ok(Some(other)) = linked_face(root, card) {
            if let Some(paired) = other.value.as_object() {
                let _ = render_saved(app, root, &other.uuid, paired);
            }
        }
    }
}

fn rerender(app: &App, root: &SetRoot, snaps: &[FileSnap]) {
    for snap in snaps {
        let Some(uuid) = face_uuid(&snap.path) else {
            continue;
        };
        if !snap.existed {
            let _write = app.card_writes.lock().expect("card writes");
            if matches!(root.read_face(&uuid), Err(StoreError::NotFound)) {
                remove_png(root, &uuid);
            }
            continue;
        }
        if let Ok(face) = root.read_face(&uuid) {
            if let Ok(card) = object_map(face.value) {
                paint(app, root, &card);
            }
        }
    }
}

fn face_uuid(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    let uuid = name.strip_suffix(".json")?;
    let folder = path.parent()?.file_name()?.to_str()?;
    if folder == "cards" || folder == "tokens" {
        Some(uuid.to_string())
    } else {
        None
    }
}

fn render_saved(
    app: &App,
    root: &SetRoot,
    uuid: &str,
    card: &Map<String, Value>,
) -> Result<(), ApiError> {
    let face = root.read_face(uuid)?;
    if face.value.as_object() != Some(card) {
        return Err(StoreError::Conflict.into());
    }
    card_image(app, root, card, &face.revision, true).map(|_| ())
}

fn linked_face(root: &SetRoot, card: &Map<String, Value>) -> Result<Option<FaceRef>, ApiError> {
    let Some(link) = crucible_link(&string_field(card, "layout")) else {
        return Ok(None);
    };
    let codes = card.get("otherFaceIds").and_then(Value::as_array);
    let Some(other) = codes.and_then(|ids| ids.first()).and_then(Value::as_str) else {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "linked card needs a second face"));
    };
    let face = root.read_face(other)?;
    let side = string_field(card, "side");
    let other_side = face.value["side"].as_str().unwrap_or_default();
    if crucible_link(face.value["layout"].as_str().unwrap_or_default()) != Some(link)
        || !matches!((side.as_str(), other_side), ("a", "b") | ("b", "a"))
        || !face.value["otherFaceIds"].as_array().is_some_and(|ids| ids.contains(&card["uuid"]))
    {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "linked card faces must reference each other"));
    }
    Ok(Some(face))
}

fn card_image(app: &App, root: &SetRoot, card: &Map<String, Value>, revision: &str, save: bool) -> Result<Vec<u8>, ApiError> {
    if !is_supported_frame(card) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "unsupported card layout"));
    }
    let uuid = string_field(card, "uuid");
    // Serialize cache lookups through publication so concurrent requests can share a miss.
    let mut renderer = app.renderer.lock()
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "render lock unavailable"))?;
    let memory_epoch = root.memory_epoch();
    let other = linked_face(root, card)?;
    let own = RenderFace::read(root, card)?;
    let paired = other.as_ref().and_then(|other| other.value.as_object())
        .map(|face| RenderFace::read(root, face)).transpose()?;
    let show_back = paired.is_some() && string_field(card, "side") == "b";
    let (front, back) = if show_back { (paired.expect("paired face"), Some(own)) } else { (own, paired) };
    let link_type = crucible_link(&string_field(card, "layout"));
    let icons = read_render_icons(root)?;
    let inputs = json!({
        "renderer": renderer.namespace(),
        "front": front.inputs(),
        "back": back.as_ref().map(RenderFace::inputs),
        "linkType": link_type,
        "showBack": show_back,
        "icons": icons.iter().map(|(rarity, bytes)| (*rarity, content_hash(bytes)))
            .collect::<std::collections::BTreeMap<_, _>>(),
    });
    let key = content_hash(&serde_json::to_vec(&inputs).expect("serializable render inputs"));
    let (png, reused) = if let Some(png) = cached_png(root, &uuid, &key) {
        (png, true)
    } else {
        let request = json!({
            "front": front.request(),
            "back": back.as_ref().map(RenderFace::request),
            "linkType": link_type,
            "showBack": show_back,
            "icons": icons.iter().map(|(rarity, bytes)| (*rarity, STANDARD.encode(bytes)))
                .collect::<std::collections::BTreeMap<_, _>>(),
        });
        let png = renderer.render(&request)
            .map_err(|err| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, err))?;
        (png, false)
    };
    let _write = app.card_writes.lock().expect("card writes");
    if root.read_face(&uuid)?.revision != revision {
        return Err(StoreError::Conflict.into());
    }
    if let Some(other) = &other {
        if root.read_face(&other.uuid)?.revision != other.revision {
            return Err(StoreError::Conflict.into());
        }
    }
    if !reused {
        if read_render_icons(root)? != icons {
            return Err(StoreError::Conflict.into());
        }
        front.check_art(root)?;
        if let Some(back) = back {
            back.check_art(root)?;
        }
        if save {
            save_png(root, &uuid, key, &png)?;
        }
    }
    if save {
        root.remember_preview(uuid, memory_epoch);
    }
    Ok(png)
}

fn read_render_icons(root: &SetRoot) -> Result<Vec<(&'static str, Vec<u8>)>, StoreError> {
    let mut icons = Vec::new();
    for rarity in set_library::RARITIES {
        if let Some(bytes) = set_library::icon_bytes(root, rarity)? {
            icons.push((rarity, bytes));
        }
    }
    Ok(icons)
}

fn slug(name: &str) -> String {
    let mut id = String::new();
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            id.push(ch.to_ascii_lowercase());
        } else if !id.ends_with('-') {
            id.push('-');
        }
    }
    let id = id.trim_matches('-').to_string();
    if id.is_empty() {
        "keyword".into()
    } else {
        id
    }
}
