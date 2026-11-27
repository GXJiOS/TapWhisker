/*
 * Keyboard themes: chanke17/KuroCat's `.kurokb` keyboard skin v1 (shared/KeyboardSkinSpec.hpp).
 * A theme colors the keyboard and mouse of both the 2D and the 2.5D cat.
 *
 * File: `{ formatVersion?: 1, name, author?, colors: { key, deck?, base?, keyBorder?, accent?,
 * mouseBody?, mouseBorder?, wheel?, darkText? }, tapwhisker?: {…} }`. Missing colors follow
 * upstream: deck #242429, base = deck × 0.72, keyBorder = deck at 78 %, accent #F7B329,
 * mouseBody = key, mouseBorder = base, wheel = accent, darkText from the key's luminance.
 */

export interface KeyboardThemeColors {
  mouseBody: string;
  mouseBorder: string;
  wheel: string;
  base: string;
  deck: string;
  key: string;
  keyBorder: string;
  accent: string;
  darkText: boolean;
}

export type BuiltinKeyboardThemeId = 'classicMilk' | 'midnightHacker' | 'retroCream';

/** The 2.5D renderer's own palettes (renderer.js `KB_THEMES`), with keyBorder as #RRGGBBAA. */
export const BUILTIN_KEYBOARD_THEMES: Record<BuiltinKeyboardThemeId, KeyboardThemeColors> = {
  classicMilk: {
    mouseBody: '#F4F2EC',
    mouseBorder: '#242429',
    wheel: '#F5B029',
    base: '#1A1A1F',
    deck: '#242429',
    key: '#F7F6F0',
    keyBorder: '#C7C4BDBF',
    accent: '#F7B329',
    darkText: true,
  },
  midnightHacker: {
    mouseBody: '#33363D',
    mouseBorder: '#14141A',
    wheel: '#C7F240',
    base: '#0F0F14',
    deck: '#1A1C21',
    key: '#363840',
    keyBorder: '#1C1C21F2',
    accent: '#C4F040',
    darkText: false,
  },
  retroCream: {
    mouseBody: '#E3DED1',
    mouseBorder: '#33302E',
    wheel: '#E06B3D',
    base: '#403D38',
    deck: '#615C54',
    key: '#E6E0D1',
    keyBorder: '#ADA699D9',
    accent: '#E06B3D',
    darkText: true,
  },
};

export function isBuiltinKeyboardTheme(id: string | null | undefined): id is BuiltinKeyboardThemeId {
  return id === 'classicMilk' || id === 'midnightHacker' || id === 'retroCream';
}

// ---------------------------------------------------------------------------------------------
// Colors

type Rgba = [number, number, number, number];

function parseHex(raw: unknown): Rgba | null {
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(/^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const a = m[2] ? parseInt(m[2], 16) / 255 : 1;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a];
}

function toHex([r, g, b, a]: Rgba): string {
  const h = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}${a < 1 ? h(a * 255) : ''}`.toUpperCase();
}

/** sRGB-weighted luminance in 0..1, as upstream `SkinColor::luminance`. */
function luminance([r, g, b]: Rgba): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** Mixes two colors (alpha ignored) and returns an opaque `#RRGGBB`. */
export function mixHex(a: string, b: string, t: number): string {
  const ca = parseHex(a) ?? [0, 0, 0, 1];
  const cb = parseHex(b) ?? [0, 0, 0, 1];
  const u = Math.max(0, Math.min(1, t));
  return toHex([
    ca[0] + (cb[0] - ca[0]) * u,
    ca[1] + (cb[1] - ca[1]) * u,
    ca[2] + (cb[2] - ca[2]) * u,
    1,
  ]);
}

/** The color without its alpha, as `#RRGGBB`. */
function opaque(color: string): string {
  const c = parseHex(color) ?? [0, 0, 0, 1];
  return toHex([c[0], c[1], c[2], 1]);
}

/** `color` drawn over the opaque `under`, as an opaque `#RRGGBB`. */
function over(color: string, under: string): string {
  const c = parseHex(color) ?? [0, 0, 0, 1];
  return mixHex(under, toHex([c[0], c[1], c[2], 1]), c[3]);
}

