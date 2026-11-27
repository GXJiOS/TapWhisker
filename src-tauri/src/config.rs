use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

fn default_cat_breed() -> String {
    "black".to_string()
}

fn default_mcp_enabled() -> bool {
    true
}

fn default_privacy_password_guard() -> bool {
    true
}

fn default_mcp_port() -> u16 {
    27420
}

fn default_obs_enabled() -> bool {
    false
}

fn default_obs_port() -> u16 {
    27421
}

fn default_obs_hide_pet() -> bool {
    false
}

pub fn default_opacity() -> f64 {
    1.0
}

pub fn normalize_opacity(raw: f64) -> f64 {
    if !raw.is_finite() {
        return default_opacity();
    }
    let normalized = if raw >= 10.0 && raw <= 100.0 {
        raw / 100.0
    } else {
        raw
    };
    normalized.clamp(0.20, 1.0)
}

fn default_live_chroma_color() -> String {
    "blue".to_string()
}

pub fn normalize_live_chroma_color(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "green" => "green".to_string(),
        "magenta" => "magenta".to_string(),
        _ => "blue".to_string(),
    }
}

pub fn default_headphone_mode() -> String {
    "off".to_string()
}

pub fn normalize_headphone_mode(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "auto" => "auto".to_string(),
        "on" => "on".to_string(),
        _ => "off".to_string(),
    }
}

pub fn default_fps_cap() -> u16 {
    0
}

pub fn normalize_fps_cap(raw: u16) -> u16 {
    match raw {
        30 => 30,
        60 => 60,
        _ => 0,
    }
}

pub fn default_language() -> String {
    "auto".to_string()
}

pub fn normalize_language(raw: &str) -> String {
    crate::i18n::normalize_language_setting(raw)
}

pub fn default_keyboard_layout() -> String {
    if cfg!(feature = "layout-108") {
        "108".to_string()
    } else {
        "65".to_string()
    }
}

pub fn normalize_keyboard_layout(raw: &str) -> String {
    if raw.trim() == "108" {
        "108".to_string()
    } else {
        "65".to_string()
    }
}

pub fn default_keyboard_orientation() -> String {
    "cat".to_string()
}

pub fn normalize_keyboard_orientation(raw: &str) -> String {
    if raw.trim() == "viewer" {
        "viewer".to_string()
    } else {
        "cat".to_string()
    }
}

/// Keys the tail presses (host keyboard layout ids). An empty list turns the tail off.
pub fn default_tail_key_ids() -> Vec<String> {
    vec!["enter".to_string(), "bs".to_string(), "esc".to_string()]
}

/// Keys a hind leg presses. An empty list turns the hind legs off.
pub fn default_hind_key_ids() -> Vec<String> {
    vec!["space".to_string()]
}

/// Normalizes both limb lists; a key may belong to one limb only and the hind leg keeps it.
pub fn normalize_limb_key_ids(tail: &[String], hind: &[String]) -> (Vec<String>, Vec<String>) {
    let hind = normalize_tail_key_ids(hind);
    let tail = normalize_tail_key_ids(tail)
        .into_iter()
        .filter(|id| !hind.contains(id))
        .collect();
    (tail, hind)
}

