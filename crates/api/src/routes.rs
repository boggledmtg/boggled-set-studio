//! HTTP routes. Handlers call the set folder, then record an undo step.

use std::convert::Infallible;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

use axum::body::{Body, Bytes};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{header, HeaderMap, Method, Request, StatusCode};
use axum::middleware::Next;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use domain::{
    crucible_link, derive_face, is_supported_frame, new_creature, new_keyword, next_collector_number,
    object_map, string_field, validate_face, validate_set, DocumentError, NewCreature,
};
use futures_util::StreamExt;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Map, Value};
use store::{FaceRef, SetRoot, StoreError};
use tokio_stream::wrappers::BroadcastStream;

use crate::history::{self, Action, ActionKind, FileSnap, History, StepError};
use crate::{close_set, cors, open_set, App, Change};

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
        .route("/api/set", get(get_set).put(put_set))
        .route("/api/cards", get(list_cards).post(create_card))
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
    Json(json!({ "ok": true }))
}

async fn init_set(State(app): State<Arc<App>>, Json(body): Json<Value>) -> Result<Json<Value>, ApiError> {
    let path = required_path(&body, "path")?;
    let name = body.get("name").and_then(|value| value.as_str()).unwrap_or("Untitled Set");
    let code = body.get("code").and_then(|value| value.as_str()).unwrap_or("SET");
    SetRoot::init(&path, name, code)?;
    let path = open_set(&app, &path)?;
    Ok(Json(json!({ "path": path.display().to_string() })))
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

async fn get_set(State(app): State<Arc<App>>, headers: HeaderMap) -> Result<Response, ApiError> {
    let set = opened(&app, &headers)?;
    let (value, revision) = SetRoot::open(&set)?.read_set()?;
    Ok(with_revision(value, &revision, StatusCode::OK))
}

async fn put_set(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let set = opened(&app, &headers)?;
    let root = SetRoot::open(&set)?;
    let expected = if_match(&headers)?;
    let (current, revision) = root.read_set()?;
    if revision != expected {
        return Err(ApiError::new(StatusCode::CONFLICT, "revision conflict"));
    }
    let mut document = object_map(current)?;
    if let Some(patch) = body.as_object() {
        merge_object(&mut document, patch.clone());
    }
    let path = root.resolve("set.json")?;
    let before = vec![history::snap(&path)];
    let revision = root.write_set(&Value::Object(document.clone()), Some(&expected))?;
    record(&app, &set, "Edit set", &[path], before);
    Ok(with_revision(Value::Object(document), &revision, StatusCode::OK))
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
    let root = SetRoot::open(&opened(&app, &headers)?)?;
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
    let root = SetRoot::open(&set)?;
    let write = app.card_writes.lock().expect("card writes");
    let (set_doc, _) = root.read_set()?;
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
        paired = Some((back_id, back));
    }
    let before = history::snaps(&paths);
    let revision = root.write_face(folder, &uuid, &Value::Object(card.clone()), None)?;
    if let Some((id, back)) = &paired {
        if let Err(err) = root.write_face(folder, id, &Value::Object(back.clone()), None) {
            let _ = root.delete_face(&uuid);
            return Err(err.into());
        }
    }
    record(&app, &set, format!("Create {name}"), &paths, before);
    drop(write);
    render_request(move || {
        paint(&app, &root, &card);
        Ok(with_revision(Value::Object(card), &revision, StatusCode::CREATED))
    }).await
}

async fn get_card(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(uuid): UrlPath<String>,
) -> Result<Response, ApiError> {
    let root = SetRoot::open(&opened(&app, &headers)?)?;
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
    let root = SetRoot::open(&set)?;
    let write = app.card_writes.lock().expect("card writes");
    let expected = if_match(&headers)?;
    let face = root.read_face(&uuid)?;
    if face.revision != expected {
        return Err(ApiError::new(StatusCode::CONFLICT, "revision conflict"));
    }
    let mut card = object_map(face.value)?;
    let link = crucible_link(&string_field(&card, "layout"));
    if let Some(patch) = body.as_object() {
        let mut patch = patch.clone();
        patch.remove("otherFaceIds");
        patch.remove("side");
        merge_card(&mut card, patch);
    }
    derive_face(&mut card)?;
    if !is_supported_frame(&card) || link != crucible_link(&string_field(&card, "layout")) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "unsupported card layout change"));
    }
    if app.config.lock().expect("config").auto_render {
        mark_render(&mut card);
    }
    let path = root.resolve(&format!("{}/{uuid}.json", face.folder))?;
    let before = vec![history::snap(&path)];
    let name = string_field(&card, "name");
    let revision = root.write_face(&face.folder, &uuid, &Value::Object(card.clone()), Some(&expected))?;
    record(&app, &set, format!("Edit {name}"), &[path], before);
    drop(write);
    render_request(move || {
        paint(&app, &root, &card);
        Ok(with_revision(Value::Object(card), &revision, StatusCode::OK))
    }).await
}

