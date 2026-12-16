import { describe, expect, it } from "vitest";
import { PET28A_EGFP_CONSTRUCT } from "../fixtures/starter-plasmids";
import { iupacMatches, reverseComplement } from "../sequence/iupac";
import type { Construct } from "../types/construct";
import type { CasEnzymeType } from "../types/crispr";
import { computeSelfComplementarityScore, designCrisprGuides } from "./index";

describe("CRISPR guide RNA designer", () => {
  it("designs and ranks SpCas9 (NGG) guides targeting eGFP on pET28a-eGFP", () => {
    const res = designCrisprGuides(PET28A_EGFP_CONSTRUCT, {
      casEnzyme: "SpCas9",
      targetFeatureName: "eGFP",
      cloningVector: "pX330_BbsI",
      includeBaseEditing: true,
      maxGuides: 30,
    });

    expect(res.constructId).toBe(PET28A_EGFP_CONSTRUCT.id);
    expect(res.casEnzyme).toBe("SpCas9");
    expect(res.targetStart).toBe(5130);
    expect(res.targetEnd).toBe(5850);
    expect(res.totalCandidatesScanned).toBeGreaterThan(50);
    expect(res.guides.length).toBe(30);

    // Must discover guides on both +1 and -1 strands
    expect(res.guides.some((g) => g.strand === 1)).toBe(true);
    expect(res.guides.some((g) => g.strand === -1)).toBe(true);

    for (const g of res.guides) {
      expect(g.spacer).toHaveLength(20);
      expect(iupacMatches("NGG", g.pam)).toBe(true);
      expect(g.start).toBeGreaterThanOrEqual(5130);
      expect(g.end).toBeLessThanOrEqual(5850);
      expect(g.onTargetScore).toBeGreaterThanOrEqual(0);
      expect(g.onTargetScore).toBeLessThanOrEqual(100);
      expect(g.specificityScore).toBeGreaterThanOrEqual(0);
      expect(g.specificityScore).toBeLessThanOrEqual(100);
      expect(g.gcPercent).toBeGreaterThanOrEqual(20);
      expect(g.gcPercent).toBeLessThanOrEqual(80);
      expect(g.hasPolyT).toBe(false);
      expect(g.spacer.includes("TTTT")).toBe(false);

      // Verify exact sequence match against construct
      const genomicSlice = PET28A_EGFP_CONSTRUCT.sequence.slice(g.start, g.end);
      expect(g.strand === 1 ? genomicSlice : reverseComplement(genomicSlice, false)).toBe(
        g.spacer,
      );

      // Verify cut position is 3 bp upstream of PAM
      if (g.strand === 1) {
        expect(g.cutPosition).toBe(g.start + 17);
      } else {
        expect(g.cutPosition).toBe(g.start + 3);
      }

      // Verify pX330_BbsI cloning duplex oligos & smart U6 G-prepend rule
      expect(g.cloningOligos).toBeDefined();
      const oligos = g.cloningOligos!;
      expect(oligos.vector).toBe("pX330_BbsI");
      expect(oligos.forward.startsWith("CACCG")).toBe(true);
      expect(oligos.reverse.startsWith("AAAC")).toBe(true);
      expect(oligos.reverse.endsWith("C")).toBe(true);

      if (g.spacer.startsWith("G")) {
        expect(oligos.forward).toBe(`CACC${g.spacer}`);
        expect(oligos.reverse).toBe(`AAAC${reverseComplement(g.spacer, false)}`);
      } else {
        expect(oligos.forward).toBe(`CACCG${g.spacer}`);
        expect(oligos.reverse).toBe(`AAAC${reverseComplement(g.spacer, false)}C`);
      }
    }

    // Verify both G-starting and non-G-starting spacers were tested for smart G-prepend
    expect(res.guides.some((g) => g.spacer.startsWith("G"))).toBe(true);
    expect(res.guides.some((g) => !g.spacer.startsWith("G"))).toBe(true);
  });

  it("supports lentiCRISPRv2_BsmBI and cloningVector='none'", () => {
    const lenti = designCrisprGuides(PET28A_EGFP_CONSTRUCT, {
      casEnzyme: "SpCas9",
      targetFeatureName: "eGFP",
      cloningVector: "lentiCRISPRv2_BsmBI",
      maxGuides: 5,
    });
    expect(lenti.guides[0].cloningOligos?.vector).toBe("lentiCRISPRv2_BsmBI");
    expect(lenti.guides[0].cloningOligos?.forward.startsWith("CACCG")).toBe(true);

    const none = designCrisprGuides(PET28A_EGFP_CONSTRUCT, {
      casEnzyme: "SpCas9",
      targetFeatureName: "eGFP",
      cloningVector: "none",
      maxGuides: 5,
    });
    expect(none.guides[0].cloningOligos).toBeUndefined();
  });

  it("designs Cas12a (TTTV 5'-PAM) guides with 23-nt spacers and accurate cut positions", () => {
    const res = designCrisprGuides(PET28A_EGFP_CONSTRUCT, {
      casEnzyme: "Cas12a",
      targetFeatureName: "eGFP",
      maxGuides: 20,
    });

    expect(res.casEnzyme).toBe("Cas12a");
    expect(res.guides.length).toBeGreaterThan(0);

    for (const g of res.guides) {
      expect(g.spacer).toHaveLength(23);
      expect(iupacMatches("TTTV", g.pam)).toBe(true);
      expect(g.onTargetScore).toBeGreaterThanOrEqual(0);
      expect(g.onTargetScore).toBeLessThanOrEqual(100);

      // Verify 5'-PAM genomic position
      if (g.strand === 1) {
        expect(PET28A_EGFP_CONSTRUCT.sequence.slice(g.start - 4, g.start)).toBe(g.pam);
        expect(g.cutPosition).toBe(g.start + 18);
      } else {
        const revPam = reverseComplement(
          PET28A_EGFP_CONSTRUCT.sequence.slice(g.end, g.end + 4),
          false,
        );
        expect(revPam).toBe(g.pam);
        expect(g.cutPosition).toBe(g.start + 5);
      }
    }
  });

  it("supports all 5 Cas enzymes (SpCas9, SaCas9, Cas12a, SpRY, xCas9)", () => {
    const enzymes: Array<{ id: CasEnzymeType; pam: string; len: number }> = [
      { id: "SpCas9", pam: "NGG", len: 20 },
      { id: "SaCas9", pam: "NNGRRT", len: 21 },
      { id: "Cas12a", pam: "TTTV", len: 23 },
      { id: "SpRY", pam: "NRN", len: 20 },
      { id: "xCas9", pam: "NG", len: 20 },
    ];

    for (const enz of enzymes) {
      const res = designCrisprGuides(PET28A_EGFP_CONSTRUCT, {
        casEnzyme: enz.id,
        targetFeatureName: "eGFP",
        maxGuides: 5,
      });
      expect(res.guides.length).toBeGreaterThan(0);
      for (const g of res.guides) {
        expect(g.spacer).toHaveLength(enz.len);
        expect(iupacMatches(enz.pam, g.pam)).toBe(true);
      }
    }
  });

  it("excludes Pol III TTTT termination tracts by default and allows them when excludePolyT=false", () => {
    // Construct with an explicit TTTT spacer adjacent to AGG PAM
    const polyTConstruct: Construct = {
      ...PET28A_EGFP_CONSTRUCT,
      id: "poly-t-test",
      name: "polyT",
      topology: "linear",
      sequence: "GGCGACCGGTTTTAACCGGCCAGGTTAA",
      features: [],
    };

    const filtered = designCrisprGuides(polyTConstruct, {
      casEnzyme: "SpCas9",
      excludePolyT: true,
      minGcPercent: 0,
      maxGcPercent: 100,
    });
    expect(filtered.guides.every((g) => !g.hasPolyT)).toBe(true);

    const unfiltered = designCrisprGuides(polyTConstruct, {
      casEnzyme: "SpCas9",
      excludePolyT: false,
      minGcPercent: 0,
      maxGcPercent: 100,
    });
    expect(unfiltered.guides.some((g) => g.hasPolyT)).toBe(true);
  });

  it("annotates CBE (C->T) and ABE (A->G) base-editing windows (positions 4-8) with CDS amino acid predictions", () => {
    const res = designCrisprGuides(PET28A_EGFP_CONSTRUCT, {
      casEnzyme: "SpCas9",
      targetFeatureName: "eGFP",
      includeBaseEditing: true,
      maxGuides: 25,
    });

    let cbeHits = 0;
    let abeHits = 0;

    for (const g of res.guides) {
      expect(g.baseEditingHits).toBeDefined();
      for (const hit of g.baseEditingHits!) {
        expect(hit.spacerPosition).toBeGreaterThanOrEqual(4);
        expect(hit.spacerPosition).toBeLessThanOrEqual(8);
        expect(hit.aaChange).toBeDefined();
        expect(hit.aaChange).toMatch(/^[A-Z*]\d+[A-Z*]$/);

        const genomicBase = PET28A_EGFP_CONSTRUCT.sequence[hit.constructPosition];
        if (hit.editor === "CBE") {
          cbeHits++;
          expect(hit.refBase).toBe("C");
          expect(hit.editedBase).toBe("T");
          expect(g.strand === 1 ? genomicBase : reverseComplement(genomicBase, false)).toBe("C");
        } else {
          abeHits++;
          expect(hit.refBase).toBe("A");
          expect(hit.editedBase).toBe("G");
          expect(g.strand === 1 ? genomicBase : reverseComplement(genomicBase, false)).toBe("A");
        }
      }
    }

    expect(cbeHits).toBeGreaterThan(10);
    expect(abeHits).toBeGreaterThan(10);
  });

  it("penalizes local off-target hits elsewhere on the construct and flags self-complementarity", () => {
    const spacer = "GTGAACCGCATCGAGCTGAA";
    const dupConstruct: Construct = {
      ...PET28A_EGFP_CONSTRUCT,
      id: "offtarget-test",
      name: "DupTest",
      topology: "circular",
      // Include two identical spacer+AGG sites plus a unique spacer+AGG site
      sequence:
        `AAAA${spacer}GGG` +
        "CCCTATAGCGATCGATCGAT" +
        `TTTT${spacer}AGG` +
        "GCTAGCTACGATCGTACGAT" +
        "CGAACATGCTACGACTGCATAGG" +
        "ATGCATGCATGC",
      features: [],
    };

    const res = designCrisprGuides(dupConstruct, {
      casEnzyme: "SpCas9",
      minGcPercent: 20,
      maxGcPercent: 80,
      maxGuides: 50,
    });

    const dupGuide = res.guides.find((g) => g.spacer === spacer);
    const uniqueGuide = res.guides.find((g) => g.spacer === "CGAACATGCTACGACTGCAT");
    expect(dupGuide).toBeDefined();
    expect(uniqueGuide).toBeDefined();
    expect(dupGuide!.specificityScore).toBeLessThan(60); // exact duplicate -> ~50
    expect(uniqueGuide!.specificityScore).toBe(100);

    // Self-complementarity check: strong palindromic stem-loop vs clean spacer
    const hairpinScore = computeSelfComplementarityScore("GCGCGTAAAAACGCGCATGG", "SpCas9");
    const cleanScore = computeSelfComplementarityScore("GACCACTACCAGCAGAACAC", "SpCas9");
    expect(hairpinScore).toBeGreaterThan(cleanScore);
  });

  it("detects circular origin-wrapping guides on circular constructs", () => {
    // Place an NGG PAM right after origin 0 with spacer spanning [len-15..len) + [0..5)
    const circularConstruct: Construct = {
      ...PET28A_EGFP_CONSTRUCT,
      id: "circular-wrap-test",
      name: "WrapTest",
      topology: "circular",
      sequence: "GCTATAGGCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCGACGATCGTACGTAG",
      features: [],
    };

    const res = designCrisprGuides(circularConstruct, {
      casEnzyme: "SpCas9",
      minGcPercent: 0,
      maxGcPercent: 100,
      maxGuides: 50,
    });

    // At s = 40 (len = 55), spacer is [40..55) + [0..5) = "GACGATCGTACGTAGGCTAT", PAM = [5..8) = "AGG"
    const wrapping = res.guides.find((g) => g.start === 40 && g.strand === 1);
    expect(wrapping).toBeDefined();
    expect(wrapping!.end).toBe(5);
    expect(wrapping!.pam).toBe("AGG");
    expect(wrapping!.spacer).toBe("GACGATCGTACGTAGGCTAT");
  });
});
