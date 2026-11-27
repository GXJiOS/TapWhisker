//! Workshop (`.kurocat`) skin store: `<app data dir>/workshop-skins/<id>.kurocat` plus
//! `workshop-skins/index.json`, kept by `content_store`.
//!
//! The backend check is deliberately structural: size, top-level JSON object, format
//! version, name and `palette.body`. Field-level validation and drawing data come from the
//! workshop's own `validateRawSkin` / `resolveSkin` in the frontend; workshop exports carry
//! fields beyond the v1 document (`leftArm` / `hindLeg` spaces, `renderStyle`,
//! `partGradients`, …) that a stricter backend copy of the document would wrongly reject.

use crate::content_store::{self, StoreKind};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub use crate::content_store::{
    ImportOutcome, ItemMeta as WorkshopSkinMeta, StoreError as WorkshopSkinError,
};

/// v1 spec: a `.kurocat` file is at most 2 MB.
pub const MAX_SKIN_BYTES: usize = 2 * 1024 * 1024;
/// Highest `formatVersion` accepted (workshop `spec.js` `FORMAT_VERSION_MAX`). Version 2 marks skins
/// that need a desktop app newer than 1.5.2; the bundled web renderer draws all of them.
pub const MAX_FORMAT_VERSION: u64 = 2;
const NAME_MAX_CHARS: usize = 40;

pub const KIND: StoreKind = StoreKind {
    dir: "workshop-skins",
    ext: "kurocat",
    validate: validate_skin_text,
};

pub fn store_root() -> PathBuf {
    content_store::store_root()
}

#[cfg(test)]
fn index_path(root: &Path) -> PathBuf {
    content_store::index_path(&KIND, root)
}

#[cfg(test)]
fn skin_path(root: &Path, id: &str) -> PathBuf {
    content_store::item_path(&KIND, root, id)
}

/// Structural check before anything touches disk. Returns the display name (trimmed,
/// at most 40 chars) and author.
pub fn validate_skin_text(text: &str) -> Result<(String, String), WorkshopSkinError> {
    if text.len() > MAX_SKIN_BYTES {
        return Err(WorkshopSkinError::new(
            "tooLarge",
            format!("文件 {} 字节，超过 2 MB 上限", text.len()),
        ));
    }
    let value: Value = serde_json::from_str(text)
        .map_err(|e| WorkshopSkinError::new("invalidJson", e.to_string()))?;
    let Some(obj) = value.as_object() else {
        return Err(WorkshopSkinError::invalid("皮肤文件最外层必须是 JSON 对象"));
    };

    match obj.get("formatVersion") {
        Some(v) if v.as_u64().is_some_and(|n| (1..=MAX_FORMAT_VERSION).contains(&n)) => {}
        Some(v) if v.as_u64().is_some_and(|n| n > MAX_FORMAT_VERSION) => {
            return Err(WorkshopSkinError::new(
                "unsupportedVersion",
                format!("formatVersion {}，当前最高支持 {}", v, MAX_FORMAT_VERSION),
            ));
        }
        _ => return Err(WorkshopSkinError::invalid("formatVersion 必须是正整数")),
    }

    let name = match obj.get("name") {
        Some(Value::String(s)) if !s.trim().is_empty() => {
            s.trim().chars().take(NAME_MAX_CHARS).collect::<String>()
        }
        _ => return Err(WorkshopSkinError::invalid("皮肤名称 name 不能为空")),
    };
    let author = match obj.get("author") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.trim().chars().take(NAME_MAX_CHARS).collect(),
        Some(_) => return Err(WorkshopSkinError::invalid("author 必须是字符串")),
    };

    let Some(palette) = obj.get("palette").and_then(Value::as_object) else {
        return Err(WorkshopSkinError::invalid("缺少 palette 调色板"));
    };
    match palette.get("body").and_then(Value::as_str) {
        Some(body) if content_store::is_valid_hex_color(body) => {}
        _ => {
            return Err(WorkshopSkinError::invalid(
                "palette.body 必须是 #RRGGBB 或 #RRGGBBAA",
            ))
        }
    }

    Ok((name, author))
}

/// Entries for display; an index that cannot be read yields an empty list.
pub fn list(root: &Path) -> Vec<WorkshopSkinMeta> {
    content_store::list(&KIND, root)
}

/// A skin is usable when its file is in the store, independent of the index.
pub fn exists(root: &Path, id: &str) -> bool {
    content_store::exists(&KIND, root, id)
}

