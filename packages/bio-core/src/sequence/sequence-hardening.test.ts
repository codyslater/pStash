import { describe, expect, it } from "vitest";
import { getEnzyme, type ProteinFeatureTemplate } from "@pstash/bio-data";
import type { Construct, Feature } from "../types/construct";
import { PUC19_CONSTRUCT } from "../fixtures/starter-plasmids";
import { checkEditCdsImpact } from "./cds-impact";
import { cleanPastedDna, reverseComplement } from "./iupac";
import {
  deleteRange,
  insertSequence,
  replaceRange,
  reverseComplementConstruct,
  rotateOrigin,
} from "./operations";
import { findOrfs } from "./orfs";
import { extractFeatureSequence, translateDna } from "./translation";
import { autoAnnotateConstruct } from "../annotation/auto-annotate";
import { canLigate, findRestrictionSites, simulateAgaroseGel, simulateDigest } from "../enzymes";
import { diffConstructs } from "../cloning/diff";

function makeConstruct(
  overrides: Partial<Construct> & Pick<Construct, "sequence">,
): Construct {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    schemaVersion: "1.0.0",
    id: overrides.id ?? "test-construct",
    name: overrides.name ?? "TestConstruct",
    topology: overrides.topology ?? "circular",
    moleculeType: overrides.moleculeType ?? "dsDNA",
    sequence: overrides.sequence,
    features: overrides.features ?? [],
    primers: overrides.primers ?? [],
    history: overrides.history ?? [],
    alignments: overrides.alignments ?? [],
    ...(overrides.crisprGuides !== undefined ? { crisprGuides: overrides.crisprGuides } : {}),
    metadata: overrides.metadata ?? {
      createdAt: now,
      updatedAt: now,
      methylation: { dam: false, dcm: false, cpg: false },
      tags: [],
    },
  };
}

function cdsFeature(
  id: string,
  name: string,
  segments: Feature["segments"],
  strand: 1 | -1 = 1,
  translationTable = 1,
): Feature {
  return {
    id,
    name,
    type: "CDS",
    segments,
    strand,
    color: "#6366F1",
    translationTable,
  };
}

// ============================================================================
// 1. CDS edit impact (cds-impact.ts)
// ============================================================================
describe("Hardening 1: cds-impact.ts", () => {
  it("classifies clean in-frame deletion on terminal-stop CDS as in_frame_indel (not nonsense)", () => {
    // ATG GCC TTT GGG TAA -> M A F G *
    const c = makeConstruct({
      topology: "linear",
      sequence: "ATGGCCTTTGGGTAA",
      features: [cdsFeature("cds-1", "TestCDS", [{ start: 0, end: 15 }])],
    });

    // Delete TTT (codon 3: F) -> ATG GCC GGG TAA -> M A G *
    const report = checkEditCdsImpact(c, 6, 9, "");
    expect(report.affectedFeatures).toHaveLength(1);
    const impact = report.affectedFeatures[0];
    expect(impact.impact).toBe("in_frame_indel");
    expect(impact.introducesPrematureStop).toBe(false);
    expect(impact.prematureStop).toBe(false);
    expect(impact.frameshift).toBe(false);
    expect(impact.deltaBp).toBe(-3);
    expect(impact.oldAaLength).toBe(4);
    expect(impact.newAaLength).toBe(3);
    expect(report.severity).toBe("warning");
  });

  it("still flags nonsense when an in-frame deletion creates an internal premature stop", () => {
    // ATG TAT AGG GGG TAA -> M Y R G *
    // Delete indices 5..8 ("TAG") -> ATG TAG GGG TAA -> M * G *
    const c = makeConstruct({
      topology: "linear",
      sequence: "ATGTATAGGGGGTAA",
      features: [cdsFeature("cds-2", "StopDelCDS", [{ start: 0, end: 15 }])],
    });

    const report = checkEditCdsImpact(c, 5, 8, "");
    expect(report.affectedFeatures).toHaveLength(1);
    expect(report.affectedFeatures[0].impact).toBe("nonsense");
    expect(report.affectedFeatures[0].introducesPrematureStop).toBe(true);
    expect(report.severity).toBe("danger");
  });
});

