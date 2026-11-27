/*
 * Workshop plaza window: browses the KuroCat workshop plaza (workshop.kurocat.cc) and installs
 * skins, keyboard themes and accessories on the user's click. Nothing is downloaded without one;
 * every item shows its author and links back to the plaza.
 */
import './plaza.css';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { applyDomTranslations, setActiveLocale, t } from './i18n';
import { parseKeyboardTheme, type KeyboardThemeColors } from './keyboardTheme';
import {
  accessoryDecoration,
  buildAccessoryText,
  normalizeAccessoryPng,
  type AccessoryDecoration,
} from './workshopAccessory';
import {
  WorkshopPreview,
  drawKeyboardCard,
  parseWorkshopSkin,
  renderWorkshopThumbnail,
  withExtraDecorations,
  workshopTemplateSkin,
} from './workshop/workshopEngine';

const ORIGIN = 'https://workshop.kurocat.cc/';
/** Plaza pages per tab, for the "open on the plaza" links. */
const PLAZA_PAGES = { skins: `${ORIGIN}#plaza`, keyboards: `${ORIGIN}#keyboards`, accessories: `${ORIGIN}#accessories` };

type Tab = 'skins' | 'keyboards' | 'accessories';

interface PlazaBase {
  slug: string;
  title: string;
  author: string;
  authorUrl?: string;
  description?: string;
  tags?: string[];
  sizeBytes?: number;
}

interface PlazaSkin extends PlazaBase {
  skinPath: string;
  previewPath?: string | null;
  paletteSummary?: string[];
}

interface PlazaKeyboard extends PlazaBase {
  keyboardPath: string;
  colors?: Record<string, unknown>;
}

interface PlazaAccessory extends PlazaBase {
  pngPath: string;
  anchor: string;
  offsetX?: number;
  offsetY?: number;
  scale?: number;
  rotation?: number;
}

type PlazaItem = PlazaSkin | PlazaKeyboard | PlazaAccessory;

interface ItemSource {
  slug: string;
  url: string;
  authorUrl: string;
}

interface StoredMeta {
  id: string;
  name: string;
  source?: ItemSource;
}

interface ImportOutcome {
  skin: StoredMeta;
  duplicate: boolean;
}

interface SettingsSlice {
  language?: string;
  workshopSkinId?: string | null;
  keyboardThemeId?: string | null;
  workshopAccessoryIds?: string[];
}

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
};

const gridEl = $('grid');
const searchEl = $<HTMLInputElement>('search');
const listStatusEl = $('list-status');
const btnAll = $<HTMLButtonElement>('btn-all');
const previewEmptyEl = $('preview-empty');
const titleEl = $('d-title');
const authorEl = $('d-author');
const descEl = $('d-desc');
const tagsEl = $('d-tags');
const btnInstall = $<HTMLButtonElement>('btn-install');
const statusEl = $('status');

const preview = new WorkshopPreview($<HTMLCanvasElement>('preview'));

let tab: Tab = 'skins';
const items: Record<Tab, PlazaItem[]> = { skins: [], keyboards: [], accessories: [] };
/** Stored items that came from the plaza, by tab and slug. */
const installed: Record<Tab, Map<string, StoredMeta>> = {
  skins: new Map(),
  keyboards: new Map(),
  accessories: new Map(),
};
let settings: SettingsSlice = {};
let selected: PlazaItem | null = null;
let busy = false;
let detailSeq = 0;
/** Downloaded file text (skins, keyboards) or PNG base64 (accessories), by URL. */
const downloads = new Map<string, string>();
/** Rendered skin thumbnails (data URLs) by slug. */
const skinThumbs = new Map<string, string>();
const THUMB_PARALLEL = 3;
let thumbsRunning = 0;
/** A card waiting for its picture: the plaza preview image when there is one, else a render. */
const thumbQueue: Array<{ item: PlazaSkin; img: HTMLImageElement; dots: HTMLElement; previewUrl?: string }> = [];

