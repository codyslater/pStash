import { describe, expect, it } from "vitest";
import {
  PET28A_EGFP_CONSTRUCT,
  PUC19_CONSTRUCT,
} from "../fixtures/starter-plasmids";
import {
  analyzeHairpin,
  analyzeHeteroDimer,
  analyzeSecondaryStructure,
  analyzeSelfDimer,
  applyOwczarzySaltCorrection,
  BASIC,
  calculatePairTa,
  calculateQuickSelectionTm,
  calculateTm,
  computeExtinctionCoeff260,
  computeOligoMolecularWeight,
  designPcrPrimers,
  NEB_PHUSION,
  NEB_Q5,
  NEB_TAQ,
  NN_PARAMS_SANTALUCIA_1998,
  POLYMERASE_PROFILES,
} from "./index";

describe("SantaLucia (1998) nearest-neighbor parameters & Owczarzy (2004/2008) salt correction", () => {
  it("contains all 16 Watson-Crick dinucleotides with symmetric complementary values", () => {
    const dinucleotides = Object.keys(NN_PARAMS_SANTALUCIA_1998);
    expect(dinucleotides).toHaveLength(16);
    expect(NN_PARAMS_SANTALUCIA_1998.AA).toEqual(NN_PARAMS_SANTALUCIA_1998.TT);
    expect(NN_PARAMS_SANTALUCIA_1998.CA).toEqual(NN_PARAMS_SANTALUCIA_1998.TG);
    expect(NN_PARAMS_SANTALUCIA_1998.GT).toEqual(NN_PARAMS_SANTALUCIA_1998.AC);
    expect(NN_PARAMS_SANTALUCIA_1998.CT).toEqual(NN_PARAMS_SANTALUCIA_1998.AG);
    expect(NN_PARAMS_SANTALUCIA_1998.GA).toEqual(NN_PARAMS_SANTALUCIA_1998.TC);
    expect(NN_PARAMS_SANTALUCIA_1998.GG).toEqual(NN_PARAMS_SANTALUCIA_1998.CC);
    expect(NN_PARAMS_SANTALUCIA_1998.CG).toEqual({ dH: -10.6, dS: -27.2 });
    expect(NN_PARAMS_SANTALUCIA_1998.GC).toEqual({ dH: -9.8, dS: -24.4 });
  });

  it("handles all three Owczarzy salt regimes (monovalent, mixed, divalent) and dNTP chelation", () => {
    const tm1MK = 345.0; // ~71.85°C at 1 M Na+
    // Regime 1: Monovalent-dominated (0 mM Mg2+ or R < 0.22)
    const mono = applyOwczarzySaltCorrection(tm1MK, 20, 0.5, 50, 0, 0);
    expect(mono.regime).toBe("monovalent");
    expect(mono.freeMgMm).toBe(0);

    // dNTP chelation: 0.8 mM Mg2+ fully chelated by 0.8 mM dNTP -> freeMg = 0 -> monovalent
    const chelated = applyOwczarzySaltCorrection(tm1MK, 20, 0.5, 50, 0.8, 0.8);
    expect(chelated.freeMgMm).toBe(0);
    expect(chelated.regime).toBe("monovalent");
    expect(chelated.tmKelvin).toBeCloseTo(mono.tmKelvin, 6);

    // Regime 2: Mixed (50 mM Mon+, 2.0 mM Mg2+, 0.8 mM dNTP -> freeMg = 1.2 mM, R ~ 0.69)
    const mixed = applyOwczarzySaltCorrection(tm1MK, 20, 0.5, 50, 2.0, 0.8);
    expect(mixed.regime).toBe("mixed");
    expect(mixed.freeMgMm).toBeCloseTo(1.2, 6);
    expect(mixed.ratioR).toBeGreaterThanOrEqual(0.22);
    expect(mixed.ratioR).toBeLessThan(6.0);
    // Divalent Mg2+ strongly stabilizes duplex -> higher Tm than 50 mM Na+ alone
    expect(mixed.tmKelvin).toBeGreaterThan(mono.tmKelvin + 4);

    // Regime 3: Divalent-dominated (5 mM Mon+, 2.0 mM Mg2+, 0.8 mM dNTP -> R ~ 6.93 >= 6.0)
    const divalent = applyOwczarzySaltCorrection(tm1MK, 20, 0.5, 5, 2.0, 0.8);
    expect(divalent.regime).toBe("divalent");
    expect(divalent.ratioR).toBeGreaterThanOrEqual(6.0);
    expect(divalent.tmKelvin).toBeGreaterThan(mono.tmKelvin);
  });

  it("shows monotonic Mg2+ elevation and dNTP chelation depression of Tm", () => {
    const seq = "ACGTTGCATCGTAGCTAGTC";
    const noMg = calculateTm(seq, {
      polymerase: "basic",
      monovalentMm: 50,
      mg2Mm: 0,
      dntpMm: 0,
    });
    const mg15 = calculateTm(seq, {
      polymerase: "basic",
      monovalentMm: 50,
      mg2Mm: 1.5,
      dntpMm: 0,
    });
    const mg30 = calculateTm(seq, {
      polymerase: "basic",
      monovalentMm: 50,
      mg2Mm: 3.0,
      dntpMm: 0,
    });
    const mg15WithDntp = calculateTm(seq, {
      polymerase: "basic",
      monovalentMm: 50,
      mg2Mm: 1.5,
      dntpMm: 0.8,
    });

    expect(mg15.tm).toBeGreaterThan(noMg.tm + 4);
    expect(mg30.tm).toBeGreaterThan(mg15.tm);
    expect(mg15WithDntp.tm).toBeLessThan(mg15.tm);
    expect(mg15WithDntp.tm).toBeGreaterThan(noMg.tm);
  });

  it("applies self-complementary symmetry correction for palindromic oligos", () => {
    const palindrome = "CGCGAATTCGCG"; // Dickerson-Drew dodecamer
    const res = calculateTm(palindrome, { polymerase: "basic" });
    expect(res.tm).toBeGreaterThan(35);
    expect(res.deltaG).toBeLessThan(0);
  });

  it("computes accurate ssDNA molecular weight and nearest-neighbor ε260", () => {
    const seq = "ATGGTGAGCAAGGGCGAGGA";
    const mw = computeOligoMolecularWeight(seq);
    const eps = computeExtinctionCoeff260(seq);
    expect(mw).toBeGreaterThan(6000);
    expect(mw).toBeLessThan(6500);
    expect(eps).toBeGreaterThan(180000);
    expect(eps).toBeLessThan(240000);
  });
});

