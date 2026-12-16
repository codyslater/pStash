import { describe, expect, it } from "vitest";
import {
  PET28A_EGFP_CONSTRUCT,
  PUC19_CONSTRUCT,
  PX330_CAS9_CONSTRUCT,
} from "../fixtures/starter-plasmids";
import {
  analyzeProtein,
  baseComposition,
  complement,
  deleteRange,
  extractFeatureSequence,
  findOrfs,
  gcContent,
  insertSequence,
  isPalindromicIupac,
  isValidDna,
  isValidRna,
  iupacMatches,
  iupacToRegex,
  normalizeSequence,
  proteinChargeAtPh,
  replaceRange,
  reverseComplement,
  rotateOrigin,
  searchMotif,
  sliceCircular,
  translateCodon,
  translateDna,
  translateFeature,
  translateSixFrames,
} from "./index";

describe("sequence/iupac", () => {
  it("handles full IUPAC complement and reverseComplement for DNA and RNA", () => {
    expect(complement("ACGTRYSWKMBDHVN")).toBe("TGCAYRSWMKVHDBN");
    expect(reverseComplement("ACGTRYSWKMBDHVN")).toBe("NBDHVKMWSRYACGT");
    expect(reverseComplement("acgt")).toBe("acgt");
    expect(reverseComplement("GAATTC")).toBe("GAATTC");
    expect(isPalindromicIupac("GAATTC")).toBe(true);
    expect(isPalindromicIupac("CCWGG")).toBe(true);
    expect(isPalindromicIupac("GGTCTC")).toBe(false);

    // RNA auto-detection and explicit RNA mode
    expect(complement("AUGC")).toBe("UACG");
    expect(reverseComplement("AUGC")).toBe("GCAU");
    expect(complement("ACG", true)).toBe("UGC");
    expect(reverseComplement("ACGU", true)).toBe("ACGU");
  });

  it("converts IUPAC patterns to RegExp and checks base/motif matching", () => {
    const dcmRegex = iupacToRegex("CCWGG", { wholeSequence: true });
    expect(dcmRegex.test("CCAGG")).toBe(true);
    expect(dcmRegex.test("CCTGG")).toBe(true);
    expect(dcmRegex.test("CCCGG")).toBe(false);

    expect(iupacMatches("GRCGYC", "GACGTC")).toBe(true);
    expect(iupacMatches("GRCGYC", "GGCGCC")).toBe(true);
    expect(iupacMatches("GRCGYC", "GTCGAC")).toBe(false);
  });

  it("normalizes sequences and computes GC content and base composition", () => {
    expect(normalizeSequence("  10 atgc ugn 20\n")).toBe("ATGCTGN");
    expect(normalizeSequence("ATGCT", "RNA")).toBe("AUGCU");
    expect(normalizeSequence("mvskg*", "protein")).toBe("MVSKG*");
    expect(isValidDna("ACGTN")).toBe(true);
    expect(isValidDna("ACGTN", false)).toBe(false);
    expect(isValidRna("ACGUN")).toBe(true);

    expect(gcContent("GGCC")).toBe(100);
    expect(gcContent("AATT")).toBe(0);
    expect(gcContent("ACGT")).toBe(50);
    expect(gcContent("SSWW")).toBe(50);

    const comp = baseComposition(PUC19_CONSTRUCT.sequence);
    expect(comp.length).toBe(2686);
    expect(comp.counts.A + comp.counts.C + comp.counts.G + comp.counts.T).toBe(2686);
    expect(comp.gcPercent).toBeGreaterThan(50);
    expect(comp.gcPercent).toBeLessThan(52);
    expect(comp.gcPercent + comp.atPercent).toBeCloseTo(100, 6);
  });
});