pub fn read(root: &Path, id: &str) -> Result<String, WorkshopSkinError> {
    content_store::read(&KIND, root, id)
}

/// Deletes a stored file and its index entry; the caller clears a selection that pointed at it.
pub fn remove(root: &Path, id: &str) -> Result<(), WorkshopSkinError> {
    content_store::remove(&KIND, root, id)
}

/// Validates and stores `text` without a plaza source. On any failure the index and the files
/// it lists are left exactly as before, so the caller can retry.
#[cfg(test)]
pub fn import(root: &Path, text: &str, now_ms: u64) -> Result<ImportOutcome, WorkshopSkinError> {
    content_store::import(&KIND, root, text, now_ms, None)
}

/// `import` for an item downloaded from the plaza, recording where it came from.
pub fn import_from(
    root: &Path,
    text: &str,
    now_ms: u64,
    source: Option<content_store::ItemSource>,
) -> Result<ImportOutcome, WorkshopSkinError> {
    content_store::import(&KIND, root, text, now_ms, source)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content_store::test_support::TempRoot;
    use crate::content_store::{content_id, fnv1a64, FAIL_NEXT_INDEX_WRITE};
    use std::fs;

    const SAMPLE: &str = include_str!("testdata/curve-regions-demo.kurocat");

    fn minimal(name: &str) -> String {
        format!(r##"{{"formatVersion":1,"name":"{name}","palette":{{"body":"#161618"}}}}"##)
    }

    #[test]
    fn fnv1a64_matches_reference_vectors() {
        assert_eq!(fnv1a64(b""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(fnv1a64(b"a"), 0xaf63_dc4c_8601_ec8c);
        assert_eq!(content_id(b"a"), "af63dc4c8601ec8c");
    }

    #[test]
    fn upstream_sample_validates_and_imports() {
        let root = TempRoot::new("sample");
        let (name, _) = validate_skin_text(SAMPLE).expect("upstream sample must pass");
        assert!(!name.is_empty());
        let outcome = import(root.path(), SAMPLE, 1).expect("import sample");
        assert!(!outcome.duplicate);
        assert_eq!(outcome.skin.id, content_id(SAMPLE.as_bytes()));
        assert_eq!(read(root.path(), &outcome.skin.id).unwrap(), SAMPLE);
    }

    #[test]
    fn stored_skins_keep_the_kurocat_extension() {
        // Skins imported by earlier builds sit on disk as `<id>.kurocat`.
        let path = skin_path(Path::new("/data"), "4421a2d1a2a89d03");
        assert_eq!(path.file_name().unwrap(), "4421a2d1a2a89d03.kurocat");
    }

    #[test]
    fn workshop_extensions_are_accepted() {
        let text = r##"{"formatVersion":1,"name":"ext","renderStyle":"douni",
            "palette":{"body":"#F0E0D0FF","hindLeg":"#101010"},
            "regions":[{"space":"leftArm","fill":"#FFFFFF","anchors":[{"x":0,"y":0},{"x":1,"y":1}]}],
            "partGradients":{"tail":{"from":"#000000","to":"#FFFFFF"}}}"##;
        assert!(validate_skin_text(text).is_ok());
    }

    #[test]
    fn corrupt_json_is_rejected_without_touching_store() {
        let root = TempRoot::new("corrupt");
        import(root.path(), &minimal("keep"), 1).unwrap();
        let before = list(root.path());

        let err = import(root.path(), r#"{"formatVersion":1,"name":"#, 2).unwrap_err();
        assert_eq!(err.code, "invalidJson");
        let err = import(root.path(), "[1,2,3]", 2).unwrap_err();
        assert_eq!(err.code, "invalidSkin");
        let err = import(
            root.path(),
            r#"{"formatVersion":1,"name":"x","palette":{"body":"pink"}}"#,
            2,
        )
        .unwrap_err();
        assert_eq!(err.code, "invalidSkin");
        let err = import(
            root.path(),
            r##"{"formatVersion":1,"name":"  ","palette":{"body":"#000000"}}"##,
            2,
        )
        .unwrap_err();
        assert_eq!(err.code, "invalidSkin");

        assert_eq!(list(root.path()), before);
    }

    #[test]
    fn version_mismatch_is_reported() {
        let v2 = r##"{"formatVersion":2,"name":"n","minAppVersion":"1.5.3","palette":{"body":"#000000"}}"##;
        assert!(validate_skin_text(v2).is_ok());
        let newer = r##"{"formatVersion":3,"name":"n","palette":{"body":"#000000"}}"##;
        assert_eq!(
            validate_skin_text(newer).unwrap_err().code,
            "unsupportedVersion"
        );
        for bad in [
            r##"{"formatVersion":0,"name":"n","palette":{"body":"#000000"}}"##,
            r##"{"formatVersion":"1","name":"n","palette":{"body":"#000000"}}"##,
            r##"{"formatVersion":1.5,"name":"n","palette":{"body":"#000000"}}"##,
            r##"{"name":"n","palette":{"body":"#000000"}}"##,
        ] {
            assert_eq!(
                validate_skin_text(bad).unwrap_err().code,
                "invalidSkin",
                "{bad}"
            );
        }
    }

    #[test]
    fn oversized_file_is_rejected() {
        let padding = " ".repeat(MAX_SKIN_BYTES);
        let text = format!("{}{}", minimal("big"), padding);
        assert_eq!(validate_skin_text(&text).unwrap_err().code, "tooLarge");
        let exact = format!(
            "{}{}",
            minimal("edge"),
            " ".repeat(MAX_SKIN_BYTES - minimal("edge").len())
        );
        assert_eq!(exact.len(), MAX_SKIN_BYTES);
        assert!(validate_skin_text(&exact).is_ok());
    }

    #[test]
    fn remove_deletes_file_and_entry_and_keeps_others() {
        let root = TempRoot::new("remove");
        let a = import(root.path(), &minimal("a"), 1).unwrap().skin.id;
        let b = import(root.path(), &minimal("b"), 2).unwrap().skin.id;
        remove(root.path(), &a).unwrap();
        assert!(!exists(root.path(), &a));
        assert!(!skin_path(root.path(), &a).exists());
        let ids: Vec<String> = list(root.path()).into_iter().map(|m| m.id).collect();
        assert_eq!(ids, vec![b]);
        assert!(!fs::read_to_string(index_path(root.path())).unwrap().contains(&a));
        assert_eq!(remove(root.path(), &a).unwrap_err().code, "notFound");
        assert_eq!(remove(root.path(), "../../etc/passwd").unwrap_err().code, "notFound");
        let again = import(root.path(), &minimal("a"), 3).unwrap();
        assert!(!again.duplicate);
    }

    #[test]
    fn duplicate_import_reuses_entry() {
        let root = TempRoot::new("dup");
        let first = import(root.path(), &minimal("a"), 10).unwrap();
        let second = import(root.path(), &minimal("a"), 20).unwrap();
        assert!(!first.duplicate);
        assert!(second.duplicate);
        assert_eq!(second.skin, first.skin);
        import(root.path(), &minimal("b"), 30).unwrap();
        let ids: Vec<_> = list(root.path()).into_iter().map(|e| e.id).collect();
        assert_eq!(ids.len(), 2);
        assert_eq!(ids[0], first.skin.id);
    }

    #[test]
    fn index_write_failure_rolls_back_and_retry_succeeds() {
        let root = TempRoot::new("savefail");
        import(root.path(), &minimal("keep"), 1).unwrap();
        let before = list(root.path());
        let index_before = fs::read(index_path(root.path())).unwrap();

        let text = minimal("new");
        FAIL_NEXT_INDEX_WRITE.with(|f| f.set(true));
        let err = import(root.path(), &text, 2).unwrap_err();
        assert_eq!(err.code, "saveFailed");
        assert!(!skin_path(root.path(), &content_id(text.as_bytes())).exists());
        assert_eq!(fs::read(index_path(root.path())).unwrap(), index_before);
        assert_eq!(list(root.path()), before);

        let retry = import(root.path(), &text, 3).expect("retry after the failure clears");
        assert!(!retry.duplicate);
        assert_eq!(list(root.path()).len(), 2);
    }

    #[test]
    fn unreadable_index_blocks_import_without_overwriting() {
        let root = TempRoot::new("unreadable");
        let kept = import(root.path(), &minimal("keep"), 1).unwrap().skin;

        // An index path that cannot be read as a file (here: a directory) must never be replaced.
        let index = index_path(root.path());
        fs::remove_file(&index).unwrap();
        fs::create_dir_all(index.join("blocker")).unwrap();

        let text = minimal("new");
        let err = import(root.path(), &text, 2).unwrap_err();
        assert_eq!(err.code, "saveFailed");
        assert!(index.join("blocker").is_dir());
        assert!(!skin_path(root.path(), &content_id(text.as_bytes())).exists());
        assert!(exists(root.path(), &kept.id));
    }

    #[test]
    fn non_utf8_index_is_rebuilt_from_skin_files() {
        let root = TempRoot::new("nonutf8");
        let a = import(root.path(), &minimal("a"), 1).unwrap().skin;
        fs::write(index_path(root.path()), [0xff, 0xfe, 0x00, 0x7b]).unwrap();
        let ids: Vec<_> = list(root.path()).into_iter().map(|e| e.id).collect();
        assert_eq!(ids, vec![a.id.clone()]);
        let b = import(root.path(), &minimal("b"), 2).unwrap();
        assert!(!b.duplicate);
        assert_eq!(list(root.path()).len(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_skin_file_aborts_rebuild_without_dropping_it() {
        use std::os::unix::fs::PermissionsExt;
        let root = TempRoot::new("unreadableskin");
        let a = import(root.path(), &minimal("a"), 1).unwrap().skin;
        fs::write(index_path(root.path()), b"{ not json").unwrap();
        let a_path = skin_path(root.path(), &a.id);
        fs::set_permissions(&a_path, fs::Permissions::from_mode(0o000)).unwrap();
        if fs::read(&a_path).is_ok() {
            // Running with privileges that ignore file modes; nothing to assert.
            fs::set_permissions(&a_path, fs::Permissions::from_mode(0o644)).unwrap();
            return;
        }

        let err = import(root.path(), &minimal("b"), 2).unwrap_err();
        assert_eq!(err.code, "saveFailed");
        assert_eq!(fs::read(index_path(root.path())).unwrap(), b"{ not json");

        fs::set_permissions(&a_path, fs::Permissions::from_mode(0o644)).unwrap();
        import(root.path(), &minimal("b"), 3).unwrap();
        let ids: Vec<_> = list(root.path()).into_iter().map(|e| e.id).collect();
        assert!(ids.contains(&a.id));
        assert_eq!(ids.len(), 2);
    }

    #[test]
    fn corrupt_index_is_rebuilt_from_skin_files() {
        let root = TempRoot::new("corruptindex");
        let a = import(root.path(), &minimal("a"), 1).unwrap().skin;
        let b = import(root.path(), &minimal("b"), 2).unwrap().skin;
        fs::write(index_path(root.path()), b"{ not json").unwrap();

        let mut ids: Vec<_> = list(root.path()).into_iter().map(|e| e.id).collect();
        ids.sort();
        let mut expected = vec![a.id.clone(), b.id.clone()];
        expected.sort();
        assert_eq!(ids, expected);
        assert!(exists(root.path(), &a.id));

        let c = import(root.path(), &minimal("c"), 3).unwrap();
        assert!(!c.duplicate);
        let stored: Vec<WorkshopSkinMeta> =
            serde_json::from_slice(&fs::read(index_path(root.path())).unwrap()).unwrap();
        let mut stored_ids: Vec<_> = stored.into_iter().map(|e| e.id).collect();
        stored_ids.sort();
        let mut all = vec![a.id, b.id, c.skin.id];
        all.sort();
        assert_eq!(stored_ids, all);
    }

    #[test]
    fn unwritable_root_reports_save_failed() {
        let root = TempRoot::new("rootfile");
        let file_root = root.path().join("not-a-dir");
        fs::write(&file_root, b"x").unwrap();
        let err = import(&file_root, &minimal("x"), 1).unwrap_err();
        assert_eq!(err.code, "saveFailed");
    }

    #[test]
    fn list_skips_missing_files_and_bad_ids() {
        let root = TempRoot::new("list");
        let kept = import(root.path(), &minimal("kept"), 1).unwrap().skin;
        let gone = import(root.path(), &minimal("gone"), 2).unwrap().skin;
        fs::remove_file(skin_path(root.path(), &gone.id)).unwrap();
        let ids: Vec<_> = list(root.path()).into_iter().map(|e| e.id).collect();
        assert_eq!(ids, vec![kept.id.clone()]);
        assert!(exists(root.path(), &kept.id));
        assert!(!exists(root.path(), &gone.id));
        assert!(!exists(root.path(), "../settings"));
        assert_eq!(read(root.path(), &gone.id).unwrap_err().code, "notFound");
    }
}
