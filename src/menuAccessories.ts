/*
 * Settings menu card for workshop accessories: the downloaded ones as chips. A click wears or
 * takes off an accessory (several can be worn); the × deletes it. Accessories show on 2.5D skins.
 */
import { invoke } from '@tauri-apps/api/core';
import { t } from './i18n';
import { attachLongPressDelete } from './menuLongPressDelete';

interface AccessoryMeta {
  id: string;
  name: string;
  author: string;
}

export interface AccessorySettingsSlice {
  workshopAccessoryIds?: string[];
}

function errorDetail(err: unknown): string {
  if (err && typeof err === 'object' && 'detail' in err) return String((err as { detail?: unknown }).detail ?? '');
  return err instanceof Error ? err.message : String(err ?? '');
}

export class AccessoryCard {
  private items: AccessoryMeta[] = [];
  /** Thumbnail data URLs by accessory id. */
  private thumbs = new Map<string, string>();
  private worn: string[] = [];
  private hasWorkshopSkin = false;
  private busy = false;

  constructor(
    private readonly els: { pills: HTMLElement; status: HTMLElement; hint: HTMLElement },
    /** Receives the settings the backend saved after wearing or taking off. */
    private readonly onSettings: (updated: AccessorySettingsSlice) => void,
  ) {
    els.pills.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-accessory]');
      if (!btn || !els.pills.contains(btn) || this.busy) return;
      void this.toggle(btn.dataset.accessory ?? '');
    });
  }

  /** Worn accessories and whether a 2.5D skin is selected (accessories show only there). */
  setState(worn: readonly string[] | undefined, hasWorkshopSkin: boolean): void {
    this.worn = [...(worn ?? [])];
    this.hasWorkshopSkin = hasWorkshopSkin;
    this.render();
  }

  async refresh(): Promise<void> {
    let list: AccessoryMeta[] = [];
    try {
      const loaded = await invoke<AccessoryMeta[]>('list_workshop_accessories');
      list = Array.isArray(loaded) ? loaded : [];
    } catch {
      list = [];
    }
    this.items = list;
    await Promise.all(
      list
        .filter((m) => !this.thumbs.has(m.id))
        .map(async (m) => {
          try {
            const raw = JSON.parse(await invoke<string>('get_workshop_accessory', { id: m.id })) as { png?: unknown };
            if (typeof raw.png === 'string') this.thumbs.set(m.id, `data:image/png;base64,${raw.png}`);
          } catch {
            // chip shows without a thumbnail
          }
        }),
    );
    this.render();
  }

  render(): void {
    const { pills, hint } = this.els;
    pills.textContent = '';
    hint.hidden = this.items.length === 0 || this.hasWorkshopSkin;
    if (this.items.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'setting-label thumb-empty';
      empty.textContent = t('menu.accessory_empty');
      pills.appendChild(empty);
      return;
    }
    for (const m of this.items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'thumb-tile acc-tile';
      btn.dataset.accessory = m.id;
      btn.title = m.author ? `${m.name} · ${m.author}` : m.name;
      btn.setAttribute('aria-label', m.name);
      btn.classList.toggle('active', this.worn.includes(m.id));
      const thumb = this.thumbs.get(m.id);
      if (thumb) {
        const img = document.createElement('img');
        img.src = thumb;
        img.alt = '';
        btn.appendChild(img);
      }
      attachLongPressDelete(btn, () => this.remove(m));
      pills.appendChild(btn);
    }
  }

  private showStatus(kind: 'ok' | 'error', text: string): void {
    const { status } = this.els;
    status.textContent = text;
    status.style.color = kind === 'error' ? '#ff8a8a' : '#9be37a';
    status.hidden = false;
  }

  private async toggle(id: string): Promise<void> {
    const wearing = this.worn.includes(id);
    const next = wearing ? this.worn.filter((w) => w !== id) : [...this.worn, id];
    this.busy = true;
    try {
      const updated = await invoke<AccessorySettingsSlice>('set_worn_accessories', { ids: next });
      const nowWorn = updated.workshopAccessoryIds ?? [];
      if (!wearing && !nowWorn.includes(id)) this.showStatus('error', t('menu.accessory_full'));
      this.worn = nowWorn;
      this.onSettings(updated);
      this.render();
    } catch (err) {
      this.showStatus('error', `${t('menu.workshop_err_saveFailed')}（${errorDetail(err)}）`);
    } finally {
      this.busy = false;
    }
  }

  private async remove(meta: AccessoryMeta): Promise<void> {
    this.busy = true;
    try {
      const list = await invoke<AccessoryMeta[]>('delete_workshop_accessory', { id: meta.id });
      this.items = Array.isArray(list) ? list : this.items.filter((m) => m.id !== meta.id);
      this.thumbs.delete(meta.id);
      if (this.worn.includes(meta.id)) {
        this.worn = this.worn.filter((w) => w !== meta.id);
        this.onSettings({ workshopAccessoryIds: this.worn });
      }
      this.render();
      this.showStatus('ok', t('menu.item_deleted', { name: meta.name }));
    } catch (err) {
      this.showStatus('error', `${t('menu.workshop_err_deleteFailed')}（${errorDetail(err)}）`);
    } finally {
      this.busy = false;
    }
  }
}
