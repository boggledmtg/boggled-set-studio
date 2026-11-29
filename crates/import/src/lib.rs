//! Read one Magic Set Editor `.mse-set` package and write a normal set folder.

use std::collections::HashMap;
use std::fs;
use std::io::{Cursor, Read};
use std::path::Path;

use domain::{
    derive_face, new_keyword, next_collector_number, object_map, parse_mana, SCHEMA_VERSION,
};
mod package;
use package::{Document, Node};
use serde_json::{json, Map, Value};
use store::SetRoot;
use thiserror::Error;
use uuid::Uuid;
use zip::ZipArchive;

const DEFAULT_STYLESHEET: &str = "magic-m15-altered.mse-style";

#[derive(Debug, Error)]
pub enum ImportError {
    #[error("{0}")]
    Message(String),
    #[error(transparent)]
    Store(#[from] store::StoreError),
    #[error(transparent)]
    Document(#[from] domain::DocumentError),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportReport {
    pub cards: usize,
    pub tokens: usize,
    pub keywords: usize,
    pub warnings: Vec<String>,
}

pub fn import_mse_set(source: &Path, dest: &Path) -> Result<ImportReport, ImportError> {
    if !source.is_file() {
        return Err(ImportError::Message(format!(
            "mse-set {} was not found",
            source.display()
        )));
    }
    let bytes = fs::read(source).map_err(|err| ImportError::Message(err.to_string()))?;
    import_mse_bytes(&bytes, source, dest)
}

pub fn import_mse_bytes(bytes: &[u8], source: &Path, dest: &Path) -> Result<ImportReport, ImportError> {
    let cursor = Cursor::new(bytes);
    let mut archive = ZipArchive::new(cursor).map_err(|_| {
        ImportError::Message(format!("{} is not an mse-set package", source.display()))
    })?;
    let mut set_text = None;
    let mut files = HashMap::new();
    for index in 0..archive.len() {
        let mut file = archive
            .by_index(index)
            .map_err(|err| ImportError::Message(err.to_string()))?;
        if file.is_dir() {
            continue;
        }
        let name = file.name().replace('\\', "/");
        let mut body = Vec::new();
        file.read_to_end(&mut body)
            .map_err(|err| ImportError::Message(err.to_string()))?;
        if name == "set" || name.ends_with("/set") {
            set_text = Some(String::from_utf8_lossy(&body).into_owned());
        }
        if let Some(base) = name.rsplit('/').next() {
            files.entry(base.to_string()).or_insert(body);
        }
    }
    let Some(set_text) = set_text else {
        return Err(ImportError::Message(format!(
            "{} is not an mse-set package",
            source.display()
        )));
    };
    let mut doc =
        Document::parse(set_text.trim_start_matches('\u{feff}')).map_err(ImportError::Message)?;
    normalize_keys(&mut doc.fields);
    if doc.scalar("mse version").is_none()
        || !doc.scalar("game").is_some_and(|game| game.eq_ignore_ascii_case("magic"))
    {
        return Err(ImportError::Message("expected a Magic Set Editor set for Magic".into()));
    }
    let info = doc.first("set info");
    let name = info
        .map(|node| editable_field(node, &["title", "set name", "name"]))
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| "Imported Set".into());
    let code = info
        .and_then(|node| first_scalar(node, &["set code", "code"]))
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| "SET".into());
    let brief = info
        .map(|node| editable_field(node, &["description", "notes"]))
        .unwrap_or_default();
    let default_style = doc
        .scalar("stylesheet")
        .unwrap_or(DEFAULT_STYLESHEET)
        .to_string();

    let root = SetRoot::init(dest, &name, &code)?;
    {
        let (mut set, _) = root.read_set()?;
        if let Some(studio) = set
            .get_mut("boggled")
            .and_then(|value| value.as_object_mut())
        {
            studio.insert("designBrief".into(), json!(brief));
            if let Some(info) = info {
                let mut fields = mse_map(info);
                for key in [
                    "title",
                    "set name",
                    "name",
                    "code",
                    "set code",
                    "description",
                    "notes",
                ] {
                    fields.remove(key);
                }
                if !fields.is_empty() {
                    studio.insert("mseFields".into(), fields.into());
                }
            }
            if let Some(styling) = doc.first("styling") {
                studio.insert("styling".into(), mse_map(styling).into());
            }
        }
        root.write_set(&set, None)?;
    }

