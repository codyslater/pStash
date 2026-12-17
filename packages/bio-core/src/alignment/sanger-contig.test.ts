import { describe, expect, it } from "vitest";
import { PUC19_CONSTRUCT } from "../fixtures/starter-plasmids";
import { createBaseConstruct } from "../parsers/utils";
import { complement, reverseComplement } from "../sequence/iupac";
import { sliceCircular } from "../sequence/operations";
import type { Ab1TraceData, BaseChannel, ContigReadPlacement } from "../types/alignment";
import type { Construct, Feature } from "../types/construct";
import { assembleSangerContig, contigToConstruct } from "./index";

function deterministicSeq(length: number, seed: number): string {
  const bases = "ACGT";
  let state = seed >>> 0;
  let out = "";
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out += bases[(state >>> 24) & 3];
  }
  return out;
}

function flipBase(b: string): BaseChannel {
  if (b === "A") return "G";
  if (b === "C") return "T";
  if (b === "G") return "A";
  return "C";
}

function makeTrace(
  sequence: string,
  opts: {
    fileName?: string;
    sampleName?: string;
    qualities?: number[];
    trimStart?: number;
    trimEnd?: number;
    mixedAt?: Array<{ pos: number; secondaryBase: BaseChannel; ratio: number }>;
  } = {},
): Ab1TraceData {
  const n = sequence.length;
  const spacing = 10;
  const totalSamples = n * spacing + spacing;
  const traces: Record<BaseChannel, number[]> = {
    A: new Array<number>(totalSamples).fill(10),
    C: new Array<number>(totalSamples).fill(10),
    G: new Array<number>(totalSamples).fill(10),
    T: new Array<number>(totalSamples).fill(10),
  };

  const mixedMap = new Map<number, { secondaryBase: BaseChannel; ratio: number }>();
  for (const m of opts.mixedAt ?? []) {
    mixedMap.set(m.pos, { secondaryBase: m.secondaryBase, ratio: m.ratio });
  }

  const peakLocations: number[] = [];
  for (let i = 0; i < n; i++) {
    const center = i * spacing + 5;
    peakLocations.push(center);
    const ch = sequence[i] as BaseChannel;
    if (ch === "A" || ch === "C" || ch === "G" || ch === "T") {
      traces[ch][center] = 1500;
      const mix = mixedMap.get(i);
      if (mix) {
        traces[mix.secondaryBase][center] = Math.round(1500 * mix.ratio);
      }
    }
  }

  const qualities = opts.qualities ?? new Array<number>(n).fill(45);
  return {
    fileName: opts.fileName ?? "read.ab1",
    sampleName: opts.sampleName ?? (opts.fileName ?? "read").replace(/\.ab1$/, ""),
    sequence,
    qualities,
    peakLocations,
    traces,
    channelOrder: ["G", "A", "T", "C"],
    trimStart: opts.trimStart ?? 0,
    trimEnd: opts.trimEnd ?? n,
    meanQuality:
      qualities.length > 0 ? qualities.reduce((a, b) => a + b, 0) / qualities.length : 0,
  };
}

function makeConstruct(params: {
  name: string;
  sequence: string;
  topology: "circular" | "linear";
  features?: Feature[];
}): Construct {
  const c = createBaseConstruct({
    name: params.name,
    sequence: params.sequence,
    topology: params.topology,
  });
  if (params.features) c.features = params.features;
  return c;
}

function extractFeatureSeq(construct: Construct, feat: Feature): string {
  return feat.segments
    .map((s) => sliceCircular(construct.sequence, s.start, s.end, construct.topology))
    .join("");
}

function assertReadCoordinateInvariant(
  placements: ContigReadPlacement[],
  traces: Ab1TraceData[],
): void {
  for (const r of placements) {
    const rawSeq = traces[r.traceIndex].sequence.toUpperCase().replace(/U/g, "T");
    expect(r.alignedSequence.length).toBe(r.rawReadPosByContigPos.length);
    for (let c = 0; c < r.rawReadPosByContigPos.length; c++) {
      const rawPos = r.rawReadPosByContigPos[c];
      if (rawPos >= 0) {
        expect(rawPos).toBeGreaterThanOrEqual(r.trimStart);
        expect(rawPos).toBeLessThan(r.trimEnd);
        const expectedBase =
          r.strand === 1 ? rawSeq[rawPos] : complement(rawSeq[rawPos], false);
        expect(r.alignedSequence[c]).toBe(expectedBase);
      }
    }
  }
}