pub fn normalize_tail_key_ids(raw: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(raw.len().min(120));
    for item in raw {
        let clean: String = item
            .trim()
            .to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
            .take(24)
            .collect();
        if !clean.is_empty() && !out.contains(&clean) {
            out.push(clean);
            if out.len() >= 120 {
                break;
            }
        }
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub x: Option<i32>,
    pub y: Option<i32>,
    #[cfg(target_os = "macos")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_id: Option<String>,
    #[cfg(windows)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub windows_display_id: Option<String>,
    pub scale: f64,
    #[serde(default = "default_opacity")]
    pub opacity: f64,
    pub always_on_top: bool,
    pub click_through_locked: bool,
    pub show_key_bubbles: bool,
    pub sound_enabled: bool,
    #[serde(default)]
    pub typing_sound_enabled: bool,
    pub autostart: bool,
    #[serde(default = "default_cat_breed")]
    pub cat_breed: String,
    #[serde(default = "default_mcp_enabled")]
    pub mcp_enabled: bool,
    #[serde(default = "default_mcp_port")]
    pub mcp_port: u16,
    #[serde(default = "default_keyboard_layout")]
    pub keyboard_layout: String,
    #[serde(default = "default_keyboard_orientation")]
    pub keyboard_orientation: String,
    #[serde(default = "default_privacy_password_guard")]
    pub privacy_password_guard: bool,
    /// Privacy mode switched on by hand (e.g. while screen sharing): same as a focused password field.
    #[serde(default)]
    pub manual_privacy: bool,
    #[serde(default = "default_tail_key_ids")]
    pub tail_key_ids: Vec<String>,
    #[serde(default = "default_hind_key_ids")]
    pub hind_key_ids: Vec<String>,
    #[serde(default = "default_obs_enabled")]
    pub obs_enabled: bool,
    #[serde(default = "default_obs_port")]
    pub obs_port: u16,
    #[serde(default = "default_obs_hide_pet")]
    pub obs_hide_pet: bool,
    #[serde(default)]
    pub live_capture_enabled: bool,
    #[serde(default = "default_live_chroma_color")]
    pub live_chroma_color: String,
    #[serde(default)]
    pub live_hide_pet: bool,
    #[serde(default = "default_headphone_mode")]
    pub headphone_mode: String,
    #[serde(default = "default_fps_cap")]
    pub fps_cap: u16,
    #[serde(default = "default_language")]
    pub language: String,
    /// Active workshop (`.kurocat`) skin id; `None` shows the regular 2D cat.
    #[serde(default)]
    pub workshop_skin_id: Option<String>,
    /// Keyboard theme: a built-in id (`keyboard_themes::BUILTIN_THEME_IDS`) or an imported
    /// `.kurokb` id; `None` draws the default keyboard.
    #[serde(default)]
    pub keyboard_theme_id: Option<String>,
    /// Workshop accessories worn on the 2.5D skin, in wearing order.
    #[serde(default)]
    pub workshop_accessory_ids: Vec<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            #[cfg(target_os = "macos")]
            display_id: None,
            #[cfg(windows)]
            windows_display_id: None,
            scale: 1.0,
            opacity: default_opacity(),
            always_on_top: true,
            click_through_locked: false,
            show_key_bubbles: true,
            sound_enabled: true,
            typing_sound_enabled: false,
            autostart: false,
            cat_breed: default_cat_breed(),
            mcp_enabled: default_mcp_enabled(),
            mcp_port: default_mcp_port(),
            keyboard_layout: default_keyboard_layout(),
            keyboard_orientation: default_keyboard_orientation(),
            privacy_password_guard: default_privacy_password_guard(),
            manual_privacy: false,
            tail_key_ids: default_tail_key_ids(),
            hind_key_ids: default_hind_key_ids(),
            obs_enabled: default_obs_enabled(),
            obs_port: default_obs_port(),
            obs_hide_pet: default_obs_hide_pet(),
            live_capture_enabled: false,
            live_chroma_color: default_live_chroma_color(),
            live_hide_pet: false,
            headphone_mode: default_headphone_mode(),
            fps_cap: default_fps_cap(),
            language: default_language(),
            workshop_skin_id: None,
            keyboard_theme_id: None,
            workshop_accessory_ids: Vec::new(),
        }
    }
}

/// TapWhisker keeps its own data directory so it never shares settings with an installed TapWhisker.
const APP_DATA_DIR_NAME: &str = "tapwhisker";

#[cfg(target_os = "macos")]
const MACOS_LAUNCH_AGENT_LABEL: &str = "com.gcdm.tapwhisker";

/// Workshop decorations per skin; worn accessories never go past it.
pub const MAX_WORN_ACCESSORIES: usize = 8;

/// Keeps accessories still in the store, once each, in order, at most `MAX_WORN_ACCESSORIES`.
pub fn normalize_accessory_ids(raw: &[String]) -> Vec<String> {
    let root = app_data_dir();
    let mut out: Vec<String> = Vec::new();
    for id in raw {
        let id = id.trim().to_ascii_lowercase();
        if out.len() < MAX_WORN_ACCESSORIES
            && !out.contains(&id)
            && crate::accessories::exists(&root, &id)
        {
            out.push(id);
        }
    }
    out
}

