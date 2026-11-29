use std::env;
use std::fs;
use std::io::{self, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::OnceLock;

use base64::{engine::general_purpose::STANDARD, Engine};
use domain::content_hash;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use store::{SetRoot, StoreError};

pub const RENDER_CACHE_DIR: &str = ".boggled/render-cache";

#[derive(Default)]
pub struct Renderer {
    worker: Option<Worker>,
    namespace: OnceLock<String>,
    #[cfg(test)]
    pub requests: usize,
}

impl Renderer {
    pub fn namespace(&self) -> &str {
        self.namespace.get_or_init(renderer_namespace)
    }

    pub fn start(&mut self) -> io::Result<()> {
        if self.worker.is_none() {
            self.worker = Some(Worker::start()?);
        }
        Ok(())
    }

    pub fn render(&mut self, request: &Value) -> Result<Vec<u8>, String> {
        #[cfg(test)]
        {
            self.requests += 1;
        }
        self.start()
            .map_err(|err| format!("Could not start Crucible: {err}"))?;
        match self
            .worker
            .as_mut()
            .expect("started worker")
            .render(request)
        {
            Ok(render) => render,
            Err(err) => {
                self.worker = None;
                Err(format!("Crucible worker disconnected: {err}"))
            }
        }
    }
}

fn renderer_namespace() -> String {
    // Bump the version when the render inputs or bundled assets change in a way
    // that isn't reflected in these files.
    let mut inputs = vec!["1".into(), env::consts::OS.into(), env::consts::ARCH.into()];
    if let Some(script) = worker_script() {
        if let Some(dir) = script.parent() {
            let mut files = vec![
                script.clone(),
                dir.join("text-format.mjs"),
                dir.join("package-lock.json"),
            ];
            if let Ok(patches) = fs::read_dir(dir.join("patches")) {
                let mut patches: Vec<_> = patches.flatten().map(|entry| entry.path()).collect();
                patches.sort();
                files.extend(patches);
            }
            inputs.extend(
                files
                    .iter()
                    .filter_map(|path| fs::read(path).ok().map(|bytes| content_hash(&bytes))),
            );
        }
    }
    content_hash(inputs.join("\n").as_bytes())
}

pub struct RenderFace<'a> {
    fields: Map<String, Value>,
    art: Option<(&'a str, Vec<u8>)>,
}

impl<'a> RenderFace<'a> {
    pub fn read(root: &SetRoot, face: &'a Map<String, Value>) -> Result<Self, StoreError> {
        let studio = face.get("boggled").and_then(Value::as_object);
        let art = studio
            .and_then(|studio| studio.get("artFile"))
            .and_then(Value::as_str)
            .filter(|path| !path.is_empty())
            .map(|path| root.read_bytes(path).map(|bytes| (path, bytes)))
            .transpose()?;
        let mut fields = pick(
            face,
            &[
                "name",
                "layout",
                "type",
                "manaCost",
                "rarity",
                "number",
                "setCode",
                "artist",
                "flavorText",
                "power",
                "toughness",
                "loyalty",
                "defense",
                "text",
            ],
        );
        // The editor can supply empty strings for optional boxes that were
        // previously absent. Crucible treats both as empty.
        for key in ["loyalty", "defense"] {
            if fields
                .get(key)
                .is_some_and(|value| value.is_null() || value.as_str() == Some(""))
            {
                fields.remove(key);
            }
        }
        let token = matches!(
            face.get("layout").and_then(Value::as_str),
            Some("token" | "double_faced_token")
        ) || face
            .get("type")
            .and_then(Value::as_str)
            .is_some_and(|line| {
                line.split(['—', '–'])
                    .next()
                    .unwrap_or_default()
                    .split_whitespace()
                    .take_while(|word| *word != "-")
                    .any(|word| word.eq_ignore_ascii_case("token"))
            });
        let indicator = if token && face.get("colors").is_some_and(Value::is_array) {
            "colors"
        } else {
            "colorIndicator"
        };
        if let Some(value) = face.get(indicator).filter(|value| {
            !(value.is_null()
                || value.as_str() == Some("")
                || value.as_array().is_some_and(Vec::is_empty))
        }) {
            fields.insert(indicator.into(), value.clone());
        }
        if let Some(options) = studio
            .and_then(|studio| studio.get("crucible"))
            .and_then(Value::as_object)
        {
            let mut render_options = pick(options, &["template", "frameEffect"]);
            render_options.retain(|key, value| {
                !value.is_null() && (key != "template" || value.as_str() != Some(""))
            });
            if let Some(styles) = options
                .get("textStyles")
                .and_then(Value::as_array)
                .filter(|list| !list.is_empty())
            {
                render_options.insert(
                    "textStyles".into(),
                    Value::Array(
                        styles
                            .iter()
                            .map(|style| project_object(style, &["field", "text", "markup"]))
                            .collect(),
                    ),
                );
            }
            if let Some(abilities) = options
                .get("structuredAbilities")
                .filter(|value| value.is_object())
                .filter(|_| options.get("oracleText") == face.get("text"))
            {
                render_options.extend(pick(options, &["oracleText", "unstructuredText"]));
                render_options.insert(
                    "structuredAbilities".into(),
                    structured_abilities(abilities),
                );
            }
            if !render_options.is_empty() {
                fields.insert("boggled".into(), json!({ "crucible": render_options }));
            }
        }
        Ok(Self { fields, art })
    }

    pub fn inputs(&self) -> Value {
        json!({
            "face": self.fields,
            "art": self.art.as_ref().map(|(_, bytes)| content_hash(bytes)),
        })
    }

    pub fn request(&self) -> Value {
        json!({
            "face": self.fields,
            "art": self.art.as_ref().map(|(_, bytes)| STANDARD.encode(bytes)),
        })
    }

    pub fn check_art(&self, root: &SetRoot) -> Result<(), StoreError> {
        if let Some((path, bytes)) = &self.art {
            if root.read_bytes(path)? != *bytes {
                return Err(StoreError::Conflict);
            }
        }
        Ok(())
    }
}

fn pick(object: &Map<String, Value>, keys: &[&str]) -> Map<String, Value> {
    keys.iter()
        .filter_map(|key| Some((key.to_string(), object.get(*key)?.clone())))
        .collect()
}

fn project_object(value: &Value, keys: &[&str]) -> Value {
    value
        .as_object()
        .map(|object| Value::Object(pick(object, keys)))
        .unwrap_or_else(|| value.clone())
}

fn structured_abilities(abilities: &Value) -> Value {
    let object = abilities.as_object().expect("structured abilities object");
    let mut projected = pick(object, &["kind"]);
    let (key, fields): (&str, &[&str]) = match abilities["kind"].as_str() {
        Some("planeswalker") => ("loyaltyAbilities", &["cost", "text"]),
        Some("saga") => ("chapters", &["chapterNumbers", "text"]),
        Some("class") => ("classLevels", &["level", "cost", "text"]),
        Some("leveler") => (
            "creatureLevels",
            &["level", "power", "toughness", "rulesText"],
        ),
        Some("case") => ("caseConditions", &["toSolve", "solved"]),
        Some("prototype") => ("prototype", &["manaCost", "power", "toughness"]),
        Some("mutate") => ("mutateCost", &[]),
        _ => return Value::Object(projected),
    };
    if let Some(value) = object.get(key) {
        let value = if let Some(items) = value.as_array() {
            Value::Array(
                items
                    .iter()
                    .map(|item| project_object(item, fields))
                    .collect(),
            )
        } else {
            project_object(value, fields)
        };
        projected.insert(key.into(), value);
    }
    Value::Object(projected)
}

#[derive(Serialize, Deserialize)]
struct CachedPng {
    inputs: String,
    output: String,
}

fn cache_path(uuid: &str) -> String {
    format!("{RENDER_CACHE_DIR}/{uuid}.json")
}

pub fn cached_png(root: &SetRoot, uuid: &str, key: &str) -> Option<Vec<u8>> {
    let stamp: CachedPng =
        serde_json::from_slice(&root.read_bytes(&cache_path(uuid)).ok()?).ok()?;
    if stamp.inputs != key {
        return None;
    }
    let png = root.read_bytes(&format!("renders/{uuid}.png")).ok()?;
    (stamp.output == content_hash(&png)).then_some(png)
}

pub fn save_png(root: &SetRoot, uuid: &str, key: String, png: &[u8]) -> Result<(), StoreError> {
    let rel = format!("renders/{uuid}.png");
    if root.read_bytes(&rel).ok().as_deref() != Some(png) {
        root.write_bytes(&rel, png)?;
    }
    // Publish the stamp last. Its output hash also detects an interrupted write
    // or a PNG changed independently of the card.
    let stamp = CachedPng {
        inputs: key,
        output: content_hash(png),
    };
    let bytes = serde_json::to_vec(&stamp).expect("serializable cache stamp");
    let _ = root.write_bytes(&cache_path(uuid), &bytes);
    Ok(())
}

pub fn remove_png(root: &SetRoot, uuid: &str) {
    let _ = root.remove_rel(&format!("renders/{uuid}.png"));
    let _ = root.remove_rel(&cache_path(uuid));
}

struct Worker {
    process: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Worker {
    fn start() -> io::Result<Self> {
        let script = worker_script().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                "render-worker.mjs was not found. Set BOGGLED_RENDER_WORKER",
            )
        })?;
        let mut command =
            Command::new(env::var_os("BOGGLED_NODE").unwrap_or_else(|| "node".into()));
        command
            .arg(script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut process = command.spawn()?;
        let input = process.stdin.take().expect("piped stdin");
        let output = BufReader::new(process.stdout.take().expect("piped stdout"));
        Ok(Self {
            process,
            input,
            output,
        })
    }

    fn render(&mut self, request: &Value) -> io::Result<Result<Vec<u8>, String>> {
        serde_json::to_writer(&mut self.input, request)?;
        self.input.write_all(b"\n")?;
        self.input.flush()?;
        let mut header = [0; 5];
        self.output.read_exact(&mut header)?;
        let len = u32::from_be_bytes(header[..4].try_into().expect("length field")) as usize;
        if len > 32 * 1024 * 1024 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "oversized render reply",
            ));
        }
        let mut bytes = vec![0; len];
        self.output.read_exact(&mut bytes)?;
        Ok(if header[4] == 0 {
            Ok(bytes)
        } else {
            Err(String::from_utf8_lossy(&bytes).into_owned())
        })
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

fn worker_script() -> Option<PathBuf> {
    if let Some(path) = env::var_os("BOGGLED_RENDER_WORKER") {
        return Some(path.into());
    }
    let exe = env::current_exe().ok();
    let cwd = env::current_dir().ok();
    for base in exe
        .iter()
        .filter_map(|path| path.parent())
        .chain(cwd.iter().map(PathBuf::as_path))
    {
        for dir in base.ancestors() {
            for relative in ["render-worker.mjs", "web/render-worker.mjs"] {
                let candidate = dir.join(relative);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}
