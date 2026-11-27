//! Content-addressed file store shared by imported workshop skins (`.kurocat`) and keyboard
//! themes (`.kurokb`).
//!
//! Each kind lives next to the settings file in its own directory:
//! `<app data dir>/<dir>/<id>.<ext>` plus `<dir>/index.json`. `id` is the FNV-1a 64-bit hash of
//! the file bytes (16 lowercase hex chars, the same content-hash naming chanke17/KuroCat uses),
//! so re-importing identical content reuses the existing entry.

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

const INDEX_FILE: &str = "index.json";

static STORE_LOCK: Mutex<()> = Mutex::new(());

/// One kind of stored file.
pub struct StoreKind {
    /// Directory under the app data dir.
    pub dir: &'static str,
    /// File extension, without the dot.
    pub ext: &'static str,
    /// Structural check before anything touches disk; returns the display name and author.
    pub validate: fn(&str) -> Result<(String, String), StoreError>,
}

/// Where an item was downloaded from; set for items installed from the KuroCat workshop plaza,
/// which the update check uses to fetch newer versions.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ItemSource {
    /// Plaza item slug (`community/<slug>/…`).
    pub slug: String,
    /// The file URL the item was downloaded from.
    pub url: String,
    #[serde(default)]
    pub author_url: String,
}

/// Plaza origin every source URL must start with.
pub const PLAZA_ORIGIN: &str = "https://workshop.kurocat.cc/";

