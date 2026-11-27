//! Workshop accessory store: `<app data dir>/workshop-accessories/<id>.kuroacc` plus
//! `workshop-accessories/index.json`, kept by `content_store`.
//!
//! A `.kuroacc` file is TapWhisker's JSON wrapper for one KuroCat workshop plaza accessory:
//! `{ formatVersion: 1, name, author?, anchor, offsetX?, offsetY?, scale?, rotation?, png }` where
//! `png` is the base64 transparent PNG and the rest are the plaza `meta.json` fields. Worn
//! accessories are added to the active 2.5D skin as workshop decorations (same anchors and limits:
//! PNG at most 1 MB).

use crate::content_store::{self, StoreKind};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub use crate::content_store::{ImportOutcome, ItemMeta as AccessoryMeta, StoreError as AccessoryError};

pub const MAX_FORMAT_VERSION: u64 = 1;
/// Workshop decoration limit for the PNG itself.
const MAX_PNG_BYTES: usize = 1024 * 1024;
/// The PNG as base64 plus a few small fields.
const MAX_FILE_BYTES: usize = MAX_PNG_BYTES * 4 / 3 + 16 * 1024;
const NAME_MAX_CHARS: usize = 40;
/// Workshop `DECO_ANCHORS`.
const ANCHORS: [&str; 4] = ["headTop", "face", "neck", "tailTip"];
/// The base64 of the 8-byte PNG signature (`\x89PNG\r\n\x1a\n`).
const PNG_SIGNATURE_B64: &str = "iVBORw0KGgo";

pub const KIND: StoreKind = StoreKind {
    dir: "workshop-accessories",
    ext: "kuroacc",
    validate: validate_accessory_text,
};

pub fn store_root() -> PathBuf {
    content_store::store_root()
}

/// Decoded byte length of a base64 string, or `None` when it is not plain base64.
fn base64_decoded_len(b64: &str) -> Option<usize> {
    let bytes = b64.as_bytes();
    if bytes.is_empty() || bytes.len() % 4 != 0 {
        return None;
    }
    let body_ok = bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'+' || *b == b'/' || *b == b'=');
    let pad = bytes.iter().rev().take_while(|b| **b == b'=').count();
    if !body_ok || pad > 2 || bytes[..bytes.len() - pad].contains(&b'=') {
        return None;
    }
    Some(bytes.len() / 4 * 3 - pad)
}

/// Structural check before anything touches disk. Returns the display name (trimmed,
/// at most 40 chars) and author.
pub fn validate_accessory_text(text: &str) -> Result<(String, String), AccessoryError> {
    if text.len() > MAX_FILE_BYTES {
        return Err(AccessoryError::new(
            "tooLarge",
            format!("文件 {} 字节，饰品图片超过 1 MB 上限", text.len()),
        ));
    }
    let value: Value =
        serde_json::from_str(text).map_err(|e| AccessoryError::new("invalidJson", e.to_string()))?;
    let Some(obj) = value.as_object() else {
        return Err(AccessoryError::invalid("饰品文件最外层必须是 JSON 对象"));
    };
    match obj.get("formatVersion") {
        Some(v) if v.as_u64().is_some_and(|n| (1..=MAX_FORMAT_VERSION).contains(&n)) => {}
        Some(v) if v.as_u64().is_some_and(|n| n > MAX_FORMAT_VERSION) => {
            return Err(AccessoryError::new(
                "unsupportedVersion",
                format!("formatVersion {}，当前最高支持 {}", v, MAX_FORMAT_VERSION),
            ));
        }
        _ => return Err(AccessoryError::invalid("formatVersion 必须是正整数")),
    }
    let name = match obj.get("name") {
        Some(Value::String(s)) if !s.trim().is_empty() => {
            s.trim().chars().take(NAME_MAX_CHARS).collect::<String>()
        }
        _ => return Err(AccessoryError::invalid("饰品名称 name 不能为空")),
    };
    let author = match obj.get("author") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.trim().chars().take(NAME_MAX_CHARS).collect(),
        Some(_) => return Err(AccessoryError::invalid("author 必须是字符串")),
    };
    match obj.get("anchor").and_then(Value::as_str) {
        Some(a) if ANCHORS.contains(&a) => {}
        _ => {
            return Err(AccessoryError::invalid(
                "anchor 必须是 headTop / face / neck / tailTip 之一",
            ))
        }
    }
    for key in ["offsetX", "offsetY", "scale", "rotation"] {
        match obj.get(key) {
            None => {}
            Some(v) if v.as_f64().is_some_and(f64::is_finite) => {}
            Some(_) => return Err(AccessoryError::invalid(format!("{key} 必须是数字"))),
        }
    }
    let png = obj.get("png").and_then(Value::as_str).unwrap_or("");
    match base64_decoded_len(png) {
        Some(n) if n <= MAX_PNG_BYTES && png.starts_with(PNG_SIGNATURE_B64) => {}
        Some(n) if n > MAX_PNG_BYTES => {
            return Err(AccessoryError::new("tooLarge", "饰品图片超过 1 MB 上限"));
        }
        _ => return Err(AccessoryError::invalid("png 必须是 base64 编码的 PNG")),
    }
    Ok((name, author))
}

