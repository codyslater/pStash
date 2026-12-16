import { describe, expect, it, vi } from "vitest";
import {
  computeCfdHitScore,
  computeCfdSpecificityScore,
  computeMitHitScore,
  computeMitSpecificityScore,
  getGGGenomeDatabaseId,
  predictFrameshiftRate,
  predictGuideFrameshift,
  queryWholeGenomeOffTargets,
  screenOffTargetsInFasta,
  screenOffTargetsWithGGGenome,
} from "./offtarget";

describe("MIT Specificity Score (Hsu et al. 2013)", () => {
  it("penalizes seed mismatches far more strongly than PAM-distal mismatches", () => {
    const exact = computeMitHitScore([], 20, "canonical");
    const distal = computeMitHitScore([0], 20, "canonical");
    const seed = computeMitHitScore([17], 20, "canonical");
    const nag = computeMitHitScore([], 20, "nag");

    expect(exact).toBeCloseTo(1.0, 6);
    expect(distal).toBeCloseTo(1.0, 6);
    expect(seed).toBeCloseTo(1 - 0.804, 6);
    expect(seed).toBeLessThan(distal);
    expect(nag).toBeCloseTo(0.259259259, 6);
  });

  it("computes aggregate MIT specificity in [0, 100]", () => {
    expect(computeMitSpecificityScore([])).toBe(100);
    expect(computeMitSpecificityScore([1.0])).toBe(50);
    expect(computeMitSpecificityScore([0.2, 0.3])).toBeCloseTo(66.7, 1);
  });
});

describe("CFD Score (Doench et al. 2016)", () => {
  const guide = "GAGTCCGAGCAGAAGAAGAA";

  it("captures rG:dT wobble tolerance and PAM activity penalties", () => {
    const wobble = "AAGTCCGAGCAGAAGAAGAA"; // pos 0: guide G vs target A -> rG:dT
    const steric = "CAGTCCGAGCAGAAGAAGAA"; // pos 0: guide G vs target C -> rG:dG

    const cfdWobble = computeCfdHitScore(guide, wobble, "AGG", "SpCas9");
    const cfdSteric = computeCfdHitScore(guide, steric, "AGG", "SpCas9");
    const cfdNag = computeCfdHitScore(guide, guide, "AAG", "SpCas9");
    const cfdInvalidPam = computeCfdHitScore(guide, guide, "AAA", "SpCas9");

    expect(cfdWobble).toBeCloseTo(0.957, 4);
    expect(cfdSteric).toBeCloseTo(0.786, 4);
    expect(cfdWobble).toBeGreaterThan(cfdSteric);
    expect(cfdNag).toBeCloseTo(0.259259259, 4);
    expect(cfdInvalidPam).toBe(0);
    expect(computeCfdSpecificityScore([cfdWobble])).toBeCloseTo(51.1, 1);
  });
});

describe("Lindel-style Microhomology & Frameshift Prediction", () => {
  it("predicts higher frameshift % for T-templated +1 insertion sites than strong 6-bp in-frame MMEJ sites", () => {
    // Cut between pos 30 and 31: T immediately 5' of cut (-1) + non-3n microhomology
    const highFsSeq =
      "ACGTACGTACGTACGTACGTACGTACGTAT" + "TACGATCGATCGATCGATCGATCGATCGAT";
    const highFs = predictFrameshiftRate(highFsSeq, 30);

    // Strong 6-bp microhomology ("GCGTAC") immediately flanking the cut -> delLen = 6 (in-frame!)
    const inframeMhSeq =
      "AAAAAAAAAAAAAAAAAAAAAAAAGCGTAC" + "GCGTACAAAAAAAAAAAAAAAAAAAAAAAA";
    const inframeFs = predictFrameshiftRate(inframeMhSeq, 30);

    expect(highFs.frameshiftPercent).toBeGreaterThan(70);
    expect(highFs.plusOneInsertionPercent).toBeGreaterThan(15);
    expect(inframeFs.dominantDeletionLength).toBe(6);
    expect(inframeFs.dominantMicrohomology).toBe("GCGTAC");
    expect(inframeFs.frameshiftPercent).toBeLessThan(highFs.frameshiftPercent);
  });

  it("extracts cut context on both +1 and -1 strands cleanly", () => {
    const seq = "A".repeat(35) + "TCAG" + "G".repeat(35);
    const fwd = predictGuideFrameshift(seq, 37, 1, false);
    const rev = predictGuideFrameshift(seq, 37, -1, false);
    expect(fwd.frameshiftPercent).toBeGreaterThan(0);
    expect(fwd.frameshiftPercent).toBeLessThanOrEqual(100);
    expect(rev.frameshiftPercent).toBeGreaterThan(0);
    expect(rev.frameshiftPercent).toBeLessThanOrEqual(100);
  });
});