// ============================================================================
// 2. Sequence operations (operations.ts)
// ============================================================================
describe("Hardening 2: operations.ts", () => {
  it("rejects inverted linear ranges (start > end) in replaceRange and deleteRange with RangeError", () => {
    const lin = makeConstruct({
      topology: "linear",
      sequence: "A".repeat(100),
    });

    expect(() => replaceRange(lin, 60, 20, "GGG")).toThrow(RangeError);
    expect(() => deleteRange(lin, 60, 20)).toThrow(RangeError);
  });

  it("clamps adjustWrapSeg coordinates in circular replaceRange so start is never negative and end never exceeds newSeq.length", () => {
    // 100-bp circular construct; replace [80, 100) U [0, 20) with "" -> surviving [20, 80), midLen = 60, newLen = 60
    const seq = "ACGT".repeat(25);
    const c = makeConstruct({
      topology: "circular",
      sequence: seq,
      features: [
        // seg.start (15) < e (20) && seg.end (10) < e (20): old code gave start = 15 - 20 = -5!
        {
          id: "f-neg",
          name: "NegStartWrap",
          type: "misc_feature",
          segments: [{ start: 15, end: 10 }],
          strand: 1,
          color: "#10B981",
        },
        // seg.start (90) > s (80) && seg.end (85) > e (20): old code gave end = 85 - 20 = 65 > newLen (60)!
        {
          id: "f-over",
          name: "OverEndWrap",
          type: "misc_feature",
          segments: [{ start: 90, end: 85 }],
          strand: 1,
          color: "#F59E0B",
        },
        // seg.start === s (80) && seg.end (30) > e (20) with insLen = 0
        {
          id: "f-eqs",
          name: "ExactStartWrap",
          type: "misc_feature",
          segments: [{ start: 80, end: 30 }],
          strand: 1,
          color: "#3B82F6",
        },
      ],
      primers: [
        {
          id: "p-neg",
          name: "WrapPrimerNeg",
          sequence: "ACGT",
          start: 15,
          end: 10,
          strand: 1,
        },
        {
          id: "p-over",
          name: "WrapPrimerOver",
          sequence: "ACGT",
          start: 90,
          end: 85,
          strand: 1,
        },
      ],
    });

    const edited = replaceRange(c, 80, 20, "");
    expect(edited.sequence.length).toBe(60);

    const fNeg = edited.features.find((f) => f.id === "f-neg")!;
    expect(fNeg.segments).toEqual([{ start: 0, end: 60 }]);

    const fOver = edited.features.find((f) => f.id === "f-over")!;
    expect(fOver.segments).toEqual([{ start: 0, end: 60 }]);

    const fEqs = edited.features.find((f) => f.id === "f-eqs")!;
    expect(fEqs.segments).toEqual([{ start: 0, end: 10 }]);

    const pNeg = edited.primers.find((p) => p.id === "p-neg")!;
    expect(pNeg.start).toBeGreaterThanOrEqual(0);
    expect(pNeg.end).toBeLessThanOrEqual(edited.sequence.length);
    expect(pNeg).toMatchObject({ start: 0, end: 60 });

    const pOver = edited.primers.find((p) => p.id === "p-over")!;
    expect(pOver.start).toBeGreaterThanOrEqual(0);
    expect(pOver.end).toBeLessThanOrEqual(edited.sequence.length);
    expect(pOver).toMatchObject({ start: 0, end: 60 });
  });

  it("prevents degenerate start === end on wrapping primers when deleteRange removes the gap between p.end and p.start", () => {
    const c = makeConstruct({
      topology: "circular",
      sequence: "A".repeat(100),
      primers: [
        {
          id: "p-wrap",
          name: "OriginPrimer",
          sequence: "A".repeat(40),
          start: 80,
          end: 20,
          strand: 1,
        },
      ],
    });

    // Deleting [20, 80) removes the exact gap between end=20 and start=80 -> 40 bp remain
    const delExact = deleteRange(c, 20, 80);
    expect(delExact.sequence.length).toBe(40);
    expect(delExact.primers).toHaveLength(1);
    expect(delExact.primers[0].start).not.toBe(delExact.primers[0].end);
    expect(delExact.primers[0]).toMatchObject({ start: 0, end: 40 });

    // Deleting [10, 90) overlaps both ends and removes the gap -> 20 bp remain
    const delWide = deleteRange(c, 10, 90);
    expect(delWide.sequence.length).toBe(20);
    expect(delWide.primers).toHaveLength(1);
    expect(delWide.primers[0].start).not.toBe(delWide.primers[0].end);
    expect(delWide.primers[0]).toMatchObject({ start: 0, end: 20 });
  });

  it("does not absorb inserted DNA into a circular { start: 8, end: 0 } tail segment at pos === len", () => {
    const c = makeConstruct({
      topology: "circular",
      sequence: "AAAAAAAAAT", // len = 10; tail [8, 10) is "AT"
      features: [
        {
          id: "tail-feat",
          name: "TailFeature",
          type: "misc_feature",
          segments: [{ start: 8, end: 0 }],
          strand: 1,
          color: "#8B5CF6",
        },
      ],
      primers: [
        {
          id: "tail-primer",
          name: "TailPrimer",
          sequence: "AT",
          start: 8,
          end: 0,
          strand: 1,
        },
      ],
    });

    const insAtEnd = insertSequence(c, 10, "GGGG");
    expect(insAtEnd.sequence).toBe("AAAAAAAAATGGGG");
    expect(insAtEnd.features[0].segments).toEqual([{ start: 8, end: 10 }]);
    expect(extractFeatureSequence(insAtEnd, insAtEnd.features[0])).toBe("AT");
    expect(insAtEnd.primers[0]).toMatchObject({ start: 8, end: 10 });

    const insAtZero = insertSequence(c, 0, "CCCC");
    expect(insAtZero.sequence).toBe("CCCCAAAAAAAAAT");
    expect(insAtZero.features[0].segments).toEqual([{ start: 12, end: 14 }]);
    expect(extractFeatureSequence(insAtZero, insAtZero.features[0])).toBe("AT");
    expect(insAtZero.primers[0]).toMatchObject({ start: 12, end: 14 });
  });

  it("remaps alignments and crisprGuides cleanly across insertSequence, deleteRange, and replaceRange", () => {
    const c = makeConstruct({
      topology: "circular",
      sequence: "ACGT".repeat(25), // 100 bp
      alignments: [
        {
          id: "aln-keep",
          readName: "read1",
          readFormat: "ab1",
          strand: 1,
          refStart: 50,
          refEnd: 90,
          alignedLength: 40,
          identityPercent: 97.5,
          passed: true,
          createdAt: "2026-01-01T00:00:00.000Z",
          variants: [
            {
              id: "v-sub",
              refPos: 60,
              refEnd: 61,
              readPos: 10,
              refBase: "A",
              readBase: "G",
              type: "substitution",
              impact: "non_coding",
            },
            {
              id: "v-ins",
              refPos: 70,
              refEnd: 70,
              readPos: 20,
              refBase: "",
              readBase: "T",
              type: "insertion",
              impact: "non_coding",
            },
          ],
        },
        {
          id: "aln-drop",
          readName: "read2",
          readFormat: "ab1",
          strand: 1,
          refStart: 12,
          refEnd: 25,
          alignedLength: 13,
          identityPercent: 100,
          passed: true,
          createdAt: "2026-01-01T00:00:00.000Z",
          variants: [],
        },
      ],
      crisprGuides: [
        {
          id: "g-keep",
          spacer: "A".repeat(20),
          pam: "AGG",
          casEnzyme: "SpCas9",
          start: 55,
          end: 75,
          strand: 1,
          cutPosition: 72,
          onTargetScore: 80,
          specificityScore: 95,
          gcPercent: 50,
          hasPolyT: false,
          baseEditingHits: [
            {
              editor: "CBE",
              spacerPosition: 5,
              constructPosition: 60,
              refBase: "C",
              editedBase: "T",
            },
            {
              editor: "ABE",
              spacerPosition: 10,
              constructPosition: 65,
              refBase: "A",
              editedBase: "G",
            },
          ],
        },
        {
          id: "g-drop",
          spacer: "C".repeat(20),
          pam: "TGG",
          casEnzyme: "SpCas9",
          start: 10,
          end: 30,
          strand: 1,
          cutPosition: 27,
          onTargetScore: 70,
          specificityScore: 90,
          gcPercent: 50,
          hasPolyT: false,
        },
      ],
    });

    // 1. insertSequence (+10 bp at pos 5)
    const inserted = insertSequence(c, 5, "GGGGGGGGGG");
    expect(inserted.alignments[0]).toMatchObject({ refStart: 60, refEnd: 100 });
    expect(inserted.alignments[0].variants[0]).toMatchObject({ refPos: 70, refEnd: 71 });
    expect(inserted.alignments[0].variants[1]).toMatchObject({ refPos: 80, refEnd: 80 });
    expect(inserted.crisprGuides![0]).toMatchObject({ start: 65, end: 85, cutPosition: 82 });
    expect(inserted.crisprGuides![0].baseEditingHits!.map((h) => h.constructPosition)).toEqual([
      70, 75,
    ]);

    // 2. deleteRange ([10, 30) removes aln-drop and g-drop, shifts aln-keep and g-keep by -20)
    const deleted = deleteRange(c, 10, 30);
    expect(deleted.alignments).toHaveLength(1);
    expect(deleted.alignments[0].id).toBe("aln-keep");
    expect(deleted.alignments[0]).toMatchObject({ refStart: 30, refEnd: 70 });
    expect(deleted.alignments[0].variants[0]).toMatchObject({ refPos: 40, refEnd: 41 });
    expect(deleted.alignments[0].variants[1]).toMatchObject({ refPos: 50, refEnd: 50 });
    expect(deleted.crisprGuides).toHaveLength(1);
    expect(deleted.crisprGuides![0].id).toBe("g-keep");
    expect(deleted.crisprGuides![0]).toMatchObject({ start: 35, end: 55, cutPosition: 52 });
    expect(deleted.crisprGuides![0].baseEditingHits!.map((h) => h.constructPosition)).toEqual([
      40, 45,
    ]);

    // 3. replaceRange (linear replacement covering baseEditingHit at 60 and variant at 60..61 drops them, shifts downstream)
    const replaced = replaceRange(c, 58, 63, "AA"); // delta = -3
    const repAln = replaced.alignments.find((a) => a.id === "aln-keep")!;
    expect(repAln).toMatchObject({ refStart: 50, refEnd: 87 });
    expect(repAln.variants.map((v) => v.id)).toEqual(["v-ins"]);
    expect(repAln.variants[0]).toMatchObject({ refPos: 67, refEnd: 67 });
    const repGuide = replaced.crisprGuides!.find((g) => g.id === "g-keep")!;
    expect(repGuide).toMatchObject({ start: 55, end: 72, cutPosition: 69 });
    expect(repGuide.baseEditingHits!.map((h) => h.constructPosition)).toEqual([62]);

    // 4. replaceRange (circular wrap-around [85, 35) deletes aln-drop & g-drop, clamps aln-keep, shifts g-keep by -35)
    const wrapRep = replaceRange(c, 85, 35, "TTTT"); // surviving [35, 85), midLen=50, newLen=54
    expect(wrapRep.alignments).toHaveLength(1);
    expect(wrapRep.alignments[0]).toMatchObject({ refStart: 15, refEnd: 50 });
    expect(wrapRep.alignments[0].variants[0]).toMatchObject({ refPos: 25, refEnd: 26 });
    expect(wrapRep.crisprGuides).toHaveLength(1);
    expect(wrapRep.crisprGuides![0]).toMatchObject({ start: 20, end: 40, cutPosition: 37 });
    expect(wrapRep.crisprGuides![0].baseEditingHits!.map((h) => h.constructPosition)).toEqual([
      25, 30,
    ]);
  });
});