/// Entries for display; an index that cannot be read yields an empty list.
pub fn list(root: &Path) -> Vec<AccessoryMeta> {
    content_store::list(&KIND, root)
}

/// A stored accessory is usable when its file is in the store, independent of the index.
pub fn exists(root: &Path, id: &str) -> bool {
    content_store::exists(&KIND, root, id)
}

pub fn read(root: &Path, id: &str) -> Result<String, AccessoryError> {
    content_store::read(&KIND, root, id)
}

/// Deletes a stored file and its index entry; the caller takes it off first when it is worn.
pub fn remove(root: &Path, id: &str) -> Result<(), AccessoryError> {
    content_store::remove(&KIND, root, id)
}

/// Validates and stores `text`, recording the plaza source when given.
pub fn import_from(
    root: &Path,
    text: &str,
    now_ms: u64,
    source: Option<content_store::ItemSource>,
) -> Result<ImportOutcome, AccessoryError> {
    content_store::import(&KIND, root, text, now_ms, source)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content_store::test_support::TempRoot;
    use crate::content_store::ItemSource;

    /// A 1×1 transparent PNG.
    const PNG_1X1: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

    fn accessory(name: &str, anchor: &str) -> String {
        format!(
            r#"{{"formatVersion":1,"name":"{name}","author":"t","anchor":"{anchor}","offsetX":0,"offsetY":-12,"scale":0.55,"rotation":0,"png":"{PNG_1X1}"}}"#
        )
    }

    fn source(slug: &str) -> ItemSource {
        ItemSource {
            slug: slug.to_string(),
            url: format!("https://workshop.kurocat.cc/community-accessories/{slug}/accessory.png"),
            author_url: String::new(),
        }
    }

    #[test]
    fn accessory_validates_imports_and_keeps_source() {
        let text = accessory("小礼帽", "headTop");
        assert_eq!(validate_accessory_text(&text).unwrap().0, "小礼帽");
        let root = TempRoot::new("acc");
        let outcome = import_from(root.path(), &text, 1, Some(source("tophat"))).unwrap();
        assert!(!outcome.duplicate);
        let listed = list(root.path());
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].source.as_ref().unwrap().slug, "tophat");
        assert_eq!(read(root.path(), &outcome.skin.id).unwrap(), text);
        remove(root.path(), &outcome.skin.id).unwrap();
        assert!(list(root.path()).is_empty());
    }

    #[test]
    fn invalid_accessories_are_rejected() {
        let code = |t: &str| validate_accessory_text(t).unwrap_err().code;
        assert_eq!(code(&accessory("x", "tail")), "invalidSkin");
        assert_eq!(code(&accessory("", "face")), "invalidSkin");
        assert_eq!(code(&accessory("x", "face").replace(PNG_1X1, "R0lGODlhAQABAAAAACw=")), "invalidSkin");
        assert_eq!(code(&accessory("x", "face").replace(PNG_1X1, "not base64!")), "invalidSkin");
        assert_eq!(code(&accessory("x", "face").replace("\"scale\":0.55", "\"scale\":\"big\"")), "invalidSkin");
        assert_eq!(
            code(&accessory("x", "face").replace("\"formatVersion\":1", "\"formatVersion\":2")),
            "unsupportedVersion"
        );
        let big_png = format!("{PNG_SIGNATURE_B64}{}", "A".repeat(MAX_PNG_BYTES * 4 / 3 + 9));
        let big = accessory("x", "face").replace(PNG_1X1, &big_png[..big_png.len() / 4 * 4]);
        assert_eq!(code(&big), "tooLarge");
    }

    #[test]
    fn sources_outside_the_plaza_are_rejected() {
        let root = TempRoot::new("acc-src");
        let mut bad = source("tophat");
        bad.url = "https://example.com/accessory.png".to_string();
        let err = import_from(root.path(), &accessory("x", "face"), 1, Some(bad)).unwrap_err();
        assert_eq!(err.code, "invalidSkin");
        let mut bad_slug = source("tophat");
        bad_slug.slug = "../etc".to_string();
        assert!(import_from(root.path(), &accessory("x", "face"), 1, Some(bad_slug)).is_err());
        assert!(list(root.path()).is_empty());
    }

    #[test]
    fn duplicate_import_records_a_later_source() {
        let root = TempRoot::new("acc-dup");
        let text = accessory("围巾", "neck");
        let first = import_from(root.path(), &text, 1, None).unwrap();
        assert!(first.skin.source.is_none());
        let again = import_from(root.path(), &text, 2, Some(source("scarf"))).unwrap();
        assert!(again.duplicate);
        assert_eq!(again.skin.source.as_ref().unwrap().slug, "scarf");
        assert_eq!(list(root.path())[0].source.as_ref().unwrap().slug, "scarf");
    }
}
