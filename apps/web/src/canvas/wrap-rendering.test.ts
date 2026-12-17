import { describe, expect, it } from "vitest";
import { createBaseConstruct, type Feature } from "@pstash/bio-core";
import { HALF_PI, TWO_PI, bpToAngle } from "./geometry";
import { resolveRevealedCircularArcSegments } from "./CircularMapCanvas";
import { buildCdsIntervals, computeCdsRowCodons } from "./SequenceCanvas";

describe("H5.1: CircularMapCanvas origin-wrapping reveal segments", () => {
  const len = 3000;

  it("bypasses 3*PI/2 clamping once entrance reveal finishes (arcReveal >= 0.999)", () => {
    const startAngle = bpToAngle(2700, len);
    const fullEnd = startAngle + (600 / len) * TWO_PI; // 1.7 * PI > 3*PI/2

    for (const reveal of [0.999, 1]) {
      const segs = resolveRevealedCircularArcSegments(2700, 600, len, 0.014, reveal);
      expect(segs).toHaveLength(1);
      expect(segs[0].startAngle).toBeCloseTo(startAngle, 6);
      expect(segs[0].endAngle).toBeCloseTo(fullEnd, 6);
      expect(segs[0].endAngle).toBeGreaterThan(-HALF_PI + TWO_PI);
      expect(segs[0].hasStart).toBe(true);
      expect(segs[0].hasEnd).toBe(true);
    }

    // Wrapping short primer near 0 bp with minSweepRad = 0.032 also extends past 3*PI/2
    const primerStart = bpToAngle(2975, len);
    const primerFullEnd = primerStart + Math.max((50 / len) * TWO_PI, 0.032);
    const primerSegs = resolveRevealedCircularArcSegments(2975, 50, len, 0.032, 1);
    expect(primerSegs).toHaveLength(1);
    expect(primerSegs[0].endAngle).toBeCloseTo(primerFullEnd, 6);
    expect(primerSegs[0].endAngle).toBeGreaterThan(-HALF_PI + TWO_PI);
  });

  it("progressively reveals post-origin [0, end) and pre-origin [start, len) slices during animation without popping", () => {
    // At arcReveal = 0.05, revealEndAngle = -PI/2 + 0.1*PI; post-origin [0, 300) reaches -PI/2 + 0.2*PI
    const early = resolveRevealedCircularArcSegments(2700, 600, len, 0.014, 0.05);
    expect(early).toHaveLength(1);
    expect(early[0].startAngle).toBeCloseTo(-HALF_PI, 6);
    expect(early[0].endAngle).toBeCloseTo(-HALF_PI + 0.1 * Math.PI, 6);
    expect(early[0].hasStart).toBe(false);
    expect(early[0].hasEnd).toBe(true);

    // At arcReveal = 0.5, post-origin slice is fully revealed and pre-origin hasn't started yet
    const mid = resolveRevealedCircularArcSegments(2700, 600, len, 0.014, 0.5);
    expect(mid).toHaveLength(1);
    expect(mid[0].startAngle).toBeCloseTo(-HALF_PI, 6);
    expect(mid[0].endAngle).toBeCloseTo(-HALF_PI + 0.2 * Math.PI, 6);
    expect(mid[0].hasStart).toBe(false);
    expect(mid[0].hasEnd).toBe(true);

    // At arcReveal = 0.95, both pre-origin [2700..2850) and post-origin [0..300) render cleanly
    const late = resolveRevealedCircularArcSegments(2700, 600, len, 0.014, 0.95);
    expect(late).toHaveLength(2);
    expect(late[0]).toMatchObject({
      startAngle: expect.any(Number),
      endAngle: expect.any(Number),
      hasStart: true,
      hasEnd: false,
    });
    expect(late[0].startAngle).toBeCloseTo(bpToAngle(2700, len), 6);
    expect(late[0].endAngle).toBeCloseTo(-HALF_PI + 0.95 * TWO_PI, 6);
    expect(late[1].startAngle).toBeCloseTo(-HALF_PI, 6);
    expect(late[1].endAngle).toBeCloseTo(-HALF_PI + 0.2 * Math.PI, 6);
    expect(late[1].hasStart).toBe(false);
    expect(late[1].hasEnd).toBe(true);
  });

  it("handles non-wrapping features normally during and after reveal", () => {
    expect(resolveRevealedCircularArcSegments(900, 600, len, 0.014, 0.2)).toEqual([]);
    const partial = resolveRevealedCircularArcSegments(900, 600, len, 0.014, 0.4);
    expect(partial).toHaveLength(1);
    expect(partial[0].startAngle).toBeCloseTo(bpToAngle(900, len), 6);
    expect(partial[0].endAngle).toBeCloseTo(bpToAngle(1200, len), 6);

    const full = resolveRevealedCircularArcSegments(900, 600, len, 0.014, 1);
    expect(full).toHaveLength(1);
    expect(full[0].endAngle).toBeCloseTo(bpToAngle(1500, len), 6);
  });
});

