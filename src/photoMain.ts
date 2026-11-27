/*
 * Photo-to-skin window: turns a cat photo or a hand drawing into a workshop `.kurocat` skin with
 * the workshop's own photo analyzer, previews it in 2.5D, then imports it and puts it on the pet.
 *
 * Framing (nose → cheek gesture, drag, wheel zoom, crop geometry) is ported from the workshop's
 * app.js photo tab (sources: ./workshop/SOURCES.md).
 */
import './photo.css';
import { invoke } from '@tauri-apps/api/core';
import { applyDomTranslations, setActiveLocale, t } from './i18n';
import {
  WORKSHOP_MAX_BYTES,
  WorkshopPreview,
  exportWorkshopSkinText,
  parseWorkshopSkin,
  workshopShapeRange,
} from './workshop/workshopEngine';
// Loads after workshopEngine (which loads spec.js): the analyzer reads window.KuroSpec at load time.
import './workshop/photo-analyzer.js';

interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface AnalyzerResult {
  spec: Record<string, unknown>;
  swatches?: Array<{ label: string; hex: string }>;
}

interface PhotoAnalyzerApi {
  analyzeCatPhoto(img: HTMLImageElement, crop: CropBox, options: Record<string, unknown>): AnalyzerResult;
  detectDrawingCrop(img: HTMLImageElement): CropBox;
  buildOriginalDrawingSkin(img: HTMLImageElement, crop: CropBox, options: Record<string, unknown>): AnalyzerResult;
}

declare global {
  interface Window {
    KuroPhotoAnalyzer?: PhotoAnalyzerApi;
  }
}

interface AppSettingsLite {
  language?: string;
}

interface WorkshopImportOutcome {
  skin: { id: string; name: string };
  duplicate: boolean;
}

type SourceType = 'photo' | 'drawing';
type FramingStep = 'nose' | 'framed';

// Crop geometry shared with the analyzer: the cat's face (cheek to cheek) spans half the crop
// width, the head centre sits at 33% of the crop height and the crop has the analyzer grid's
// 72:84 shape.
const FACE_HALF_W = 0.25;
const FACE_CENTER_Y = 0.33;
/** The nose sits this many cheek half-widths below the head centre. */
const NOSE_BELOW = 0.25;
/** Face height / width, for the on-photo face ring only. */
const FACE_ASPECT = 0.88;
const CROP_ASPECT = 84 / 72;
const ANALYZE_DEBOUNCE_MS = 220;
/** Shape keys offered as sliders in photo mode, in display order. */
const SHAPE_KEYS = [
  'bodyWidth',
  'headScale',
  'cheekFullness',
  'neckWidth',
  'earSize',
  'earPointiness',
  'earSpacing',
  'tailThickness',
] as const;
type ShapeKey = (typeof SHAPE_KEYS)[number];
const WORKSHOP_ERROR_CODES = new Set([
  'tooLarge',
  'invalidJson',
  'unsupportedVersion',
  'invalidSkin',
  'renderFailed',
  'saveFailed',
  'notFound',
]);

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
};

const stageEl = $('stage');
const stageEmptyEl = $('stage-empty');
const stageSubEl = $('stage-sub');
const stageTipEl = $('stage-tip');
const toolbarEl = $('toolbar');
const photoCanvas = $<HTMLCanvasElement>('photo-canvas');
const photoCtx = photoCanvas.getContext('2d') as CanvasRenderingContext2D;
const fileInput = $<HTMLInputElement>('file-input');
const btnRenose = $<HTMLButtonElement>('btn-renose');
const btnSkipFace = $<HTMLButtonElement>('btn-skip-face');
const previewEmptyEl = $('preview-empty');
const swatchesEl = $('swatches');
const photoOptionsEl = $('photo-options');
const drawingOptionsEl = $('drawing-options');
const removeBgEl = $<HTMLInputElement>('opt-remove-bg');
const nameEl = $<HTMLInputElement>('skin-name');
const btnSave = $<HTMLButtonElement>('btn-save');
const statusEl = $('status');
const shapeCardEl = $('shape-card');
const shapeInputs = new Map<ShapeKey, HTMLInputElement>();

