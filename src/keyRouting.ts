/**
 * Which limb presses a key — one rule for the 2D and 2.5D cats.
 *
 * 1. Key in the hind-leg list → hind leg.
 * 2. Otherwise key in the tail list → tail.
 * 3. Otherwise → front paw (each engine keeps its own paw choice).
 *
 * Key ids are the host keyboard layout ids (`KeySpec.id`, e.g. `space`, `enter`, `bs`).
 * Which hind leg (left/right) is up to the engine: the side of the cat's centre the key is drawn on.
 */

export type Limb = 'paw' | 'tail' | 'hind';
export type LimbSide = 'left' | 'right';

export interface LimbKeyConfig {
  tailKeyIds: ReadonlySet<string>;
  hindKeyIds: ReadonlySet<string>;
}

export const DEFAULT_TAIL_KEY_IDS: readonly string[] = ['enter', 'bs', 'esc'];
export const DEFAULT_HIND_KEY_IDS: readonly string[] = ['space'];

/** Builds a config from settings lists; a key in both lists belongs to the hind leg. */
export function makeLimbKeyConfig(
  tailKeyIds: readonly string[] | null | undefined,
  hindKeyIds: readonly string[] | null | undefined,
): LimbKeyConfig {
  const hind = new Set(Array.isArray(hindKeyIds) ? hindKeyIds : DEFAULT_HIND_KEY_IDS);
  const tail = new Set(
    (Array.isArray(tailKeyIds) ? tailKeyIds : DEFAULT_TAIL_KEY_IDS).filter((id) => !hind.has(id)),
  );
  return { tailKeyIds: tail, hindKeyIds: hind };
}

export function routeKey(keyId: string | null | undefined, config: LimbKeyConfig): Limb {
  if (!keyId) return 'paw';
  if (config.hindKeyIds.has(keyId)) return 'hind';
  if (config.tailKeyIds.has(keyId)) return 'tail';
  return 'paw';
}

/** Screen side of the cat's centre a drawn key lies on; a key centred on it uses the right leg. */
export function sideOfCenter(keyCenterX: number, catCenterX: number): LimbSide {
  return keyCenterX < catCenterX ? 'left' : 'right';
}