/// Keeps a built-in theme id or an imported theme that is still in the store.
pub fn normalize_keyboard_theme_id(raw: Option<String>) -> Option<String> {
    raw.filter(|id| {
        crate::keyboard_themes::is_builtin(id)
            || crate::keyboard_themes::exists(&app_data_dir(), id)
    })
}

pub fn normalize_workshop_skin_id(raw: Option<String>) -> Option<String> {
    raw.filter(|id| crate::workshop_skins::exists(&app_data_dir(), id))
}

pub fn app_data_dir() -> PathBuf {
    #[cfg(windows)]
    {
        let base = std::env::var("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        base.join(APP_DATA_DIR_NAME)
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        home.join("Library")
            .join("Application Support")
            .join(APP_DATA_DIR_NAME)
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let home = std::env::var("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("."));
        home.join(".config").join(APP_DATA_DIR_NAME)
    }
}

pub fn config_path() -> PathBuf {
    app_data_dir().join("settings.json")
}

pub fn load_settings() -> AppSettings {
    let path = config_path();
    if let Ok(content) = fs::read_to_string(&path) {
        if let Ok(mut parsed) = serde_json::from_str::<AppSettings>(&content) {
            parsed.scale = parsed.scale.clamp(0.20, 1.50);
            parsed.opacity = normalize_opacity(parsed.opacity);
            (parsed.tail_key_ids, parsed.hind_key_ids) =
                normalize_limb_key_ids(&parsed.tail_key_ids, &parsed.hind_key_ids);
            parsed.live_chroma_color = normalize_live_chroma_color(&parsed.live_chroma_color);
            parsed.headphone_mode = normalize_headphone_mode(&parsed.headphone_mode);
            parsed.fps_cap = normalize_fps_cap(parsed.fps_cap);
            parsed.language = normalize_language(&parsed.language);
            if !crate::cats::cat_exists(&parsed.cat_breed) {
                parsed.cat_breed = default_cat_breed();
            }
            parsed.workshop_skin_id = normalize_workshop_skin_id(parsed.workshop_skin_id.take());
            parsed.keyboard_theme_id = normalize_keyboard_theme_id(parsed.keyboard_theme_id.take());
            parsed.workshop_accessory_ids = normalize_accessory_ids(&parsed.workshop_accessory_ids);
            return parsed;
        }
    }
    AppSettings::default()
}

pub fn save_settings(settings: &AppSettings) {
    let _ = try_save_settings(settings);
}

/// Error returned to the webviews when a settings change cannot be written to disk.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSaveError {
    pub code: &'static str,
    pub detail: String,
}

impl SettingsSaveError {
    pub fn from_io(err: std::io::Error) -> Self {
        Self {
            code: "saveFailed",
            detail: err.to_string(),
        }
    }
}

pub fn try_save_settings(settings: &AppSettings) -> std::io::Result<()> {
    try_save_settings_to(&config_path(), settings)
}

pub fn try_save_settings_to(path: &Path, settings: &AppSettings) -> std::io::Result<()> {
    static NEXT_WRITE: AtomicUsize = AtomicUsize::new(0);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(std::io::Error::other)?;
    let write_id = NEXT_WRITE.fetch_add(1, Ordering::Relaxed);
    let temporary_path =
        path.with_extension(format!("json.{}.{write_id}.tmp", std::process::id()));
    let result = fs::write(&temporary_path, json).and_then(|()| fs::rename(&temporary_path, path));
    if result.is_err() {
        let _ = fs::remove_file(temporary_path);
    }
    result
}

#[cfg(windows)]
pub fn set_windows_autostart(enabled: bool) -> Result<(), String> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_SET_VALUE, REG_SZ,
    };

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    let subkey = to_wide("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    let value_name = to_wide("TapWhisker");
    let legacy_value_name = to_wide("TapWhiskerPet");

    unsafe {
        let mut hkey: HKEY = std::ptr::null_mut();
        let status = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        );
        if status != 0 {
            return Err(format!("RegOpenKeyExW failed with code {}", status));
        }

        // Clean up legacy autostart key so users upgrading from <=v4.2 never run two copies
        let _ = RegDeleteValueW(hkey, legacy_value_name.as_ptr());

        let result = if enabled {
            let exe = std::env::current_exe()
                .map_err(|e| e.to_string())?
                .to_string_lossy()
                .to_string();
            let quoted = format!("\"{}\"", exe);
            let data = to_wide(&quoted);
            let byte_len = (data.len() * std::mem::size_of::<u16>()) as u32;
            let st = RegSetValueExW(
                hkey,
                value_name.as_ptr(),
                0,
                REG_SZ,
                data.as_ptr() as *const u8,
                byte_len,
            );
            if st == 0 {
                Ok(())
            } else {
                Err(format!("RegSetValueExW failed with code {}", st))
            }
        } else {
            let _ = RegDeleteValueW(hkey, value_name.as_ptr());
            Ok(())
        };

        RegCloseKey(hkey);
        result
    }
}

