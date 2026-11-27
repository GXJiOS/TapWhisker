import './style.css';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { KeyboardOrientation } from './catEngine';
import { DEFAULT_HIND_KEY_IDS, DEFAULT_TAIL_KEY_IDS } from './keyRouting';
import { DEFAULT_BUILTIN_CATS, type CatSkinConfig } from './catSkins';
import type { KeyboardLayoutId } from './keyboardLayout';
import { AccessoryCard } from './menuAccessories';
import { attachLongPressDelete } from './menuLongPressDelete';
import { KeyboardThemeCard } from './menuKeyboardThemes';
import {
  applyDomTranslations,
  isMacPlatform,
  localizeBreedName,
  normalizeLanguageSetting,
  setActiveLocale,
  t,
} from './i18n';

interface AppSettings {
  x: number | null;
  y: number | null;
  scale: number;
  opacity?: number;
  alwaysOnTop: boolean;
  clickThroughLocked: boolean;
  showKeyBubbles: boolean;
  soundEnabled: boolean;
  typingSoundEnabled?: boolean;
  autostart: boolean;
  catBreed: string;
  mcpEnabled: boolean;
  mcpPort: number;
  keyboardLayout: KeyboardLayoutId;
  keyboardOrientation: KeyboardOrientation;
  privacyPasswordGuard: boolean;
  tailKeyIds: string[];
  hindKeyIds?: string[];
  obsEnabled: boolean;
  obsPort: number;
  obsHidePet: boolean;
  liveCaptureEnabled?: boolean;
  liveChromaColor?: 'blue' | 'green' | 'magenta';
  liveHidePet?: boolean;
  headphoneMode?: 'auto' | 'on' | 'off';
  fpsCap?: number;
  language?: string;
  workshopSkinId?: string | null;
  keyboardThemeId?: string | null;
  workshopAccessoryIds?: string[];
  manualPrivacy?: boolean;
}

interface WorkshopSkinMeta {
  id: string;
  name: string;
  author: string;
  bytes: number;
  importedAt: number;
}

interface WorkshopImportOutcome {
  skin: WorkshopSkinMeta;
  duplicate: boolean;
}

interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  assetName: string | null;
  downloadUrl: string | null;
  assetSha256: string | null;
  assetSize: number | null;
  installKind: string;
  notesSummary: string;
}

interface UpdateProgressEvent {
  stage: 'checking' | 'available' | 'up_to_date' | 'downloading' | 'verifying' | 'installing' | 'error';
  message: string;
  info?: UpdateInfo | null;
}

interface AdminStatus {
  supported: boolean;
  elevated: boolean;
  macInputDiag?: boolean;
}

type MenuTabId = 'appearance' | 'interact' | 'system';

let settings: AppSettings = {
  x: null,
  y: null,
  scale: 1,
  opacity: 1,
  alwaysOnTop: true,
  clickThroughLocked: false,
  showKeyBubbles: true,
  soundEnabled: true,
  typingSoundEnabled: false,
  autostart: false,
  catBreed: 'black',
  mcpEnabled: true,
  mcpPort: 27420,
  keyboardLayout: '65',
  keyboardOrientation: 'cat',
  privacyPasswordGuard: true,
  tailKeyIds: [...DEFAULT_TAIL_KEY_IDS],
  hindKeyIds: [...DEFAULT_HIND_KEY_IDS],
  obsEnabled: false,
  obsPort: 27421,
  obsHidePet: false,
  liveCaptureEnabled: false,
  liveChromaColor: 'blue',
  liveHidePet: false,
  headphoneMode: 'off',
  fpsCap: 0,
  language: 'auto',
};

let catList: CatSkinConfig[] = [...DEFAULT_BUILTIN_CATS];
let resolvedBackendLocale: string | null = null;
let sliderDragging = false;
let opacitySliderDragging = false;
let currentAppVersion = '0.1.0';
let cachedUpdateInfo: UpdateInfo | null = null;
let updateBusy = false;
let activeTab: MenuTabId = 'appearance';
let settingsPatchSeq = 0;
let adminStatus: AdminStatus = { supported: false, elevated: false, macInputDiag: false };
let workshopSkins: WorkshopSkinMeta[] = [];
let workshopImportBusy = false;
/**
 * Counts selection actions sent from this window (select, or a settings patch that clears the
 * workshop skin). A reply sets `workshopSkinId` only when it answers the newest action, so a
 * late reply or reload can never outlive the user's latest choice.
 */
let workshopSelectionSeq = 0;

const menuEl = document.getElementById('context-menu') as HTMLDivElement;
const tabBodyEl = document.getElementById('menu-tab-body') as HTMLDivElement | null;
const breedPillsEl = document.getElementById('breed-pills') as HTMLDivElement;
const workshopPillsEl = document.getElementById('workshop-pills') as HTMLDivElement | null;
const workshopStatusEl = document.getElementById('workshop-status') as HTMLDivElement | null;
const workshopFileInputEl = document.getElementById('workshop-file-input') as HTMLInputElement | null;
/** The card's import button: imports a skin or a keyboard theme, by the open list. */
const btnWorkshopImportEl = document.getElementById('btn-dress-import') as HTMLButtonElement | null;
const kbThemePillsEl = document.getElementById('kbtheme-pills');
const kbThemeStatusEl = document.getElementById('kbtheme-status');
const kbThemeFileInputEl = document.getElementById('kbtheme-file-input') as HTMLInputElement | null;
const scaleSliderEl = document.getElementById('scale-slider') as HTMLInputElement;
const scaleValueEl = document.getElementById('scale-value') as HTMLButtonElement;
const opacitySliderEl = document.getElementById('opacity-slider') as HTMLInputElement | null;
const opacityValueEl = document.getElementById('opacity-value') as HTMLButtonElement | null;
const tailKeysCountEl = document.getElementById('tail-keys-count') as HTMLSpanElement | null;
const hindKeysCountEl = document.getElementById('hind-keys-count') as HTMLSpanElement | null;
const langSelectEl = document.getElementById('lang-select') as HTMLSelectElement | null;
const btnHeaderAdminEl = document.getElementById('btn-header-admin') as HTMLButtonElement | null;
const btnRestartAdminEl = document.getElementById('btn-restart-admin') as HTMLButtonElement | null;
const adminRestartLabelEl = document.getElementById('admin-restart-label') as HTMLSpanElement | null;
const btnMacInputDiagEl = document.getElementById('btn-mac-input-diag') as HTMLButtonElement | null;
const macInputDiagLabelEl = document.getElementById('mac-input-diag-label') as HTMLSpanElement | null;
const btnHeaderLockEl = document.getElementById('btn-header-lock') as HTMLButtonElement | null;
const mcpCardBodyEl = document.getElementById('mcp-card-body') as HTMLDivElement | null;
const obsCardBodyEl = document.getElementById('obs-card-body') as HTMLDivElement | null;
const obsPortPillEl = document.getElementById('obs-port-pill') as HTMLSpanElement | null;
const liveCardBodyEl = document.getElementById('live-card-body') as HTMLDivElement | null;
const btnCheckUpdateEl = document.getElementById('btn-check-update') as HTMLButtonElement | null;
const lockKbdEl = document.getElementById('lock-kbd') as HTMLElement | null;

