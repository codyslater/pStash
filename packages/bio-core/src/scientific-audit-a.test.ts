import { describe, expect, it } from "vitest";
import {
  REBASE_ENZYMES,
  computePotapovMatrix,
  getEnzyme,
  reverseComplementOverhang,
} from "@crackgene/bio-data";
import type { Construct, Feature } from "./types/construct";
import { reverseComplement } from "./sequence/iupac";
import {
  deleteRange,
  insertSequence,
  replaceRange,
  reverseComplementConstruct,
  rotateOrigin,
} from "./sequence/operations";
import { checkEditCdsImpact } from "./sequence/cds-impact";
import { findOrfs } from "./sequence/orfs";
import { extractFeatureSequence, translateFeature } from "./sequence/translation";
import { findRestrictionSites, simulateDigest } from "./enzymes/digest";
import { canLigate } from "./enzymes/overhangs";
import { checkDoubleDigestCompatibility } from "./enzymes/buffer-compat";
import { buildMethylationMasks, evaluateSiteMethylation } from "./enzymes/methylation";
import { optimizeCodons } from "./codon/optimizer";
import { cloneRestrictionLigation } from "./cloning/restriction-ligation";
import {
  cloneGoldenGate,
  domesticateSequence,
  scoreGoldenGateOverhangs,
  selectOptimalOverhangs,
} from "./cloning/golden-gate";
import { designMutagenesis, simulatePcr } from "./cloning/pcr-sdm";
import { diffConstructs } from "./cloning/diff";
import { extractPart } from "./cloning/utils";

function makeConstruct(
  overrides: Partial<Construct> & { sequence: string },
): Construct {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    schemaVersion: "1.0.0",
    id: overrides.id ?? "test-construct",
    name: overrides.name ?? "TestConstruct",
    topology: overrides.topology ?? "circular",
    moleculeType: overrides.moleculeType ?? "dsDNA",
    sequence: overrides.sequence,
    features: overrides.features ?? [],
    primers: overrides.primers ?? [],
    history: overrides.history ?? [],
    alignments: overrides.alignments ?? [],
    ...(overrides.crisprGuides ? { crisprGuides: overrides.crisprGuides } : {}),
    metadata: {
      createdAt: now,
      updatedAt: now,
      sourceFormat: "cgene",
      methylation: { dam: true, dcm: true, cpg: false },
      tags: [],
      ...(overrides.metadata ?? {}),
    },
  };
}

function makeFeature(
  overrides: Partial<Feature> & { id: string; name: string; segments: Feature["segments"] },
): Feature {
  return {
    type: overrides.type ?? "CDS",
    strand: overrides.strand ?? 1,
    color: overrides.color ?? "#3B82F6",
    ...overrides,
  };
}

