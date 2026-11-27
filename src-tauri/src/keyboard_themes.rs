//! Keyboard theme (`.kurokb`) store: `<app data dir>/keyboard-themes/<id>.kurokb` plus
//! `keyboard-themes/index.json`, kept by `content_store`.
//!
//! The file format is chanke17/KuroCat's keyboard skin v1 (`shared/KeyboardSkinSpec.hpp`): a JSON
//! object with `name`, optional `author` and `formatVersion` (1), and `colors` holding up to eight
//! `#RRGGBB` / `#RRGGBBAA` colors (`key` required) plus an optional `darkText` flag. TapWhisker's own
//! fields go under a top-level `"tapwhisker"` object and are kept as written. The frontend fills
//! the missing colors with the same rules as upstream.

use crate::content_store::{self, StoreKind};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub use crate::content_store::{ImportOutcome, ItemMeta as KeyboardThemeMeta, StoreError as KeyboardThemeError};

/// Upstream `KeyboardSkinSpec::MaxFileBytes`.
pub const MAX_THEME_BYTES: usize = 256 * 1024;
pub const MAX_FORMAT_VERSION: u64 = 1;
const NAME_MAX_CHARS: usize = 40;
const COLOR_KEYS: [&str; 8] = [
    "mouseBody",
    "mouseBorder",
    "wheel",
    "base",
    "deck",
    "key",
    "keyBorder",
    "accent",
];
/// Built-in themes, drawn from the renderer's own palettes; they are never stored as files.
pub const BUILTIN_THEME_IDS: [&str; 3] = ["classicMilk", "midnightHacker", "retroCream"];

pub const KIND: StoreKind = StoreKind {
    dir: "keyboard-themes",
    ext: "kurokb",
    validate: validate_theme_text,
};

pub fn store_root() -> PathBuf {
    content_store::store_root()
}

/// Structural check before anything touches disk. Returns the display name (trimmed,
/// at most 40 chars) and author.
pub fn validate_theme_text(text: &str) -> Result<(String, String), KeyboardThemeError> {
    if text.len() > MAX_THEME_BYTES {
        return Err(KeyboardThemeError::new(
            "tooLarge",
            format!("文件 {} 字节，超过 256 KB 上限", text.len()),
        ));
    }
    let value: Value = serde_json::from_str(text)
        .map_err(|e| KeyboardThemeError::new("invalidJson", e.to_string()))?;
    let Some(obj) = value.as_object() else {
        return Err(KeyboardThemeError::invalid("键盘主题文件最外层必须是 JSON 对象"));
    };

    if let Some(v) = obj.get("formatVersion") {
        let n = v.as_f64().filter(|n| n.fract() == 0.0);
        match n {
            Some(n) if n > MAX_FORMAT_VERSION as f64 => {
                return Err(KeyboardThemeError::new(
                    "unsupportedVersion",
                    format!("formatVersion {}，当前最高支持 {}", v, MAX_FORMAT_VERSION),
                ));
            }
            Some(n) if n >= 1.0 => {}
            _ => return Err(KeyboardThemeError::invalid("formatVersion 必须是正整数")),
        }
    }

    let name = match obj.get("name") {
        Some(Value::String(s)) if !s.trim().is_empty() => {
            s.trim().chars().take(NAME_MAX_CHARS).collect::<String>()
        }
        _ => return Err(KeyboardThemeError::invalid("键盘主题名称 name 不能为空")),
    };
    let author = match obj.get("author") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.trim().chars().take(NAME_MAX_CHARS).collect(),
        Some(_) => return Err(KeyboardThemeError::invalid("author 必须是字符串")),
    };

    let Some(colors) = obj.get("colors").and_then(Value::as_object) else {
        return Err(KeyboardThemeError::invalid("缺少键盘配色对象 colors"));
    };
    for key in COLOR_KEYS {
        match colors.get(key) {
            None | Some(Value::Null) => {}
            Some(Value::String(s)) if content_store::is_valid_hex_color(s) => {}
            Some(_) => {
                return Err(KeyboardThemeError::invalid(format!(
                    "colors.{key} 必须是 #RRGGBB 或 #RRGGBBAA"
                )))
            }
        }
    }
    if !matches!(colors.get("key"), Some(Value::String(_))) {
        return Err(KeyboardThemeError::invalid("缺少键帽颜色 colors.key"));
    }

    match obj.get("tapwhisker") {
        None | Some(Value::Object(_)) => {}
        Some(_) => return Err(KeyboardThemeError::invalid("tapwhisker 必须是 JSON 对象")),
    }

    Ok((name, author))
}

pub fn is_builtin(id: &str) -> bool {
    BUILTIN_THEME_IDS.contains(&id)
}

/// Entries for display; an index that cannot be read yields an empty list.
pub fn list(root: &Path) -> Vec<KeyboardThemeMeta> {
    content_store::list(&KIND, root)
}

/// A stored theme is usable when its file is in the store, independent of the index.
pub fn exists(root: &Path, id: &str) -> bool {
    content_store::exists(&KIND, root, id)
}

pub fn read(root: &Path, id: &str) -> Result<String, KeyboardThemeError> {
    content_store::read(&KIND, root, id)
}