#[cfg(target_os = "macos")]
pub fn set_windows_autostart(enabled: bool) -> Result<(), String> {
    let home = std::env::var("HOME").map_err(|e| e.to_string())?;
    let agents_dir = PathBuf::from(home).join("Library").join("LaunchAgents");
    let plist_path = agents_dir.join(format!("{MACOS_LAUNCH_AGENT_LABEL}.plist"));

    if enabled {
        fs::create_dir_all(&agents_dir).map_err(|e| e.to_string())?;
        let exe = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .to_string();
        let plist = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>{label}</string>
    <key>ProgramArguments</key>
    <array>
        <string>{exe}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>
"#,
            label = MACOS_LAUNCH_AGENT_LABEL,
            exe = exe
        );
        fs::write(plist_path, plist).map_err(|e| e.to_string())
    } else {
        if plist_path.exists() {
            let _ = fs::remove_file(plist_path);
        }
        Ok(())
    }
}

#[cfg(all(not(windows), not(target_os = "macos")))]
pub fn set_windows_autostart(enabled: bool) -> Result<(), String> {
    let config_root = std::env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
            PathBuf::from(home).join(".config")
        });
    let autostart_dir = config_root.join("autostart");
    let desktop_path = autostart_dir.join("tapwhisker.desktop");

    if enabled {
        fs::create_dir_all(&autostart_dir).map_err(|e| e.to_string())?;
        let exe = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .to_string();
        let entry = format!(
            "[Desktop Entry]\n\
             Type=Application\n\
             Name=TapWhisker\n\
             Comment=Minimalist desktop cat typing & mouse companion\n\
             Exec=\"{exe}\"\n\
             Icon=TapWhisker\n\
             Terminal=false\n\
             X-GNOME-Autostart-enabled=true\n",
            exe = exe.replace('"', "\\\"")
        );
        fs::write(desktop_path, entry).map_err(|e| e.to_string())
    } else {
        if desktop_path.exists() {
            let _ = fs::remove_file(desktop_path);
        }
        Ok(())
    }
}

#[cfg(windows)]
pub fn create_desktop_shortcut() -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_str = exe_path.to_string_lossy().replace('\'', "''");
    let work_dir = exe_path
        .parent()
        .map(|p| p.to_string_lossy().replace('\'', "''"))
        .unwrap_or_default();

    let script = format!(
        "$desktop = [Environment]::GetFolderPath('Desktop'); \
         $lnk = Join-Path $desktop 'TapWhisker.lnk'; \
         $ws = New-Object -ComObject WScript.Shell; \
         $s = $ws.CreateShortcut($lnk); \
         $s.TargetPath = '{exe}'; \
         $s.WorkingDirectory = '{wd}'; \
         $s.IconLocation = '{exe},0'; \
         $s.Description = 'TapWhisker Desktop Companion'; \
         $s.Save(); \
         Write-Output $lnk",
        exe = exe_str,
        wd = work_dir,
    );

    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("Failed to invoke PowerShell: {}", e))?;

    if output.status.success() {
        let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Ok(path)
    } else {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if err.is_empty() {
            "Failed to create desktop shortcut".to_string()
        } else {
            err
        })
    }
}

