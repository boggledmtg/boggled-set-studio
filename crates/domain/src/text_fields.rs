use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TextScope {
    Set,
    Cards,
}

impl TextScope {
    pub fn name(self) -> &'static str {
        match self {
            Self::Set => "set",
            Self::Cards => "cards",
        }
    }

    fn defaults(self) -> [(&'static str, &'static str); 3] {
        [
            ("lore", "Lore"),
            ("artDirection", "Art direction"),
            (
                if self == Self::Set {
                    "notes"
                } else {
                    "designNotes"
                },
                "Notes",
            ),
        ]
    }

    pub fn default_key(self, key: &str) -> bool {
        self.defaults().iter().any(|(field, _)| key == *field)
    }

    pub fn key_for(self, label: &str) -> String {
        if let Some((key, _)) = self
            .defaults()
            .iter()
            .find(|(_, name)| name.eq_ignore_ascii_case(label))
        {
            return (*key).to_owned();
        }
        let mut words = label
            .split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty());
        let mut key = words.next().unwrap_or_default().to_lowercase();
        for word in words {
            let mut letters = word.chars();
            if let Some(first) = letters.next() {
                key.extend(first.to_uppercase());
                key.push_str(letters.as_str());
            }
        }
        key
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct TextField {
    pub key: String,
    pub label: String,
}

pub fn definitions(set: &Value, scope: TextScope) -> Vec<TextField> {
    let fields = &set["boggled"]["textFields"][scope.name()];
    if let Ok(fields) = serde_json::from_value(fields.clone()) {
        return fields;
    }
    scope
        .defaults()
        .map(|(key, label)| TextField {
            key: key.into(),
            label: label.into(),
        })
        .into()
}

pub fn write_definitions(set: &mut Value, scope: TextScope, fields: &[TextField]) {
    let studio = studio(set);
    let registry = studio.entry("textFields").or_insert_with(|| json!({}));
    if !registry.is_object() {
        *registry = json!({});
    }
    registry[scope.name()] = json!(fields);
}

fn studio(document: &mut Value) -> &mut Map<String, Value> {
    if !document["boggled"].is_object() {
        document["boggled"] = json!({});
    }
    document["boggled"].as_object_mut().expect("studio object")
}

pub fn apply(document: &mut Value, scope: TextScope, fields: &[TextField]) {
    apply_with_fallback(document, scope, fields, &Value::Null);
}

pub fn apply_with_fallback(
    document: &mut Value,
    scope: TextScope,
    fields: &[TextField],
    fallback: &Value,
) {
    let studio = studio(document);
    for (key, _) in scope.defaults() {
        if fields.iter().any(|field| field.key == key) {
            studio
                .entry(key)
                .or_insert_with(|| json!(fallback["boggled"][key].as_str().unwrap_or("")));
        } else {
            studio.remove(key);
        }
    }
    let previous = studio.remove("customText").unwrap_or(Value::Null);
    let custom: Map<String, Value> = fields
        .iter()
        .filter(|field| !scope.default_key(&field.key))
        .map(|field| {
            let value = previous[&field.key]
                .as_str()
                .or_else(|| fallback["boggled"]["customText"][&field.key].as_str())
                .unwrap_or("");
            (field.key.clone(), json!(value))
        })
        .collect();
    if !custom.is_empty() {
        studio.insert("customText".into(), Value::Object(custom));
    }
}

pub fn text_only_patch(patch: &Map<String, Value>) -> bool {
    patch.len() == 1
        && patch
            .get("boggled")
            .and_then(Value::as_object)
            .is_some_and(|studio| {
                !studio.is_empty()
                    && studio
                        .keys()
                        .all(|key| TextScope::Cards.default_key(key) || key == "customText")
            })
}