function formatBreedPillLabel(cat: CatSkinConfig): string {
  const displayName = localizeBreedName(cat.id, cat.name, cat.builtin);
  if (cat.emoji) {
    return displayName.startsWith(cat.emoji) ? displayName : `${cat.emoji} ${displayName}`;
  }
  return `🐱 ${displayName}`;
}

function formatHeaderCatName(cat: CatSkinConfig): string {
  const emoji = cat.emoji || '🐱';
  const displayName = localizeBreedName(cat.id, cat.name, cat.builtin);
  const bareName =
    cat.emoji && displayName.startsWith(cat.emoji)
      ? displayName.slice(cat.emoji.length).trimStart()
      : displayName;
  return `${emoji} TapWhisker · ${bareName}`;
}

function activeWorkshopSkin(): WorkshopSkinMeta | null {
  const id = settings.workshopSkinId;
  return id ? workshopSkins.find((s) => s.id === id) ?? null : null;
}

/** Rendered skin thumbnails (data URLs) by skin id, kept while the menu window lives. */
const skinThumbs = new Map<string, string>();
const skinThumbQueue: Array<{ id: string; img: HTMLImageElement }> = [];
const SKIN_THUMB_PARALLEL = 3;
let skinThumbsRunning = 0;

/** Queues a skin tile's thumbnail once it scrolls into the visible part of the list. */
const skinThumbObserver =
  workshopPillsEl &&
  new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        skinThumbObserver?.unobserve(entry.target);
        const job = (entry.target as HTMLElement & { thumbJob?: { id: string; img: HTMLImageElement } }).thumbJob;
        if (job) skinThumbQueue.push(job);
      }
      pumpSkinThumbs();
    },
    { root: workshopPillsEl, rootMargin: '80px' },
  );

/** Draws queued skin thumbnails locally from the stored skin files, a few at a time. */
function pumpSkinThumbs(): void {
  while (skinThumbsRunning < SKIN_THUMB_PARALLEL && skinThumbQueue.length > 0) {
    const job = skinThumbQueue.shift();
    if (!job) break;
    skinThumbsRunning++;
    void (async () => {
      try {
        let url = skinThumbs.get(job.id);
        if (!url) {
          const [mod, text] = await Promise.all([
            import('./workshop/workshopEngine'),
            invoke<string>('get_workshop_skin', { id: job.id }),
          ]);
          const parsed = mod.parseWorkshopSkin(text);
          if (!parsed.ok) return;
          url = await mod.renderWorkshopThumbnail(parsed.skin, 0.8);
          skinThumbs.set(job.id, url);
        }
        job.img.src = url;
        job.img.hidden = false;
      } catch {
        // the tile keeps its placeholder
      } finally {
        skinThumbsRunning--;
        pumpSkinThumbs();
      }
    })();
  }
}

function renderWorkshopPills(): void {
  if (!workshopPillsEl) return;
  workshopPillsEl.textContent = '';
  skinThumbObserver?.disconnect();
  skinThumbQueue.length = 0;
  if (workshopSkins.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'setting-label thumb-empty';
    empty.textContent = t('menu.workshop_empty');
    workshopPillsEl.appendChild(empty);
    return;
  }
  for (const skin of workshopSkins) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'thumb-tile skin-tile';
    btn.dataset.workshopskin = skin.id;
    btn.title = skin.author ? `${skin.name} · ${skin.author}` : skin.name;
    btn.setAttribute('aria-label', skin.name);
    btn.classList.toggle('active', skin.id === settings.workshopSkinId);
    const img = document.createElement('img');
    img.alt = '';
    const cached = skinThumbs.get(skin.id);
    if (cached) {
      img.src = cached;
    } else {
      img.hidden = true;
      (btn as HTMLButtonElement & { thumbJob?: { id: string; img: HTMLImageElement } }).thumbJob = { id: skin.id, img };
      skinThumbObserver?.observe(btn);
    }
    btn.appendChild(img);
    attachLongPressDelete(btn, () => deleteWorkshopSkin(skin));
    workshopPillsEl.appendChild(btn);
  }
}

async function deleteWorkshopSkin(skin: WorkshopSkinMeta): Promise<void> {
  try {
    const list = await invoke<WorkshopSkinMeta[]>('delete_workshop_skin', { id: skin.id });
    workshopSkins = Array.isArray(list) ? list : workshopSkins.filter((s) => s.id !== skin.id);
    if (settings.workshopSkinId === skin.id) settings = { ...settings, workshopSkinId: null };
    syncUI();
    showWorkshopStatus('ok', t('menu.item_deleted', { name: skin.name }));
  } catch (err) {
    const { code, detail } = workshopErrorFrom(err);
    showWorkshopStatus('error', describeWorkshopError(code, detail));
  }
}

type WorkshopStatusKind = 'busy' | 'ok' | 'error';

function showWorkshopStatus(kind: WorkshopStatusKind, text: string, retry?: () => void): void {
  if (!workshopStatusEl) return;
  workshopStatusEl.textContent = '';
  const label = document.createElement('span');
  label.textContent = text;
  workshopStatusEl.appendChild(label);
  workshopStatusEl.style.color =
    kind === 'error' ? '#ff8a8a' : kind === 'ok' ? '#9be37a' : '#b7c0ce';
  if (retry) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'scale-value-btn';
    btn.style.marginLeft = '6px';
    btn.textContent = t('menu.workshop_retry');
    btn.addEventListener('click', retry, { once: true });
    workshopStatusEl.appendChild(btn);
  }
  workshopStatusEl.hidden = false;
}