describe("Polymerase-aware Tm & Ta benchmark across 16 realistic primers", () => {
  const BENCHMARK_PRIMERS: Array<{
    name: string;
    seq: string;
    q5Range: [number, number];
    taqRange: [number, number];
    basicRange: [number, number];
  }> = [
    // Low GC (30-42%)
    {
      name: "LowGC_18_39pct",
      seq: "AATTGGCCAATTGGATAT",
      q5Range: [48, 60],
      taqRange: [44, 55],
      basicRange: [38, 50],
    },
    {
      name: "LowGC_22_36pct",
      seq: "TTAAACGTTGAATTCCAAATAT",
      q5Range: [52, 62],
      taqRange: [47, 57],
      basicRange: [41, 52],
    },
    {
      name: "LowGC_24_33pct",
      seq: "TATTAGCGATTTCGGAATTACATA",
      q5Range: [53, 63],
      taqRange: [49, 59],
      basicRange: [43, 53],
    },
    {
      name: "LowGC_28_36pct",
      seq: "AATGCTTAATCAGTGAGGCACCTATCTC",
      q5Range: [60, 70],
      taqRange: [56, 66],
      basicRange: [50, 60],
    },
    {
      name: "LowGC_30_40pct",
      seq: "ATTTGTTTATTTTTCTAAATACATTCAAAG",
      q5Range: [56, 67],
      taqRange: [52, 63],
      basicRange: [45, 56],
    },
    // Mid GC (45-58%)
    {
      name: "T7_Promoter_20_45pct",
      seq: "TAATACGACTCACTATAGGG",
      q5Range: [52, 60],
      taqRange: [47, 55],
      basicRange: [42, 50],
    },
    {
      name: "T7_Term_19_53pct",
      seq: "GCTAGTTATTGCTCAGCGG",
      q5Range: [58, 66],
      taqRange: [53, 61],
      basicRange: [49, 57],
    },
    {
      name: "M13_Fwd_18_50pct",
      seq: "TGTAAAACGACGGCCAGT",
      q5Range: [58, 66],
      taqRange: [53, 61],
      basicRange: [49, 57],
    },
    {
      name: "MidGC_20_50pct",
      seq: "ACGTTGCATCGTAGCTAGTC",
      q5Range: [59, 67],
      taqRange: [54, 62],
      basicRange: [50, 58],
    },
    {
      name: "eGFP_Rev_21_57pct",
      seq: "TTACTTGTACAGCTCGTCCAT",
      q5Range: [58, 66],
      taqRange: [53, 61],
      basicRange: [48, 56],
    },
    {
      name: "MidGC_25_52pct",
      seq: "CGTAGCTGACTGATCGATCGGATAC",
      q5Range: [63, 71],
      taqRange: [59, 67],
      basicRange: [54, 62],
    },
    {
      name: "MidGC_30_47pct",
      seq: "GATGCTAGCTAATCGATCGTAGCTGACTGA",
      q5Range: [65, 74],
      taqRange: [62, 70],
      basicRange: [56, 65],
    },
    // High GC (60-75%)
    {
      name: "eGFP_Fwd_20_65pct",
      seq: "ATGGTGAGCAAGGGCGAGGA",
      q5Range: [66, 74],
      taqRange: [61, 69],
      basicRange: [57, 65],
    },
    {
      name: "HighGC_18_72pct",
      seq: "GCGCATGGCCGGCTCGCC",
      q5Range: [73, 82],
      taqRange: [68, 77],
      basicRange: [65, 74],
    },
    {
      name: "HighGC_22_64pct",
      seq: "GCCATGCCGGCGATAATGGCCT",
      q5Range: [70, 79],
      taqRange: [65, 74],
      basicRange: [61, 70],
    },
    {
      name: "HighGC_26_65pct",
      seq: "CGCGCCCTGTAGCGGCGCATTAAGCG",
      q5Range: [74, 83],
      taqRange: [70, 79],
      basicRange: [66, 75],
    },
  ];

  it("matches realistic NEB-parity Tm ranges across all 16 benchmark primers and 4 profiles", () => {
    expect(Object.keys(POLYMERASE_PROFILES)).toEqual(["q5", "phusion", "taq", "basic"]);
    expect(NEB_Q5.id).toBe("q5");
    expect(NEB_PHUSION.id).toBe("phusion");
    expect(NEB_TAQ.id).toBe("taq");
    expect(BASIC.id).toBe("basic");

    for (const p of BENCHMARK_PRIMERS) {
      const q5 = calculateTm(p.seq, { polymerase: "q5" });
      const phusion = calculateTm(p.seq, { polymerase: "phusion" });
      const taq = calculateTm(p.seq, { polymerase: "taq" });
      const basic = calculateTm(p.seq, { polymerase: "basic" });

      expect(q5.tm, `${p.name} Q5=${q5.tm}`).toBeGreaterThanOrEqual(p.q5Range[0]);
      expect(q5.tm, `${p.name} Q5=${q5.tm}`).toBeLessThanOrEqual(p.q5Range[1]);

      expect(taq.tm, `${p.name} Taq=${taq.tm}`).toBeGreaterThanOrEqual(p.taqRange[0]);
      expect(taq.tm, `${p.name} Taq=${taq.tm}`).toBeLessThanOrEqual(p.taqRange[1]);

      expect(basic.tm, `${p.name} Basic=${basic.tm}`).toBeGreaterThanOrEqual(p.basicRange[0]);
      expect(basic.tm, `${p.name} Basic=${basic.tm}`).toBeLessThanOrEqual(p.basicRange[1]);

      // High-salt / Mg2+ polymerase profiles should always exceed 50 mM Na+-only basic Tm
      expect(taq.tm).toBeGreaterThan(basic.tm);
      expect(q5.tm).toBeGreaterThan(taq.tm);
      expect(phusion.tm).toBeGreaterThan(basic.tm);

      // Quick HUD Tm matches Q5 rounded to 0.1°C
      expect(calculateQuickSelectionTm(p.seq, "q5")).toBeCloseTo(q5.tm, 0);
    }
  });

  it("enforces exact NEB Ta calculation rules for Q5, Phusion (>20nt vs <=20nt), Taq, and 72°C cap", () => {
    const fwd22 = "GCTAGTTATTGCTCAGCGGTGG"; // 22 nt
    const rev22 = "TTACTTGTACAGCTCGTCCATG"; // 22 nt

    // Q5: min(Tm1, Tm2) + 1°C capped at 72°C
    const q5Pair = calculatePairTa(fwd22, rev22, "q5");
    const minQ5 = Math.min(q5Pair.forwardTm.tm, q5Pair.reverseTm.tm);
    expect(q5Pair.recommendedTa).toBeCloseTo(Math.min(minQ5 + 1, 72), 1);

    // Phusion >20 nt: min(Tm1, Tm2) + 3°C capped at 72°C
    const phusLong = calculatePairTa(fwd22, rev22, "phusion");
    const minPhusLong = Math.min(phusLong.forwardTm.tm, phusLong.reverseTm.tm);
    expect(phusLong.recommendedTa).toBeCloseTo(Math.min(minPhusLong + 3, 72), 1);

    // Phusion <=20 nt: min(Tm1, Tm2) + 0°C capped at 72°C
    const fwd19 = "GCTAGTTATTGCTCAGCGG"; // 19 nt
    const rev20 = "TAATACGACTCACTATAGGG"; // 20 nt
    const phusShort = calculatePairTa(fwd19, rev20, "phusion");
    const minPhusShort = Math.min(phusShort.forwardTm.tm, phusShort.reverseTm.tm);
    expect(phusShort.recommendedTa).toBeCloseTo(Math.min(minPhusShort, 72), 1);

    // Taq: min(Tm1, Tm2) - 5°C
    const taqPair = calculatePairTa(fwd22, rev22, "taq");
    const minTaq = Math.min(taqPair.forwardTm.tm, taqPair.reverseTm.tm);
    expect(taqPair.recommendedTa).toBeCloseTo(Math.min(minTaq - 5, 68), 1);

    // High-Tm pair hits 72°C cap for Q5 & Phusion
    const highA = "CGCGCCCTGTAGCGGCGCATTAAGCG";
    const highB = "GCCATGCCGGCGATAATGGCCTGGCC";
    const cappedQ5 = calculatePairTa(highA, highB, "q5");
    expect(cappedQ5.recommendedTa).toBe(72);
    expect(cappedQ5.warnings.some((w) => w.includes("capped"))).toBe(true);
  });
});