// ============================================================================
// 3. ORF finder (orfs.ts)
// ============================================================================
describe("Hardening 3: orfs.ts", () => {
  it("finds valid origin-wrapping ORF in nested:'longest' when pendingStarts[0] exceeds len on lap 2, and emits open-ended full-circle ORF when requireStopCodon:false", () => {
    // Construct a 61-bp circular sequence (61 % 3 === 1):
    // Lap 1 frame 0 (0..59):
    //   pos 0:  ATG (start #1)
    //   pos 3..39: GCC x 13 (no stop in frame 0)
    //   pos 42: ATG (start #2)
    //   pos 45..57: GCC x 5
    //   pos 60: G -> with lap 2 pos 0..1 ("AT") gives "GAT" (D)
    // Now on lap 2, frame 0 shifts to original offset 2 (since 61 % 3 === 1):
    //   pos 63 = orig 2..4 = "G" + "GC" ... let's place a TAA at orig indices [8, 11) so it falls on lap 2 at pos = 61 + 8 = 69 (69 % 3 === 0)!
    // Let's verify frame 0 on lap 1 at orig 6..11:
    //   orig 6..8 = "GCT" (Ala), orig 9..11 = "AAG" (Lys) -> orig 8..10 = "TAA"!!
    // Check:
    //   orig 0..2  = ATG
    //   orig 3..5  = GCC
    //   orig 6..8  = GCT
    //   orig 9..11 = AAG  (so orig[8..11] = "TAA"!)
    //   orig 12..41 = "GCC".repeat(10) (30 bp)
    //   orig 42..44 = ATG (start #2!)
    //   orig 45..59 = "GCC".repeat(5) (15 bp)
    //   orig 60 = "G"
    // Total length = 61 bp.
    // On lap 2: pos 60 = "GAT", pos 63 = "GCC", pos 66 = "CGC", pos 69 = orig[8..11] = "TAA" (STOP!)
    // At pos = 69 (stop end = 72):
    //   start #1 (pos 0): lengthBp = 72 - 0 = 72 > 61 (exceeds len! Full-circle open-ended = 60 bp / 20 aa!)
    //   start #2 (pos 42): lengthBp = 72 - 42 = 30 <= 61 (valid origin-wrapping ORF of 9 aa + TAA!)
    const seq =
      "ATG" +
      "GCC" +
      "GCT" +
      "AAG" +
      "GCC".repeat(10) +
      "ATG" +
      "GCC".repeat(5) +
      "G";
    expect(seq.length).toBe(61);
    expect((seq + seq).slice(69, 72)).toBe("TAA");

    // 1. nested: "longest", requireStopCodon: true -> must find the valid 9-aa wrapping ORF starting at 42
    const terminated = findOrfs(seq, {
      topology: "circular",
      strand: 1,
      minAaLength: 5,
      nested: "longest",
      requireStopCodon: true,
    });
    const wrappingOrf = terminated.find((o) => o.start === 42 && o.stopCodon === "TAA");
    expect(wrappingOrf).toBeDefined();
    expect(wrappingOrf!.wrapsOrigin).toBe(true);
    expect(wrappingOrf!.lengthBp).toBe(30);
    expect(wrappingOrf!.lengthAa).toBe(9);

    // 2. nested: "longest", requireStopCodon: false -> must ALSO emit open-ended full-circle ORF starting at 0!
    const withOpen = findOrfs(seq, {
      topology: "circular",
      strand: 1,
      minAaLength: 5,
      nested: "longest",
      requireStopCodon: false,
    });
    const openCircleOrf = withOpen.find((o) => o.start === 0 && o.stopCodon === null);
    expect(openCircleOrf).toBeDefined();
    expect(openCircleOrf!.lengthBp).toBe(60);
    expect(openCircleOrf!.lengthAa).toBe(20);
    const wrappedTermOrf = withOpen.find((o) => o.start === 42 && o.stopCodon === "TAA");
    expect(wrappedTermOrf).toBeDefined();
    expect(wrappedTermOrf!.wrapsOrigin).toBe(true);
  });
});