/// Deletes a stored file and its index entry; the caller clears a selection that pointed at it.
pub fn remove(root: &Path, id: &str) -> Result<(), KeyboardThemeError> {
    content_store::remove(&KIND, root, id)
}

/// Validates and stores `text` without a plaza source. On any failure the index and the files
/// it lists are left exactly as before, so the caller can retry.
#[cfg(test)]
pub fn import(root: &Path, text: &str, now_ms: u64) -> Result<ImportOutcome, KeyboardThemeError> {
    content_store::import(&KIND, root, text, now_ms, None)
}

/// `import` for an item downloaded from the plaza, recording where it came from.
pub fn import_from(
    root: &Path,
    text: &str,
    now_ms: u64,
    source: Option<content_store::ItemSource>,
) -> Result<ImportOutcome, KeyboardThemeError> {
    content_store::import(&KIND, root, text, now_ms, source)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content_store::test_support::TempRoot;
    use crate::content_store::{content_id, item_path};

    /// A complete theme in the upstream v1 layout (TapWhisker test palette).
    const SAMPLE: &str = r##"{
  "formatVersion": 1,
  "name": "TapWhisker 测试海盐",
  "author": "TapWhisker",
  "colors": {
    "mouseBody": "#E8F1F4",
    "mouseBorder": "#1E3440",
    "wheel": "#3FA7C9",
    "base": "#142530",
    "deck": "#1E3440",
    "key": "#E8F1F4",
    "keyBorder": "#A9C2CCCC",
    "accent": "#3FA7C9",
    "darkText": true
  }
}"##;

    #[test]
    fn upstream_sample_validates_and_imports() {
        assert_eq!(
            validate_theme_text(SAMPLE).unwrap(),
            ("TapWhisker 测试海盐".to_string(), "TapWhisker".to_string())
        );
        let root = TempRoot::new("kb-sample");
        let outcome = import(root.path(), SAMPLE, 7).unwrap();
        assert!(!outcome.duplicate);
        assert_eq!(outcome.skin.id, content_id(SAMPLE.as_bytes()));
        assert!(item_path(&KIND, root.path(), &outcome.skin.id)
            .to_string_lossy()
            .ends_with(".kurokb"));
        assert_eq!(read(root.path(), &outcome.skin.id).unwrap(), SAMPLE);
        assert_eq!(list(root.path()).len(), 1);
        let again = import(root.path(), SAMPLE, 8).unwrap();
        assert!(again.duplicate);
        assert_eq!(list(root.path()).len(), 1);
    }

    #[test]
    fn minimal_theme_needs_only_name_and_key() {
        let minimal = r##"{"name":"k","colors":{"key":"#FFFFFF"}}"##;
        assert!(validate_theme_text(minimal).is_ok());
        let with_namespace =
            r##"{"name":"k","colors":{"key":"#FFFFFF80"},"tapwhisker":{"note":"kept"}}"##;
        assert!(validate_theme_text(with_namespace).is_ok());
    }

    #[test]
    fn invalid_themes_are_rejected() {
        let code = |t: &str| validate_theme_text(t).unwrap_err().code;
        assert_eq!(code("nope"), "invalidJson");
        assert_eq!(code("[]"), "invalidSkin");
        assert_eq!(code(r##"{"colors":{"key":"#FFFFFF"}}"##), "invalidSkin");
        assert_eq!(code(r##"{"name":"k"}"##), "invalidSkin");
        assert_eq!(code(r##"{"name":"k","colors":{"deck":"#000000"}}"##), "invalidSkin");
        assert_eq!(code(r##"{"name":"k","colors":{"key":"white"}}"##), "invalidSkin");
        assert_eq!(code(r##"{"name":"k","colors":{"key":"#FFFFFF","base":"#12"}}"##), "invalidSkin");
        assert_eq!(code(r##"{"name":"k","colors":{"key":"#FFFFFF"},"tapwhisker":1}"##), "invalidSkin");
        assert_eq!(code(r##"{"formatVersion":0,"name":"k","colors":{"key":"#FFFFFF"}}"##), "invalidSkin");
        assert_eq!(
            code(r##"{"formatVersion":2,"name":"k","colors":{"key":"#FFFFFF"}}"##),
            "unsupportedVersion"
        );
        let big = format!(
            r##"{{"name":"k","colors":{{"key":"#FFFFFF"}},"pad":"{}"}}"##,
            " ".repeat(MAX_THEME_BYTES)
        );
        assert_eq!(code(&big), "tooLarge");
    }

    #[test]
    fn imported_theme_can_be_removed() {
        let root = TempRoot::new("kb-remove");
        let id = import(root.path(), SAMPLE, 1).unwrap().skin.id;
        remove(root.path(), &id).unwrap();
        assert!(!exists(root.path(), &id));
        assert!(list(root.path()).is_empty());
        assert_eq!(remove(root.path(), &id).unwrap_err().code, "notFound");
        assert_eq!(remove(root.path(), "classicMilk").unwrap_err().code, "notFound");
    }

    #[test]
    fn builtin_ids_are_recognised() {
        assert!(is_builtin("classicMilk"));
        assert!(is_builtin("retroCream"));
        assert!(!is_builtin("0123456789abcdef"));
    }
}
