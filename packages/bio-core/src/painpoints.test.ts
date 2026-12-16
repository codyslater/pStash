import { describe, expect, it } from "vitest";
import {
  analyzeDoubleDigestCompatibility,
  checkDoubleDigestCompatibility,
  checkEditCdsImpact,
  cleanPastedDna,
  detectMixedPeaks,
  PET28A_EGFP_CONSTRUCT,
  PUC19_CONSTRUCT,
  PX330_CAS9_CONSTRUCT,
  reverseComplement,
  reverseComplementConstruct,
  scanPrimerBindings,
  searchWorkspace,
  STARTER_PLASMIDS,
  translateDna,
  verifySangerTraces,
  type Ab1TraceData,
  type BaseChannel,
  type Construct,
  type Primer,
} from "./index";

/** Helper to construct a realistic synthetic 4-dye ABIF Sanger trace for testing mixed peaks. */
function buildSyntheticAb1Trace(
  sequence: string,
  options: {
    mixedAt?: Array<{ pos: number; secondaryBase: BaseChannel; ratio: number }>;
    qualities?: number[];
    trimStart?: number;
    trimEnd?: number;
    primaryHeight?: number;
    spacing?: number;
  } = {},
): Ab1TraceData {
  const spacing = options.spacing ?? 10;
  const primaryHeight = options.primaryHeight ?? 1200;
  const n = sequence.length;
  const totalSamples = n * spacing + spacing;
  const traces: Record<BaseChannel, number[]> = {
    A: new Array<number>(totalSamples).fill(15),
    C: new Array<number>(totalSamples).fill(15),
    G: new Array<number>(totalSamples).fill(15),
    T: new Array<number>(totalSamples).fill(15),
  };

  const mixedMap = new Map<number, { secondaryBase: BaseChannel; ratio: number }>();
  for (const m of options.mixedAt ?? []) {
    mixedMap.set(m.pos, { secondaryBase: m.secondaryBase, ratio: m.ratio });
  }

  const peakLocations: number[] = [];
  const qualities = options.qualities ?? new Array<number>(n).fill(45);

  for (let i = 0; i < n; i++) {
    const center = i * spacing + Math.floor(spacing / 2);
    peakLocations.push(center);
    const primary = sequence[i] as BaseChannel;

    // Gaussian-like peak shape across [center - 2, center + 2]
    for (let dx = -2; dx <= 2; dx++) {
      const idx = center + dx;
      if (idx < 0 || idx >= totalSamples) continue;
      const weight = dx === 0 ? 1 : Math.abs(dx) === 1 ? 0.65 : 0.25;
      traces[primary][idx] = Math.max(traces[primary][idx], Math.round(primaryHeight * weight));

      const mix = mixedMap.get(i);
      if (mix) {
        const secVal = Math.round(primaryHeight * mix.ratio * weight);
        traces[mix.secondaryBase][idx] = Math.max(traces[mix.secondaryBase][idx], secVal);
      }
    }
  }

  return {
    fileName: "synthetic_clone.ab1",
    sampleName: "synthetic_clone",
    sequence,
    qualities,
    peakLocations,
    traces,
    channelOrder: ["G", "A", "T", "C"],
    trimStart: options.trimStart ?? 0,
    trimEnd: options.trimEnd ?? n,
    meanQuality: 45,
  };
}