function cssWithAlpha(color: string, alpha: number): string {
  const c = parseHex(color) ?? [0, 0, 0, 1];
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${(c[3] * alpha).toFixed(3)})`;
}

// ---------------------------------------------------------------------------------------------
// Parsing

export type KeyboardThemeParseResult =
  | { ok: true; name: string; colors: KeyboardThemeColors }
  | { ok: false; code: 'invalidJson' | 'invalidSkin' | 'unsupportedVersion' | 'tooLarge'; detail: string };

/** Upstream `KeyboardSkinSpec::MaxFileBytes`; the backend enforces the same number. */
export const KEYBOARD_THEME_MAX_BYTES = 256 * 1024;

export function parseKeyboardTheme(text: string): KeyboardThemeParseResult {
  if (text.length > KEYBOARD_THEME_MAX_BYTES) {
    return { ok: false, code: 'tooLarge', detail: `${text.length} bytes` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, code: 'invalidJson', detail: err instanceof Error ? err.message : String(err) };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'invalidSkin', detail: '键盘主题文件最外层必须是 JSON 对象' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.formatVersion !== undefined) {
    const v = obj.formatVersion;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
      return { ok: false, code: 'invalidSkin', detail: 'formatVersion 必须是正整数' };
    }
    if (v > 1) return { ok: false, code: 'unsupportedVersion', detail: `formatVersion ${v}` };
  }
  const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 40) : '';
  if (!name) return { ok: false, code: 'invalidSkin', detail: '键盘主题名称 name 不能为空' };
  const cols = obj.colors;
  if (!cols || typeof cols !== 'object' || Array.isArray(cols)) {
    return { ok: false, code: 'invalidSkin', detail: '缺少键盘配色对象 colors' };
  }
  const c = cols as Record<string, unknown>;
  const pick = (k: string): string | null | 'bad' => {
    const v = c[k];
    if (v === undefined || v === null) return null;
    return parseHex(v) ? (v as string).trim().toUpperCase() : 'bad';
  };
  const fields = ['key', 'deck', 'base', 'keyBorder', 'accent', 'mouseBody', 'mouseBorder', 'wheel'] as const;
  const got: Partial<Record<(typeof fields)[number], string>> = {};
  for (const k of fields) {
    const v = pick(k);
    if (v === 'bad') return { ok: false, code: 'invalidSkin', detail: `colors.${k} 必须是 #RRGGBB 或 #RRGGBBAA` };
    if (v) got[k] = v;
  }
  if (!got.key) return { ok: false, code: 'invalidSkin', detail: '缺少键帽颜色 colors.key' };

  const key = got.key;
  const deck = got.deck ?? '#242429';
  const deckRgba = parseHex(deck) ?? [36, 36, 41, 1];
  const base = got.base ?? toHex([deckRgba[0] * 0.72, deckRgba[1] * 0.72, deckRgba[2] * 0.72, 1]);
  const keyBorder = got.keyBorder ?? toHex([deckRgba[0], deckRgba[1], deckRgba[2], 0.78]);
  const accent = got.accent ?? '#F7B329';
  const darkText =
    typeof c.darkText === 'boolean' ? c.darkText : luminance(parseHex(key) ?? [255, 255, 255, 1]) >= 0.45;
  return {
    ok: true,
    name,
    colors: {
      key,
      deck,
      base,
      keyBorder,
      accent,
      mouseBody: got.mouseBody ?? key,
      mouseBorder: got.mouseBorder ?? base,
      wheel: got.wheel ?? accent,
      darkText,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 2D keyboard and mouse palette

/** Colors the 2D engine draws its keyboard and mouse with. */
export interface KeyboardPalette2D {
  chassisShadow: string;
  chassis: string;
  chassisEdge: string;
  keybed: string;
  keyTop: string;
  keySide: string;
  modTop: string;
  modSide: string;
  accentTop: string;
  accentSide: string;
  legend: string;
  accentLegend: string;
  mouseRim: string;
  mousePalmTop: string;
  mousePalmBottom: string;
  mouseButton: string;
  mouseSeam: string;
  mouseSplit: string;
  mouseOutline: string;
  wheelHousing: string;
  wheel: string;
}

/** The 2D cat's own keyboard, drawn when no theme is selected. */
export const DEFAULT_KEYBOARD_PALETTE_2D: KeyboardPalette2D = {
  chassisShadow: '#191a1e',
  chassis: '#24262c',
  chassisEdge: '#363840',
  keybed: '#d4d6d1',
  keyTop: '#f8f8f5',
  keySide: '#d0d2cc',
  modTop: '#efefeb',
  modSide: '#c7c9c3',
  accentTop: '#f4a524',
  accentSide: '#c27a10',
  legend: '#2c2f36',
  accentLegend: '#ffffff',
  mouseRim: '#c8cac4',
  mousePalmTop: '#ecece7',
  mousePalmBottom: '#f4f4f0',
  mouseButton: '#fafaf7',
  mouseSeam: 'rgba(42, 45, 52, 0.56)',
  mouseSplit: 'rgba(42, 45, 52, 0.66)',
  mouseOutline: '#2b2d34',
  wheelHousing: '#2d2f36',
  wheel: '#6b6f78',
};

export function keyboardPalette2D(theme: KeyboardThemeColors): KeyboardPalette2D {
  const key = opaque(theme.key);
  const accent = opaque(theme.accent);
  const mouseBody = opaque(theme.mouseBody);
  const accentLight = luminance(parseHex(accent) ?? [0, 0, 0, 1]) >= 0.62;
  return {
    chassisShadow: opaque(theme.base),
    chassis: opaque(theme.deck),
    chassisEdge: mixHex(theme.deck, '#FFFFFF', 0.12),
    keybed: over(theme.keyBorder, opaque(theme.deck)),
    keyTop: key,
    keySide: mixHex(key, '#000000', 0.16),
    modTop: mixHex(key, '#000000', 0.04),
    modSide: mixHex(key, '#000000', 0.2),
    accentTop: accent,
    accentSide: mixHex(accent, '#000000', 0.22),
    legend: theme.darkText ? '#2c2f36' : '#eef0f3',
    accentLegend: accentLight ? '#2c2f36' : '#ffffff',
    mouseRim: mixHex(mouseBody, '#000000', 0.18),
    mousePalmTop: mixHex(mouseBody, '#000000', 0.03),
    mousePalmBottom: mouseBody,
    mouseButton: mixHex(mouseBody, '#FFFFFF', 0.35),
    mouseSeam: cssWithAlpha(theme.mouseBorder, 0.56),
    mouseSplit: cssWithAlpha(theme.mouseBorder, 0.66),
    mouseOutline: opaque(theme.mouseBorder),
    wheelHousing: mixHex(theme.mouseBorder, '#000000', 0.15),
    wheel: opaque(theme.wheel),
  };
}
