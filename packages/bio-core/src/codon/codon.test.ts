import { describe, expect, it } from "vitest";
import { PET28A_EGFP_CONSTRUCT } from "../fixtures/starter-plasmids";
import { findRestrictionSites } from "../enzymes/digest";
import { reverseComplement } from "../sequence/iupac";
import { translateDna, translateFeature } from "../sequence/translation";
import type { Construct } from "../types/construct";
import type { TargetOrganism } from "../types/crispr";
import {
  calculateCai,
  findSilentDomesticationCandidates,
  makeSynthesizable,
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

describe("Phase A Fixes H3.2, H3.6, H3.7 — Multi-exon makeSynthesizable, RNA U-preservation & -1 fallback frame", () => {
  function makeTestConstruct(
    overrides: Partial<Construct> & Pick<Construct, "sequence">,
  ): Construct {
    const now = "2026-01-01T00:00:00.000Z";
    return {
      schemaVersion: "1.0.0",
      id: overrides.id ?? "test-codon-c",
      name: overrides.name ?? "TestCodonConstruct",
      topology: overrides.topology ?? "linear",
      moleculeType: overrides.moleculeType ?? "dsDNA",
      sequence: overrides.sequence,
      features: overrides.features ?? [],
      primers: [],
      history: [],
      alignments: [],
      metadata: {
        createdAt: now,
        updatedAt: now,
        sourceFormat: "pstash",
        methylation: { dam: false, dcm: false, cpg: false },
        tags: [],
      },
    };
  }

  it("H3.2: makeSynthesizable removes exon 2+ blockers and preserves -1 multi-exon reading frames when exon 1 length % 3 !== 0", () => {
    // 1. +1 strand 2-exon construct with clean exon 1 and BsaI (GGTCTC) + homopolymer inside exon 2
    const exon1Fwd = "ATGGCTAGCGAATTTCTGAAG"; // 21 bp (MASEFLK)
    const intron = "ATCGATCGATCGATCGATCGATCG"; // 24 bp
    const exon2Fwd = "GGTCTC" + "AAAAAAAAAAAA" + "CCTCTGGCCTCCTAA"; // BsaI (GL) + A12 (KKKK) + PLAS*
    const fwdSeq = "CCC" + exon1Fwd + intron + exon2Fwd + "GGG";
    const fwdConstruct = makeTestConstruct({
      id: "c-multi-fwd",
      sequence: fwdSeq,
      features: [
        {
          id: "f-multi-fwd",
          name: "MultiFwd",
          type: "CDS",
          strand: 1,
          color: "#10B981",
          segments: [
            { start: 3, end: 3 + exon1Fwd.length },
            {
              start: 3 + exon1Fwd.length + intron.length,
              end: 3 + exon1Fwd.length + intron.length + exon2Fwd.length,
            },
          ],
        },
      ],
    });
    const origFwdProt = translateFeature(fwdConstruct, fwdConstruct.features[0]);
    const fwdOpt = makeSynthesizable(fwdConstruct, {
      featureId: "f-multi-fwd",
      organism: "human",
    });
    expect(
      findRestrictionSites(fwdOpt.proposal.afterConstruct, { enzymeNames: ["BsaI"] }),
    ).toHaveLength(0);
    expect(
      translateFeature(fwdOpt.proposal.afterConstruct, fwdConstruct.features[0]),
    ).toBe(origFwdProt);
    expect(fwdOpt.proposal.verification.verdict).toBe("verified");

    // 2. -1 strand 2-exon construct (MultiRev = MGLKP*, 18 bp) where segments[0].length = 7 (% 3 !== 0)
    //    and BsaI site lies inside exon 2 (segments[1] on forward strand, 5' end of -1 CDS)!
    //    CDS (5'->3'): ATG GGT CTC AAA CCC TAA (M G L K P *, contains GGTCTC BsaI at [3..9))
    const revCoding = "ATGGGTCTCAAACCCTAA"; // 18 bp -> MGLKP*
    const fwdJoined = reverseComplement(revCoding, false); // TTAGGGTTTGAGACCCAT
    // Split fwdJoined into seg0 = 7 bp (not mod 3!) and seg1 = 11 bp (contains GAGACC = RC(BsaI))
    const seg0 = fwdJoined.slice(0, 7);
    const seg1 = fwdJoined.slice(7);
    const revSeq = "CCCC" + seg0 + intron + seg1 + "TTTT";
    const seg0Start = 4;
    const seg0End = seg0Start + seg0.length;
    const seg1Start = seg0End + intron.length;
    const seg1End = seg1Start + seg1.length;

    const revConstruct = makeTestConstruct({
      id: "c-multi-rev",
      sequence: revSeq,
      features: [
        {
          id: "f-multi-rev",
          name: "MultiRev",
          type: "CDS",
          strand: -1,
          color: "#EF4444",
          segments: [
            { start: seg0Start, end: seg0End },
            { start: seg1Start, end: seg1End },
          ],
        },
      ],
    });
    expect(translateFeature(revConstruct, revConstruct.features[0])).toBe("MGLKP*");
    expect(findRestrictionSites(revConstruct, { enzymeNames: ["BsaI"] })).toHaveLength(1);

    const revOpt = makeSynthesizable(revConstruct, {
      featureId: "f-multi-rev",
      organism: "human",
    });
    expect(
      findRestrictionSites(revOpt.proposal.afterConstruct, { enzymeNames: ["BsaI"] }),
    ).toHaveLength(0);
    // Intron between exons must be untouched
    expect(revOpt.proposal.afterConstruct.sequence.slice(seg0End, seg1Start)).toBe(intron);
    // Multi-exon -1 reading frame must remain MGLKP* (never MGLKPQ!)
    expect(
      translateFeature(revOpt.proposal.afterConstruct, revConstruct.features[0]),
    ).toBe("MGLKP*");
    expect(revOpt.proposal.verification.verdict).toBe("verified");
  });

  it("H3.6: spliceOptimizedCdsIntoConstruct writes U (never DNA T) back into RNA constructs", () => {
    const rnaSeq = "GGAA" + "AUGGCCAGCGAGUUCCUGAAGCCCUGA" + "AAAA";
    const rnaConstruct = makeTestConstruct({
      id: "c-rna-opt",
      name: "TestRNA",
      moleculeType: "RNA",
      topology: "linear",
      sequence: rnaSeq,
      features: [
        {
          id: "f-rna-cds",
          name: "RnaCDS",
          type: "CDS",
          strand: 1,
          color: "#3B82F6",
          segments: [{ start: 4, end: rnaSeq.length - 4 }],
        },
      ],
    });

    const opt = optimizeCodons(rnaConstruct, {
      organism: "human",
      seed: 42,
    });
    expect(opt.proteinIdentityVerified).toBe(true);
    expect(opt.updatedConstruct).toBeDefined();
    expect(opt.updatedConstruct!.moleculeType).toBe("RNA");
    expect(opt.updatedConstruct!.sequence).not.toContain("T");
    expect(opt.updatedConstruct!.sequence).toContain("U");
    expect(
      translateFeature(opt.updatedConstruct!, rnaConstruct.features[0]),
    ).toBe(translateFeature(rnaConstruct, rnaConstruct.features[0]));

    // Also verify makeSynthesizable on RNA constructs preserves U alphabet
    const synRna = makeSynthesizable(rnaConstruct, {
      featureId: "f-rna-cds",
      organism: "human",
    });
    expect(synRna.proposal.afterConstruct.moleculeType).toBe("RNA");
    expect(synRna.proposal.afterConstruct.sequence).not.toContain("T");
  });

  it("H3.7: extractConstructCds anchors unannotated -1 strand extraction at [n % 3, n) to preserve -1 start codon", () => {
    const revCds = "ATGGCCAGCGAGTTCCTGAAGCCCTGA"; // 27 bp -> MASEFLKP*
    // Prepend 1 extra forward base ('C') so n = 28 (n % 3 === 1), placing -1 ATG start at forward [25..28)
    const seq28 = "C" + reverseComplement(revCds, false);
    const unannotated28 = makeTestConstruct({
      id: "c-unann-28",
      sequence: seq28,
      features: [],
    });

    const opt28 = optimizeCodons(unannotated28, {
      organism: "ecoli",
      cdsStrand: -1,
      seed: 11,
    });
    expect(opt28.proteinIdentityVerified).toBe(true);
    expect(opt28.originalSequence).toBe(revCds);
    expect(opt28.proteinSequence).toBe(translateDna(revCds));
    expect(opt28.optimizedSequence.slice(0, 3)).toBe("ATG");
    // Forward base at index 0 ('C') must stay intact, and -1 translation on [1..28) matches 100%
    expect(opt28.updatedConstruct!.sequence[0]).toBe("C");
    expect(
      translateDna(reverseComplement(opt28.updatedConstruct!.sequence.slice(1), false)),
    ).toBe(translateDna(revCds));

    // Also test n % 3 === 2 (29 bp)
    const seq29 = "GC" + reverseComplement(revCds, false);
    const unannotated29 = makeTestConstruct({
      id: "c-unann-29",
      sequence: seq29,
      features: [],
    });
    const opt29 = optimizeCodons(unannotated29, {
      organism: "human",
      cdsStrand: -1,
      seed: 19,
    });
    expect(opt29.originalSequence).toBe(revCds);
    expect(opt29.optimizedSequence.slice(0, 3)).toBe("ATG");
    expect(opt29.updatedConstruct!.sequence.slice(0, 2)).toBe("GC");
  });
});