describe("Multi-Contig FASTA + GTF Off-Target Screener", () => {
  const spacer = "GAGTCCGAGCAGAAGAAGAA";
  const fasta = [
    ">chr1",
    `${"C".repeat(20)}${spacer}AGG${"T".repeat(20)}AAGTCCGAGCAGAAGAAGAATGG${"T".repeat(20)}TGAGTCCGAGCGAAGAAGAATGG${"C".repeat(20)}`,
    ">chr2",
    `${"C".repeat(20)}ACATCCGAGCAGAAGAAGAAGGG${"T".repeat(20)}ATGTCCGAGCAGAAGAAGAACGG${"T".repeat(20)}ACAGCCGAGCAGAAGAAGAAAGG${"C".repeat(20)}`,
  ].join("\n");

  const gtf = [
    'chr2\tRefSeq\tgene\t11\t70\t.\t+\t.\tgene_id "ENSG1"; gene_name "BRCA1";',
    'chr2\tRefSeq\tCDS\t61\t90\t.\t+\t0\tgene_id "ENSG2"; gene_name "TP53";',
    'chr2\tRefSeq\texon\t105\t130\t.\t+\t.\tgene_id "ENSG3"; gene_name "MYC";',
  ].join("\n");

  it("screens <=4 mismatches across contigs, classifies regions, and sorts EXONIC/CDS first", () => {
    const [report] = screenOffTargetsInFasta(
      fasta,
      [{ id: "g1", spacer, casEnzyme: "SpCas9" }],
      { gtfText: gtf, maxMismatches: 4, includeNag: true },
    );

    expect(report.totalOffTargets).toBe(4);
    expect(report.exonicOffTargets).toBe(2);
    expect(report.intronicOffTargets).toBe(1);
    expect(report.intergenicOffTargets).toBe(1);

    expect(report.hits[0].regionClass).toBe("CDS");
    expect(report.hits[0].gene).toBe("TP53");
    expect(report.hits[0].mismatches).toBe(2);
    expect(report.hits[0].mismatchPositions).toEqual([0, 1]);

    expect(report.hits[1].regionClass).toBe("EXONIC");
    expect(report.hits[1].gene).toBe("MYC");
    expect(report.hits[1].mismatches).toBe(4);

    expect(report.hits[2].regionClass).toBe("INTRONIC");
    expect(report.hits[2].gene).toBe("BRCA1");

    expect(report.hits[3].regionClass).toBe("INTERGENIC");
    expect(report.hits[3].mismatches).toBe(1);

    expect(report.mitSpecificity).toBeGreaterThan(0);
    expect(report.mitSpecificity).toBeLessThan(100);
    expect(report.cfdSpecificity).toBeGreaterThan(0);
    expect(report.cfdSpecificity).toBeLessThan(100);
  });

  it("supports 1-bp bulge mode when allowBulge is enabled", () => {
    const [report] = screenOffTargetsInFasta(
      fasta,
      [{ id: "g1", spacer, casEnzyme: "SpCas9" }],
      { gtfText: gtf, maxMismatches: 4, allowBulge: true },
    );
    expect(report.totalOffTargets).toBeGreaterThanOrEqual(5);
    expect(report.hits.some((h) => h.bulgeType === "rna")).toBe(true);
  });

  it("routes queryWholeGenomeOffTargets through Tauri IPC, HTTP API, or FASTA fallback", async () => {
    const mockTauri = vi.fn().mockResolvedValue([
      {
        spacer,
        casEnzyme: "SpCas9",
        genomeId: "hg38",
        source: "tauri",
        mitSpecificity: 92.4,
        cfdSpecificity: 94.1,
        totalOffTargets: 1,
        exonicOffTargets: 0,
        intronicOffTargets: 0,
        intergenicOffTargets: 1,
        hits: [],
        elapsedMs: 1.2,
      },
    ]);

    const tauriRes = await queryWholeGenomeOffTargets({
      genomeId: "hg38",
      guides: [{ id: "g1", spacer }],
      tauriInvoke: mockTauri,
    });
    expect(mockTauri).toHaveBeenCalledTimes(1);
    expect(tauriRes[0].source).toBe("tauri");
    expect(tauriRes[0].mitSpecificity).toBe(92.4);

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        reports: [
          {
            spacer,
            casEnzyme: "SpCas9",
            genomeId: "mm10",
            source: "genome_api",
            mitSpecificity: 88.5,
            cfdSpecificity: 90.2,
            totalOffTargets: 2,
            exonicOffTargets: 1,
            intronicOffTargets: 0,
            intergenicOffTargets: 1,
            hits: [],
            elapsedMs: 3.4,
          },
        ],
      }),
    } as unknown as Response);

    const apiRes = await queryWholeGenomeOffTargets({
      genomeId: "mm10",
      guides: [{ id: "g1", spacer }],
      apiBaseUrl: "http://127.0.0.1:47825",
      tauriInvoke: null,
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(apiRes[0].source).toBe("genome_api");
    expect(apiRes[0].mitSpecificity).toBe(88.5);
  });

  it("screens live GGGenome results with PAM verification on both strands and falls back cleanly on Load failed", async () => {
    expect(getGGGenomeDatabaseId("T2T-CHM13", "SpCas9")).toBe("T2T-CHM13v2.0");
    expect(getGGGenomeDatabaseId("hg38", "RfxCas13d")).toContain("RefSeqCurated_spliced");
    expect(getGGGenomeDatabaseId("ecoli_k12", "SpCas9")).toBeNull();

    const guideSpacer = "CAGCTGGCGTAATAGCGAAG";
    // + strand hit with 1 mismatch (pos 7 G->A) and valid NGG PAM (TGG)
    const plusSbjct = "CAGCTGGAGTAATAGCGAAG";
    const plusSnippet = `${"A".repeat(10)}${plusSbjct}TGG${"C".repeat(10)}`;
    // - strand hit: RC(guide) with 1 mismatch, upstream CCA -> RC = TGG (valid NGG PAM!)
    // RC("CAGCTGGCGTAATAGCGAAG") = "CTTCGCTATTACGCCAGCTG"
    const minusSbjct = "CTTCGCTATTACGCCAGCTA"; // pos 0 of guide G->T on + strand
    const minusSnippet = `${"G".repeat(7)}CCA${minusSbjct}${"T".repeat(10)}`;
    // + strand hit with invalid PAM (AAA) -> must be filtered out
    const invalidPamSnippet = `${"A".repeat(10)}${plusSbjct}AAA${"C".repeat(10)}`;

    const mockTransport = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      text: JSON.stringify({
        database: "Human genome, T2T-CHM13v2.0",
        error: "none",
        results: [
          {
            name: "chr1 CP068277.2 Homo sapiens isolate CHM13 chromosome 1",
            strand: "+",
            position: 1001,
            position_end: 1020,
            query: guideSpacer,
            sbjct: plusSbjct,
            snippet: plusSnippet,
            snippet_pos: 991,
            snippet_end: 1033,
            mis: 1,
            ins: 0,
            del: 0,
          },
          {
            name: "chr2 CP068276.2 Homo sapiens",
            strand: "-",
            position: 5001,
            position_end: 5020,
            query: "CTTCGCTATTACGCCAGCTG",
            sbjct: minusSbjct,
            snippet: minusSnippet,
            snippet_pos: 4991,
            snippet_end: 5030,
            mis: 1,
            ins: 0,
            del: 0,
          },
          {
            name: "chr3 CP068275.2",
            strand: "+",
            position: 9001,
            position_end: 9020,
            query: guideSpacer,
            sbjct: plusSbjct,
            snippet: invalidPamSnippet,
            snippet_pos: 8991,
            snippet_end: 9033,
            mis: 1,
            ins: 0,
            del: 0,
          },
        ],
      }),
    });

    const reports = await screenOffTargetsWithGGGenome(
      "T2T-CHM13",
      [{ id: "g-t2t", spacer: guideSpacer }],
      { casEnzyme: "SpCas9", httpTransport: mockTransport },
    );

    expect(reports).toHaveLength(1);
    expect(reports[0].source).toBe("gggenome");
    expect(reports[0].totalOffTargets).toBe(2);
    expect(reports[0].hits.map((h) => h.chromosome).sort()).toEqual(["chr1", "chr2"]);
    expect(reports[0].hits.every((h) => h.pam === "TGG")).toBe(true);
    expect(reports[0].mitSpecificity).toBeLessThan(100);

    // Fallback when Tauri index is missing & local API throws WebKit's "Load failed"
    const failingTauri = vi.fn().mockRejectedValue(new Error("Genome index not found"));
    const failingFetch = vi.fn().mockRejectedValue(new TypeError("Load failed"));
    const fallbackRes = await queryWholeGenomeOffTargets({
      genomeId: "T2T-CHM13",
      guides: [{ id: "g-t2t", spacer: guideSpacer }],
      tauriInvoke: failingTauri,
      apiBaseUrl: "http://127.0.0.1:47825",
      fetchImpl: failingFetch as unknown as typeof fetch,
      httpTransport: mockTransport,
    });
    expect(fallbackRes[0].source).toBe("gggenome");

    // Unsupported genome when offline must produce a clear message, never raw "Load failed"
    await expect(
      queryWholeGenomeOffTargets({
        genomeId: "ecoli_k12",
        guides: [{ id: "g-ec", spacer: guideSpacer }],
        tauriInvoke: failingTauri,
        apiBaseUrl: "http://127.0.0.1:47825",
        fetchImpl: failingFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/No local "ecoli_k12\.pvgenome" index/);
  });
});