describe("sequence/operations", () => {
  it("slices linear and circular sequences including wrap-around intervals", () => {
    expect(sliceCircular("ABCDEFGH", 2, 5, "linear")).toBe("CDE");
    expect(sliceCircular("ABCDEFGH", 5, 2, "linear")).toBe("");
    expect(sliceCircular("ABCDEFGH", 6, 2, "circular")).toBe("GHAB");
    expect(sliceCircular("ABCDEFGH", 6, 10, "circular")).toBe("GHAB");
    expect(sliceCircular("ABCDEFGH", -2, 2, "circular")).toBe("GHAB");
    expect(sliceCircular("ABCDEFGH", 0, 8, "circular")).toBe("ABCDEFGH");
  });

  it("inserts, deletes, and replaces ranges while updating features and primers accurately", () => {
    // Insert 10 bp before EcoRI (395) in pUC19
    const inserted = insertSequence(PUC19_CONSTRUCT, 100, "ACGTACGTAC");
    expect(inserted.sequence.length).toBe(2696);
    const mcs = inserted.features.find((f) => f.name === "MCS")!;
    expect(mcs.segments[0]).toEqual({ start: 405, end: 462 });
    const m13Fwd = inserted.primers.find((p) => p.name.includes("Forward"))!;
    expect(m13Fwd.start).toBe(388);
    expect(m13Fwd.end).toBe(405);
    expect(inserted.sequence.slice(m13Fwd.start, m13Fwd.end)).toBe(m13Fwd.sequence);

    // Delete back those 10 bp
    const restored = deleteRange(inserted, 100, 110);
    expect(restored.sequence).toBe(PUC19_CONSTRUCT.sequence);
    expect(restored.features.find((f) => f.name === "MCS")!.segments[0]).toEqual({
      start: 395,
      end: 452,
    });

    // Site-directed mutagenesis via replaceRange inside eGFP preserves eGFP feature
    const egfpFeat = PET28A_EGFP_CONSTRUCT.features.find((f) => f.name === "eGFP")!;
    const y66Pos = egfpFeat.segments[0].start + 66 * 3;
    expect(PET28A_EGFP_CONSTRUCT.sequence.slice(y66Pos, y66Pos + 3)).toBe("TAC");
    const bfpConstruct = replaceRange(PET28A_EGFP_CONSTRUCT, y66Pos, y66Pos + 3, "CAC");
    expect(bfpConstruct.sequence.length).toBe(PET28A_EGFP_CONSTRUCT.sequence.length);
    const bfpFeat = bfpConstruct.features.find((f) => f.name === "eGFP")!;
    const bfpProt = translateFeature(bfpConstruct, bfpFeat);
    expect(bfpProt.slice(65, 70)).toBe("THGVQ");
  });

  it("rotates circular construct origin and preserves all features, primers, and wrap-around segments", () => {
    // Rotate pUC19 so origin is right inside AmpR (pos 2000) -> AmpR splits across origin!
    const rotated = rotateOrigin(PUC19_CONSTRUCT, 2000);
    expect(rotated.sequence.length).toBe(2686);

    const origAmpR = PUC19_CONSTRUCT.features.find((f) => f.name === "AmpR")!;
    const rotAmpR = rotated.features.find((f) => f.name === "AmpR")!;
    expect(rotAmpR.segments).toHaveLength(2);
    expect(extractFeatureSequence(rotated, rotAmpR)).toBe(
      extractFeatureSequence(PUC19_CONSTRUCT, origAmpR),
    );
    expect(translateFeature(rotated, rotAmpR)).toBe(translateFeature(PUC19_CONSTRUCT, origAmpR));

    // Verify all features and primers preserve exact DNA sequences after rotation
    for (const f of PUC19_CONSTRUCT.features) {
      const rf = rotated.features.find((x) => x.id === f.id)!;
      expect(extractFeatureSequence(rotated, rf)).toBe(extractFeatureSequence(PUC19_CONSTRUCT, f));
    }
    for (const p of PUC19_CONSTRUCT.primers) {
      const rp = rotated.primers.find((x) => x.id === p.id)!;
      const sliced = sliceCircular(rotated.sequence, rp.start, rp.end, "circular");
      const oriented = rp.strand === 1 ? sliced : reverseComplement(sliced);
      expect(oriented).toBe(p.sequence);
    }

    // Rotate back to original origin (shift by 2686 - 2000 = 686) -> AmpR merges back to 1 segment!
    const roundTrip = rotateOrigin(rotated, 686);
    expect(roundTrip.sequence).toBe(PUC19_CONSTRUCT.sequence);
    const rtAmpR = roundTrip.features.find((f) => f.name === "AmpR")!;
    expect(rtAmpR.segments).toEqual(origAmpR.segments);
  });

  it("searches IUPAC motifs, regexes, circular wrap-around motifs, and 6-frame protein motifs", () => {
    // Unique EcoRI and reverse-strand BsaI on pUC19
    const ecoHits = searchMotif(PUC19_CONSTRUCT, "GAATTC");
    expect(ecoHits).toHaveLength(1);
    expect(ecoHits[0].start).toBe(395);

    const bsaHits = searchMotif(PUC19_CONSTRUCT, "GGTCTC");
    expect(bsaHits).toHaveLength(1);
    expect(bsaHits[0].start).toBe(1765);
    expect(bsaHits[0].strand).toBe(-1);

    // Circular wrap-around motif: "TCAAAAAAAAAAAA" + "GAAT" -> GAAT + TC = GAATTC (14..2)
    const wrapSeq = "TCAAAAAAAAAAAAGAAT";
    const wrapHits = searchMotif(wrapSeq, "GAATTC", { topology: "circular" });
    expect(wrapHits).toHaveLength(1);
    expect(wrapHits[0].start).toBe(14);
    expect(wrapHits[0].end).toBe(2);
    expect(wrapHits[0].wrapsOrigin).toBe(true);

    // Regex search
    const regexHits = searchMotif("AAAGATCCCGGGATAAA", "GATC+", {
      mode: "regex",
      strand: 1,
    });
    expect(regexHits).toHaveLength(1);
    expect(regexHits[0].matchedSequence).toBe("GATCCC");

    // 6-frame protein translation search on pUC19 (AmpR on minus strand) and pET28a-eGFP (+ strand)
    const amprHits = searchMotif(PUC19_CONSTRUCT, "MSIQHFRV", { mode: "protein" });
    expect(amprHits).toHaveLength(1);
    expect(amprHits[0].strand).toBe(-1);

    const egfpHits = searchMotif(PET28A_EGFP_CONSTRUCT, "TYGVQCFSRY", { mode: "protein" });
    expect(egfpHits).toHaveLength(1);
    expect(egfpHits[0].strand).toBe(1);

    // Circular wrap-around protein search
    const rotatedEgfp = rotateOrigin(PET28A_EGFP_CONSTRUCT, egfpHits[0].start + 12);
    const wrappedProtHits = searchMotif(rotatedEgfp, "TYGVQCFSRY", { mode: "protein" });
    expect(wrappedProtHits).toHaveLength(1);
    expect(wrappedProtHits[0].wrapsOrigin).toBe(true);
  });
});

