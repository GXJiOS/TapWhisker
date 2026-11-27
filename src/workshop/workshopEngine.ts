/*
 * TapWhisker 2.5D adapter for the KuroCat-Workshop canvas renderer (sources: ./SOURCES.md).
 *
 * `spec.js` (unmodified) and `renderer.js` (upstream plus `renderer-tapwhisker.patch`) attach
 * `window.KuroSpec` and `window.KuroRenderer`. This file feeds TapWhisker's desktop input into them and draws
 * the 360×320 workshop scene onto the pet window's 2D canvas. The per-frame update follows
 * `tickPlayModal` in the workshop's plaza.js at the pinned commit.
 */
import './spec.js';
import './renderer.js';
import { resolveKeyByVk, type KeyboardLayoutId } from '../keyboardLayout';
import { isBuiltinKeyboardTheme, type KeyboardThemeColors } from '../keyboardTheme';
import {
  makeLimbKeyConfig,
  routeKey,
  sideOfCenter,
  type LimbKeyConfig,
  type LimbSide,
} from '../keyRouting';

type Pt = { x: number; y: number };

export interface WorkshopKeycap {
  id: string;
  legend?: string;
  isSpace?: boolean;
  row: number;
  xUnits: number;
  widthUnits: number;
}

export interface ResolvedWorkshopSkin {
  name: string;
  author: string;
  renderStyle: string;
  typingStyle: string;
  colorpoint: boolean;
  decorations: Array<{ png: string }>;
  [key: string]: unknown;
}

interface FloatingBadge {
  label: string;
}

interface WorkshopRenderState {
  time: number;
  tailPhase: number;
  blinkProgress: number;
  headYaw: number;
  headPitch: number;
  headTilt: number;
  bodyTilt: number;
  eyeGazeX: number;
  eyeGazeY: number;
  huntIntensity: number;
  petHead: number;
  petBody: number;
  sleepiness: number;
  earFold: number;
  earTwitch: number;
  bodySquash: number;
  headOffsetY: number;
  hindFootActive: number;
  hindFoot: Pt;
  leftPaw: Pt;
  rightPaw: Pt;
  leftPawActive: boolean;
  rightPawActive: boolean;
  tailTypingTarget: number;
  tailTipGoal: Pt;
  keyGlow: Record<string, number>;
  dragSwingTarget: number;
  mouseOffsetX: number;
  mouseOffsetY: number;
  scruffDrag?: number;
  scruffDragVel?: number;
  floatingBadges?: FloatingBadge[];
  /** Which hind leg reaches for `hindFoot` (renderer patch, see renderer-tapwhisker.patch). */
  hindSide?: LimbSide;
}

interface KuroSpecApi {
  FORMAT_VERSION_MAX: number;
  /** Editor slider range per shape key: [min, max, default]. */
  SHAPE_RANGES: Record<string, [number, number, number]>;
  OFFICIAL_TEMPLATES: Array<{ id: string; fallback: Record<string, unknown> }>;
  validateRawSkin(raw: unknown): { ok: boolean; error: string };
  resolveSkin(raw: unknown): ResolvedWorkshopSkin;
  sanitizeForExport(raw: unknown, previewBase64?: string): Record<string, unknown>;
}

interface KuroRendererApi {
  SEAT_ANCHOR: Pt;
  MOUSE_BASE: Pt;
  LEFT_PAW_REST: Pt;
  RIGHT_PAW_REST: Pt;
  HIND_FOOT_REST: Pt;
  KEYCAPS: WorkshopKeycap[];
  createDefaultState(): WorkshopRenderState;
  triggerKeyTap(state: WorkshopRenderState, skin: ResolvedWorkshopSkin, cap?: WorkshopKeycap): void;
  triggerMouseClick(state: WorkshopRenderState, skin: ResolvedWorkshopSkin, isRight: boolean): void;
  spawnBadge(state: WorkshopRenderState, label: string, x: number, y: number): void;
  mapKeyboardEventToCap(evt: { code: string; key?: string }): WorkshopKeycap;
  findNearestKeycap(pos: Pt, skin: ResolvedWorkshopSkin): WorkshopKeycap | null;
  screenQuadPoint(u: number, v: number): Pt;
  hitTestCat(pos: Pt, skin: ResolvedWorkshopSkin, state: WorkshopRenderState): string | null;
  updateTailHover?(state: WorkshopRenderState, skin: ResolvedWorkshopSkin, pos: Pt): void;
  stepPhysicsExtras(state: WorkshopRenderState, skin: ResolvedWorkshopSkin, pose: string, dt: number): void;
  drawScene(
    ctx: CanvasRenderingContext2D,
    skin: ResolvedWorkshopSkin,
    state: WorkshopRenderState,
    /** `deskOnly` / `hideDesk`: TapWhisker renderer patch (keyboard and mouse only / cat only). */
    options: { kbTheme?: string; eyeTheme?: string; deskOnly?: boolean; hideDesk?: boolean },
  ): unknown;
  preloadDecorations(decorations: unknown): void;
  registerKeyboardTheme(id: string, colors: KeyboardThemeColors): void;
  drawKeyboardCardPreview(ctx: CanvasRenderingContext2D, colors: KeyboardThemeColors, glowId?: string): void;
}

declare global {
  interface Window {
    KuroSpec?: KuroSpecApi;
    KuroRenderer?: KuroRendererApi;
  }
}

function spec(): KuroSpecApi {
  if (!window.KuroSpec) throw new Error('KuroSpec not loaded');
  return window.KuroSpec;
}

