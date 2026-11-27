/*
 * `.kuroacc`: TapWhisker's JSON file for one KuroCat workshop plaza accessory (see
 * src-tauri/src/accessories.rs). A worn accessory becomes a workshop decoration on the 2.5D skin.
 */

/** Workshop decoration fields (spec.js `validateRawSkin` / `sanitizeForExport`). */
export interface AccessoryDecoration extends Record<string, unknown> {
  anchor: string;
  offsetX: number;
  offsetY: number;
  scale: number;
  rotation: number;
  /** Base64 PNG without the data-URL prefix. */
  png: string;
}

export interface AccessoryPlacement {
  anchor: string;
  offsetX?: number;
  offsetY?: number;
  scale?: number;
  rotation?: number;
}

const ANCHORS = new Set(['headTop', 'face', 'neck', 'tailTip']);

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** The `.kuroacc` text for a plaza accessory. */
export function buildAccessoryText(
  name: string,
  author: string,
  placement: AccessoryPlacement,
  pngBase64: string,
): string {
  return JSON.stringify({
    formatVersion: 1,
    name: name.trim().slice(0, 40),
    author: author.trim().slice(0, 40),
    anchor: placement.anchor,
    offsetX: num(placement.offsetX, 0),
    offsetY: num(placement.offsetY, 0),
    scale: num(placement.scale, 1),
    rotation: num(placement.rotation, 0),
    png: pngBase64,
  });
}

/** The decoration a stored accessory adds to a skin, or `null` when the text is not one. */
export function accessoryDecoration(text: string): AccessoryDecoration | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.png !== 'string' || typeof o.anchor !== 'string' || !ANCHORS.has(o.anchor)) return null;
  return {
    anchor: o.anchor,
    offsetX: num(o.offsetX, 0),
    offsetY: num(o.offsetY, 0),
    scale: num(o.scale, 1),
    rotation: num(o.rotation, 0),
    png: o.png,
  };
}

/** Longest side of a workshop sticker (decorations.js `processUploadedFile` `maxDim`). */
const STICKER_MAX_DIM = 220;
/** Alpha above which a pixel counts as part of the sticker when trimming. */
const TRIM_ALPHA = 12;
const TRIM_PAD = 4;

/**
 * A plaza accessory PNG as the workshop editor stores stickers: scaled down to at most 220 px on
 * its longest side, then trimmed to its opaque pixels plus 4 px. Plaza `scale` values are tuned
 * on such stickers (one image pixel draws as half a scene unit).
 */
export async function normalizeAccessoryPng(pngBase64: string): Promise<string> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('PNG decode failed'));
    img.src = `data:image/png;base64,${pngBase64}`;
  });
  const nw = img.naturalWidth || 128;
  const nh = img.naturalHeight || 128;
  const k = Math.min(1, STICKER_MAX_DIM / Math.max(nw, nh));
  const dw = Math.max(8, Math.round(nw * k));
  const dh = Math.max(8, Math.round(nh * k));
  const work = document.createElement('canvas');
  work.width = dw;
  work.height = dh;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.drawImage(img, 0, 0, dw, dh);

  const data = ctx.getImageData(0, 0, dw, dh).data;
  let minX = dw;
  let minY = dh;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      if (data[(y * dw + x) * 4 + 3] > TRIM_ALPHA) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  let out = work;
  if (maxX >= minX && maxY >= minY) {
    const tx = Math.max(0, minX - TRIM_PAD);
    const ty = Math.max(0, minY - TRIM_PAD);
    const tw = Math.min(dw - tx, maxX - minX + 1 + TRIM_PAD * 2);
    const th = Math.min(dh - ty, maxY - minY + 1 + TRIM_PAD * 2);
    out = document.createElement('canvas');
    out.width = tw;
    out.height = th;
    out.getContext('2d')?.drawImage(work, tx, ty, tw, th, 0, 0, tw, th);
  }
  return out.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
}