/** Renders queued skin thumbnails, a few downloads at a time. */
function pumpThumbs(): void {
  while (thumbsRunning < THUMB_PARALLEL && thumbQueue.length > 0) {
    const job = thumbQueue.shift();
    if (!job) break;
    if (job.previewUrl) {
      job.img.onload = () => {
        job.img.hidden = false;
        job.dots.hidden = true;
      };
      job.img.src = job.previewUrl;
      continue;
    }
    thumbsRunning++;
    void (async () => {
      try {
        let url = skinThumbs.get(job.item.slug);
        if (!url) {
          const parsed = parseWorkshopSkin(await fetchText(assetUrl(job.item.skinPath)));
          if (!parsed.ok) throw new Error(parsed.detail);
          url = await renderWorkshopThumbnail(parsed.skin);
          skinThumbs.set(job.item.slug, url);
        }
        job.img.src = url;
        job.img.hidden = false;
        job.dots.hidden = true;
      } catch {
        // the palette dots stay
      } finally {
        thumbsRunning--;
        pumpThumbs();
      }
    })();
  }
}

/** Queues a skin card's thumbnail once the card scrolls near the view. */
const thumbObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      thumbObserver.unobserve(entry.target);
      const job = (entry.target as HTMLElement & { thumbJob?: (typeof thumbQueue)[number] }).thumbJob;
      if (job) {
        thumbQueue.push(job);
        pumpThumbs();
      }
    }
  },
  { root: document.getElementById('grid'), rootMargin: '160px' },
);

// ---------------------------------------------------------------------------------------------
// Helpers

function assetUrl(path: string): string {
  const url = new URL(path, ORIGIN).href;
  if (!url.startsWith(ORIGIN)) throw new Error(`unexpected asset path ${path}`);
  return url;
}

function itemUrl(kind: Tab, item: PlazaItem): string {
  if (kind === 'skins') return assetUrl((item as PlazaSkin).skinPath);
  if (kind === 'keyboards') return assetUrl((item as PlazaKeyboard).keyboardPath);
  return assetUrl((item as PlazaAccessory).pngPath);
}

function sourceOf(kind: Tab, item: PlazaItem): ItemSource {
  const authorUrl = typeof item.authorUrl === 'string' && item.authorUrl.startsWith('https://') ? item.authorUrl : '';
  return { slug: item.slug, url: itemUrl(kind, item), authorUrl };
}

function errorText(err: unknown): string {
  if (err && typeof err === 'object' && 'detail' in err) {
    const e = err as { code?: unknown; detail?: unknown };
    return `${String(e.code ?? '')} ${String(e.detail ?? '')}`.trim();
  }
  return err instanceof Error ? err.message : String(err ?? '');
}

/** `9 KB` below 1 MB, else `5.5 MB`. */
function formatSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function setStatus(kind: 'info' | 'error' | 'success', text: string): void {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', kind === 'error');
  statusEl.classList.toggle('success', kind === 'success');
}

function openExternal(url: string): void {
  if (url.startsWith('https://')) void invoke('open_release_page', { url }).catch(() => {});
}

async function fetchText(url: string): Promise<string> {
  const cached = downloads.get(url);
  if (cached !== undefined) return cached;
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  downloads.set(url, text);
  return text;
}

async function fetchPngBase64(url: string): Promise<string> {
  const cached = downloads.get(url);
  if (cached !== undefined) return cached;
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const blob = await res.blob();
  const b64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? '').replace(/^data:[^;]+;base64,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(blob);
  });
  // Sized like a workshop sticker, which the plaza placement values are tuned for.
  const sticker = await normalizeAccessoryPng(b64);
  downloads.set(url, sticker);
  return sticker;
}

function keyboardColors(item: PlazaKeyboard, text?: string): KeyboardThemeColors | null {
  const parsed = parseKeyboardTheme(text ?? JSON.stringify({ name: item.title || item.slug, colors: item.colors ?? {} }));
  return parsed.ok ? parsed.colors : null;
}

// ---------------------------------------------------------------------------------------------
// Loading