// ============================================================================
// 4. Auto-annotate 6-frame protein indexing (auto-annotate.ts)
// ============================================================================
describe("Hardening 4: auto-annotate.ts", () => {
  it("detects origin-wrapping CDSs starting within 15 bp of index 0 on both +1 and -1 strands via 6-frame protein search", () => {
    // Build a 40-aa synthetic protein & DNA CDS (120 bp) and place it on a 600-bp circular plasmid
    const refAa = "MVSKGEELFTGVVPILVELDGDVNGHKFSVSGEGEGDATY";
    const codonMap: Record<string, string> = {
      M: "ATG", V: "GTG", S: "AGC", K: "AAG", G: "GGC", E: "GAG",
      L: "CTG", F: "TTC", T: "ACC", P: "CCG", I: "ATC", D: "GAC",
      N: "AAC", H: "CAC", A: "GCG", Y: "TAC",
    };
    const cdsDna = [...refAa].map((aa) => codonMap[aa]).join("");
    expect(translateDna(cdsDna)).toBe(refAa);

    const proteinLib: ProteinFeatureTemplate[] = [
      {
        id: "test-prot-gfp40",
        name: "SyntheticGFP40",
        type: "reporter",
        color: "#06B6D4",
        aminoAcidSequence: refAa,
        sourceDb: "FPbase",
        license: "CC0",
        category: "reporter",
      },
    ];

    const filler = "CATG".repeat(120); // 480 bp filler -> total 600 bp
    const baseLinear = cdsDna + filler; // CDS at [0, 120)

    // Test +1 strand starting at 6 bp, 3 bp, and 1 bp before index 0 (594, 597, 599)
    for (const beforeOrigin of [12, 6, 3, 1]) {
      const startIdx = baseLinear.length - beforeOrigin;
      const rotatedSeq = baseLinear.slice(baseLinear.length - startIdx) + baseLinear.slice(0, baseLinear.length - startIdx);
      const cFwd = makeConstruct({ topology: "circular", sequence: rotatedSeq });
      const resFwd = autoAnnotateConstruct(cFwd, {
        featureLibrary: [],
        proteinLibrary: proteinLib,
        enableProteinSearch: true,
      });
      const hit = resFwd.hits.find((h) => h.name === "SyntheticGFP40");
      expect(hit, `+1 strand CDS starting ${beforeOrigin} bp before origin`).toBeDefined();
      expect(hit!.strand).toBe(1);
      expect(hit!.identity).toBe(1);
      expect(hit!.wrapsOrigin).toBe(true);
      expect(hit!.matchMode).toBe("protein_6frame");
      expect(hit!.start).toBe(startIdx);
    }

    // Test -1 strand where RC start is within 15 bp of end of RC (i.e. forward feature wraps [486, 600) U [0, 6))
    const rcCds = reverseComplement(cdsDna, false);
    const revBase = rcCds + filler; // RC CDS at [0, 120) -> forward [0, 120) strand -1
    for (const pastOrigin of [12, 6, 3, 1]) {
      // Shift so RC CDS ends at `pastOrigin` past index 0 -> forward segments [600 - (120 - pastOrigin), 600) + [0, pastOrigin)
      const shift = 120 - pastOrigin;
      const rotatedRevSeq = revBase.slice(shift) + revBase.slice(0, shift);
      const cRev = makeConstruct({ topology: "circular", sequence: rotatedRevSeq });
      const resRev = autoAnnotateConstruct(cRev, {
        featureLibrary: [],
        proteinLibrary: proteinLib,
        enableProteinSearch: true,
      });
      const hit = resRev.hits.find((h) => h.name === "SyntheticGFP40");
      expect(hit, `-1 strand CDS ending ${pastOrigin} bp past origin`).toBeDefined();
      expect(hit!.strand).toBe(-1);
      expect(hit!.identity).toBe(1);
      expect(hit!.wrapsOrigin).toBe(true);
      expect(hit!.matchMode).toBe("protein_6frame");
    }
  });
});