const preview = new WorkshopPreview($<HTMLCanvasElement>('preview-canvas'));

let sourceType: SourceType = 'photo';
let img: HTMLImageElement | null = null;
let fileBaseName = '';
let crop: CropBox = { x: 0.12, y: 0.06, w: 0.76, h: 0.86 };
let framingStep: FramingStep = 'framed';
let faceGesture: { x: number; y: number; r: number } | null = null;
let dragStart: { cx: number; cy: number; cropX: number; cropY: number } | null = null;
let userAdjustedCrop = false;
let layout = { ox: 0, oy: 0, dw: 0, dh: 0, scale: 1 };
let colorCount = 3;
let addTabby: 'auto' | 'on' | 'off' = 'auto';
let eyeMode: 'keep' | 'live' = 'keep';
/** Analyzer output for the current image and settings; the name is applied when saving. */
let analyzedSpec: Record<string, unknown> | null = null;
let analyzeTimer = 0;
let saving = false;
/** Shape values the user set with the sliders; they override the analyzer's shape until reset. */
let shapeOverrides: Partial<Record<ShapeKey, number>> = {};
let previewRefreshQueued = false;

function analyzer(): PhotoAnalyzerApi {
  if (!window.KuroPhotoAnalyzer) throw new Error('KuroPhotoAnalyzer not loaded');
  return window.KuroPhotoAnalyzer;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function setStatus(kind: 'info' | 'error' | 'success', text: string): void {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', kind === 'error');
  statusEl.classList.toggle('success', kind === 'success');
}

function describeError(code: string, detail: string): string {
  const key = WORKSHOP_ERROR_CODES.has(code) ? code : 'unknown';
  const head = t(`menu.workshop_err_${key}`);
  return detail ? `${head}（${detail}）` : head;
}

function errorFrom(err: unknown): { code: string; detail: string } {
  if (err && typeof err === 'object' && 'code' in err) {
    const e = err as { code?: unknown; detail?: unknown };
    return { code: String(e.code ?? ''), detail: typeof e.detail === 'string' ? e.detail : '' };
  }
  return { code: 'unknown', detail: err instanceof Error ? err.message : String(err ?? '') };
}

// ---------------------------------------------------------------------------------------------
// Crop geometry

function defaultCrop(image: HTMLImageElement): CropBox {
  const ar = image.naturalWidth / image.naturalHeight;
  if (ar > 1.25) {
    const w = Math.min(0.86, (0.86 / ar) * 1.05);
    return { x: (1 - w) * 0.5, y: 0.06, w, h: 0.88 };
  }
  return { x: 0.08, y: 0.06, w: 0.84, h: 0.88 };
}

/** Head centre (hx, hy) and cheek half-width r in image pixels → normalized crop box. */
function cropFromFace(image: HTMLImageElement, hx: number, hy: number, r: number): CropBox {
  const iw = image.naturalWidth;
  const ih = image.naturalHeight;
  let cw = Math.max(48, r / FACE_HALF_W);
  let chh = cw * CROP_ASPECT;
  const fit = Math.min(1, iw / cw, ih / chh);
  cw *= fit;
  chh *= fit;
  const x0 = clamp(hx - 0.5 * cw, 0, iw - cw);
  const y0 = clamp(hy - FACE_CENTER_Y * chh, 0, ih - chh);
  return { x: x0 / iw, y: y0 / ih, w: cw / iw, h: chh / ih };
}

// ---------------------------------------------------------------------------------------------
// Workspace drawing

function tipText(): string {
  if (!img) return '';
  if (sourceType === 'drawing') return t('photo.tip_drawing');
  return framingStep === 'nose' ? t('photo.tip_nose') : t('photo.tip_framed');
}

function setFramingStep(step: FramingStep): void {
  framingStep = step;
  faceGesture = null;
  stageTipEl.textContent = tipText();
  stageTipEl.classList.toggle('prompt', step === 'nose' && sourceType === 'photo' && Boolean(img));
  photoCanvas.classList.toggle('pick-face', step === 'nose');
  btnSkipFace.hidden = step !== 'nose';
  btnRenose.hidden = sourceType !== 'photo' || step === 'nose';
}

function strokeFaceRing(cx: number, cy: number, r: number): void {
  photoCtx.save();
  photoCtx.setLineDash([]);
  photoCtx.lineWidth = 4;
  photoCtx.strokeStyle = 'rgba(30, 20, 12, 0.45)';
  photoCtx.beginPath();
  photoCtx.ellipse(cx, cy, r, r * FACE_ASPECT, 0, 0, Math.PI * 2);
  photoCtx.stroke();
  photoCtx.lineWidth = 2;
  photoCtx.strokeStyle = '#F39A4C';
  photoCtx.stroke();
  photoCtx.restore();
}

function drawWorkspace(): void {
  if (!img) return;
  const rect = stageEl.getBoundingClientRect();
  const cw = Math.max(1, rect.width);
  const ch = Math.max(1, rect.height);
  const dpr = window.devicePixelRatio || 1;
  const pw = Math.round(cw * dpr);
  const ph = Math.round(ch * dpr);
  if (photoCanvas.width !== pw || photoCanvas.height !== ph) {
    photoCanvas.width = pw;
    photoCanvas.height = ph;
  }
  photoCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  photoCtx.clearRect(0, 0, cw, ch);

  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const scale = Math.min(cw / iw, ch / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  const ox = (cw - dw) * 0.5;
  const oy = (ch - dh) * 0.5;
  layout = { ox, oy, dw, dh, scale };

  photoCtx.fillStyle = '#231E1A';
  photoCtx.fillRect(0, 0, cw, ch);
  photoCtx.drawImage(img, ox, oy, dw, dh);

  if (framingStep === 'nose') {
    if (faceGesture) {
      const r = Math.max(faceGesture.r, 3);
      const hcx = faceGesture.x;
      const hcy = faceGesture.y - NOSE_BELOW * r;
      if (faceGesture.r >= 6) {
        // Preview of the crop this face will produce.
        const c = cropFromFace(img, (hcx - ox) / scale, (hcy - oy) / scale, r / scale);
        photoCtx.save();
        photoCtx.strokeStyle = 'rgba(247, 194, 129, 0.85)';
        photoCtx.lineWidth = 1.5;
        photoCtx.setLineDash([6, 4]);
        photoCtx.strokeRect(ox + c.x * dw, oy + c.y * dh, c.w * dw, c.h * dh);
        photoCtx.restore();
        strokeFaceRing(hcx, hcy, r);
      }
      photoCtx.save();
      photoCtx.fillStyle = '#F39A4C';
      photoCtx.strokeStyle = '#FFFFFF';
      photoCtx.lineWidth = 2;
      photoCtx.beginPath();
      photoCtx.arc(faceGesture.x, faceGesture.y, 4.5, 0, Math.PI * 2);
      photoCtx.fill();
      photoCtx.stroke();
      photoCtx.restore();
    }
    return;
  }

  // Dim everything outside the crop.
  const rx = ox + crop.x * dw;
  const ry = oy + crop.y * dh;
  const rw = crop.w * dw;
  const rh = crop.h * dh;
  photoCtx.save();
  photoCtx.fillStyle = 'rgba(20, 14, 10, 0.42)';
  photoCtx.beginPath();
  photoCtx.rect(0, 0, cw, ch);
  photoCtx.rect(rx, ry, rw, rh);
  photoCtx.fill('evenodd');

  photoCtx.strokeStyle = '#F7C281';
  photoCtx.lineWidth = 2;
  photoCtx.setLineDash([6, 4]);
  photoCtx.strokeRect(rx, ry, rw, rh);

  if (sourceType === 'photo') {
    // Torso guide (the analyzer's body zone: centre 0.5, 0.74; radii 0.38 × 0.24).
    photoCtx.strokeStyle = 'rgba(255, 252, 245, 0.48)';
    photoCtx.lineWidth = 1.3;
    photoCtx.setLineDash([3, 3]);
    photoCtx.beginPath();
    photoCtx.ellipse(rx + rw * 0.5, ry + rh * 0.74, rw * 0.38, rh * 0.24, 0, 0, Math.PI * 2);
    photoCtx.stroke();
  }
  photoCtx.restore();
  if (sourceType === 'photo') {
    strokeFaceRing(rx + rw * 0.5, ry + rh * FACE_CENTER_Y, rw * FACE_HALF_W);
  }
}

function canvasPoint(e: PointerEvent | WheelEvent): { x: number; y: number } {
  const rect = photoCanvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

// ---------------------------------------------------------------------------------------------
// Analysis

function skinName(): string {
  const typed = nameEl.value.trim();
  if (typed) return typed.slice(0, 40);
  return fileBaseName || t('photo.name_default');
}

function skinTextFor(spec: Record<string, unknown>): string {
  const baseShape = (spec.shape && typeof spec.shape === 'object' ? spec.shape : {}) as Record<string, unknown>;
  return exportWorkshopSkinText({
    ...spec,
    shape: { ...baseShape, ...shapeOverrides },
    name: skinName(),
    author: 'TapWhisker',
  });
}

function clearResult(): void {
  analyzedSpec = null;
  preview.setSkin(null);
  previewEmptyEl.hidden = false;
  swatchesEl.innerHTML = '';
  btnSave.disabled = true;
  syncShapeInputs();
}

// ---------------------------------------------------------------------------------------------
// Shape sliders

function shapeValue(key: ShapeKey): number {
  const override = shapeOverrides[key];
  if (typeof override === 'number') return override;
  const shape = analyzedSpec?.shape as Record<string, unknown> | undefined;
  const analyzed = shape?.[key];
  return typeof analyzed === 'number' ? analyzed : workshopShapeRange(key)[2];
}

function syncShapeInputs(): void {
  const enabled = Boolean(analyzedSpec) && sourceType === 'photo';
  shapeCardEl.classList.toggle('disabled', !enabled);
  for (const [key, input] of shapeInputs) {
    input.disabled = !enabled;
    input.value = String(shapeValue(key));
  }
}

/** Redraws the preview with the current shape values; the analysis itself is reused. */
function refreshPreview(): void {
  previewRefreshQueued = false;
  if (!analyzedSpec) return;
  const parsed = parseWorkshopSkin(skinTextFor(analyzedSpec));
  if (!parsed.ok) {
    setStatus('error', describeError(parsed.code, parsed.detail));
    return;
  }
  preview.setSkin(parsed.skin);
}

function buildShapeControls(): void {
  const grid = $('shape-grid');
  for (const key of SHAPE_KEYS) {
    const [lo, hi, def] = workshopShapeRange(key);
    const item = document.createElement('label');
    item.className = 'shape-item';
    const label = document.createElement('span');
    label.dataset.i18n = `photo.shape_${key}`;
    label.textContent = t(`photo.shape_${key}`);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(lo);
    input.max = String(hi);
    input.step = '0.01';
    input.value = String(def);
    input.disabled = true;
    input.addEventListener('input', () => {
      shapeOverrides[key] = Number(input.value);
      if (!previewRefreshQueued) {
        previewRefreshQueued = true;
        requestAnimationFrame(refreshPreview);
      }
    });
    item.append(label, input);
    grid.append(item);
    shapeInputs.set(key, input);
  }
  $('btn-shape-reset').addEventListener('click', () => {
    shapeOverrides = {};
    syncShapeInputs();
    refreshPreview();
  });
}

buildShapeControls();

function renderSwatches(result: AnalyzerResult): void {
  swatchesEl.innerHTML = '';
  for (const s of result.swatches ?? []) {
    if (typeof s.hex !== 'string') continue;
    const dot = document.createElement('span');
    dot.className = 'swatch';
    dot.style.background = s.hex.slice(0, 7);
    dot.title = s.hex.slice(0, 7);
    swatchesEl.appendChild(dot);
  }
}

function runAnalysis(): void {
  window.clearTimeout(analyzeTimer);
  analyzeTimer = 0;
  if (!img || (sourceType === 'photo' && framingStep === 'nose')) return;
  let result: AnalyzerResult;
  try {
    result =
      sourceType === 'drawing'
        ? analyzer().buildOriginalDrawingSkin(img, crop, {
            removeBg: removeBgEl.checked,
            eyeMode,
            hideBase: true,
            useCustomCrop: userAdjustedCrop,
            name: skinName(),
          })
        : analyzer().analyzeCatPhoto(img, crop, {
            sourceType: 'photo',
            colorCount,
            addTabby,
            name: skinName(),
          });
  } catch (err) {
    clearResult();
    setStatus('error', t('photo.err_analyze', { detail: errorFrom(err).detail }));
    return;
  }

  const text = skinTextFor(result.spec);
  const parsed = parseWorkshopSkin(text);
  if (!parsed.ok) {
    clearResult();
    setStatus('error', describeError(parsed.code, parsed.detail));
    return;
  }
  analyzedSpec = result.spec;
  preview.setSkin(parsed.skin);
  previewEmptyEl.hidden = true;
  renderSwatches(result);
  syncShapeInputs();
  btnSave.disabled = saving;
  setStatus('info', t('photo.ready'));
}

function scheduleAnalysis(delayMs = ANALYZE_DEBOUNCE_MS): void {
  window.clearTimeout(analyzeTimer);
  if (img && !(sourceType === 'photo' && framingStep === 'nose')) setStatus('info', t('photo.analyzing'));
  analyzeTimer = window.setTimeout(runAnalysis, delayMs);
}

// ---------------------------------------------------------------------------------------------
// Image loading and framing

function startFraming(): void {
  if (!img) return;
  userAdjustedCrop = false;
  shapeOverrides = {};
  clearResult();
  if (sourceType === 'drawing') {
    crop = analyzer().detectDrawingCrop(img);
    setFramingStep('framed');
    drawWorkspace();
    scheduleAnalysis(30);
  } else {
    crop = defaultCrop(img);
    setFramingStep('nose');
    drawWorkspace();
    setStatus('info', t('photo.wait_nose'));
  }
}

function loadFile(file: File | null | undefined): void {
  if (!file) return;
  if (file.type && !file.type.startsWith('image/')) {
    setStatus('error', t('photo.err_image'));
    return;
  }
  const reader = new FileReader();
  reader.onerror = () => setStatus('error', t('photo.err_image'));
  reader.onload = () => {
    const next = new Image();
    next.onload = () => {
      if (!next.naturalWidth || !next.naturalHeight) {
        setStatus('error', t('photo.err_image'));
        return;
      }
      img = next;
      fileBaseName = (file.name || '').replace(/\.[^.]+$/, '').trim().slice(0, 24);
      nameEl.value = '';
      nameEl.placeholder = fileBaseName || t('photo.name_default');
      stageEmptyEl.hidden = true;
      photoCanvas.hidden = false;
      stageEl.classList.add('has-image');
      toolbarEl.hidden = false;
      startFraming();
    };
    next.onerror = () => setStatus('error', t('photo.err_image'));
    next.src = String(reader.result);
  };
  reader.readAsDataURL(file);
}

function finishFaceGesture(): void {
  const g = faceGesture;
  if (!g || !img) return;
  const { ox, oy, scale } = layout;
  const noseX = (g.x - ox) / scale;
  const noseY = (g.y - oy) / scale;
  // A plain click gets the typical size of a cat face in a phone photo; the wheel fine-tunes it.
  const r = g.r >= 6 ? g.r / scale : 0.19 * Math.min(img.naturalWidth, img.naturalHeight);
  crop = cropFromFace(img, noseX, noseY - NOSE_BELOW * r, r);
  setFramingStep('framed');
  drawWorkspace();
  scheduleAnalysis(30);
}

photoCanvas.addEventListener('pointerdown', (e) => {
  if (!img || e.button !== 0) return;
  const p = canvasPoint(e);
  photoCanvas.setPointerCapture(e.pointerId);
  if (sourceType === 'photo' && framingStep === 'nose') {
    faceGesture = { x: p.x, y: p.y, r: 0 };
    drawWorkspace();
    return;
  }
  dragStart = { cx: p.x, cy: p.y, cropX: crop.x, cropY: crop.y };
  photoCanvas.classList.add('dragging');
});

photoCanvas.addEventListener('pointermove', (e) => {
  const p = canvasPoint(e);
  if (faceGesture) {
    // Nose → cheek edge is ~1.03 cheek half-widths (the nose sits a little below the head centre).
    faceGesture.r = Math.hypot(p.x - faceGesture.x, p.y - faceGesture.y) / 1.03;
    drawWorkspace();
    return;
  }
  if (!dragStart || layout.dw <= 0 || layout.dh <= 0) return;
  crop.x = clamp(dragStart.cropX + (p.x - dragStart.cx) / layout.dw, 0, 1 - crop.w);
  crop.y = clamp(dragStart.cropY + (p.y - dragStart.cy) / layout.dh, 0, 1 - crop.h);
  drawWorkspace();
});

photoCanvas.addEventListener('pointerup', () => {
  if (faceGesture) {
    finishFaceGesture();
    return;
  }
  if (dragStart) {
    dragStart = null;
    photoCanvas.classList.remove('dragging');
    userAdjustedCrop = true;
    scheduleAnalysis();
  }
});

photoCanvas.addEventListener('pointercancel', () => {
  faceGesture = null;
  dragStart = null;
  photoCanvas.classList.remove('dragging');
  drawWorkspace();
});

photoCanvas.addEventListener(
  'wheel',
  (e) => {
    if (!img || (sourceType === 'photo' && framingStep === 'nose')) return;
    e.preventDefault();
    // Zoom about the face ring so the face stays put; keep the crop's shape.
    let factor = e.deltaY > 0 ? 1.07 : 0.93;
    factor = Math.min(factor, 1 / crop.w, 1 / crop.h);
    factor = Math.max(factor, 0.06 / crop.w, 0.06 / crop.h);
    const fx = crop.x + crop.w * 0.5;
    const fy = crop.y + crop.h * FACE_CENTER_Y;
    crop.w *= factor;
    crop.h *= factor;
    crop.x = clamp(fx - crop.w * 0.5, 0, 1 - crop.w);
    crop.y = clamp(fy - crop.h * FACE_CENTER_Y, 0, 1 - crop.h);
    userAdjustedCrop = true;
    drawWorkspace();
    scheduleAnalysis();
  },
  { passive: false },
);

// Drag and drop onto the stage.
stageEl.addEventListener('dragover', (e) => {
  e.preventDefault();
  stageEl.classList.add('drag-over');
});
stageEl.addEventListener('dragleave', () => stageEl.classList.remove('drag-over'));
stageEl.addEventListener('drop', (e) => {
  e.preventDefault();
  stageEl.classList.remove('drag-over');
  loadFile(e.dataTransfer?.files?.[0]);
});

$('btn-choose').addEventListener('click', () => {
  fileInput.value = '';
  fileInput.click();
});
$('btn-change').addEventListener('click', () => {
  fileInput.value = '';
  fileInput.click();
});
fileInput.addEventListener('change', () => loadFile(fileInput.files?.[0]));

btnRenose.addEventListener('click', () => {
  if (!img) return;
  clearResult();
  setFramingStep('nose');
  drawWorkspace();
  setStatus('info', t('photo.wait_nose'));
});

btnSkipFace.addEventListener('click', () => {
  if (!img) return;
  crop = defaultCrop(img);
  setFramingStep('framed');
  drawWorkspace();
  scheduleAnalysis(30);
});

new ResizeObserver(() => drawWorkspace()).observe(stageEl);

// ---------------------------------------------------------------------------------------------
// Options

function bindPills(containerId: string, attr: string, onPick: (value: string) => void): void {
  const container = $(containerId);
  container.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(`[data-${attr}]`);
    if (!btn || !container.contains(btn)) return;
    container.querySelectorAll('.seg-item').forEach((el) => el.classList.toggle('active', el === btn));
    onPick(btn.dataset[attr] ?? '');
  });
}

bindPills('source-pills', 'source', (value) => {
  const next: SourceType = value === 'drawing' ? 'drawing' : 'photo';
  if (next === sourceType) return;
  sourceType = next;
  photoOptionsEl.hidden = sourceType !== 'photo';
  drawingOptionsEl.hidden = sourceType !== 'drawing';
  shapeCardEl.hidden = sourceType !== 'photo';
  stageSubEl.textContent = t(sourceType === 'photo' ? 'photo.drop_sub_photo' : 'photo.drop_sub_drawing');
  stageSubEl.dataset.i18n = sourceType === 'photo' ? 'photo.drop_sub_photo' : 'photo.drop_sub_drawing';
  if (img) startFraming();
  else setFramingStep('framed');
});

bindPills('color-pills', 'k', (value) => {
  colorCount = clamp(Number(value) || 3, 2, 5);
  scheduleAnalysis(30);
});

bindPills('tabby-pills', 'tabby', (value) => {
  addTabby = value === 'on' || value === 'off' ? value : 'auto';
  scheduleAnalysis(30);
});

bindPills('eye-pills', 'eye', (value) => {
  eyeMode = value === 'live' ? 'live' : 'keep';
  scheduleAnalysis(30);
});

removeBgEl.addEventListener('change', () => scheduleAnalysis(30));

// ---------------------------------------------------------------------------------------------
// Save

btnSave.addEventListener('click', () => {
  void save();
});

async function save(): Promise<void> {
  if (saving || !analyzedSpec) return;
  const text = skinTextFor(analyzedSpec);
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > WORKSHOP_MAX_BYTES) {
    setStatus('error', describeError('tooLarge', `${bytes} bytes`));
    return;
  }
  const parsed = parseWorkshopSkin(text);
  if (!parsed.ok) {
    setStatus('error', describeError(parsed.code, parsed.detail));
    return;
  }
  saving = true;
  btnSave.disabled = true;
  btnSave.textContent = t('photo.saving');
  try {
    const outcome = await invoke<WorkshopImportOutcome>('import_workshop_skin', { content: text });
    await invoke('select_workshop_skin', { id: outcome.skin.id });
    setStatus(
      'success',
      t(outcome.duplicate ? 'photo.saved_duplicate' : 'photo.saved', { name: outcome.skin.name }),
    );
  } catch (err) {
    const { code, detail } = errorFrom(err);
    setStatus('error', describeError(code, detail));
  } finally {
    saving = false;
    btnSave.textContent = t('photo.save');
    btnSave.disabled = !analyzedSpec;
  }
}

// ---------------------------------------------------------------------------------------------
// Start

async function init(): Promise<void> {
  try {
    const [settings, resolved] = await Promise.all([
      invoke<AppSettingsLite>('get_settings'),
      invoke<string>('get_resolved_locale').catch(() => ''),
    ]);
    setActiveLocale(settings.language, resolved || null);
  } catch {
    setActiveLocale(null, null);
  }
  applyDomTranslations();
  nameEl.placeholder = t('photo.name_default');
  setFramingStep('framed');
}

void init();