function renderer(): KuroRendererApi {
  if (!window.KuroRenderer) throw new Error('KuroRenderer not loaded');
  return window.KuroRenderer;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------------------------
// Parsing

/** v1 spec file limit; the backend enforces the same number before saving. */
export const WORKSHOP_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Render styles whose bitmaps live in the workshop's `assets/special/`. Those bitmaps are not
 * bundled (licence unverified), so these skins draw with the standard vector cat.
 */
const BITMAP_RENDER_STYLES = new Set(['damiao', 'naimi', 'beagle']);

export type WorkshopParseErrorCode =
  | 'tooLarge'
  | 'invalidJson'
  | 'unsupportedVersion'
  | 'invalidSkin'
  | 'renderFailed';

export type WorkshopParseResult =
  | { ok: true; skin: ResolvedWorkshopSkin; downgradedStyle: string | null }
  | { ok: false; code: WorkshopParseErrorCode; detail: string };

/**
 * Validates with the workshop's `validateRawSkin`, resolves drawing data with `resolveSkin`,
 * then draws one trial frame offscreen. Any throw along the way becomes an error result.
 */
export function parseWorkshopSkin(text: string): WorkshopParseResult {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > WORKSHOP_MAX_BYTES) {
    return { ok: false, code: 'tooLarge', detail: `${bytes} bytes` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, code: 'invalidJson', detail: errorText(err) };
  }

  let skin: ResolvedWorkshopSkin;
  try {
    const verdict = spec().validateRawSkin(raw);
    if (!verdict.ok) {
      const version = (raw as { formatVersion?: unknown } | null)?.formatVersion;
      const newer =
        typeof version === 'number' && Number.isInteger(version) && version > spec().FORMAT_VERSION_MAX;
      return { ok: false, code: newer ? 'unsupportedVersion' : 'invalidSkin', detail: verdict.error };
    }
    skin = spec().resolveSkin(raw);
  } catch (err) {
    return { ok: false, code: 'invalidSkin', detail: errorText(err) };
  }

  let downgradedStyle: string | null = null;
  if (BITMAP_RENDER_STYLES.has(skin.renderStyle)) {
    downgradedStyle = skin.renderStyle;
    skin.renderStyle = 'standard';
  }

  try {
    const probe = document.createElement('canvas');
    probe.width = 180;
    probe.height = 160;
    const ctx = probe.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    renderer().drawScene(ctx, skin, renderer().createDefaultState(), {
      kbTheme: 'classicMilk',
      eyeTheme: skin.colorpoint ? 'siameseBlue' : 'neonChartreuse',
    });
    probe.width = 0;
    probe.height = 0;
  } catch (err) {
    return { ok: false, code: 'renderFailed', detail: errorText(err) };
  }

  return { ok: true, skin, downgradedStyle };
}

// ---------------------------------------------------------------------------------------------
// Desktop engine

const SCENE_W = 360;
const SCENE_H = 320;
/** Host pet-window logical size for the 65-key layout (catEngine.ts LOGICAL_W / LOGICAL_H). */
const HOST_LOGICAL_W = 420;
const HOST_LOGICAL_H = 440;
/**
 * Scene placement in host logical units: the seated cat with its keyboard and mouse is drawn at
 * the size of the 2D cat's, with the bottom centre of that group (`SCENE_ANCHOR`) on the 2D
 * group's bottom centre (`HOST_ANCHOR`). Hover and click-through follow the hit mask below.
 */
const SCENE_TO_LOGICAL = (HOST_LOGICAL_W / SCENE_W) * 1.22;
const SCENE_ANCHOR = { x: 176, y: 295 };
const HOST_ANCHOR = { x: 192, y: 406 };
const SCENE_ORIGIN_X = HOST_ANCHOR.x - SCENE_ANCHOR.x * SCENE_TO_LOGICAL;
const SCENE_ORIGIN_Y = HOST_ANCHOR.y - SCENE_ANCHOR.y * SCENE_TO_LOGICAL;

const SLEEP_AFTER_SEC = 30;
/**
 * Hit mask sent to the backend so hover / click-through follow the drawn workshop cat.
 * Cells cover the host pet rect (420×440 logical) in 10-unit squares: '2' = cat (head/body),
 * '1' = other interactive art (keyboard, mouse), '0' = click-through.
 */
const HIT_MASK_COLS = 42;
const HIT_MASK_ROWS = 44;
const HIT_MASK_INTERVAL_MS = 250;

export interface PetHitMask {
  cols: number;
  rows: number;
  cells: string;
}
const IDLE_FPS_AFTER_SEC = 4;

/** Windows virtual-key codes (what the host input hook emits) → KeyboardEvent.code. */
const VK_TO_CODE: Record<number, string> = {
  0x08: 'Backspace',
  0x09: 'Tab',
  0x0d: 'Enter',
  0x10: 'ShiftLeft',
  0x11: 'ControlLeft',
  0x12: 'AltLeft',
  0x14: 'CapsLock',
  0x1b: 'Escape',
  0x20: 'Space',
  0x25: 'ArrowLeft',
  0x26: 'ArrowUp',
  0x27: 'ArrowRight',
  0x28: 'ArrowDown',
  0x5b: 'MetaLeft',
  0x5c: 'MetaRight',
  0xa0: 'ShiftLeft',
  0xa1: 'ShiftRight',
  0xa2: 'ControlLeft',
  0xa3: 'ControlRight',
  0xa4: 'AltLeft',
  0xa5: 'AltRight',
  0xba: 'Semicolon',
  0xbb: 'Equal',
  0xbc: 'Comma',
  0xbd: 'Minus',
  0xbe: 'Period',
  0xbf: 'Slash',
  0xc0: 'Backquote',
  0xdb: 'BracketLeft',
  0xdc: 'Backslash',
  0xdd: 'BracketRight',
  0xde: 'Quote',
};

function vkToCode(vk: number): string {
  if (vk >= 0x30 && vk <= 0x39) return `Digit${vk - 0x30}`;
  if (vk >= 0x41 && vk <= 0x5a) return `Key${String.fromCharCode(vk)}`;
  return VK_TO_CODE[vk] ?? '';
}

export type WorkshopHitZone = 'head' | 'body' | null;

/** Host sound effects the 2.5D cat uses (the app's `catAudio`), passed in by the pet window. */
export interface WorkshopAudio {
  setPurrIntensity(intensity: number, tone?: 'normal' | 'chin' | 'knead'): void;
  playSoftLand(): void;
}

/** Landing bounce: a spring on the seated body's squash (period ≈ 0.42 s, 2–3 visible bounces). */
const LAND_SPRING_STIFFNESS = 220;
const LAND_SPRING_DAMPING = 5;
const LAND_SPRING_KICK = -0.18;
/** Head travel (scene units) per unit of squash, so the whole cat visibly bobs with the spring. */
const LAND_HEAD_TRAVEL = 45;
/**
 * The drawn mouse mirrors the real cursor within a small pad (scene units, same screen direction);
 * while the real mouse moves and nothing is being typed, the left front paw holds it.
 */
const MOUSE_TRAVEL = { x: 10, y: 7 };
const MOUSE_GRIP_MS = 600;
/** Minimum time a hind foot or the tail stays on its key after a tap. */
const LIMB_PRESS_MS = 280;
/**
 * The renderer draws the hind leg fully reaching `state.hindFoot` whenever it is shown, so the
 * adapter moves that point from the resting foot to the key and back (rates in 1/s).
 */
const HIND_EXTEND_RATE = 16;
const HIND_RETRACT_RATE = 12;
/**
 * While a hind leg is out the front paw on the same side goes up beside the head like a waving
 * hand (right paw (204,235) → (238,130), outside the cheek; mirrored for the left paw).
 */
const FRONT_PAW_RAISE = { dx: 34, dy: -105 };
const FRONT_PAW_WAVE = { amp: 7, hz: 3 };

function smootherstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