// ============================================================================
// 5. Enzymes, overhangs, digest, and gel
// ============================================================================
describe("Hardening 5: rebase-enzymes, overhangs, digest, gel", () => {
  it("marks asymmetric cleavage enzymes with palindromic motifs (PvuRts1I, BplI, SgeI) as isPalindromic:false and scans -1 strand", () => {
    for (const name of ["PvuRts1I", "BplI", "SgeI"]) {
      const enz = getEnzyme(name);
      expect(enz, `Missing ${name}`).toBeDefined();
      expect(enz!.isPalindromic).toBe(false);
    }
    expect(getEnzyme("EcoRI")!.isPalindromic).toBe(true);

    // SgeI = CNNG (13, 17): place a single CAAG surrounded by 30 A's on each side so both +1 and -1 cuts fall inside
    const sgeConstruct = makeConstruct({
      topology: "linear",
      sequence: "A".repeat(30) + "CAAG" + "A".repeat(30),
    });
    const sgeSites = findRestrictionSites(sgeConstruct, { enzymeNames: ["SgeI"] });
    expect(sgeSites).toHaveLength(2);
    expect(sgeSites.map((s) => s.strand).sort()).toEqual([-1, 1]);
    // +1 cut downstream at 30 + 13 = 43; -1 cut upstream at 34 - 17 = 17
    expect(sgeSites.find((s) => s.strand === 1)!.topCut).toBe(43);
    expect(sgeSites.find((s) => s.strand === -1)!.topCut).toBe(17);

    // BplI = GAGNNNNNCTC (24, 19): place surrounded by 35 A's on each side
    const bplConstruct = makeConstruct({
      topology: "linear",
      sequence: "A".repeat(35) + "GAGAAAAACTC" + "A".repeat(35),
    });
    const bplSites = findRestrictionSites(bplConstruct, { enzymeNames: ["BplI"] });
    expect(bplSites).toHaveLength(2);
    expect(bplSites.map((s) => s.strand).sort()).toEqual([-1, 1]);
  });

  it("reconstructs true scar and site recreation for -1-strand asymmetric Type II enzymes (BbvCI, BseYI)", () => {
    // BbvCI = CCTCAGC (2, 5); RC = GCTGAGG
    const bbvRevConstruct = makeConstruct({
      topology: "circular",
      sequence: "A".repeat(20) + "GCTGAGG" + "T".repeat(20),
    });
    const bbvFrags = simulateDigest(bbvRevConstruct, ["BbvCI"]);
    expect(bbvFrags).toHaveLength(1);
    const bbvLig = canLigate(bbvFrags[0].rightEnd, bbvFrags[0].leftEnd);
    expect(bbvLig.compatible).toBe(true);
    expect(bbvLig.recreatesSiteA).toBe(true);
    expect(bbvLig.recreatesSiteB).toBe(true);
    expect(bbvLig.destroysBothSites).toBe(false);
    expect(bbvLig.scarSequence).toBe("GCTGAGG");

    // Also works when plain OverhangInfo without explicit strand is passed
    const bbvPlainLig = canLigate(
      { type: "5_prime", sequence: "TCA", length: 3, enzymeName: "BbvCI" },
      { type: "5_prime", sequence: "TGA", length: 3, enzymeName: "BbvCI" },
    );
    expect(bbvPlainLig.recreatesSiteA).toBe(true);
    expect(bbvPlainLig.destroysBothSites).toBe(false);
    expect(bbvPlainLig.scarSequence).toBe("GCTGAGG");

    // BseYI = CCCAGC (1, 5); RC = GCTGGG
    const bseRevConstruct = makeConstruct({
      topology: "circular",
      sequence: "A".repeat(20) + "GCTGGG" + "T".repeat(20),
    });
    const bseFrags = simulateDigest(bseRevConstruct, ["BseYI"]);
    expect(bseFrags).toHaveLength(1);
    const bseLig = canLigate(bseFrags[0].rightEnd, bseFrags[0].leftEnd);
    expect(bseLig.compatible).toBe(true);
    expect(bseLig.recreatesSiteA).toBe(true);
    expect(bseLig.recreatesSiteB).toBe(true);
    expect(bseLig.destroysBothSites).toBe(false);
    expect(bseLig.scarSequence).toBe("GCTGGG");
  });

  it("preserves distinct cut overhangs in findRestrictionSites while avoiding 0-bp fragments in simulateDigest on shared topCut, and handles topCut=0 circular multi-cut", () => {
    // 1. NlaIII (CATG 4,0) and FatI (CATG 0,4) on tandem CATGCATG:
    // Site 1 at 10: NlaIII -> topCut=14, bottomCut=10; FatI -> topCut=10, bottomCut=14
    // Site 2 at 14: FatI -> topCut=14, bottomCut=18; NlaIII -> topCut=18, bottomCut=14
    // At topCut=14, NlaIII (14,10) and FatI (14,18) share topCut=14 but have DIFFERENT bottomCut!
    const tandem = makeConstruct({
      topology: "linear",
      sequence: "A".repeat(10) + "CATGCATG" + "A".repeat(10),
    });
    const tandemSites = findRestrictionSites(tandem, { enzymeNames: ["NlaIII", "FatI"] });
    expect(tandemSites).toHaveLength(4);
    const tandemFrags = simulateDigest(tandem, ["NlaIII", "FatI"]);
    // Cuts at topCut 10, 14 (merged), 18 -> 4 non-empty fragments [10, 4, 4, 10] with no 0-bp fragment
    expect(tandemFrags).toHaveLength(4);
    expect(tandemFrags.map((f) => f.length)).toEqual([10, 4, 4, 10]);
    expect(tandemFrags[1].rightEnzyme).toBe("NlaIII");
    expect(tandemFrags[1].rightEnd.type).toBe("3_prime");
    expect(tandemFrags[2].leftEnzyme).toBe("FatI");
    expect(tandemFrags[2].leftEnd.type).toBe("5_prime");

    // 2. Multi-cut circular plasmid where one cut is at topCut === 0
    // EcoRV (GAT^ATC, topCut=3): place GAT at end of plasmid and ATC at index 0 -> topCut = 0!
    // Place second EcoRV at index 37 -> topCut = 40!
    const circSeq = "ATC" + "G".repeat(34) + "GATATC" + "C".repeat(54) + "GAT"; // len = 3 + 34 + 6 + 54 + 3 = 100
    expect(circSeq.length).toBe(100);
    const circConstruct = makeConstruct({ topology: "circular", sequence: circSeq });
    const circFrags = simulateDigest(circConstruct, ["EcoRV"]);
    expect(circFrags).toHaveLength(2);
    expect(circFrags[0]).toMatchObject({ start: 0, end: 40, length: 40, wrapsOrigin: false });
    expect(circFrags[1]).toMatchObject({ start: 40, end: 100, length: 60, wrapsOrigin: false });
  });

  it("returns empty bands array for 0-bp undigested constructs in simulateAgaroseGel", () => {
    const emptyCirc = makeConstruct({ topology: "circular", sequence: "" });
    const emptyLin = makeConstruct({ topology: "linear", sequence: "" });

    const gel = simulateAgaroseGel(
      [
        { kind: "undigested", label: "Empty Circular", construct: emptyCirc },
        { kind: "undigested", label: "Empty Linear", construct: emptyLin },
      ],
      { includeLadder: false },
    );

    expect(gel.lanes).toHaveLength(2);
    expect(gel.lanes[0].bands).toEqual([]);
    expect(gel.lanes[1].bands).toEqual([]);
  });
});

