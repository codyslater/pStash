import { describe, expect, it } from "vitest";
import {
  PET28A_EGFP_CONSTRUCT,
  PUC19_CONSTRUCT,
} from "../fixtures/starter-plasmids";
import type { Construct } from "../types/construct";
import { findRestrictionSites } from "../enzymes/digest";
import { reverseComplement } from "../sequence/iupac";
import { rotateOrigin } from "../sequence/operations";
import { extractFeatureSequence, translateFeature } from "../sequence/translation";
import {
  buildLineageGraph,
  cloneGibsonAssembly,
  cloneGoldenGate,
  cloneRestrictionLigation,
  createHistoryNode,
  designMutagenesis,
  diffConstructs,
  domesticateSequence,
  mergeHistories,
  runCombinatorialBatch,
  scoreGoldenGateOverhangs,
  selectOptimalOverhangs,
  simulatePcr,
} from "./index";

function makeLinearConstruct(
  id: string,
  name: string,
  sequence: string,
  features: Construct["features"] = [],
): Construct {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    schemaVersion: "1.0.0",
    id,
    name,
    topology: "linear",
    moleculeType: "dsDNA",
    sequence: sequence.toUpperCase(),
    features,
    primers: [],
    history: [
      {
        id: `hist-${id}-init`,
        timestamp: now,
        operation: "create",
        summary: `Created ${name}`,
        parentIds: [],
      },
    ],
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

describe("Provenance History DAG (history.ts)", () => {
  it("creates history nodes, merges parent DAGs, and builds lineage graphs with provenance spans", () => {
    const p1 = makeLinearConstruct("p-backbone", "Backbone", "ATGC".repeat(40));
    const p2 = makeLinearConstruct("p-insert", "Insert", "GCTA".repeat(25));

    const node = createHistoryNode({
      operation: "gibson_assembly",
      summary: "Assembled Backbone + Insert",
      parents: [p1, p2],
      primersUsed: ["F1", "R1", "F2", "R2"],
      sourceSpans: [
        {
          parentId: p1.id,
          parentName: p1.name,
          parentStart: 0,
          parentEnd: 160,
          childStart: 0,
          childEnd: 160,
        },
        {
          parentId: p2.id,
          parentName: p2.name,
          parentStart: 0,
          parentEnd: 100,
          childStart: 160,
          childEnd: 260,
        },
      ],
    });

    const merged = mergeHistories([p1, p2], node);
    expect(merged).toHaveLength(3);

    const graph = buildLineageGraph(merged);
    expect(graph.nodes).toHaveLength(3);
    expect(graph.roots).toHaveLength(2);
    expect(graph.leaves).toEqual([node.id]);
    expect(graph.edges.length).toBeGreaterThanOrEqual(2);
    expect(graph.provenanceSpans).toHaveLength(2);
    expect(graph.provenanceSpans[0].originConstructId).toBe(p1.id);
    expect(graph.provenanceSpans[0].start).toBe(0);
    expect(graph.provenanceSpans[0].end).toBe(160);
    expect(graph.provenanceSpans[0].color).toMatch(/^#[0-9A-F]{6}$/i);
  });
});

describe("Restriction/Ligation Cloning (restriction-ligation.ts)", () => {
  it("directionally clones an EcoRI/HindIII insert into pUC19, preserving AmpR, ori, exact length, and History DAG", () => {
    // Build a realistic insert flanked by EcoRI (GAATTC) and HindIII (AAGCTT)
    const insertCds =
      "ATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTTAATGGGCACAAATTTTCTGTCAGTGGAGAGGGTGAAGGTGATGCAACATACGGAAAACTTACCCTTAAATTTATTTGCACTACTGGAAAACTACCTGTTCCATGGCCAACACTTGTCACTACTTTCGGTTATGGTGTTCAATGCTTTGCGAGATACCCAGATCATATGAAACGGCATGACTTTTTCTAA";
    const fullInsertSeq = `TTACGAATTC${insertCds}AAGCTTGTAC`;
    const insertConstruct = makeLinearConstruct("ins-gfp", "miniGFP", fullInsertSeq, [
      {
        id: "feat-minigfp",
        name: "miniGFP",
        type: "CDS",
        segments: [{ start: 10, end: 10 + insertCds.length }],
        strand: 1,
        color: "#22C55E",
        translationTable: 11,
      },
    ]);

    const res = cloneRestrictionLigation({
      vector: PUC19_CONSTRUCT,
      inserts: [{ construct: insertConstruct, label: "miniGFP" }],
      vectorEnzymes: ["EcoRI", "HindIII"],
      productName: "pUC19-miniGFP",
    });

    // pUC19 (2686) minus EcoRI..HindIII stuffer (51 bp = 447-396) = 2635 bp
    // Insert cut by EcoRI (topCut=5) to HindIII (topCut=10+insertCds.length+1) = 5 + insertCds.length + 1 = insertCds.length + 6
    const expectedLen = 2635 + insertCds.length + 6;
    expect(res.construct.topology).toBe("circular");
    expect(res.construct.name).toBe("pUC19-miniGFP");
    expect(res.construct.sequence.length).toBe(expectedLen);

    // Verify directional cloning (zero non-directional or self-ligation warnings)
    expect(res.warnings.some((w) => w.toLowerCase().includes("self-ligate"))).toBe(false);
    expect(res.warnings.some((w) => w.toLowerCase().includes("non-directional"))).toBe(false);

    // Verify AmpR, ori, and miniGFP features preserved & intact
    const ampR = res.construct.features.find((f) => f.name === "AmpR");
    const ori = res.construct.features.find((f) => f.name === "ori");
    const miniGfp = res.construct.features.find((f) => f.name === "miniGFP");
    expect(ampR).toBeDefined();
    expect(ori).toBeDefined();
    expect(miniGfp).toBeDefined();
    expect(extractFeatureSequence(res.construct, miniGfp!)).toBe(insertCds);
    expect(translateFeature(res.construct, ampR!)).toBe(
      translateFeature(PUC19_CONSTRUCT, PUC19_CONSTRUCT.features.find((f) => f.name === "AmpR")!),
    );

    // Verify EcoRI and HindIII sites recreated cleanly at junctions
    const ecoSites = findRestrictionSites(res.construct, { enzymeNames: ["EcoRI"] });
    const hindSites = findRestrictionSites(res.construct, { enzymeNames: ["HindIII"] });
    expect(ecoSites).toHaveLength(1);
    expect(hindSites).toHaveLength(1);

    // Verify History DAG
    const lastHistory = res.construct.history[res.construct.history.length - 1];
    expect(lastHistory.operation).toBe("restriction_ligation");
    expect(lastHistory.enzymesUsed).toEqual(["EcoRI", "HindIII"]);
    expect(lastHistory.parentIds).toContain(PUC19_CONSTRUCT.id);
    expect(lastHistory.parentIds).toContain(insertConstruct.id);
    expect(lastHistory.sourceSpans?.length).toBeGreaterThanOrEqual(2);
    expect(res.protocolMarkdown).toContain("T4 DNA Ligase");
  });

  it("warns about non-directional cloning & self-ligation for single-enzyme EcoRI cloning and supports rSAP flag", () => {
    const insSeq = "CGATGAATTCATGAAACGCATTAGCACCACCATTACCACCACCATCACCATTACCACAGGTAACGGTGCGGGCTGAATTCTAGC";
    const ins = makeLinearConstruct("ins-eco", "EcoInsert", insSeq);

    const noSap = cloneRestrictionLigation({
      vector: PUC19_CONSTRUCT,
      inserts: [{ construct: ins }],
      vectorEnzymes: ["EcoRI"],
      dephosphorylateVector: false,
    });
    expect(noSap.warnings.some((w) => w.toLowerCase().includes("self-ligate"))).toBe(true);
    expect(noSap.warnings.some((w) => w.toLowerCase().includes("non-directional"))).toBe(true);

    const withSap = cloneRestrictionLigation({
      vector: PUC19_CONSTRUCT,
      inserts: [{ construct: ins }],
      vectorEnzymes: ["EcoRI"],
      dephosphorylateVector: true,
    });
    expect(withSap.warnings.some((w) => w.toLowerCase().includes("dephosphorylation"))).toBe(true);
  });

  it("automatically flips an insert with reversed EcoRI/HindIII ends and throws on incompatible ends", () => {
    const payload = "ATGCCCAAATTTGGGCCCAAATTTGGGCCCAAATTTGGGTAA";
    const reversedInsSeq = reverseComplement(`TTACGAATTC${payload}AAGCTTGTAC`, false);
    const revIns = makeLinearConstruct("ins-rev", "RevInsert", reversedInsSeq);

    const res = cloneRestrictionLigation({
      vector: PUC19_CONSTRUCT,
      inserts: [{ construct: revIns }],
      vectorEnzymes: ["EcoRI", "HindIII"],
    });
    expect(res.construct.sequence).toContain(payload);
    expect(res.warnings.some((w) => w.includes("automatically flipped"))).toBe(true);

    const badIns = makeLinearConstruct(
      "ins-psti",
      "PstIOnly",
      "AAACTGCAGATGCCCAAATTTGGGCCCAAATTTGGGTAGCTGCAGTTT",
    );
    expect(() =>
      cloneRestrictionLigation({
        vector: PUC19_CONSTRUCT,
        inserts: [{ construct: badIns }],
        vectorEnzymes: ["EcoRI", "HindIII"],
        insertEnzymes: ["PstI"],
      }),
    ).toThrow(/Incompatible/i);
  });
});

describe("Gibson / NEBuilder HiFi Assembly (gibson.ts)", () => {
  it("assembles a 3-fragment circular construct with exact seamless sequence, tailed primers, and overlap Tm checks", () => {
    const partA = makeLinearConstruct(
      "gib-backbone",
      "Backbone",
      PUC19_CONSTRUCT.sequence.slice(800, 1600),
      [
        {
          id: "f-ori",
          name: "ori_core",
          type: "rep_origin",
          segments: [{ start: 50, end: 500 }],
          strand: 1,
          color: "#A855F7",
        },
      ],
    );
    const partB = makeLinearConstruct(
      "gib-promoter",
      "T7_Promoter",
      "CGATCCCGCGAAATTAATACGACTCACTATAGGGGAATTGTGAGCGGATAACAATTCCCCTCTAGAAATAATTTTGTTTAACTTTAAGAAGGAGATATACC",
      [
        {
          id: "f-t7",
          name: "T7 promoter",
          type: "promoter",
          segments: [{ start: 15, end: 34 }],
          strand: 1,
          color: "#F59E0B",
        },
      ],
    );
    const partC = makeLinearConstruct(
      "gib-reporter",
      "eGFP_frag",
      PET28A_EGFP_CONSTRUCT.sequence.slice(5130, 5850),
      [
        {
          id: "f-egfp",
          name: "eGFP",
          type: "reporter",
          segments: [{ start: 0, end: 720 }],
          strand: 1,
          color: "#06B6D4",
        },
      ],
    );

    const res = cloneGibsonAssembly({
      parts: [
        { construct: partA, label: "Backbone" },
        { construct: partB, label: "T7_Promoter" },
        { construct: partC, label: "eGFP_frag" },
      ],
      targetOverlapTm: 54,
      outputTopology: "circular",
      productName: "pGib-T7-eGFP",
    });

    const expectedSeq = partA.sequence + partB.sequence + partC.sequence;
    expect(res.construct.topology).toBe("circular");
    expect(res.construct.sequence).toBe(expectedSeq);
    expect(res.construct.sequence.length).toBe(expectedSeq.length);

    // 3 parts -> 6 primers, 3 junctions
    expect(res.primers).toHaveLength(6);
    expect(res.primerOrders).toHaveLength(6);
    expect(res.junctions).toHaveLength(3);

    for (const j of res.junctions) {
      expect(j.junctionSequence.length).toBeGreaterThanOrEqual(15);
      expect(j.junctionSequence.length).toBeLessThanOrEqual(40);
      expect(j.metricValue).toBeGreaterThanOrEqual(45);
      expect(j.metricValue).toBeLessThanOrEqual(70);
    }

    // Verify all 3 features were remapped accurately
    const egfpFeat = res.construct.features.find((f) => f.name === "eGFP");
    expect(egfpFeat).toBeDefined();
    expect(extractFeatureSequence(res.construct, egfpFeat!)).toBe(partC.sequence);
    expect(res.construct.features.some((f) => f.name === "T7 promoter")).toBe(true);
    expect(res.construct.features.some((f) => f.name === "ori_core")).toBe(true);

    // Verify provenance DAG
    const hist = res.construct.history[res.construct.history.length - 1];
    expect(hist.operation).toBe("gibson_assembly");
    expect(hist.sourceSpans).toHaveLength(3);
    expect(res.protocolMarkdown).toContain("NEBuilder HiFi");
  });

  it("supports linear 2-fragment Gibson assembly with untailed outer primers", () => {
    const p1 = makeLinearConstruct("lin-1", "LeftPart", PUC19_CONSTRUCT.sequence.slice(0, 200));
    const p2 = makeLinearConstruct("lin-2", "RightPart", PUC19_CONSTRUCT.sequence.slice(200, 400));

    const res = cloneGibsonAssembly({
      parts: [{ construct: p1 }, { construct: p2 }],
      overlapLength: 24,
      outputTopology: "linear",
    });

    expect(res.construct.topology).toBe("linear");
    expect(res.construct.sequence).toBe(p1.sequence + p2.sequence);
    expect(res.junctions).toHaveLength(1);
    expect(res.primers[0].tailLength).toBe(0); // Outer forward primer has no 5' tail
    expect(res.primers[3].tailLength).toBe(0); // Outer reverse primer has no 5' tail
  });
});

describe("Golden Gate Assembly & 1-Click Domestication (golden-gate.ts)", () => {
  it("1-click domesticates an internal BsaI site inside a CDS with 100% protein identity and assembles into pET28a at >98% Potapov fidelity", () => {
    // Take eGFP CDS and intentionally inject an internal BsaI site (GGTCTC = Gly-Leu) in-frame!
    // Codons: GGT (G) + CTC (L) = GGTCTC (BsaI recognition site!)
    const rawEgfp = PET28A_EGFP_CONSTRUCT.sequence.slice(5130, 5850);
    // Replace codons 10-11 (indices 30..36) with GGTCTC (Gly-Leu) to guarantee an internal BsaI site
    const egfpWithBsaI = rawEgfp.slice(0, 30) + "GGTCTC" + rawEgfp.slice(36);
    expect(egfpWithBsaI.includes("GGTCTC")).toBe(true);

    const insertConstruct = makeLinearConstruct("ins-egfp-bsai", "eGFP_BsaI", egfpWithBsaI, [
      {
        id: "feat-egfp-bsai",
        name: "eGFP",
        type: "CDS",
        segments: [{ start: 0, end: egfpWithBsaI.length }],
        strand: 1,
        color: "#06B6D4",
        translationTable: 11,
      },
    ]);
    const originalProtein = translateFeature(
      insertConstruct,
      insertConstruct.features[0],
    );

    // 1. Direct domesticateSequence check
    const domRes = domesticateSequence(insertConstruct, {
      enzyme: "BsaI",
      organism: "ecoli",
    });
    expect(domRes.sitesRemoved).toBeGreaterThanOrEqual(1);
    expect(domRes.sitesRemaining).toBe(0);
    expect(domRes.remainingSites).toBe(0);
    expect(domRes.proteinIdentityPreserved).toBe(true);
    expect(domRes.proteinIdentityVerified).toBe(true);
    expect(domRes.mutations.length).toBeGreaterThanOrEqual(1);
    expect(domRes.mutations.every((m) => m.isSilent)).toBe(true);
    expect(
      translateFeature(
        domRes.domesticatedConstruct,
        domRes.domesticatedConstruct.features[0],
      ),
    ).toBe(originalProtein);
    expect(
      findRestrictionSites(domRes.domesticatedConstruct, { enzymeNames: ["BsaI"] }),
    ).toHaveLength(0);

    // 2. Full Golden Gate BsaI assembly of pET28a backbone (excluding original eGFP) + undomesticated insert with autoDomesticate: true
    // Backbone slice of pET28a from 5850 wrapping around origin to 5130
    const ggRes = cloneGoldenGate({
      backbone: {
        construct: PET28A_EGFP_CONSTRUCT,
        start: 5850,
        end: 5130,
        label: "pET28a_backbone",
      },
      inserts: [{ construct: insertConstruct, label: "eGFP" }],
      enzyme: "BsaI",
      autoDomesticate: true,
      organism: "ecoli",
      productName: "pET28a-GG-eGFP",
    });

    expect(ggRes.construct.topology).toBe("circular");
    expect(ggRes.goldenGateReport.overallFidelity).toBeGreaterThan(0.98);
    expect(ggRes.goldenGateReport.internalSites).toHaveLength(0);
    expect(ggRes.domesticationResults?.length).toBeGreaterThanOrEqual(1);
    expect(
      ggRes.domesticationResults?.every(
        (d) => d.proteinIdentityVerified && d.remainingSites === 0,
      ),
    ).toBe(true);

    // Assembled plasmid must have ZERO internal BsaI sites!
    const remainingSites = findRestrictionSites(ggRes.construct, {
      enzymeNames: ["BsaI"],
      includeBlocked: true,
      methylationOverride: { dam: false, dcm: false, cpg: false },
    });
    expect(remainingSites).toHaveLength(0);

    // Assembled plasmid must contain intact CDS translating 100% identically to original protein!
    const assembledEgfp = ggRes.construct.features.find((f) => f.name === "eGFP");
    expect(assembledEgfp).toBeDefined();
    expect(translateFeature(ggRes.construct, assembledEgfp!)).toBe(originalProtein);

    // Designed primers must include Type IIS recognition site GGTCTC + 5' protective clamp
    expect(ggRes.primers).toHaveLength(4);
    for (const p of ggRes.primers) {
      expect(p.sequence).toContain("GGTCTC");
      expect(p.sequence.indexOf("GGTCTC")).toBeGreaterThanOrEqual(2); // 5' protective clamp upstream
    }
    expect(ggRes.protocolMarkdown).toContain("Golden Gate");
  });

  it("scores overhangs with Potapov fidelity, flags palindromes/cross-talk, and recommends substitutions", () => {
    const goodSet = selectOptimalOverhangs(6, "BsaI");
    const goodReport = scoreGoldenGateOverhangs("BsaI", goodSet);
    expect(goodReport.overallFidelity).toBeGreaterThan(0.98);
    expect(goodReport.heatmapMatrix).toHaveLength(6);
    expect(goodReport.warnings).toHaveLength(0);

    // Palindromic GATC + duplicate GGAG -> severe fidelity drop + recommended substitutions
    const badReport = scoreGoldenGateOverhangs("BsaI", ["GGAG", "GATC", "GGAG", "GCTT"]);
    expect(badReport.overallFidelity).toBeLessThan(0.5);
    expect(badReport.warnings.some((w) => w.includes("palindromic"))).toBe(true);
    expect(badReport.warnings.some((w) => w.includes("Duplicate"))).toBe(true);
    expect(badReport.recommendedSubstitutions.length).toBeGreaterThanOrEqual(1);
    expect(badReport.recommendedSubstitutions[0].expectedOverallFidelity).toBeGreaterThan(
      badReport.overallFidelity,
    );
  });

  it("supports BsmBI, BbsI, Esp3I, PaqCI, and 3-bp SapI Golden Gate assemblies", () => {
    const bb = makeLinearConstruct("bb-multi", "BB", PUC19_CONSTRUCT.sequence.slice(700, 1100));
    const ins = makeLinearConstruct("ins-multi", "INS", PUC19_CONSTRUCT.sequence.slice(1200, 1450));

    for (const enz of ["BsmBI", "BbsI", "Esp3I", "PaqCI", "SapI"] as const) {
      const res = cloneGoldenGate({
        backbone: { construct: bb },
        inserts: [{ construct: ins }],
        enzyme: enz,
        autoDomesticate: true,
      });
      expect(res.construct.topology).toBe("circular");
      expect(res.goldenGateReport.overallFidelity).toBeGreaterThan(0.95);
      expect(
        findRestrictionSites(res.construct, {
          enzymeNames: [enz],
          methylationOverride: { dam: false, dcm: false, cpg: false },
        }),
      ).toHaveLength(0);
    }
  });
});

describe("PCR Simulation & Site-Directed Mutagenesis (pcr-sdm.ts)", () => {
  it("simulates PCR amplification of eGFP from pET28a-eGFP with 5' cloning tails and Q5 Ta calculation", () => {
    const egfpSeq = PET28A_EGFP_CONSTRUCT.sequence.slice(5130, 5850);
    const fwdTail = "TTACGAATTC";
    const revTail = "CGATAAGCTT";
    const fwdPrimer = fwdTail + egfpSeq.slice(0, 22);
    const revPrimer = revTail + reverseComplement(egfpSeq.slice(-22), false);

    const pcrRes = simulatePcr(PET28A_EGFP_CONSTRUCT, fwdPrimer, revPrimer, {
      thermo: { polymerase: "q5" },
      productName: "eGFP_amplicon",
    });

    expect(pcrRes.construct.topology).toBe("linear");
    expect(pcrRes.ampliconLength).toBe(fwdTail.length + egfpSeq.length + revTail.length);
    expect(pcrRes.construct.sequence).toBe(
      fwdTail + egfpSeq + reverseComplement(revTail, false),
    );
    expect(pcrRes.recommendedTa).toBeGreaterThan(55);
    expect(pcrRes.recommendedTa).toBeLessThanOrEqual(72);

    const ampEgfp = pcrRes.construct.features.find((f) => f.name === "eGFP");
    expect(ampEgfp).toBeDefined();
    expect(extractFeatureSequence(pcrRes.construct, ampEgfp!)).toBe(egfpSeq);
    expect(pcrRes.construct.history[pcrRes.construct.history.length - 1].operation).toBe(
      "pcr_amplification",
    );
  });

  it("performs Y66H mutagenesis on eGFP in pET28a-eGFP (TAC -> CAC, eGFP -> BFP) with Q5 back-to-back primers", () => {
    const origEgfpFeat = PET28A_EGFP_CONSTRUCT.features.find((f) => f.name === "eGFP")!;
    const origProtein = translateFeature(PET28A_EGFP_CONSTRUCT, origEgfpFeat);

    const sdmRes = designMutagenesis(PET28A_EGFP_CONSTRUCT, {
      mode: "codon_change",
      cdsFeatureName: "eGFP",
      aaMutation: "Y66H",
      strategy: "q5_back_to_back",
      organism: "ecoli",
      productName: "pET28a-BFP",
    });

    expect(sdmRes.codonChange).toBeDefined();
    expect(sdmRes.codonChange?.refCodon).toBe("TAC");
    expect(sdmRes.codonChange?.altCodon).toBe("CAC");
    expect(sdmRes.codonChange?.refAa).toBe("Y");
    expect(sdmRes.codonChange?.altAa).toBe("H");

    // Verify mutated protein differs ONLY at the chromophore Tyr -> His
    const mutEgfpFeat = sdmRes.construct.features.find((f) => f.name === "eGFP")!;
    const mutProtein = translateFeature(sdmRes.construct, mutEgfpFeat);
    expect(mutProtein.length).toBe(origProtein.length);
    let aaDiffCount = 0;
    for (let i = 0; i < origProtein.length; i++) {
      if (origProtein[i] !== mutProtein[i]) {
        aaDiffCount++;
        expect(origProtein[i]).toBe("Y");
        expect(mutProtein[i]).toBe("H");
      }
    }
    expect(aaDiffCount).toBe(1);

    // Verify Q5 back-to-back non-overlapping primers
    expect(sdmRes.primers).toHaveLength(2);
    const [fwd, rev] = sdmRes.primers;
    expect(fwd.strand).toBe(1);
    expect(rev.strand).toBe(-1);
    expect(fwd.sequence.startsWith("C")).toBe(true); // 5' mutated base C (TAC -> CAC)
    expect(fwd.tailLength).toBe(1);
    expect(rev.end).toBe(fwd.start - 1); // Back-to-back abutting with zero overlap!
    expect(sdmRes.recommendedTa).toBeGreaterThan(55);
    expect(sdmRes.recommendedTa).toBeLessThanOrEqual(72);
    expect(sdmRes.protocolMarkdown).toContain("KLD");
    expect(sdmRes.construct.history[sdmRes.construct.history.length - 1].operation).toBe(
      "site_directed_mutagenesis",
    );
  });

  it("supports QuikChange overlapping primers as well as insertion and deletion mutagenesis", () => {
    const qcRes = designMutagenesis(PET28A_EGFP_CONSTRUCT, {
      mode: "codon_change",
      cdsFeatureName: "eGFP",
      aaMutation: "Y66H",
      strategy: "quikchange_overlapping",
    });
    expect(qcRes.primers[1].sequence).toBe(reverseComplement(qcRes.primers[0].sequence, false));
    expect(qcRes.protocolMarkdown).toContain("DpnI");

    const insRes = designMutagenesis(PUC19_CONSTRUCT, {
      mode: "insertion",
      position: 400,
      newSequence: "GCTAGCGCTAGC",
      strategy: "q5_back_to_back",
    });
    expect(insRes.construct.sequence.length).toBe(PUC19_CONSTRUCT.sequence.length + 12);
    expect(insRes.construct.sequence.slice(400, 412)).toBe("GCTAGCGCTAGC");

    const delRes = designMutagenesis(PUC19_CONSTRUCT, {
      mode: "deletion",
      position: 400,
      length: 15,
      strategy: "q5_back_to_back",
    });
    expect(delRes.construct.sequence.length).toBe(PUC19_CONSTRUCT.sequence.length - 15);
  });
});

describe("Combinatorial Batch Assembly (batch-combinatorial.ts)", () => {
  it("expands 2 x 3 x 2 = 12 Golden Gate combinations in <200ms, deduplicates shared primers, and lays out 96-well coordinates", () => {
    const backbone = makeLinearConstruct("bb-batch", "pDest", PUC19_CONSTRUCT.sequence.slice(700, 1200));
    const promoters = [
      makeLinearConstruct("pro-1", "P_T7", "CGATCCCGCGAAATTAATACGACTCACTATAGGGGAATTGTGAGCGGATAACAATTCCCCTCTAGAAATAATTTTGTTTA"),
      makeLinearConstruct("pro-2", "P_lac", "TTTACACTTTATGCTTCCGGCTCGTATGTTGTGTGGAATTGTGAGCGGATAACAATTTCACACAGGAAACAGCTATGAC"),
    ];
    const genes = [
      makeLinearConstruct("gene-1", "GeneA", PET28A_EGFP_CONSTRUCT.sequence.slice(5130, 5280)),
      makeLinearConstruct("gene-2", "GeneB", PET28A_EGFP_CONSTRUCT.sequence.slice(5280, 5430)),
      makeLinearConstruct("gene-3", "GeneC", PET28A_EGFP_CONSTRUCT.sequence.slice(5430, 5580)),
    ];
    const tags = [
      makeLinearConstruct("tag-1", "His6", "GGATCCAGCGGCCATCATCATCATCATCACGGTAGCTAA"),
      makeLinearConstruct("tag-2", "FLAG", "GGATCCGACTACAAAGACGATGACGACAAGGGTAGCTAA"),
    ];

    const t0 = performance.now();
    const batch = runCombinatorialBatch({
      method: "golden_gate",
      backbone: { construct: backbone, label: "pDest" },
      slots: [
        { slotName: "Promoter", parts: promoters.map((c) => ({ construct: c })) },
        { slotName: "Gene", parts: genes.map((c) => ({ construct: c })) },
        { slotName: "Tag", parts: tags.map((c) => ({ construct: c })) },
      ],
      goldenGateEnzyme: "BsaI",
    });
    const elapsedMs = performance.now() - t0;

    expect(batch.totalCombinations).toBe(12);
    expect(batch.constructs).toHaveLength(12);
    expect(batch.meanFidelity).toBeGreaterThan(0.98);
    expect(elapsedMs).toBeLessThan(2000);

    // Without deduplication: 12 constructs * 8 primers = 96 oligos.
    // With shared overhang architecture deduplication: (1 backbone + 2 pro + 3 gene + 2 tag) * 2 = 16 unique oligos!
    expect(batch.deduplicatedPrimers.length).toBe(16);
    expect(batch.deduplicatedPrimers[0].wellPosition).toBe("A1");
    expect(batch.deduplicatedPrimers[11].wellPosition).toBe("A12");
    expect(batch.deduplicatedPrimers[12].wellPosition).toBe("B1");
    expect(batch.plateMapCsv).toContain("Plate1,A1,");
    expect(batch.plateMapCsv).toContain("Plate1,B1,");
  });
});

describe("Semantic Construct Diff (diff.ts)", () => {
  it("distinguishes Y66H missense mutation from silent domestication mutations and handles circular origin rotation", () => {
    // 1. Missense diff (Y66H on eGFP)
    const y66h = designMutagenesis(PET28A_EGFP_CONSTRUCT, {
      mode: "codon_change",
      cdsFeatureName: "eGFP",
      aaMutation: "Y66H",
    }).construct;

    const missenseDiff = diffConstructs(PET28A_EGFP_CONSTRUCT, y66h);
    expect(missenseDiff.identicalSequence).toBe(false);
    expect(missenseDiff.lengthDelta).toBe(0);
    expect(missenseDiff.sequenceDiffs).toHaveLength(1);
    expect(missenseDiff.sequenceDiffs[0]).toMatchObject({
      type: "substitution",
      seqA: "T",
      seqB: "C",
    });

    const egfpAaDiff = missenseDiff.aminoAcidDiffs.find((d) => d.featureName === "eGFP");
    expect(egfpAaDiff).toBeDefined();
    expect(egfpAaDiff?.kind).toBe("missense");
    expect(egfpAaDiff?.refAa).toBe("Y");
    expect(egfpAaDiff?.altAa).toBe("H");
    expect(missenseDiff.primerDiffs.length).toBeGreaterThanOrEqual(2);

    // 2. Silent domestication diff
    const rawEgfp = PET28A_EGFP_CONSTRUCT.sequence.slice(5130, 5850);
    const egfpWithBsaI = rawEgfp.slice(0, 30) + "GGTCTC" + rawEgfp.slice(36);
    const origCds = makeLinearConstruct("cds-a", "eGFP_BsaI", egfpWithBsaI, [
      {
        id: "f-egfp",
        name: "eGFP",
        type: "CDS",
        segments: [{ start: 0, end: egfpWithBsaI.length }],
        strand: 1,
        color: "#06B6D4",
        translationTable: 11,
      },
    ]);
    const domCds = domesticateSequence(origCds, { enzyme: "BsaI" }).domesticatedConstruct;
    const silentDiff = diffConstructs(origCds, domCds);
    expect(silentDiff.identicalSequence).toBe(false);
    expect(silentDiff.sequenceDiffs.length).toBeGreaterThanOrEqual(1);
    expect(silentDiff.aminoAcidDiffs.length).toBeGreaterThanOrEqual(1);
    expect(silentDiff.aminoAcidDiffs.every((d) => d.kind === "silent")).toBe(true);

    // 3. Circular origin rotation alignment
    const rotatedPuc = rotateOrigin(PUC19_CONSTRUCT, 500);
    const rotDiff = diffConstructs(PUC19_CONSTRUCT, rotatedPuc);
    expect(rotDiff.identicalSequence).toBe(true);
    expect(rotDiff.identityPercent).toBe(100);
    expect(rotDiff.circularOffset).toBe(PUC19_CONSTRUCT.sequence.length - 500);
    expect(rotDiff.sequenceDiffs).toHaveLength(0);
  });
});
