/**
 * Shared 60/120fps-safe Canvas 2D motion & physics primitives.
 *
 * - Frame-rate-independent exponential damping (`damp`) so 60Hz and 120Hz ProMotion
 *   displays feel identically smooth and settle in the same real-world duration.
 * - Semi-implicit Euler spring solver (`stepSpring`) with automatic settle detection
 *   (returns `false` once within epsilon so rAF loops consume zero idle CPU).
 * - Full `prefers-reduced-motion: reduce` support (instant snap to target).
 */

export interface SpringValue {
  value: number;
  velocity: number;
}

let cachedReducedMotion: boolean | null = null;
let cachedMatchMediaFn: ((query: string) => MediaQueryList) | null = null;
let reducedMotionMql: MediaQueryList | null = null;

function handleReducedMotionChange(e: MediaQueryListEvent): void {
  cachedReducedMotion = e.matches;
}

/**
 * Checks OS / browser `prefers-reduced-motion: reduce` preference safely,
 * cached via a module-level MediaQueryList listener (zero per-frame allocations).
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  if (cachedReducedMotion === null || cachedMatchMediaFn !== window.matchMedia) {
    if (reducedMotionMql) {
      reducedMotionMql.removeEventListener?.("change", handleReducedMotionChange);
    }
    cachedMatchMediaFn = window.matchMedia;
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionMql = mql;
    cachedReducedMotion = Boolean(mql?.matches);
    mql?.addEventListener?.("change", handleReducedMotionChange);
  }
  return cachedReducedMotion;
}

/** Resets cached reduced-motion state (intended for unit tests). */
export function resetReducedMotionCache(): void {
  if (reducedMotionMql) {
    reducedMotionMql.removeEventListener?.("change", handleReducedMotionChange);
    reducedMotionMql = null;
  }
  cachedReducedMotion = null;
  cachedMatchMediaFn = null;
}

/** Clamps a rAF delta-time (in ms) into seconds safe against tab-background spikes. */
export function computeFrameDtSec(
  nowMs: number,
  lastFrameMs: number
): number {
  if (lastFrameMs <= 0) return 1 / 60;
  const rawSec = (nowMs - lastFrameMs) / 1000;
  return Math.min(0.05, Math.max(0.001, rawSec));
}

/** Frame-rate-independent exponential damping (identical feel at 60Hz, 120Hz, 144Hz). */
export function damp(
  current: number,
  target: number,
  lambda: number,
  dtSec: number
): number {
  if (prefersReducedMotion()) return target;
  const dt = Math.min(0.05, Math.max(0.001, dtSec));
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

/**
 * Semi-implicit Euler spring step for tactile hover lift, selection sweep, and pulse animations.
 * Returns `true` if the spring is still in motion (`needsAnotherFrame`), `false` when settled.
 */
export function stepSpring(
  s: SpringValue,
  target: number,
  stiffness: number,
  damping: number,
  dtSec: number
): boolean {
  if (prefersReducedMotion()) {
    s.value = target;
    s.velocity = 0;
    return false;
  }
  const dt = Math.min(0.033, Math.max(0.001, dtSec));
  const force = (target - s.value) * stiffness;
  const damper = -s.velocity * damping;
  s.velocity += (force + damper) * dt;
  s.value += s.velocity * dt;
  if (Math.abs(target - s.value) < 0.001 && Math.abs(s.velocity) < 0.005) {
    s.value = target;
    s.velocity = 0;
    return false;
  }
  return true;
}

export function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

export function easeOutQuart(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 4);
}