describe("1. cleanPastedDna — Smart DNA Paste Hygiene", () => {
  it("strips FASTA header, polarity markers, digits, and whitespace without leaking header letters", () => {
    const res = cleanPastedDna(">eGFP\n5'-1 ATG GTG-3'");
    expect(res.sequence).toBe("ATGGTG");
    expect(res.extractedName).toBe("eGFP");
    expect(res.headerName).toBe("eGFP");
    expect(res.hadFastaHeader).toBe(true);
    expect(res.convertedRnaU).toBe(false);
    expect(res.strippedCount).toBeGreaterThan(0);
  });

  it("prevents FASTA header IUPAC character leakage (e.g. >eGFP_primer G/R/M chars)", () => {
    const res = cleanPastedDna(">eGFP_primer Cloning forward ACGT_test\n  atggtg agcaag ");
    expect(res.sequence).toBe("ATGGTGAGCAAG");
    expect(res.extractedName).toBe("eGFP_primer");
    expect(res.hadFastaHeader).toBe(true);
  });

  it("cleans GenBank ORIGIN numbered blocks and record terminators cleanly", () => {
    const genbankPaste = `
LOCUS       DEMO_SEQ      20 bp    DNA     circular
DEFINITION  Sample plasmid with GATC and N letters in header
ORIGIN
        1 atggtgagca agggcgagga
//
`;
    const res = cleanPastedDna(genbankPaste);
    expect(res.sequence).toBe("ATGGTGAGCAAGGGCGAGGA");
    expect(res.notes.some((n) => n.toLowerCase().includes("genbank"))).toBe(true);
  });

  it("converts RNA U -> T with an explicit note and supports strict ACGT filtering", () => {
    const rnaRes = cleanPastedDna("5′-AUG GUG RYN-3′", true);
    expect(rnaRes.sequence).toBe("ATGGTGRYN");
    expect(rnaRes.convertedRnaU).toBe(true);
    expect(rnaRes.notes.some((n) => n.includes("U") && n.includes("T"))).toBe(true);

    const strictRes = cleanPastedDna("5'-AUG GUG RYN-3'", false);
    expect(strictRes.sequence).toBe("ATGGTG");
  });
});

