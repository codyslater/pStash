import { describe, expect, it } from "vitest";
import {
  GATEWAY_ATT_SITES,
  PROTEASE_CATALOG,
  autoAnnotateConstruct,
  buildFeaturePack,
  computeChargeTitrationCurve,
  computeHydropathyProfile,
  digestProteinWithProteases,
  exportConstructPdf,
  ingestFeatureTsv,
  ingestFpbaseJson,
  parseFeaturePack,
  predictSecondaryStructure,
  simulateGatewayBP,
  simulateGatewayLR,
  simulateSeamlessHomology,
  simulateTopoTaCloning,
  type Construct,
} from "./index";
import { STARTER_PLASMIDS } from "./fixtures/starter-plasmids";

function makeConstruct(name: string, sequence: string, topology: "circular" | "linear" = "circular"): Construct {
  const now = new Date().toISOString();
  return {
    schemaVersion: "1.0.0",
    id: `test-${name}`,
    name,
    topology,
    moleculeType: "dsDNA",
    sequence: sequence.toUpperCase(),
    features: [],
    primers: [],
    history: [],
    alignments: [],
    metadata: {
      createdAt: now,
      updatedAt: now,
      sourceFormat: "pstash",
      methylation: { dam: true, dcm: true, cpg: false },
      tags: [],
    },
  };
}

