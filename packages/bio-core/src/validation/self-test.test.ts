import { describe, expect, it } from "vitest";
import { runScientificSelfTest } from "../index";

describe("In-App Scientific Validation Self-Test", () => {
  it("runs all 12 deterministic bioinformatics invariants cleanly and quickly", () => {
    const report = runScientificSelfTest();

    expect(report.totalChecks).toBe(12);
    expect(report.checks).toHaveLength(12);
    expect(report.durationMs).toBeLessThan(1500);

    for (const check of report.checks) {
      expect(check.id.length).toBeGreaterThan(0);
      expect(check.category.length).toBeGreaterThan(0);
      expect(check.title.length).toBeGreaterThan(0);
      expect(check.expected.length).toBeGreaterThan(0);
      expect(check.actual.length).toBeGreaterThan(0);
      expect(check.durationMs).toBeGreaterThanOrEqual(0);
      expect(check.error).toBeUndefined();
      expect(check.passed, `${check.id}: expected ${check.expected}, got ${check.actual}`).toBe(true);
    }

    expect(report.passedChecks).toBe(12);
    expect(report.passed).toBe(true);
  });

  it("produces deterministic check IDs and outcomes across repeated runs", () => {
    const first = runScientificSelfTest();
    const second = runScientificSelfTest();

    expect(second.passed).toBe(first.passed);
    expect(second.passedChecks).toBe(first.passedChecks);
    expect(second.checks.map((c) => c.id)).toEqual(first.checks.map((c) => c.id));
    expect(second.checks.map((c) => c.actual)).toEqual(
      first.checks.map((c) => c.actual),
    );
  });
});