async function loadIndexes(): Promise<void> {
  listStatusEl.classList.remove('error');
  listStatusEl.textContent = t('plaza.loading');
  try {
    const get = async (path: string) => {
      const res = await fetch(`${ORIGIN}${path}`, { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json() as Promise<Record<string, unknown>>;
    };
    const [skins, keyboards, accessories] = await Promise.all([
      get('community/index.json'),
      get('community-keyboards/index.json'),
      get('community-accessories/index.json'),
    ]);
    const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
    items.skins = list<PlazaSkin>(skins.skins).filter((i) => i && typeof i.slug === 'string' && typeof i.skinPath === 'string');
    items.keyboards = list<PlazaKeyboard>(keyboards.keyboards).filter(
      (i) => i && typeof i.slug === 'string' && typeof i.keyboardPath === 'string',
    );
    items.accessories = list<PlazaAccessory>(accessories.accessories).filter(
      (i) => i && typeof i.slug === 'string' && typeof i.pngPath === 'string' && typeof i.anchor === 'string',
    );
    listStatusEl.textContent = '';
  } catch (err) {
    listStatusEl.classList.add('error');
    listStatusEl.textContent = t('plaza.load_failed', { detail: errorText(err) });
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn';
    retry.textContent = t('plaza.retry');
    retry.addEventListener('click', () => void loadIndexes().then(render), { once: true });
    listStatusEl.append(' ', retry);
  }
}

async function loadInstalled(): Promise<void> {
  const [skins, keyboards, accessories, s] = await Promise.all([
    invoke<StoredMeta[]>('list_workshop_skins').catch(() => []),
    invoke<StoredMeta[]>('list_keyboard_themes').catch(() => []),
    invoke<StoredMeta[]>('list_workshop_accessories').catch(() => []),
    invoke<SettingsSlice>('get_settings').catch(() => ({}) as SettingsSlice),
  ]);
  const byslug = (list: StoredMeta[]) => {
    const m = new Map<string, StoredMeta>();
    for (const meta of list) if (meta.source?.slug) m.set(meta.source.slug, meta);
    return m;
  };
  installed.skins = byslug(skins);
  installed.keyboards = byslug(keyboards);
  installed.accessories = byslug(accessories);
  settings = s;
}

// ---------------------------------------------------------------------------------------------
// Rendering

function inUse(kind: Tab, item: PlazaItem): boolean {
  const meta = installed[kind].get(item.slug);
  if (!meta) return false;
  if (kind === 'skins') return settings.workshopSkinId === meta.id;
  if (kind === 'keyboards') return settings.keyboardThemeId === meta.id;
  return (settings.workshopAccessoryIds ?? []).includes(meta.id);
}

function visibleItems(): PlazaItem[] {
  const q = searchEl.value.trim().toLowerCase();
  if (!q) return items[tab];
  return items[tab].filter((i) =>
    [i.title, i.author, i.description ?? '', ...(i.tags ?? [])].some((f) => String(f).toLowerCase().includes(q)),
  );
}

function renderCard(item: PlazaItem): HTMLButtonElement {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'plaza-card';
  card.dataset.slug = item.slug;
  card.classList.toggle('selected', selected?.slug === item.slug);
  const thumb = document.createElement('div');
  thumb.className = 'card-thumb';
  if (tab === 'skins') {
    // A plaza preview image, else the skin itself drawn when the card comes into view; the
    // palette dots show until then.
    const skin = item as PlazaSkin;
    thumb.classList.add('card-thumb-skin');
    const sw = document.createElement('div');
    sw.className = 'card-swatches';
    for (const hex of (skin.paletteSummary ?? []).slice(0, 5)) {
      const dot = document.createElement('span');
      dot.style.background = String(hex).slice(0, 7);
      sw.appendChild(dot);
    }
    const img = document.createElement('img');
    img.alt = skin.title;
    img.hidden = true;
    thumb.append(sw, img);
    const cached = skinThumbs.get(skin.slug);
    if (cached) {
      img.src = cached;
      img.hidden = false;
      sw.hidden = true;
    } else {
      const previewUrl = typeof skin.previewPath === 'string' && skin.previewPath ? assetUrl(skin.previewPath) : undefined;
      (card as HTMLElement & { thumbJob?: (typeof thumbQueue)[number] }).thumbJob = { item: skin, img, dots: sw, previewUrl };
      thumbObserver.observe(card);
    }
  } else if (tab === 'keyboards') {
    const colors = keyboardColors(item as PlazaKeyboard);
    if (colors) {
      const c = document.createElement('canvas');
      c.width = 280;
      c.height = 124;
      c.style.width = '140px';
      try {
        const ctx = c.getContext('2d');
        if (ctx) drawKeyboardCard(ctx, colors);
      } catch {
        // thumbnail stays empty
      }
      thumb.appendChild(c);
    }
  } else {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.alt = item.title;
    img.src = itemUrl('accessories', item);
    thumb.appendChild(img);
  }
  if (installed[tab].has(item.slug)) {
    const badge = document.createElement('span');
    const using = inUse(tab, item);
    badge.className = using ? 'card-badge in-use' : 'card-badge';
    badge.textContent = t(using ? (tab === 'accessories' ? 'plaza.badge_worn' : 'plaza.badge_in_use') : 'plaza.badge_installed');
    thumb.appendChild(badge);
  }
  const title = document.createElement('span');
  title.className = 'card-title';
  title.textContent = item.title || item.slug;
  const author = document.createElement('span');
  author.className = 'card-author';
  author.textContent = item.author ? t('plaza.by', { author: item.author }) : '';
  card.append(thumb, title, author);
  return card;
}

function render(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  for (const k of ['skins', 'keyboards', 'accessories'] as const) {
    $(`count-${k}`).textContent = items[k].length ? String(items[k].length) : '';
  }
  gridEl.textContent = '';
  thumbObserver.disconnect();
  thumbQueue.length = 0;
  const list = visibleItems();
  if (list.length === 0 && items[tab].length > 0) {
    const empty = document.createElement('p');
    empty.className = 'plaza-empty';
    empty.textContent = t('plaza.no_match');
    gridEl.appendChild(empty);
  }
  for (const item of list) gridEl.appendChild(renderCard(item));
  const missing = items[tab].filter((i) => !installed[tab].has(i.slug));
  const bytes = missing.reduce((sum, i) => sum + (typeof i.sizeBytes === 'number' ? i.sizeBytes : 0), 0);
  btnAll.textContent =
    missing.length === 0
      ? t('plaza.all_installed')
      : bytes > 0
        ? t('plaza.download_all_size', { count: missing.length, size: formatSize(bytes) })
        : t('plaza.download_all', { count: missing.length });
  btnAll.disabled = busy || missing.length === 0;
  renderActionButton();
}

function renderActionButton(): void {
  if (!selected) {
    btnInstall.hidden = true;
    return;
  }
  btnInstall.hidden = false;
  btnInstall.disabled = busy;
  const has = installed[tab].has(selected.slug);
  const using = inUse(tab, selected);
  if (tab === 'accessories') {
    btnInstall.textContent = t(using ? 'plaza.take_off' : has ? 'plaza.wear' : 'plaza.download_wear');
  } else {
    btnInstall.textContent = t(using ? 'plaza.in_use' : has ? 'plaza.use' : 'plaza.download_use');
    btnInstall.disabled = busy || using;
  }
}

// ---------------------------------------------------------------------------------------------
// Detail and preview

/** The user's current 2.5D skin with its worn accessories (minus `exceptAccessory`), else the template. */
async function baseSkinRaw(exceptAccessoryId?: string): Promise<Record<string, unknown>> {
  let raw: Record<string, unknown> = workshopTemplateSkin();
  if (settings.workshopSkinId) {
    try {
      raw = JSON.parse(await invoke<string>('get_workshop_skin', { id: settings.workshopSkinId })) as Record<string, unknown>;
    } catch {
      // template
    }
  }
  const worn: AccessoryDecoration[] = [];
  for (const id of settings.workshopAccessoryIds ?? []) {
    if (id === exceptAccessoryId) continue;
    try {
      const deco = accessoryDecoration(await invoke<string>('get_workshop_accessory', { id }));
      if (deco) worn.push(deco);
    } catch {
      // skip
    }
  }
  return withExtraDecorations(raw, worn).raw;
}

function showSkin(raw: Record<string, unknown>): boolean {
  const parsed = parseWorkshopSkin(JSON.stringify(raw));
  if (!parsed.ok) {
    preview.setSkin(null);
    previewEmptyEl.hidden = false;
    setStatus('error', t('plaza.preview_failed', { detail: parsed.detail }));
    return false;
  }
  preview.setSkin(parsed.skin);
  previewEmptyEl.hidden = true;
  return true;
}

async function showDetail(item: PlazaItem): Promise<void> {
  selected = item;
  const seq = ++detailSeq;
  titleEl.textContent = item.title || item.slug;
  authorEl.textContent = '';
  if (item.author) {
    authorEl.append(t('plaza.by', { author: item.author }));
    if (item.authorUrl && item.authorUrl.startsWith('https://')) {
      const a = document.createElement('a');
      a.href = '#';
      a.className = 'plaza-link';
      a.textContent = ` · ${t('plaza.author_page')}`;
      a.addEventListener('click', (e) => {
        e.preventDefault();
        openExternal(item.authorUrl ?? '');
      });
      authorEl.append(a);
    }
  }
  const plazaLink = document.createElement('a');
  plazaLink.href = '#';
  plazaLink.className = 'plaza-link';
  plazaLink.textContent = ` · ${t('plaza.open_on_plaza')}`;
  plazaLink.addEventListener('click', (e) => {
    e.preventDefault();
    openExternal(PLAZA_PAGES[tab]);
  });
  authorEl.append(plazaLink);
  descEl.textContent = item.description ?? '';
  tagsEl.textContent = '';
  for (const tag of item.tags ?? []) {
    const span = document.createElement('span');
    span.textContent = tag;
    tagsEl.appendChild(span);
  }
  gridEl.querySelectorAll<HTMLElement>('.plaza-card').forEach((c) => c.classList.toggle('selected', c.dataset.slug === item.slug));
  renderActionButton();
  setStatus('info', t('plaza.preview_loading'));
  const kind = tab;
  try {
    preview.setKeyboardTheme(null, 'default');
    if (kind === 'skins') {
      const text = await fetchText(itemUrl(kind, item));
      if (seq !== detailSeq) return;
      showSkin(JSON.parse(text) as Record<string, unknown>);
    } else if (kind === 'keyboards') {
      const text = await fetchText(itemUrl(kind, item));
      const base = await baseSkinRaw();
      if (seq !== detailSeq) return;
      const colors = keyboardColors(item as PlazaKeyboard, text);
      preview.setKeyboardTheme(colors, item.slug);
      showSkin(base);
    } else {
      const acc = item as PlazaAccessory;
      const png = await fetchPngBase64(itemUrl(kind, item));
      const meta = installed.accessories.get(item.slug);
      const base = await baseSkinRaw(meta?.id);
      if (seq !== detailSeq) return;
      const deco: AccessoryDecoration = {
        anchor: acc.anchor,
        offsetX: acc.offsetX ?? 0,
        offsetY: acc.offsetY ?? 0,
        scale: acc.scale ?? 1,
        rotation: acc.rotation ?? 0,
        png,
      };
      const { raw, dropped } = withExtraDecorations(base, [deco]);
      showSkin(raw);
      if (dropped > 0) {
        setStatus('error', t('plaza.accessory_full'));
        return;
      }
    }
    if (seq === detailSeq) setStatus('info', '');
  } catch (err) {
    if (seq !== detailSeq) return;
    preview.setSkin(null);
    previewEmptyEl.hidden = false;
    setStatus('error', t('plaza.download_failed', { detail: errorText(err) }));
  }
}

// ---------------------------------------------------------------------------------------------
// Install

/** Downloads and stores one item; returns its stored metadata. */
async function installItem(kind: Tab, item: PlazaItem): Promise<StoredMeta> {
  const source = sourceOf(kind, item);
  let outcome: ImportOutcome;
  if (kind === 'skins') {
    const text = await fetchText(source.url);
    outcome = await invoke<ImportOutcome>('import_workshop_skin', { content: text, source });
  } else if (kind === 'keyboards') {
    const text = await fetchText(source.url);
    outcome = await invoke<ImportOutcome>('import_keyboard_theme', { content: text, source });
  } else {
    const acc = item as PlazaAccessory;
    const png = await fetchPngBase64(source.url);
    const text = buildAccessoryText(item.title || item.slug, item.author ?? '', acc, png);
    outcome = await invoke<ImportOutcome>('import_workshop_accessory', { content: text, source });
  }
  installed[kind].set(item.slug, outcome.skin);
  return outcome.skin;
}

async function applySelected(kind: Tab, meta: StoredMeta): Promise<void> {
  if (kind === 'skins') {
    settings = { ...settings, ...(await invoke<SettingsSlice>('select_workshop_skin', { id: meta.id })) };
  } else if (kind === 'keyboards') {
    settings = { ...settings, ...(await invoke<SettingsSlice>('select_keyboard_theme', { id: meta.id })) };
  } else {
    const worn = settings.workshopAccessoryIds ?? [];
    const next = worn.includes(meta.id) ? worn.filter((id) => id !== meta.id) : [...worn, meta.id];
    settings = { ...settings, ...(await invoke<SettingsSlice>('set_worn_accessories', { ids: next })) };
  }
}

async function onAction(): Promise<void> {
  const item = selected;
  if (!item || busy) return;
  const kind = tab;
  busy = true;
  render();
  setStatus('info', t('plaza.installing'));
  try {
    const meta = installed[kind].get(item.slug) ?? (await installItem(kind, item));
    const wasWorn = kind === 'accessories' && (settings.workshopAccessoryIds ?? []).includes(meta.id);
    await applySelected(kind, meta);
    if (kind === 'accessories' && !wasWorn && !(settings.workshopAccessoryIds ?? []).includes(meta.id)) {
      setStatus('error', t('plaza.accessory_full'));
    } else {
      const key =
        kind === 'accessories' ? (wasWorn ? 'plaza.taken_off' : 'plaza.worn') : kind === 'skins' ? 'plaza.using_skin' : 'plaza.using_keyboard';
      setStatus('success', t(key, { name: item.title || item.slug }));
    }
  } catch (err) {
    setStatus('error', t('plaza.install_failed', { detail: errorText(err) }));
  } finally {
    busy = false;
    render();
  }
}

async function downloadAll(): Promise<void> {
  if (busy) return;
  const kind = tab;
  const missing = items[kind].filter((i) => !installed[kind].has(i.slug));
  if (missing.length === 0) return;
  busy = true;
  render();
  let ok = 0;
  let failed = 0;
  for (const item of missing) {
    listStatusEl.classList.remove('error');
    listStatusEl.textContent = t('plaza.downloading_n', { done: ok + failed, total: missing.length });
    try {
      await installItem(kind, item);
      ok++;
    } catch {
      failed++;
    }
  }
  busy = false;
  listStatusEl.textContent = failed
    ? t('plaza.downloaded_some', { ok, failed })
    : t('plaza.downloaded_all', { ok });
  listStatusEl.classList.toggle('error', failed > 0);
  render();
}

// ---------------------------------------------------------------------------------------------
// Wiring

document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) =>
  b.addEventListener('click', () => switchTab((b.dataset.tab as Tab) ?? 'skins')),
);