describe("sequence/translation", () => {
  it("translates standard, bacterial, mitochondrial, and degenerate codons", () => {
    expect(translateDna("ATGGCCATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG")).toBe("MAIVMGR*KGAR*");
    expect(translateDna("ATGGCCATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG", { stopAtFirstStop: true })).toBe(
      "MAIVMGR*",
    );
    expect(
      translateDna("ATGGCCATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG", {
        stopAtFirstStop: true,
        includeStopSymbol: false,
      }),
    ).toBe("MAIVMGR");

    // Vertebrate mitochondrial code (table 2): TGA=W, ATA=M, AGA=*
    expect(translateDna("ATGATATGATAGAGA", { table: 2 })).toBe("MMW**");
    // Bacterial start codon conversion (table 11): GTG at pos 0 -> M
    expect(translateDna("GTGGCCTAA", { table: 11, convertStartCodonToM: true })).toBe("MA*");

    // Degenerate codons that resolve unambiguously
    expect(translateCodon("GGN")).toBe("G");
    expect(translateCodon("TTY")).toBe("F");
    expect(translateCodon("NNN")).toBe("X");
  });

  it("translates all 6 reading frames and multi-segment spliced features", () => {
    const six = translateSixFrames("ATGAAAGGGCCCTAA");
    expect(six.frames).toHaveLength(6);
    expect(six.byFrame[1]).toBe("MKGP*");
    expect(six.byFrame[-1]).toBe("LGPFH");

    // Multi-segment spliced CDS (two exons skipping an intron)
    const splicedConstruct = {
      topology: "linear" as const,
      sequence: "ATGGCCTTTTTTTTGAACGTAA", // Exon1: ATGGCC (0..6), Intron: TTTTTTTT (6..14), Exon2: GAACGTAA -> wait: GAA CGT TAA (9 bp)
    };
    splicedConstruct.sequence = "ATGGCCTTTTTTTTGAACGTTAA";
    const splicedProt = translateFeature(splicedConstruct, {
      id: "spliced",
      name: "SplicedGene",
      type: "CDS",
      segments: [
        { start: 0, end: 6 },
        { start: 14, end: 23 },
      ],
      strand: 1,
      color: "#6366F1",
    });
    expect(splicedProt).toBe("MAER*");
  });
});