describe("Secondary structure: hairpin, self-dimer, and 3'-end extendable hetero-dimer", () => {
  it("detects strong stem-loop hairpin on GCGCGCTTTTGCGCGC with accurate ΔG, Tm, and ASCII diagram", () => {
    const hp = analyzeHairpin("GCGCGCTTTTGCGCGC", { polymerase: "basic", temperatureC: 37 });
    expect(hp.kind).toBe("hairpin");
    expect(hp.stemLength).toBe(6);
    expect(hp.deltaG).toBeLessThan(-4.5);
    expect(hp.tm).toBeGreaterThan(65);
    expect(hp.involves3PrimeEnd).toBe(true);
    expect(hp.severity).toBe("critical");
    expect(hp.alignmentDiagram).toContain("||||||");

    // At higher annealing temperature (65°C), hairpin is less stable (less negative ΔG)
    const hp65 = analyzeHairpin("GCGCGCTTTTGCGCGC", { polymerase: "basic", temperatureC: 65 });
    expect(hp65.deltaG).toBeGreaterThan(hp.deltaG);
  });

  it("reports clean / low-risk hairpin on an unstructured primer", () => {
    const clean = analyzeSecondaryStructure("ACTTCATGTCAGTCATCAGA");
    expect(clean.hairpin.severity === "none" || clean.hairpin.severity === "low").toBe(true);
    expect(clean.hairpin.deltaG).toBeGreaterThan(-2.5);
  });

  it("flags palindromic 3'-end self-dimer as critical with involves3PrimeEnd=true", () => {
    // 8-bp GC-rich 3' palindrome -> classic severe 3'-extendable self-dimer
    const selfDimerPrimer = "AATCAGTCATGGCGCGC";
    const sd = analyzeSelfDimer(selfDimerPrimer);
    expect(sd.kind).toBe("self_dimer");
    expect(sd.involves3PrimeEnd).toBe(true);
    expect(sd.stemLength).toBeGreaterThanOrEqual(6);
    expect(sd.deltaG).toBeLessThanOrEqual(-6.0);
    expect(sd.severity).toBe("critical");
    expect(sd.alignmentDiagram).toContain("||||||");
  });

  it("flags 3'-end complementary hetero-dimer between forward and reverse primers", () => {
    // Fwd ends in 3'-CGTACG (complementary to Rev's 3'-CGTACG -> 6 bp 3'-3' extendable duplex)
    const fwd = "AATCAGTCATAGCTACGTACG";
    const rev = "TTAGCAGTCATGATACGTACG";
    const hd = analyzeHeteroDimer(fwd, rev);
    expect(hd.kind).toBe("hetero_dimer");
    expect(hd.involves3PrimeEnd).toBe(true);
    expect(hd.stemLength).toBeGreaterThanOrEqual(6);
    expect(hd.severity).toBe("critical");
    expect(hd.alignmentDiagram).toContain("||||||");
  });
});