const WORKSHOP_ERROR_CODES = new Set([
  'tooLarge',
  'invalidJson',
  'unsupportedVersion',
  'invalidSkin',
  'renderFailed',
  'saveFailed',
  'notFound',
  'deleteFailed',
]);

function describeWorkshopError(code: string, detail: string): string {
  const key = WORKSHOP_ERROR_CODES.has(code) ? code : 'unknown';
  const head = t(`menu.workshop_err_${key}`);
  return detail ? `${head}（${detail}）` : head;
}

function workshopErrorFrom(err: unknown): { code: string; detail: string } {
  if (err && typeof err === 'object' && 'code' in err) {
    const e = err as { code?: unknown; detail?: unknown };
    return { code: String(e.code ?? ''), detail: typeof e.detail === 'string' ? e.detail : '' };
  }
  return { code: 'unknown', detail: err instanceof Error ? err.message : String(err ?? '') };
}

async function refreshWorkshopSkins(): Promise<void> {
  try {
    const list = await invoke<WorkshopSkinMeta[]>('list_workshop_skins');
    workshopSkins = Array.isArray(list) ? list : [];
  } catch {
    workshopSkins = [];
  }
  syncUI();
}

/** Selects a workshop skin (or the regular cat with `null`). Returns false when the backend refused. */
async function selectWorkshopSkin(id: string | null): Promise<boolean> {
  const selectionSeq = ++workshopSelectionSeq;
  try {
    // Take only the selection from the reply: other fields in it may predate settings patches
    // this window has already applied optimistically.
    const updated = await invoke<AppSettings>('select_workshop_skin', { id });
    if (selectionSeq === workshopSelectionSeq) {
      settings = { ...settings, workshopSkinId: updated.workshopSkinId ?? null };
      syncUI();
    }
    return true;
  } catch (err) {
    const { code, detail } = workshopErrorFrom(err);
    showWorkshopStatus('error', describeWorkshopError(code, detail));
    return false;
  }
}

async function saveWorkshopSkin(text: string, downgradedStyle: string | null): Promise<void> {
  let outcome: WorkshopImportOutcome;
  try {
    outcome = await invoke<WorkshopImportOutcome>('import_workshop_skin', { content: text });
  } catch (err) {
    const { code, detail } = workshopErrorFrom(err);
    const retry = code === 'saveFailed' ? () => void runWorkshopImport(() => saveWorkshopSkin(text, downgradedStyle)) : undefined;
    showWorkshopStatus('error', describeWorkshopError(code, detail), retry);
    return;
  }
  if (!workshopSkins.some((s) => s.id === outcome.skin.id)) {
    workshopSkins = [...workshopSkins, outcome.skin];
  }
  if (!(await selectWorkshopSkin(outcome.skin.id))) return;
  const vars = { name: outcome.skin.name };
  let message = outcome.duplicate ? t('menu.workshop_duplicate', vars) : t('menu.workshop_imported', vars);
  if (downgradedStyle) {
    message += ` ${t('menu.workshop_style_downgraded', { style: downgradedStyle })}`;
  }
  showWorkshopStatus('ok', message);
}

async function runWorkshopImport(task: () => Promise<void>): Promise<void> {
  if (workshopImportBusy) return;
  workshopImportBusy = true;
  if (btnWorkshopImportEl) btnWorkshopImportEl.disabled = true;
  showWorkshopStatus('busy', t('menu.workshop_importing'));
  try {
    await task();
  } catch (err) {
    const { code, detail } = workshopErrorFrom(err);
    showWorkshopStatus('error', describeWorkshopError(code, detail));
  } finally {
    workshopImportBusy = false;
    if (btnWorkshopImportEl) btnWorkshopImportEl.disabled = false;
  }
}

/** FileReader keeps import working on the Safari 13 WebView the build still targets. */
function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsText(file);
  });
}

async function importWorkshopFile(file: File): Promise<void> {
  const mod = await import('./workshop/workshopEngine');
  if (file.size > mod.WORKSHOP_MAX_BYTES) {
    showWorkshopStatus('error', describeWorkshopError('tooLarge', `${file.size} bytes`));
    return;
  }
  const text = await readFileText(file);
  const parsed = mod.parseWorkshopSkin(text);
  if (!parsed.ok) {
    showWorkshopStatus('error', describeWorkshopError(parsed.code, parsed.detail));
    return;
  }
  await saveWorkshopSkin(text, parsed.downgradedStyle);
}

function switchTab(nextTab: MenuTabId): void {
  activeTab = nextTab;
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    const isActive = btn.dataset.tab === activeTab;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  document.querySelectorAll<HTMLElement>('[data-tab-panel]').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.tabPanel !== activeTab);
  });
  if (tabBodyEl) {
    tabBodyEl.scrollTop = 0;
  }
}

function renderFooterUpdateState(customLabel?: string, ready = false): void {
  const hint = document.getElementById('update-hint');
  const isReady = ready || Boolean(cachedUpdateInfo?.hasUpdate);
  if (btnCheckUpdateEl) {
    btnCheckUpdateEl.classList.toggle('update-ready', isReady);
  }
  if (!hint) return;
  if (customLabel) {
    hint.textContent = customLabel;
  } else if (cachedUpdateInfo?.hasUpdate) {
    hint.textContent = `⬆ ${t('menu.update_ready', { ver: cachedUpdateInfo.latestVersion })}`;
  } else {
    // No TapWhisker release feed yet: the footer shows the version and checks nothing.
    hint.textContent = `TapWhisker v${currentAppVersion}`;
  }
}

function closeMenu(): void {
  void invoke('close_context_menu');
}

function updateScaleSliderVisual(scaleVal: number): void {
  const pctNum = Math.round(Math.max(20, Math.min(150, scaleVal * 100)));
  if (scaleSliderEl) {
    scaleSliderEl.value = String(pctNum);
    const fillPct = ((pctNum - 20) / (150 - 20)) * 100;
    scaleSliderEl.style.setProperty('--pct', `${fillPct.toFixed(1)}%`);
  }
  if (scaleValueEl) {
    scaleValueEl.textContent = `${pctNum}%`;
  }
}

function normalizeOpacity(opacityVal: number | undefined): number {
  if (typeof opacityVal !== 'number' || !Number.isFinite(opacityVal)) return 1;
  const normalized = opacityVal >= 10 && opacityVal <= 100 ? opacityVal / 100 : opacityVal;
  return Math.max(0.2, Math.min(1, normalized));
}