function switchTab(next: Tab): void {
  if (next === tab) return;
  tab = next;
  selected = null;
  detailSeq++;
  preview.setSkin(null);
  previewEmptyEl.hidden = false;
  titleEl.textContent = '';
  authorEl.textContent = '';
  descEl.textContent = '';
  tagsEl.textContent = '';
  setStatus('info', '');
  render();
}

gridEl.addEventListener('click', (e) => {
  const card = (e.target as HTMLElement).closest<HTMLElement>('.plaza-card');
  const slug = card?.dataset.slug;
  const item = slug ? items[tab].find((i) => i.slug === slug) : undefined;
  if (item) void showDetail(item);
});
searchEl.addEventListener('input', render);
btnAll.addEventListener('click', () => void downloadAll());
btnInstall.addEventListener('click', () => void onAction());
$('link-site').addEventListener('click', (e) => {
  e.preventDefault();
  openExternal(ORIGIN);
});

async function init(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const startTab = params.get('tab');
  if (startTab === 'keyboards' || startTab === 'accessories') tab = startTab;
  try {
    const [s, resolved] = await Promise.all([
      invoke<SettingsSlice>('get_settings'),
      invoke<string>('get_resolved_locale').catch(() => ''),
    ]);
    setActiveLocale(s.language, resolved || null);
  } catch {
    setActiveLocale(null, null);
  }
  applyDomTranslations();
  searchEl.placeholder = t('plaza.search');
  render();
  await Promise.all([loadIndexes(), loadInstalled()]);
  render();
  void listen<SettingsSlice>('tapwhisker-settings', (ev) => {
    settings = { ...settings, ...ev.payload };
    render();
  });
  void listen<string>('tapwhisker-plaza-tab', (ev) => {
    if (ev.payload === 'skins' || ev.payload === 'keyboards' || ev.payload === 'accessories') switchTab(ev.payload);
  });
}

void init();
