/*
 * Update check for items installed from the KuroCat workshop plaza: each stored item that records
 * a plaza source is fetched again; when its content changed, the backend installs the new version
 * and moves the selection (or the worn slot) to it. Runs from the pet window at most once a day.
 */
import { invoke } from '@tauri-apps/api/core';
import { buildAccessoryText, normalizeAccessoryPng } from './workshopAccessory';

const ORIGIN = 'https://workshop.kurocat.cc/';
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const LAST_CHECK_KEY = 'tapwhisker.plazaUpdateCheckedAt';

interface ItemSource {
  slug: string;
  url: string;
  authorUrl?: string;
}

interface StoredMeta {
  id: string;
  name: string;
  author?: string;
  source?: ItemSource;
}

interface PlazaAccessoryPlacement {
  slug: string;
  title?: string;
  author?: string;
  anchor: string;
  offsetX?: number;
  offsetY?: number;
  scale?: number;
  rotation?: number;
}

/** FNV-1a 64-bit of the UTF-8 bytes as 16 hex chars: the backend's content id (`content_store`). */
export function contentId(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (const b of bytes) {
    lo = (lo ^ b) >>> 0;
    // (hi:lo) × 0x100000001b3 = (hi:lo) × 0x1b3 + (lo << 40), modulo 2^64.
    const loMul = lo * 0x1b3;
    const carry = Math.floor(loMul / 0x100000000);
    const newLo = loMul - carry * 0x100000000;
    hi = (Math.imul(hi, 0x1b3) + carry + (lo << 8)) >>> 0;
    lo = newLo >>> 0;
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}

function lastCheckAt(): number {
  try {
    return Number(localStorage.getItem(LAST_CHECK_KEY)) || 0;
  } catch {
    return 0;
  }
}

function markChecked(now: number): void {
  try {
    localStorage.setItem(LAST_CHECK_KEY, String(now));
  } catch {
    // the next start checks again
  }
}

async function fetchOk(url: string): Promise<Response | null> {
  if (!url.startsWith(ORIGIN)) return null;
  const res = await fetch(url, { cache: 'no-cache' });
  return res.ok ? res : null;
}

async function fetchPngBase64(res: Response): Promise<string> {
  const blob = await res.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? '').replace(/^data:[^;]+;base64,/, ''));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

/** The current file content for a stored item, or `null` when it is unavailable. */
async function latestContent(
  kind: 'skin' | 'keyboard' | 'accessory',
  meta: StoredMeta & { source: ItemSource },
  placements: Map<string, PlazaAccessoryPlacement>,
): Promise<string | null> {
  const res = await fetchOk(meta.source.url);
  if (!res) return null;
  if (kind !== 'accessory') return res.text();
  const placement = placements.get(meta.source.slug);
  if (!placement) return null;
  const png = await normalizeAccessoryPng(await fetchPngBase64(res));
  return buildAccessoryText(placement.title || meta.name, placement.author ?? meta.author ?? '', placement, png);
}

/**
 * Checks the installed plaza items when the last check is a day old (or `force`). Returns how
 * many were updated.
 */
export async function checkPlazaUpdates(force = false): Promise<number> {
  const now = Date.now();
  if (!force && now - lastCheckAt() < CHECK_EVERY_MS) return 0;
  const kinds = [
    ['skin', 'list_workshop_skins'],
    ['keyboard', 'list_keyboard_themes'],
    ['accessory', 'list_workshop_accessories'],
  ] as const;
  const stored = await Promise.all(
    kinds.map(([, cmd]) => invoke<StoredMeta[]>(cmd).catch((): StoredMeta[] => [])),
  );
  const sourced = stored.map((list) => list.filter((m): m is StoredMeta & { source: ItemSource } => Boolean(m.source)));
  if (sourced.every((list) => list.length === 0)) {
    markChecked(now);
    return 0;
  }
  const placements = new Map<string, PlazaAccessoryPlacement>();
  if (sourced[2].length > 0) {
    try {
      const res = await fetchOk(`${ORIGIN}community-accessories/index.json`);
      const index = res ? ((await res.json()) as { accessories?: PlazaAccessoryPlacement[] }) : {};
      for (const a of index.accessories ?? []) if (a && typeof a.slug === 'string') placements.set(a.slug, a);
    } catch {
      // accessories keep their current version
    }
  }
  let updated = 0;
  for (let k = 0; k < kinds.length; k++) {
    const kind = kinds[k][0];
    for (const meta of sourced[k]) {
      try {
        const content = await latestContent(kind, meta, placements);
        if (content === null || contentId(content) === meta.id) continue;
        await invoke('update_workshop_item', { kind, oldId: meta.id, content, source: meta.source });
        updated++;
      } catch (err) {
        console.warn(`[plaza-update] ${kind} ${meta.source.slug}:`, err);
      }
    }
  }
  markChecked(now);
  return updated;
}