describe("Sanger .ab1 Contig Assembly Engine", () => {
  it("1. tiles a circular plasmid across origin bp 1 with 6 Fwd/Rev traces in both Reference-Guided and De Novo modes", () => {
    const refSeq = PUC19_CONSTRUCT.sequence; // 2686 bp
    const windows: Array<{ start: number; end: number; rev: boolean; name: string }> = [
      { start: 0, end: 620, rev: false, name: "pUC_F1" },
      { start: 450, end: 1100, rev: true, name: "pUC_R1" },
      { start: 920, end: 1580, rev: false, name: "pUC_F2" },
      { start: 1400, end: 2050, rev: true, name: "pUC_R2" },
      { start: 1860, end: 2520, rev: false, name: "pUC_F3" },
      { start: 2340, end: 2686 + 220, rev: true, name: "pUC_R_origin" },
    ];

    const junkHead = deterministicSeq(18, 111);
    const junkTail = deterministicSeq(22, 222);

    const traces = windows.map((w) => {
      const core = sliceCircular(refSeq, w.start, w.end, "circular");
      const oriented = w.rev ? reverseComplement(core, false) : core;
      const fullSeq = junkHead + oriented + junkTail;
      const quals = [
        ...new Array<number>(junkHead.length).fill(5),
        ...new Array<number>(oriented.length).fill(45),
        ...new Array<number>(junkTail.length).fill(4),
      ];
      return makeTrace(fullSeq, {
        fileName: `${w.name}.ab1`,
        sampleName: w.name,
        qualities: quals,
      });
    });

    // Mode A: Reference-Guided (via mode: "auto" with reference)
    const refReport = assembleSangerContig(traces, { reference: PUC19_CONSTRUCT });
    expect(refReport.mode).toBe("reference_guided");
    expect(refReport.totalTraces).toBe(6);
    expect(refReport.placedTraces).toBe(6);
    expect(refReport.unplacedTraces).toHaveLength(0);
    expect(refReport.primaryContig).not.toBeNull();
    const refContig = refReport.primaryContig!;
    expect(refContig.sequence).toBe(refSeq);
    expect(refContig.topology).toBe("circular");
    expect(refContig.isCircularClosed).toBe(true);
    expect(refContig.coveredPercent).toBe(100);
    expect(refContig.gaps).toHaveLength(0);
    expect(refContig.conflicts).toHaveLength(0);
    expect(refContig.meanQuality).toBe(45);
    expect(refContig.reads.filter((r) => r.strand === 1)).toHaveLength(3);
    expect(refContig.reads.filter((r) => r.strand === -1)).toHaveLength(3);
    expect(refContig.reads.some((r) => r.wrapsOrigin)).toBe(true);
    assertReadCoordinateInvariant(refContig.reads, traces);

    expect(refReport.referenceComparison).toBeDefined();
    expect(refReport.referenceComparison!.passed).toBe(true);
    expect(refReport.referenceComparison!.status).toBe("verified");
    expect(refReport.referenceComparison!.variants).toHaveLength(0);

    // Mode B: De Novo OLC (via mode: "auto" without reference, + verify against reference)
    const dnReport = assembleSangerContig(traces, { mode: "de_novo", reference: PUC19_CONSTRUCT });
    expect(dnReport.mode).toBe("de_novo");
    expect(dnReport.placedTraces).toBe(6);
    expect(dnReport.unplacedTraces).toHaveLength(0);
    expect(dnReport.contigs).toHaveLength(1);
    const dnContig = dnReport.primaryContig!;
    expect(dnContig.sequence.length).toBe(refSeq.length);
    expect(dnContig.topology).toBe("circular");
    expect(dnContig.isCircularClosed).toBe(true);
    expect(dnContig.circularOverlapBp).toBeGreaterThanOrEqual(25);
    expect(dnContig.coveredPercent).toBe(100);
    expect(dnContig.conflicts).toHaveLength(0);
    expect(dnContig.reads).toHaveLength(6);
    assertReadCoordinateInvariant(dnContig.reads, traces);

    expect(dnReport.referenceComparison).toBeDefined();
    expect(dnReport.referenceComparison!.passed).toBe(true);
    expect(dnReport.referenceComparison!.variants).toHaveLength(0);
  });

  it("2. solves small circular models (300 bp, 500 bp, 900 bp) with >1x long Sanger reads without dimerization or depth inflation", () => {
    // 2a. 300 bp mini-plasmid with single 780 bp read (2.6x) where pass 1 has a Q8 error corrected by pass 2 Q48
    const seq300 = deterministicSeq(300, 3001);
    const ref300 = makeConstruct({ name: "Mini300", topology: "circular", sequence: seq300 });
    const wrap780 = seq300 + seq300 + seq300.slice(0, 180);
    const wrap780WithQ8Err =
      wrap780.slice(0, 50) + flipBase(wrap780[50]) + wrap780.slice(51);
    const quals780 = new Array<number>(780).fill(48);
    quals780[50] = 8; // Low-Q sequencing error in pass 1, while pos 350 (pass 2) is Q48
    const trace300 = makeTrace(wrap780WithQ8Err, { fileName: "mini300.ab1", qualities: quals780 });

    const ref300Rep = assembleSangerContig([trace300], { reference: ref300 });
    expect(ref300Rep.primaryContig!.sequence).toBe(seq300);
    expect(ref300Rep.primaryContig!.isCircularClosed).toBe(true);
    expect(ref300Rep.primaryContig!.meanDepth).toBe(1); // MUST NOT double-count 2.6x wrap as 2x/3x!
    expect(ref300Rep.primaryContig!.minDepth).toBe(1);

    const dn300Rep = assembleSangerContig([trace300], { mode: "de_novo", reference: ref300 });
    expect(dn300Rep.primaryContig!.sequence.length).toBe(300);
    expect(dn300Rep.primaryContig!.isCircularClosed).toBe(true);
    expect(dn300Rep.primaryContig!.circularOverlapBp).toBe(480);
    expect(dn300Rep.primaryContig!.meanDepth).toBe(1);
    expect(dn300Rep.referenceComparison!.passed).toBe(true);

    // 2b. 500 bp plasmid with 2 long >1x Fwd + Rev reads (820 bp & 800 bp)
    const seq500 = deterministicSeq(500, 5002);
    const ref500 = makeConstruct({ name: "Mini500", topology: "circular", sequence: seq500 });
    const f500 = makeTrace(sliceCircular(seq500, 0, 820, "circular"), { fileName: "m500_F.ab1" });
    const r500 = makeTrace(reverseComplement(sliceCircular(seq500, 200, 1000, "circular"), false), {
      fileName: "m500_R.ab1",
    });

    const ref500Rep = assembleSangerContig([f500, r500], { reference: ref500 });
    expect(ref500Rep.primaryContig!.sequence).toBe(seq500);
    expect(ref500Rep.primaryContig!.isCircularClosed).toBe(true);
    expect(ref500Rep.primaryContig!.meanDepth).toBe(2);
    expect(ref500Rep.primaryContig!.minDepth).toBe(2);

    const dn500Rep = assembleSangerContig([f500, r500], { mode: "de_novo", reference: ref500 });
    expect(dn500Rep.primaryContig!.sequence.length).toBe(500);
    expect(dn500Rep.primaryContig!.isCircularClosed).toBe(true);
    expect(dn500Rep.primaryContig!.meanDepth).toBe(2);
    expect(dn500Rep.referenceComparison!.passed).toBe(true);

    // 2c. 900 bp plasmid with two 800 bp overlapping reads (<1x each, closing via OLC overlap + closure)
    const seq900 = deterministicSeq(900, 9003);
    const ref900 = makeConstruct({ name: "Mini900", topology: "circular", sequence: seq900 });
    const f900 = makeTrace(sliceCircular(seq900, 0, 800, "circular"), { fileName: "m900_F.ab1" });
    const r900 = makeTrace(reverseComplement(sliceCircular(seq900, 450, 900 + 350, "circular"), false), {
      fileName: "m900_R.ab1",
    });

    const ref900Rep = assembleSangerContig([f900, r900], { reference: ref900 });
    expect(ref900Rep.primaryContig!.sequence).toBe(seq900);
    expect(ref900Rep.primaryContig!.isCircularClosed).toBe(true);
    expect(ref900Rep.primaryContig!.minDepth).toBe(1);

    const dn900Rep = assembleSangerContig([f900, r900], { mode: "de_novo", reference: ref900 });
    expect(dn900Rep.primaryContig!.sequence.length).toBe(900);
    expect(dn900Rep.primaryContig!.isCircularClosed).toBe(true);
    expect(dn900Rep.primaryContig!.circularOverlapBp).toBe(350);
    expect(dn900Rep.primaryContig!.reads).toHaveLength(2);
    expect(dn900Rep.referenceComparison!.passed).toBe(true);
  });

  it("3. detects large 120 bp deletion, 85 bp insertion, and origin shift via De Novo assembly + referenceComparison", () => {
    const refSeq = PUC19_CONSTRUCT.sequence; // 2686 bp

    // 3a. 120 bp deletion + origin shift (+700 bp)
    const delMutSeq = refSeq.slice(0, 1200) + refSeq.slice(1320); // 2566 bp
    const delShifted = delMutSeq.slice(700) + delMutSeq.slice(0, 700);
    const delTraces = [
      makeTrace(sliceCircular(delShifted, 0, 700, "circular"), { fileName: "del_1.ab1" }),
      makeTrace(reverseComplement(sliceCircular(delShifted, 500, 1200, "circular"), false), {
        fileName: "del_2.ab1",
      }),
      makeTrace(sliceCircular(delShifted, 1000, 1700, "circular"), { fileName: "del_3.ab1" }),
      makeTrace(reverseComplement(sliceCircular(delShifted, 1500, 2200, "circular"), false), {
        fileName: "del_4.ab1",
      }),
      makeTrace(sliceCircular(delShifted, 2000, 2566 + 200, "circular"), { fileName: "del_5.ab1" }),
    ];

    const delReport = assembleSangerContig(delTraces, {
      mode: "de_novo",
      reference: PUC19_CONSTRUCT,
    });
    expect(delReport.primaryContig!.sequence.length).toBe(2566);
    expect(delReport.primaryContig!.isCircularClosed).toBe(true);
    expect(delReport.referenceComparison!.passed).toBe(false);
    expect(delReport.referenceComparison!.status).toBe("mismatches");
    expect(
      delReport.referenceComparison!.variants.some(
        (v) => v.type === "deletion" && v.refBase.length === 120,
      ),
    ).toBe(true);

    // 3b. 85 bp insertion + origin shift (+1100 bp)
    const insPayload = deterministicSeq(85, 8585);
    const insMutSeq = refSeq.slice(0, 1400) + insPayload + refSeq.slice(1400); // 2771 bp
    const insShifted = insMutSeq.slice(1100) + insMutSeq.slice(0, 1100);
    const insTraces = [
      makeTrace(sliceCircular(insShifted, 0, 750, "circular"), { fileName: "ins_1.ab1" }),
      makeTrace(reverseComplement(sliceCircular(insShifted, 550, 1300, "circular"), false), {
        fileName: "ins_2.ab1",
      }),
      makeTrace(sliceCircular(insShifted, 1100, 1850, "circular"), { fileName: "ins_3.ab1" }),
      makeTrace(reverseComplement(sliceCircular(insShifted, 1650, 2400, "circular"), false), {
        fileName: "ins_4.ab1",
      }),
      makeTrace(sliceCircular(insShifted, 2200, 2771 + 200, "circular"), { fileName: "ins_5.ab1" }),
    ];

    const insReport = assembleSangerContig(insTraces, {
      mode: "de_novo",
      reference: PUC19_CONSTRUCT,
    });
    expect(insReport.primaryContig!.sequence.length).toBe(2771);
    expect(insReport.primaryContig!.isCircularClosed).toBe(true);
    expect(insReport.referenceComparison!.passed).toBe(false);
    expect(insReport.referenceComparison!.status).toBe("mismatches");
    expect(
      insReport.referenceComparison!.variants.some(
        (v) => v.type === "insertion" && v.readBase.length === 85,
      ),
    ).toBe(true);
  });

  it("4. flags high-Q strand disagreement as IUPAC + ContigConflict while letting high-Q overrule low-Q error with 0 conflicts", () => {
    const seq = deterministicSeq(260, 4040);
    const ref = makeConstruct({ name: "ConflictTest", topology: "linear", sequence: seq });
    const mutPos = 120;

    // Case A: Fwd A (Q45) vs Rev G (Q45 -> raw C in RC) -> consensus R + high_q_disagreement
    const fwdSeqA = seq.slice(0, mutPos) + "A" + seq.slice(mutPos + 1);
    const revContigSeqG = seq.slice(0, mutPos) + "G" + seq.slice(mutPos + 1);
    const revRawSeq = reverseComplement(revContigSeqG, false);

    const fwdHighQ = makeTrace(fwdSeqA, { fileName: "fwd_hi.ab1" });
    const revHighQ = makeTrace(revRawSeq, { fileName: "rev_hi.ab1" });

    for (const mode of ["reference_guided", "de_novo"] as const) {
      const rep = assembleSangerContig([fwdHighQ, revHighQ], {
        mode,
        ...(mode === "reference_guided" ? { reference: ref } : {}),
        circular: false,
      });
      const contig = rep.primaryContig!;
      expect(contig.sequence[mutPos]).toBe("R");
      expect(contig.conflicts).toHaveLength(1);
      const conf = contig.conflicts[0];
      expect(conf.contigPos).toBe(mutPos);
      expect(conf.reason).toBe("high_q_disagreement");
      expect(conf.consensusBase).toBe("R");
      expect(conf.observations).toHaveLength(2);
      expect(conf.observations.find((o) => o.strand === 1)!.base).toBe("A");
      expect(conf.observations.find((o) => o.strand === -1)!.base).toBe("G");
      assertReadCoordinateInvariant(contig.reads, [fwdHighQ, revHighQ]);
    }

    // Case B: Fwd A (Q8) vs Rev G (Q48) -> consensus G, 0 conflicts
    const lowQArr = new Array<number>(seq.length).fill(45);
    lowQArr[mutPos] = 8;
    const hiQArr = new Array<number>(seq.length).fill(48);

    const fwdLowQ = makeTrace(fwdSeqA, { fileName: "fwd_lo.ab1", qualities: lowQArr });
    const revBestQ = makeTrace(revRawSeq, { fileName: "rev_best.ab1", qualities: hiQArr });

    for (const mode of ["reference_guided", "de_novo"] as const) {
      const rep = assembleSangerContig([fwdLowQ, revBestQ], {
        mode,
        ...(mode === "reference_guided" ? { reference: ref } : {}),
        circular: false,
      });
      const contig = rep.primaryContig!;
      expect(contig.sequence[mutPos]).toBe("G");
      expect(contig.conflicts).toHaveLength(0);
    }
  });

  it("5. propagates fluorescence mixed peaks (R/Y/S/W/K/M) cleanly into consensus IUPAC and ContigConflict", () => {
    const seq = deterministicSeq(240, 5050);
    const ref = makeConstruct({ name: "MixedPeakTest", topology: "linear", sequence: seq });

    // Place mixed peak at pos 80 on +1 read (A primary, G secondary -> R), and
    // at pos 150 on -1 read (raw T primary, C secondary -> raw Y, which complements to R on +1!)
    const baseSeq =
      seq.slice(0, 80) + "A" + seq.slice(81, 150) + "A" + seq.slice(151);
    const traceFwd = makeTrace(baseSeq, {
      fileName: "mix_fwd.ab1",
      mixedAt: [{ pos: 80, secondaryBase: "G", ratio: 0.45 }],
    });

    const revRawSeq = reverseComplement(baseSeq, false);
    const rawMixIdx = revRawSeq.length - 1 - 150;
    expect(revRawSeq[rawMixIdx]).toBe("T");
    const traceRev = makeTrace(revRawSeq, {
      fileName: "mix_rev.ab1",
      mixedAt: [{ pos: rawMixIdx, secondaryBase: "C", ratio: 0.5 }],
    });

    const rep = assembleSangerContig([traceFwd, traceRev], {
      mode: "de_novo",
      circular: false,
    });
    const contig = rep.primaryContig!;
    expect(contig.sequence[80]).toBe("R");
    expect(contig.sequence[150]).toBe("R");
    expect(contig.conflicts.length).toBeGreaterThanOrEqual(2);

    const c80 = contig.conflicts.find((c) => c.contigPos === 80);
    expect(c80).toBeDefined();
    expect(c80!.reason).toBe("mixed_peak");
    expect(c80!.observations.some((o) => o.mixedPeakIupac === "R")).toBe(true);

    const c150 = contig.conflicts.find((c) => c.contigPos === 150);
    expect(c150).toBeDefined();
    expect(c150!.reason).toBe("mixed_peak");
    expect(c150!.observations.some((o) => o.mixedPeakIupac === "R" && o.strand === -1)).toBe(true);

    // Also verify reference-guided captures all 6 IUPAC codes when single trace has mixed peaks
    const basePairs: Array<{ pos: number; p: BaseChannel; s: BaseChannel; expected: string }> = [
      { pos: 20, p: "A", s: "G", expected: "R" },
      { pos: 40, p: "C", s: "T", expected: "Y" },
      { pos: 60, p: "G", s: "C", expected: "S" },
      { pos: 80, p: "A", s: "T", expected: "W" },
      { pos: 100, p: "G", s: "T", expected: "K" },
      { pos: 120, p: "A", s: "C", expected: "M" },
    ];
    const chars = seq.split("");
    for (const bp of basePairs) chars[bp.pos] = bp.p;
    const allSixTrace = makeTrace(chars.join(""), {
      fileName: "all6.ab1",
      mixedAt: basePairs.map((bp) => ({ pos: bp.pos, secondaryBase: bp.s, ratio: 0.45 })),
    });
    const refRep = assembleSangerContig([allSixTrace], { reference: ref });
    for (const bp of basePairs) {
      expect(refRep.primaryContig!.sequence[bp.pos]).toBe(bp.expected);
      expect(
        refRep.primaryContig!.conflicts.some(
          (c) => c.contigPos === bp.pos && c.reason === "mixed_peak" && c.consensusBase === bp.expected,
        ),
      ).toBe(true);
    }
  });

  it("6. records uncovered gaps as N with quality 0 in Reference-Guided mode and marks referenceComparison passed=false", () => {
    const refSeq = PUC19_CONSTRUCT.sequence; // 2686 bp
    // Cover [0..600) and [1200..2686), leaving [600..1200) completely uncovered
    const t1 = makeTrace(refSeq.slice(0, 600), { fileName: "left.ab1" });
    const t2 = makeTrace(reverseComplement(refSeq.slice(1200, 2000), false), { fileName: "mid_r.ab1" });
    const t3 = makeTrace(refSeq.slice(1900, 2686), { fileName: "right.ab1" });

    const rep = assembleSangerContig([t1, t2, t3], { reference: PUC19_CONSTRUCT });
    const contig = rep.primaryContig!;

    expect(contig.sequence.length).toBe(refSeq.length);
    expect(contig.gaps).toEqual([{ start: 600, end: 1200 }]);
    expect(contig.sequence.slice(600, 1200)).toBe("N".repeat(600));
    expect(contig.consensusQualities.slice(600, 1200).every((q) => q === 0)).toBe(true);
    expect(contig.depthByBase.slice(600, 1200).every((d) => d === 0)).toBe(true);
    expect(contig.isCircularClosed).toBe(false);
    expect(contig.coveredPercent).toBeLessThan(80);

    expect(rep.referenceComparison!.passed).toBe(false);
    expect(rep.referenceComparison!.status).toBe("insufficient_coverage");
    // Uncovered gap N bases must NOT be falsely emitted as 600 SNP variants
    expect(rep.referenceComparison!.variants).toHaveLength(0);
  });

  it("7. isolates unrelated contaminating or too-short traces into unplacedTraces in both modes", () => {
    const seq = deterministicSeq(450, 7070);
    const ref = makeConstruct({ name: "CleanPlasmid", topology: "circular", sequence: seq });
    const t1 = makeTrace(sliceCircular(seq, 0, 320, "circular"), { fileName: "good1.ab1" });
    const t2 = makeTrace(reverseComplement(sliceCircular(seq, 220, 450 + 80, "circular"), false), {
      fileName: "good2.ab1",
    });
    const contaminant = makeTrace(deterministicSeq(380, 99999), {
      fileName: "ecoli_contaminant.ab1",
    });
    const tooShort = makeTrace("ACGTACGTAC", { fileName: "primer_dimer.ab1" });

    for (const mode of ["reference_guided", "de_novo"] as const) {
      const rep = assembleSangerContig([t1, contaminant, t2, tooShort], {
        mode,
        ...(mode === "reference_guided" ? { reference: ref } : {}),
      });
      expect(rep.placedTraces).toBe(2);
      expect(rep.unplacedTraces).toHaveLength(2);
      expect(rep.unplacedTraces.map((u) => u.fileName).sort()).toEqual([
        "ecoli_contaminant.ab1",
        "primer_dimer.ab1",
      ]);
      expect(rep.primaryContig!.sequence.length).toBe(450);
      expect(rep.primaryContig!.reads).toHaveLength(2);
    }
  });

  it("8. contigToConstruct transfers intact features across a rotated circular assembly and excludes disrupted features", () => {
    // Rotate pUC19 by +2000 bp so AmpR [1629..2490) wraps across the new origin 0!
    const origSeq = PUC19_CONSTRUCT.sequence;
    const shift = 2000;
    const rotatedSeq = origSeq.slice(shift) + origSeq.slice(0, shift);

    const traces = [
      makeTrace(sliceCircular(rotatedSeq, 0, 700, "circular"), { fileName: "rot_1.ab1" }),
      makeTrace(reverseComplement(sliceCircular(rotatedSeq, 550, 1250, "circular"), false), {
        fileName: "rot_2.ab1",
      }),
      makeTrace(sliceCircular(rotatedSeq, 1100, 1800, "circular"), { fileName: "rot_3.ab1" }),
      makeTrace(reverseComplement(sliceCircular(rotatedSeq, 1650, 2350, "circular"), false), {
        fileName: "rot_4.ab1",
      }),
      makeTrace(sliceCircular(rotatedSeq, 2200, 2686 + 180, "circular"), { fileName: "rot_5.ab1" }),
    ];

    const report = assembleSangerContig(traces, { mode: "de_novo", contigName: "pUC19-DeNovo" });
    expect(report.primaryContig!.isCircularClosed).toBe(true);
    expect(report.primaryContig!.sequence.length).toBe(origSeq.length);

    const assembledConstruct = contigToConstruct(report.primaryContig!, {
      transferFeaturesFrom: PUC19_CONSTRUCT,
    });

    expect(assembledConstruct.topology).toBe("circular");
    expect(assembledConstruct.moleculeType).toBe("dsDNA");
    expect(assembledConstruct.alignments).toHaveLength(5);
    expect(assembledConstruct.alignments.every((a) => a.passed)).toBe(true);
    expect(assembledConstruct.description).toContain("mean depth");
    expect(assembledConstruct.features.length).toBe(PUC19_CONSTRUCT.features.length);

    for (const origFeat of PUC19_CONSTRUCT.features) {
      const xfer = assembledConstruct.features.find((f) => f.name === origFeat.name);
      expect(xfer).toBeDefined();
      expect(xfer!.strand).toBe(origFeat.strand);
      expect(extractFeatureSeq(assembledConstruct, xfer!)).toBe(
        extractFeatureSeq(PUC19_CONSTRUCT, origFeat),
      );
    }

    // Also verify disrupted feature exclusion: delete 120 bp inside AmpR (1800..1920)
    const amprDisruptedSeq = origSeq.slice(0, 1800) + origSeq.slice(1920);
    const disTraces = [
      makeTrace(sliceCircular(amprDisruptedSeq, 0, 750, "circular"), { fileName: "d1.ab1" }),
      makeTrace(sliceCircular(amprDisruptedSeq, 600, 1400, "circular"), { fileName: "d2.ab1" }),
      makeTrace(sliceCircular(amprDisruptedSeq, 1250, 2050, "circular"), { fileName: "d3.ab1" }),
      makeTrace(sliceCircular(amprDisruptedSeq, 1900, 2566 + 150, "circular"), { fileName: "d4.ab1" }),
    ];
    const disRep = assembleSangerContig(disTraces, { mode: "de_novo" });
    const disConstruct = contigToConstruct(disRep.primaryContig!, {
      transferFeaturesFrom: PUC19_CONSTRUCT,
    });
    // AmpR (861 bp - 120 bp = 741 bp -> 86% coverage < 90%) MUST NOT be transferred, while intact ori MUST be transferred
    expect(disConstruct.features.some((f) => f.name === "AmpR")).toBe(false);
    expect(disConstruct.features.some((f) => f.name === "ori" || f.name.toLowerCase().includes("ori"))).toBe(true);
  });

  it("9. handles quality-less AB1 traces gracefully, validates missing reference errors, and resolves indel_conflict", () => {
    const seq = deterministicSeq(200, 9090);
    const ref = makeConstruct({ name: "EdgeCases", topology: "linear", sequence: seq });

    // Missing reference throws in reference_guided mode
    expect(() =>
      assembleSangerContig([makeTrace(seq)], { mode: "reference_guided" }),
    ).toThrow(/reference/i);

    // Quality-less traces (all-zero PCON + empty qualities[]) assemble cleanly without false low_quality conflicts
    const qZero = makeTrace(seq, { fileName: "zero_q.ab1", qualities: new Array(seq.length).fill(0) });
    const qEmpty = makeTrace(seq, { fileName: "empty_q.ab1", qualities: [] });
    const qRep = assembleSangerContig([qZero, qEmpty], { reference: ref });
    expect(qRep.primaryContig!.sequence).toBe(seq);
    expect(qRep.primaryContig!.meanDepth).toBe(2);
    expect(qRep.primaryContig!.conflicts).toHaveLength(0);
    expect(qRep.referenceComparison!.passed).toBe(true);

    // Indel conflict: two high-Q reads disagree on a 3-bp deletion
    const delSeq = seq.slice(0, 100) + seq.slice(103);
    const wtTrace = makeTrace(seq, { fileName: "wt_q45.ab1" });
    const delTrace = makeTrace(delSeq, { fileName: "del_q45.ab1" });
    const indelRep = assembleSangerContig([wtTrace, delTrace], { reference: ref });
    expect(
      indelRep.primaryContig!.conflicts.some((c) => c.reason === "indel_conflict"),
    ).toBe(true);
  });

  it("10. handles reference-guided large indels, multi-contig de novo layout, and RC rotated contigToConstruct", () => {
    const refSeq = PUC19_CONSTRUCT.sequence;

    // 10a. Reference-guided 120 bp deletion and 85 bp insertion
    const delSpanRead = makeTrace(
      sliceCircular(refSeq.slice(0, 1200) + refSeq.slice(1320), 900, 1600, "circular"),
      { fileName: "rg_del120.ab1" },
    );
    const rgDelRep = assembleSangerContig([delSpanRead], {
      mode: "reference_guided",
      reference: PUC19_CONSTRUCT,
    });
    expect(
      rgDelRep.referenceComparison!.variants.some(
        (v) => v.type === "deletion" && v.refBase.length === 120,
      ),
    ).toBe(true);
    expect(rgDelRep.referenceComparison!.passed).toBe(false);

    const insPayload = deterministicSeq(85, 10101);
    const insMutSeq = refSeq.slice(0, 1400) + insPayload + refSeq.slice(1400);
    const insSpanRead = makeTrace(
      sliceCircular(insMutSeq, 1100, 1850, "circular"),
      { fileName: "rg_ins85.ab1" },
    );
    const rgInsRep = assembleSangerContig([insSpanRead], {
      mode: "reference_guided",
      reference: PUC19_CONSTRUCT,
    });
    expect(
      rgInsRep.referenceComparison!.variants.some(
        (v) => v.type === "insertion" && v.readBase.length === 85,
      ),
    ).toBe(true);

    // 10b. Multi-contig de novo assembly: two separate multi-read contigs sorted largest/most-reads first
    const seqA = deterministicSeq(650, 11111);
    const seqB = deterministicSeq(350, 22222);
    const multiTraces = [
      makeTrace(seqB.slice(0, 220), { fileName: "b1.ab1" }),
      makeTrace(reverseComplement(seqB.slice(120, 350), false), { fileName: "b2.ab1" }),
      makeTrace(seqA.slice(0, 350), { fileName: "a1.ab1" }),
      makeTrace(reverseComplement(seqA.slice(200, 500), false), { fileName: "a2.ab1" }),
      makeTrace(seqA.slice(380, 650), { fileName: "a3.ab1" }),
    ];
    const multiRep = assembleSangerContig(multiTraces, { mode: "de_novo", circular: false });
    expect(multiRep.contigs).toHaveLength(2);
    expect(multiRep.placedTraces).toBe(5);
    expect(multiRep.primaryContig!.reads).toHaveLength(3);
    expect([seqA, reverseComplement(seqA, false)]).toContain(multiRep.primaryContig!.sequence);
    expect(multiRep.contigs[1].reads).toHaveLength(2);

    // 10c. Reverse-complemented rotated circular contigToConstruct with feature transfer & reference variants
    const rcRotated = reverseComplement(refSeq.slice(1800) + refSeq.slice(0, 1800), false);
    const snpPos = 900;
    const rcMutated =
      rcRotated.slice(0, snpPos) + flipBase(rcRotated[snpPos]) + rcRotated.slice(snpPos + 1);
    const rcTraces = [
      makeTrace(sliceCircular(rcMutated, 0, 750, "circular"), { fileName: "rc1.ab1" }),
      makeTrace(sliceCircular(rcMutated, 600, 1400, "circular"), { fileName: "rc2.ab1" }),
      makeTrace(sliceCircular(rcMutated, 1250, 2050, "circular"), { fileName: "rc3.ab1" }),
      makeTrace(sliceCircular(rcMutated, 1900, 2686 + 150, "circular"), { fileName: "rc4.ab1" }),
    ];
    const rcRep = assembleSangerContig(rcTraces, { mode: "de_novo", reference: PUC19_CONSTRUCT });
    expect(rcRep.primaryContig!.isCircularClosed).toBe(true);
    expect(rcRep.referenceComparison!.variants.length).toBeGreaterThanOrEqual(1);

    const rcConstruct = contigToConstruct(rcRep.primaryContig!, {
      transferFeaturesFrom: PUC19_CONSTRUCT,
      reference: PUC19_CONSTRUCT,
    });
    expect(rcConstruct.features.length).toBe(PUC19_CONSTRUCT.features.length);
    // All transferred features on RC contig match flipped strands and reference sequences (within the 1 injected SNP)
    let totalFeatureMismatches = 0;
    for (const origFeat of PUC19_CONSTRUCT.features) {
      const xfer = rcConstruct.features.find((f) => f.name === origFeat.name)!;
      expect(xfer).toBeDefined();
      const got = extractFeatureSeq(rcConstruct, xfer);
      const want = reverseComplement(extractFeatureSeq(PUC19_CONSTRUCT, origFeat), false);
      expect(got.length).toBe(want.length);
      for (let i = 0; i < got.length; i++) {
        if (got[i] !== want[i]) totalFeatureMismatches++;
      }
    }
    expect(totalFeatureMismatches).toBe(1);
    expect(rcConstruct.alignments.some((a) => !a.passed && a.variants.length > 0)).toBe(true);
  });

  it("11. H4.5: avoids duplicate variants on 100%-covering origin-wrapping reads and preserves indels & deletion readPos in contigToConstruct", () => {
    // 11a. 52 bp circular plasmid covered 100% by a single origin-wrapping read carrying 1 SNP at refPos 5
    const seq52 = deterministicSeq(52, 4501);
    const mutated52 = seq52.slice(0, 5) + flipBase(seq52[5]) + seq52.slice(6);
    const wrapReadSeq = mutated52.slice(30) + mutated52.slice(0, 30); // wraps across origin and covers 100%
    const ref52 = makeConstruct({ name: "Mini52", topology: "circular", sequence: seq52 });

    const wrapRep = assembleSangerContig(
      [makeTrace(wrapReadSeq, { fileName: "wrap52.ab1" })],
      { mode: "reference_guided", reference: ref52 },
    );
    const wrapContig = wrapRep.primaryContig!;
    expect(wrapContig.reads[0].wrapsOrigin).toBe(false);
    expect(wrapContig.reads[0].contigStart).toBe(0);
    expect(wrapContig.reads[0].contigEnd).toBe(52);

    const wrapConstruct = contigToConstruct(wrapContig);
    // Single SNP at refPos 5 must be emitted ONCE (not duplicated!)
    const pos5Vars = wrapConstruct.alignments[0].variants.filter((v) => v.refPos === 5);
    expect(pos5Vars).toHaveLength(0); // consensus matches the single read
    // Check with 2 reads where 1 has SNP at pos 5 and 1 wraps 100% with WT
    const wtWrapRead = makeTrace(seq52.slice(25) + seq52.slice(0, 25), {
      fileName: "wt_wrap52.ab1",
      qualities: new Array<number>(52).fill(45),
    });
    const snpWrapRead = makeTrace(mutated52.slice(25) + mutated52.slice(0, 25), {
      fileName: "mut_wrap52.ab1",
      qualities: new Array<number>(52).fill(20),
    });
    const twoWrapRep = assembleSangerContig([wtWrapRead, snpWrapRead], {
      mode: "reference_guided",
      reference: ref52,
    });
    expect(twoWrapRep.primaryContig!.reads[1].wrapsOrigin).toBe(false);
    const twoWrapConstruct = contigToConstruct(twoWrapRep.primaryContig!);
    const mutAln = twoWrapConstruct.alignments.find((a) => a.readName === "mut_wrap52")!;
    expect(mutAln.variants).toHaveLength(1);
    expect(mutAln.variants[0].refPos).toBe(5);

    // 11b. contigToConstruct with options.reference preserves +3/-2 bp contig-vs-reference indels AND 1-bp read deletions with adjacent readPos
    const baseRefSeq = deterministicSeq(260, 4502);
    const ref260 = makeConstruct({ name: "IndelRef260", topology: "linear", sequence: baseRefSeq });
    // Contig has +3 bp insertion ("ACG" or non-homopolymer) at 70 and -2 bp deletion at 160
    const ins3 = baseRefSeq[70] === "A" ? "CGT" : "ATG";
    const contigSeqWithIndels =
      baseRefSeq.slice(0, 70) +
      ins3 +
      baseRefSeq.slice(70, 160) +
      baseRefSeq.slice(162);

    const wtContigTrace = makeTrace(contigSeqWithIndels, {
      fileName: "wt_contig.ab1",
      qualities: new Array<number>(contigSeqWithIndels.length).fill(48),
    });
    // Second read also carries a 1-bp deletion at contig pos 120 (raw read pos ~119/120, definitely > 0!)
    const minorDelSeq = contigSeqWithIndels.slice(0, 120) + contigSeqWithIndels.slice(121);
    const minorDelTrace = makeTrace(minorDelSeq, {
      fileName: "minor_del.ab1",
      qualities: new Array<number>(minorDelSeq.length).fill(22),
    });

    const indelContigRep = assembleSangerContig([wtContigTrace, minorDelTrace], {
      mode: "de_novo",
      circular: false,
    });
    const indelConstruct = contigToConstruct(indelContigRep.primaryContig!, {
      reference: ref260,
    });

    const wtAln = indelConstruct.alignments.find((a) => a.readName === "wt_contig")!;
    expect(wtAln.variants.some((v) => v.type === "insertion" && v.readBase === ins3)).toBe(true);
    expect(wtAln.variants.some((v) => v.type === "deletion" && v.refBase.length === 2)).toBe(true);

    const minorAln = indelConstruct.alignments.find((a) => a.readName === "minor_del")!;
    expect(minorAln.variants.some((v) => v.type === "insertion" && v.readBase === ins3)).toBe(true);
    expect(minorAln.variants.some((v) => v.type === "deletion" && v.refBase.length === 2)).toBe(true);
    const readDelVar = minorAln.variants.find(
      (v) => v.type === "deletion" && v.refBase.length === 1,
    );
    expect(readDelVar).toBeDefined();
    expect(readDelVar!.readPos).toBeGreaterThan(100);

    // Also verify buildReadVariantsAgainstContig (without options.reference) resolves deletion readPos > 0
    const noRefConstruct = contigToConstruct(indelContigRep.primaryContig!);
    const noRefMinorAln = noRefConstruct.alignments.find((a) => a.readName === "minor_del")!;
    expect(noRefMinorAln.variants).toHaveLength(1);
    expect(noRefMinorAln.variants[0].type).toBe("deletion");
    expect(noRefMinorAln.variants[0].readPos).toBeGreaterThan(100);

    // 11c. Reverse-complement contig vs options.reference preserves +3/-2 indels accurately
    const rcIndelContigTrace = makeTrace(reverseComplement(contigSeqWithIndels, false), {
      fileName: "rc_indel.ab1",
    });
    const rcIndelRep = assembleSangerContig([rcIndelContigTrace], {
      mode: "de_novo",
      circular: false,
    });
    const rcIndelConstruct = contigToConstruct(rcIndelRep.primaryContig!, {
      reference: ref260,
    });
    const rcAln = rcIndelConstruct.alignments[0];
    expect(rcAln.variants.some((v) => v.type === "insertion" && v.readBase.length === 3)).toBe(true);
    expect(rcAln.variants.some((v) => v.type === "deletion" && v.refBase.length === 2)).toBe(true);
  });
});