impl ItemSource {
    /// Accepts slugs of `[a-z0-9-]` and file URLs on the plaza origin only.
    pub fn validate(&self) -> Result<(), StoreError> {
        let slug_ok = !self.slug.is_empty()
            && self.slug.len() <= 64
            && self.slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
        let url_ok = self.url.len() <= 512 && self.url.starts_with(PLAZA_ORIGIN) && !self.url.contains("..");
        let author_ok = self.author_url.len() <= 512
            && (self.author_url.is_empty() || self.author_url.starts_with("https://"));
        if slug_ok && url_ok && author_ok {
            Ok(())
        } else {
            Err(StoreError::invalid("来源信息无效"))
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ItemMeta {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub author: String,
    pub bytes: u64,
    #[serde(default)]
    pub imported_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<ItemSource>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutcome {
    pub skin: ItemMeta,
    /// `true` when identical content was already imported and the existing entry is reused.
    pub duplicate: bool,
}

/// Error sent to the frontend. `code` selects the localized message (`tooLarge`, `invalidJson`,
/// `unsupportedVersion`, `invalidSkin`, `saveFailed`, `notFound`); `detail` carries the
/// field-level reason or the IO error text.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoreError {
    pub code: &'static str,
    pub detail: String,
}

impl StoreError {
    pub fn new(code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: detail.into(),
        }
    }
    pub fn invalid(detail: impl Into<String>) -> Self {
        Self::new("invalidSkin", detail)
    }
}

pub fn store_root() -> PathBuf {
    crate::config::app_data_dir()
}

pub fn store_dir(kind: &StoreKind, root: &Path) -> PathBuf {
    root.join(kind.dir)
}

pub fn index_path(kind: &StoreKind, root: &Path) -> PathBuf {
    store_dir(kind, root).join(INDEX_FILE)
}

pub fn item_path(kind: &StoreKind, root: &Path, id: &str) -> PathBuf {
    store_dir(kind, root).join(format!("{id}.{}", kind.ext))
}

pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        hash ^= u64::from(*b);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

pub fn content_id(bytes: &[u8]) -> String {
    format!("{:016x}", fnv1a64(bytes))
}

/// Accepts only ids produced by `content_id`, so an id can never escape the store directory.
pub fn is_valid_id(id: &str) -> bool {
    id.len() == 16
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `#RRGGBB` or `#RRGGBBAA`.
pub fn is_valid_hex_color(raw: &str) -> bool {
    let Some(hex) = raw.strip_prefix('#') else {
        return false;
    };
    matches!(hex.len(), 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit())
}

fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    static NEXT_WRITE: AtomicUsize = AtomicUsize::new(0);
    let write_id = NEXT_WRITE.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let tmp = path.with_file_name(format!("{file_name}.{}.{write_id}.tmp", std::process::id()));
    let result = fs::write(&tmp, bytes).and_then(|()| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(test)]
thread_local! {
    pub static FAIL_NEXT_INDEX_WRITE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn write_index(kind: &StoreKind, root: &Path, bytes: &[u8]) -> io::Result<()> {
    #[cfg(test)]
    if FAIL_NEXT_INDEX_WRITE.with(|f| f.replace(false)) {
        return Err(io::Error::other("injected index write failure"));
    }
    atomic_write(&index_path(kind, root), bytes)
}

/// Rebuilds index entries from the stored files, oldest first. Files whose content fails the
/// structural check are skipped; an I/O error aborts the rebuild so no entry is dropped from an
/// index that gets written afterwards.
fn scan_files(kind: &StoreKind, root: &Path) -> io::Result<Vec<ItemMeta>> {
    let dir = match fs::read_dir(store_dir(kind, root)) {
        Ok(dir) => dir,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let suffix = format!(".{}", kind.ext);
    let mut out = Vec::new();
    for entry in dir {
        let entry = entry?;
        let path = entry.path();
        let Some(id) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_suffix(&suffix))
            .filter(|id| is_valid_id(id))
            .map(str::to_string)
        else {
            continue;
        };
        let Ok(text) = String::from_utf8(fs::read(&path)?) else {
            continue;
        };
        let Ok((name, author)) = (kind.validate)(&text) else {
            continue;
        };
        let imported_at = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        out.push(ItemMeta {
            id,
            name,
            author,
            bytes: text.len() as u64,
            imported_at,
            source: None,
        });
    }
    out.sort_by(|a, b| {
        a.imported_at
            .cmp(&b.imported_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(out)
}

/// Current entries whose file is present. The index is the source of truth; when it is missing
/// or its content does not parse, the entries are rebuilt from the files. Any other read error is
/// returned so a caller never overwrites an index it could not read.
fn load_entries(kind: &StoreKind, root: &Path) -> io::Result<Vec<ItemMeta>> {
    let entries = match fs::read(index_path(kind, root)) {
        Ok(content) => match serde_json::from_slice::<Vec<ItemMeta>>(&content) {
            Ok(entries) => entries,
            Err(_) => scan_files(kind, root)?,
        },
        Err(e) if e.kind() == io::ErrorKind::NotFound => scan_files(kind, root)?,
        Err(e) => return Err(e),
    };
    let mut out: Vec<ItemMeta> = Vec::with_capacity(entries.len());
    for entry in entries {
        if is_valid_id(&entry.id)
            && item_path(kind, root, &entry.id).is_file()
            && !out.iter().any(|e| e.id == entry.id)
        {
            out.push(entry);
        }
    }
    Ok(out)
}

/// Entries for display; an index that cannot be read yields an empty list.
pub fn list(kind: &StoreKind, root: &Path) -> Vec<ItemMeta> {
    load_entries(kind, root).unwrap_or_default()
}

/// An item is usable when its file is in the store, independent of the index.
pub fn exists(kind: &StoreKind, root: &Path, id: &str) -> bool {
    is_valid_id(id) && item_path(kind, root, id).is_file()
}

pub fn read(kind: &StoreKind, root: &Path, id: &str) -> Result<String, StoreError> {
    if !exists(kind, root, id) {
        return Err(StoreError::new("notFound", id.to_string()));
    }
    fs::read_to_string(item_path(kind, root, id)).map_err(|e| StoreError::new("notFound", e.to_string()))
}

/// Validates and stores `text`. On any failure the index and the files it lists are left
/// exactly as before, so the caller can retry.
pub fn import(
    kind: &StoreKind,
    root: &Path,
    text: &str,
    now_ms: u64,
    source: Option<ItemSource>,
) -> Result<ImportOutcome, StoreError> {
    let (name, author) = (kind.validate)(text)?;
    if let Some(src) = &source {
        src.validate()?;
    }
    let id = content_id(text.as_bytes());

    let save_failed = |e: io::Error| StoreError::new("saveFailed", e.to_string());
    let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut entries = load_entries(kind, root).map_err(save_failed)?;
    if let Some(pos) = entries.iter().position(|e| e.id == id) {
        // Identical content: keep the entry, recording the plaza source when it arrives with one.
        if source.is_some() && entries[pos].source != source {
            entries[pos].source = source;
            if let Ok(index_json) = serde_json::to_string_pretty(&entries) {
                let _ = write_index(kind, root, index_json.as_bytes());
            }
        }
        return Ok(ImportOutcome {
            skin: entries[pos].clone(),
            duplicate: true,
        });
    }

    fs::create_dir_all(store_dir(kind, root)).map_err(save_failed)?;

    let path = item_path(kind, root, &id);
    let file_was_present = path.is_file();
    atomic_write(&path, text.as_bytes()).map_err(save_failed)?;

    let meta = ItemMeta {
        id,
        name,
        author,
        bytes: text.len() as u64,
        imported_at: now_ms,
        source,
    };
    entries.push(meta.clone());
    let index_json =
        serde_json::to_string_pretty(&entries).map_err(|e| StoreError::new("saveFailed", e.to_string()))?;
    if let Err(e) = write_index(kind, root, index_json.as_bytes()) {
        if !file_was_present {
            let _ = fs::remove_file(&path);
        }
        return Err(save_failed(e));
    }

    Ok(ImportOutcome {
        skin: meta,
        duplicate: false,
    })
}

/// Deletes the item's file and drops it from the index. The file goes first: a failed delete
/// leaves everything as it was, and an index that still lists a missing file skips it on load.
pub fn remove(kind: &StoreKind, root: &Path, id: &str) -> Result<(), StoreError> {
    if !exists(kind, root, id) {
        return Err(StoreError::new("notFound", id.to_string()));
    }
    let _guard = STORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let entries = load_entries(kind, root).map_err(|e| StoreError::new("deleteFailed", e.to_string()))?;
    fs::remove_file(item_path(kind, root, id)).map_err(|e| StoreError::new("deleteFailed", e.to_string()))?;
    let kept: Vec<ItemMeta> = entries.into_iter().filter(|e| e.id != id).collect();
    if let Ok(index_json) = serde_json::to_string_pretty(&kept) {
        let _ = write_index(kind, root, index_json.as_bytes());
    }
    Ok(())
}

#[cfg(test)]
pub mod test_support {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// A fresh directory under the system temp dir, removed on drop.
    pub struct TempRoot(PathBuf);

    impl TempRoot {
        pub fn new(tag: &str) -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let dir = std::env::temp_dir().join(format!(
                "tapwhisker-store-test-{}-{}-{}",
                tag,
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        pub fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}
