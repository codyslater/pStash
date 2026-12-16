import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeFrameDtSec,
  damp,
  easeOutCubic,
  easeOutQuart,
  prefersReducedMotion,
  resetReducedMotionCache,
  stepSpring,
} from "./motion";

describe("Canvas 60/120fps motion primitives", () => {
  it("damp() produces identical real-time convergence at 60Hz and 120Hz", () => {
    let val60 = 0;
    for (let i = 0; i < 30; i++) {
      val60 = damp(val60, 100, 14, 1 / 60);
    }

    let val120 = 0;
    for (let i = 0; i < 60; i++) {
      val120 = damp(val120, 100, 14, 1 / 120);
    }

    expect(Math.abs(val60 - val120)).toBeLessThan(0.01);
    expect(val60).toBeGreaterThan(99.5);
  });

  it("stepSpring() converges smoothly to target and stops (returns false)", () => {
    const s = { value: 0, velocity: 0 };
    let running = true;
    let steps = 0;
    while (running && steps < 200) {
      running = stepSpring(s, 1, 320, 26, 1 / 60);
      steps++;
    }
    expect(running).toBe(false);
    expect(s.value).toBe(1);
    expect(s.velocity).toBe(0);
    expect(steps).toBeLessThan(120);
  });

  it("computeFrameDtSec() clamps extreme spikes safely", () => {
    expect(computeFrameDtSec(1000, 0)).toBeCloseTo(1 / 60, 4);
    expect(computeFrameDtSec(5000, 1000)).toBe(0.05);
    expect(computeFrameDtSec(1000.1, 1000)).toBe(0.001);
  });

  it("easeOutCubic and easeOutQuart map [0, 1] -> [0, 1] monotonically", () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 4);
    expect(easeOutQuart(0)).toBe(0);
    expect(easeOutQuart(1)).toBe(1);
    expect(easeOutQuart(0.5)).toBeGreaterThan(easeOutCubic(0.5));
  });

  describe("prefersReducedMotion() MediaQueryList caching", () => {
    const origWindow = globalThis.window;

    afterEach(() => {
      resetReducedMotionCache();
      if (origWindow === undefined) {
        // @ts-expect-error restoring undefined window in node env
        delete globalThis.window;
      } else {
        globalThis.window = origWindow;
      }
    });

    it("caches matchMedia lookups across calls and updates reactively on change event", () => {
      let changeListener: ((e: MediaQueryListEvent) => void) | null = null;
      const matchMediaMock = vi.fn().mockReturnValue({
        matches: false,
        addEventListener: (_evt: string, fn: (e: MediaQueryListEvent) => void) => {
          changeListener = fn;
        },
        removeEventListener: vi.fn(),
      });

      // @ts-expect-error minimal window mock for matchMedia
      globalThis.window = { matchMedia: matchMediaMock };
      resetReducedMotionCache();

      expect(prefersReducedMotion()).toBe(false);
      expect(prefersReducedMotion()).toBe(false);
      expect(prefersReducedMotion()).toBe(false);
      // matchMedia invoked only once across repeated per-frame queries!
      expect(matchMediaMock).toHaveBeenCalledTimes(1);

      // Simulate OS toggling reduced motion on
      expect(changeListener).not.toBeNull();
      changeListener!({ matches: true } as MediaQueryListEvent);
      expect(prefersReducedMotion()).toBe(true);
      expect(damp(0, 100, 14, 1 / 60)).toBe(100);

      const sp = { value: 0, velocity: 12 };
      expect(stepSpring(sp, 1, 320, 26, 1 / 60)).toBe(false);
      expect(sp).toEqual({ value: 1, velocity: 0 });
    });
  });
});