export class WorkshopEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly offscreen: HTMLCanvasElement;
  private readonly offCtx: CanvasRenderingContext2D;
  private skin: ResolvedWorkshopSkin | null = null;
  private state: WorkshopRenderState;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private nextBlinkAt = 2.4;
  private readonly heldCaps = new Map<number, WorkshopKeycap>();
  private privacyMode = false;
  private showKeyBubbles = true;
  private fpsCap = 0;
  private dragging = false;
  private readonly pointer = { active: false, yaw: 0, pitch: 0, gazeX: 0, gazeY: 0 };
  private lastCursorScene: Pt | null = null;
  private lastGlobal: { nx: number; ny: number; at: number } | null = null;
  private petHead = 0;
  private petBody = 0;
  private huntEnergy = 0;
  private lastActivity = performance.now();
  private lastKeyTime = -10000;
  private lastMouseClickTime = -10000;
  private layout = { u: 1, k: 1, dx: 0, dy: 0 };
  private renderScale = 1;
  private lastHitMask = '';
  private lastHitMaskAt = Number.NEGATIVE_INFINITY;
  /** Called with the current hit mask whenever it changes (at most every 250 ms). */
  public onHitMaskChange: ((mask: PetHitMask) => void) | null = null;
  /** Purr while petted and a soft landing after a drag, like the 2D cat. */
  public audio: WorkshopAudio | null = null;
  /** Squash target without the landing bounce; `bodySquash` = this + `landBounce.x`. */
  private squashBase = 1;
  private headOffsetBase = 0;
  private readonly landBounce = { x: 0, v: 0 };
  /** Which limb presses which key (shared rule, src/keyRouting.ts) and the host layout for ids. */
  private limbConfig: LimbKeyConfig = makeLimbKeyConfig(undefined, undefined);
  private layoutId: KeyboardLayoutId = '65';
  /** Key under the hind foot; kept while the leg retracts. Douni styles use paws only. */
  private hindCap: WorkshopKeycap | null = null;
  private hindPressUntil = Number.NEGATIVE_INFINITY;
  private hindGoal: Pt | null = null;
  private hindProgress = 0;
  private hindSide: LimbSide = 'right';
  private raisedPaw: LimbSide | null = null;
  private readonly mouseTarget = { x: 0, y: 0 };
  private lastMouseMoveAt = Number.NEGATIVE_INFINITY;
  private mouseGripping = false;
  /** Key under the tail tip. */
  private tailCap: WorkshopKeycap | null = null;
  private tailPressUntil = Number.NEGATIVE_INFINITY;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D canvas context');
    this.ctx = ctx;
    this.offscreen = document.createElement('canvas');
    const offCtx = this.offscreen.getContext('2d');
    if (!offCtx) throw new Error('Could not initialize offscreen 2D context');
    this.offCtx = offCtx;
    this.state = renderer().createDefaultState();
  }

  /** Renderer keyboard theme id used for the keyboard and mouse. */
  private kbTheme = 'classicMilk';

  /** Cat handover (catHandover.ts): how far the cat is lifted (host logical units) and its opacity. */
  private handoverLift = 0;
  private handoverAlpha = 1;
  private handoverLayer: HTMLCanvasElement | null = null;

  /** False for the scene drawn in one piece (douni); the host moves the whole canvas instead. */
  public get supportsHandoverLayer(): boolean {
    return Boolean(this.skin) && this.skin?.renderStyle !== 'douni';
  }

  /**
   * Lifts the cat by `liftFraction` of the host height and draws it at `alpha`; the keyboard and
   * mouse stay in place. `(0, 1)` draws normally.
   */
  public setHandoverLift(liftFraction: number, alpha: number): void {
    this.handoverLift = Math.max(0, liftFraction) * HOST_LOGICAL_H;
    this.handoverAlpha = clamp(alpha, 0, 1);
    if (this.handoverLift <= 0 && this.handoverAlpha >= 1 && this.handoverLayer) {
      this.handoverLayer.width = 0;
      this.handoverLayer.height = 0;
      this.handoverLayer = null;
    }
  }

  /**
   * Colors the keyboard and mouse: a built-in renderer theme by id, or `theme` registered under
   * `themeKey`. `null` draws the default theme.
   */
  public setKeyboardTheme(theme: KeyboardThemeColors | null, themeKey: string): void {
    if (!theme) {
      this.kbTheme = 'classicMilk';
    } else if (isBuiltinKeyboardTheme(themeKey)) {
      this.kbTheme = themeKey;
    } else {
      const id = `tapwhisker:${themeKey}`;
      renderer().registerKeyboardTheme(id, theme);
      this.kbTheme = id;
    }
  }

  public setSkin(skin: ResolvedWorkshopSkin): void {
    this.skin = skin;
    renderer().preloadDecorations(skin.decorations);
    this.state = renderer().createDefaultState();
    this.nextBlinkAt = 2.4;
    this.heldCaps.clear();
    this.squashBase = 1;
    this.headOffsetBase = 0;
    this.landBounce.x = 0;
    this.landBounce.v = 0;
    this.hindCap = null;
    this.hindGoal = null;
    this.hindProgress = 0;
    this.raisedPaw = null;
    this.tailCap = null;
  }

  public isRunning(): boolean {
    return this.rafId !== null;
  }

  public start(): void {
    if (this.rafId !== null || !this.skin) return;
    this.lastFrameMs = 0;
    this.lastHitMask = '';
    this.lastHitMaskAt = Number.NEGATIVE_INFINITY;
    this.lastActivity = performance.now();
    this.rafId = requestAnimationFrame(this.frame);
  }

  /** Stops the loop and drops every transient input state (held keys, glow, badges, drag). */
  public stop(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.audio?.setPurrIntensity(0);
    this.heldCaps.clear();
    this.hindCap = null;
    this.state.keyGlow = {};
    this.state.floatingBadges = [];
    this.dragging = false;
    this.pointer.active = false;
    this.lastCursorScene = null;
    this.lastGlobal = null;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  public dispose(): void {
    this.stop();
    this.skin = null;
    this.offscreen.width = 0;
    this.offscreen.height = 0;
  }

  public setPrivacyMode(active: boolean): void {
    this.privacyMode = active;
    if (active) {
      this.heldCaps.clear();
      this.hindCap = null;
      this.state.keyGlow = {};
      this.state.floatingBadges = [];
    }
  }

  public setShowKeyBubbles(show: boolean): void {
    this.showKeyBubbles = show;
  }

  /** Pet size setting (0.2–1.5); at small sizes the pet sits bottom-right inside a larger window. */
  public setRenderScale(scale: number): void {
    this.renderScale = clamp(Number.isFinite(scale) ? scale : 1, 0.2, 1.5);
  }

  public setLimbKeyConfig(config: LimbKeyConfig, layoutId: KeyboardLayoutId): void {
    this.limbConfig = config;
    this.layoutId = layoutId;
  }

  public setFpsCap(cap: number): void {
    this.fpsCap = cap === 30 ? 30 : 0;
  }

  // --- Keyboard -------------------------------------------------------------------------------

  public onKeyDown(vk: number, repeat: boolean): void {
    const now = performance.now();
    this.lastActivity = now;
    this.lastKeyTime = now;
    if (repeat || !this.skin) return;
    if (this.privacyMode) {
      this.tap(this.randomCap(), false);
      return;
    }
    const cap = renderer().mapKeyboardEventToCap({ code: vkToCode(vk) });
    this.heldCaps.set(vk, cap);
    const limb = this.isDouniStyle()
      ? 'paw'
      : routeKey(resolveKeyByVk(vk, this.layoutId)?.id, this.limbConfig);
    if (limb === 'hind') this.pressWithHindFoot(cap, now);
    else if (limb === 'tail') this.pressWithTail(cap, now);
    else this.tap(cap, true);
  }

  private isDouniStyle(): boolean {
    const skin = this.skin;
    return !!skin && (skin.renderStyle === 'douni' || skin.typingStyle === 'douni');
  }

  private capPoint(cap: WorkshopKeycap): Pt {
    return renderer().screenQuadPoint(1 - (cap.xUnits + cap.widthUnits * 0.5), 1 - (cap.row + 0.5) / 5);
  }

  private badgeLabel(cap: WorkshopKeycap): string {
    return cap.isSpace ? 'SPACE' : cap.legend ?? '';
  }

  /** The hind leg on the key's side of the cat presses it; the front paws keep their pose. */
  private pressWithHindFoot(cap: WorkshopKeycap, now: number): void {
    const st = this.state;
    const pt = this.capPoint(cap);
    this.hindCap = cap;
    this.hindPressUntil = now + LIMB_PRESS_MS;
    this.hindSide = sideOfCenter(pt.x, renderer().SEAT_ANCHOR.x);
    st.keyGlow[cap.id] = 1;
    if (this.showKeyBubbles) {
      // Above the reaching hind paw rather than on it.
      renderer().spawnBadge(st, this.badgeLabel(cap), pt.x, pt.y - 30);
    }
  }

  /** The tail tip slaps the key (renderer tail-typing pose). */
  private pressWithTail(cap: WorkshopKeycap, now: number): void {
    const st = this.state;
    this.tailCap = cap;
    this.tailPressUntil = now + LIMB_PRESS_MS;
    st.keyGlow[cap.id] = 1;
    if (this.showKeyBubbles) {
      const pt = this.capPoint(cap);
      renderer().spawnBadge(st, this.badgeLabel(cap), pt.x, pt.y - 10);
    }
  }

  public onKeyUp(vk: number): void {
    this.heldCaps.delete(vk);
  }

  /** A key went to a password field: animate the paw, reveal neither key nor highlight. */
  public onPrivacyTyping(): void {
    const now = performance.now();
    this.lastActivity = now;
    this.lastKeyTime = now;
    if (this.skin) this.tap(this.randomCap(), false);
  }

  private randomCap(): WorkshopKeycap {
    const caps = renderer().KEYCAPS;
    return caps[Math.floor(Math.random() * caps.length)];
  }

  private tap(cap: WorkshopKeycap, reveal: boolean): void {
    if (!this.skin) return;
    const st = this.state;
    const previous = new Set(st.floatingBadges ?? []);
    renderer().triggerKeyTap(st, this.skin, cap);
    if (!reveal || !this.showKeyBubbles) {
      st.floatingBadges = (st.floatingBadges ?? []).filter((b) => previous.has(b));
    }
    if (!reveal) {
      delete st.keyGlow[cap.id];
    }
  }

  // --- Mouse ----------------------------------------------------------------------------------

  public onMouseDown(button: string): void {
    const now = performance.now();
    this.lastActivity = now;
    this.lastMouseClickTime = now;
    if (this.skin) renderer().triggerMouseClick(this.state, this.skin, button === 'right');
  }

  public onMouseUp(_button: string): void {
    this.lastActivity = performance.now();
  }

  public onMouseWheel(): void {
    const now = performance.now();
    this.lastActivity = now;
    this.lastMouseClickTime = now;
  }

  /** `nx` / `ny` are normalized desktop coordinates; fast sweeps build up hunting energy. */
  public onGlobalMouseMove(nx: number, ny: number): void {
    const now = performance.now();
    const prev = this.lastGlobal;
    this.lastGlobal = { nx, ny, at: now };
    this.mouseTarget.x = (clamp(nx, 0, 1) - 0.5) * 2 * MOUSE_TRAVEL.x;
    this.mouseTarget.y = (clamp(ny, 0, 1) - 0.5) * 2 * MOUSE_TRAVEL.y;
    if (!prev) return;
    const dtSec = Math.max(0.008, (now - prev.at) / 1000);
    const dx = (nx - prev.nx) * (window.screen.width || 1440);
    const dy = (ny - prev.ny) * (window.screen.height || 900);
    const dist = Math.hypot(dx, dy);
    if (dist < 2) return;
    this.lastActivity = now;
    this.lastMouseMoveAt = now;
    const speed = dist / dtSec;
    if (speed > 1750 && this.petHead < 0.25) {
      this.huntEnergy = Math.min(1, this.huntEnergy + Math.min(0.35, (speed - 1750) / 3600));
    }
  }

  /** Cursor relative to the pet window (0..1, may lie outside); drives gaze, petting and tail hover. */
  public onWindowCursor(relX: number, relY: number, overCat: boolean): void {
    if (!this.skin) return;
    const pos = this.canvasPxToScene(relX * this.canvas.width, relY * this.canvas.height);
    const prev = this.lastCursorScene;
    this.lastCursorScene = pos;
    this.pointer.active = true;
    this.pointer.yaw = clamp((pos.x - 184) / 145, -1, 1);
    this.pointer.pitch = clamp((pos.y - 130) / 135, -1, 1);
    this.pointer.gazeX = clamp((pos.x - 184) / 110, -1, 1);
    this.pointer.gazeY = clamp((pos.y - 130) / 110, -1, 1);
    if (!prev || this.dragging) return;
    const moveDist = Math.hypot(pos.x - prev.x, pos.y - prev.y);
    if (moveDist <= 0.8 || moveDist >= 65) return;
    this.lastActivity = performance.now();
    const zone = renderer().hitTestCat(pos, this.skin, this.state);
    if (overCat && zone === 'head') {
      this.petHead = Math.min(1, this.petHead + moveDist * 0.015);
    } else if (overCat && zone === 'body') {
      this.petBody = Math.min(0.9, this.petBody + moveDist * 0.012);
    } else {
      renderer().updateTailHover?.(this.state, this.skin, pos);
    }
  }

  /**
   * While `scruffDrag` is below ~0.22 the renderer draws only a translucent lifted cat and no
   * seated cat. Pick-up therefore starts past that band, and release lands at once and bounces.
   */
  /** `land = false` puts the cat down without the landing bounce and sound (cat handover). */
  public setDragging(dragging: boolean, land = true): void {
    const st = this.state;
    const lifted = !this.dragging && dragging;
    const landed = this.dragging && !dragging;
    this.dragging = dragging;
    this.lastActivity = performance.now();
    if (lifted) {
      st.scruffDrag = Math.max(st.scruffDrag ?? 0, 0.25);
    }
    if (!dragging) st.dragSwingTarget = 0;
    if (landed) {
      st.scruffDrag = 0;
      st.scruffDragVel = 0;
      if (land) {
        st.earTwitch = 1.2;
        this.landBounce.x = LAND_SPRING_KICK;
        this.landBounce.v = 0;
        this.audio?.playSoftLand();
      }
    }
  }

  /** `velX` is the host's normalized drag velocity (clamped to ±2.8 by the 2D engine). */
  public updateDragVelocity(velX: number): void {
    if (!this.dragging) return;
    this.state.dragSwingTarget = clamp(-velX * 0.33, -0.92, 0.92);
  }

  public hitTestCatZoneAtClientPoint(clientX: number, clientY: number): WorkshopHitZone {
    if (!this.skin) return null;
    const zone = renderer().hitTestCat(this.clientToScene(clientX, clientY), this.skin, this.state);
    return zone === 'head' || zone === 'body' ? zone : null;
  }

  /** Short click on the pet: head/body pokes, or taps on the drawn keyboard / mouse. */
  public onCatTapAtClientPoint(clientX: number, clientY: number): WorkshopHitZone {
    if (!this.skin) return null;
    const pos = this.clientToScene(clientX, clientY);
    const zone = renderer().hitTestCat(pos, this.skin, this.state);
    const now = performance.now();
    this.lastActivity = now;
    if (zone === 'head') {
      this.state.earTwitch = 1.6;
      this.landBounce.x = Math.min(this.landBounce.x, -0.06);
      this.petHead = Math.min(1, this.petHead + 0.55);
      return 'head';
    }
    if (zone === 'body') {
      this.landBounce.x = Math.min(this.landBounce.x, -0.05);
      this.petBody = Math.min(0.85, this.petBody + 0.5);
      return 'body';
    }
    if (zone === 'mouse') {
      this.lastMouseClickTime = now;
      renderer().triggerMouseClick(this.state, this.skin, false);
    } else if (zone === 'keyboard') {
      this.lastKeyTime = now;
      const cap = renderer().findNearestKeycap(pos, this.skin) ?? this.randomCap();
      this.tap(cap, !this.privacyMode);
    }
    return null;
  }

  // --- Layout ---------------------------------------------------------------------------------

  /** Same viewport rule as the 2D engine: fit, capped at the size setting, anchored bottom-right. */
  private syncLayout(): void {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const dpr = cw / Math.max(1, window.innerWidth);
    const fit = Math.min(cw / HOST_LOGICAL_W, ch / HOST_LOGICAL_H);
    const u = Math.max(0.01, Math.min(fit, this.renderScale * dpr));
    const k = u * SCENE_TO_LOGICAL;
    this.layout = {
      u,
      k,
      dx: cw - HOST_LOGICAL_W * u + SCENE_ORIGIN_X * u,
      dy: ch - HOST_LOGICAL_H * u + SCENE_ORIGIN_Y * u,
    };
    const ow = Math.max(1, Math.round(SCENE_W * k));
    const oh = Math.max(1, Math.round(SCENE_H * k));
    if (this.offscreen.width !== ow || this.offscreen.height !== oh) {
      this.offscreen.width = ow;
      this.offscreen.height = oh;
    }
  }

  private canvasPxToScene(px: number, py: number): Pt {
    const { k, dx, dy } = this.layout;
    return { x: (px - dx) / k, y: (py - dy) / k };
  }

  private clientToScene(clientX: number, clientY: number): Pt {
    const rect = this.canvas.getBoundingClientRect();
    const sx = rect.width > 0 ? this.canvas.width / rect.width : 1;
    const sy = rect.height > 0 ? this.canvas.height / rect.height : 1;
    return this.canvasPxToScene((clientX - rect.left) * sx, (clientY - rect.top) * sy);
  }

  private computeHitMaskCells(): string {
    const skin = this.skin;
    if (!skin) return '';
    const R = renderer();
    const cellW = HOST_LOGICAL_W / HIT_MASK_COLS;
    const cellH = HOST_LOGICAL_H / HIT_MASK_ROWS;
    let out = '';
    for (let row = 0; row < HIT_MASK_ROWS; row++) {
      const sy = ((row + 0.5) * cellH - SCENE_ORIGIN_Y) / SCENE_TO_LOGICAL;
      for (let col = 0; col < HIT_MASK_COLS; col++) {
        const sx = ((col + 0.5) * cellW - SCENE_ORIGIN_X) / SCENE_TO_LOGICAL;
        if (sx < 0 || sx > SCENE_W || sy < 0 || sy > SCENE_H) {
          out += '0';
          continue;
        }
        const zone = R.hitTestCat({ x: sx, y: sy }, skin, this.state);
        out += zone === 'head' || zone === 'body' ? '2' : zone === 'mouse' || zone === 'keyboard' ? '1' : '0';
      }
    }
    return out;
  }

  private publishHitMask(now: number): void {
    if (!this.onHitMaskChange || !this.skin) return;
    if (now - this.lastHitMaskAt < HIT_MASK_INTERVAL_MS) return;
    this.lastHitMaskAt = now;
    const cells = this.computeHitMaskCells();
    if (cells === this.lastHitMask) return;
    this.lastHitMask = cells;
    this.onHitMaskChange({ cols: HIT_MASK_COLS, rows: HIT_MASK_ROWS, cells });
  }

  // --- Frame loop -----------------------------------------------------------------------------

  private frameIntervalMs(now: number): number {
    let fps = this.fpsCap === 30 ? 30 : 0;
    if (!this.dragging && this.heldCaps.size === 0) {
      const idleSec = (now - this.lastActivity) / 1000;
      const idleFps = idleSec > SLEEP_AFTER_SEC ? 15 : idleSec > IDLE_FPS_AFTER_SEC ? 30 : 0;
      if (idleFps) fps = fps ? Math.min(fps, idleFps) : idleFps;
    }
    return fps ? 1000 / fps : 0;
  }

  private readonly frame = (ts: number): void => {
    this.rafId = requestAnimationFrame(this.frame);
    const interval = this.frameIntervalMs(performance.now());
    if (this.lastFrameMs && ts - this.lastFrameMs < interval - 1) return;
    const dt = this.lastFrameMs ? Math.min(0.05, (ts - this.lastFrameMs) / 1000) : 1 / 60;
    this.lastFrameMs = ts;
    try {
      this.update(dt);
      this.render();
      this.publishHitMask(performance.now());
    } catch (err) {
      console.error('[workshop] frame failed:', err);
    }
  };

  private update(dt: number): void {
    const skin = this.skin;
    if (!skin) return;
    const R = renderer();
    const st = this.state;
    const now = performance.now();
    st.time += dt;

    this.petHead = Math.max(0, this.petHead - dt * 0.55);
    this.petBody = Math.max(0, this.petBody - dt * 0.55);
    this.huntEnergy = Math.max(0, this.huntEnergy - dt * 0.85);

    const heldCaps = this.privacyMode ? [] : Array.from(this.heldCaps.values());
    for (const cap of heldCaps) st.keyGlow[cap.id] = 1.0;
    for (const id of Object.keys(st.keyGlow)) {
      if (!heldCaps.some((c) => c.id === id)) {
        st.keyGlow[id] = Math.max(0, st.keyGlow[id] - dt * 3.8);
        if (st.keyGlow[id] <= 0.01) delete st.keyGlow[id];
      }
    }

    st.tailPhase += dt * (this.huntEnergy > 0.25 ? 5.2 : 2.2);
    const idleSec = (now - this.lastActivity) / 1000;
    const isSleeping = !this.dragging && heldCaps.length === 0 && idleSec > SLEEP_AFTER_SEC;

    if (!isSleeping && this.petHead < 0.35) {
      if (st.time >= this.nextBlinkAt) {
        const el = st.time - this.nextBlinkAt;
        if (el < 0.08) st.blinkProgress = el / 0.08;
        else if (el < 0.17) st.blinkProgress = 1 - (el - 0.08) / 0.09;
        else {
          st.blinkProgress = 0;
          this.nextBlinkAt = st.time + 2.5 + Math.random() * 2.5;
        }
      }
    } else {
      st.blinkProgress += (0 - st.blinkProgress) * Math.min(1, dt * 10);
    }

    let tYaw = this.pointer.active ? this.pointer.yaw : Math.sin(st.time * 0.8) * 0.14;
    let tPitch = this.pointer.active ? this.pointer.pitch : 0;
    let tHunt = 0;
    let tPetH = 0;
    let tPetB = 0;
    let tSleep = 0;
    let tEarFold = 0;
    let tHind = 0;
    let tSquash = 1;
    let tHeadY = 0;
    const isDouni = skin.renderStyle === 'douni' || skin.typingStyle === 'douni';
    let effectivePose = 'idle';
    st.tailTypingTarget = 0;

    if (this.dragging) {
      effectivePose = 'drag';
      tYaw = 0;
      tPitch = 0;
      st.leftPawActive = false;
      st.rightPawActive = false;
    } else {
      const recentKey = heldCaps.length > 0 || now - this.lastKeyTime < 220;
      const recentMouse = now - this.lastMouseClickTime < 340;
      if (recentKey) {
        effectivePose = 'typing';
        tPitch = Math.max(tPitch, 0.22);
        tSquash = 0.97;
      }
      if (!recentKey && !recentMouse) {
        st.leftPawActive = false;
        st.rightPawActive = false;
      } else if (recentMouse && !recentKey) {
        st.rightPawActive = false;
      }
      const hindCap = this.hindCap;
      if (!isDouni && hindCap && (heldCaps.includes(hindCap) || now < this.hindPressUntil)) {
        this.hindGoal = this.capPoint(hindCap);
        tHind = 1;
      }
      const tailCap = this.tailCap;
      if (!isDouni && tailCap && (heldCaps.includes(tailCap) || now < this.tailPressUntil)) {
        st.tailTipGoal = this.capPoint(tailCap);
        st.tailTypingTarget = 1;
      }
      if (this.petHead > 0.08) {
        tPetH = this.petHead;
        tEarFold = Math.max(tEarFold, this.petHead * 0.78);
        tSquash = Math.min(tSquash, 1 - this.petHead * 0.05);
        tHeadY = Math.max(tHeadY, this.petHead * 3);
      }
      if (this.petBody > 0.08) {
        tPetB = this.petBody;
        tEarFold = Math.max(tEarFold, this.petBody * 0.45);
        tSquash = Math.min(tSquash, 1 - this.petBody * 0.04);
      }
      if (this.huntEnergy > 0.12 && this.petHead < 0.25) {
        tHunt = this.huntEnergy;
        tSquash = Math.min(tSquash, 1 - this.huntEnergy * 0.1);
        tHeadY = Math.max(tHeadY, this.huntEnergy * 7);
        tEarFold = Math.max(tEarFold, this.huntEnergy * 0.45);
      }
      if (isSleeping) {
        tSleep = Math.min(1, (idleSec - SLEEP_AFTER_SEC) / 3.0);
        tPitch = 0.35 * tSleep;
        tHeadY = 6 * tSleep;
        tEarFold = 0.32 * tSleep;
      }
    }

    const k = Math.min(1, dt * 9);
    const lerp = (a: number, b: number) => a + (b - a) * k;
    st.headYaw = lerp(st.headYaw, tYaw);
    st.headPitch = lerp(st.headPitch, tPitch);
    st.headTilt = lerp(st.headTilt, tYaw * 0.06);
    st.bodyTilt = lerp(st.bodyTilt, tYaw * 0.04);
    st.eyeGazeX = lerp(st.eyeGazeX, this.pointer.active ? this.pointer.gazeX : tYaw);
    st.eyeGazeY = lerp(st.eyeGazeY, this.pointer.active ? this.pointer.gazeY : tPitch);
    st.huntIntensity = lerp(st.huntIntensity, tHunt);
    st.petHead = lerp(st.petHead, tPetH);
    st.petBody = lerp(st.petBody, tPetB);
    st.sleepiness = lerp(st.sleepiness, tSleep);
    st.earFold = lerp(st.earFold, tEarFold);
    st.earTwitch = lerp(st.earTwitch, 0);
    this.squashBase = lerp(this.squashBase, tSquash);
    this.stepLandBounce(dt);
    st.bodySquash = this.squashBase + this.landBounce.x;
    this.headOffsetBase = lerp(this.headOffsetBase, tHeadY);
    st.headOffsetY = this.headOffsetBase - this.landBounce.x * LAND_HEAD_TRAVEL;
    this.stepHindFoot(dt, tHind);
    this.updatePurr();
    R.stepPhysicsExtras(st, skin, effectivePose, dt);
    if (!isDouni && !this.dragging && this.hindProgress > 0.04) {
      if (this.raisedPaw && this.raisedPaw !== this.hindSide) this.lowerRaisedPaw();
      const left = this.hindSide === 'left';
      const e = smootherstep(this.hindProgress * 1.2);
      const rest = left ? R.LEFT_PAW_REST : R.RIGHT_PAW_REST;
      const dir = left ? -1 : 1;
      const wave = Math.sin(st.time * Math.PI * 2 * FRONT_PAW_WAVE.hz) * FRONT_PAW_WAVE.amp * e;
      const goal = {
        x: rest.x + dir * FRONT_PAW_RAISE.dx * e + wave,
        y: rest.y + FRONT_PAW_RAISE.dy * e,
      };
      const paw = left ? st.leftPaw : st.rightPaw;
      const kp = Math.min(1, dt * 14);
      paw.x += (goal.x - paw.x) * kp;
      paw.y += (goal.y - paw.y) * kp;
      if (left) st.leftPawActive = true;
      else st.rightPawActive = true;
      this.raisedPaw = this.hindSide;
    } else if (this.raisedPaw) {
      this.lowerRaisedPaw();
    }
    this.stepMouseGrip(dt, now, isDouni, heldCaps.length > 0);
    if (!st.leftPawActive) {
      st.leftPaw.x = lerp(st.leftPaw.x, R.LEFT_PAW_REST.x);
      st.leftPaw.y = lerp(st.leftPaw.y, R.LEFT_PAW_REST.y);
    }
    if (!st.rightPawActive) {
      st.rightPaw.x = lerp(st.rightPaw.x, R.RIGHT_PAW_REST.x);
      st.rightPaw.y = lerp(st.rightPaw.y, R.RIGHT_PAW_REST.y);
    }
  }

  /** Drawn mouse follows the real one; the left paw holds it while the mouse moves and no key is typed. */
  private stepMouseGrip(dt: number, now: number, isDouni: boolean, keysHeld: boolean): void {
    const st = this.state;
    const R = renderer();
    // Douni draws its own mouse rig with a much larger offset scale.
    const tx = isDouni ? 0 : this.mouseTarget.x;
    const ty = isDouni ? 0 : this.mouseTarget.y;
    const km = Math.min(1, dt * 12);
    st.mouseOffsetX += (tx - st.mouseOffsetX) * km;
    st.mouseOffsetY += (ty - st.mouseOffsetY) * km;
    const typing = keysHeld || now - this.lastKeyTime < 220;
    const grip =
      !isDouni &&
      !this.dragging &&
      !typing &&
      this.raisedPaw !== 'left' &&
      now - this.lastMouseMoveAt < MOUSE_GRIP_MS;
    if (grip) {
      const gx = R.MOUSE_BASE.x + st.mouseOffsetX;
      const gy = R.MOUSE_BASE.y + st.mouseOffsetY - 2;
      const kp = Math.min(1, dt * 16);
      st.leftPaw.x += (gx - st.leftPaw.x) * kp;
      st.leftPaw.y += (gy - st.leftPaw.y) * kp;
      st.leftPawActive = true;
      this.mouseGripping = true;
    } else if (this.mouseGripping) {
      this.mouseGripping = false;
      if (this.raisedPaw !== 'left') st.leftPawActive = false;
    }
  }

  private lowerRaisedPaw(): void {
    if (this.raisedPaw === 'left') this.state.leftPawActive = false;
    if (this.raisedPaw === 'right') this.state.rightPawActive = false;
    this.raisedPaw = null;
  }

  private stepHindFoot(dt: number, target: number): void {
    const st = this.state;
    const R = renderer();
    const rate = target > this.hindProgress ? HIND_EXTEND_RATE : HIND_RETRACT_RATE;
    this.hindProgress += (target - this.hindProgress) * (1 - Math.exp(-rate * dt));
    if (target === 0 && this.hindProgress < 0.02) this.hindProgress = 0;
    // The renderer only knows the right resting foot; the left one mirrors it about the seat.
    const rest =
      this.hindSide === 'left'
        ? { x: 2 * R.SEAT_ANCHOR.x - R.HIND_FOOT_REST.x, y: R.HIND_FOOT_REST.y }
        : R.HIND_FOOT_REST;
    st.hindSide = this.hindSide;
    const goal = this.hindGoal ?? rest;
    const e = smootherstep(this.hindProgress);
    st.hindFoot = { x: rest.x + (goal.x - rest.x) * e, y: rest.y + (goal.y - rest.y) * e };
    st.hindFootActive = this.hindProgress > 0.03 ? this.hindProgress : 0;
  }

  private stepLandBounce(dt: number): void {
    const b = this.landBounce;
    if (Math.abs(b.x) < 0.0005 && Math.abs(b.v) < 0.005) {
      b.x = 0;
      b.v = 0;
      return;
    }
    // Semi-implicit Euler in ≤ 1/120 s steps keeps the spring stable at low frame rates.
    let left = dt;
    while (left > 0) {
      const h = Math.min(left, 1 / 120);
      b.v += (-LAND_SPRING_STIFFNESS * b.x - LAND_SPRING_DAMPING * b.v) * h;
      b.x += b.v * h;
      left -= h;
    }
  }

  /** Same rule as the 2D engine: purr while petted, silent in password mode and while lifted. */
  private updatePurr(): void {
    const audio = this.audio;
    if (!audio) return;
    const st = this.state;
    if (this.privacyMode || this.dragging) audio.setPurrIntensity(0);
    else if (st.petHead > 0.3) audio.setPurrIntensity(st.petHead, 'normal');
    else if (st.petBody > 0.3) audio.setPurrIntensity(st.petBody * 0.8, 'normal');
    else audio.setPurrIntensity(0);
  }

  private render(): void {
    const skin = this.skin;
    if (!skin) return;
    this.syncLayout();
    const options = {
      kbTheme: this.kbTheme,
      eyeTheme: skin.colorpoint ? 'siameseBlue' : 'neonChartreuse',
    };
    // During a cat handover the desk and the cat are drawn apart so only the cat lifts and fades.
    const handover = this.handoverLift > 0 || this.handoverAlpha < 1;
    renderer().drawScene(this.offCtx, skin, this.state, handover ? { ...options, deskOnly: true } : options);
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.offscreen, this.layout.dx, this.layout.dy);
    if (!handover) return;
    if (!this.handoverLayer) this.handoverLayer = document.createElement('canvas');
    const layer = this.handoverLayer;
    if (layer.width !== this.offscreen.width || layer.height !== this.offscreen.height) {
      layer.width = this.offscreen.width;
      layer.height = this.offscreen.height;
    }
    const layerCtx = layer.getContext('2d');
    if (!layerCtx) return;
    renderer().drawScene(layerCtx, skin, this.state, { ...options, hideDesk: true });
    ctx.globalAlpha = this.handoverAlpha;
    ctx.drawImage(layer, this.layout.dx, this.layout.dy - this.handoverLift * this.layout.u);
    ctx.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------------------------------------
// Preview (photo-to-skin window)

/** The workshop's classic black cat, for previews when no 2.5D skin of the user's is at hand. */
export function workshopTemplateSkin(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(spec().OFFICIAL_TEMPLATES[0].fallback)) as Record<string, unknown>;
}