async fn delete_card(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(uuid): UrlPath<String>,
) -> Result<Json<Value>, ApiError> {
    let set = opened(&app, &headers)?;
    let root = SetRoot::open(&set)?;
    let _write = app.card_writes.lock().expect("card writes");
    let face = root.read_face(&uuid)?;
    let card = object_map(face.value.clone())?;
    let other = linked_face(&root, &card).ok().flatten();
    let mut paths = vec![root.resolve(&format!("{}/{uuid}.json", face.folder))?];
    if let Some(other) = &other {
        paths.push(root.resolve(&format!("{}/{}.json", other.folder, other.uuid))?);
    }
    let before = history::snaps(&paths);
    root.delete_face(&uuid)?;
    if let Some(other) = other {
        if let Err(err) = root.delete_face(&other.uuid) {
            let _ = root.write_face(&face.folder, &uuid, &face.value, None);
            return Err(err.into());
        }
        let _ = root.remove_rel(&format!("renders/{}.png", other.uuid));
    }
    let _ = root.remove_rel(&format!("renders/{uuid}.png"));
    record(&app, &set, format!("Delete {}", string_field(&card, "name")), &paths, before);
    Ok(Json(json!({ "uuid": uuid })))
}

async fn set_art(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    UrlPath(uuid): UrlPath<String>,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let set = opened(&app, &headers)?;
    let root = SetRoot::open(&set)?;
    let write = app.card_writes.lock().expect("card writes");
    let expected = if_match(&headers)?;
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
    let before = history::snaps(&paths);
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
    record(&app, &set, "Set illustration", &paths, before);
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
    let root = SetRoot::open(&opened(&app, &headers)?)?;
    render_request(move || saved_picture(&app, &root, &uuid)).await
}

fn saved_picture(app: &App, root: &SetRoot, uuid: &str) -> Result<Response, ApiError> {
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
    let root = SetRoot::open(&opened(&app, &headers)?)?;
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

fn picture_response(png: Vec<u8>, revision: &str) -> Response {
    ([
        (header::CONTENT_TYPE, "image/png"),
        (header::CACHE_CONTROL, "no-store"),
        (header::HeaderName::from_static("x-revision"), revision),
    ], png).into_response()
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
    let dest = required_path(&body, "dest")?;
    let report = import::import_mse_set(&source, &dest).map_err(|err| ApiError::new(StatusCode::BAD_REQUEST, err.to_string()))?;
    let dest = open_set(&app, &dest)?;
    let after = history::snapshot_tree(&dest);
    app.history.lock().expect("history").entry(dest.clone()).or_default().push(Action {
        label: "Import set".into(),
        kind: ActionKind::Tree { root: dest.clone() },
        before: Vec::new(),
        after,
    });
    Ok(Json(json!({
        "setPath": dest.display().to_string(),
        "cards": report.cards,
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
                        if child == "crucible" {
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

fn record(app: &App, set: &Path, label: impl Into<String>, paths: &[PathBuf], before: Vec<FileSnap>) {
    let after = history::snaps(paths);
    app.history.lock().expect("history").entry(set.to_path_buf()).or_default().push(Action {
        label: label.into(),
        kind: ActionKind::Files,
        before,
        after,
    });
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
            let _ = root.remove_rel(&format!("renders/{uuid}.png"));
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

fn save_png(root: &SetRoot, uuid: &str, png: &[u8]) -> Result<(), ApiError> {
    let rel = format!("renders/{uuid}.png");
    if root.read_bytes(&rel).ok().as_deref() != Some(png) {
        root.write_bytes(&rel, png)?;
    }
    Ok(())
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
    let other = linked_face(root, card)?;
    let payload = |face: &Map<String, Value>| -> Result<Value, ApiError> {
        let art = face.get("boggled").and_then(|studio| studio["artFile"].as_str())
            .filter(|rel| !rel.is_empty()).map(|rel| root.read_bytes(rel)).transpose()?;
        // Only rendering fields affect the worker cache. The worker receives local art bytes.
        let mut render_fields = Map::new();
        for key in ["name", "layout", "type", "manaCost", "rarity", "number", "setCode",
            "artist", "flavorText", "power", "toughness", "loyalty", "defense", "text", "colorIndicator", "colors"] {
            if let Some(value) = face.get(key) {
                render_fields.insert(key.to_string(), value.clone());
            }
        }
        if let Some(options) = face.get("boggled").and_then(|studio| studio.get("crucible")) {
            render_fields.insert("boggled".into(), json!({ "crucible": options }));
        }
        Ok(json!({ "face": render_fields, "art": art.map(|bytes| STANDARD.encode(bytes)) }))
    };
    let own = payload(card)?;
    let paired = other.as_ref().and_then(|other| other.value.as_object()).map(payload).transpose()?;
    let show_back = paired.is_some() && string_field(card, "side") == "b";
    let (front, back) = if show_back { (paired.expect("paired face"), Some(own)) } else { (own, paired) };
    let request = json!({ "front": front, "back": back, "linkType": crucible_link(&string_field(card, "layout")), "showBack": show_back });
    let png = app.renderer.lock()
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "render lock unavailable"))?
        .render(&request)
        .map_err(|err| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, err))?;
    let uuid = string_field(card, "uuid");
    let _write = app.card_writes.lock().expect("card writes");
    if root.read_face(&uuid)?.revision != revision {
        return Err(StoreError::Conflict.into());
    }
    if let Some(other) = other {
        if root.read_face(&other.uuid)?.revision != other.revision {
            return Err(StoreError::Conflict.into());
        }
    }
    if save {
        save_png(root, &uuid, &png)?;
    }
    Ok(png)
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