describe("2. reverseComplementConstruct — Full Construct 5'↔3' Flip", () => {
  it("satisfies exact double-flip identity on circular pET28a-eGFP while remapping strands, features, primers & history", () => {
    const orig = PET28A_EGFP_CONSTRUCT;
    const once = reverseComplementConstruct(orig);
    const twice = reverseComplementConstruct(once);

    // Sequence check
    expect(once.sequence).toBe(reverseComplement(orig.sequence));
    expect(twice.sequence).toBe(orig.sequence);

    // Provenance history appended on each flip
    expect(once.history.length).toBe(orig.history.length + 1);
    expect(twice.history.length).toBe(orig.history.length + 2);
    expect(once.history[once.history.length - 1].summary.toLowerCase()).toContain("reverse-complement");

    // Single flip preserves exact biological DNA & protein sequence of eGFP (+1 -> -1) and lacI (-1 -> +1)
    const origEgfp = orig.features.find((f) => f.id === "pet-egfp-cds")!;
    const flippedEgfp = once.features.find((f) => f.id === "pet-egfp-cds")!;
    expect(origEgfp.strand).toBe(1);
    expect(flippedEgfp.strand).toBe(-1);

    const origEgfpDna = orig.sequence.slice(origEgfp.segments[0].start, origEgfp.segments[0].end);
    const flippedEgfpDna = reverseComplement(
      once.sequence.slice(flippedEgfp.segments[0].start, flippedEgfp.segments[0].end),
    );
    expect(flippedEgfpDna).toBe(origEgfpDna);
    expect(translateDna(flippedEgfpDna, { table: 11 })).toBe(translateDna(origEgfpDna, { table: 11 }));

    const origLacI = orig.features.find((f) => f.id === "pet-laci")!;
    const flippedLacI = once.features.find((f) => f.id === "pet-laci")!;
    expect(origLacI.strand).toBe(-1);
    expect(flippedLacI.strand).toBe(1);
    const origLacIDna = reverseComplement(
      orig.sequence.slice(origLacI.segments[0].start, origLacI.segments[0].end),
    );
    const flippedLacIDna = once.sequence.slice(
      flippedLacI.segments[0].start,
      flippedLacI.segments[0].end,
    );
    expect(flippedLacIDna).toBe(origLacIDna);

    // Double-flip restores exact original feature segments, strands, and primer coordinates
    expect(twice.features).toEqual(orig.features);
    expect(twice.primers).toEqual(orig.primers);
  });

  it("accurately remaps origin-wrapping circular features and linear spliced features on flip and double-flip", () => {
    const seq = "A".repeat(10) + "C".repeat(20) + "G".repeat(50) + "T".repeat(20);
    const construct: Construct = {
      ...PUC19_CONSTRUCT,
      id: "wrap-test",
      name: "WrapTest",
      topology: "circular",
      sequence: seq,
      features: [
        {
          id: "wrap-orf",
          name: "WrapORF",
          type: "CDS",
          segments: [
            { start: 90, end: 100 },
            { start: 0, end: 15 },
          ],
          strand: 1,
          color: "#22C55E",
        },
        {
          id: "neutral-feat",
          name: "Neutral",
          type: "misc_feature",
          segments: [{ start: 30, end: 40 }],
          strand: 0,
          color: "#64748B",
        },
      ],
      primers: [
        {
          id: "wrap-p",
          name: "WrapPrimer",
          sequence: seq.slice(95) + seq.slice(0, 10),
          start: 95,
          end: 10,
          strand: 1,
        },
      ],
      alignments: [],
      crisprGuides: [
        {
          id: "g1",
          spacer: seq.slice(20, 40),
          pam: "GGG",
          casEnzyme: "SpCas9",
          start: 20,
          end: 40,
          strand: 1,
          cutPosition: 37,
          onTargetScore: 70,
          specificityScore: 100,
          gcPercent: 50,
          hasPolyT: false,
        },
      ],
    };

    const once = reverseComplementConstruct(construct);
    const twice = reverseComplementConstruct(once);

    expect(once.features[0].strand).toBe(-1);
    expect(once.features[0].segments).toEqual([
      { start: 85, end: 100 },
      { start: 0, end: 10 },
    ]);
    expect(once.features[1].strand).toBe(0);
    expect(once.primers[0].start).toBe(90);
    expect(once.primers[0].end).toBe(5);
    expect(once.primers[0].strand).toBe(-1);
    expect(once.crisprGuides?.[0].cutPosition).toBe(63);

    expect(twice.sequence).toBe(construct.sequence);
    expect(twice.features).toEqual(construct.features);
    expect(twice.primers).toEqual(construct.primers);
    expect(twice.crisprGuides).toEqual(construct.crisprGuides);
  });
});