/** Workshop decorations per skin (`validateRawSkin`). */
export const WORKSHOP_MAX_DECORATIONS = 8;

/**
 * `raw` with `extra` decorations (worn accessories) appended, up to the workshop limit;
 * `dropped` counts the ones that did not fit.
 */
export function withExtraDecorations(
  raw: Record<string, unknown>,
  extra: ReadonlyArray<Record<string, unknown>>,
): { raw: Record<string, unknown>; dropped: number } {
  const own = Array.isArray(raw.decorations) ? (raw.decorations as Array<Record<string, unknown>>) : [];
  const room = Math.max(0, WORKSHOP_MAX_DECORATIONS - own.length);
  return {
    raw: { ...raw, decorations: [...own, ...extra.slice(0, room)] },
    dropped: Math.max(0, extra.length - room),
  };
}

/**
 * Scene area a skin thumbnail shows: the seated cat, its mouse and keyboard. Measured on the
 * plaza skins: tops (ears, hats) sit at y 63–86 (douni at 45), keyboards end at y 295.
 */
const THUMB_CROP = { x: 56, y: 52, w: 244, h: 246 };

/**
 * A still PNG data URL of `skin` (default seated pose), cropped to the cat. Resolves after the
 * skin's stickers have had time to load, so they are in the picture.
 */
