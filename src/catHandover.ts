/*
 * Cat handover: when the selected cat changes, the shown cat is picked up and lifted out of view,
 * the new cat is applied while hidden, then it drops in from above and lands. Each engine plays
 * its own picked-up pose and landing through `setCarried`; the host draws the lift and fade
 * (`present`), so the keyboard can stay in place.
 */

export interface CatHandoverHooks {
  /**
   * Picks up (`true`) or puts down (`false`) whichever cat is shown now. `land = false` puts it
   * down without the landing effects (the cat being handed away).
   */
  setCarried(carried: boolean, land?: boolean): void;
  /** Applies the latest selected cat; called while it is hidden. */
  swap(): void;
  /** True once the newly selected cat can be drawn (2.5D skins load asynchronously). */
  isReady(): boolean;
  /** Draws the cat `lift` (0 = resting, 1 = fully lifted) above its place at opacity `alpha`. */
  present(lift: number, alpha: number): void;
}

type Phase = 'idle' | 'lifting' | 'waiting' | 'dropping';

const LIFT_MS = 300;
const DROP_MS = 450;
/** Share of the drop spent fading in at the top before the fall. */
const DROP_FADE_SHARE = 0.12;
/** Longest wait for a 2.5D skin to load before dropping in whatever is shown. */
const READY_TIMEOUT_MS = 1500;
const READY_POLL_MS = 40;

export class CatHandover {
  private phase: Phase = 'idle';
  private phaseStart = 0;
  private raf = 0;
  private timer = 0;
  private swapped = false;

  constructor(private readonly hooks: CatHandoverHooks) {}

  /** True while a handover owns the cat (from pick-up until it has landed). */
  get busy(): boolean {
    return this.phase !== 'idle';
  }

  /** True until the new cat has been applied; selection changes meanwhile are picked up by the swap. */
  get beforeSwap(): boolean {
    return this.phase === 'lifting';
  }

  /** Starts (or retargets) a handover to the latest selected cat. */
  start(): void {
    if (this.phase === 'lifting') return;
    if (this.phase === 'waiting') {
      // Still hidden: apply the newer selection and keep waiting for it.
      this.hooks.swap();
      this.waitForReady();
      return;
    }
    this.stopTimers();
    this.swapped = false;
    this.hooks.setCarried(true);
    this.enter('lifting');
  }

  /**
   * Ends any handover at once with the latest cat in place (the user grabbed the pet).
   * The caller sets the drag state next.
   */
  finishNow(): void {
    if (this.phase === 'idle') return;
    const needsSwap = !this.swapped;
    this.stopTimers();
    this.phase = 'idle';
    this.hooks.present(0, 1);
    if (needsSwap) {
      this.hooks.setCarried(false, false);
      this.hooks.swap();
      this.swapped = true;
    }
  }

  private enter(phase: 'lifting' | 'dropping'): void {
    this.phase = phase;
    this.phaseStart = performance.now();
    this.tick();
  }

  /** Advances the animation; runs on animation frames with a timer as backup for throttled frames. */
  private readonly tick = (): void => {
    this.stopTimers();
    if (this.phase !== 'lifting' && this.phase !== 'dropping') return;
    const duration = this.phase === 'lifting' ? LIFT_MS : DROP_MS;
    const t = Math.min(1, (performance.now() - this.phaseStart) / duration);
    if (this.phase === 'lifting') {
      // Picked up: accelerates upward while fading out.
      this.hooks.present(t * t, 1 - t);
      if (t >= 1) {
        this.phase = 'waiting';
        this.hooks.setCarried(false, false);
        this.hooks.swap();
        this.swapped = true;
        this.waitForReady();
        return;
      }
    } else {
      // Fades in at the top, then falls with gravity; the engine's landing adds the bounce.
      if (t < DROP_FADE_SHARE) {
        this.hooks.present(1, t / DROP_FADE_SHARE);
      } else {
        const u = (t - DROP_FADE_SHARE) / (1 - DROP_FADE_SHARE);
        this.hooks.present(1 - u * u, 1);
      }
      if (t >= 1) {
        this.phase = 'idle';
        this.hooks.present(0, 1);
        this.hooks.setCarried(false);
        return;
      }
    }
    this.raf = requestAnimationFrame(this.tick);
    this.timer = window.setTimeout(this.tick, 50);
  };

  private waitForReady(): void {
    this.stopTimers();
    const deadline = performance.now() + READY_TIMEOUT_MS;
    const poll = () => {
      if (this.phase !== 'waiting') return;
      if (this.hooks.isReady() || performance.now() >= deadline) {
        this.hooks.present(1, 0);
        this.hooks.setCarried(true);
        this.enter('dropping');
        return;
      }
      this.timer = window.setTimeout(poll, READY_POLL_MS);
    };
    poll();
  }

  private stopTimers(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    window.clearTimeout(this.timer);
    this.timer = 0;
  }
}