function updateOpacitySliderVisual(opacityVal: number | undefined): void {
  const pctNum = Math.round(normalizeOpacity(opacityVal) * 100);
  if (opacitySliderEl) {
    opacitySliderEl.value = String(pctNum);
    const fillPct = ((pctNum - 20) / (100 - 20)) * 100;
    opacitySliderEl.style.setProperty('--pct', `${fillPct.toFixed(1)}%`);
  }
  if (opacityValueEl) {
    opacityValueEl.textContent = `${pctNum}%`;
  }
}

function renderBreedPills(): void {
  if (!breedPillsEl) return;
  breedPillsEl.innerHTML = '';
  for (const cat of catList) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'breed-pill';
    btn.dataset.breed = cat.id;
    const label = formatBreedPillLabel(cat);
    btn.textContent = label;
    btn.title = label;
    const accent = cat.accentColor || (cat.id === 'ragdoll' ? '#7ac7ff' : '#c8f538');
    btn.style.setProperty('--pill-accent', accent);
    btn.classList.toggle('active', !settings.workshopSkinId && cat.id === settings.catBreed);
    breedPillsEl.appendChild(btn);
  }
}

function setToggleSwitch(id: string, on: boolean): void {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.toggle('is-on', on);
  el.setAttribute('aria-checked', on ? 'true' : 'false');
}

const kbThemeCard =
  kbThemePillsEl && kbThemeStatusEl && kbThemeFileInputEl
    ? new KeyboardThemeCard(
        {
          pills: kbThemePillsEl,
          status: kbThemeStatusEl,
          fileInput: kbThemeFileInputEl,
        },
        (updated) => {
          settings = { ...settings, keyboardThemeId: updated.keyboardThemeId ?? null };
          syncUI();
        },
      )
    : null;

const accessoryPillsEl = document.getElementById('accessory-pills');
const accessoryStatusEl = document.getElementById('accessory-status');
const accessoryHintEl = document.getElementById('accessory-hint');
const accessoryCard =
  accessoryPillsEl && accessoryStatusEl && accessoryHintEl
    ? new AccessoryCard({ pills: accessoryPillsEl, status: accessoryStatusEl, hint: accessoryHintEl }, (updated) => {
        settings = { ...settings, workshopAccessoryIds: updated.workshopAccessoryIds ?? [] };
      })
    : null;

type DressTab = 'skins' | 'keyboards' | 'accessories';
const DRESS_TAB_KEY = 'tapwhisker.menuDressTab';

function readDressTab(): DressTab {
  try {
    const saved = localStorage.getItem(DRESS_TAB_KEY);
    if (saved === 'keyboards' || saved === 'accessories') return saved;
  } catch {
    // first tab
  }
  return 'skins';
}

/** The list the looks card shows: skins, keyboard themes or accessories (remembered per menu). */
let dressTab: DressTab = readDressTab();

function showDressTab(tab: DressTab): void {
  dressTab = tab;
  try {
    localStorage.setItem(DRESS_TAB_KEY, tab);
  } catch {
    // not remembered
  }
  document.querySelectorAll<HTMLButtonElement>('[data-dresstab]').forEach((btn) => {
    const on = btn.dataset.dresstab === tab;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll<HTMLElement>('[data-dresspanel]').forEach((panel) => {
    panel.hidden = panel.dataset.dresspanel !== tab;
  });
  // Accessories come only from the plaza.
  if (btnWorkshopImportEl) btnWorkshopImportEl.hidden = tab === 'accessories';
}

document.querySelectorAll<HTMLButtonElement>('[data-dresstab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.dresstab;
    if (tab === 'skins' || tab === 'keyboards' || tab === 'accessories') showDressTab(tab);
  });
});
showDressTab(dressTab);

document.getElementById('btn-dress-plaza')?.addEventListener('click', () => {
  void invoke('open_plaza_window', { tab: dressTab }).catch((err) => {
    console.warn('[plaza] could not open the window:', err);
  });
});