    let mut warnings = Vec::new();
    let mut keywords = 0;
    for keyword in doc.all("keyword") {
        let keyword_name = editable_field(keyword, &["keyword", "name"]);
        if keyword_name.is_empty() {
            warnings.push("a keyword is missing a name".into());
            continue;
        }
        let id = slug(&keyword_name);
        let reminder = editable_field(keyword, &["reminder", "reminder text"]);
        let rules = editable_field(keyword, &["rules", "rule text"]);
        let value = new_keyword(&id, &keyword_name, &reminder, &rules);
        root.write_keyword(&id, &value, None)?;
        keywords += 1;
    }

    let mut card_numbers = Vec::new();
    let mut token_numbers = Vec::new();
    let mut cards = 0;
    let mut tokens = 0;
    for (index, card) in doc.all("card").into_iter().enumerate() {
        let front = FaceFields { card, suffix: "" };
        let back = FaceFields { card, suffix: " 2" };
        let card_name = front.get("name");
        let label = if card_name.is_empty() {
            format!("card {}", index + 1)
        } else {
            card_name.clone()
        };
        if card_name.is_empty() {
            warnings.push(format!("{label} is missing a name"));
        }
        if front.type_line().is_empty() {
            warnings.push(format!("{label} is missing a type line"));
        }
        let stylesheet =
            first_scalar(card, &["stylesheet"]).unwrap_or_else(|| default_style.clone());
        let stylesheet = if stylesheet == "m15-altered" {
            DEFAULT_STYLESHEET.to_owned()
        } else {
            stylesheet
        };
        let folder = if is_token(card, &stylesheet) {
            "tokens"
        } else {
            "cards"
        };
        let number = editable_field(
            card,
            &[
                "custom card number",
                "collector number",
                "card number",
                "number",
            ],
        );
        let automatic_number = number.is_empty();
        let number = if number.is_empty() {
            let existing = if folder == "tokens" {
                &token_numbers
            } else {
                &card_numbers
            };
            next_collector_number(existing)
        } else {
            number
        };
        if folder == "tokens" {
            token_numbers.push(number.clone());
        } else {
            card_numbers.push(number.clone());
        }

        let back_name = back.get("name");
        let link = (!back_name.is_empty())
            .then(|| linked_layout(&stylesheet))
            .flatten();
        let front_id = Uuid::new_v4().to_string();
        let back_id = link.map(|_| Uuid::new_v4().to_string());

        let notes = editable_field(card, &["notes"]);
        let mut mse_fields = Map::new();
        if let Node::Map(fields) = card {
            for (key, node) in fields {
                if known_card_field(key) {
                    continue;
                }
                if key == "styling" || key == "styling data" {
                    continue;
                }
                if let Node::Scalar(value) = node {
                    mse_fields.insert(key.clone(), json!(value));
                }
            }
        }
        let mut styling = Map::new();
        if let Some(Node::Map(fields)) = card
            .map_first("styling data")
            .or_else(|| card.map_first("styling"))
        {
            for (key, node) in fields {
                if let Node::Scalar(value) = node {
                    styling.insert(key.clone(), json!(value));
                }
            }
        }
        let mut studio = Map::new();
        studio.insert("schemaVersion".into(), json!(SCHEMA_VERSION));
        studio.insert("lore".into(), json!(""));
        studio.insert("artDirection".into(), json!(""));
        studio.insert("artPrompt".into(), json!(""));
        studio.insert("designNotes".into(), json!(notes));
        studio.insert(
            "stylesheet".into(),
            json!(if stylesheet.is_empty() {
                default_style.clone()
            } else {
                stylesheet.clone()
            }),
        );
        studio.insert("styling".into(), Value::Object(styling));
        studio.insert("mseFields".into(), Value::Object(mse_fields));
        studio.insert(
            "import".into(),
            json!({
                "format": "mse-set",
                "sourceName": label,
                "automaticNumber": automatic_number.then_some(&number),
                "warnings": [],
            }),
        );

        let faces = [
            (front, &front_id, back_id.as_ref(), "a", card_name),
            (
                back,
                back_id.as_ref().unwrap_or(&front_id),
                Some(&front_id),
                "b",
                back_name,
            ),
        ];
        for (fields, uuid, other, side, name) in
            faces.into_iter().take(if link.is_some() { 2 } else { 1 })
        {
            let type_line = fields.type_line();
            let fallback_rarity = editable_field(card, &["rarity"]);
            let rarity = fields.get("rarity");
            let mut studio = studio.clone();
            let mut text_styles = Vec::new();
            let rules = fields.text(&["rule text", "rules text", "text"], &mut text_styles);
            let flavor = fields.text(&["flavor text", "flavor"], &mut text_styles);
            let (layout, rules, crucible) =
                special_rules(&fields, &type_line, rules, &mut text_styles);
            let loyalty = fields.get("loyalty");
            let mut face = object_map(json!({
                "uuid": uuid,
                "name": name,
                "layout": if folder == "tokens" { if link.is_some() { "double_faced_token" } else { "token" } } else { link.unwrap_or(layout) },
                "setCode": code.to_ascii_uppercase(),
                "number": number,
                "manaCost": fields.first(&["casting cost", "mana cost"]),
                "type": type_line,
                "text": rules,
                "flavorText": flavor,
                "power": fields.get("power"),
                "toughness": fields.get("toughness"),
                "rarity": if rarity.is_empty() { fallback_rarity } else { rarity },
                "artist": fields.first(&["illustrator", "artist", "illustrator name"]),
                "side": side,
                "keywords": [],
                "identifiers": {},
            }))?;
            if !loyalty.is_empty() {
                face.insert("loyalty".into(), json!(loyalty));
            }
            if folder == "tokens" {
                let colors = fields.first(&["card color", "color", "color indicator", "indicator"]);
                if !colors.is_empty() {
                    face.insert("colors".into(), json!(indicator_colors(&colors)));
                }
            }
            if let Some(other) = other {
                face.insert("otherFaceIds".into(), json!([other]));
                let indicator = fields.first(&["color indicator", "indicator"]);
                let colors = indicator_colors(&indicator);
                if !colors.is_empty() {
                    face.insert("colorIndicator".into(), json!(colors));
                }
            }
            let mut crucible = crucible;
            if !text_styles.is_empty() {
                crucible.insert("textStyles".into(), json!(text_styles));
            }
            if !crucible.is_empty() {
                studio.insert("crucible".into(), json!(crucible));
            }
            if let Some(image_name) =
                fields.raw(&["image", "card image", "illustration", "mainframe image"])
            {
                if let Some(bytes) =
                    files.get(image_name.rsplit(['/', '\\']).next().unwrap_or(&image_name))
                {
                    let ext = extension_of(&image_name);
                    let rel = format!("art/{uuid}.{ext}");
                    root.write_bytes(&rel, bytes)?;
                    studio.insert("artFile".into(), json!(rel));
                } else {
                    warnings.push(format!(
                        "{name} illustration {image_name} was not in the package"
                    ));
                }
            }
            face.insert("boggled".into(), Value::Object(studio));
            derive_face(&mut face)?;
            root.write_face(folder, uuid, &Value::Object(face), None)?;
            if folder == "tokens" {
                tokens += 1;
            } else {
                cards += 1;
            }
        }
    }

