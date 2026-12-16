import { describe, expect, it, vi } from "vitest";
import { CAS_ENZYMES, CRISPR_CLONING_VECTORS } from "@pstash/bio-data";
import {
  STARTER_PLASMIDS,
  analyzeAntibody,
  analyzeGrowthCurve,
  analyzeQpcrDdCt,
  auditViralVector,
  buildPhylogeneticTree,
  calculateSerialDilution,
  calculateTm,
  computeAlignedCfdHitScore,
  computeCfdHitScore,
  computeMitHitScore,
  computePairwiseDistance,
  createBaseConstruct,
  deconvolveSangerEditing,
  designCas13Guides,
  designLampPrimers,
  designPrimeEditing,
  designQpcrAssays,
  detectBlastProgram,
  foldRnaMfe,
  getBlosum62Score,
  getCfdPamScore,
  makeSynthesizable,
  optimizeMrnaIvt,
  quantifyAmpliconNgs,
  reverseComplement,
  runLocalBlast,
  screenForSynthesis,
  screenOffTargetsInFasta,
  screenOffTargetsWithGGGenome,
  translateFeature,
  type Ab1TraceData,
  type Construct,
} from "./index";

describe("Scientific Correctness Audit — Part C (P0 & P1 Regression Suite)", () => {
  // =========================================================================
  // 1. Serial Dilution Math & Guarding
  // =========================================================================
  describe("P0-1: Serial Dilution constant-total-volume math", () => {
    it("computes exact constant-total-volume transfer + diluent for 1:2, 1:1.5, and 1:10", () => {
      const twoFold = calculateSerialDilution({
        startConcentration: 100,
        dilutionFactor: 2,
        steps: 4,
        finalVolumePerStepUl: 100,
      });
      expect(twoFold[1].transferFromPrevUl).toBe(50);
      expect(twoFold[1].diluentUl).toBe(50);
      expect(twoFold[1].finalVolumeUl).toBe(100);
      expect(twoFold[3].concentration).toBeCloseTo(12.5, 4);

      const onePointFive = calculateSerialDilution({
        startConcentration: 90,
        dilutionFactor: 1.5,
        steps: 3,
        finalVolumePerStepUl: 100,
      });
      expect(onePointFive[1].transferFromPrevUl).toBeCloseTo(66.67, 2);
      expect(onePointFive[1].diluentUl).toBeCloseTo(33.33, 2);
      expect(onePointFive[1].diluentUl).toBeGreaterThan(0);

      // Factor <= 1 must clamp safely and never produce 0/negative diluent or Infinity
      for (const badFactor of [1, 0.5, 0, -3, Number.NaN]) {
        const safe = calculateSerialDilution({
          startConcentration: 100,
          dilutionFactor: badFactor,
          steps: 3,
          finalVolumePerStepUl: 100,
        });
        expect(Number.isFinite(safe[1].transferFromPrevUl)).toBe(true);
        expect(safe[1].transferFromPrevUl).toBeGreaterThan(0);
        expect(safe[1].diluentUl).toBeGreaterThan(0);
        expect(safe[1].transferFromPrevUl + safe[1].diluentUl).toBeCloseTo(100, 1);
      }
    });
  });

  // =========================================================================
  // 2. RNA MFE Folding & IVT UTR Labels
  // =========================================================================
  describe("P0-2: RNA MFE DP (vChoice two-state traceback & hairpin initiation) & HBB UTR labels", () => {
    it("does not fold a single closing GC pair over an unpaired tetraloop (GAAAAC)", () => {
      const res = foldRnaMfe("GAAAAC");
      expect(res.dotBracket).toBe("......");
      expect(res.mfeKcalMol).toBe(0);
      expect(res.pairs).toEqual([]);
      expect(res.pairedFraction).toBe(0);
    });

    it("folds a genuine 6-bp GC hairpin completely with consistent traceback and negative MFE", () => {
      const res = foldRnaMfe("GCGCGCAAAAGCGCGC");
      expect(res.mfeKcalMol).toBeLessThan(-8);
      expect(res.dotBracket).toBe("((((((....))))))");
      expect(res.pairs).toHaveLength(6);
      expect(res.maxStemLength).toBe(6);
    });

    it("labels HBB 5' UTR (50 nt) and HBB 3' UTR (134 nt) accurately in optimizeMrnaIvt", () => {
      const ivt = optimizeMrnaIvt("ATGTTTTTATTATTGTTTTTAATCTATTAA", {
        organism: "human",
        polyALength: 80,
      });
      expect(ivt.utr5Preset).toBe("HBB 5′ UTR (50 nt)");
      expect(ivt.utr3Preset).toBe("HBB 3′ UTR (134 nt)");
      expect(ivt.fullIvtTranscript.length).toBe(50 + ivt.optimizedRna.length + 134 + 80);
    });
  });

  // =========================================================================
  // 3. Cas13 Cloning Overhangs, Multi-Exon Spliced CDS, Circular Wrap & Soft PFS
  // =========================================================================
  describe("P0-3: Cas13 canonical overhangs, spliced exons, circular wrap & soft PFS", () => {
    it("uses canonical Addgene #138150/#138151 overhangs for pLentiRNAGuide_BsmBI and pC0043_BbsI for PspCas13b", () => {
      expect(CRISPR_CLONING_VECTORS.pLentiRNAGuide_BsmBI.forwardPrefix).toBe("AAAC");
      expect(CRISPR_CLONING_VECTORS.pLentiRNAGuide_BsmBI.reversePrefix).toBe("AAAA");
      expect(CRISPR_CLONING_VECTORS.pC0043_BbsI.forwardPrefix).toBe("CACC");
      expect(CRISPR_CLONING_VECTORS.pC0043_BbsI.reversePrefix).toBe("CAAC");
      expect(CAS_ENZYMES.PspCas13b.defaultCloningAdapters?.vector).toBe("pC0043_BbsI");

      const rna = createBaseConstruct({
        name: "TestMRNA",
        moleculeType: "RNA",
        topology: "linear",
        sequence:
          "AUGGUGAGCAAGGGCGAGGAGCUGUUCACCGGGGUGGUGCCCAUCCUGGUCGAGCUGGACGGCGACGUAAACGGCCACAAGUUCAGCGUGUCCGGCGAGGGCGAGGGCGAUGCCACCUACGGCAAGCUGACCCUGAAGUUCAUCUGCACCACCGGCAAGCUGCCCGUGCCCUGGCCCACCCUCGUGACCACCCUGACCUAC",
      });
      const psp = designCas13Guides(rna, { casEnzyme: "PspCas13b", maxGuides: 3 });
      expect(psp.guides.length).toBeGreaterThan(0);
      expect(psp.guides[0].cloningOligos?.vector).toContain("pC0043");
      expect(psp.guides[0].cloningOligos?.forward.startsWith("CACC")).toBe(true);
      expect(psp.guides[0].cloningOligos?.reverse.startsWith("CAAC")).toBe(true);
    });

    it("concatenates multi-exon spliced CDSs without slicing across introns and supports circular origin-wrapping CDS", () => {
      const exon1 = "ATGGTGAGCAAGGGCGAGGAGCTGTTCACC"; // 30 bp
      const intron = "T".repeat(120); // 120 bp intron (would be excluded / distinct)
      const exon2 = "GGGGTGGTGCCCATCCTGGTCGAGCTGGAC"; // 30 bp
      const splicedConstruct: Construct = {
        ...createBaseConstruct({
          name: "SplicedGene",
          moleculeType: "dsDNA",
          topology: "linear",
          sequence: exon1 + intron + exon2,
        }),
        features: [
          {
            id: "cds-spliced",
            name: "SplicedCDS",
            type: "CDS",
            strand: 1,
            color: "#10B981",
            segments: [
              { start: 0, end: 30 },
              { start: 150, end: 180 },
            ],
          },
        ],
      };

      const res = designCas13Guides(splicedConstruct, {
        casEnzyme: "RfxCas13d",
        targetFeatureName: "SplicedCDS",
        excludePolyT: false,
        maxGuides: 50,
      });
      expect(res.guides.length).toBeGreaterThan(0);
      const splicedMrna = (exon1 + exon2).replace(/T/g, "U");
      for (const g of res.guides) {
        // Every target mRNA slice must exist in the spliced mRNA and NEVER include intron poly-U
        expect(splicedMrna).toContain(g.cas13.targetMrna);
        expect(g.cas13.targetMrna).not.toContain("UUUUUU");
      }

      // Circular origin-wrapping CDS (start = 160, end = 40 on 200 bp plasmid)
      const tail = "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGC"; // 40 bp
      const head = "CCATCCTGGTCGAGCTGGACGGCGACGTAAACGGCCACAA"; // 40 bp
      const circSeq = head + "A".repeat(120) + tail; // len 200
      const circConstruct: Construct = {
        ...createBaseConstruct({
          name: "WrapPlasmid",
          moleculeType: "dsDNA",
          topology: "circular",
          sequence: circSeq,
        }),
        features: [
          {
            id: "cds-wrap",
            name: "WrapCDS",
            type: "CDS",
            strand: 1,
            color: "#3B82F6",
            segments: [{ start: 160, end: 40 }],
          },
        ],
      };
      const wrapRes = designCas13Guides(circConstruct, {
        casEnzyme: "RfxCas13d",
        targetFeatureName: "WrapCDS",
        maxGuides: 10,
      });
      expect(wrapRes.guides.length).toBeGreaterThan(0);
      const fullWrapMrna = (tail + head).replace(/T/g, "U");
      expect(fullWrapMrna).toContain(wrapRes.guides[0].cas13.targetMrna);
    });

    it("treats LwaCas13a 3'-H and PspCas13b PFS as soft bonuses rather than hard-discarding mammalian targets", () => {
      // Craft a 40-nt RNA where every position after a 28/30-nt spacer has 3'-G (non-H) and 5'-C (non-D)
      const seq = "CCCCCCCCACGUACGUACGUACGUACGUACGUACGUACGGGGGGGGGG";
      const rna = createBaseConstruct({
        name: "StrictNonPfs",
        moleculeType: "RNA",
        topology: "linear",
        sequence: seq,
      });
      const cas13a = designCas13Guides(rna, { casEnzyme: "LwaCas13a", maxGuides: 10 });
      const cas13b = designCas13Guides(rna, { casEnzyme: "PspCas13b", maxGuides: 10 });
      expect(cas13a.guides.length).toBeGreaterThan(0);
      expect(cas13b.guides.length).toBeGreaterThan(0);
    });
  });

  // =========================================================================
  // 4. CRISPR Off-Targets (GGGenome bulges, CFD bulges, Cas13 mRNA, xCas9, Cas12a, NAG)
  // =========================================================================
  describe("P0-4: CRISPR Off-Targets (bulges, Cas13 transcriptome, xCas9 2-bp PAM, Cas12a 5'-PAM, NAG)", () => {
    it("fixes GGGenome del->RNA bulge & ins->DNA bulge, scores aligned bulge mismatches, and keeps 0-MM NAG hits", async () => {
      const guide = "GAGTCCGAGCAGAAGAAGAA";
      // 1) del=1 (gap in sbjct -> extra base in guide -> RNA bulge) + 1 seed mismatch (pos 17 G->C)
      const rnaBulgeQuery = "GAGTCCGAGCAGAAGAAGAA";
      const rnaBulgeSbjct = "GAGTCCGA-CAGAAGAACAA"; // gap at pos 8 (del=1), mismatch at pos 17 (G vs C)
      const rnaBulgeSnippet = `AAAAA${rnaBulgeSbjct.replace(/-/g, "")}AGGCCCCC`;

      // 2) ins=1 (gap in query -> extra base in DNA target -> DNA bulge) + 0 mismatches
      const dnaBulgeQuery = "GAGTCCGA-GCAGAAGAAGAA";
      const dnaBulgeSbjct = "GAGTCCGATGCAGAAGAAGAA";
      const dnaBulgeSnippet = `AAAAA${dnaBulgeSbjct}AGGCCCCC`;

      // 3) 0-MM NAG hit (AAG PAM) must NOT be subtracted as canonical on-target
      const nagSnippet = `AAAAA${guide}AAGCCCCC`;

      const mockTransport = vi.fn().mockResolvedValue({
        status: 200,
        ok: true,
        text: JSON.stringify({
          database: "hg38",
          error: "none",
          results: [
            {
              name: "chr1",
              strand: "+",
              position: 106,
              position_end: 124,
              query: rnaBulgeQuery,
              sbjct: rnaBulgeSbjct,
              snippet: rnaBulgeSnippet,
              snippet_pos: 101,
              snippet_end: 132,
              mis: 1,
              ins: 0,
              del: 1,
            },
            {
              name: "chr2",
              strand: "+",
              position: 206,
              position_end: 226,
              query: dnaBulgeQuery,
              sbjct: dnaBulgeSbjct,
              snippet: dnaBulgeSnippet,
              snippet_pos: 201,
              snippet_end: 234,
              mis: 0,
              ins: 1,
              del: 0,
            },
            {
              name: "chr3",
              strand: "+",
              position: 306,
              position_end: 325,
              query: guide,
              sbjct: guide,
              snippet: nagSnippet,
              snippet_pos: 301,
              snippet_end: 333,
              mis: 0,
              ins: 0,
              del: 0,
            },
          ],
        }),
      });

      const [rep] = await screenOffTargetsWithGGGenome(
        "hg38",
        [{ id: "g-bulge", spacer: guide }],
        { casEnzyme: "SpCas9", allowBulge: true, includeNag: true, httpTransport: mockTransport },
      );

      expect(rep.totalOffTargets).toBe(3); // 0-MM NAG hit NOT subtracted!
      const hRna = rep.hits.find((h) => h.chromosome === "chr1")!;
      const hDna = rep.hits.find((h) => h.chromosome === "chr2")!;
      const hNag = rep.hits.find((h) => h.chromosome === "chr3")!;

      expect(hRna.bulgeType).toBe("rna");
      expect(hRna.mismatches).toBe(1);
      // Must score actual mismatch (0.25 * rG:dG[17]=0.071 ≈ 0.01775), NOT 0.25 (0-MM fallback)!
      expect(hRna.cfdScore).toBeLessThan(0.05);
      expect(hRna.cfdScore).toBeGreaterThan(0.005);

      expect(hDna.bulgeType).toBe("dna");
      expect(hDna.mismatches).toBe(0);
      expect(hDna.cfdScore).toBeCloseTo(0.25, 4);

      expect(hNag.pam).toBe("AAG");
      expect(hNag.mismatches).toBe(0);
      expect(hNag.cfdScore).toBeCloseTo(0.259259, 4);
    });

    it("scores local FASTA 1-bp bulge hits using aligned bases (not shifted mismatches)", () => {
      const guide = "GAGTCCGAGCAGAAGAAGAA";
      // Target has 1 deleted base at guide pos 8 -> RNA bulge with 0 mismatches!
      // Prefix before guide: 19 bases + 'T' (5' flanking base) + "GAGTCCGA" + "CAGAAGAAGAA" + "AGG"
      const targetBulgeWindow = "TGAGTCCGACAGAAGAAGAA"; // len 20: target[1..8]="GAGTCCGA", target[9..19]="CAGAAGAAGAA"
      const fasta = `>chr1\n${"C".repeat(20)}${targetBulgeWindow}AGG${"C".repeat(20)}\n`;
      const [rep] = screenOffTargetsInFasta(
        fasta,
        [{ id: "g1", spacer: guide, casEnzyme: "SpCas9" }],
        { allowBulge: true, maxMismatches: 2 },
      );
      expect(rep.hits.length).toBe(1);
      expect(rep.hits[0].bulgeType).toBe("rna");
      expect(rep.hits[0].mismatches).toBe(0);
      // 0 mismatches + 1-bp bulge + canonical AGG PAM = 0.25 (previously ~0.0001 from shifted mismatches!)
      expect(rep.hits[0].cfdScore).toBeCloseTo(0.25, 4);
    });

    it("screens Cas13 RefSeq transcriptome only on '-' strand and extracts mRNA 3' PFS at snippet[matchEnd]", async () => {
      const crRnaSpacer = "GAGTCCGAGCAGAAGAAGAAGAG"; // 23-nt antisense crRNA
      const senseMrnaTarget = reverseComplement(crRnaSpacer);
      // On RefSeq spliced mRNA:
      // 1) "+" strand hit (same sequence as antisense crRNA -> CANNOT hybridize sense mRNA -> must skip)
      const plusSnippet = `AAAAA${crRnaSpacer}ACCCCC`;
      // 2) "-" strand hit with 3' PFS = 'A' (H -> keep for LwaCas13a / Cas13d)
      //    and upstream 5' base = 'C' (whose RC would be 'G' -> old bug wrongly filtered this!)
      const minusKeepSnippet = `AAAAC${senseMrnaTarget}ACCCCC`;
      // 3) "-" strand hit with 3' PFS = 'G' (non-H -> filter for LwaCas13a)
      const minusFilterSnippet = `AAAAA${senseMrnaTarget}GCCCCC`;

      const spacer28 = "GAGTCCGAGCAGAAGAAGAAGAGTCGTA";
      const target28 = reverseComplement(spacer28);
      const mockTransport = vi.fn().mockResolvedValue({
        status: 200,
        ok: true,
        text: JSON.stringify({
          database: "hg38_RefSeqCurated_spliced_d3g2603",
          error: "none",
          results: [
            {
              name: "NM_000001.1 (PLUS_WRONG)",
              strand: "+",
              position: 6,
              position_end: 33,
              query: spacer28,
              sbjct: spacer28,
              snippet: `AAAAA${spacer28}ACCCCC`,
              snippet_pos: 1,
              snippet_end: 39,
              mis: 0,
              ins: 0,
              del: 0,
            },
            {
              name: "NM_000002.1 (TARGET_H)",
              strand: "-",
              position: 6,
              position_end: 33,
              query: target28,
              sbjct: `${target28.slice(0, 5)}T${target28.slice(6)}`, // 1 MM so not subtracted as on-target
              snippet: `AAAAC${target28.slice(0, 5)}T${target28.slice(6)}ACCCCC`,
              snippet_pos: 1,
              snippet_end: 39,
              mis: 1,
              ins: 0,
              del: 0,
            },
            {
              name: "NM_000003.1 (TARGET_G)",
              strand: "-",
              position: 6,
              position_end: 33,
              query: target28,
              sbjct: `${target28.slice(0, 5)}T${target28.slice(6)}`,
              snippet: `AAAAA${target28.slice(0, 5)}T${target28.slice(6)}GCCCCC`,
              snippet_pos: 1,
              snippet_end: 39,
              mis: 1,
              ins: 0,
              del: 0,
            },
          ],
        }),
      });

      const [rep] = await screenOffTargetsWithGGGenome(
        "hg38",
        [{ id: "c13a", spacer: spacer28 }],
        { casEnzyme: "LwaCas13a", httpTransport: mockTransport },
      );
      expect(rep.hits).toHaveLength(1);
      expect(rep.hits[0].gene).toBe("TARGET_H");
      expect(rep.hits[0].pam).toBe("A");
      expect(plusSnippet.length).toBeGreaterThan(0);
      expect(minusKeepSnippet.length).toBeGreaterThan(0);
      expect(minusFilterSnippet.length).toBeGreaterThan(0);
    });

    it("scores xCas9 2-bp NG PAMs and reverses Cas12a 5'-PAM seed coordinates in MIT & CFD", () => {
      expect(getCfdPamScore("GG", "xCas9")).toBeCloseTo(1.0, 6);
      expect(getCfdPamScore("AG", "xCas9")).toBeCloseTo(0.259259, 4);
      expect(getCfdPamScore("CG", "xCas9")).toBeCloseTo(0.107143, 4);
      expect(computeCfdHitScore("GAGTCCGAGCAGAAGAAGAA", "GAGTCCGAGCAGAAGAAGAA", "GG", "xCas9")).toBeCloseTo(1.0, 6);

      // Cas12a 5'-PAM: pos 2 (5' PAM-proximal seed) penalized far more than pos 22 (3' distal)
      const mitSeed5 = computeMitHitScore([2], 23, "canonical", "none", "5_prime");
      const mitDistal3 = computeMitHitScore([22], 23, "canonical", "none", "5_prime");
      expect(mitSeed5).toBeLessThan(mitDistal3);
      expect(mitSeed5).toBeLessThan(0.3);
      expect(mitDistal3).toBeCloseTo(1.0, 5);

      const guide23 = "GAGTCCGAGCAGAAGAAGAAGAG";
      const seedMm = "GACTCCGAGCAGAAGAAGAAGAG"; // pos 2 G->C (5' seed)
      const distalMm = "GAGTCCGAGCAGAAGAAGAAGAC"; // pos 22 G->C (3' distal)
      const cfdSeed5 = computeCfdHitScore(guide23, seedMm, "TTTA", "Cas12a");
      const cfdDistal3 = computeCfdHitScore(guide23, distalMm, "TTTA", "Cas12a");
      expect(cfdSeed5).toBeLessThan(cfdDistal3);

      // Direct aligned CFD check on gapped strings
      const alignedCfd = computeAlignedCfdHitScore(
        "GAGTCCGA-GCAGAAGAAGAA",
        "GAGTCCGATGCAGAAGAAGAA",
        "AGG",
        "SpCas9",
        "dna",
      );
      expect(alignedCfd).toBeCloseTo(0.25, 4);
    });
  });

  // =========================================================================
  // 5. Real BLOSUM62 for blastp / blastx, -1 query coords, RNA U->T, detectProgram
  // =========================================================================
  describe("P0-5: BLOSUM62 protein BLAST, -1 strand query coordinates, RNA U->T & detectBlastProgram", () => {
    it("uses real symmetric BLOSUM62 for blastp & blastx and rewards conservative substitutions", () => {
      expect(getBlosum62Score("W", "W")).toBe(11);
      expect(getBlosum62Score("C", "C")).toBe(9);
      expect(getBlosum62Score("I", "V")).toBe(3);
      expect(getBlosum62Score("V", "I")).toBe(3);
      expect(getBlosum62Score("W", "D")).toBe(-4);

      const subjSeq = "MVSKGEELFTGVVPILVELDGDVNGHKFSVSGEGEGDATYGKLTLKFICTTGKLPVPWPTLVTTLTYGVQCFSRYPDHMKQHDFF";
      // Conservative homolog: swap I->V, D->E, K->R, F->Y
      const conservativeQuery = "MVSKGEELFTGVVPILVELEGDVNGHRFSVSGEGEGDATYGKLTLRYICTTGKLPVPWPTLVTTLTYGVQCFSRYPDHMKQHDYY";
      const radicalQuery = "MVSKGEELFTGVVPILVELWGDVNGHCFSVSGEGEGDATYGKLTLWWICTTGKLPVPWPTLVTTLTYGVQCFSRYPDHMKQHDWW";

      const subjConstruct = createBaseConstruct({
        name: "EGFP_prot",
        moleculeType: "protein",
        topology: "linear",
        sequence: subjSeq,
      });

      const resCons = runLocalBlast(conservativeQuery, [subjConstruct], { program: "blastp" });
      const resRad = runLocalBlast(radicalQuery, [subjConstruct], { program: "blastp" });
      expect(resCons.hits.length).toBe(1);
      expect(resRad.hits.length).toBe(1);
      expect(resCons.hits[0].rawScore).toBeGreaterThan(resRad.hits[0].rawScore);
      expect(resCons.hits[0].matchLine).toContain("+");

      // blastx on DNA encoding the protein
      const dnaQuery =
        "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACGGCGACGTAAACGGCCACAAGTTCAGCGTGTCCGGCGAG";
      const resX = runLocalBlast(dnaQuery, [subjConstruct], { program: "blastx" });
      expect(resX.hits.length).toBeGreaterThan(0);
      expect(resX.hits[0].identityPercent).toBeGreaterThan(95);
    });

    it("maps -1 strand queryStart/queryEnd accurately, normalizes RNA U->T, and detects protein queries strictly", () => {
      expect(detectBlastProgram("MVKVYAHSRDKGTCN")).toBe("blastp");
      expect(detectBlastProgram("DRKVMSWYH")).toBe("blastp");
      expect(detectBlastProgram("ATGGTGAGCAAGGGCGAG")).toBe("blastn");
      expect(detectBlastProgram("AUGGUGAGCAAGGGCGAG")).toBe("blastn");

      const target = STARTER_PLASMIDS[0].sequence.slice(200, 260); // 60 bp
      const prefix = "A".repeat(30);
      const suffix = "T".repeat(50);
      // Put RC(target) inside query at forward coords [30, 90) of a 140 bp query
      const query = prefix + reverseComplement(target) + suffix;
      const rnaSubject = createBaseConstruct({
        name: "RNA_Subj",
        moleculeType: "RNA",
        topology: "linear",
        sequence: ("C".repeat(40) + target + "G".repeat(40)).replace(/T/g, "U"),
      });

      const res = runLocalBlast(query, [rnaSubject], { program: "blastn" });
      expect(res.hits.length).toBeGreaterThan(0);
      expect(res.hits[0].strand).toBe(-1);
      // Forward coordinates on query must be ~[30, 90), NOT [50, 110)
      expect(res.hits[0].queryStart).toBeGreaterThanOrEqual(28);
      expect(res.hits[0].queryStart).toBeLessThanOrEqual(32);
      expect(res.hits[0].queryEnd).toBeGreaterThanOrEqual(88);
      expect(res.hits[0].queryEnd).toBeLessThanOrEqual(92);
    });
  });

  // =========================================================================
  // 6. Sanger ICE & Amplicon NGS HDR Fixes
  // =========================================================================
  describe("P0-6: Sanger ICE HDR/ssODN/+1 ins & Amplicon NGS arbitrary-delta HDR/span/FASTA/N", () => {
    const seq = STARTER_PLASMIDS[0].sequence.slice(100, 340);
    const guideSpacer = seq.slice(60, 80); // cutIdx = 77
    const cut = 77;
    const bases = ["A", "C", "G", "T"] as const;

    const makeSeqTrace = (traceSeq: string): Ab1TraceData => {
      const traces: Record<"A" | "C" | "G" | "T", number[]> = { A: [], C: [], G: [], T: [] };
      const peaks: number[] = [];
      for (let i = 0; i < traceSeq.length; i++) {
        peaks.push(i);
        for (const ch of bases) traces[ch].push(traceSeq[i] === ch ? 1000 : 0);
      }
      return {
        fileName: "synth.ab1",
        sequence: traceSeq,
        qualities: new Array(traceSeq.length).fill(45),
        peakLocations: peaks,
        traces,
        channelOrder: ["G", "A", "T", "C"],
        trimStart: 0,
        trimEnd: traceSeq.length,
        meanQuality: 45,
      };
    };

    it("aligns full HDR amplicons and short ssODN donors accurately in Sanger ICE (~100% HDR) and models +1 bp insertions", () => {
      const ctrl = makeSeqTrace(seq);
      // Edited amplicon with 6-bp HDR replacement starting 3 bp after cut
      const hdrFull = seq.slice(0, cut + 3) + "TATATA" + seq.slice(cut + 9);
      const editedHdr = makeSeqTrace(hdrFull);

      // 1) Full edited amplicon passed as hdrSequence
      const iceFull = deconvolveSangerEditing(ctrl, editedHdr, {
        guideSpacer,
        hdrSequence: hdrFull,
      });
      expect(iceFull.ok).toBe(true);
      expect(iceFull.hdrEfficiencyPct).toBeGreaterThan(90);
      expect(iceFull.rSquared).toBeGreaterThan(0.95);

      // 2) Realistic 100-nt ssODN centered on cut (45 nt left arm + edit + 49 nt right arm)
      const ssOdn = hdrFull.slice(cut - 45, cut + 55);
      const iceSsodn = deconvolveSangerEditing(ctrl, editedHdr, {
        guideSpacer,
        hdrSequence: ssOdn,
      });
      expect(iceSsodn.ok).toBe(true);
      expect(iceSsodn.hdrEfficiencyPct).toBeGreaterThan(90);
      expect(iceSsodn.rSquared).toBeGreaterThan(0.95);

      // 3) +1 bp insertion trace at cut site
      const ins1Seq = seq.slice(0, cut) + "A" + seq.slice(cut);
      const ins1Trace = makeSeqTrace(ins1Seq.slice(0, seq.length));
      const iceIns1 = deconvolveSangerEditing(ctrl, ins1Trace, { guideSpacer });
      expect(iceIns1.ok).toBe(true);
      expect(iceIns1.rSquared).toBeGreaterThan(0.95);
      expect(iceIns1.contributions.some((c) => c.indelSize === 1 && c.percent > 85)).toBe(true);
    });

    it("quantifies +6 bp HDR insertions, -6 bp HDR deletions, skips non-spanning reads, parses multi-line FASTA & ignores N", () => {
      const ref = STARTER_PLASMIDS[0].sequence.slice(200, 380); // 180 bp
      const spacer = ref.slice(70, 90); // cut = 87, win = [77, 97)

      // +6 bp HDR insertion at cut
      const hdrIns = ref.slice(0, 87) + "GGAATT" + ref.slice(87);
      const resIns = quantifyAmpliconNgs([ref, hdrIns, hdrIns, hdrIns], {
        referenceAmplicon: ref,
        guideSpacer: spacer,
        hdrAmplicon: hdrIns,
      });
      expect(resIns.alignedReads).toBe(4);
      expect(resIns.hdrPct).toBeCloseTo(75, 0);
      expect(resIns.unmodifiedPct).toBeCloseTo(25, 0);

      // -6 bp HDR deletion at cut
      const hdrDel = ref.slice(0, 84) + ref.slice(90);
      const resDel = quantifyAmpliconNgs([ref, hdrDel, hdrDel], {
        referenceAmplicon: ref,
        guideSpacer: spacer,
        hdrAmplicon: hdrDel,
      });
      expect(resDel.alignedReads).toBe(3);
      expect(resDel.hdrPct).toBeCloseTo(66.7, 0);

      // Non-spanning short read (covers only [0..55), outside [77..97)) must be skipped, NOT counted as unmodified!
      const nonSpanningRead = ref.slice(0, 55);
      const resSkip = quantifyAmpliconNgs([hdrIns, nonSpanningRead], {
        referenceAmplicon: ref,
        guideSpacer: spacer,
        hdrAmplicon: hdrIns,
      });
      expect(resSkip.alignedReads).toBe(1);
      expect(resSkip.unmodifiedPct).toBe(0);
      expect(resSkip.hdrPct).toBe(100);

      // Multi-line FASTA with an 'N' inside spacer pos 1 must parse as 1 full read and NOT tally N as deletion
      const readWithN = ref.slice(0, 70) + "N" + ref.slice(71);
      const multilineFasta = `>read1\n${readWithN.slice(0, 60)}\n${readWithN.slice(60, 120)}\n${readWithN.slice(120)}\n`;
      const resFasta = quantifyAmpliconNgs(multilineFasta, {
        referenceAmplicon: ref,
        guideSpacer: spacer,
      });
      expect(resFasta.totalReads).toBe(1);
      expect(resFasta.alignedReads).toBe(1);
      expect(resFasta.spacerBaseFrequencies[0].del).toBe(0);
    });
  });

  // =========================================================================
  // 7. Circular AAV & Lentivirus Packaging QC
  // =========================================================================
  describe("P0-7: Circular AAV backbone-aware arc selection, single-ITR guard & Lentivirus wrap/-1 polyA", () => {
    it("flags oversized 5.2 kb circular AAV cargo even when bacterial backbone is only 2.2 kb", () => {
      const aavOversized: Construct = {
        ...createBaseConstruct({
          name: "pAAV_Oversized_Circular",
          topology: "circular",
          sequence: "ACGT".repeat(1875), // 7500 bp
        }),
        features: [
          { id: "itr5", name: "5' ITR", type: "misc_feature", strand: 1, segments: [{ start: 0, end: 145 }], color: "#F59E0B" },
          { id: "itr3", name: "3' ITR", type: "misc_feature", strand: 1, segments: [{ start: 5145, end: 5290 }], color: "#F59E0B" },
          { id: "ori", name: "pUC ori", type: "rep_origin", strand: 1, segments: [{ start: 5600, end: 6200 }], color: "#64748B" },
          { id: "ampr", name: "AmpR", type: "resistance", strand: -1, segments: [{ start: 6400, end: 7260 }], color: "#EF4444" },
        ],
      };
      const rep = auditViralVector(aavOversized);
      expect(rep.vectorKind).toBe("aav");
      expect(rep.payloadLengthBp).toBe(5290);
      expect(rep.status).toBe("over_limit");
    });

    it("guards single-ITR AAV constructs from returning a bogus 145 bp pass", () => {
      const singleItr: Construct = {
        ...createBaseConstruct({
          name: "pAAV_BrokenSingleITR",
          topology: "circular",
          sequence: "CTGCGCGCTCGCTCGCTCACTGAGGCCG" + "ACGT".repeat(1000),
        }),
        features: [
          { id: "itr5", name: "5' ITR", type: "misc_feature", strand: 1, segments: [{ start: 0, end: 145 }], color: "#F59E0B" },
        ],
      };
      const rep = auditViralVector(singleItr);
      expect(rep.vectorKind).toBe("aav");
      expect(rep.status).toBe("warning");
      expect(rep.payloadLengthBp).toBe(0);
    });

    it("supports circular origin-wrapping Lentivirus provirus and -1 strand AATAAA/ATTAAA polyA checks", () => {
      // 10 kb plasmid: 5'-LTR at [7000..7500), 3'-LTR at [3500..4000) -> wrapped cargo = 7000 bp (3000+4000), backbone [4000..7000)
      // Place ATTAAA inside wrapped cargo near bp 500, and test -1 strand TTTATT (RC of AATAAA)
      const seqArr = "GCTA".repeat(2500).split(""); // 10000 bp
      const putAt = (pos: number, motif: string) => {
        for (let i = 0; i < motif.length; i++) seqArr[pos + i] = motif[i];
      };
      putAt(500, "TTTATT"); // AATAAA on -1 strand

      const lentiWrapRev: Construct = {
        ...createBaseConstruct({
          name: "pLenti_WrapRev",
          topology: "circular",
          sequence: seqArr.join(""),
        }),
        features: [
          { id: "ltr3", name: "3' LTR", type: "LTR", strand: -1, segments: [{ start: 3500, end: 4000 }], color: "#EC4899" },
          { id: "ampr", name: "AmpR", type: "resistance", strand: 1, segments: [{ start: 5000, end: 5860 }], color: "#EF4444" },
          { id: "ltr5", name: "5' LTR", type: "LTR", strand: -1, segments: [{ start: 7000, end: 7500 }], color: "#EC4899" },
        ],
      };

      const rep = auditViralVector(lentiWrapRev);
      expect(rep.vectorKind).toBe("lentivirus");
      expect(rep.payloadLengthBp).toBe(7000); // 10000 - 7000 + 4000
      expect(rep.status).toBe("warning");
      expect(rep.findings.some((f) => f.id.startsWith("viral-lenti-polya"))).toBe(true);
    });
  });

  // =========================================================================
  // 8. P1 Bio-Core Quick Fixes
  // =========================================================================
  describe("P1 Quick Fixes: Prime Editing, Synthesis Screen, qPCR/LAMP, Antibody, Assays & Phylogeny", () => {
    it("Prime Editing: includes epegLinker+motif in cloningOligos, fixes PE3 distance [40,100], uses Taq Tm & guards pbsLengthOverride", () => {
      const gfp = STARTER_PLASMIDS[0];
      const pe = designPrimeEditing(gfp, {
        editPosition: 250,
        mode: "substitution",
        refLength: 1,
        newSequence: "G",
        epegMotif: "tevopreQ1",
      });
      expect(pe.designs.length).toBeGreaterThan(0);
      for (const d of pe.designs) {
        // Cloning oligos include linker + tevopreQ1 motif (DNA alphabet, no U)
        expect(d.cloningOligos.extensionForward).toContain(d.epegLinker!);
        expect(d.cloningOligos.extensionForward).toContain("CGCGGTTCTATCTAGTTACGCGTTAAACCAACTAGAA");
        expect(d.cloningOligos.extensionForward).not.toContain("U");
        expect(d.cloningOligos.extensionReverse).not.toContain("U");
        // PBS Tm uses Taq polymerase
        expect(d.pbsTm).toBeCloseTo(
          Math.round(calculateTm(d.pbsSequence, { polymerase: "taq" }).tm * 10) / 10,
          1,
        );
        // PE3 distance strictly in [40, 100] on both +1 and -1 strands
        if (d.pe3NickGuide) {
          expect(d.pe3NickGuide.distanceFromPegNick).toBeGreaterThanOrEqual(40);
          expect(d.pe3NickGuide.distanceFromPegNick).toBeLessThanOrEqual(100);
        }
      }

      // Guard pbsLengthOverride > localNick
      const guarded = designPrimeEditing(gfp, {
        editPosition: 25,
        mode: "substitution",
        refLength: 1,
        newSequence: "A",
        pbsLength: 200,
      });
      expect(guarded.designs.every((d) => d.pbsLength <= 200)).toBe(true);
    });

    it("Synthesis Screen: normalizes U->T, catches odd-offset repeats, and preserves circular origin-wrapping CDS in makeSynthesizable", () => {
      const rnaRep = screenForSynthesis("AUG" + "UUUUUUUUUU" + "GCGCGCACGUACGU");
      expect(rnaRep.issues.some((i) => i.kind === "homopolymer")).toBe(true);

      // 20-bp direct repeat at odd index 1 & 31
      const motif20 = "ACGTTGCATGCAACGTTGCA";
      const oddSeq = "G" + motif20 + "GCTAGCTAGC" + motif20 + "ATCGA";
      const repOdd = screenForSynthesis(oddSeq);
      expect(repOdd.issues.some((i) => i.kind === "direct_repeat")).toBe(true);

      // Origin-wrapping circular CDS in makeSynthesizable must optimize & keep 100% protein identity
      const badCds =
        "ATG" +
        "GGGGGGGGGGGG" +
        "GGTCTC" +
        "AAAAAAAAAAAA" +
        "CTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACGGCGACGTAAACGGCTAA"; // 90 bp
      const tail = badCds.slice(0, 45);
      const head = badCds.slice(45);
      const filler = "ATCG".repeat(25); // 100 bp
      const wrapConstruct: Construct = {
        ...createBaseConstruct({
          name: "WrapSyn",
          topology: "circular",
          sequence: head + filler + tail, // 190 bp; CDS wraps [145..190) + [0..45)
        }),
        features: [
          {
            id: "wrap-cds",
            name: "WrapHardCDS",
            type: "CDS",
            strand: 1,
            color: "#10B981",
            segments: [{ start: 145, end: 45 }],
          },
        ],
      };
      const origProt = translateFeature(wrapConstruct, wrapConstruct.features[0]);
      const opt = makeSynthesizable(wrapConstruct, { featureId: "wrap-cds", organism: "human" });
      expect(opt.proposal.afterConstruct.sequence.length).toBe(wrapConstruct.sequence.length);
      expect(translateFeature(opt.proposal.afterConstruct, opt.proposal.afterConstruct.features[0])).toBe(origProt);
      expect(opt.afterReport.manufacturabilityScore).toBeGreaterThan(opt.beforeReport.manufacturabilityScore);
    });

    it("qPCR/LAMP: designs LAMP on 195-bp target, rejects N bases, and computes Taq Tm", () => {
      const seq195 = STARTER_PLASMIDS[0].sequence.slice(200, 395);
      const shortConstruct = createBaseConstruct({
        name: "Short195",
        topology: "linear",
        sequence: seq195,
      });
      const lamp = designLampPrimers(shortConstruct);
      expect(lamp.length).toBeGreaterThan(0);
      expect(lamp[0].f3.tm).toBeCloseTo(
        Math.round(calculateTm(lamp[0].f3.sequence, { polymerase: "taq" }).tm * 10) / 10,
        1,
      );

      // N-containing sequence must be rejected by LAMP
      const nConstruct = createBaseConstruct({
        name: "WithN",
        topology: "linear",
        sequence: seq195.slice(0, 80) + "NNNNN" + seq195.slice(85),
      });
      expect(designLampPrimers(nConstruct)).toHaveLength(0);

      // qPCR assays also use Taq Tm and reject N in probes
      const qpcr = designQpcrAssays(STARTER_PLASMIDS[0], { targetStart: 0, targetEnd: 600 });
      expect(qpcr.length).toBeGreaterThan(0);
      expect(qpcr[0].forward.tm).toBeCloseTo(
        Math.round(calculateTm(qpcr[0].forward.sequence, { polymerase: "taq" }).tm * 10) / 10,
        1,
      );
    });

    it("Antibody: classifies Caplacizumab & VHH-72 as VHH, sets VL CDR2 to 3 aa, and allows paired VHH Cys", () => {
      const caplacizumab =
        "EVQLVESGGGLVQPGGSLRLSCAASGRTFSYNPMGWFRQAPGKGRELVAAISRTGGSTYYPDSVEGRFTISRDNAKRMVYLQMNSLRAEDTAVYYCAAAGVRAEDGRVRTLPSEYTFWGQGTQVTVSS";
      const vhh72 =
        "QVQLQESGGGLVQAGGSLRLSCAASGRTFSEYAMGWFRQAPGKEREFVATISWSGGSTYYTDSVKGRFTISRDNAKNTVYLQMNSLKPDDTAVYYCAAAGLGTVVSEWDYDYDYWGQGTQVTVSS";
      const trastuzumabVl =
        "DIQMTQSPSSLSASVGDRVTITCRASQDVNTAVAWYQQKPGKAPKLLIYSASFLYSGVPSRFSGSRSGTDFTLTISSLQPEDFATYYCQQHYTTPPTFGQGTKVEIK";

      expect(analyzeAntibody(caplacizumab).chainType).toBe("VHH");
      expect(analyzeAntibody(vhh72).chainType).toBe("VHH");

      const vl = analyzeAntibody(trastuzumabVl);
      expect(vl.chainType).toBe("VL");
      expect(vl.regions.find((r) => r.name === "CDR2")?.sequence.length).toBe(3);

      // VHH with paired extra disulfide (2 non-canonical Cys: one in CDR1 + one in CDR3) -> NOT flagged as unpaired_cys
      const vhhPairedCys =
        "QVQLQESGGGLVQAGGSLRLSCAASGRTFSCEAMGWFRQAPGKEREFVATISWSGGSTYYTDSVKGRFTISRDNAKNTVYLQMNSLKPDDTAVYYCAAAGLGTCVSEWDYDYDYWGQGTQVTVSS";
      expect(analyzeAntibody(vhhPairedCys).liabilities.some((l) => l.kind === "unpaired_cys")).toBe(false);

      // VHH with 1 odd extra Cys -> IS flagged as unpaired_cys
      const vhhUnpairedCys =
        "QVQLQESGGGLVQAGGSLRLSCAASGRTFSCEAMGWFRQAPGKEREFVATISWSGGSTYYTDSVKGRFTISRDNAKNTVYLQMNSLKPDDTAVYYCAAAGLGTVVSEWDYDYDYWGQGTQVTVSS";
      expect(analyzeAntibody(vhhUnpairedCys).liabilities.some((l) => l.kind === "unpaired_cys")).toBe(true);
    });

    it("Assays & Phylogeny: aggregates replicate growth points, guards empty Ct with NaN, and fixes phylogeny distance/RNA/NJ symmetry", () => {
      // Triplicate OD600 readings at each timepoint (30 min doubling time)
      const repGrowth = analyzeGrowthCurve([
        { timeHours: 1.0, od600: 0.048 },
        { timeHours: 1.0, od600: 0.050 },
        { timeHours: 1.0, od600: 0.052 },
        { timeHours: 1.5, od600: 0.098 },
        { timeHours: 1.5, od600: 0.100 },
        { timeHours: 1.5, od600: 0.102 },
        { timeHours: 2.0, od600: 0.195 },
        { timeHours: 2.0, od600: 0.200 },
        { timeHours: 2.0, od600: 0.205 },
        { timeHours: 2.5, od600: 0.400 },
      ]);
      expect(repGrowth.doublingTimeMinutes).toBeCloseTo(30, 0);

      // Empty Ct array returns NaN instead of bogus huge fold-change
      const ddct = analyzeQpcrDdCt([
        { sampleName: "Ctrl", isControl: true, targetCt: [25, 25], referenceCt: [20, 20] },
        { sampleName: "Undetermined", targetCt: [], referenceCt: [20, 20] },
      ]);
      expect(Number.isNaN(ddct[1].foldChange)).toBe(true);
      expect(ddct[1].highVarianceFlag).toBe(true);

      // Phylogeny: non-overlapping pair distance = 1.0; RNA U->T = 0; symmetric NJ limb clamping
      expect(computePairwiseDistance("AAAA----", "----CCCC", "p_distance")).toBe(1.0);
      expect(computePairwiseDistance("AUGCAUGC", "ATGCATGC", "p_distance")).toBe(0);

      const entriesA = [
        { id: "A", name: "A", alignedSequence: "AAAAAAAAAA" },
        { id: "B", name: "B", alignedSequence: "AAAAAAACCC" },
        { id: "C", name: "C", alignedSequence: "GGGTTTTTTT" },
        { id: "D", name: "D", alignedSequence: "CCCCCCCCCC" },
      ];
      const entriesSwapped = [entriesA[1], entriesA[0], entriesA[2], entriesA[3]];
      const tree1 = buildPhylogeneticTree(entriesA, { method: "neighbor_joining", model: "p_distance" });
      const tree2 = buildPhylogeneticTree(entriesSwapped, { method: "neighbor_joining", model: "p_distance" });
      const collectBranchLengths = (node: typeof tree1.root): number[] => [
        Math.round(node.branchLength * 1e5) / 1e5,
        ...node.children.flatMap(collectBranchLengths),
      ];
      expect(collectBranchLengths(tree1.root).sort()).toEqual(collectBranchLengths(tree2.root).sort());
    });
  });
});