describe("Phase 1 Parity Engines: Feature Packs, 6-Frame AA, Gateway, TOPO/TA, In-Fusion, Protein Studio & Vector PDF", () => {
  it("auto-annotates codon-optimized tags & CDSs via 6-frame protein matching + .pvpack ingestion", () => {
    // Construct containing P2A + 3xFLAG + TEV site encoded with non-canonical synonymous codons
    // P2A: ATNFSLLKQAGDVEENPGP
    const p2aAlt =
      "GCGACGAACTTTTCGCTGTTGAAACAAGCGGGCGACGTGGAGGAGAATCCAGGCCCG";
    // TEV: ENLYFQS
    const tevAlt = "GAGAATCTGTATTTCCAATCA";
    // HA: YPYDVPDYA
    const haAlt = "TATCCGTACGACGTCCCGGACTATGCG";
    const dummy = makeConstruct(
      "CodonOptTest",
      "ATG" + "GCT".repeat(10) + p2aAlt + "GGC".repeat(4) + tevAlt + haAlt + "TAA" + "ACGT".repeat(40),
    );

    const res = autoAnnotateConstruct(dummy, {
      enableProteinSearch: true,
      featureLibrary: [], // Force 6-frame protein search only!
    });

    const names = res.hits.map((h) => h.name);
    expect(names).toContain("P2A");
    expect(names).toContain("TEV cleavage site");
    expect(names).toContain("HA tag");
    const p2aHit = res.hits.find((h) => h.name === "P2A");
    expect(p2aHit?.matchMode).toBe("protein_6frame");
    expect(p2aHit?.identity).toBe(1);

    // Test FPbase JSON + TSV feature pack compilation & roundtrip parsing
    const fpTemplates = ingestFpbaseJson([
      {
        name: "mTurquoise2",
        slug: "mturquoise2",
        seq: "MVSKGEELFTGVVPILVELDGDVNGHKFSVSGEGEGDATYGKLTLKFICTTGKLPVPWPT",
        ex_max: 434,
        em_max: 474,
      },
    ]);
    const tsvEntries = ingestFeatureTsv(
      "name\ttype\tsequence\tdescription\tlicense\nMyCustomProm\tpromoter\tTTGACAATTAATCATCGGCTCGTATAATGTGTGGA\tSynthetic strong promoter\tMIT\n",
      "Lab-TSV",
    );
    const pack = buildFeaturePack({
      id: "lab-pack",
      name: "Lab Open Pack",
      version: "1.0.0",
      dnaFeatures: tsvEntries,
      proteinFeatures: fpTemplates,
    });
    const roundtripped = parseFeaturePack(JSON.stringify(pack));
    expect(roundtripped.stats.dnaCount).toBe(1);
    expect(roundtripped.stats.proteinCount).toBe(1);
  });

  it("simulates Gateway BP -> LR and MultiSite LR with att scar annotations and ccdB removal", () => {
    const pad = "ACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGT";
    const ccdB = "ATGCAGTTTAAGGTTTACACCTATAAAAGAGAGAGCCGTTATCGTCTGTTTGTGGATGTACAGAGTGATATTATTGACACGCCCGGGCGACGGATGGTG";
    const donor = makeConstruct(
      "pDONR221",
      pad + GATEWAY_ATT_SITES.attP1 + ccdB + GATEWAY_ATT_SITES.attP2 + pad,
    );
    const dest = makeConstruct(
      "pDEST17",
      pad + GATEWAY_ATT_SITES.attR1 + ccdB + GATEWAY_ATT_SITES.attR2 + pad,
    );
    const goi = makeConstruct(
      "eGFP_CDS",
      "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACGGCGACGTAAACGGCCACAAGTTCAGCGTGTCCGGCGAG",
      "linear",
    );

    const bpRes = simulateGatewayBP({
      insert: goi,
      donorVector: donor,
      addKozak: true,
    });
    expect(bpRes.reaction).toBe("BP");
    expect(bpRes.ccdBRemoved).toBe(true);
    expect(bpRes.primerOrders).toHaveLength(2);
    expect(bpRes.primerOrders[0].sequence).toContain(GATEWAY_ATT_SITES.attB1);
    expect(bpRes.construct.features.some((f) => f.name === "attL1")).toBe(true);
    expect(bpRes.construct.features.some((f) => f.name === "attL2")).toBe(true);
    expect(bpRes.construct.history[0]?.operation).toBe("gateway_recombination");

    const lrRes = simulateGatewayLR({
      entryClones: [bpRes.construct],
      destinationVector: dest,
    });
    expect(lrRes.reaction).toBe("LR");
    expect(lrRes.ccdBRemoved).toBe(true);
    expect(lrRes.construct.sequence).toContain(goi.sequence);
    expect(lrRes.construct.features.some((f) => f.name === "attB1")).toBe(true);
    expect(lrRes.construct.features.some((f) => f.name === "attB2")).toBe(true);

    // MultiSite LR (2 entry clones)
    const multiRes = simulateGatewayLR({
      entryClones: [bpRes.construct, bpRes.construct],
      destinationVector: dest,
    });
    expect(multiRes.reaction).toBe("MultiSite-LR");
    expect(multiRes.scarSites.map((s) => s.name)).toContain("attB4");
  });

  it("simulates Directional TOPO, TOPO TA, and ranks orientation-discriminating diagnostic enzymes", () => {
    const puc19 = STARTER_PLASMIDS.find((c) => c.name === "pUC19")!;
    const insert = makeConstruct(
      "AsymmetricInsert",
      "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGAATTCAAGCTTGACGGCGACGTAAACGGCCACAAGTTCAGCGTGTCCGGCGAG" +
        "GCT".repeat(120) +
        "GGATCC" +
        "ATG".repeat(30),
      "linear",
    );

    const dirTopo = simulateTopoTaCloning({
      mode: "directional_topo",
      insert,
      vector: puc19,
      orientation: "reverse", // Should force forward with warning!
    });
    expect(dirTopo.orientation).toBe("forward");
    expect(dirTopo.warnings.length).toBeGreaterThan(0);
    expect(dirTopo.primerOrders[0].sequence.startsWith("CACC")).toBe(true);
    expect(dirTopo.construct.sequence).toContain("CACC" + insert.sequence);
    expect(dirTopo.diagnosticEnzymes.length).toBeGreaterThan(0);

    const revTa = simulateTopoTaCloning({
      mode: "topo_ta",
      insert,
      vector: puc19,
      orientation: "reverse",
    });
    expect(revTa.orientation).toBe("reverse");
    expect(revTa.construct.history.at(-1)?.operation).toBe("topo_cloning");
  });

  it("simulates Takara In-Fusion (15 bp) and CPEC (62°C) seamless homology presets", () => {
    const puc19 = STARTER_PLASMIDS[0];
    const inf = simulateSeamlessHomology({
      method: "in_fusion",
      parts: [
        { construct: puc19, start: 0, end: 1200, label: "Backbone" },
        { construct: puc19, start: 1200, end: 2200, label: "Insert" },
      ],
    });
    expect(inf.construct.sequence.length).toBe(2200);
    expect(inf.protocolMarkdown).toContain("In-Fusion");

    const cpec = simulateSeamlessHomology({
      method: "cpec",
      parts: [
        { construct: puc19, start: 0, end: 1200, label: "Backbone" },
        { construct: puc19, start: 1200, end: 2200, label: "Insert" },
      ],
    });
    expect(cpec.protocolMarkdown).toContain("CPEC");
  });

  it("computes Protein Studio biophysical tracks, TM helices, titration curve, secondary structure & protease digest", () => {
    // Synthetic transmembrane + TEV + Thrombin fusion protein
    const tmHelix = "LLLLIIIIVVVVFFFFLLLLIII";
    const fusion = `MKKR${tmHelix}GGGGENLYFQSAAALVPRGSKKKDDDEEEWWWYYY`;
    const hydro = computeHydropathyProfile(fusion, 9);
    expect(hydro.scores).toHaveLength(fusion.length);
    expect(hydro.transmembraneHelices.length).toBeGreaterThanOrEqual(1);
    expect(hydro.hasSignalPeptideHeuristic).toBe(true);

    const titration = computeChargeTitrationCurve(fusion);
    expect(titration[0].ph).toBe(2);
    expect(titration[titration.length - 1].ph).toBe(12);
    expect(titration[0].netCharge).toBeGreaterThan(titration[titration.length - 1].netCharge);

    const ss = predictSecondaryStructure(fusion);
    expect(ss.states).toHaveLength(fusion.length);
    expect(ss.helixFraction + ss.sheetFraction + ss.coilFraction).toBeCloseTo(1, 2);

    expect(Object.keys(PROTEASE_CATALOG)).toContain("TEV");
    const digest = digestProteinWithProteases(fusion, ["TEV", "Thrombin"]);
    expect(digest.cuts).toHaveLength(2);
    expect(digest.fragments).toHaveLength(3);
    expect(digest.fragments.every((f) => f.molecularWeightKda > 0)).toBe(true);
  });

  it("exports a spec-compliant multi-page vector PDF 1.4 binary for any construct", () => {
    const pdfBytes = exportConstructPdf(STARTER_PLASMIDS[0]);
    expect(pdfBytes).toBeInstanceOf(Uint8Array);
    expect(pdfBytes.length).toBeGreaterThan(1500);
    const text = new TextDecoder("latin1").decode(pdfBytes);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("/Count 2");
    expect(text).toContain("xref");
    expect(text).toContain("%%EOF");
    expect(text).toContain(STARTER_PLASMIDS[0].name);
  });
});