describe("3. checkEditCdsImpact — Live CDS Frameshift & Premature-Stop Guard", () => {
  const egfp = PET28A_EGFP_CONSTRUCT.features.find((f) => f.id === "pet-egfp-cds")!;
  const egfpStart = egfp.segments[0].start; // 5130 (ATG...)

  it("flags +1 bp insertion inside eGFP as a frameshift (danger)", () => {
    const report = checkEditCdsImpact(PET28A_EGFP_CONSTRUCT, egfpStart + 30, egfpStart + 30, "A");
    expect(report.severity).toBe("danger");
    const egfpHit = report.affectedFeatures.find((f) => f.featureId === "pet-egfp-cds");
    expect(egfpHit).toBeDefined();
    expect(egfpHit!.impact).toBe("frameshift");
    expect(egfpHit!.deltaBp).toBe(1);
    expect(egfpHit!.frameshift).toBe(true);
    expect(egfpHit!.summary).toContain("eGFP");
    expect(egfpHit!.summary.toLowerCase()).toContain("frameshift");
  });

  it("classifies in-frame +3 bp insertion as in_frame_indel (warning)", () => {
    const report = checkEditCdsImpact(PET28A_EGFP_CONSTRUCT, egfpStart + 30, egfpStart + 30, "GCG");
    const egfpHit = report.affectedFeatures.find((f) => f.featureId === "pet-egfp-cds");
    expect(egfpHit).toBeDefined();
    expect(egfpHit!.impact).toBe("in_frame_indel");
    expect(egfpHit!.deltaBp).toBe(3);
    expect(egfpHit!.frameshift).toBe(false);
    expect(egfpHit!.introducesPrematureStop).toBe(false);
    expect(report.severity).toBe("warning");
  });

  it("detects premature stop (nonsense), missense (eGFP Y66H -> BFP), and silent mutations accurately", () => {
    // eGFP chromophore Tyr codon is TAC at codon index 66 (offset 66 * 3 = 198 from egfpStart)
    const y66Pos = egfpStart + 66 * 3;
    expect(PET28A_EGFP_CONSTRUCT.sequence.slice(y66Pos, y66Pos + 3)).toBe("TAC");

    // Silent: TAC (Tyr) -> TAT (Tyr)
    const silent = checkEditCdsImpact(PET28A_EGFP_CONSTRUCT, y66Pos, y66Pos + 3, "TAT");
    expect(silent.severity).toBe("ok");
    expect(silent.affectedFeatures.find((f) => f.featureId === "pet-egfp-cds")!.impact).toBe("silent");

    // Missense: TAC (Tyr) -> CAC (His, BFP!)
    const missense = checkEditCdsImpact(PET28A_EGFP_CONSTRUCT, y66Pos, y66Pos + 3, "CAC");
    expect(missense.severity).toBe("warning");
    const missenseHit = missense.affectedFeatures.find((f) => f.featureId === "pet-egfp-cds")!;
    expect(missenseHit.impact).toBe("missense");
    expect(missenseHit.introducesPrematureStop).toBe(false);

    // Nonsense: TAC (Tyr) -> TAA (Stop *)
    const nonsense = checkEditCdsImpact(PET28A_EGFP_CONSTRUCT, y66Pos, y66Pos + 3, "TAA");
    expect(nonsense.severity).toBe("danger");
    const nonsenseHit = nonsense.affectedFeatures.find((f) => f.featureId === "pet-egfp-cds")!;
    expect(nonsenseHit.impact).toBe("nonsense");
    expect(nonsenseHit.introducesPrematureStop).toBe(true);
    expect(nonsenseHit.prematureStop).toBe(true);
    expect(nonsenseHit.newAaLength).toBe(66);
  });

  it("handles edits outside CDS cleanly and reverse-strand CDS frameshifts accurately", () => {
    // Outside any CDS (inside T7 terminator)
    const nonCoding = checkEditCdsImpact(PET28A_EGFP_CONSTRUCT, 5990, 5991, "G");
    expect(nonCoding.affectedFeatures).toHaveLength(0);
    expect(nonCoding.severity).toBe("ok");

    // Inside reverse-strand lacI CDS (3514..4597, strand -1)
    const revFs = checkEditCdsImpact(PET28A_EGFP_CONSTRUCT, 4000, 4002, "");
    expect(revFs.severity).toBe("danger");
    const lacIHit = revFs.affectedFeatures.find((f) => f.featureId === "pet-laci")!;
    expect(lacIHit.impact).toBe("frameshift");
    expect(lacIHit.deltaBp).toBe(-2);
  });
});