    Ok(ImportReport {
        cards,
        tokens,
        keywords,
        warnings,
    })
}

fn first_scalar(node: &Node, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(value) = node.scalar(key) {
            return Some(value.to_string());
        }
        if let Some(Node::Script(value)) = node.map_first(key) {
            return Some(value.clone());
        }
    }
    None
}

fn normalize_keys(fields: &mut [(String, Node)]) {
    for (key, value) in fields {
        *key = key.replace('_', " ");
        if let Node::Map(children) = value {
            normalize_keys(children);
        }
    }
}

fn mse_map(node: &Node) -> Map<String, Value> {
    let Node::Map(children) = node else {
        return Map::new();
    };
    children
        .iter()
        .map(|(key, value)| {
            let json = match value {
                Node::Map(_) => Value::Object(mse_map(value)),
                Node::Script(text) | Node::Scalar(text) => Value::String(text.clone()),
            };
            (key.clone(), json)
        })
        .collect()
}

fn editable_field(node: &Node, keys: &[&str]) -> String {
    editable_text(&first_scalar(node, keys).unwrap_or_default())
}

fn editable_text(source: &str) -> String {
    convert_mse(source, false)
}

fn record_styles(source: &str, styles: &mut Vec<Value>) -> String {
    let text = editable_text(source);
    let markup = convert_mse(source, true);
    if markup != text && !text.is_empty() {
        styles.push(json!({ "text": text, "markup": markup }));
    }
    text
}