#[cfg(not(windows))]
pub fn create_desktop_shortcut() -> Result<String, String> {
    Ok("Desktop shortcut is managed via Applications on this OS".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limb_key_lists_are_exclusive_and_hind_wins() {
        let tail = vec!["Enter".to_string(), "space".to_string(), "bs".to_string()];
        let hind = vec!["SPACE".to_string(), "space".to_string()];
        let (tail, hind) = normalize_limb_key_ids(&tail, &hind);
        assert_eq!(tail, vec!["enter".to_string(), "bs".to_string()]);
        assert_eq!(hind, vec!["space".to_string()]);
        let (tail, hind) = normalize_limb_key_ids(&[], &[]);
        assert!(tail.is_empty() && hind.is_empty());
    }

    #[test]
    fn old_tail_mode_settings_load_with_both_lists() {
        // Settings written before the hind-leg list: `tailKeyMode` is ignored, Space moves to the hind leg.
        let old = r#"{
            "x": null, "y": null, "scale": 1.0, "alwaysOnTop": true, "clickThroughLocked": false,
            "showKeyBubbles": true, "soundEnabled": true, "autostart": false,
            "tailKeyMode": "smart", "tailKeyIds": ["enter", "space", "bs", "esc"]
        }"#;
        let mut parsed: AppSettings = serde_json::from_str(old).expect("old json should parse");
        (parsed.tail_key_ids, parsed.hind_key_ids) =
            normalize_limb_key_ids(&parsed.tail_key_ids, &parsed.hind_key_ids);
        assert_eq!(parsed.hind_key_ids, vec!["space".to_string()]);
        assert_eq!(
            parsed.tail_key_ids,
            vec!["enter".to_string(), "bs".to_string(), "esc".to_string()]
        );
        let json = serde_json::to_value(&parsed).unwrap();
        assert!(json.get("tailKeyMode").is_none());
        assert_eq!(json["hindKeyIds"], serde_json::json!(["space"]));
    }

    #[test]
    fn tail_key_ids_dedupes_and_sanitizes() {
        let raw = vec![
            "Enter".to_string(),
            " enter ".to_string(),
            "NP_0".to_string(),
            "bad-key!$".to_string(),
            "".to_string(),
        ];
        assert_eq!(
            normalize_tail_key_ids(&raw),
            vec!["enter".to_string(), "np_0".to_string(), "badkey".to_string()]
        );
    }

    #[test]
    fn legacy_settings_json_deserializes_with_tail_defaults() {
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert_eq!(parsed.tail_key_ids, default_tail_key_ids());
        assert_eq!(parsed.hind_key_ids, default_hind_key_ids());
        assert!(!parsed.typing_sound_enabled);
    }

    #[test]
    fn typing_sound_enabled_round_trips_camel_case() {
        let raw = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "typingSoundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(raw).expect("settings with typingSoundEnabled should parse");
        assert!(parsed.typing_sound_enabled);

        let serialized = serde_json::to_value(&parsed).expect("settings should serialize");
        assert_eq!(serialized.get("typingSoundEnabled").and_then(|v| v.as_bool()), Some(true));

        let round_tripped: AppSettings = serde_json::from_value(serialized).expect("round-trip should parse");
        assert!(round_tripped.typing_sound_enabled);
    }

    #[test]
    fn live_capture_defaults_normalize_and_round_trip() {
        // Legacy JSON missing liveCapture* fields deserializes with safe defaults
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert!(!parsed.live_capture_enabled);
        assert_eq!(parsed.live_chroma_color, "blue");
        assert!(!parsed.live_hide_pet);

        // Normalization accepts blue / green / magenta case-insensitively and defaults to blue
        assert_eq!(normalize_live_chroma_color("blue"), "blue");
        assert_eq!(normalize_live_chroma_color(" GREEN "), "green");
        assert_eq!(normalize_live_chroma_color("MaGeNtA"), "magenta");
        assert_eq!(normalize_live_chroma_color("red"), "blue");
        assert_eq!(normalize_live_chroma_color(""), "blue");

        // CamelCase round-trip
        let mut s = AppSettings::default();
        s.live_capture_enabled = true;
        s.live_chroma_color = normalize_live_chroma_color("MAGENTA");
        s.live_hide_pet = true;

        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(
            serialized.get("liveCaptureEnabled").and_then(|v| v.as_bool()),
            Some(true)
        );
        assert_eq!(
            serialized.get("liveChromaColor").and_then(|v| v.as_str()),
            Some("magenta")
        );
        assert_eq!(
            serialized.get("liveHidePet").and_then(|v| v.as_bool()),
            Some(true)
        );

        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert!(round_tripped.live_capture_enabled);
        assert_eq!(round_tripped.live_chroma_color, "magenta");
        assert!(round_tripped.live_hide_pet);
    }

    #[test]
    fn settings_save_reports_io_failure_and_round_trips() {
        let dir = std::env::temp_dir().join(format!(
            "tapwhisker-settings-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let mut s = AppSettings::default();
        s.workshop_skin_id = Some("0123456789abcdef".to_string());
        let path = dir.join("settings.json");
        try_save_settings_to(&path, &s).expect("writable path saves");
        let back: AppSettings =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(back.workshop_skin_id, s.workshop_skin_id);

        // A regular file where the parent directory should be makes the write fail.
        let blocker = dir.join("not-a-dir");
        fs::write(&blocker, b"x").unwrap();
        let err = try_save_settings_to(&blocker.join("settings.json"), &s).unwrap_err();
        let reported = SettingsSaveError::from_io(err);
        assert_eq!(reported.code, "saveFailed");
        assert!(!reported.detail.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn workshop_skin_id_defaults_and_round_trips() {
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert_eq!(parsed.workshop_skin_id, None);

        let mut s = AppSettings::default();
        s.workshop_skin_id = Some("0123456789abcdef".to_string());
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(
            serialized.get("workshopSkinId").and_then(|v| v.as_str()),
            Some("0123456789abcdef")
        );
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert_eq!(round_tripped.workshop_skin_id.as_deref(), Some("0123456789abcdef"));

        let cleared = serde_json::to_value(AppSettings::default()).unwrap();
        assert!(cleared.get("workshopSkinId").is_some_and(|v| v.is_null()));
    }

    #[test]
    fn keyboard_theme_id_defaults_and_keeps_builtins() {
        let legacy = r#"{"x": null, "y": null, "scale": 1.0, "alwaysOnTop": true,
            "clickThroughLocked": false, "showKeyBubbles": true, "soundEnabled": true,
            "autostart": false}"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert_eq!(parsed.keyboard_theme_id, None);
        let mut s = AppSettings::default();
        s.keyboard_theme_id = Some("midnightHacker".to_string());
        let serialized = serde_json::to_value(&s).unwrap();
        assert_eq!(
            serialized.get("keyboardThemeId").and_then(|v| v.as_str()),
            Some("midnightHacker")
        );
        assert_eq!(
            normalize_keyboard_theme_id(Some("midnightHacker".to_string())).as_deref(),
            Some("midnightHacker")
        );
        assert_eq!(normalize_keyboard_theme_id(Some("../evil".to_string())), None);
    }

    #[test]
    fn opacity_defaults_normalize_and_round_trip() {
        let legacy = r#"{
            "x": null,
            "y": null,
            "scale": 1.0,
            "alwaysOnTop": true,
            "clickThroughLocked": false,
            "showKeyBubbles": true,
            "soundEnabled": true,
            "autostart": false
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy).expect("legacy json should parse");
        assert!((parsed.opacity - 1.0).abs() < 1e-6);

        assert!((normalize_opacity(0.65) - 0.65).abs() < 1e-6);
        assert!((normalize_opacity(65.0) - 0.65).abs() < 1e-6);
        assert!((normalize_opacity(0.05) - 0.20).abs() < 1e-6);
        assert!((normalize_opacity(1.8) - 1.0).abs() < 1e-6);
        assert!((normalize_opacity(150.0) - 1.0).abs() < 1e-6);
        assert!((normalize_opacity(f64::NAN) - 1.0).abs() < 1e-6);

        let mut s = AppSettings::default();
        s.opacity = normalize_opacity(0.55);
        let serialized = serde_json::to_value(&s).expect("settings should serialize");
        assert_eq!(serialized.get("opacity").and_then(|v| v.as_f64()), Some(0.55));
        let round_tripped: AppSettings =
            serde_json::from_value(serialized).expect("round-trip should parse");
        assert!((round_tripped.opacity - 0.55).abs() < 1e-6);
    }
}