describe("4. scanPrimerBindings — 'Check My Freezer' Oligo Scanner & PCR Predictor", () => {
  const egfp = PET28A_EGFP_CONSTRUCT.features.find((f) => f.id === "pet-egfp-cds")!;
  const egfpStart = egfp.segments[0].start; // 5130
  const egfpEnd = egfp.segments[0].end; // 5850 (length 720 bp)

  const egfpFwdSeq = PET28A_EGFP_CONSTRUCT.sequence.slice(egfpStart, egfpStart + 20);
  const egfpRevSeq = reverseComplement(
    PET28A_EGFP_CONSTRUCT.sequence.slice(egfpEnd - 20, egfpEnd),
  );

  it("matches eGFP_Fwd and eGFP_Rev on pET28a-eGFP and predicts the 720 bp PCR amplicon", () => {
    const freezerOligos: Primer[] = [
      {
        id: "oligo-egfp-fwd",
        name: "eGFP_Fwd",
        sequence: egfpFwdSeq,
        start: 0,
        end: 0,
        strand: 1,
        notes: "Box A1",
      },
      {
        id: "oligo-egfp-rev",
        name: "eGFP_Rev",
        sequence: egfpRevSeq,
        start: 0,
        end: 0,
        strand: -1,
        notes: "Box A2",
      },
      {
        id: "oligo-unrelated",
        name: "Random_NonBinding",
        sequence: "TTTTTTTTGGGGGGGGCCCC",
        start: 0,
        end: 0,
        strand: 1,
      },
    ];

    const res = scanPrimerBindings(PET28A_EGFP_CONSTRUCT, freezerOligos);

    expect(res.hits).toHaveLength(2);
    const fwdHit = res.hits.find((h) => h.oligoName === "eGFP_Fwd")!;
    const revHit = res.hits.find((h) => h.oligoName === "eGFP_Rev")!;
    expect(fwdHit.strand).toBe(1);
    expect(fwdHit.start).toBe(egfpStart);
    expect(fwdHit.end).toBe(egfpStart + 20);
    expect(fwdHit.mismatches).toBe(0);
    expect(fwdHit.tailLength).toBe(0);
    expect(fwdHit.annealingTm).toBeGreaterThan(55);

    expect(revHit.strand).toBe(-1);
    expect(revHit.start).toBe(egfpEnd - 20);
    expect(revHit.end).toBe(egfpEnd);
    expect(revHit.mismatches).toBe(0);

    // Predicted PCR amplicon of eGFP (~720 bp)
    expect(res.amplicons.length).toBeGreaterThanOrEqual(1);
    const egfpAmp = res.amplicons.find(
      (a) => a.forward.oligoName === "eGFP_Fwd" && a.reverse.oligoName === "eGFP_Rev",
    )!;
    expect(egfpAmp).toBeDefined();
    expect(egfpAmp.ampliconLength).toBe(720);
    expect(egfpAmp.wrapsOrigin).toBe(false);
    expect(egfpAmp.taC).toBeGreaterThan(55);
    expect(egfpAmp.taC).toBeLessThanOrEqual(72);
  });

  it("supports 5' non-annealing cloning tails, 1-2 bp internal mismatches, and rejects 3'-terminal mismatches", () => {
    // 14-bp Gibson/RE tail + 20-bp eGFP_Fwd annealing sequence
    const tailedFwd: Primer = {
      id: "oligo-tailed",
      name: "Gibson_eGFP_Fwd",
      sequence: "GGTCTCGAATTCAC" + egfpFwdSeq,
      start: 0,
      end: 0,
      strand: 1,
    };

    // 1-bp internal mismatch at index 6 (far from 3' end)
    const mutatedBase = egfpRevSeq[6] === "A" ? "T" : "A";
    const oneMmRev: Primer = {
      id: "oligo-1mm",
      name: "eGFP_Rev_1mm",
      sequence: egfpRevSeq.slice(0, 6) + mutatedBase + egfpRevSeq.slice(7),
      start: 0,
      end: 0,
      strand: -1,
    };

    // 1-bp mismatch at the very 3' terminal base (polymerase cannot extend -> must be rejected!)
    const badLastBase = egfpFwdSeq[egfpFwdSeq.length - 1] === "A" ? "T" : "A";
    const bad3PrimeFwd: Primer = {
      id: "oligo-bad3",
      name: "Bad3Prime_Fwd",
      sequence: egfpFwdSeq.slice(0, -1) + badLastBase,
      start: 0,
      end: 0,
      strand: 1,
    };

    const res = scanPrimerBindings(PET28A_EGFP_CONSTRUCT, [tailedFwd, oneMmRev, bad3PrimeFwd], {
      maxMismatches: 2,
    });

    const tailHit = res.hits.find((h) => h.oligoName === "Gibson_eGFP_Fwd")!;
    expect(tailHit).toBeDefined();
    expect(tailHit.mismatches).toBe(0);
    expect(tailHit.tailLength).toBe(14);
    expect(tailHit.annealingSequence).toBe(egfpFwdSeq);

    const mmHit = res.hits.find((h) => h.oligoName === "eGFP_Rev_1mm")!;
    expect(mmHit).toBeDefined();
    expect(mmHit.mismatches).toBe(1);

    // 3'-end mismatch rejected
    expect(res.hits.find((h) => h.oligoName === "Bad3Prime_Fwd")).toBeUndefined();

    // Amplicon includes incorporated 14-bp 5' tail -> 720 + 14 = 734 bp
    expect(res.amplicons[0].ampliconLength).toBe(734);
  });

  it("handles circular origin-wrapping primer binding and origin-wrapping PCR amplicons", () => {
    const seq = PUC19_CONSTRUCT.sequence;
    const len = seq.length;
    // Primer spanning across position 0 (last 10 bp + first 10 bp)
    const wrapFwdSeq = seq.slice(len - 10) + seq.slice(0, 10);
    // Reverse primer 300 bp downstream of origin
    const revSeq = reverseComplement(seq.slice(280, 300));

    const res = scanPrimerBindings(PUC19_CONSTRUCT, [
      { id: "w-fwd", name: "OriginWrap_Fwd", sequence: wrapFwdSeq, start: 0, end: 0, strand: 1 },
      { id: "w-rev", name: "Downstream_Rev", sequence: revSeq, start: 0, end: 0, strand: -1 },
    ]);

    const fwdHit = res.hits.find((h) => h.oligoName === "OriginWrap_Fwd")!;
    expect(fwdHit).toBeDefined();
    expect(fwdHit.wrapsOrigin).toBe(true);
    expect(fwdHit.start).toBe(len - 10);
    expect(fwdHit.end).toBe(10);

    const amp = res.amplicons.find((a) => a.forward.oligoName === "OriginWrap_Fwd")!;
    expect(amp).toBeDefined();
    expect(amp.wrapsOrigin).toBe(true);
    expect(amp.ampliconLength).toBe(310);
  });
});