// ============================================================================
// 6. Semantic construct diff (diff.ts)
// ============================================================================
describe("Hardening 6: cloning/diff.ts", () => {
  it("rejects incompatible molecule types (DNA vs protein, RNA vs DNA)", () => {
    const dna = makeConstruct({ moleculeType: "dsDNA", sequence: "ATGGCC" });
    const prot = makeConstruct({ moleculeType: "protein", sequence: "MA" });
    const rna = makeConstruct({ moleculeType: "RNA", sequence: "AUGGCC" });

    expect(() => diffConstructs(dna, prot)).toThrow(/incompatible molecule types/i);
    expect(() => diffConstructs(dna, rna)).toThrow(/incompatible molecule types/i);
    expect(() => diffConstructs(rna, prot)).toThrow(/incompatible molecule types/i);
  });

  it("detects reverse-complemented identical circular and linear dsDNA constructs", () => {
    // Circular RC (unrotated)
    const rcPuc = reverseComplementConstruct(PUC19_CONSTRUCT);
    const rcDiff = diffConstructs(PUC19_CONSTRUCT, rcPuc);
    expect(rcDiff.identicalSequence).toBe(true);
    expect(rcDiff.reverseComplemented).toBe(true);
    expect(rcDiff.identityPercent).toBe(100);
    expect(rcDiff.sequenceDiffs).toHaveLength(0);
    expect(rcDiff.featureDiffs).toHaveLength(0);
    expect(rcDiff.aminoAcidDiffs).toHaveLength(0);

    // Circular RC + rotated
    const rcRotPuc = rotateOrigin(rcPuc, 777);
    const rcRotDiff = diffConstructs(PUC19_CONSTRUCT, rcRotPuc);
    expect(rcRotDiff.identicalSequence).toBe(true);
    expect(rcRotDiff.reverseComplemented).toBe(true);
    expect(rcRotDiff.identityPercent).toBe(100);
    expect(rcRotDiff.sequenceDiffs).toHaveLength(0);

    // Linear RC
    const linA = makeConstruct({
      topology: "linear",
      sequence: "ATGGCCATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG",
    });
    const linB = reverseComplementConstruct(linA);
    const linDiff = diffConstructs(linA, linB);
    expect(linDiff.identicalSequence).toBe(true);
    expect(linDiff.reverseComplemented).toBe(true);
    expect(linDiff.sequenceDiffs).toHaveLength(0);
  });

  it("detects circular rotation even with identical 30-bp prefix and on short (< 30 bp) circular constructs", () => {
    // Shared 36-bp repeat prefix at pos 0 and pos 120
    const repeat36 = "GCTAGCATCGATCGATCGATCGATCGATCGATCGAT";
    const body1 = "AAGCTTCCATGGCTCGAGGTACCTGCAATGCCGTACTTGACGTAGCATCGTAAGGCTAGTCATGCAGTCAGTACGTCGAT"; // 84 bp
    const body2 = "TTCGAAATCGATGCTAGTCGATCATGCTACGTAGCTAGCTAGTCGATCGTAGCTAGCTAGTCGATCGTAGCTAGTCAGTC"; // 82 bp
    const seqA = repeat36 + body1 + repeat36 + body2;
    const cA = makeConstruct({ topology: "circular", sequence: seqA });
    const rotBy = repeat36.length + body1.length; // 120 -> rotated plasmid ALSO starts with repeat36!
    const cB = rotateOrigin(cA, rotBy);
    expect(cA.sequence.slice(0, 36)).toBe(cB.sequence.slice(0, 36));

    const diffExact = diffConstructs(cA, cB);
    expect(diffExact.identicalSequence).toBe(true);
    expect(diffExact.circularOffset).toBe(seqA.length - rotBy);
    expect(diffExact.sequenceDiffs).toHaveLength(0);

    // Also with a single SNP in body2 (still starts with identical 36-bp prefix!)
    const cBMut = replaceRange(cB, 50, 51, cB.sequence[50] === "A" ? "C" : "A");
    const diffMut = diffConstructs(cA, cBMut);
    expect(diffMut.circularOffset).toBe(seqA.length - rotBy);
    expect(diffMut.sequenceDiffs).toHaveLength(1);

    // Short circular construct (< 30 bp)
    const shortA = makeConstruct({
      topology: "circular",
      sequence: "ACGTCTGAGCTAGTCAGCTA", // 20 bp
    });
    const shortB = rotateOrigin(shortA, 7);
    const shortDiff = diffConstructs(shortA, shortB);
    expect(shortDiff.identicalSequence).toBe(true);
    expect(shortDiff.circularOffset).toBe(13);

    // Short circular construct (< 30 bp) with 1 SNP
    const shortBMut = replaceRange(shortB, 3, 4, shortB.sequence[3] === "A" ? "T" : "A");
    const shortMutDiff = diffConstructs(shortA, shortBMut);
    expect(shortMutDiff.circularOffset).toBe(13);
    expect(shortMutDiff.sequenceDiffs).toHaveLength(1);
  });

  it("normalizes single-segment vs 2-segment origin-wrapping features and compares feature/CDS sequences case-insensitively", () => {
    const seq = "ATGGCC" + "A".repeat(88) + "GGGTAA"; // 100 bp
    const cA = makeConstruct({
      topology: "circular",
      sequence: seq.toLowerCase(),
      features: [
        cdsFeature("wrap-1", "WrapGene", [{ start: 94, end: 6 }]),
      ],
    });
    const cB = makeConstruct({
      topology: "circular",
      sequence: seq.toUpperCase(),
      features: [
        cdsFeature("wrap-1", "WrapGene", [
          { start: 94, end: 100 },
          { start: 0, end: 6 },
        ]),
      ],
    });

    const diff = diffConstructs(cA, cB);
    expect(diff.identicalSequence).toBe(true);
    expect(diff.featureDiffs).toHaveLength(0);
    expect(diff.aminoAcidDiffs).toHaveLength(0);
  });

  it("separates co-occurring upstream missense and downstream in-frame indel cleanly in compareCodingFeatures", () => {
    // 14-aa protein:
    //  1   2   3   4   5   6   7   8   9  10  11  12  13  14
    // ATG GCC AAA GGT GGT GGT GGT GGT GGT TTT TTC ACC ACC TAA
    //  M   A   K   G   G   G   G   G   G   F   F   T   T   *
    const dnaA =
      "ATG" + "GCC" + "AAA" + "GGT".repeat(6) + "TTT" + "TTC" + "ACC" + "ACC" + "TAA";
    // Upstream missense at codon 3 (AAA=K -> CAA=Q) AND downstream 2-aa deletion of FF (codons 10-11)
    const dnaB =
      "ATG" + "GCC" + "CAA" + "GGT".repeat(6) + "ACC" + "ACC" + "TAA";

    const cA = makeConstruct({
      topology: "linear",
      sequence: dnaA,
      features: [cdsFeature("cds", "MyGene", [{ start: 0, end: dnaA.length }])],
    });
    const cB = makeConstruct({
      topology: "linear",
      sequence: dnaB,
      features: [cdsFeature("cds", "MyGene", [{ start: 0, end: dnaB.length }])],
    });

    const diff = diffConstructs(cA, cB);
    expect(diff.aminoAcidDiffs).toHaveLength(2);
    expect(diff.aminoAcidDiffs[0]).toMatchObject({
      featureName: "MyGene",
      residueNumber: 3,
      refAa: "K",
      altAa: "Q",
      notation: "K3Q",
      kind: "missense",
    });
    expect(diff.aminoAcidDiffs[1]).toMatchObject({
      featureName: "MyGene",
      residueNumber: 10,
      refAa: "F",
      notation: "F10del2",
      kind: "indel",
    });
  });
});

