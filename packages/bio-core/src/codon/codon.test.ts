import { describe, expect, it } from "vitest";
import { PET28A_EGFP_CONSTRUCT } from "../fixtures/starter-plasmids";
import type { TargetOrganism } from "../types/crispr";
import {
  calculateCai,
  findSilentDomesticationCandidates,
  optimizeCodons,
} from "./index";

const EGFP_FEATURE = PET28A_EGFP_CONSTRUCT.features.find(
  (f) => f.name === "eGFP",
)!;
const EGFP_START = EGFP_FEATURE.segments[0].start;
const EGFP_END = EGFP_FEATURE.segments[0].end;
const EGFP_CDS = PET28A_EGFP_CONSTRUCT.sequence.slice(EGFP_START, EGFP_END);

function maxHomopolymerRun(seq: string): number {
  let best = 0;
  let cur = 0;
  for (let i = 0; i < seq.length; i++) {
    if (i > 0 && seq[i] === seq[i - 1]) cur++;
    else cur = 1;
    if (cur > best) best = cur;
  }
  return best;
}

describe("Codon Adaptation Index (CAI)", () => {
  it("computes exact geometric mean of relative adaptiveness across coding codons", () => {
    // ATG (M, w=1.0), TGG (W, w=1.0), TAA (stop, excluded) -> CAI = 1.0
    expect(calculateCai("ATGTGGTAATAA", "ecoli")).toBeCloseTo(1.0, 4);

    // Humanized eGFP (U55762.1) naturally has higher CAI in human than in E. coli
    const ecoliCai = calculateCai(EGFP_CDS, "ecoli");
    const humanCai = calculateCai(EGFP_CDS, "human");
    expect(ecoliCai).toBeGreaterThan(0.4);
    expect(ecoliCai).toBeLessThan(0.9);
    expect(humanCai).toBeGreaterThan(ecoliCai);
  });
});

describe("Multi-organism codon optimization on eGFP CDS", () => {
  const FORBIDDEN_ENZYMES = ["BsaI", "BsmBI", "EcoRI", "BamHI"];
  const FORBIDDEN_REGEX = /GGTCTC|GAGACC|CGTCTC|GAGACG|GAATTC|GGATCC/;

  it("optimizes eGFP CDS for E. coli while removing BsaI, BsmBI, EcoRI, BamHI and homopolymers >5", () => {
    const res = optimizeCodons(EGFP_CDS, {
      organism: "ecoli",
      avoidEnzymes: FORBIDDEN_ENZYMES,
      maxHomopolymer: 5,
      minGcPercent: 35,
      maxGcPercent: 65,
      seed: 2026,
    });

    expect(res.proteinIdentityVerified).toBe(true);
    expect(res.optimizedSequence.length).toBe(EGFP_CDS.length);
    expect(res.optimizedSequence.slice(0, 3)).toBe("ATG");
    expect(res.optimizedSequence.slice(-3)).toBe("TAA");
    expect(res.remainingForbiddenSites).toHaveLength(0);
    expect(FORBIDDEN_REGEX.test(res.optimizedSequence)).toBe(false);
    expect(res.optimizedCai).toBeGreaterThan(res.originalCai);
    expect(res.optimizedCai).toBeGreaterThan(0.8);
    expect(res.codonsChanged).toBeGreaterThan(50);
    expect(maxHomopolymerRun(res.optimizedSequence)).toBeLessThanOrEqual(5);
    expect(res.optimizedGcPercent).toBeGreaterThanOrEqual(40);
    expect(res.optimizedGcPercent).toBeLessThanOrEqual(65);
  });

  it("optimizes eGFP CDS for human while eliminating forbidden sites and preserving protein identity", () => {
    const res = optimizeCodons(EGFP_CDS, {
      organism: "human",
      avoidEnzymes: FORBIDDEN_ENZYMES,
      maxHomopolymer: 5,
      minGcPercent: 35,
      maxGcPercent: 68,
      seed: 2026,
    });

    expect(res.proteinIdentityVerified).toBe(true);
    expect(res.remainingForbiddenSites).toHaveLength(0);
    expect(FORBIDDEN_REGEX.test(res.optimizedSequence)).toBe(false);
    expect(res.optimizedCai).toBeGreaterThan(res.originalCai);
    expect(res.optimizedCai).toBeGreaterThan(0.95);
    expect(maxHomopolymerRun(res.optimizedSequence)).toBeLessThanOrEqual(5);
    expect(res.optimizedSequence.slice(0, 3)).toBe("ATG");
    expect(res.optimizedSequence.slice(-3)).toBe("TAA");
  });

  it("is 100% deterministic with a fixed PRNG seed", () => {
    const opts = {
      organism: "ecoli" as const,
      avoidEnzymes: FORBIDDEN_ENZYMES,
      maxHomopolymer: 5,
      seed: 98765,
    };
    const run1 = optimizeCodons(EGFP_CDS, opts);
    const run2 = optimizeCodons(EGFP_CDS, opts);
    expect(run1.optimizedSequence).toBe(run2.optimizedSequence);
    expect(run1.optimizedCai).toBe(run2.optimizedCai);
    expect(run1.codonsChanged).toBe(run2.codonsChanged);
  });

  it("supports all 6 target organisms cleanly", () => {
    const organisms: TargetOrganism[] = [
      "ecoli",
      "human",
      "mouse",
      "yeast",
      "cho",
      "insect",
    ];
    for (const organism of organisms) {
      const res = optimizeCodons(EGFP_CDS, {
        organism,
        avoidEnzymes: ["BsaI", "BsmBI"],
        maxHomopolymer: 5,
        seed: 42,
      });
      expect(res.proteinIdentityVerified, organism).toBe(true);
      expect(res.remainingForbiddenSites, organism).toHaveLength(0);
      expect(res.optimizedCai, organism).toBeGreaterThan(0.75);
      expect(maxHomopolymerRun(res.optimizedSequence), organism).toBeLessThanOrEqual(5);
    }
  });

  it("optimizes a CDS directly inside a Construct and returns a cleanly updated Construct", () => {
    const res = optimizeCodons(PET28A_EGFP_CONSTRUCT, {
      organism: "ecoli",
      cdsStart: EGFP_START,
      cdsEnd: EGFP_END,
      avoidEnzymes: FORBIDDEN_ENZYMES,
      maxHomopolymer: 5,
      seed: 77,
    });

    expect(res.proteinIdentityVerified).toBe(true);
    expect(res.remainingForbiddenSites).toHaveLength(0);
    expect(res.updatedConstruct).toBeDefined();

    const updated = res.updatedConstruct!;
    expect(updated.sequence.length).toBe(PET28A_EGFP_CONSTRUCT.sequence.length);
    // Flanking plasmid backbone outside eGFP CDS is completely untouched
    expect(updated.sequence.slice(0, EGFP_START)).toBe(
      PET28A_EGFP_CONSTRUCT.sequence.slice(0, EGFP_START),
    );
    expect(updated.sequence.slice(EGFP_END)).toBe(
      PET28A_EGFP_CONSTRUCT.sequence.slice(EGFP_END),
    );
    expect(updated.sequence.slice(EGFP_START, EGFP_END)).toBe(res.optimizedSequence);
    expect(updated.history.at(-1)?.operation).toBe("codon_optimization");
  });

  it("reverse-translates and optimizes a raw protein sequence input", () => {
    const peptide = "MVSKGEELFTGVVPILVELDGDVNGHKFSVSGEGEGDATYGKLTLKFICTT*";
    const res = optimizeCodons(peptide, {
      organism: "ecoli",
      avoidEnzymes: ["BsaI", "EcoRI"],
      avoidMotifs: ["TTTTTT", "AAAAAA"],
      seed: 101,
    });

    expect(res.proteinIdentityVerified).toBe(true);
    expect(res.proteinSequence).toBe(peptide);
    expect(res.optimizedSequence.length).toBe(peptide.length * 3);
    expect(res.optimizedSequence.slice(0, 3)).toBe("ATG");
    expect(res.remainingForbiddenSites).toHaveLength(0);
    expect(res.optimizedCai).toBeGreaterThan(0.8);
  });
});