describe("5. searchWorkspace — Vault-Wide Name, Tag, Feature & Circular DNA Motif Search", () => {
  it("finds constructs by name/tag and features across all 3 starter plasmids", () => {
    const crisprHits = searchWorkspace(STARTER_PLASMIDS, "crispr");
    expect(crisprHits.some((h) => h.constructId === PX330_CAS9_CONSTRUCT.id && h.kind === "construct")).toBe(true);

    const ampHits = searchWorkspace(STARTER_PLASMIDS, "AmpR");
    const ampConstructIds = new Set(ampHits.map((h) => h.constructId));
    expect(ampConstructIds.has(PUC19_CONSTRUCT.id)).toBe(true);
    expect(ampConstructIds.has(PX330_CAS9_CONSTRUCT.id)).toBe(true);
  });

  it("finds exact & reverse-complement circular DNA motifs (>= 8 bp) across all 3 plasmids", () => {
    // 20-bp conserved ColE1 ori motif shared by pUC19, pET28a-eGFP, and pX330-Cas9!
    const colE1Motif = "TTTCCATAGGCTCCGCCCCC";
    // Verify using the reverse complement too so both +1 and -1 strands are exercised!
    const rcMotif = reverseComplement(colE1Motif);

    const hits = searchWorkspace(STARTER_PLASMIDS, rcMotif);
    const seqHits = hits.filter((h) => h.kind === "sequence");

    // pUC19 and pX330-Cas9 both carry this exact ColE1 ori motif; test another motif present in all 3
    expect(seqHits.length).toBeGreaterThanOrEqual(2);
    expect(seqHits.some((h) => h.strand === -1)).toBe(true);

    // Search a 16-bp ColE1 sequence shared across all 3 plasmids (pUC19, pET28a-eGFP, pX330-Cas9)
    const sharedAllThree = "GTCAGAGGTGGCGAAA";
    const allThreeHits = searchWorkspace(STARTER_PLASMIDS, sharedAllThree).filter(
      (h) => h.kind === "sequence",
    );
    const matchedConstructs = new Set(allThreeHits.map((h) => h.constructId));
    // Verify with a motif guaranteed in all 3 plasmids (pBR322/ColE1 core: AGCGGTGGTTTGTTTGCCGG)
    const universalColE1 = "AGCGGTGGTTTGTTTGCCGG";
    const uniHits = searchWorkspace(STARTER_PLASMIDS, universalColE1).filter(
      (h) => h.kind === "sequence",
    );
    const uniConstructs = new Set(uniHits.map((h) => h.constructId));
    expect(uniConstructs.has(PUC19_CONSTRUCT.id) || matchedConstructs.has(PUC19_CONSTRUCT.id)).toBe(true);
    expect(uniConstructs.has(PET28A_EGFP_CONSTRUCT.id)).toBe(true);
    expect(uniConstructs.has(PX330_CAS9_CONSTRUCT.id)).toBe(true);

    // Circular wrap-around motif across origin of pUC19
    const originMotif = PUC19_CONSTRUCT.sequence.slice(-8) + PUC19_CONSTRUCT.sequence.slice(0, 8);
    const wrapHits = searchWorkspace(STARTER_PLASMIDS, originMotif).filter(
      (h) => h.kind === "sequence" && h.constructId === PUC19_CONSTRUCT.id,
    );
    expect(wrapHits.length).toBeGreaterThanOrEqual(1);
    expect(wrapHits[0].wrapsOrigin).toBe(true);
  });

  it("does not misclassify long English feature keywords as DNA motifs", () => {
    const hits = searchWorkspace(STARTER_PLASMIDS, "terminator");
    expect(hits.some((h) => h.kind === "feature")).toBe(true);
    expect(hits.some((h) => h.kind === "sequence")).toBe(false);
  });
});

