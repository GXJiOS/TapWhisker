/*
 * Long-press delete for imported items in the settings menu (workshop skins, keyboard themes,
 * accessories). Holding a chip for `HOLD_MS` turns it into a red "删除？"; a click on it then
 * deletes, while a click elsewhere or `ARM_MS` without one puts it back. A short click keeps its
 * usual meaning (select / wear), and the click that ends a long press does nothing else.
 */
import { t } from './i18n';

const HOLD_MS = 600;
const ARM_MS = 3000;

export function attachLongPressDelete(pill: HTMLButtonElement, onDelete: () => Promise<void>): void {
  pill.classList.add('long-press');
  pill.style.setProperty('--hold-ms', `${HOLD_MS}ms`);
  let holdTimer = 0;
  let armTimer = 0;
  let armed = false;
  /** Set when a hold completes, so the click that follows the release is swallowed. */
  let swallowClick = false;
  let confirmEl: HTMLSpanElement | null = null;

  const stopHold = () => {
    window.clearTimeout(holdTimer);
    holdTimer = 0;
    pill.classList.remove('pressing');
  };
  const disarm = () => {
    window.clearTimeout(armTimer);
    armTimer = 0;
    armed = false;
    confirmEl?.remove();
    confirmEl = null;
    document.removeEventListener('pointerdown', onOutside, true);
  };
  const onOutside = (e: PointerEvent) => {
    if (!pill.contains(e.target as Node)) disarm();
  };
  const arm = () => {
    stopHold();
    armed = true;
    swallowClick = true;
    confirmEl = document.createElement('span');
    confirmEl.className = 'press-confirm';
    confirmEl.textContent = t('menu.item_delete_confirm');
    pill.appendChild(confirmEl);
    armTimer = window.setTimeout(disarm, ARM_MS);
    document.addEventListener('pointerdown', onOutside, true);
  };

  pill.addEventListener('pointerdown', (e) => {
    if (armed) {
      // A fresh press on the armed chip is the confirming one (the hold may have ended off the chip).
      swallowClick = false;
      return;
    }
    if (e.button !== 0 || pill.disabled) return;
    pill.classList.add('pressing');
    holdTimer = window.setTimeout(arm, HOLD_MS);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel'] as const) {
    pill.addEventListener(type, stopHold);
  }
  pill.addEventListener('contextmenu', (e) => e.preventDefault());
  // Capture on the pill runs before the card's own click handling on its ancestors.
  pill.addEventListener(
    'click',
    (e) => {
      if (swallowClick) {
        swallowClick = false;
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      if (!armed) return;
      e.stopPropagation();
      e.preventDefault();
      disarm();
      pill.disabled = true;
      void onDelete().finally(() => {
        pill.disabled = false;
      });
    },
    true,
  );
}
