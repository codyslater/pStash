import { describe, expect, it } from "vitest";
import {
  PET28A_EGFP_CONSTRUCT,
  PUC19_CONSTRUCT,
  PX330_CAS9_CONSTRUCT,
} from "../fixtures/starter-plasmids";
import { replaceRange, rotateOrigin } from "../sequence/operations";
import type { Construct } from "../types/construct";
import { autoAnnotateConstruct, type FeatureTemplate } from "./index";

function stripFeatures(construct: Construct): Construct {
  return {
    ...construct,
    features: [],
  };
}

describe("annotation/auto-annotate", () => {
  it("auto-annotates AmpR, ori, and lacZ on bare pUC19 sequence", () => {
    const barePuc19 = stripFeatures(PUC19_CONSTRUCT);
    const result = autoAnnotateConstruct(barePuc19);

    expect(result.newFeatures.length).toBeGreaterThanOrEqual(3);
    const names = result.newFeatures.map((f) => f.name.toLowerCase());

    expect(names.some((n) => n.includes("ampr") || n.includes("bla"))).toBe(true);
    expect(names.some((n) => n.includes("ori") || n.includes("cole1") || n.includes("puc"))).toBe(
      true,
    );
    expect(names.some((n) => n.includes("lacz"))).toBe(true);

    // Non-redundant: AmpR should not be annotated twice at the same locus
    const amprHits = result.newFeatures.filter(
      (f) => f.type === "resistance" && f.name.toLowerCase().includes("ampr"),
    );
    expect(amprHits).toHaveLength(1);
  });

  it("auto-annotates T7 promoter, eGFP, and KanR on bare pET28a-eGFP", () => {
    const barePet = stripFeatures(PET28A_EGFP_CONSTRUCT);
    const result = autoAnnotateConstruct(barePet);

    const names = result.newFeatures.map((f) => f.name.toLowerCase());
    expect(names.some((n) => n.includes("t7") && n.includes("promoter"))).toBe(true);
    expect(names.some((n) => n.includes("egfp") || n.includes("gfp"))).toBe(true);
    expect(names.some((n) => n.includes("kanr"))).toBe(true);
    expect(names.some((n) => n.includes("6xhis") || n.includes("his"))).toBe(true);
  });

  it("auto-annotates key features on bare pX330-Cas9", () => {
    const barePx330 = stripFeatures(PX330_CAS9_CONSTRUCT);
    const result = autoAnnotateConstruct(barePx330);

    const names = result.newFeatures.map((f) => f.name.toLowerCase());
    expect(names.some((n) => n.includes("u6"))).toBe(true);
    expect(names.some((n) => n.includes("ampr"))).toBe(true);
    expect(names.some((n) => n.includes("bgh") || n.includes("polya"))).toBe(true);
  });

  it("supports >=95% fuzzy matching (1-2 bp mutations), circular wrap-around features, and custom feature libraries", () => {
    // 1. Introduce 2 point mutations inside eGFP on pET28a-eGFP (720 bp -> 99.7% identity)
    const egfpFeat = PET28A_EGFP_CONSTRUCT.features.find((f) => f.name === "eGFP")!;
    const s = egfpFeat.segments[0].start;
    let mutated = stripFeatures(PET28A_EGFP_CONSTRUCT);
    mutated = replaceRange(mutated, s + 100, s + 101, mutated.sequence[s + 100] === "A" ? "G" : "A");
    mutated = replaceRange(mutated, s + 300, s + 301, mutated.sequence[s + 300] === "C" ? "T" : "C");

    const fuzzyRes = autoAnnotateConstruct(mutated, { minIdentity: 0.95 });
    const egfpHit = fuzzyRes.hits.find((h) => h.name.toLowerCase().includes("egfp"));
    expect(egfpHit).toBeDefined();
    expect(egfpHit!.mismatches).toBeGreaterThanOrEqual(2);
    expect(egfpHit!.identity).toBeGreaterThanOrEqual(0.95);

    // 2. Rotate pUC19 origin directly into the middle of AmpR and verify circular wrap-around detection!
    const rotatedBare = stripFeatures(rotateOrigin(PUC19_CONSTRUCT, 2000));
    const wrapRes = autoAnnotateConstruct(rotatedBare);
    const wrappedAmpR = wrapRes.hits.find(
      (h) => h.type === "resistance" && h.name.toLowerCase().includes("ampr"),
    );
    expect(wrappedAmpR).toBeDefined();
    expect(wrappedAmpR!.wrapsOrigin).toBe(true);
    expect(wrappedAmpR!.segments).toHaveLength(2);

    // 3. Nested features preserved (e.g. custom 6xHis tag nested inside custom fusion CDS)
    const fusionSeq = PET28A_EGFP_CONSTRUCT.sequence.slice(5070, 5850);
    const hisSeq = PET28A_EGFP_CONSTRUCT.sequence.slice(5082, 5100);
    const customLib: FeatureTemplate[] = [
      {
        id: "custom-fusion",
        name: "MyHisFusion",
        type: "CDS",
        sequence: fusionSeq,
        color: "#22C55E",
      },
      {
        id: "custom-his",
        name: "My6xHisTag",
        type: "tag",
        sequence: hisSeq,
        color: "#14B8A6",
      },
    ];
    const nestedRes = autoAnnotateConstruct(stripFeatures(PET28A_EGFP_CONSTRUCT), {
      featureLibrary: customLib,
    });
    expect(nestedRes.newFeatures.map((f) => f.name)).toContain("MyHisFusion");
    expect(nestedRes.newFeatures.map((f) => f.name)).toContain("My6xHisTag");
  });

  it("preserves existing annotations without duplicating them when preserveExisting is true", () => {
    const res = autoAnnotateConstruct(PUC19_CONSTRUCT, { preserveExisting: true });
    // Should not add a duplicate AmpR since pUC19 already has AmpR
    const amprCount = res.construct.features.filter(
      (f) => f.type === "resistance" && f.name.toLowerCase().includes("ampr"),
    ).length;
    expect(amprCount).toBe(1);
  });

  it("handles 1-bp indels and partial promoter matches at >=95% identity", () => {
    // 1-bp deletion inside AmpR (861 bp -> 860 bp, ~99.88% identity)
    const ampr = PUC19_CONSTRUCT.features.find((f) => f.name === "AmpR")!;
    const mid = Math.floor((ampr.segments[0].start + ampr.segments[0].end) / 2);
    const barePuc = stripFeatures(PUC19_CONSTRUCT);
    const withIndel: Construct = {
      ...barePuc,
      sequence: barePuc.sequence.slice(0, mid) + barePuc.sequence.slice(mid + 1),
    };
    const indelRes = autoAnnotateConstruct(withIndel, { minIdentity: 0.95 });
    const amprHit = indelRes.hits.find(
      (h) => h.type === "resistance" && h.name.toLowerCase().includes("ampr"),
    );
    expect(amprHit).toBeDefined();
    expect(amprHit!.identity).toBeGreaterThanOrEqual(0.95);

    // Partial promoter (90% of a 50 bp custom promoter sequence)
    const fullProm = "TTGACAATTAATCATCGGCTCGTATAATGTGTGGAATTGTGAGCGGATAA";
    const partialProm = fullProm.slice(0, 45); // 90% coverage
    const partialConstruct: Construct = {
      ...barePuc,
      topology: "linear",
      sequence: "CCCCCCCCCC" + partialProm + "GGGGGGGGGG",
    };
    const partialRes = autoAnnotateConstruct(partialConstruct, {
      featureLibrary: [
        {
          id: "test-tac-prom",
          name: "tac promoter",
          type: "promoter",
          sequence: fullProm,
          color: "#F59E0B",
        },
      ],
      minIdentity: 0.95,
      minCoverage: 0.85,
    });
    expect(partialRes.hits).toHaveLength(1);
    expect(partialRes.hits[0].name).toBe("tac promoter");
    expect(partialRes.hits[0].coverage).toBeGreaterThanOrEqual(0.85);
    expect(partialRes.hits[0].identity).toBe(1);
  });
});