export async function renderWorkshopThumbnail(skin: ResolvedWorkshopSkin, scale = 2): Promise<string> {
  const scene = document.createElement('canvas');
  scene.width = SCENE_W * scale;
  scene.height = SCENE_H * scale;
  const ctx = scene.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  const st = renderer().createDefaultState();
  st.time = 0.6;
  st.tailPhase = 0.9;
  const draw = () =>
    renderer().drawScene(ctx, skin, st, {
      kbTheme: 'classicMilk',
      eyeTheme: skin.colorpoint ? 'siameseBlue' : 'neonChartreuse',
    });
  renderer().preloadDecorations(skin.decorations);
  draw();
  if (Array.isArray(skin.decorations) && skin.decorations.length > 0) {
    await new Promise((r) => setTimeout(r, 600));
    draw();
  }
  const out = document.createElement('canvas');
  out.width = THUMB_CROP.w * scale;
  out.height = THUMB_CROP.h * scale;
  out.getContext('2d')?.drawImage(
    scene,
    THUMB_CROP.x * scale,
    THUMB_CROP.y * scale,
    THUMB_CROP.w * scale,
    THUMB_CROP.h * scale,
    0,
    0,
    out.width,
    out.height,
  );
  scene.width = 0;
  scene.height = 0;
  return out.toDataURL('image/png');
}