describe("H5.2: SequenceCanvas origin-wrapping -1 and +1 CDS codon translation", () => {
  it("computes exact codons, amino acids, and zero duplicates for -1 strand [14, 5) on an 18-bp single-row and multi-row construct", () => {
    // 18-bp construct where -1 CDS [14, 5) encodes 5'->3': ATG (M) | TTG (L) | TAA (*)
    //   [2, 5) on top strand = CAT -> RC = ATG (M)
    //   [17] + [0, 2) cross-origin = C + AA = CAA -> RC = TTG (L)
    //   [14, 17) on top strand = TTA -> RC = TAA (*)
    const seq = "AA" + "CAT" + "GGGGGGGGG" + "TTA" + "C";
    expect(seq).toHaveLength(18);

    const revFeature: Feature = {
      id: "cds-rev-wrap",
      name: "RevWrap",
      type: "CDS",
      strand: -1,
      color: "#6366F1",
      segments: [{ start: 14, end: 5 }],
    };
    const construct = {
      ...createBaseConstruct({
        id: "wrap-18",
        name: "Wrap18",
        sequence: seq,
        topology: "circular",
      }),
      features: [revFeature],
    };

    const intervals = buildCdsIntervals(construct.features, construct.topology, seq.length);
    expect(intervals).toHaveLength(2);
    expect(intervals[0]).toMatchObject({
      start: 14,
      end: 18,
      strand: -1,
      wrapsOrigin: true,
      wrapSegment: "tail",
      tailBases: 1,
      headBases: 2,
    });
    expect(intervals[1]).toMatchObject({
      start: 0,
      end: 5,
      strand: -1,
      wrapsOrigin: true,
      wrapSegment: "head",
      tailBases: 1,
      headBases: 2,
    });

    // Single-row layout: [0, 18)
    const singleRowCodons = computeCdsRowCodons(intervals, seq, seq.length, 0, 18);
    expect(singleRowCodons).toHaveLength(3);
    const byIndex = [...singleRowCodons].sort((a, b) => a.codonIndex - b.codonIndex);
    expect(byIndex.map((c) => c.aminoAcid.one)).toEqual(["M", "L", "*"]);
    expect(byIndex.map((c) => [c.startBp, c.codonStr, c.isCrossOrigin, c.basesInRow])).toEqual([
      [2, "CAT", false, 3],
      [-1, "CAA", true, 2],
      [14, "TTA", false, 3],
    ]);

    // Multi-row layout: row 0 = [0, 10), row 1 = [10, 18)
    const row0 = computeCdsRowCodons(intervals, seq, seq.length, 0, 10);
    const row1 = computeCdsRowCodons(intervals, seq, seq.length, 10, 18);
    expect(row0.map((c) => [c.startBp, c.aminoAcid.one, c.isCrossOrigin])).toEqual([
      [2, "M", false],
      [-1, "L", true],
    ]);
    expect(row1.map((c) => [c.startBp, c.aminoAcid.one, c.isCrossOrigin])).toEqual([
      [14, "*", false],
    ]);
  });

  it("handles tail-heavy -1 origin-wrapping [13, 4) (tailBases=2, headBases=1) without duplication", () => {
    // -1 CDS [13, 4) on 18-bp:
    //   [1, 4) = CAT -> ATG (M)
    //   [16, 18) + [0, 1) = CA + A = CAA -> TTG (L) (tailBases=2, headBases=1 -> rendered on tail side at bp 16)
    //   [13, 16) = TTA -> TAA (*)
    const seq = "A" + "CAT" + "GGGGGGGGG" + "TTA" + "CA";
    expect(seq).toHaveLength(18);
    const revFeature: Feature = {
      id: "cds-rev-tail-heavy",
      name: "RevTailHeavy",
      type: "CDS",
      strand: -1,
      color: "#6366F1",
      segments: [{ start: 13, end: 4 }],
    };

    const intervals = buildCdsIntervals([revFeature], "circular", seq.length);
    expect(intervals[0]).toMatchObject({ tailBases: 2, headBases: 1, wrapSegment: "tail" });
    expect(intervals[1]).toMatchObject({ tailBases: 2, headBases: 1, wrapSegment: "head" });

    const singleRow = computeCdsRowCodons(intervals, seq, seq.length, 0, 18);
    const byIndex = [...singleRow].sort((a, b) => a.codonIndex - b.codonIndex);
    expect(byIndex.map((c) => [c.startBp, c.aminoAcid.one, c.isCrossOrigin, c.basesInRow])).toEqual([
      [1, "M", false, 3],
      [16, "L", true, 2],
      [13, "*", false, 3],
    ]);
    expect(byIndex[1].codonStr).toBe("CAA");

    const row0 = computeCdsRowCodons(intervals, seq, seq.length, 0, 10);
    const row1 = computeCdsRowCodons(intervals, seq, seq.length, 10, 18);
    expect(row0).toHaveLength(1);
    expect(row0[0]).toMatchObject({ startBp: 1, codonStr: "CAT" });
    expect(row1).toHaveLength(2);
    expect(row1.map((c) => [c.startBp, c.codonStr, c.isCrossOrigin])).toEqual([
      [13, "TTA", false],
      [16, "CAA", true],
    ]);
  });

  it("handles +1 origin-wrapping [14, 5) on 18-bp single-row without duplicating the bridging codon", () => {
    // +1 CDS [14, 5): ATG (14..17) | TTG (17 + 0..2) | TAA (2..5)
    const seq = "TG" + "TAA" + "GGGGGGGGG" + "ATG" + "T";
    expect(seq).toHaveLength(18);
    const fwdFeature: Feature = {
      id: "cds-fwd-wrap",
      name: "FwdWrap",
      type: "CDS",
      strand: 1,
      color: "#10B981",
      segments: [{ start: 14, end: 5 }],
    };

    const intervals = buildCdsIntervals([fwdFeature], "circular", seq.length);
    const singleRow = computeCdsRowCodons(intervals, seq, seq.length, 0, 18);
    const byIndex = [...singleRow].sort((a, b) => a.codonIndex - b.codonIndex);
    expect(byIndex.map((c) => [c.startBp, c.aminoAcid.one, c.isCrossOrigin])).toEqual([
      [14, "M", false],
      [-1, "L", true],
      [2, "*", false],
    ]);
  });
});