describe("Bio-Core Scientific Audit Part A Regressions", () => {
  // =========================================================================
  // P0-1: Restriction ligation & digest fixes
  // =========================================================================
  describe("P0-1: Restriction ligation (3' overhang RC, inverted coords, topCut=0, wrapping merge)", () => {
    it("does not double-RC 3' non-palindromic overhangs when inverting a BstXI insert", () => {
      // Vector with BstXI site CCACGCACATGG (topCut=8, botCut=4, 3' overhang = GCAC)
      const vecSeq = "A".repeat(40) + "CCACGCACATGG" + "T".repeat(40);
      const vector = makeConstruct({
        id: "vec-bstxi",
        name: "VecBstXI",
        topology: "circular",
        sequence: vecSeq,
      });

      // Insert flanked by BstXI sites:
      // Left site: CCACGTGCATGG (oh=GTGC -> leftEnd=rc(GTGC)=GCAC)
      // Right site: CCACGCACATGG (oh=GCAC -> rightEnd=GCAC)
      // When flipped 180°, new leftEnd = GCAC (mates with vector rightEnd=GCAC? Wait: rc(GCAC)=GTGC!
      // For vector single-cut at CCACGCACATGG:
      //   backbone leftEnd = rc(GCAC) = GTGC, backbone rightEnd = GCAC.
      // For insert to mate in REVERSE orientation:
      //   flipped leftEnd (= orig rightEnd) must mate with backbone rightEnd (GCAC) -> orig rightEnd = GTGC!
      //   flipped rightEnd (= orig leftEnd) must mate with backbone leftEnd (GTGC) -> orig leftEnd = GCAC (i.e. site oh = GTGC)!
      // Therefore both insert sites have oh = GTGC: CCACGTGCATGG ... body ... CCACGTGCATGG!
      const insSeq = "TTT" + "CCACGTGCATGG" + "ATGAAACCCGGGTAA" + "CCACGTGCATGG" + "AAA";
      const insert = makeConstruct({
        id: "ins-bstxi",
        name: "InsBstXI",
        topology: "linear",
        sequence: insSeq,
      });

      const res = cloneRestrictionLigation({
        vector,
        inserts: [{ construct: insert }],
        vectorEnzymes: ["BstXI"],
        insertEnzymes: ["BstXI"],
        forceOrientation: "reverse",
      });

      // Expected right junction of flipped insert + vector left end wraps circular origin: CCAT + GCAC + ATGG = CCATGCACATGG
      const doubled = res.construct.sequence + res.construct.sequence;
      expect(doubled).toContain("CCATGCACATGG");
      expect(doubled).not.toContain("CCATGTGCATGG");
      // Both BstXI sites must be cleanly recreated on the product
      const productSites = findRestrictionSites(res.construct, {
        enzymeNames: ["BstXI"],
      });
      expect(productSites).toHaveLength(2);
    });

    it("preserves exact reading frame & primer coordinates on inverted 5'-overhang, 3'-overhang, and mixed 5'/blunt inserts", () => {
      // 1) 5' overhang (EcoRI: G^AATT_C)
      const ecoVec = makeConstruct({
        id: "vec-eco",
        name: "VecEco",
        sequence: "C".repeat(30) + "GAATTC" + "G".repeat(30),
      });
      // Insert: AAA + GAATTC + ATGGCCTAA (MA*) + GAATTC + TTT
      const ecoInsSeq = "AAA" + "GAATTC" + "ATGGCCTAA" + "GAATTC" + "TTT";
      const cdsStart = 3 + 6; // 9
      const ecoIns = makeConstruct({
        id: "ins-eco",
        name: "InsEco",
        topology: "linear",
        sequence: ecoInsSeq,
        features: [
          makeFeature({
            id: "cds-ma",
            name: "MiniCDS",
            segments: [{ start: cdsStart, end: cdsStart + 9 }],
            strand: 1,
          }),
        ],
        primers: [
          {
            id: "p-eco",
            name: "InsPrimer",
            sequence: "ATGGCCTAA",
            start: cdsStart,
            end: cdsStart + 9,
            strand: 1,
          },
        ],
      });

      const ecoRes = cloneRestrictionLigation({
        vector: ecoVec,
        inserts: [{ construct: ecoIns }],
        vectorEnzymes: ["EcoRI"],
        forceOrientation: "reverse",
      });

      const ecoCds = ecoRes.construct.features.find((f) => f.name === "MiniCDS")!;
      expect(ecoCds).toBeDefined();
      expect(ecoCds.strand).toBe(-1);
      expect(translateFeature(ecoRes.construct, ecoCds)).toBe("MA*");

      const ecoPrimer = ecoRes.construct.primers.find((p) => p.name === "InsPrimer")!;
      expect(ecoPrimer).toBeDefined();
      expect(ecoPrimer.strand).toBe(-1);
      expect(
        reverseComplement(ecoRes.construct.sequence.slice(ecoPrimer.start, ecoPrimer.end), false),
      ).toBe("ATGGCCTAA");

      // 2) 3' overhang (PstI: CTGCA^G)
      const pstVec = makeConstruct({
        id: "vec-pst",
        name: "VecPst",
        sequence: "C".repeat(30) + "CTGCAG" + "G".repeat(30),
      });
      const pstInsSeq = "AAA" + "CTGCAG" + "ATGGCCTAA" + "CTGCAG" + "TTT";
      const pstIns = makeConstruct({
        id: "ins-pst",
        name: "InsPst",
        topology: "linear",
        sequence: pstInsSeq,
        features: [
          makeFeature({
            id: "cds-pst",
            name: "PstCDS",
            segments: [{ start: 9, end: 18 }],
            strand: 1,
          }),
        ],
      });

      const pstRes = cloneRestrictionLigation({
        vector: pstVec,
        inserts: [{ construct: pstIns }],
        vectorEnzymes: ["PstI"],
        forceOrientation: "reverse",
      });

      const pstCds = pstRes.construct.features.find((f) => f.name === "PstCDS")!;
      expect(pstCds.strand).toBe(-1);
      expect(translateFeature(pstRes.construct, pstCds)).toBe("MA*");

      // 3) Mixed 5' (EcoRI) + blunt (EcoRV) inverted insert
      // Vector cut by EcoRV (blunt) on left, EcoRI (5' AATT) on right -> backbone rightEnd=blunt, leftEnd=5' AATT
      // Wait: to insert flipped EcoRI(left)-EcoRV(right) fragment:
      //   flipped leftEnd = EcoRV (blunt), flipped rightEnd = EcoRI (5' AATT)
      //   So backbone rightEnd must be blunt (EcoRV) and backbone leftEnd must be EcoRI (5' AATT).
      const mixVec = makeConstruct({
        id: "vec-mix",
        name: "VecMix",
        sequence: "C".repeat(30) + "GAATTC" + "A".repeat(40) + "GATATC" + "G".repeat(10),
        features: [
          makeFeature({
            id: "ori-mix",
            name: "Ori",
            type: "rep_origin",
            segments: [{ start: 40, end: 60 }],
          }),
        ],
      });
      const mixInsSeq = "AAA" + "GAATTC" + "ATGGCCTAA" + "GATATC" + "TTT";
      const mixIns = makeConstruct({
        id: "ins-mix",
        name: "InsMix",
        topology: "linear",
        sequence: mixInsSeq,
        features: [
          makeFeature({
            id: "cds-mix",
            name: "MixCDS",
            segments: [{ start: 9, end: 18 }],
            strand: 1,
          }),
        ],
      });

      const mixRes = cloneRestrictionLigation({
        vector: mixVec,
        inserts: [{ construct: mixIns }],
        vectorEnzymes: ["EcoRI", "EcoRV"],
        insertEnzymes: ["EcoRI", "EcoRV"],
        vectorKeepFeature: "Ori",
        forceOrientation: "reverse",
      });

      const mixCds = mixRes.construct.features.find((f) => f.name === "MixCDS")!;
      expect(mixCds).toBeDefined();
      expect(mixCds.segments[0].start).toBeGreaterThanOrEqual(0);
      expect(translateFeature(mixRes.construct, mixCds)).toBe("MA*");
    });

    it("preserves all vector features when a single circular cut lands at topCut === 0", () => {
      // Place EcoRI (G^AATTC) starting at len - 1 so topCut === 0:
      // seq starts with "AATTC" and ends with "G"
      const vecSeq = "AATTC" + "C".repeat(40) + "G";
      const vector = makeConstruct({
        id: "vec-zero",
        name: "VecZero",
        sequence: vecSeq,
        features: [
          makeFeature({
            id: "vec-feat",
            name: "VecFeat",
            segments: [{ start: 10, end: 25 }],
          }),
        ],
      });

      const frags = simulateDigest(vector, ["EcoRI"]);
      expect(frags).toHaveLength(1);
      expect(frags[0].start).toBe(0);
      expect(frags[0].end).toBe(vecSeq.length);
      expect(frags[0].wrapsOrigin).toBe(false);

      const ins = makeConstruct({
        id: "ins-zero",
        name: "InsZero",
        topology: "linear",
        sequence: "AAAGAATTCATGGCCTAAGAATTCTTT",
        features: [
          makeFeature({
            id: "ins-gene",
            name: "Gene",
            segments: [{ start: 9, end: 18 }],
          }),
        ],
      });

      const res = cloneRestrictionLigation({
        vector,
        inserts: [{ construct: ins }],
        vectorEnzymes: ["EcoRI"],
      });

      const names = res.construct.features.map((f) => f.name);
      expect(names).toContain("VecFeat");
      expect(names).toContain("Gene");
    });

    it("merges origin-wrapping vector features and preserves wrapping vector primers under preserveVectorOrigin", () => {
      // Vector: [0..40) ... EcoRI at 40 ... HindIII at 60 ... [66..120)
      // Backbone is [61..120) + [0..41), which wraps origin!
      const vecSeq =
        "A".repeat(40) + "GAATTC" + "C".repeat(14) + "AAGCTT" + "G".repeat(54);
      expect(vecSeq.length).toBe(120);
      const wrapFeature = makeFeature({
        id: "wrap-ori",
        name: "WrapOri",
        type: "rep_origin",
        segments: [{ start: 105, end: 15 }],
      });
      const vector = makeConstruct({
        id: "vec-wrap",
        name: "VecWrap",
        sequence: vecSeq,
        features: [wrapFeature],
        primers: [
          {
            id: "wrap-p",
            name: "WrapPrimer",
            sequence: vecSeq.slice(110) + vecSeq.slice(0, 10),
            start: 110,
            end: 10,
            strand: 1,
          },
        ],
      });
      const origWrapSeq = extractFeatureSequence(vector, wrapFeature);

      const ins = makeConstruct({
        id: "ins-dir",
        name: "InsDir",
        topology: "linear",
        sequence: "TTT" + "GAATTC" + "ATGGCCTAA" + "AAGCTT" + "TTT",
      });

      const res = cloneRestrictionLigation({
        vector,
        inserts: [{ construct: ins }],
        vectorEnzymes: ["EcoRI", "HindIII"],
      });

      const wrapMatches = res.construct.features.filter((f) => f.name === "WrapOri");
      expect(wrapMatches).toHaveLength(1);
      expect(wrapMatches[0].segments).toHaveLength(1);
      expect(wrapMatches[0].segments[0].start).toBeGreaterThan(wrapMatches[0].segments[0].end);
      expect(extractFeatureSequence(res.construct, wrapMatches[0])).toBe(origWrapSeq);

      const wrapPrimers = res.construct.primers.filter((p) => p.name === "WrapPrimer");
      expect(wrapPrimers).toHaveLength(1);
      expect(wrapPrimers[0].start).toBeGreaterThan(wrapPrimers[0].end);
    });
  });

  // =========================================================================
  // P0-2 & P1-8: Codon optimization
  // =========================================================================
  describe("P0-2 & P1-8: Codon optimizer (-1 strand, empty circular, input detection, Pass 3 GC)", () => {
    it("handles empty circular constructs without NaN/'undefined' flanks", () => {
      const emptyCirc = makeConstruct({ sequence: "", topology: "circular" });
      const res = optimizeCodons(emptyCirc, { organism: "ecoli" });
      expect(res.optimizedSequence).toBe("");
      expect(res.proteinIdentityVerified).toBe(true);
    });

    it("optimizes -1 strand CDSs and multi-exon CDSs without mutating proteins or introns", () => {
      // Coding DNA on -1 strand for MRIL* = ATG AGA ATA TTA TAA
      const coding = "ATGAGAATATTATAA";
      const rcCoding = reverseComplement(coding, false);
      const seq = "CCCCCCCCCC" + rcCoding + "GGGGGGGGGG";
      const revFeat = makeFeature({
        id: "rev-cds",
        name: "RevCDS",
        segments: [{ start: 10, end: 10 + rcCoding.length }],
        strand: -1,
      });
      const construct = makeConstruct({ sequence: seq, features: [revFeat] });
      const res = optimizeCodons(construct, { organism: "ecoli", seed: 42 });
      expect(res.proteinIdentityVerified).toBe(true);
      expect(translateFeature(res.updatedConstruct!, revFeat)).toBe("MRIL*");

      // Multi-exon CDS with 30-bp intron
      const intron = "ACGTACGTACGTACGTACGTACGTACGTAC";
      const exon1 = "ATGAGAATA"; // MRI
      const exon2 = "TTACCCTAA"; // LP*
      const splicedSeq = "AAAA" + exon1 + intron + exon2 + "TTTT";
      const splicedFeat = makeFeature({
        id: "spliced-cds",
        name: "SplicedCDS",
        segments: [
          { start: 4, end: 4 + exon1.length },
          { start: 4 + exon1.length + intron.length, end: 4 + exon1.length + intron.length + exon2.length },
        ],
        strand: 1,
      });
      const splicedConstruct = makeConstruct({ sequence: splicedSeq, features: [splicedFeat] });
      const splicedRes = optimizeCodons(splicedConstruct, { organism: "ecoli", seed: 42 });
      expect(splicedRes.proteinIdentityVerified).toBe(true);
      expect(translateFeature(splicedRes.updatedConstruct!, splicedFeat)).toBe("MRILP*");
      // Intron must be 100% untouched
      expect(
        splicedRes.updatedConstruct!.sequence.slice(
          4 + exon1.length,
          4 + exon1.length + intron.length,
        ),
      ).toBe(intron);
    });

    it("does not misclassify non-mod-3 or IUPAC DNA as protein, while still detecting real proteins", () => {
      const nonMod3 = optimizeCodons("ATGAAAGC", { organism: "ecoli" });
      expect(nonMod3.optimizedSequence.length).toBe(8);
      expect(nonMod3.warnings.some((w) => w.includes("not divisible by 3"))).toBe(true);

      const iupacDna = optimizeCodons("ATGGCTNGCTAA", { organism: "ecoli" });
      expect(iupacDna.optimizedSequence.length).toBe(12);

      const protein = optimizeCodons("MKVRDSHW", { organism: "ecoli" });
      expect(protein.optimizedSequence.length).toBe(24);
      expect(protein.proteinSequence).toBe("MKVRDSHW");
    });

    it("still runs Pass 3 GC smoothing when an unfixable site exists elsewhere in the gene", () => {
      // Start with locked ATG + unfixable TGG (W) + TGG (W) -> "ATGTGG" if we avoid "ATGTGG",
      // followed by a high-GC region of Ala/Gly/Pro codons that CAN be smoothed down in GC.
      // "ATGTGG" is locked (pos 0 ATG + immutable TGG), so avoiding "ATGTGG" leaves 1 unfixable site!
      const highGcCds =
        "ATGTGG" +
        "GCCGGCCCGGCCGGCCCGGCCGGCCCGGCCGGCCCGGCCGGCCCGGCCGGCCCG" +
        "TAA";
      const res = optimizeCodons(highGcCds, {
        organism: "human", // human prefers high-GC codons (GCC/GGC/CCG ~100% GC)
        avoidMotifs: ["ATGTGG"],
        minGcPercent: 35,
        maxGcPercent: 60,
        seed: 7,
      });

      expect(res.proteinIdentityVerified).toBe(true);
      expect(res.remainingForbiddenSites).toHaveLength(1);
      // Pass 3 GC smoothing must have lowered GC significantly from ~95% down toward <=70%
      expect(res.optimizedGcPercent).toBeLessThan(70);
    });
  });

  // =========================================================================
  // P0-3: Golden Gate SapI 3-bp overhangs
  // =========================================================================
  describe("P0-3: Golden Gate SapI collision-free 3-bp overhangs", () => {
    it("provides 32 collision-free canonical 3-bp overhangs and throws for count > 32", () => {
      const five = selectOptimalOverhangs(5, "SapI");
      const rep5 = scoreGoldenGateOverhangs("SapI", five);
      expect(rep5.warnings).toHaveLength(0);
      expect(rep5.overallFidelity).toBeGreaterThan(0.8);

      const all32 = selectOptimalOverhangs(32, "SapI");
      expect(all32).toHaveLength(32);
      const union = new Set([...all32, ...all32.map(reverseComplementOverhang)]);
      expect(union.size).toBe(64);

      expect(() => selectOptimalOverhangs(33, "SapI")).toThrow();
    });
  });

  // =========================================================================
  // P0-4 & P1-12: Mutagenesis & PCR
  // =========================================================================
  describe("P0-4 & P1-12: Mutagenesis (wrapping/spliced codons, alt starts, mito tables) & overlapping PCR", () => {
    it("mutates an origin-wrapping codon [98, 99, 0] cleanly without deleting the plasmid", () => {
      // 100-bp circular construct with WrapCDS at [95, 10):
      // [95..98)=ATG (M), [98,99,0]=TAC (Y), [1..4)=AAA (K), [4..7)=CCT (P), [7..10)=TAA (*)
      const seq = "C" + "AAACCTTAA" + "G".repeat(85) + "ATGTA";
      expect(seq.length).toBe(100);
      const wrapCds = makeFeature({
        id: "wrap-cds",
        name: "WrapCDS",
        segments: [{ start: 95, end: 10 }],
        strand: 1,
      });
      const tpl = makeConstruct({ sequence: seq, features: [wrapCds] });
      expect(translateFeature(tpl, wrapCds)).toBe("MYKP*");

      const res = designMutagenesis(tpl, {
        mode: "codon_change",
        cdsFeatureName: "WrapCDS",
        aaMutation: "Y2H",
      });
      expect(res.construct.sequence.length).toBe(100);
      const mutFeat = res.construct.features.find((f) => f.name === "WrapCDS")!;
      expect(mutFeat).toBeDefined();
      expect(translateFeature(res.construct, mutFeat)).toBe("MHKP*");
    });

    it("mutates exon-exon splice-junction codons cleanly without deleting the intron", () => {
      // Exon 1 [30..40) ends with "T", Intron [40..100) is 60 bp of "G", Exon 2 [100..111) starts with "AC"
      // Exon1: ATG AAA CCT T (10 bp), Exon2: AC GGT TAA (8 bp) -> CDS = ATG AAA CCT TAC GGT TAA (MKPYG*)
      const intron = "G".repeat(60);
      const seq = "A".repeat(30) + "ATGAAACCTT" + intron + "ACGGTTAA" + "C".repeat(30);
      const splicedCds = makeFeature({
        id: "spliced",
        name: "SplicedGene",
        segments: [
          { start: 30, end: 40 },
          { start: 100, end: 108 },
        ],
        strand: 1,
      });
      const tpl = makeConstruct({ sequence: seq, features: [splicedCds] });
      expect(translateFeature(tpl, splicedCds)).toBe("MKPYG*");

      // Single-base change on exon 1 side (Y4H: TAC -> CAC, only pos 39 changes)
      const resSingle = designMutagenesis(tpl, {
        mode: "codon_change",
        cdsFeatureName: "SplicedGene",
        aaMutation: "Y4H",
      });
      expect(resSingle.construct.sequence.length).toBe(seq.length);
      expect(resSingle.construct.sequence.slice(40, 100)).toBe(intron);
      expect(translateFeature(resSingle.construct, splicedCds)).toBe("MKPHG*");

      // Multi-base change spanning both exons (Y4A: TAC -> GCC, changes pos 39 on exon 1 AND pos 100 on exon 2)
      const resSplit = designMutagenesis(tpl, {
        mode: "codon_change",
        cdsFeatureName: "SplicedGene",
        aaMutation: "Y4A",
      });
      expect(resSplit.construct.sequence.length).toBe(seq.length);
      expect(resSplit.construct.sequence.slice(40, 100)).toBe(intron);
      expect(translateFeature(resSplit.construct, splicedCds)).toBe("MKPAG*");
      expect(resSplit.warnings.some((w) => w.includes("splice junction"))).toBe(true);
    });

    it("handles circular wrapping substitution and deletion cleanly", () => {
      const seq = "A".repeat(50) + "C".repeat(50);
      const tpl = makeConstruct({ sequence: seq });

      const subRes = designMutagenesis(tpl, {
        mode: "substitution",
        position: 95,
        length: 10,
        newSequence: "GGGG",
      });
      expect(subRes.construct.sequence.length).toBe(94);
      expect(subRes.construct.sequence).toContain("GGGG");

      const delRes = designMutagenesis(tpl, {
        mode: "deletion",
        position: 95,
        length: 10,
      });
      expect(delRes.construct.sequence.length).toBe(90);
    });

    it("supports bacterial alternative start codons (GTG/TTG) and mitochondrial genetic code tables", () => {
      // Bacterial table 11 with GTG start codon
      const bacSeq = "C".repeat(30) + "GTGAAACCTTAA" + "G".repeat(30);
      const bacFeat = makeFeature({
        id: "bac-cds",
        name: "BacCDS",
        segments: [{ start: 30, end: 42 }],
        translationTable: 11,
      });
      const bacTpl = makeConstruct({ sequence: bacSeq, features: [bacFeat] });
      const bacRes = designMutagenesis(bacTpl, {
        mode: "codon_change",
        cdsFeatureName: "BacCDS",
        aaMutation: "M1A",
      });
      expect(bacRes.codonChange?.refAa).toBe("M");
      expect(bacRes.codonChange?.altAa).toBe("A");
      expect(translateFeature(bacRes.construct, bacFeat)[0]).toBe("A");

      // Vertebrate mitochondrial table 2: CGA (R) -> W should pick TGA (1 mismatch, W in table 2!)
      const mitoSeq = "C".repeat(30) + "ATGCGACCTTAA" + "G".repeat(30);
      const mitoFeat = makeFeature({
        id: "mito-cds",
        name: "MitoCDS",
        segments: [{ start: 30, end: 42 }],
        translationTable: 2,
      });
      const mitoTpl = makeConstruct({ sequence: mitoSeq, features: [mitoFeat] });
      const mitoRes = designMutagenesis(mitoTpl, {
        mode: "codon_change",
        cdsFeatureName: "MitoCDS",
        aaMutation: "R2W",
      });
      expect(mitoRes.codonChange?.altCodon).toBe("TGA");
      expect(translateFeature(mitoRes.construct, mitoFeat)).toBe("MWP*");
    });

    it("preserves primer-encoded point mutations in overlapping simulatePcr amplicons", () => {
      const tplSeq = "GCTAGCTAGCTAGCATGCATGCATGCATGCATGCATGCTAGCTAGCTAGC";
      const tpl = makeConstruct({ sequence: tplSeq, topology: "linear" });
      // Template region [10..34) (24 bp) with overlapping 20-bp forward and 20-bp reverse primers
      // carrying a concordant point mutation at offset 12 (core index 12: A -> G)
      const core = tplSeq.slice(10, 34);
      const mutatedCore = core.slice(0, 12) + (core[12] === "G" ? "T" : "G") + core.slice(13);
      const fwdPrimer = mutatedCore.slice(0, 20);
      const revPrimer = reverseComplement(mutatedCore.slice(4, 24), false);

      const pcrRes = simulatePcr(tpl, fwdPrimer, revPrimer, { maxMismatches: 2 });
      expect(pcrRes.construct.sequence).toBe(mutatedCore);
      expect(pcrRes.construct.sequence).not.toBe(core);
    });
  });

  // =========================================================================
  // P0-5: Circular sequence edits & CDS impact
  // =========================================================================
  describe("P0-5: Circular deleteRange, insertSequence, replaceRange & checkEditCdsImpact", () => {
    it("does not wipe circular plasmid on deleteRange(construct, len, 5)", () => {
      const circ = makeConstruct({ sequence: "A".repeat(100) });
      const after = deleteRange(circ, 100, 5);
      expect(after.sequence.length).toBe(95);
    });

    it("keeps pos=0 and pos=len insertions inside origin-wrapping features and flags frameshifts in checkEditCdsImpact", () => {
      const seq = "C" + "AAACCTTAA" + "G".repeat(85) + "ATGTA"; // WrapCDS [95, 10) = ATGTACAAACCTTAA (15 bp)
      const wrapFeat = makeFeature({
        id: "wrap",
        name: "WrapCDS",
        segments: [{ start: 95, end: 10 }],
      });
      const construct = makeConstruct({ sequence: seq, features: [wrapFeat] });

      // Insert at pos = 0
      const ins0 = insertSequence(construct, 0, "G");
      const feat0 = ins0.features[0];
      expect(feat0.segments).toHaveLength(1);
      expect(extractFeatureSequence(ins0, feat0)).toBe("ATGTA" + "G" + "CAAACCTTAA");

      // Insert at pos = len
      const insLen = insertSequence(construct, 100, "T");
      const featLen = insLen.features[0];
      expect(featLen.segments).toHaveLength(1);
      expect(extractFeatureSequence(insLen, featLen)).toBe("ATGTA" + "T" + "CAAACCTTAA");

      // checkEditCdsImpact at pos = 0 and pos = len MUST flag danger frameshift
      const impact0 = checkEditCdsImpact(construct, 0, 0, "G");
      expect(impact0.severity).toBe("danger");
      expect(impact0.affectedFeatures).toHaveLength(1);
      expect(impact0.affectedFeatures[0].frameshift).toBe(true);

      const impactLen = checkEditCdsImpact(construct, 100, 100, "G");
      expect(impactLen.severity).toBe("danger");
      expect(impactLen.affectedFeatures[0].frameshift).toBe(true);
    });

    it("retains replacement DNA inside encompassing wrapping features on circular wrapping replaceRange", () => {
      const seq = "C" + "AAACCTTAA" + "G".repeat(85) + "ATGTA"; // WrapCDS [95, 10) = 15 bp
      const wrapFeat = makeFeature({
        id: "wrap",
        name: "WrapCDS",
        segments: [{ start: 95, end: 10 }],
      });
      const construct = makeConstruct({ sequence: seq, features: [wrapFeat] });

      const replaced = replaceRange(construct, 98, 2, "CCCC");
      const updatedFeat = replaced.features.find((f) => f.name === "WrapCDS")!;
      const newCds = extractFeatureSequence(replaced, updatedFeat);
      expect(newCds.length).toBe(15);
      expect(newCds).toBe("ATG" + "CCCC" + "AACCTTAA");
    });
  });

  // =========================================================================
  // P0-7 & P2-7: Methylation-dependent enzymes, I-PpoI, AjuI, N-spacer methylation
  // =========================================================================
  describe("P0-7 & P2-7: DpnI/modification-dependent enzymes, I-PpoI, AjuI, and N-spacer methylation", () => {
    it("blocks DpnI on unmethylated DNA (dam: false) and allows cutting on Dam-methylated DNA (dam: true)", () => {
      expect(getEnzyme("DpnI")?.methylation.dam).toBe("required");
      for (const name of ["FspEI", "LpnPI", "MspJI", "GlaI", "PvuRts1I"]) {
        expect(getEnzyme(name)?.methylation.cpg, name).toBe("required");
      }

      const seq = "AAAAAGATCAAAAA";
      const unmethHits = findRestrictionSites(
        { sequence: seq, topology: "linear" },
        {
          enzymeNames: ["DpnI"],
          includeBlocked: false,
          methylationOverride: { dam: false, dcm: false, cpg: false },
        },
      );
      expect(unmethHits).toHaveLength(0);

      const methHits = findRestrictionSites(
        { sequence: seq, topology: "linear" },
        {
          enzymeNames: ["DpnI"],
          includeBlocked: false,
          methylationOverride: { dam: true, dcm: false, cpg: false },
        },
      );
      expect(methHits).toHaveLength(1);
    });

    it("fixes I-PpoI cut offsets to (9, 5) with TTAA 3' overhang and AjuI offsets to (25, 20)", () => {
      const ippo = getEnzyme("I-PpoI")!;
      expect(ippo.topCutOffset).toBe(9);
      expect(ippo.bottomCutOffset).toBe(5);
      const sites = findRestrictionSites(
        { sequence: "AAAACTCTCTTAAGGTAGCAAAA", topology: "linear" },
        { enzymeNames: ["I-PpoI"] },
      );
      expect(sites).toHaveLength(1);
      expect(sites[0].overhang.type).toBe("3_prime");
      expect(sites[0].overhang.sequence).toBe("TTAA");

      const ajui = getEnzyme("AjuI")!;
      expect(ajui.topCutOffset).toBe(25);
      expect(ajui.bottomCutOffset).toBe(20);
    });

    it("does not flag interrupted palindromes when methylation lies solely inside N spacer positions", () => {
      // BstXI: CCANNNNNNTGG -> put GATC (Dam) purely inside NNNNNN (offsets 4..7)
      const seq = "AAAA" + "CCAAGATCTATGG" + "AAAA"; // Wait: CCA (3) + AGATCT (6) + TGG (3) = 12 bp
      const siteSeq = "CCA" + "AGATCT" + "TGG";
      const fullSeq = "AAAA" + siteSeq + "AAAA";
      const masks = buildMethylationMasks(fullSeq, "linear", {
        dam: true,
        dcm: true,
        cpg: true,
      });
      const res = evaluateSiteMethylation(
        4,
        12,
        { dam: "blocked", dcm: "blocked", cpg: "blocked" },
        { dam: true, dcm: true, cpg: true },
        masks,
        "CCANNNNNNTGG",
        1,
      );
      expect(res.blocked).toBe(false);
      expect(res.warnings).toHaveLength(0);
    });
  });

  // =========================================================================
  // P1-1: Circular ORF deduplication
  // =========================================================================
  describe("P1-1: Circular ORF finder nested='longest' deduplication", () => {
    it("deduplicates origin-wrapping ORFs against shorter internal nested ORFs sharing the same stop codon", () => {
      // 90-bp circular sequence:
      // Wrapping ORF starts at 75 (ATG), continues across 0 with internal ATG at 15, stops at 45 (TAA)
      // Total length of wrapping ORF = (90 - 75) + 48 = 63 bp (20 aa), internal ORF = 33 bp (10 aa)
      const seq =
        "GCT".repeat(5) + // 0..15
        "ATG" +           // 15..18 (internal ATG)
        "GCT".repeat(9) + // 18..45
        "TAA" +           // 45..48 (stop)
        "CCC".repeat(9) + // 48..75
        "ATG" +           // 75..78 (outer wrapping ATG)
        "GCT".repeat(4);  // 78..90
      expect(seq.length).toBe(90);

      const orfs = findOrfs(seq, {
        topology: "circular",
        strand: 1,
        nested: "longest",
        minAaLength: 8,
      });
      const matchingStop = orfs.filter((o) => o.end === 48);
      expect(matchingStop).toHaveLength(1);
      expect(matchingStop[0].start).toBe(75);
      expect(matchingStop[0].wrapsOrigin).toBe(true);
      expect(matchingStop[0].lengthAa).toBe(20);
    });
  });

  // =========================================================================
  // P1-2: rotateOrigin & reverseComplementConstruct
  // =========================================================================
  describe("P1-2: rotateOrigin & reverseComplementConstruct metadata preservation", () => {
    it("preserves full-length alignments, non-wrapping variant refEnd=len, and baseEditingHits across rotations", () => {
      const c = makeConstruct({
        sequence: "A".repeat(20) + "C".repeat(80),
        alignments: [
          {
            id: "aln-1",
            readName: "full",
            readFormat: "consensus",
            strand: 1,
            refStart: 0,
            refEnd: 100,
            wrapsOrigin: false,
            alignedLength: 100,
            identityPercent: 99,
            passed: true,
            createdAt: "2026-01-01T00:00:00.000Z",
            variants: [
              {
                id: "v1",
                refPos: 19,
                refEnd: 20,
                readPos: 19,
                refBase: "A",
                readBase: "G",
                type: "substitution",
                impact: "non_coding",
              },
            ],
          },
        ],
        crisprGuides: [
          {
            id: "g1",
            spacer: "A".repeat(20),
            pam: "AGG",
            casEnzyme: "SpCas9",
            start: 10,
            end: 30,
            strand: 1,
            cutPosition: 27,
            onTargetScore: 70,
            specificityScore: 100,
            gcPercent: 50,
            hasPolyT: false,
            baseEditingHits: [
              {
                editor: "ABE",
                spacerPosition: 5,
                constructPosition: 14,
                refBase: "A",
                editedBase: "G",
              },
            ],
          },
        ],
      });

      const r1 = rotateOrigin(c, 20);
      expect(r1.alignments[0].refStart).toBe(80);
      expect(r1.alignments[0].refEnd).toBe(80);
      expect(r1.alignments[0].wrapsOrigin).toBe(true);
      // Variant [19, 20) shifted by 20 must be [99, 100), NOT [99, 0)!
      expect(r1.alignments[0].variants[0].refPos).toBe(99);
      expect(r1.alignments[0].variants[0].refEnd).toBe(100);
      expect(r1.crisprGuides![0].baseEditingHits![0].constructPosition).toBe(94);

      // Second rotation must preserve full 100-bp span rather than collapsing to 0
      const r2 = rotateOrigin(r1, 30);
      expect(r2.alignments[0].refStart).toBe(50);
      expect(r2.alignments[0].refEnd).toBe(50);
      expect(r2.alignments[0].wrapsOrigin).toBe(true);

      // Rotate back to original 0
      const r3 = rotateOrigin(r2, 50);
      expect(r3.alignments[0].refStart).toBe(0);
      expect(r3.alignments[0].refEnd).toBe(100);
      expect(r3.alignments[0].wrapsOrigin).toBe(false);
    });

    it("reverse-complements alignment variant bases and mirrors baseEditingHits positions in reverseComplementConstruct", () => {
      const c = makeConstruct({
        sequence: "ATGAAACCCGGGTTT", // length 15
        topology: "linear",
        alignments: [
          {
            id: "aln-rc",
            readName: "read1",
            readFormat: "ab1",
            strand: 1,
            refStart: 0,
            refEnd: 15,
            alignedLength: 15,
            identityPercent: 93,
            passed: false,
            createdAt: "2026-01-01T00:00:00.000Z",
            variants: [
              {
                id: "v-sub",
                refPos: 3,
                refEnd: 4,
                readPos: 3,
                refBase: "A",
                readBase: "G",
                type: "substitution",
                impact: "missense",
              },
              {
                id: "v-del",
                refPos: 6,
                refEnd: 9,
                readPos: 6,
                refBase: "CCC",
                readBase: "",
                type: "deletion",
                impact: "in_frame_indel",
              },
            ],
          },
        ],
        crisprGuides: [
          {
            id: "g-rc",
            spacer: "ATGAAACCCGGGTTT",
            pam: "AGG",
            casEnzyme: "SpCas9",
            start: 0,
            end: 15,
            strand: 1,
            cutPosition: 12,
            onTargetScore: 70,
            specificityScore: 100,
            gcPercent: 50,
            hasPolyT: false,
            baseEditingHits: [
              {
                editor: "ABE",
                spacerPosition: 4,
                constructPosition: 3,
                refBase: "A",
                editedBase: "G",
              },
            ],
          },
        ],
      });

      const rcC = reverseComplementConstruct(c);
      const vSub = rcC.alignments[0].variants[0];
      expect(vSub.refPos).toBe(11);
      expect(vSub.refEnd).toBe(12);
      expect(vSub.refBase).toBe("T");
      expect(vSub.readBase).toBe("C");
      expect(rcC.sequence.slice(vSub.refPos, vSub.refEnd)).toBe(vSub.refBase);

      const vDel = rcC.alignments[0].variants[1];
      expect(vDel.refBase).toBe("GGG");
      expect(vDel.readBase).toBe("");
      expect(rcC.sequence.slice(vDel.refPos, vDel.refEnd)).toBe(vDel.refBase);

      expect(rcC.crisprGuides![0].baseEditingHits![0].constructPosition).toBe(11);
    });
  });

  // =========================================================================
  // P1-7: domesticateSequence & junction-created Type IIS sites
  // =========================================================================
  describe("P1-7: domesticateSequence resilience, partial-coding sites, translationTable & junction sites", () => {
    it("continues domesticating remaining sites after an unresolvable site and uses non-coding bases on boundary sites", () => {
      // Site 1 (unresolvable): inside overlapping +1/-1 or immutable codons -> lock ATG+TGG overlapping EcoRI?
      // Better: BsaI site GGTCTC -> build a CDS whose codons overlap BsaI at site 1 where we have
      // an immutable non-coding-free conflict: two overlapping reading frames on opposite strands!
      // Instead, test:
      // 1) Partially coding site: non-coding "GG" + CDS starting with "TCTC" -> wait: BsaI = "GGTCTC".
      //    If CDS starts at pos 2 with "TCT..." no, TCT has synonyms.
      //    If CDS ends with "TGG" (immutable Trp) + non-coding "TCTC" -> wait "GGTCTC" has "GG" inside "TGG" (immutable!) + "TCTC" non-coding!
      //    So at pos 3..9: "TGG" (offsets 2..5, CDS [0..5]? Let's make CDS = ATGTGG [0..6) = MW, followed by TCTC [6..10) non-coding!)
      //    BsaI = GGTCTC is at [4..10): offsets 4,5 are "GG" of immutable TGG, offsets 6..9 are non-coding "TCTC"!
      const boundarySeq = "ATGTGG" + "TCTC" + "AAAA" + "GGTCTC" + "AAAA";
      const boundaryConstruct = makeConstruct({
        sequence: boundarySeq,
        topology: "linear",
        features: [
          makeFeature({
            id: "mw-cds",
            name: "MW",
            segments: [{ start: 0, end: 6 }],
          }),
        ],
      });

      const res = domesticateSequence(boundaryConstruct, { enzyme: "BsaI" });
      expect(res.sitesRemaining).toBe(0);
      expect(res.proteinIdentityPreserved).toBe(true);
      expect(translateFeature(res.domesticatedConstruct, boundaryConstruct.features[0])).toBe("MW");
    });

    it("does not abort domesticating later sites when an earlier site is unresolvable", () => {
      // Unresolvable site 1: BsmBI? No, use EcoRI/PvuII or create a BsaI site completely covered by
      // 3 overlapping CDS frames so NO synonymous edit preserves all 3 proteins, followed by a normal BsaI site!
      // Site 1: "AA" + "GGTCTC" + "AA" covered by 3 shifted CDSs:
      // Frame 0: [0..9) = AAG GTC TCA
      // Frame 1: [1..10) = AGG TCT CAA
      // Frame 2: [2..8) = GGT CTC (on -1 strand: GAG ACC)
      // Wait: simpler! Just use a site where every codon is M/W: "ATGTGG" for custom motif?
      // For real enzyme: NcoI = CCATGG (contains ATG+TGG? No, CCA+TGG).
      // For BsaI = GGTCTC: put two overlapping CDSs in different frames covering GGTCTC (pos 10..16),
      // plus a clean non-coding BsaI site at pos 40..46!
      const seq = "A".repeat(9) + "CGGTCTCA" + "A".repeat(25) + "GGTCTC" + "A".repeat(10);
      // CDS1 [9..15): CGG TCT (R, S) - wait CGG->CGA changes pos 11; lock pos 10..15 with 3 frames!
      // Actually any 1-bp change in GGTCTC changes a base in [10..16).
      // Frame A [9..15): CGG(R) TCT(S)
      // Frame B [10..16): GGT(G) CTC(L)
      // Frame C [11..17): GTC(V) TCA(S)
      // Frame D (-1) [10..16): GAG(E) ACC(T)
      // Actually checking 3 frames on +1: pos 10 is 2nd base of CGG (changing pos 10 mutates R in Frame A!),
      // pos 11 is 3rd base of CGG AND 2nd base of GGT (mutates G in Frame B!),
      // pos 12 is 1st base of TCT AND 3rd base of GGT AND 2nd base of GTC (mutates V in Frame C!),
      // pos 13 is 2nd base of TCT (mutates S in Frame A!),
      // pos 14 is 3rd base of TCT AND 2nd base of CTC (mutates L in Frame B!),
      // pos 15 is 1st base of TCA (if Frame A extends to 18) AND 2nd base of TCA (pos 15 is 2nd base of TCA -> mutates S in Frame C!).
      // Every single base of GGTCTC [10..16) is a 2nd codon position in one of the 3 frames -> 100% UNRESOLVABLE!
      const construct = makeConstruct({
        sequence: seq,
        topology: "linear",
        features: [
          makeFeature({ id: "f1", name: "F1", segments: [{ start: 9, end: 18 }] }),
          makeFeature({ id: "f2", name: "F2", segments: [{ start: 10, end: 16 }] }),
          makeFeature({ id: "f3", name: "F3", segments: [{ start: 11, end: 17 }] }),
        ],
      });

      const res = domesticateSequence(construct, { enzyme: "BsaI" });
      // Site 1 is unresolvable (1 warning), Site 2 at pos 42 MUST STILL be eliminated!
      expect(res.sitesRemoved).toBe(1);
      expect(res.sitesRemaining).toBe(1);
      expect(res.proteinIdentityPreserved).toBe(true);
    });

    it("respects feature.translationTable in domesticateSequence (e.g. mitochondrial table 2)", () => {
      // In table 2 (Vertebrate Mito), TGA = W (Trp) and TGG = W (Trp), so TGG <-> TGA is SILENT!
      // Put a BsaI-like or EcoRI/BseRI/BsmBI site? Let's use SapI / BsaI or MscI (TGGCCA)!
      // CDS: ATG TGG CCA TAA (M W P *) -> MscI site TGGCCA at [3..9).
      // In table 1, TGG has no synonyms (only CCA can mutate), wait make it a site where ONLY TGG->TGA works:
      // Let's use NcoI (CCATGG) on CDS: ATG CCA TGG TAA? No, CCA has synonyms.
      // Let's use a CDS where a BsaI site is NOT resolvable in table 1? No, check that table 2 does NOT break TGA=W!
      // CDS in table 2: ATG GGT CTC TGA TAA (M G L W *), with BsaI GGTCTC at [3..9):
      // Table 2 translates TGA as W; if domesticateSequence mistakenly used table 1, verifyAllProteinsIdentical uses table 2,
      // AND if a site overlaps TGA (e.g. BsaI? No, BbsI = GAAGAC; EcoRI = GAATTC; BclI = TGATCA!):
      // CDS: ATG TGA TCA TAA (M W S * in table 2!) with BclI = TGATCA at [3..9).
      // Mutating TGA -> TGG (silent W in table 2!) eliminates TGATCA!
      const seq = "ATGTGATCATAA";
      const mitoFeat = makeFeature({
        id: "mito",
        name: "Mito",
        segments: [{ start: 0, end: 12 }],
        translationTable: 2,
      });
      const c = makeConstruct({ sequence: seq, topology: "linear", features: [mitoFeat] });
      const res = domesticateSequence(c, { enzyme: "BclI" });
      expect(res.sitesRemoved).toBe(1);
      expect(res.sitesRemaining).toBe(0);
      expect(res.proteinIdentityPreserved).toBe(true);
      expect(translateFeature(res.domesticatedConstruct, mitoFeat)).toBe("MWS*");
    });

    it("handles junction-created Type IIS sites gracefully in cloneGoldenGate without crashing", () => {
      // Part starts with "TCTC..." so an overhang ending in "GG" (e.g. "AAGG") creates "GGTCTC" (BsaI) across the junction!
      const backbone = makeConstruct({
        id: "bb-gg",
        name: "Backbone",
        sequence: "ACGTACGTACGTACGTACGTACGTACGTACGT",
      });
      const insert = makeConstruct({
        id: "ins-gg",
        name: "Insert",
        sequence: "TCTCACGTACGTACGTACGTACGTACGTACGT",
      });

      // Explicit overhangs that create GGTCTC at ohLeft ("AAGG") + insert ("TCTC...")
      const resExplicit = cloneGoldenGate({
        backbone: { construct: backbone },
        inserts: [{ construct: insert }],
        enzyme: "BsaI",
        overhangs: ["GCTT", "AAGG"],
      });
      expect(resExplicit.construct.sequence.length).toBeGreaterThan(0);
      expect(resExplicit.warnings.length).toBeGreaterThan(0);

      // Auto-selected overhangs should avoid creating a junction site altogether!
      const resAuto = cloneGoldenGate({
        backbone: { construct: backbone },
        inserts: [{ construct: insert }],
        enzyme: "BsaI",
      });
      expect(resAuto.construct.sequence.length).toBeGreaterThan(0);
    });
  });

  // =========================================================================
  // P1-9: Overhang compatibility (canLigate)
  // =========================================================================
  describe("P1-9: Overhang compatibility (auto-resolve, Type IIS non-recreation, concrete degenerate overhang)", () => {
    it("resolves enzymes automatically and returns recreatesSite=false for Type IIS BsaI+BsaI", () => {
      const res = canLigate(
        { type: "5_prime", sequence: "CTCC", length: 4, enzymeName: "BsaI" },
        { type: "5_prime", sequence: "GGAG", length: 4, enzymeName: "BsaI" },
      );
      expect(res.compatible).toBe(true);
      expect(res.recreatesSiteA).toBe(false);
      expect(res.recreatesSiteB).toBe(false);
      expect(res.destroysBothSites).toBe(true);
    });

    it("splices concrete overhang bases when reconstructing junctions for degenerate Type II enzymes", () => {
      // XhoI (C^TCGAG) + AvaI (C^YCGRG) with concrete TCGA overhang -> CTCGAG (recreates BOTH!)
      const res = canLigate(
        { type: "5_prime", sequence: "TCGA", length: 4, enzymeName: "XhoI" },
        { type: "5_prime", sequence: "TCGA", length: 4, enzymeName: "AvaI" },
      );
      expect(res.compatible).toBe(true);
      expect(res.scarSequence).toBe("CTCGAG");
      expect(res.recreatesSiteA).toBe(true);
      expect(res.recreatesSiteB).toBe(true);

      // BstXI (CCANNNNN^NTGG) with concrete 3' overhang GTGC -> CCANGTGCNTGG
      const bstRes = canLigate(
        { type: "3_prime", sequence: "GTGC", length: 4, enzymeName: "BstXI" },
        { type: "3_prime", sequence: "GCAC", length: 4, enzymeName: "BstXI" },
      );
      expect(bstRes.compatible).toBe(true);
      expect(bstRes.scarSequence).toBe("CCANGTGCNTGG");
      expect(bstRes.recreatesSiteA).toBe(true);
    });
  });

  // =========================================================================
  // P1-10: Multi-suffix enzyme normalization (BsaI-HFv2)
  // =========================================================================
  describe("P1-10: Multi-suffix normalization for BsaI-HFv2", () => {
    it("normalizes BsaI-HFv2 across custom digest, buffer compatibility, and Golden Gate", () => {
      const hits = findRestrictionSites(
        { sequence: "AAAAGGTCTCAAAAAAAA", topology: "linear" },
        { enzymes: REBASE_ENZYMES, enzymeNames: ["BsaI-HFv2"] },
      );
      expect(hits).toHaveLength(1);
      expect(hits[0].enzymeName).toBe("BsaI");

      const compat = checkDoubleDigestCompatibility(["BsaI-HFv2", "EcoRI-HF"]);
      expect(compat.compatible).toBe(true);
      expect(compat.warnings.some((w) => w.includes("Unknown enzyme"))).toBe(false);
      expect(compat.starActivityWarnings).toHaveLength(0);

      const oh = selectOptimalOverhangs(4, "BsaI-HFv2");
      expect(oh).toHaveLength(4);
    });
  });

  // =========================================================================
  // P2 fixes: diff.ts, utils.ts, restriction-ligation.ts, potapov-fidelity.ts
  // =========================================================================
  describe("P2 fixes: duplicate-named features/primers in diff, premature stops, extractPart, -1 fusion & 3-bp Potapov", () => {
    it("does not collapse duplicate-named features/primers in diffConstructs and catches premature stops alongside in-frame indels", () => {
      const seqA = "A".repeat(20) + "ATGAAACCCGGGTTTTAA" + "C".repeat(20);
      // Insert 3 bp ("GCT") after ATG (in-frame) AND mutate CCC (pos 26..29) -> TAA (premature stop!)
      const seqB = "A".repeat(20) + "ATGGCTAAATAAGGGTTTTAA" + "C".repeat(20);

      const cA = makeConstruct({
        id: "a",
        name: "A",
        topology: "linear",
        sequence: seqA,
        features: [
          makeFeature({ id: "lox1", name: "loxP", type: "misc_feature", segments: [{ start: 0, end: 8 }] }),
          makeFeature({ id: "lox2", name: "loxP", type: "misc_feature", segments: [{ start: 40, end: 48 }] }),
          makeFeature({ id: "cds1", name: "Gene", segments: [{ start: 20, end: 38 }] }),
        ],
        primers: [
          { id: "pr1", name: "SeqF", sequence: "AAAAAAAA", start: 0, end: 8, strand: 1 },
          { id: "pr2", name: "SeqF", sequence: "CCCCCCCC", start: 40, end: 48, strand: 1 },
        ],
      });

      const cB = makeConstruct({
        id: "b",
        name: "B",
        topology: "linear",
        sequence: seqB,
        features: [
          // First loxP removed, second loxP shifted +3
          makeFeature({ id: "lox2", name: "loxP", type: "misc_feature", segments: [{ start: 43, end: 51 }] }),
          makeFeature({ id: "cds1", name: "Gene", segments: [{ start: 20, end: 41 }] }),
        ],
        primers: [
          // Only first SeqF kept, second SeqF removed
          { id: "pr1", name: "SeqF", sequence: "AAAAAAAA", start: 0, end: 8, strand: 1 },
        ],
      });

      const diff = diffConstructs(cA, cB);
      expect(diff.featureDiffs.some((d) => d.featureName === "loxP" && d.status === "removed")).toBe(true);
      expect(diff.featureDiffs.some((d) => d.featureName === "loxP" && d.status === "modified")).toBe(true);
      expect(diff.primerDiffs.some((d) => d.primerName === "SeqF" && d.status === "removed")).toBe(true);
      expect(diff.aminoAcidDiffs.some((d) => d.kind === "indel")).toBe(true);
      expect(diff.aminoAcidDiffs.some((d) => d.kind === "nonsense")).toBe(true);
    });

    it("sets wrapsOrigin=false when extractPart is called with start === end on circular constructs", () => {
      const c = makeConstruct({ sequence: "ACGT".repeat(25) });
      const pMid = extractPart({ construct: c, start: 50, end: 50 });
      expect(pMid.sequence).toBe("");
      expect(pMid.wrapsOrigin).toBe(false);

      const pEnd = extractPart({ construct: c, start: 100, end: 100 });
      expect(pEnd.sequence).toBe("");
      expect(pEnd.wrapsOrigin).toBe(false);
    });

    it("detects -1 strand out-of-frame fusions and upstream terminal stop codons in checkJunctionReadingFrame", () => {
      // 1) +1 strand upstream CDS retains terminal stop codon (TAA) right before EcoRI junction
      const vecStop = makeConstruct({
        id: "v-stop",
        name: "VecStop",
        sequence: "C".repeat(20) + "ATGAAATAA" + "GAATTC" + "G".repeat(30),
        features: [
          makeFeature({ id: "up", name: "UpCDS", segments: [{ start: 20, end: 29 }], strand: 1 }),
        ],
      });
      const insStop = makeConstruct({
        id: "i-stop",
        name: "InsStop",
        topology: "linear",
        sequence: "AAA" + "GAATTC" + "AAACCTTAA" + "GAATTC" + "TTT",
        features: [
          makeFeature({ id: "dn", name: "DownCDS", segments: [{ start: 9, end: 18 }], strand: 1 }),
        ],
      });
      const resStop = cloneRestrictionLigation({
        vector: vecStop,
        inserts: [{ construct: insStop }],
        vectorEnzymes: ["EcoRI"],
      });
      expect(resStop.warnings.some((w) => w.includes("terminal stop codon"))).toBe(true);

      // 2) -1 strand out-of-frame fusion (linker gap = 7 bp, not mod 3)
      // On -1 strand: upstream is to the RIGHT of junction, downstream is to the LEFT of junction.
      // Vector has EcoRI (GAATTC) at pos 30: topCut = 31.
      // Upstream -1 CDS starts right after EcoRI + 1 bp ("A" at 36) -> [37..46) (rc of ATGAAACCC = GGGTTTCAT, no stop!)
      const vecRev = makeConstruct({
        id: "v-rev",
        name: "VecRev",
        sequence: "C".repeat(30) + "GAATTC" + "A" + "GGGTTTCAT" + "G".repeat(30),
        features: [
          makeFeature({ id: "up-rev", name: "UpRev", segments: [{ start: 37, end: 46 }], strand: -1 }),
        ],
      });
      // Insert: EcoRI + DownRev on -1 strand right before right EcoRI (gap = 6 bp EcoRI + 1 bp A = 7 bp!)
      const insRev = makeConstruct({
        id: "i-rev",
        name: "InsRev",
        topology: "linear",
        sequence: "AAA" + "GAATTC" + "TTAGGGTTT" + "GAATTC" + "TTT",
        features: [
          makeFeature({ id: "dn-rev", name: "DownRev", segments: [{ start: 9, end: 18 }], strand: -1 }),
        ],
      });
      const resRev = cloneRestrictionLigation({
        vector: vecRev,
        inserts: [{ construct: insRev }],
        vectorEnzymes: ["EcoRI"],
        forceOrientation: "forward",
      });
      expect(resRev.warnings.some((w) => w.includes("Out-of-frame junction"))).toBe(true);
    });

    it("supports direct 3-bp overhang scoring in computePotapovMatrix", () => {
      const mat = computePotapovMatrix("SapI", ["ATG", "GCT", "CCA"]);
      expect(mat.warnings).toHaveLength(0);
      expect(mat.overallFidelity).toBeGreaterThan(0.9);
      expect(mat.heatmapMatrix[0][0]).toBeGreaterThan(300);
    });
  });
});
