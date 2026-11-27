/*
 * Settings menu card for keyboard themes: the built-in themes plus imported `.kurokb` files.
 * Selecting or importing goes through the backend, which saves the choice and broadcasts the
 * new settings to every window.
 */
import { invoke } from '@tauri-apps/api/core';
import { t } from './i18n';
import { attachLongPressDelete } from './menuLongPressDelete';
import {
  BUILTIN_KEYBOARD_THEMES,
  KEYBOARD_THEME_MAX_BYTES,
  parseKeyboardTheme,
  type BuiltinKeyboardThemeId,
  type KeyboardThemeColors,
} from './keyboardTheme';

interface KeyboardThemeMeta {
  id: string;
  name: string;
  author: string;
  bytes: number;
  importedAt: number;
}

interface KeyboardThemeImportOutcome {
  skin: KeyboardThemeMeta;
  duplicate: boolean;
}

export interface KeyboardThemeSettingsSlice {
  keyboardThemeId?: string | null;
}

const BUILTINS: Array<{ id: BuiltinKeyboardThemeId; labelKey: string }> = [
  { id: 'classicMilk', labelKey: 'menu.kbtheme_classic' },
  { id: 'midnightHacker', labelKey: 'menu.kbtheme_midnight' },
  { id: 'retroCream', labelKey: 'menu.kbtheme_retro' },
];

/** Error codes with a keyboard-theme message; the others reuse the workshop wording. */
const THEME_ERROR_CODES = new Set(['tooLarge', 'unsupportedVersion', 'invalidSkin', 'notFound']);
const SHARED_ERROR_CODES = new Set(['invalidJson', 'saveFailed', 'deleteFailed']);

/** `fallbackKey` names the message for codes without their own (import or switch failed). */
function describeError(code: string, detail: string, fallbackKey = 'menu.workshop_err_unknown'): string {
  const head = THEME_ERROR_CODES.has(code)
    ? t(`menu.kbtheme_err_${code}`)
    : SHARED_ERROR_CODES.has(code)
      ? t(`menu.workshop_err_${code}`)
      : t(fallbackKey);
  return detail ? `${head}（${detail}）` : head;
}

function errorFrom(err: unknown): { code: string; detail: string } {
  if (err && typeof err === 'object' && 'code' in err) {
    const e = err as { code?: unknown; detail?: unknown };
    return { code: String(e.code ?? ''), detail: typeof e.detail === 'string' ? e.detail : '' };
  }
  return { code: 'unknown', detail: err instanceof Error ? err.message : String(err ?? '') };
}

function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsText(file);
  });
}

export class KeyboardThemeCard {
  private themes: KeyboardThemeMeta[] = [];
  /** Colors of imported themes, for the pill swatches. */
  private colors = new Map<string, KeyboardThemeColors>();
  private selected: string | null = null;
  private busy = false;
  private selectSeq = 0;