fn convert_mse(mut remaining: &str, keep_styles: bool) -> String {
    let mut text = String::with_capacity(remaining.len());
    while let Some(start) = remaining.find('<') {
        text.push_str(&remaining[..start]);
        remaining = &remaining[start..];
        let Some(end) = remaining.find(['>', '\n']) else {
            break;
        };
        if remaining.as_bytes()[end] != b'>' || remaining[1..end].contains('<') {
            text.push('<');
            remaining = &remaining[1..];
            continue;
        }

        let tag = &remaining[1..end];
        let name = tag
            .trim_start_matches('/')
            .split(':')
            .next()
            .unwrap_or_default();
        let inline_style = match name {
            "b" | "b-auto" => Some("strong"),
            "i" | "i-auto" => Some("em"),
            _ => None,
        };
        let known = inline_style.is_some()
            || matches!(
                name,
                "u" | "i-flavor"
                    | "soft"
                    | "nospellcheck"
                    | "key"
                    | "margin"
                    | "li"
                    | "bullet"
                    | "sym"
                    | "sym-auto"
            )
            || ["word-list-", "atom-", "kw-", "param-", "error-"]
                .iter()
                .any(|prefix| name.starts_with(prefix));
        if let Some(style) = inline_style.filter(|_| keep_styles) {
            text.push('<');
            if tag.starts_with('/') {
                text.push('/');
            }
            text.push_str(style);
            text.push('>');
        } else if !known {
            text.push_str(&remaining[..=end]);
        }
        remaining = &remaining[end + 1..];

        if matches!(tag, "sym" | "sym-auto") {
            let closing = if tag == "sym" {
                "</sym>"
            } else {
                "</sym-auto>"
            };
            if let Some((body, rest)) = remaining.split_once(closing) {
                if !body.contains(['<', '\n']) {
                    text.push_str(&parse_mana(body).canonical);
                    remaining = rest;
                }
            }
        }
    }
    text.push_str(remaining);
    text.trim().to_owned()
}

struct FaceFields<'a> {
    card: &'a Node,
    suffix: &'static str,
}

impl FaceFields<'_> {
    fn raw(&self, keys: &[&str]) -> Option<String> {
        keys.iter().find_map(|key| {
            first_scalar(self.card, &[&format!("{key}{}", self.suffix)])
                .filter(|value| !value.trim().is_empty())
        })
    }

    fn first(&self, keys: &[&str]) -> String {
        editable_text(&self.raw(keys).unwrap_or_default())
    }

    fn get(&self, key: &str) -> String {
        self.first(&[key])
    }

    fn text(&self, keys: &[&str], styles: &mut Vec<Value>) -> String {
        record_styles(&self.raw(keys).unwrap_or_default(), styles)
    }

    fn type_line(&self) -> String {
        let line = self.get("type");
        if !line.is_empty() {
            return line;
        }
        let front = [self.get("super type"), self.get("card type")]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        let subtype = self.get("sub type");
        match (front.is_empty(), subtype.is_empty()) {
            (true, _) => subtype,
            (_, true) => front,
            _ => format!("{front} — {subtype}"),
        }
    }
}

fn linked_layout(stylesheet: &str) -> Option<&'static str> {
    let style = stylesheet.to_ascii_lowercase();
    if style.contains("mdfc") || style.contains("modal") {
        Some("modal_dfc")
    } else if ["dfc", "doublefaced", "double-faced", "transform"]
        .iter()
        .any(|name| style.contains(name))
    {
        Some("transform")
    } else {
        None
    }
}

fn indicator_colors(indicator: &str) -> Vec<&'static str> {
    indicator
        .split(|c: char| !c.is_ascii_alphabetic())
        .filter_map(|color| {
            Some(match color.to_ascii_lowercase().as_str() {
                "w" | "white" => "W",
                "u" | "blue" => "U",
                "b" | "black" => "B",
                "r" | "red" => "R",
                "g" | "green" => "G",
                _ => return None,
            })
        })
        .collect()
}