/** The renderer's keyboard-and-mouse card (keyboard plaza thumbnails). */
export function drawKeyboardCard(ctx: CanvasRenderingContext2D, colors: KeyboardThemeColors): void {
  renderer().drawKeyboardCardPreview(ctx, colors);
}

/** The workshop editor's range for a shape key: [min, max, default]. */
export function workshopShapeRange(key: string): [number, number, number] {
  const range = spec().SHAPE_RANGES[key];
  if (!range) throw new Error(`unknown shape key ${key}`);
  return range;
}

/** The `.kurocat` text the workshop exports for a raw skin object (`sanitizeForExport`, no preview image). */
export function exportWorkshopSkinText(raw: unknown): string {
  return JSON.stringify(spec().sanitizeForExport(raw));
}

const PREVIEW_HEAD_X = 184;
const PREVIEW_HEAD_Y = 130;

/**
 * Idle 2.5D preview on its own canvas: breathing, tail sway, blinks, and the head turning toward
 * the pointer. It only draws; it sends no hit mask and plays no sounds.
 */
export class WorkshopPreview {
  private readonly ctx: CanvasRenderingContext2D;
  private skin: ResolvedWorkshopSkin | null = null;
  private kbTheme = 'classicMilk';
  private readonly state: WorkshopRenderState;
  private raf = 0;
  private lastTs = 0;
  private nextBlinkAt = 1.6;
  private pointer = { active: false, yaw: 0, pitch: 0 };

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    this.ctx = ctx;
    this.state = renderer().createDefaultState();
    canvas.addEventListener('pointermove', (e) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = ((e.clientX - rect.left) / rect.width) * SCENE_W;
      const y = ((e.clientY - rect.top) / rect.height) * SCENE_H;
      this.pointer = {
        active: true,
        yaw: clamp((x - PREVIEW_HEAD_X) / 145, -1, 1),
        pitch: clamp((y - PREVIEW_HEAD_Y) / 135, -1, 1),
      };
    });
    canvas.addEventListener('pointerleave', () => {
      this.pointer = { ...this.pointer, active: false };
    });
  }

  setSkin(skin: ResolvedWorkshopSkin | null): void {
    this.skin = skin;
    if (skin) {
      renderer().preloadDecorations(skin.decorations);
      if (!this.raf) {
        this.lastTs = 0;
        this.raf = requestAnimationFrame(this.frame);
      }
    } else {
      this.stop();
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  stop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Draws the keyboard and mouse in `theme` (registered under `themeKey`); `null` uses the default. */
  setKeyboardTheme(theme: KeyboardThemeColors | null, themeKey: string): void {
    if (!theme) {
      this.kbTheme = 'classicMilk';
      return;
    }
    const id = `tapwhisker-preview:${themeKey}`;
    renderer().registerKeyboardTheme(id, theme);
    this.kbTheme = id;
  }

  private readonly frame = (ts: number): void => {
    this.raf = requestAnimationFrame(this.frame);
    const skin = this.skin;
    if (!skin) return;
    const dt = this.lastTs ? clamp((ts - this.lastTs) / 1000, 0, 0.05) : 1 / 60;
    this.lastTs = ts;
    const st = this.state;
    st.time += dt;
    st.tailPhase += dt * 2.2;

    if (st.time >= this.nextBlinkAt) {
      const el = st.time - this.nextBlinkAt;
      if (el < 0.08) st.blinkProgress = el / 0.08;
      else if (el < 0.17) st.blinkProgress = 1 - (el - 0.08) / 0.09;
      else {
        st.blinkProgress = 0;
        this.nextBlinkAt = st.time + 2.5 + Math.random() * 2.5;
      }
    }

    const tYaw = this.pointer.active ? this.pointer.yaw : Math.sin(st.time * 0.8) * 0.14;
    const tPitch = this.pointer.active ? this.pointer.pitch : 0;
    const follow = Math.min(1, dt * 6);
    st.headYaw += (tYaw - st.headYaw) * follow;
    st.headPitch += (tPitch - st.headPitch) * follow;
    st.eyeGazeX += (tYaw - st.eyeGazeX) * follow;
    st.eyeGazeY += (tPitch - st.eyeGazeY) * follow;
    renderer().stepPhysicsExtras(st, skin, 'idle', dt);

    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(SCENE_W * dpr);
    const h = Math.round(SCENE_H * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    // drawScene clears the canvas and scales the 360×320 scene to the canvas size itself.
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    renderer().drawScene(ctx, skin, st, {
      kbTheme: this.kbTheme,
      eyeTheme: skin.colorpoint ? 'siameseBlue' : 'neonChartreuse',
    });
  };
}
