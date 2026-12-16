import { describe, expect, it } from "vitest";
import {
  computeFrameDtSec,
  damp,
  easeOutCubic,
  easeOutQuart,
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
});