function syncUI(): void {
  setActiveLocale(settings.language, resolvedBackendLocale);
  applyDomTranslations();

  if (lockKbdEl) {
    lockKbdEl.textContent = isMacPlatform() ? 'Option' : 'Alt';
  }

  setToggleSwitch('sw-privacy', settings.privacyPasswordGuard !== false);
  setToggleSwitch('sw-manual-privacy', settings.manualPrivacy === true);
  setToggleSwitch('sw-bubbles', settings.showKeyBubbles);
  setToggleSwitch('sw-lock', settings.clickThroughLocked);
  setToggleSwitch('sw-sound', settings.soundEnabled);
  setToggleSwitch('sw-typing-sound', Boolean(settings.typingSoundEnabled));
  setToggleSwitch('sw-top', settings.alwaysOnTop);
  setToggleSwitch('sw-autostart', settings.autostart);
  setToggleSwitch('sw-mcp', settings.mcpEnabled);
  setToggleSwitch('sw-obs', Boolean(settings.obsEnabled));
  setToggleSwitch('sw-obs-hide', Boolean(settings.obsEnabled && settings.obsHidePet));
  setToggleSwitch('sw-live', Boolean(settings.liveCaptureEnabled));
  setToggleSwitch('sw-live-hide', Boolean(settings.liveCaptureEnabled && settings.liveHidePet));

  if (btnHeaderLockEl) {
    btnHeaderLockEl.classList.toggle('is-locked', settings.clickThroughLocked);
    btnHeaderLockEl.setAttribute('aria-pressed', settings.clickThroughLocked ? 'true' : 'false');
  }

  const adminText = t(adminStatus.elevated ? 'menu.admin_ready' : 'menu.admin_restart');
  const macDiagText = t('menu.mac_input_diag');
  const showHeaderShield = adminStatus.supported || Boolean(adminStatus.macInputDiag);
  if (btnHeaderAdminEl) {
    btnHeaderAdminEl.classList.toggle('hidden', !showHeaderShield);
    btnHeaderAdminEl.classList.toggle('is-elevated', adminStatus.supported && adminStatus.elevated);
    btnHeaderAdminEl.disabled = adminStatus.supported && adminStatus.elevated;
    btnHeaderAdminEl.dataset.action = adminStatus.supported ? 'restart-admin' : 'mac-input-diag';
    const headerTip = adminStatus.supported ? adminText : macDiagText;
    btnHeaderAdminEl.title = headerTip;
    btnHeaderAdminEl.setAttribute('aria-label', headerTip);
  }
  if (btnRestartAdminEl) {
    btnRestartAdminEl.classList.toggle('hidden', !adminStatus.supported);
    btnRestartAdminEl.classList.toggle('is-elevated', adminStatus.elevated);
    btnRestartAdminEl.disabled = adminStatus.elevated;
    btnRestartAdminEl.title = adminText;
  }
  if (adminRestartLabelEl) {
    adminRestartLabelEl.textContent = adminText;
  }
  if (btnMacInputDiagEl) {
    btnMacInputDiagEl.classList.toggle('hidden', !adminStatus.macInputDiag);
    btnMacInputDiagEl.title = macDiagText;
  }
  if (macInputDiagLabelEl) {
    macInputDiagLabelEl.textContent = macDiagText;
  }

  // Conditionally reveal MCP, OBS & Live Capture bodies only when enabled
  if (mcpCardBodyEl) {
    mcpCardBodyEl.classList.toggle('hidden', !settings.mcpEnabled);
  }
  if (obsCardBodyEl) {
    obsCardBodyEl.classList.toggle('hidden', !settings.obsEnabled);
  }
  if (obsPortPillEl) {
    obsPortPillEl.textContent = `:${settings.obsPort || 27421}`;
    obsPortPillEl.classList.toggle('hidden', !settings.obsEnabled);
  }
  if (liveCardBodyEl) {
    liveCardBodyEl.classList.toggle('hidden', !settings.liveCaptureEnabled);
  }
  const liveChromaColor =
    settings.liveChromaColor === 'green' || settings.liveChromaColor === 'magenta'
      ? settings.liveChromaColor
      : 'blue';
  document.querySelectorAll<HTMLButtonElement>('[data-livechroma]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.livechroma === liveChromaColor);
  });

  const obsHint = document.getElementById('obs-copy-hint');
  if (obsHint && !obsHint.classList.contains('copied')) {
    obsHint.textContent = t('menu.obs_hint');
  }
  const mcpHint = document.getElementById('mcp-copy-hint');
  if (mcpHint && !mcpHint.classList.contains('copied')) {
    mcpHint.textContent = t('menu.copy_mcp');
  }
  const hooksHint = document.getElementById('hooks-copy-hint');
  if (hooksHint && !hooksHint.classList.contains('copied')) {
    hooksHint.textContent = t('menu.copy_hooks');
  }
  const shortcutHint = document.getElementById('shortcut-hint');
  if (shortcutHint && !shortcutHint.classList.contains('copied')) {
    shortcutHint.textContent = t('menu.desktop_shortcut_short');
  }

  if (!sliderDragging) {
    updateScaleSliderVisual(settings.scale);
  }
  if (!opacitySliderDragging) {
    updateOpacitySliderVisual(settings.opacity);
  }

  const kbLayout: KeyboardLayoutId = settings.keyboardLayout === '108' ? '108' : '65';
  const kbOrient: KeyboardOrientation = settings.keyboardOrientation === 'viewer' ? 'viewer' : 'cat';
  document.querySelectorAll<HTMLButtonElement>('[data-kblayout]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.kblayout === kbLayout);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-kborient]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.kborient === kbOrient);
  });

  const fpsCap = settings.fpsCap === 30 ? '30' : '0';
  document.querySelectorAll<HTMLButtonElement>('[data-fpscap]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fpscap === fpsCap);
  });

  const langSetting = normalizeLanguageSetting(settings.language);
  if (langSelectEl) {
    langSelectEl.value = langSetting;
  }

  const keyCountLabel = (ids: readonly string[]) =>
    ids.length > 0 ? t('menu.tail_keys_count', { count: ids.length }) : t('menu.keys_off');
  if (tailKeysCountEl) {
    tailKeysCountEl.textContent = keyCountLabel(
      Array.isArray(settings.tailKeyIds) ? settings.tailKeyIds : DEFAULT_TAIL_KEY_IDS,
    );
  }
  if (hindKeysCountEl) {
    hindKeysCountEl.textContent = keyCountLabel(
      Array.isArray(settings.hindKeyIds) ? settings.hindKeyIds : DEFAULT_HIND_KEY_IDS,
    );
  }

  const activeCat = catList.find((c) => c.id === settings.catBreed) ?? catList[0];
  renderBreedPills();
  renderWorkshopPills();
  kbThemeCard?.setSelected(settings.keyboardThemeId);
  accessoryCard?.setState(settings.workshopAccessoryIds, Boolean(settings.workshopSkinId));
  const workshopSkin = activeWorkshopSkin();

  const headphoneMode =
    settings.headphoneMode === 'auto' || settings.headphoneMode === 'on'
      ? settings.headphoneMode
      : 'off';
  document.querySelectorAll<HTMLButtonElement>('[data-headphonemode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.headphonemode === headphoneMode);
  });
  const headerEl = document.getElementById('menu-header');
  if (headerEl && workshopSkin) {
    headerEl.textContent = `🎨 TapWhisker · ${workshopSkin.name}`;
    headerEl.style.color = '#ffb347';
  } else if (headerEl && activeCat) {
    headerEl.textContent = formatHeaderCatName(activeCat);
    headerEl.style.color = activeCat.accentColor || '#c8f538';
  }

  if (!updateBusy) {
    renderFooterUpdateState();
  }
}

/**
 * `clearWorkshopSkin` leaves the workshop skin in the same backend call (choosing a regular cat
 * or 2D/3D), so the clear and the patch can never be reordered or split.
 */