const CHAPTERS: [&str; 6] = ["I", "II", "III", "IV", "V", "VI"];

fn special_rules(
    fields: &FaceFields<'_>,
    type_line: &str,
    mut rules: String,
    styles: &mut Vec<Value>,
) -> (&'static str, String, Map<String, Value>) {
    let types = type_line
        .split(|c: char| !c.is_alphabetic())
        .collect::<Vec<_>>();
    let mut crucible = Map::new();
    let mut oracle = Vec::new();
    let (layout, structured) = if types.contains(&"Planeswalker") {
        let mut abilities = Vec::new();
        for i in 1..=6 {
            let text = fields.text(&[&format!("level {i} text")], styles);
            if text.is_empty() {
                continue;
            }
            let cost = fields.get(&format!("loyalty cost {i}"));
            oracle.push(if cost.is_empty() {
                text.clone()
            } else {
                format!("{cost}: {text}")
            });
            abilities.push(json!({ "cost": cost, "text": text }));
        }
        if abilities.is_empty() {
            return ("normal", rules, crucible);
        }
        let count = abilities.len() + rules.lines().filter(|line| !line.trim().is_empty()).count();
        crucible.insert(
            "template".into(),
            json!(if count >= 4 {
                "planeswalker_tall"
            } else {
                "planeswalker"
            }),
        );
        (
            "normal",
            json!({ "kind": "planeswalker", "loyaltyAbilities": abilities }),
        )
    } else if types.contains(&"Saga") {
        let special = fields.raw(&["special text"]).unwrap_or_default();
        if rules.is_empty() {
            if let Some(reminder) = special
                .lines()
                .next()
                .filter(|line| editable_text(line).starts_with('('))
            {
                rules = record_styles(reminder, styles);
            }
        }
        let source_chapters = special
            .lines()
            .filter_map(|line| {
                let (label, body) = line.split_once(" — ")?;
                let numbers = editable_text(label)
                    .split(',')
                    .map(|chapter| {
                        CHAPTERS
                            .iter()
                            .position(|number| number == &chapter.trim())
                            .map(|index| index + 1)
                    })
                    .collect::<Option<Vec<_>>>()?;
                Some((numbers, body))
            })
            .collect::<Vec<_>>();
        let mut chapters = Vec::new();
        let styling = fields
            .card
            .map_first("styling data")
            .or_else(|| fields.card.map_first("styling"));
        let slots = match styling.and_then(|styling| styling.scalar("chapter textboxes")) {
            Some("one") => 1,
            Some("two") => 2,
            Some("three") => 3,
            Some("four") => 4,
            _ => CHAPTERS.len(),
        };
        for i in 1..=slots {
            let source = source_chapters.get(i - 1);
            let text = fields.raw(&[&format!("level {i} text")]);
            let Some(text) = text.as_deref().or_else(|| source.map(|(_, body)| *body)) else {
                continue;
            };
            let text = record_styles(text, styles);
            let numbers = source
                .map(|(numbers, _)| numbers.clone())
                .unwrap_or_else(|| {
                    if slots == 2 {
                        if i == 1 {
                            vec![1, 2]
                        } else {
                            vec![3]
                        }
                    } else {
                        vec![i]
                    }
                });
            let label = numbers
                .iter()
                .map(|number| CHAPTERS[number - 1])
                .collect::<Vec<_>>()
                .join(", ");
            oracle.push(format!("{label} — {text}"));
            chapters.push(json!({ "chapterNumbers": numbers, "text": text }));
        }
        if chapters.is_empty() {
            return ("saga", rules, crucible);
        }
        ("saga", json!({ "kind": "saga", "chapters": chapters }))
    } else {
        return ("normal", rules, crucible);
    };
    if !rules.is_empty() {
        oracle.insert(0, rules.clone());
    }
    let oracle = oracle.join("\n");
    crucible.insert("structuredAbilities".into(), structured);
    crucible.insert("unstructuredText".into(), json!(rules));
    crucible.insert("oracleText".into(), json!(oracle));
    (layout, oracle, crucible)
}

fn is_token(card: &Node, stylesheet: &str) -> bool {
    if stylesheet.to_ascii_lowercase().contains("token") {
        return true;
    }
    if editable_field(card, &["super type", "type"])
        .to_ascii_lowercase()
        .split_whitespace()
        .any(|word| word == "token")
    {
        return true;
    }
    matches!(
        card.scalar("token")
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "yes" | "true"
    )
}