// ============================================================================
// 7. Translation & IUPAC paste hygiene (translation.ts, iupac.ts)
// ============================================================================
describe("Hardening 7: translation.ts & iupac.ts", () => {
  it("preserves RNA U on -1 strand in extractFeatureSequence for RNA constructs", () => {
    const rnaConstruct = makeConstruct({
      topology: "linear",
      moleculeType: "RNA",
      sequence: "AAACCCGGG", // no U on + strand, so RC MUST still use RNA U ("CCCGGGUUU")!
      features: [
        {
          id: "rna-rev",
          name: "AntisenseRNA",
          type: "ncRNA",
          segments: [{ start: 0, end: 9 }],
          strand: -1,
          color: "#EC4899",
        },
      ],
    });

    const extracted = extractFeatureSequence(rnaConstruct, rnaConstruct.features[0]);
    expect(extracted).toBe("CCCGGGUUU");
    expect(extracted).not.toContain("T");
  });

  it("expands unambiguous IUPAC start codons (e.g. RTG in table 11) in translateDna with convertStartCodonToM", () => {
    // RTG = {ATG, GTG}: both are start codons in bacterial table 11 -> M
    expect(translateDna("RTGGCCTAA", { table: 11, convertStartCodonToM: true })).toBe("MA*");
    // NTG = {ATG, CTG, GTG, TTG}: all 4 are start codons in table 11 -> M
    expect(translateDna("NTGGCCTAA", { table: 11, convertStartCodonToM: true })).toBe("MA*");
    // RTG in table 1: GTG is not a start codon in table 1 -> X
    expect(translateDna("RTGGCCTAA", { table: 1, convertStartCodonToM: true })).toBe("XA*");
    // YTG = {CTG, TTG}: both are start codons in table 1 -> M
    expect(translateDna("YTGGCCTAA", { table: 1, convertStartCodonToM: true })).toBe("MA*");
    // Internal RTG is NOT converted to M
    expect(translateDna("ATGRTGGCC", { table: 11, convertStartCodonToM: true })).toBe("MXA");
  });

  it("strips 5'P / 3'OH / PO4 polarity markers cleanly in cleanPastedDna without leaking H", () => {
    expect(cleanPastedDna("5'P-ATGC-3'OH").sequence).toBe("ATGC");
    expect(cleanPastedDna("5'-P-ATGC-OH-3'").sequence).toBe("ATGC");
    expect(cleanPastedDna("5'PO4-ATGC-3'-OH").sequence).toBe("ATGC");
    expect(cleanPastedDna("5'P ATGC 3'OH").sequence).toBe("ATGC");
    expect(cleanPastedDna("5'OH-ATGC-3'P").sequence).toBe("ATGC");
    expect(cleanPastedDna("5'p-atgc-3'oh").sequence).toBe("ATGC");
    // Preserves legitimate IUPAC 'H' bases adjacent to polarity markers
    expect(cleanPastedDna("5'P-HATGCH-3'OH").sequence).toBe("HATGCH");
    expect(cleanPastedDna("5'OH-HATGCH-3'OH").sequence).toBe("HATGCH");
    expect(cleanPastedDna("5'P-ATGC-3'OH").notes).toContain("Stripped 5'/3' polarity markers");
  });
});