  constructor(
    private readonly els: {
      pills: HTMLElement;
      status: HTMLElement;
      fileInput: HTMLInputElement;
    },
    /** Receives the settings the backend saved after a selection. */
    private readonly onSettings: (updated: KeyboardThemeSettingsSlice) => void,
  ) {
    els.fileInput.addEventListener('change', () => {
      const file = els.fileInput.files?.[0];
      if (file) void this.importFile(file);
    });
    els.pills.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-kbtheme]');
      if (!btn || !els.pills.contains(btn) || this.busy) return;
      const id = btn.dataset.kbtheme ?? '';
      void this.select(id === 'classicMilk' ? null : id);
    });
  }

  /** Opens the file chooser; call it from the import button's click (user activation). */
  openImport(): void {
    if (this.busy) return;
    this.els.fileInput.value = '';
    this.els.fileInput.click();
  }

  /** Marks the theme in use (from the current settings) and redraws the pills in the current language. */
  setSelected(id: string | null | undefined): void {
    this.selected = id && id !== 'classicMilk' ? id : null;
    this.render();
  }

  /** Reloads the imported themes from the backend. */
  async refresh(): Promise<void> {
    let list: KeyboardThemeMeta[] = [];
    try {
      const loaded = await invoke<KeyboardThemeMeta[]>('list_keyboard_themes');
      list = Array.isArray(loaded) ? loaded : [];
    } catch {
      list = [];
    }
    this.themes = list;
    await Promise.all(
      list
        .filter((m) => !this.colors.has(m.id))
        .map(async (m) => {
          try {
            const parsed = parseKeyboardTheme(await invoke<string>('get_keyboard_theme', { id: m.id }));
            if (parsed.ok) this.colors.set(m.id, parsed.colors);
          } catch {
            // the pill shows without a swatch
          }
        }),
    );
    this.render();
  }

  render(): void {
    const { pills } = this.els;
    pills.textContent = '';
    for (const b of BUILTINS) {
      pills.appendChild(
        this.pill(b.id, t(b.labelKey), BUILTIN_KEYBOARD_THEMES[b.id], b.id === 'classicMilk' ? !this.selected : this.selected === b.id),
      );
    }
    for (const m of this.themes) {
      const btn = this.pill(m.id, m.name, this.colors.get(m.id) ?? null, this.selected === m.id);
      btn.title = m.author ? `${m.name} · ${m.author}` : m.name;
      attachLongPressDelete(btn, () => this.remove(m));
      pills.appendChild(btn);
    }
  }

  private async remove(meta: KeyboardThemeMeta): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const list = await invoke<KeyboardThemeMeta[]>('delete_keyboard_theme', { id: meta.id });
      this.themes = Array.isArray(list) ? list : this.themes.filter((m) => m.id !== meta.id);
      this.colors.delete(meta.id);
      if (this.selected === meta.id) {
        this.selected = null;
        this.onSettings({ keyboardThemeId: null });
      }
      this.render();
      this.showStatus('ok', t('menu.item_deleted', { name: meta.name }));
    } catch (err) {
      const { code, detail } = errorFrom(err);
      this.showStatus('error', describeError(code, detail));
    } finally {
      this.busy = false;
    }
  }

  /** A tile with the theme's keyboard and mouse drawn on it; the name shows on hover. */
  private pill(id: string, label: string, colors: KeyboardThemeColors | null, active: boolean): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'thumb-tile kb-tile';
    btn.dataset.kbtheme = id;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.classList.toggle('active', active);
    if (colors) {
      const canvas = document.createElement('canvas');
      canvas.width = 216;
      canvas.height = 97;
      btn.appendChild(canvas);
      void import('./workshop/workshopEngine')
        .then((mod) => {
          const ctx = canvas.getContext('2d');
          if (ctx) mod.drawKeyboardCard(ctx, colors);
        })
        .catch(() => {});
    }
    return btn;
  }

  private showStatus(kind: 'busy' | 'ok' | 'error', text: string): void {
    const { status } = this.els;
    status.textContent = text;
    status.style.color = kind === 'error' ? '#ff8a8a' : kind === 'ok' ? '#9be37a' : '#b7c0ce';
    status.hidden = false;
  }

  private async select(id: string | null): Promise<boolean> {
    const seq = ++this.selectSeq;
    let updated: KeyboardThemeSettingsSlice;
    try {
      updated = await invoke<KeyboardThemeSettingsSlice>('select_keyboard_theme', { id });
    } catch (err) {
      const { code, detail } = errorFrom(err);
      this.showStatus('error', describeError(code, detail, 'menu.kbtheme_err_switch'));
      return false;
    }
    if (seq === this.selectSeq) {
      this.setSelected(updated.keyboardThemeId ?? null);
      this.onSettings(updated);
    }
    return true;
  }

  private async importFile(file: File): Promise<void> {
    if (this.busy) return;
    if (file.size > KEYBOARD_THEME_MAX_BYTES) {
      this.showStatus('error', describeError('tooLarge', `${file.size} bytes`));
      return;
    }
    this.busy = true;
    this.showStatus('busy', t('menu.kbtheme_importing'));
    try {
      const text = await readFileText(file);
      const parsed = parseKeyboardTheme(text);
      if (!parsed.ok) {
        this.showStatus('error', describeError(parsed.code, parsed.detail));
        return;
      }
      let outcome: KeyboardThemeImportOutcome;
      try {
        outcome = await invoke<KeyboardThemeImportOutcome>('import_keyboard_theme', { content: text });
      } catch (err) {
        const { code, detail } = errorFrom(err);
        this.showStatus('error', describeError(code, detail));
        return;
      }
      this.colors.set(outcome.skin.id, parsed.colors);
      if (!this.themes.some((m) => m.id === outcome.skin.id)) this.themes = [...this.themes, outcome.skin];
      this.render();
      if (await this.select(outcome.skin.id)) {
        this.showStatus(
          'ok',
          t(outcome.duplicate ? 'menu.kbtheme_duplicate' : 'menu.kbtheme_imported', { name: outcome.skin.name }),
        );
      }
    } catch (err) {
      this.showStatus('error', describeError('unknown', errorFrom(err).detail));
    } finally {
      this.busy = false;
    }
  }
}
