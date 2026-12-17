import { describe, expect, it } from "vitest";
import { PET28A_EGFP_CONSTRUCT } from "../fixtures/starter-plasmids";
import { iupacMatches, reverseComplement } from "../sequence/iupac";
import type { Construct } from "../types/construct";
import type { CasEnzymeType } from "../types/crispr";
import {
  computeSelfComplementarityScore,
  designCas13Guides,
  designCrisprGuides,
  quantifyAmpliconNgs,
} from "./index";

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

describe("Phase A Fixes H3.4 & H3.5 — Amplicon NGS HDR Repetitive Flank / winStart Insertion & Cas13 Wrap -1 CDS", () => {
  it("H3.4: avoids premature rightAnchor truncation on C*20 flanks and captures insertions at refCursor === winStart", () => {
    const upstream = "AGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTCAGTC"; // 76 bp
    const spacer = "GAGTCCGAGCAGAAGAACAA"; // 20 bp -> placed at [76..96), cut = 93, win = [83..103)
    // Tail of [83..103) ends with "CCCCCCC" (7 C's at [96..103)) followed immediately by C*20 downstream flank
    const winTailC = "CCCCCCC";
    const polyCFlank = "C".repeat(20);
    const tailUnique = "TTGGCCAATTGGCCAATTGGCCAA";

    // Case 1: C*20 followed by unique downstream bases
    const refWithTail = upstream + spacer + winTailC + polyCFlank + tailUnique;
    // HDR edits bases inside [83..96) (at index 90..94: "GAAC" -> "TTGG")
    const hdrWithTail =
      refWithTail.slice(0, 90) + "TTGG" + refWithTail.slice(94);

    const resTail = quantifyAmpliconNgs([refWithTail, hdrWithTail], {
      referenceAmplicon: refWithTail,
      guideSpacer: spacer,
      hdrAmplicon: hdrWithTail,
    });
    expect(resTail.alignedReads).toBe(2);
    expect(resTail.unmodifiedPct).toBeCloseTo(50, 0);
    expect(resTail.hdrPct).toBeCloseTo(50, 0);
    expect(resTail.nhejPct).toBe(0);

    // Case 2: Reference ends right after C*20 (pure homopolymer downstream tail)
    const refPureC = upstream + spacer + winTailC + polyCFlank;
    const hdrPureC = refPureC.slice(0, 90) + "TTGG" + refPureC.slice(94);
    const resPureC = quantifyAmpliconNgs([hdrPureC, hdrPureC], {
      referenceAmplicon: refPureC,
      guideSpacer: spacer,
      hdrAmplicon: hdrPureC,
    });
    expect(resPureC.alignedReads).toBe(2);
    expect(resPureC.hdrPct).toBe(100);
    expect(resPureC.nhejPct).toBe(0);

    // Case 3: 4-bp insertion right at refCursor === winStart (index 83)
    const refStd = PET28A_EGFP_CONSTRUCT.sequence.slice(200, 380); // 180 bp
    const stdSpacer = refStd.slice(70, 90); // cut = 87, winStart = 77, winEnd = 97
    const insAtWinStart = refStd.slice(0, 77) + "ACGT" + refStd.slice(77);

    // As NHEJ indel
    const resNhej = quantifyAmpliconNgs([insAtWinStart], {
      referenceAmplicon: refStd,
      guideSpacer: stdSpacer,
    });
    expect(resNhej.alignedReads).toBe(1);
    expect(resNhej.unmodifiedPct).toBe(0);
    expect(resNhej.nhejPct).toBe(100);
    expect(resNhej.frameshiftPct).toBe(100);
    expect(resNhej.topAlleles[0].classification).toBe("nhej_indel");

    // As HDR template insertion at winStart
    const resHdrWinStart = quantifyAmpliconNgs([refStd, insAtWinStart], {
      referenceAmplicon: refStd,
      guideSpacer: stdSpacer,
      hdrAmplicon: insAtWinStart,
    });
    expect(resHdrWinStart.alignedReads).toBe(2);
    expect(resHdrWinStart.unmodifiedPct).toBeCloseTo(50, 0);
    expect(resHdrWinStart.hdrPct).toBeCloseTo(50, 0);
    expect(resHdrWinStart.nhejPct).toBe(0);
  });

  it("H3.5: resolves circular origin-wrapping targetStart > targetEnd onto -1 strand CDS features in designCas13Guides", () => {
    // 80-bp circular construct with -1 strand origin-wrapping CDS [51..21) (50 bp)
    const senseCoding50 = "ATGGCTAGCGAGTTCCTGAAGCCCTAGATCTACCGATTCAAGGCTGGTAA";
    expect(senseCoding50.length).toBe(50);
    const revWrap50 = reverseComplement(senseCoding50, false); // [51..80) = 29 bp + [0..21) = 21 bp
    const head21 = revWrap50.slice(29);
    const tail29 = revWrap50.slice(0, 29);
    const mid30 = "ACGTACGTACGTACGTACGTACGTACGTAC";
    const circSeq = head21 + mid30 + tail29;
    expect(circSeq.length).toBe(80);

    const circWrapConstruct: Construct = {
      ...PET28A_EGFP_CONSTRUCT,
      id: "cas13-wrap-rev",
      name: "Cas13WrapRev",
      topology: "circular",
      sequence: circSeq,
      features: [
        {
          id: "f-wrap-rev",
          name: "WrapRev",
          type: "CDS",
          strand: -1,
          segments: [{ start: 51, end: 21 }],
          color: "#EF4444",
        },
      ],
    };

    const byName = designCas13Guides(circWrapConstruct, {
      casEnzyme: "RfxCas13d",
      targetFeatureName: "WrapRev",
      maxGuides: 50,
    });
    const byRange = designCas13Guides(circWrapConstruct, {
      casEnzyme: "RfxCas13d",
      targetStart: 51,
      targetEnd: 21,
      maxGuides: 50,
    });

    expect(byName.guides.length).toBeGreaterThan(0);
    expect(byRange.guides.length).toBe(byName.guides.length);
    expect(byRange.guides[0].strand).toBe(-1);
    expect(byRange.guides[0].spacer).toBe(byName.guides[0].spacer);
    // Antisense crRNA spacer must match reverse complement of sense mRNA target
    expect(senseCoding50.replace(/T/g, "U")).toContain(byRange.guides[0].cas13.targetMrna);

    // Sub-range wrapping origin inside WrapRev ([55..15)) must also stay on -1 strand
    const bySubRange = designCas13Guides(circWrapConstruct, {
      casEnzyme: "RfxCas13d",
      targetStart: 55,
      targetEnd: 15,
      maxGuides: 50,
    });
    expect(bySubRange.guides.length).toBeGreaterThan(0);
    expect(bySubRange.guides.every((g) => g.strand === -1)).toBe(true);
    expect(
      bySubRange.guides.every((g) =>
        senseCoding50.replace(/T/g, "U").includes(g.cas13.targetMrna),
      ),
    ).toBe(true);

    // Multi-segment origin-split -1 CDS [{ start: 51, end: 80 }, { start: 0, end: 21 }]
    const splitConstruct: Construct = {
      ...circWrapConstruct,
      features: [
        {
          id: "f-split-rev",
          name: "SplitWrapRev",
          type: "CDS",
          strand: -1,
          segments: [
            { start: 51, end: 80 },
            { start: 0, end: 21 },
          ],
          color: "#EF4444",
        },
      ],
    };
    const bySplitRange = designCas13Guides(splitConstruct, {
      casEnzyme: "RfxCas13d",
      targetStart: 51,
      targetEnd: 21,
      maxGuides: 50,
    });
    expect(bySplitRange.guides.length).toBe(byName.guides.length);
    expect(bySplitRange.guides[0].strand).toBe(-1);
    expect(bySplitRange.guides[0].spacer).toBe(byName.guides[0].spacer);
  });
});