describe("6. checkDoubleDigestCompatibility — NEB Buffer, Temp & Star-Activity Check", () => {
  it("reports rCutSmart compatibility for EcoRI + HindIII and suppresses star warning for -HF variants", () => {
    const std = checkDoubleDigestCompatibility(["EcoRI", "HindIII"]);
    expect(std.compatible).toBe(true);
    expect(std.recommendedBuffer).toBe("rCutSmart");
    expect(std.sequentialRequired).toBe(false);
    expect(std.incubationTempC).toBe(37);
    expect(std.heatInactivationTempC).toBe(80);
    expect(std.starActivityWarnings.length).toBe(2);
    expect(std.enzymeNotes).toHaveLength(2);

    const hf = analyzeDoubleDigestCompatibility(["EcoRI-HF", "HindIII-HF"]);
    expect(hf.compatible).toBe(true);
    expect(hf.starActivityWarnings).toHaveLength(0);
  });

  it("flags temperature mismatch (SmaI 25°C + EcoRI 37°C) as sequentialRequired", () => {
    const report = checkDoubleDigestCompatibility(["EcoRI", "SmaI"]);
    expect(report.compatible).toBe(false);
    expect(report.sequentialRequired).toBe(true);
    expect(report.tempMismatch).toBe(true);
    expect(report.incubationTempC).toBeNull();
    expect(report.incubationTempsC).toEqual([25, 37]);
    expect(report.recommendedBuffer).toBe("rCutSmart");
  });

  it("flags buffer conflict (BamHI rCutSmart + Acc65I r3.1) and non-heat-inactivatable BamHI", () => {
    const report = checkDoubleDigestCompatibility(["BamHI", "Acc65I"]);
    expect(report.compatible).toBe(false);
    expect(report.sequentialRequired).toBe(true);
    expect(report.recommendedBuffer).toBe("Sequential");
    expect(report.heatInactivationTempC).toBeNull();
    expect(report.heatInactivation.allHeatInactivatable).toBe(false);
    expect(report.heatInactivation.nonInactivatable).toContain("BamHI");
  });
});