fn known_card_field(key: &str) -> bool {
    matches!(
        key,
        "name"
            | "casting cost"
            | "mana cost"
            | "type"
            | "super type"
            | "sub type"
            | "card type"
            | "rule text"
            | "rules text"
            | "text"
            | "flavor text"
            | "flavor"
            | "power"
            | "toughness"
            | "rarity"
            | "illustrator"
            | "artist"
            | "illustrator name"
            | "card number"
            | "custom card number"
            | "collector number"
            | "has styling"
            | "number"
            | "notes"
            | "stylesheet"
            | "image"
            | "card image"
            | "illustration"
            | "styling"
            | "token"
    )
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

fn extension_of(name: &str) -> String {
    let ext = Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif") {
        ext
    } else {
        "png".into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn package() -> (std::path::PathBuf, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "boggled-import-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let mse = dir.join("sample.mse-set");
        let cursor = Cursor::new(Vec::new());
        let mut zip = ZipWriter::new(cursor);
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
\tdescription: Gears and birds
keyword:
\tkeyword: Flying
\treminder: Can't be blocked except by fliers.
card:
\tname: Brass Owl
\tcasting cost: 2U
\tsuper_type: <word-list-type-en>Artifact Creature</word-list-type-en>\n\tsub_type: <word-list-race-en>Bird</word-list-race-en><soft><atom-sep> </atom-sep></soft><word-list-class-en></word-list-class-en>
\trule text:\n\t\t<kw-a><nospellcheck><key>Flying</key></nospellcheck></kw-a>\n\t\t<sym-auto>T</sym-auto>: Add <sym>2UU</sym>. <i-auto>(Reminder text.)</i-auto> <i>Look out</i> for <error-spelling:en_US:/magic.mse-game/dictionary/magic-words>Shachihoko</error-spelling:en_US:/magic.mse-game/dictionary/magic-words>.
\tflavor text: <i-flavor>It <b>hoots</b>.</i-flavor>
\tpower: 1
\ttoughness: 3
\trarity: uncommon
\tillustrator: Ada
\timage: owl.png
\tnotes: watch the gears
\tcustom flag: kept
\tstyling:
\t\tpromo: no
card:
\tname: Helper
\tcard_color: blue, red, artifact, horizontal
\tsuper type: Token
\tsub type: Bird
\tpower: 1
\ttoughness: 1
\tstylesheet: magic-token.mse-style
card:
\tname: Zap
\tcasting cost: R
\trule text: Zap something.
\tstylesheet: magic-m15-altered.mse-style
card:
\tname: Waterfront Ruin
\tname_2: Echoing Belltower
\tstylesheet: m15-mainframe-dfc
\tsuper_type: Land
\tsuper_type_2: Land
\tsub_type_2: Building
\trule_text_2: <sym-auto>T</sym-auto>: Add <sym-auto>UU</sym-auto>.
card:
\tname: Angelwalker
\tstylesheet: m15-mainframe-planeswalker
\tsuper_type: Legendary Planeswalker
\tloyalty: 3
\tloyalty_cost_2: 0
\tloyalty_cost_3: -X
\tlevel_1_text: Static ability.
\tlevel_2_text: Draw a card.
\tlevel_3_text: <i>Return a card.</i>
card:
\tname: Vampwalker Plot
\tstylesheet: m15-saga
\tsuper_type: Enchantment
\tsub_type: Saga
\tstyling_data:
\t\tchapter_textboxes: two
\tlevel_1_text: Embrace.
\tlevel_2_text: Untap all Vampires.
\tlevel_3_text: This field is hidden.
\tspecial_text:
\t\tI, II \xE2\x80\x94 Embrace.
\t\tIII \xE2\x80\x94 Untap all Vampires.
",
        )
        .unwrap();
        zip.start_file("owl.png", opts).unwrap();
        zip.write_all(&[137, 80, 78, 71, 1, 2, 3]).unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        fs::write(&mse, bytes).unwrap();
        (mse, dir.join("Steam"))
    }

    #[test]
    fn an_mse_set_becomes_a_set_folder() {
        let (source, dest) = package();
        let report = import_mse_set(&source, &dest).unwrap();
        assert_eq!(report.cards, 6);
        assert_eq!(report.tokens, 1);
        assert_eq!(report.keywords, 1);
        assert!(report
            .warnings
            .iter()
            .any(|warning| warning.contains("Zap") && warning.contains("type")));
        let root = SetRoot::open(&dest).unwrap();
        let (set, _) = root.read_set().unwrap();
        assert_eq!(set["code"], json!("STM"));
        assert_eq!(set["boggled"]["designBrief"], json!("Gears and birds"));
        let faces = root.list_faces().unwrap();
        let owl = faces
            .iter()
            .find(|face| face.value["name"] == json!("Brass Owl"))
            .unwrap();
        assert_eq!(owl.folder, "cards");
        assert_eq!(owl.value["manaCost"], json!("{2}{U}"));
        assert_eq!(owl.value["types"], json!(["Artifact", "Creature"]));
        assert_eq!(owl.value["subtypes"], json!(["Bird"]));
        assert_eq!(
            owl.value["text"],
            json!("Flying\n{T}: Add {2}{U}{U}. (Reminder text.) Look out for Shachihoko.")
        );
        assert_eq!(owl.value["flavorText"], json!("It hoots."));
        assert_eq!(
            owl.value["boggled"]["designNotes"],
            json!("watch the gears")
        );
        assert_eq!(
            owl.value["boggled"]["mseFields"]["custom flag"],
            json!("kept")
        );
        assert_eq!(owl.value["boggled"]["styling"]["promo"], json!("no"));
        assert_eq!(owl.value["boggled"]["import"]["format"], json!("mse-set"));
        let art = owl.value["boggled"]["artFile"].as_str().unwrap();
        assert_eq!(
            root.read_bytes(art).unwrap(),
            vec![137, 80, 78, 71, 1, 2, 3]
        );
        assert!(faces
            .iter()
            .any(|face| face.folder == "tokens" && face.value["name"] == json!("Helper")));
        let token = faces.iter().find(|face| face.folder == "tokens").unwrap();
        assert_eq!(token.value["layout"], "token");
        assert_eq!(token.value["colors"], json!(["U", "R"]));
        let styles = owl.value["boggled"]["crucible"]["textStyles"]
            .as_array()
            .unwrap();
        assert!(styles
            .iter()
            .any(|style| style["markup"] == "It <strong>hoots</strong>."));
        assert!(styles.iter().any(|style| style["markup"]
            .as_str()
            .unwrap()
            .contains("<em>Look out</em>")));
        let by_name = |name: &str| {
            &faces
                .iter()
                .find(|face| face.value["name"] == name)
                .unwrap()
                .value
        };
        let walker = by_name("Angelwalker");
        assert_eq!(walker["loyalty"], "3");
        assert_eq!(
            walker["text"],
            "Static ability.\n0: Draw a card.\n-X: Return a card."
        );
        assert_eq!(
            walker["boggled"]["crucible"]["structuredAbilities"]["loyaltyAbilities"][2]["cost"],
            "-X"
        );
        let saga = by_name("Vampwalker Plot");
        assert_eq!(saga["layout"], "saga");
        assert_eq!(saga["text"], "I, II — Embrace.\nIII — Untap all Vampires.");
        assert_eq!(
            saga["boggled"]["crucible"]["structuredAbilities"]["chapters"][0]["chapterNumbers"],
            json!([1, 2])
        );
        let front = by_name("Waterfront Ruin");
        let back = by_name("Echoing Belltower");
        assert_eq!(front["layout"], "transform");
        assert_eq!(back["layout"], "transform");
        assert_eq!(front["side"], "a");
        assert_eq!(back["side"], "b");
        assert_eq!(front["otherFaceIds"], json!([back["uuid"]]));
        assert_eq!(back["otherFaceIds"], json!([front["uuid"]]));
        assert_eq!(front["number"], back["number"]);
        assert_eq!(back["subtypes"], json!(["Building"]));
        assert_eq!(back["text"], "{T}: Add {U}{U}.");
        let (keyword, _) = root.read_keyword("flying").unwrap();
        assert_eq!(keyword["name"], json!("Flying"));
        let again = import_mse_set(&source, &dest).unwrap_err();
        assert!(again.to_string().contains("already exists"));
        let _ = fs::remove_dir_all(dest.parent().unwrap());
    }
}