describe("Silent restriction-site domestication helper (Golden Gate reuse)", () => {
  it("finds ranked silent mutations eliminating an internal forward BsaI site (GGTCTC)", () => {
    // ATG (M) | AAA (K) | GGT (G) | CTC (L) | GAA (E) | TAA (*) -> GGTCTC at [6..12)
    const cdsWithBsaI = "ATGAAAGGTCTCGAATAA";
    const candidates = findSilentDomesticationCandidates(
      cdsWithBsaI,
      6,
      12,
      ["GGTCTC", "CGTCTC"],
      "ecoli",
    );

    expect(candidates.length).toBeGreaterThan(0);
    for (const c of candidates) {
      expect(c.isSilent).toBe(true);
      expect(c.mutatedSequence).not.toContain("GGTCTC");
      expect(c.mutatedSequence).not.toContain("GAGACC");
      expect(c.mutatedSequence).not.toContain("CGTCTC");
      expect(c.mutatedSequence).not.toContain("GAGACG");
      expect(c.nucleotideChanges.length).toBeGreaterThanOrEqual(1);
    }
    // Top candidate should have highest adaptiveness (e.g., CTC->CTG for Leu in E. coli, w=1.0)
    expect(candidates[0].mutatedAdaptiveness).toBeGreaterThanOrEqual(
      candidates[candidates.length - 1].mutatedAdaptiveness,
    );
  });

  it("eliminates a reverse-strand BsaI site (GAGACC) silently", () => {
    // ATG (M) | GGC (G) | GAG (E) | ACC (T) | CTG (L) | TAA (*) -> GAGACC at [6..12)
    const cdsWithRevBsaI = "ATGGGCGAGACCCTGTAA";
    const candidates = findSilentDomesticationCandidates(
      cdsWithRevBsaI,
      6,
      12,
      ["GGTCTC"], // Passing forward motif must also detect reverse complement GAGACC!
      "ecoli",
    );

    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates[0].mutatedSequence).not.toContain("GAGACC");
    expect(candidates[0].mutatedSequence).not.toContain("GGTCTC");
  });
});