describe("PCR primer designer on pET28a-eGFP and circular templates", () => {
  it("designs high-scoring PCR primers amplifying the eGFP CDS on pET28a-eGFP", () => {
    const egfpFeature = PET28A_EGFP_CONSTRUCT.features.find((f) => f.name === "eGFP");
    expect(egfpFeature).toBeDefined();
    const { start, end } = egfpFeature!.segments[0];

    const pairs = designPcrPrimers(PET28A_EGFP_CONSTRUCT, start, end, {
      targetTm: 66,
      maxTmDiff: 3,
      thermo: { polymerase: "q5" },
      maxPairs: 5,
    });

    expect(pairs.length).toBeGreaterThan(0);
    expect(pairs.length).toBeLessThanOrEqual(5);

    const best = pairs[0];
    expect(best.ampliconLength).toBe(end - start);
    expect(best.ampliconSequence.startsWith("ATGGTGAGCAAG")).toBe(true);
    expect(best.ampliconSequence.endsWith("CTGTACAAGTAA")).toBe(true);
    expect(best.forward.strand).toBe(1);
    expect(best.reverse.strand).toBe(-1);
    expect(best.forward.annealingSequence.length).toBeGreaterThanOrEqual(18);
    expect(best.forward.annealingSequence.length).toBeLessThanOrEqual(30);
    expect(best.reverse.annealingSequence.length).toBeGreaterThanOrEqual(18);
    expect(best.reverse.annealingSequence.length).toBeLessThanOrEqual(30);
    expect(Math.abs(best.forward.annealingTm.tm - best.reverse.annealingTm.tm)).toBeLessThanOrEqual(
      3.5,
    );
    expect(best.recommendedTa).toBeGreaterThanOrEqual(60);
    expect(best.recommendedTa).toBeLessThanOrEqual(72);
    expect(best.forward.offTargetBindings).toBe(0);
    expect(best.reverse.offTargetBindings).toBe(0);
    expect(best.score).toBeGreaterThan(60);

    // Pairs are ranked descending by score
    for (let i = 1; i < pairs.length; i++) {
      expect(pairs[i - 1].score).toBeGreaterThanOrEqual(pairs[i].score);
    }
  });

  it("supports 5' tails (Golden Gate / restriction sites) with separate annealingTm and fullTm", () => {
    const egfp = PET28A_EGFP_CONSTRUCT.features.find((f) => f.name === "eGFP")!;
    const { start, end } = egfp.segments[0];
    const fwdTail = "AAGGTCTCCAATG"; // BsaI Golden Gate tail
    const revTail = "AAGGTCTCCAAGC";

    const pairs = designPcrPrimers(PET28A_EGFP_CONSTRUCT, {
      targetStart: start,
      targetEnd: end,
      targetTm: 66,
      forwardTail: fwdTail,
      reverseTail: revTail,
      thermo: { polymerase: "q5" },
      maxPairs: 3,
    });

    expect(pairs.length).toBeGreaterThan(0);
    const top = pairs[0];
    expect(top.forward.tailSequence).toBe(fwdTail);
    expect(top.reverse.tailSequence).toBe(revTail);
    expect(top.forward.sequence).toBe(fwdTail + top.forward.annealingSequence);
    expect(top.reverse.sequence).toBe(revTail + top.reverse.annealingSequence);
    expect(top.forward.fullTm.tm).toBeGreaterThan(top.forward.annealingTm.tm);
    expect(top.reverse.fullTm.tm).toBeGreaterThan(top.reverse.annealingTm.tm);
    expect(top.ampliconLength).toBe(end - start + fwdTail.length + revTail.length);
  });

  it("handles circular origin-wrapping target regions on pUC19", () => {
    // Wrap from 2600 across origin (2686) to 200 -> 286 bp amplicon
    const pairs = designPcrPrimers(PUC19_CONSTRUCT, 2600, 200, {
      targetTm: 62,
      thermo: { polymerase: "q5" },
      maxPairs: 3,
    });
    expect(pairs.length).toBeGreaterThan(0);
    const expectedLen = PUC19_CONSTRUCT.sequence.length - 2600 + 200;
    expect(pairs[0].ampliconLength).toBe(expectedLen);
    expect(pairs[0].ampliconSequence.slice(0, 20)).toBe(
      PUC19_CONSTRUCT.sequence.slice(2600, 2620),
    );
    expect(pairs[0].ampliconSequence.slice(-20)).toBe(
      PUC19_CONSTRUCT.sequence.slice(180, 200),
    );
  });
});