async function applySettingsPatch(patch: Partial<AppSettings>, clearWorkshopSkin = false): Promise<void> {
  const seq = ++settingsPatchSeq;
  const selectionSeq = clearWorkshopSkin ? ++workshopSelectionSeq : workshopSelectionSeq;
  settings = { ...settings, ...patch };
  if (clearWorkshopSkin) settings.workshopSkinId = null;
  syncUI();
  try {
    const updated = await invoke<AppSettings>('update_settings', { patch: settings, clearWorkshopSkin });
    if (seq !== settingsPatchSeq) return;
    // A clearing patch that is still the newest selection action is authoritative for the
    // workshop selection; otherwise this window's selection is the newer one and stays.
    const ownsSelection = clearWorkshopSkin && selectionSeq === workshopSelectionSeq;
    settings = {
      ...updated,
      workshopSkinId: ownsSelection ? updated.workshopSkinId ?? null : settings.workshopSkinId,
    };
    syncUI();
  } catch (err) {
    console.error('Failed to update settings:', err);
    if (seq !== settingsPatchSeq) return;
    // The backend rejected the change before applying any of it: show its settings again.
    try {
      settings = await invoke<AppSettings>('get_settings');
    } catch {
      // keep the local copy
    }
    syncUI();
    if (clearWorkshopSkin) {
      const { code, detail } = workshopErrorFrom(err);
      showWorkshopStatus('error', describeWorkshopError(code, detail));
    } else {
      renderFooterUpdateState(t('menu.settings_save_failed'));
    }
  }
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  document.body.removeChild(ta);
}

async function copyMcpConfig(): Promise<void> {
  const hint = document.getElementById('mcp-copy-hint');
  try {
    const jsonText = await invoke<string>('get_mcp_config');
    await copyText(jsonText);
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = t('menu.copy_mcp');
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to copy MCP config:', err);
  }
}

async function copyAgentHooksConfig(): Promise<void> {
  const hint = document.getElementById('hooks-copy-hint');
  try {
    const jsonText = await invoke<string>('get_agent_hooks_config');
    await copyText(jsonText);
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = t('menu.copy_hooks');
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to copy Agent hooks config:', err);
  }
}

async function copyObsUrl(): Promise<void> {
  const hint = document.getElementById('obs-copy-hint');
  try {
    if (!settings.obsEnabled) {
      await applySettingsPatch({ obsEnabled: true });
    }
    const url = await invoke<string>('get_obs_url');
    await copyText(url);
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.classList.remove('copied');
        hint.textContent = t('menu.obs_hint');
      }, 2000);
    }
  } catch (err) {
    console.error('Failed to copy OBS url:', err);
  }
}