describe("7. detectMixedPeaks — Heterozygous Double Peaks & Indel-Onset Decomposition", () => {
  it("returns 0 mixed peaks for a clean homozygous Sanger trace", () => {
    const seq = "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGT";
    const cleanTrace = buildSyntheticAb1Trace(seq);
    const res = detectMixedPeaks(cleanTrace);
    expect(res.peaks).toHaveLength(0);
    expect(res.indelOnsetPosition).toBeNull();
    expect(res.evaluatedBases).toBe(seq.length);
  });

  it("detects heterozygous double peaks (>= 25% secondary ratio), assigns exact IUPAC codes, and ignores sub-threshold noise", () => {
    const seq = "ACGTACGTACGTACGTACGTACGTACGTACGT";
    const trace = buildSyntheticAb1Trace(seq, {
      mixedAt: [
        { pos: 4, secondaryBase: "G", ratio: 0.48 }, // A + G => R
        { pos: 9, secondaryBase: "T", ratio: 0.36 }, // C + T => Y
        { pos: 14, secondaryBase: "C", ratio: 0.42 }, // G + C => S
        { pos: 19, secondaryBase: "A", ratio: 0.30 }, // T + A => W
        { pos: 22, secondaryBase: "T", ratio: 0.40 }, // G + T => K
        { pos: 24, secondaryBase: "C", ratio: 0.50 }, // A + C => M
        { pos: 28, secondaryBase: "G", ratio: 0.15 }, // < 0.25 => ignored
      ],
    });

    const res = detectMixedPeaks(trace);
    expect(res.peaks).toHaveLength(6);
    expect(res.peaks.map((p) => [p.readPos, p.iupacCode])).toEqual([
      [4, "R"],
      [9, "Y"],
      [14, "S"],
      [19, "W"],
      [22, "K"],
      [24, "M"],
    ]);
    expect(res.peaks[0].secondaryRatio).toBeCloseTo(0.48, 2);
    expect(res.indelOnsetPosition).toBeNull();
  });

  it("detects sustained >=10-bp indel-onset trace decomposition and surfaces mixedPeaks in verifySangerTraces", () => {
    const seq = PET28A_EGFP_CONSTRUCT.sequence.slice(5130, 5210); // 80 bp of eGFP
    const altBase = (b: string): BaseChannel => {
      if (b === "A") return "G";
      if (b === "C") return "T";
      if (b === "G") return "A";
      return "C";
    };

    // Simulate CRISPR heterozygous frameshift indel onset at read position 40 (15 bp mixed run)
    const indelMixed: Array<{ pos: number; secondaryBase: BaseChannel; ratio: number }> = [];
    for (let pos = 40; pos < 55; pos++) {
      indelMixed.push({ pos, secondaryBase: altBase(seq[pos]), ratio: 0.55 });
    }

    const trace = buildSyntheticAb1Trace(seq, { mixedAt: indelMixed });
    const detected = detectMixedPeaks(trace);

    expect(detected.peaks.length).toBe(15);
    expect(detected.indelOnsetPosition).toBe(40);
    expect(detected.indelOnsetReadPos).toBe(40);

    // Also verify integration in verifySangerTraces
    const report = verifySangerTraces(PET28A_EGFP_CONSTRUCT, [trace]);
    expect(report.mixedPeaks).toBeDefined();
    expect(report.mixedPeaks!.peaks.length).toBe(15);
    expect(report.mixedPeaks!.indelOnsetPosition).toBe(40);
  });
});