describe("sequence/orfs", () => {
  it("finds 6-frame ORFs including circular origin-wrapping ORFs and alternative start codons", () => {
    // pUC19 AmpR (286 aa) on minus strand
    const pucOrfs = findOrfs(PUC19_CONSTRUCT, { minAaLength: 100 });
    const amprOrf = pucOrfs.find((o) => o.proteinSequence.startsWith("MSIQHFRV"));
    expect(amprOrf).toBeDefined();
    expect(amprOrf!.strand).toBe(-1);
    expect(amprOrf!.lengthAa).toBe(286);

    // Rotate pUC19 origin directly into the middle of AmpR and verify circular wrap-around ORF detection!
    const rotated = rotateOrigin(PUC19_CONSTRUCT, 2000);
    const wrappedOrfs = findOrfs(rotated, { minAaLength: 100 });
    const wrappedAmpR = wrappedOrfs.find((o) => o.proteinSequence.startsWith("MSIQHFRV"));
    expect(wrappedAmpR).toBeDefined();
    expect(wrappedAmpR!.wrapsOrigin).toBe(true);
    expect(wrappedAmpR!.lengthAa).toBe(286);
    expect(wrappedAmpR!.strand).toBe(-1);

    // Forward origin-wrapping ORF
    const egfpFeat = PET28A_EGFP_CONSTRUCT.features.find((f) => f.name === "6xHis-eGFP")!;
    const rotPet = rotateOrigin(PET28A_EGFP_CONSTRUCT, egfpFeat.segments[0].start + 200);
    const petOrfs = findOrfs(rotPet, { minAaLength: 200 });
    const wrappedEgfp = petOrfs.find((o) => o.proteinSequence.includes("MVSKGEELFT"));
    expect(wrappedEgfp).toBeDefined();
    expect(wrappedEgfp!.wrapsOrigin).toBe(true);
    expect(wrappedEgfp!.strand).toBe(1);

    // Alternative start codon GTG + nested filtering
    const altSeq = "CCCGTGAAACCCATGGGGAAACCCTAA"; // GTG..TAA (7 aa), nested ATG..TAA (4 aa)
    const longestOnly = findOrfs(altSeq, {
      minAaLength: 3,
      startCodons: ["ATG", "GTG"],
      nested: "longest",
    });
    expect(longestOnly).toHaveLength(1);
    expect(longestOnly[0].startCodon).toBe("GTG");
    expect(longestOnly[0].lengthAa).toBe(7);

    const allNested = findOrfs(altSeq, {
      minAaLength: 3,
      startCodons: ["ATG", "GTG"],
      nested: "all",
    });
    expect(allNested).toHaveLength(2);
  });
});

describe("sequence/protein", () => {
  it("computes accurate eGFP molecular weight (~26.9 kDa), pI (~5.6-5.8), extinction coeff, and GRAVY", () => {
    const egfpFeat = PET28A_EGFP_CONSTRUCT.features.find((f) => f.name === "eGFP")!;
    const egfpAa = translateFeature(PET28A_EGFP_CONSTRUCT, egfpFeat, { includeStopSymbol: false });
    expect(egfpAa.length).toBe(239);

    const analysis = analyzeProtein(egfpAa);
    expect(analysis.length).toBe(239);
    // Canonical eGFP (U55762.1, 239 aa): MW ~ 26.94 kDa, pI ~ 5.58 - 5.67
    expect(analysis.molecularWeightKda).toBeGreaterThan(26.8);
    expect(analysis.molecularWeightKda).toBeLessThan(27.1);
    expect(analysis.isoelectricPoint).toBeGreaterThan(5.45);
    expect(analysis.isoelectricPoint).toBeLessThan(5.9);
    // At pH 7.4 (above pI ~5.6), eGFP is negatively charged
    expect(analysis.chargeAtPh74).toBeLessThan(-4);
    // Extinction coefficient: 1 Trp (5500) + 11 Tyr (11*1490 = 16390) = 21890 reduced, + 1 cystine (125) = 22015 oxidized
    expect(analysis.extinctionCoeffReduced).toBe(21890);
    expect(analysis.extinctionCoeffOxidized).toBe(22015);
    // eGFP is hydrophilic (GRAVY around -0.49) and stable (instability index < 40)
    expect(analysis.gravy).toBeLessThan(0);
    expect(analysis.gravy).toBeGreaterThan(-0.8);
    expect(analysis.isStable).toBe(true);

    // Basic protein check (SpCas9 is positively charged / basic pI > 8)
    const cas9Feat = PX330_CAS9_CONSTRUCT.features.find((f) => f.name === "SpCas9")!;
    const cas9Aa = translateFeature(PX330_CAS9_CONSTRUCT, cas9Feat, { includeStopSymbol: false });
    const cas9Analysis = analyzeProtein(cas9Aa);
    expect(cas9Analysis.molecularWeightKda).toBeGreaterThan(155);
    expect(cas9Analysis.isoelectricPoint).toBeGreaterThan(8.0);
    expect(proteinChargeAtPh(cas9Aa, cas9Analysis.isoelectricPoint)).toBeCloseTo(0, 2);
  });
});