async function createDesktopShortcut(): Promise<void> {
  const hint = document.getElementById('shortcut-hint');
  try {
    await invoke<string>('create_desktop_shortcut');
    if (hint) {
      hint.textContent = t('menu.created_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = t('menu.desktop_shortcut_short');
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to create shortcut:', err);
    if (hint) {
      hint.textContent = '✕';
      setTimeout(() => {
        hint.textContent = t('menu.desktop_shortcut_short');
      }, 1800);
    }
  }
}

async function triggerManualUpdateCheck(): Promise<void> {
  if (updateBusy) return;
  if (cachedUpdateInfo?.hasUpdate) {
    if (cachedUpdateInfo.downloadUrl) {
      updateBusy = true;
      renderFooterUpdateState(t('menu.checking_short'), true);
      closeMenu();
      try {
        await invoke('install_update', { info: cachedUpdateInfo });
      } catch {
        updateBusy = false;
        renderFooterUpdateState();
      }
      return;
    }
    if (cachedUpdateInfo.releaseUrl) {
      void invoke('open_release_page', { url: cachedUpdateInfo.releaseUrl });
      closeMenu();
      return;
    }
  }

  updateBusy = true;
  renderFooterUpdateState(t('menu.checking_short'), false);
  try {
    const info = await invoke<UpdateInfo>('check_for_update');
    updateBusy = false;
    if (info.hasUpdate) {
      cachedUpdateInfo = info;
      renderFooterUpdateState(`⬆ ${t('menu.update_ready', { ver: info.latestVersion })}`, true);
    } else {
      cachedUpdateInfo = info;
      renderFooterUpdateState(`✓ v${info.currentVersion}`, false);
      setTimeout(() => {
        renderFooterUpdateState();
      }, 2200);
    }
  } catch {
    updateBusy = false;
    renderFooterUpdateState('⚠ Retry', false);
    setTimeout(() => {
      renderFooterUpdateState();
    }, 2200);
  }
}

async function bootstrap(): Promise<void> {
  if (isMacPlatform()) {
    const shortcutBtn = document.getElementById('btn-desktop-shortcut');
    if (shortcutBtn) shortcutBtn.classList.add('hidden');
    const actionRow = document.getElementById('sys-action-row');
    if (actionRow) actionRow.classList.add('single-action');
  }

  let resolveInitReady!: () => void;
  const initReadyPromise = new Promise<void>((resolve) => {
    resolveInitReady = resolve;
  });

  // The file chooser has to open inside the click handler itself (user activation).
  btnWorkshopImportEl?.addEventListener('click', () => {
    if (dressTab === 'keyboards') {
      kbThemeCard?.openImport();
      return;
    }
    if (!workshopFileInputEl || workshopImportBusy) return;
    workshopFileInputEl.value = '';
    workshopFileInputEl.click();
  });
  workshopFileInputEl?.addEventListener('change', () => {
    const file = workshopFileInputEl.files?.[0];
    if (file) void runWorkshopImport(() => importWorkshopFile(file));
  });
  document.getElementById('btn-workshop-photo')?.addEventListener('click', () => {
    void invoke('open_photo_skin_window').catch((err) => {
      showWorkshopStatus('error', describeWorkshopError('unknown', workshopErrorFrom(err).detail));
    });
  });

  // Register menu click delegation immediately so fast clicks right after side-menu
  // recreation (post 25s idle destroy) are queued behind initial IPC load rather than dropped.
  menuEl.addEventListener('click', (e) => {
    const tabBtn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-tab]');
    if (tabBtn) {
      const next = tabBtn.dataset.tab;
      if (next === 'appearance' || next === 'interact' || next === 'system') {
        switchTab(next);
      }
      return;
    }

    const target = (e.target as HTMLElement).closest<HTMLElement>(
      '[data-action], [data-breed], [data-workshopskin], [data-headphonemode], [data-kblayout], [data-kborient], [data-fpscap], [data-livechroma]',
    );
    if (!target) return;

    void initReadyPromise.then(() => {
      const liveChromaAttr = target.dataset.livechroma;
      if (liveChromaAttr === 'blue' || liveChromaAttr === 'green' || liveChromaAttr === 'magenta') {
        void applySettingsPatch({ liveChromaColor: liveChromaAttr });
        return;
      }

      const fpsAttr = target.dataset.fpscap;
      if (fpsAttr === '0' || fpsAttr === '30') {
        void applySettingsPatch({ fpsCap: fpsAttr === '30' ? 30 : 0 });
        return;
      }

      const headphoneAttr = target.dataset.headphonemode;
      if (headphoneAttr === 'auto' || headphoneAttr === 'on' || headphoneAttr === 'off') {
        void applySettingsPatch({ headphoneMode: headphoneAttr });
        return;
      }

      const workshopAttr = target.dataset.workshopskin;
      if (workshopAttr) {
        void selectWorkshopSkin(workshopAttr);
        return;
      }

      const kbLayoutAttr = target.dataset.kblayout;
      if (kbLayoutAttr === '65' || kbLayoutAttr === '108') {
        void applySettingsPatch({ keyboardLayout: kbLayoutAttr });
        return;
      }

      const kbOrientAttr = target.dataset.kborient;
      if (kbOrientAttr === 'cat' || kbOrientAttr === 'viewer') {
        void applySettingsPatch({ keyboardOrientation: kbOrientAttr });
        return;
      }

      const breedAttr = target.dataset.breed;
      if (breedAttr) {
        void applySettingsPatch({ catBreed: breedAttr }, true);
        return;
      }

      switch (target.dataset.action) {
        case 'toggle-privacy':
          void applySettingsPatch({ privacyPasswordGuard: !(settings.privacyPasswordGuard !== false) });
          break;
        case 'toggle-manual-privacy':
          void applySettingsPatch({ manualPrivacy: !settings.manualPrivacy });
          break;
        case 'toggle-bubbles':
          void applySettingsPatch({ showKeyBubbles: !settings.showKeyBubbles });
          break;
        case 'toggle-lock':
          void applySettingsPatch({ clickThroughLocked: !settings.clickThroughLocked });
          closeMenu();
          break;
        case 'toggle-sound':
          void applySettingsPatch({ soundEnabled: !settings.soundEnabled });
          break;
        case 'toggle-typing-sound':
          void applySettingsPatch({ typingSoundEnabled: !settings.typingSoundEnabled });
          break;
        case 'toggle-top':
          void applySettingsPatch({ alwaysOnTop: !settings.alwaysOnTop });
          break;
        case 'toggle-autostart':
          void applySettingsPatch({ autostart: !settings.autostart });
          break;
        case 'toggle-obs': {
          const nextObs = !settings.obsEnabled;
          void applySettingsPatch({
            obsEnabled: nextObs,
            obsHidePet: nextObs ? settings.obsHidePet : false,
          });
          break;
        }
        case 'copy-obs':
          void copyObsUrl();
          break;
        case 'toggle-obs-hide': {
          const nextHide = !settings.obsHidePet;
          void applySettingsPatch({ obsHidePet: nextHide });
          if (nextHide) {
            closeMenu();
          }
          break;
        }
        case 'toggle-live-capture': {
          const nextLive = !settings.liveCaptureEnabled;
          void applySettingsPatch({
            liveCaptureEnabled: nextLive,
            liveHidePet: nextLive ? Boolean(settings.liveHidePet) : false,
          });
          break;
        }
        case 'toggle-live-hide': {
          const nextHide = !settings.liveHidePet;
          void applySettingsPatch({ liveHidePet: nextHide });
          if (nextHide) {
            closeMenu();
          }
          break;
        }
        case 'toggle-mcp':
          void applySettingsPatch({ mcpEnabled: !settings.mcpEnabled });
          break;
        case 'copy-mcp':
          void copyMcpConfig();
          break;
        case 'copy-hooks':
          void copyAgentHooksConfig();
          break;
        case 'open-key-picker':
          void invoke('open_key_picker_from_menu', {
            target: target.dataset.picktarget === 'hind' ? 'hind' : 'tail',
          });
          break;
        case 'restart-admin':
          if (adminStatus.supported && !adminStatus.elevated) {
            closeMenu();
            void invoke('restart_as_admin').catch(() => {});
          }
          break;
        case 'mac-input-diag':
          if (adminStatus.macInputDiag) {
            closeMenu();
            void invoke('diagnose_macos_input').catch(() => {});
          }
          break;
        case 'desktop-shortcut':
          void createDesktopShortcut();
          break;
        case 'reset-pos':
          void invoke('reset_position');
          closeMenu();
          break;
        case 'check-update':
          void triggerManualUpdateCheck();
          break;
        case 'quit':
          void invoke('quit_app');
          break;
      }
    });
  });

  if (langSelectEl) {
    langSelectEl.addEventListener('change', () => {
      void initReadyPromise.then(() => {
        void applySettingsPatch({ language: normalizeLanguageSetting(langSelectEl.value) });
      });
    });
  }

  let inTauri = true;
  try {
    const [loadedSettings, loadedCats, ver, cachedUpd, resolvedLoc, loadedAdmin] = await Promise.all([
      invoke<AppSettings>('get_settings'),
      invoke<CatSkinConfig[]>('get_cats'),
      invoke<string>('get_app_version'),
      invoke<UpdateInfo | null>('get_cached_update_info').catch(() => null),
      invoke<string>('get_resolved_locale').catch(() => ''),
      invoke<AdminStatus>('get_admin_status').catch(() => ({ supported: false, elevated: false })),
    ]);
    settings = loadedSettings;
    adminStatus = loadedAdmin;
    workshopSkins = await invoke<WorkshopSkinMeta[]>('list_workshop_skins').catch(() => []);
    void kbThemeCard?.refresh();
    void accessoryCard?.refresh();
    if (Array.isArray(loadedCats) && loadedCats.length > 0) {
      catList = loadedCats;
    }
    if (ver) {
      currentAppVersion = ver;
    }
    if (cachedUpd) {
      cachedUpdateInfo = cachedUpd;
    }
    if (resolvedLoc) {
      resolvedBackendLocale = resolvedLoc;
    }
  } catch (err) {
    inTauri = false;
    console.warn('Running menu outside Tauri IPC:', err);
    // Allow static browser layout verification via ?lang=en-US&tab=system&obs=1&tail=custom
    const params = new URLSearchParams(window.location.search);
    const qLang = params.get('lang');
    if (qLang) settings.language = qLang;
    if (params.get('obs') === '1') settings.obsEnabled = true;
    if (params.get('live') === '1') settings.liveCaptureEnabled = true;
    if (params.get('mcp') === '0') settings.mcpEnabled = false;
    const qBreed = params.get('breed');
    if (qBreed) settings.catBreed = qBreed;
    const qTab = params.get('tab');
    if (qTab === 'appearance' || qTab === 'interact' || qTab === 'system') activeTab = qTab;
    // Populate all 7 built-in cats for realistic layout verification outside Tauri
    catList = [
      ...DEFAULT_BUILTIN_CATS.slice(0, 2),
      { ...DEFAULT_BUILTIN_CATS[0], id: 'orange-tabby', name: '大橘猫', emoji: '🍊', accentColor: '#ff9f43' },
      { ...DEFAULT_BUILTIN_CATS[0], id: 'calico', name: '三花猫', emoji: '🌸', accentColor: '#ff7eb3' },
      { ...DEFAULT_BUILTIN_CATS[0], id: 'tuxedo', name: '奶牛猫', emoji: '🐄', accentColor: '#d0d7de' },
      { ...DEFAULT_BUILTIN_CATS[0], id: 'siamese', name: '暹罗猫', emoji: '☕', accentColor: '#c9a679' },
      DEFAULT_BUILTIN_CATS[2],
    ];
  }
  syncUI();
  renderFooterUpdateState();
  switchTab(activeTab);
  resolveInitReady();

  if (inTauri) {
    const isWin7 = await invoke<boolean>('is_win7_ulw_mode').catch(() => false);
    if (isWin7) {
      document.documentElement.classList.add('win7-ulw-mode');
    }
  }

  document.getElementById('btn-close-menu')?.addEventListener('click', () => closeMenu());

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu();
  });

  if (scaleSliderEl) {
    scaleSliderEl.addEventListener('pointerdown', () => {
      sliderDragging = true;
    });
    scaleSliderEl.addEventListener('input', () => {
      sliderDragging = true;
      const nextScale = Math.max(0.2, Math.min(1.5, Number(scaleSliderEl.value) / 100));
      updateScaleSliderVisual(nextScale);
      void invoke('preview_scale', { scale: nextScale }).catch(() => {});
    });
    const commitSliderScale = () => {
      sliderDragging = false;
      const nextScale = Math.max(0.2, Math.min(1.5, Number(scaleSliderEl.value) / 100));
      void applySettingsPatch({ scale: nextScale });
    };
    scaleSliderEl.addEventListener('change', commitSliderScale);
    scaleSliderEl.addEventListener('pointerup', () => {
      sliderDragging = false;
    });
    // The preview already resized the pet window; a drag cut short by the menu closing still saves.
    window.addEventListener('blur', () => {
      if (sliderDragging) commitSliderScale();
    });
  }

  if (scaleValueEl) {
    scaleValueEl.addEventListener('click', (e) => {
      e.stopPropagation();
      sliderDragging = false;
      updateScaleSliderVisual(1.0);
      void applySettingsPatch({ scale: 1.0 });
    });
  }

  if (opacitySliderEl) {
    opacitySliderEl.addEventListener('pointerdown', () => {
      opacitySliderDragging = true;
    });
    opacitySliderEl.addEventListener('input', () => {
      opacitySliderDragging = true;
      const nextOpacity = Math.max(0.2, Math.min(1.0, Number(opacitySliderEl.value) / 100));
      updateOpacitySliderVisual(nextOpacity);
      void invoke('preview_opacity', { opacity: nextOpacity }).catch(() => {});
    });
    const commitSliderOpacity = () => {
      opacitySliderDragging = false;
      const nextOpacity = Math.max(0.2, Math.min(1.0, Number(opacitySliderEl.value) / 100));
      void applySettingsPatch({ opacity: nextOpacity });
    };
    opacitySliderEl.addEventListener('change', commitSliderOpacity);
    opacitySliderEl.addEventListener('pointerup', () => {
      opacitySliderDragging = false;
    });
  }

  if (opacityValueEl) {
    opacityValueEl.addEventListener('click', (e) => {
      e.stopPropagation();
      opacitySliderDragging = false;
      updateOpacitySliderVisual(1.0);
      void invoke('preview_opacity', { opacity: 1.0 }).catch(() => {});
      void applySettingsPatch({ opacity: 1.0 });
    });
  }

  if (!inTauri) return;

  await listen<AppSettings>('tapwhisker-settings', (ev) => {
    settings = ev.payload;
    syncUI();
  });

  await listen<CatSkinConfig[]>('tapwhisker-cats', (ev) => {
    if (Array.isArray(ev.payload) && ev.payload.length > 0) {
      catList = ev.payload;
      syncUI();
    }
  });

  await listen<WorkshopSkinMeta[]>('tapwhisker-workshop-skins', (ev) => {
    workshopSkins = Array.isArray(ev.payload) ? ev.payload : [];
    syncUI();
  });

  await listen<UpdateProgressEvent>('tapwhisker-update-status', (ev) => {
    if (ev.payload.info) {
      cachedUpdateInfo = ev.payload.info;
    }
    if (ev.payload.stage === 'available' && cachedUpdateInfo?.hasUpdate) {
      updateBusy = false;
      renderFooterUpdateState();
    } else if (
      ev.payload.stage === 'downloading' ||
      ev.payload.stage === 'verifying' ||
      ev.payload.stage === 'installing'
    ) {
      updateBusy = true;
      renderFooterUpdateState(t('menu.checking_short'), true);
    } else if (ev.payload.stage === 'up_to_date' || ev.payload.stage === 'error') {
      updateBusy = false;
      renderFooterUpdateState();
    }
  });

  await listen('tapwhisker-menu-opened', async () => {
    try {
      const [latestSettings, latestCats, cachedUpd, resolvedLoc] = await Promise.all([
        invoke<AppSettings>('get_settings'),
        invoke<CatSkinConfig[]>('get_cats'),
        invoke<UpdateInfo | null>('get_cached_update_info').catch(() => null),
        invoke<string>('get_resolved_locale').catch(() => ''),
      ]);
      settings = latestSettings;
      if (Array.isArray(latestCats) && latestCats.length > 0) {
        catList = latestCats;
      }
      if (cachedUpd) {
        cachedUpdateInfo = cachedUpd;
      }
      if (resolvedLoc) {
        resolvedBackendLocale = resolvedLoc;
      }
      syncUI();
      renderFooterUpdateState();
      void refreshWorkshopSkins();
      void kbThemeCard?.refresh();
      void accessoryCard?.refresh();
      if (tabBodyEl) tabBodyEl.scrollTop = 0;
    } catch {}
  });
}

void bootstrap();
