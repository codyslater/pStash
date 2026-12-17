import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { WebSocketServer } from "ws";
import {
  PET28A_EGFP_CONSTRUCT,
  PUC19_CONSTRUCT,
  concatBytes,
  createZipArchive,
  encodeUtf8,
  writePstash,
  writeGenBank,
  writeSnapGene,
} from "@pstash/bio-core";
import {
  ALL_TOOL_NAMES,
  type PStashMcpServerInstance,
  SyncBridge,
  VaultManager,
  createPStashMcpServer,
  getServerInfo,
} from "./index";

function buildSyntheticAb1(sequence: string, sampleName = "sanger_read"): Uint8Array {
  const n = sequence.length;
  const qualities = new Array<number>(n).fill(45);
  const peakLocations = Array.from({ length: n }, (_, i) => i * 4 + 2);
  const traceLen = n * 4 + 4;
  const traces = {
    G: new Array<number>(traceLen).fill(10),
    A: new Array<number>(traceLen).fill(10),
    T: new Array<number>(traceLen).fill(10),
    C: new Array<number>(traceLen).fill(10),
  };
  for (let i = 0; i < n; i++) {
    const b = sequence[i];
    const p = peakLocations[i];
    if (b === "G" || b === "A" || b === "T" || b === "C") {
      traces[b][p] = 950;
    }
  }

  const encodeI16BE = (arr: number[]) => {
    const buf = new Uint8Array(arr.length * 2);
    const dv = new DataView(buf.buffer);
    for (let i = 0; i < arr.length; i++) dv.setInt16(i * 2, arr[i], false);
    return buf;
  };
  const smplBytes = new Uint8Array(1 + sampleName.length);
  smplBytes[0] = sampleName.length;
  smplBytes.set(encodeUtf8(sampleName), 1);

  const specs = [
    { tag: "FWO_", num: 1, elemType: 2, elemSize: 1, numElems: 4, data: encodeUtf8("GATC") },
    { tag: "DATA", num: 9, elemType: 4, elemSize: 2, numElems: traces.G.length, data: encodeI16BE(traces.G) },
    { tag: "DATA", num: 10, elemType: 4, elemSize: 2, numElems: traces.A.length, data: encodeI16BE(traces.A) },
    { tag: "DATA", num: 11, elemType: 4, elemSize: 2, numElems: traces.T.length, data: encodeI16BE(traces.T) },
    { tag: "DATA", num: 12, elemType: 4, elemSize: 2, numElems: traces.C.length, data: encodeI16BE(traces.C) },
    { tag: "PBAS", num: 2, elemType: 2, elemSize: 1, numElems: n, data: encodeUtf8(sequence) },
    { tag: "PCON", num: 2, elemType: 1, elemSize: 1, numElems: n, data: new Uint8Array(qualities) },
    { tag: "PLOC", num: 2, elemType: 4, elemSize: 2, numElems: n, data: encodeI16BE(peakLocations) },
    { tag: "SMPL", num: 1, elemType: 18, elemSize: 1, numElems: smplBytes.length, data: smplBytes },
  ];

  let dataOffset = 128;
  const payloadChunks: Uint8Array[] = [];
  const offsets: number[] = [];
  for (const s of specs) {
    if (s.data.length <= 4) {
      offsets.push(0);
    } else {
      offsets.push(dataOffset);
      payloadChunks.push(s.data);
      dataOffset += s.data.length;
    }
  }

  const dirOffset = dataOffset;
  const dirBytes = new Uint8Array(specs.length * 28);
  const dirView = new DataView(dirBytes.buffer);
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    const off = i * 28;
    dirBytes.set(encodeUtf8(s.tag), off);
    dirView.setUint32(off + 4, s.num, false);
    dirView.setUint16(off + 8, s.elemType, false);
    dirView.setUint16(off + 10, s.elemSize, false);
    dirView.setUint32(off + 12, s.numElems, false);
    dirView.setUint32(off + 16, s.data.length, false);
    if (s.data.length <= 4) {
      dirBytes.set(s.data, off + 20);
    } else {
      dirView.setUint32(off + 20, offsets[i], false);
    }
  }

  const header = new Uint8Array(128);
  const hv = new DataView(header.buffer);
  header.set(encodeUtf8("ABIF"), 0);
  hv.setUint16(4, 101, false);
  header.set(encodeUtf8("tdir"), 6);
  hv.setUint32(10, 1, false);
  hv.setUint16(14, 1023, false);
  hv.setUint16(16, 28, false);
  hv.setUint32(18, specs.length, false);
  hv.setUint32(22, specs.length * 28, false);
  hv.setUint32(26, dirOffset, false);

  return concatBytes([header, ...payloadChunks, dirBytes]);
}

async function callJsonTool<T = Record<string, unknown>>(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const res = await client.callTool({ name, arguments: args });
  const content = res.content as Array<{ type: string; text?: string }>;
  const text = content.find((c) => c.type === "text")?.text ?? "{}";
  const parsed = JSON.parse(text) as T;
  if (res.isError) {
    throw new Error(`Tool ${name} failed: ${text}`);
  }
  return parsed;
}

describe("@pstash/mcp-server E2E", () => {
  let tmpDir: string;
  let vaultDir: string;
  let externalDir: string;
  let mcpInstance: PStashMcpServerInstance;
  let client: Client;
  let wss: WebSocketServer;
  const receivedWsEvents: Array<{ type: string; source: string }> = [];

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pstash-mcp-test-"));
    vaultDir = path.join(tmpDir, "vault");
    externalDir = path.join(tmpDir, "external");
    fs.mkdirSync(vaultDir, { recursive: true });
    fs.mkdirSync(externalDir, { recursive: true });

    // Seed vault with canonical pUC19 (.pstash.json) and pET28a-eGFP (.dna)
    fs.writeFileSync(path.join(vaultDir, "pUC19.pstash.json"), writePstash(PUC19_CONSTRUCT), "utf8");
    fs.writeFileSync(
      path.join(vaultDir, "pET28a-eGFP.dna"),
      writeSnapGene(PET28A_EGFP_CONSTRUCT, { format: "dna" }),
    );

    // Seed a synthetic CDS insert containing an internal BsaI site (GGTCTC)
    const internalBsaICds =
      "ATGGCTAGCAAAGGTCTCAAAGTTACCGGCGAAGAACTGTTCACCGGCGTTGTGCCGATCCTGGTGGAACTGGATGGCGACGTGAACGGCCACAAATTCAGCGTGTCCGGCGAGGGTGAAGGCGATGCCACCTACGGCAAGCTGACCCTGAAGTTCATCTGCACCACCGGCAAGCTGCCCGTGCCCTGGCCCACCCTCGTGACCACCCTGACCTACGGCGTGCAGTGCTTCAGCCGCTAA";
    fs.writeFileSync(
      path.join(vaultDir, "InsertWithBsaI.pstash.json"),
      writePstash({
        ...PUC19_CONSTRUCT,
        id: "insert-bsai",
        name: "InsertWithBsaI",
        topology: "linear",
        sequence: internalBsaICds,
        features: [
          {
            id: "cds-1",
            name: "ReporterCDS",
            type: "CDS",
            segments: [{ start: 0, end: internalBsaICds.length }],
            strand: 1,
            color: "#6366F1",
          },
        ],
        primers: [],
        history: [],
        alignments: [],
      }),
      "utf8",
    );

    // Start local WebSocket server to verify live SyncBridge emissions
    wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => wss.once("listening", resolve));
    const addr = wss.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    wss.on("connection", (socket) => {
      socket.on("message", (raw) => {
        try {
          const parsed = JSON.parse(raw.toString("utf8")) as { type: string; source: string };
          receivedWsEvents.push(parsed);
        } catch {
          // ignore
        }
      });
    });

    mcpInstance = createPStashMcpServer({
      vaultDir,
      allowExternalPaths: true,
      wsUrl: `ws://127.0.0.1:${port}`,
      enableSync: true,
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "pstash-test-client", version: "0.1.0" });
    await Promise.all([
      mcpInstance.server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
  });

  afterAll(async () => {
    await client.close();
    await mcpInstance.close();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("registers all 52 tools, vault resources, and prebuilt prompts", async () => {
    expect(getServerInfo().toolCount).toBe(52);

    const toolsRes = await client.listTools();
    const names = toolsRes.tools.map((t) => t.name).sort();
    expect(names).toHaveLength(52);
    expect(names).toContain("notion_sync_database");
    expect(names).toEqual([...ALL_TOOL_NAMES].sort());

    const resourcesRes = await client.listResources();
    const uris = resourcesRes.resources.map((r) => r.uri);
    expect(uris).toContain("pstash://vault/constructs");
    expect(uris).toContain("pstash://vault/oligos");
    expect(uris).toContain("pstash://ui/active-context");

    const constructsResource = await client.readResource({ uri: "pstash://vault/constructs" });
    const parsedRes = JSON.parse(
      (constructsResource.contents[0] as { text: string }).text,
    ) as { count: number };
    expect(parsedRes.count).toBeGreaterThanOrEqual(3);

    const promptsRes = await client.listPrompts();
    const promptNames = promptsRes.prompts.map((p) => p.name);
    expect(promptNames).toContain("design_golden_gate_cloning");
    expect(promptNames).toContain("verify_sequencing_run");

    const ggPrompt = await client.getPrompt({
      name: "design_golden_gate_cloning",
      arguments: { backbone: "pUC19", inserts: "InsertWithBsaI", enzyme: "BsaI" },
    });
    expect(ggPrompt.messages.length).toBeGreaterThan(0);
  });

  it("runs AI-native diagnostics, Bio-Compiler proposal, and canvas callout tools", async () => {
    const diag = await callJsonTool<{ ok: boolean; constructId: string; total: number }>(
      client,
      "construct_diagnose",
      { nameOrPath: "InsertWithBsaI" },
    );
    expect(diag.ok).toBe(true);
    expect(diag.total).toBeGreaterThanOrEqual(1);

    const prop = await callJsonTool<{ ok: boolean; verdict: string; sentToDesktopForReview: boolean }>(
      client,
      "construct_propose_edit",
      { nameOrPath: "InsertWithBsaI", operation: "domesticate", enzyme: "BsaI" },
    );
    expect(prop.ok).toBe(true);
    expect(prop.verdict).toBe("verified");
    expect(prop.sentToDesktopForReview).toBe(true);

    const pin = await callJsonTool<{ ok: boolean; callout: { label: string } }>(
      client,
      "ui_add_callout",
      { constructId: diag.constructId, start: 10, end: 25, label: "BsaI check", severity: "warning" },
    );
    expect(pin.ok).toBe(true);
    expect(pin.callout.label).toBe("BsaI check");

    const cas13 = await callJsonTool<{ ok: boolean; result: { guides: Array<{ spacer: string }> } }>(
      client,
      "crispr_design_guides",
      { construct: "pUC19", casEnzyme: "RfxCas13d", maxGuides: 5 },
    );
    expect(cas13.ok).toBe(true);
    expect(cas13.result.guides.length).toBeGreaterThan(0);
    expect(cas13.result.guides[0].spacer.length).toBe(23);

    const blast = await callJsonTool<{ ok: boolean; hits: Array<{ subjectName: string }> }>(
      client,
      "sequence_blast_local",
      { querySequence: PUC19_CONSTRUCT.sequence.slice(100, 220), program: "blastn" },
    );
    expect(blast.ok).toBe(true);
    expect(blast.hits.length).toBeGreaterThan(0);
  });

  it("creates, lists, fetches, edits, searches, auto-annotates, and exports constructs", async () => {
    const created = await callJsonTool<{ ok: boolean; name: string; relativePath: string }>(
      client,
      "construct_create",
      {
        name: "TestAmplicon",
        sequence: "ATGAAACGCATTAGCACCACCATTACCACCACCATCACCATTACCACAGGTAACGGTGCGGGCTGA",
        topology: "linear",
      },
    );
    expect(created.ok).toBe(true);
    expect(created.relativePath).toBe("TestAmplicon.pstash.json");

    const list = await callJsonTool<{ count: number; constructs: Array<{ name: string }> }>(
      client,
      "vault_list_constructs",
      { query: "TestAmplicon" },
    );
    expect(list.count).toBe(1);

    const fetched = await callJsonTool<{
      construct: { name: string; sequenceLength: number; gcPercent: number };
    }>(client, "construct_get", { construct: "TestAmplicon" });
    expect(fetched.construct.sequenceLength).toBe(66);

    const edited = await callJsonTool<{ ok: boolean; newLength: number }>(
      client,
      "construct_edit_sequence",
      {
        construct: "TestAmplicon",
        operation: "insert",
        position: 3,
        sequence: "GGGCCC",
        save: true,
      },
    );
    expect(edited.newLength).toBe(72);

    const motif = await callJsonTool<{ matchCount: number }>(client, "construct_search_motif", {
      construct: "TestAmplicon",
      query: "GGGCCC",
      mode: "iupac",
    });
    expect(motif.matchCount).toBeGreaterThanOrEqual(1);

    const exportedSvg = await callJsonTool<{ format: string; content: string }>(
      client,
      "construct_export",
      {
        construct: "pUC19",
        format: "svg",
        theme: "dark",
      },
    );
    expect(exportedSvg.format).toBe("svg");
    expect(exportedSvg.content).toContain("<svg");

    const exportedGb = await callJsonTool<{ outputPath: string; sizeBytes: number }>(
      client,
      "construct_export",
      {
        construct: "pUC19",
        format: "gb",
        outputPath: path.join(externalDir, "pUC19_export.gb"),
      },
    );
    expect(fs.existsSync(exportedGb.outputPath)).toBe(true);
    expect(exportedGb.sizeBytes).toBeGreaterThan(500);

    const annotated = await callJsonTool<{ totalFeatureCount: number }>(
      client,
      "construct_auto_annotate",
      { construct: "pUC19", preserveExisting: false },
    );
    expect(annotated.totalFeatureCount).toBeGreaterThan(0);
  });

  it("runs ORF finder, protein analysis, restriction sites, digest, and virtual gel", async () => {
    const orfs = await callJsonTool<{ orfCount: number }>(client, "construct_find_orfs", {
      construct: "pUC19",
      minAaLength: 75,
    });
    expect(orfs.orfCount).toBeGreaterThanOrEqual(2);

    const protein = await callJsonTool<{
      analysis: { length: number; molecularWeightDa: number; isoelectricPoint: number };
    }>(client, "protein_analyze", {
      construct: "pET28a-eGFP",
      featureName: "eGFP",
    });
    expect(protein.analysis.length).toBeGreaterThan(200);
    expect(protein.analysis.molecularWeightDa).toBeGreaterThan(20000);

    const sites = await callJsonTool<{ siteCount: number }>(
      client,
      "construct_find_restriction_sites",
      { construct: "pUC19", enzymes: ["EcoRI", "HindIII"] },
    );
    expect(sites.siteCount).toBe(2);

    const digest = await callJsonTool<{ fragmentCount: number; fragmentSizesBp: number[] }>(
      client,
      "construct_simulate_digest",
      { construct: "pUC19", enzymes: ["EcoRI", "HindIII"] },
    );
    expect(digest.fragmentCount).toBe(2);
    expect(digest.fragmentSizesBp[0] + digest.fragmentSizesBp[1]).toBe(2686);

    const gel = await callJsonTool<{ simulation: { lanes: unknown[] } }>(
      client,
      "construct_simulate_gel",
      {
        lanes: [
          { label: "pUC19 EcoRI+HindIII", construct: "pUC19", enzymes: ["EcoRI", "HindIII"] },
          { label: "pUC19 Uncut", construct: "pUC19" },
        ],
        agarosePercent: 1.0,
      },
    );
    expect(gel.simulation.lanes).toHaveLength(3); // Ladder + 2 lanes
  });

  it("domesticates BsaI silently and executes Golden Gate, Gibson, Restriction, PCR, SDM Y66H, Batch, and Oligo Thermo", async () => {
    // 1. Silent domestication
    const dom = await callJsonTool<{
      sitesRemoved: number;
      sitesRemaining: number;
      proteinIdentityPreserved: boolean;
      savedPath: string;
    }>(client, "sequence_domesticate", {
      construct: "InsertWithBsaI",
      enzyme: "BsaI",
      organism: "ecoli",
      save: true,
      outputPath: "InsertDomesticated.pstash.json",
    });
    expect(dom.sitesRemoved).toBe(1);
    expect(dom.sitesRemaining).toBe(0);
    expect(dom.proteinIdentityPreserved).toBe(true);

    // 2. Golden Gate Assembly
    const gg = await callJsonTool<{
      productLength: number;
      fidelityReport: { overallFidelity: number; overhangs: string[] };
      primers: unknown[];
      savedPath: string;
    }>(client, "clone_golden_gate", {
      backbone: { construct: "pUC19", start: 400, end: 2200 },
      inserts: [{ construct: "InsertWithBsaI" }],
      enzyme: "BsaI",
      autoDomesticate: true,
      productName: "pUC19_GG_Reporter",
      save: true,
    });
    expect(gg.productLength).toBeGreaterThan(1900);
    expect(gg.fidelityReport.overallFidelity).toBeGreaterThan(0.8);
    expect(gg.primers.length).toBeGreaterThanOrEqual(2);

    // 3. Gibson Assembly
    const gibson = await callJsonTool<{ productLength: number; primers: unknown[] }>(
      client,
      "clone_gibson_assembly",
      {
        parts: [
          { construct: "pUC19", start: 0, end: 1800 },
          { construct: "InsertDomesticated" },
        ],
        overlapLength: 25,
        productName: "pUC19_Gibson_Reporter",
        save: true,
      },
    );
    expect(gibson.productLength).toBe(1800 + 240);
    expect(gibson.primers.length).toBeGreaterThanOrEqual(4);

    // 4. Restriction Ligation (EcoRI+HindIII cut insert into pUC19)
    const insertWithSites = `AAAAGAATTC${"ATGCCCAAAGGGTTTCCCAAATTTGGGCCCTAA".repeat(3)}AAGCTTAAAA`;
    await callJsonTool(client, "construct_create", {
      name: "EcoHindInsert",
      sequence: insertWithSites,
      topology: "linear",
    });
    const rest = await callJsonTool<{ productLength: number }>(
      client,
      "clone_restriction_ligation",
      {
        vector: "pUC19",
        inserts: [{ construct: "EcoHindInsert" }],
        vectorEnzymes: ["EcoRI", "HindIII"],
        productName: "pUC19_EcoHind_Clone",
        save: true,
      },
    );
    expect(rest.productLength).toBeGreaterThan(2600);

    // 5. PCR Design + Amplify + Oligo Thermo
    const designed = await callJsonTool<{
      pairs: Array<{ forward: { sequence: string }; reverse: { sequence: string } }>;
    }>(client, "pcr_design_primers", {
      construct: "pUC19",
      targetStart: 500,
      targetEnd: 1100,
      polymerase: "q5",
    });
    expect(designed.pairs.length).toBeGreaterThan(0);

    const pcr = await callJsonTool<{ ampliconLength: number; recommendedTa: number }>(
      client,
      "pcr_amplify",
      {
        template: "pUC19",
        forwardPrimer: designed.pairs[0].forward.sequence,
        reversePrimer: designed.pairs[0].reverse.sequence,
        polymerase: "q5",
      },
    );
    expect(pcr.ampliconLength).toBeGreaterThanOrEqual(550);
    expect(pcr.recommendedTa).toBeGreaterThan(50);

    const thermo = await callJsonTool<{ tm: { tm: number }; pairAnalysis: { pairTa: { recommendedTa: number } } }>(
      client,
      "oligo_thermodynamics",
      {
        sequence: designed.pairs[0].forward.sequence,
        pairSequence: designed.pairs[0].reverse.sequence,
        polymerase: "q5",
      },
    );
    expect(thermo.tm.tm).toBeGreaterThan(50);
    expect(thermo.pairAnalysis.pairTa.recommendedTa).toBeGreaterThan(50);

    // 6. SDM: eGFP Y66H -> BFP
    const sdm = await callJsonTool<{
      productName: string;
      codonChange: { refAa: string; altAa: string };
      savedPath: string;
    }>(client, "mutagenesis_design", {
      template: "pET28a-eGFP",
      mode: "codon_change",
      cdsFeatureName: "eGFP",
      aaMutation: "Y66H",
      productName: "pET28a-eBFP",
      save: true,
    });
    expect(sdm.codonChange.refAa).toBe("Y");
    expect(sdm.codonChange.altAa).toBe("H");

    // 7. Construct Diff detects Y66H amino-acid change!
    const diff = await callJsonTool<{
      diff: { identicalSequence: boolean; aminoAcidDiffs: Array<{ altAa: string }> };
    }>(client, "construct_diff", {
      constructA: "pET28a-eGFP",
      constructB: "pET28a-eBFP",
    });
    expect(diff.diff.identicalSequence).toBe(false);
    expect(diff.diff.aminoAcidDiffs.some((d) => d.altAa === "H")).toBe(true);

    // 8. Combinatorial Batch Assembly (1x2 = 2 combinations)
    const batch = await callJsonTool<{
      totalCombinations: number;
      deduplicatedPrimerCount: number;
    }>(client, "clone_combinatorial_batch", {
      method: "golden_gate",
      backbone: { construct: "pUC19", start: 400, end: 2200 },
      slots: [
        {
          slotName: "reporter",
          parts: [{ construct: "InsertDomesticated" }, { construct: "TestAmplicon" }],
        },
      ],
      goldenGateEnzyme: "BsaI",
    });
    expect(batch.totalCombinations).toBe(2);
    expect(batch.deduplicatedPrimerCount).toBeGreaterThan(0);
  });

  it("verifies Sanger .ab1 traces, whole-plasmid Nanopore consensus, CRISPR guides, codon optimization, and vault migration", async () => {
    // 1. Sanger .ab1 verification
    const slice = PUC19_CONSTRUCT.sequence.slice(200, 650);
    const ab1Path = path.join(externalDir, "puc19_read.ab1");
    fs.writeFileSync(ab1Path, buildSyntheticAb1(slice, "puc19_fwd"));

    const sangerRes = await callJsonTool<{ report: { passed: boolean; variants: unknown[] } }>(
      client,
      "verify_sanger_ab1",
      {
        reference: "pUC19",
        tracePaths: [ab1Path],
        minCoveragePercent: 10,
      },
    );
    expect(sangerRes.report.passed).toBe(true);
    expect(sangerRes.report.variants).toHaveLength(0);

    // 2. Whole-plasmid verification (exact rotated consensus)
    const rotated = PUC19_CONSTRUCT.sequence.slice(500) + PUC19_CONSTRUCT.sequence.slice(0, 500);
    const fastaPath = path.join(externalDir, "plasmidsaurus.fasta");
    fs.writeFileSync(fastaPath, `>pUC19_consensus\n${rotated}\n`, "utf8");

    const wpRes = await callJsonTool<{ report: { passed: boolean; coveragePercent: number } }>(
      client,
      "verify_whole_plasmid",
      {
        reference: "pUC19",
        readPaths: [fastaPath],
      },
    );
    expect(wpRes.report.passed).toBe(true);
    expect(wpRes.report.coveragePercent).toBeGreaterThanOrEqual(99);

    // 3. CRISPR guide design on eGFP
    const crispr = await callJsonTool<{ result: { guides: Array<{ spacer: string; onTargetScore: number }> } }>(
      client,
      "crispr_design_guides",
      {
        construct: "pET28a-eGFP",
        casEnzyme: "SpCas9",
        targetFeatureName: "eGFP",
        maxGuides: 5,
      },
    );
    expect(crispr.result.guides.length).toBeGreaterThan(0);
    expect(crispr.result.guides[0].spacer).toHaveLength(20);

    // 4. Codon optimization avoiding BsaI and BsmBI
    const opt = await callJsonTool<{
      proteinIdentityVerified: boolean;
      remainingForbiddenSites: unknown[];
    }>(client, "codon_optimize", {
      construct: "InsertWithBsaI",
      featureName: "ReporterCDS",
      organism: "human",
      avoidEnzymes: ["BsaI", "BsmBI"],
      seed: 42,
    });
    expect(opt.proteinIdentityVerified).toBe(true);
    expect(opt.remainingForbiddenSites).toHaveLength(0);

    // 5. Vault migration from synthetic Benchling ZIP (distinct plasmid sequence not yet in vault)
    const uniqueSeq = `ATGAAACGCATTAGCACCACCATTACCACCACCATCACCATTACCACAGGTAACGGTGCGGGCTGA${PUC19_CONSTRUCT.sequence.slice(0, 400)}`;
    const zipBytes = createZipArchive([
      {
        path: "ProjectA/MigratedPlasmid.gb",
        data: encodeUtf8(
          writeGenBank({
            ...PUC19_CONSTRUCT,
            id: "migrated-plasmid-1",
            name: "MigratedPlasmid",
            sequence: uniqueSeq,
            features: [],
          }),
        ),
      },
      {
        path: "Oligos.csv",
        data: encodeUtf8("Name,Bases,Notes\nM13_F,GTAAAACGACGGCCAGT,Seq primer\n"),
      },
    ]);
    const zipPath = path.join(externalDir, "benchling_export.zip");
    fs.writeFileSync(zipPath, zipBytes);

    const migrated = await callJsonTool<{
      ok: boolean;
      source: string;
      counts: { constructs: { imported: number }; oligos: { imported: number } };
    }>(client, "vault_migrate_import", {
      paths: [zipPath],
      source: "benchling",
      conflictStrategy: "skip",
    });
    expect(migrated.ok).toBe(true);
    expect(migrated.source).toBe("benchling");
    expect(migrated.counts.constructs.imported).toBe(1);
    expect(migrated.counts.oligos.imported).toBe(1);

    // Second run with skip must be idempotent (0 newly imported, 1 skipped)
    const migratedAgain = await callJsonTool<{
      ok: boolean;
      counts: { constructs: { imported: number; skipped: number } };
    }>(client, "vault_migrate_import", {
      paths: [zipPath],
      source: "benchling",
      conflictStrategy: "skip",
    });
    expect(migratedAgain.ok).toBe(true);
    expect(migratedAgain.counts.constructs.imported).toBe(0);
    expect(migratedAgain.counts.constructs.skipped).toBe(1);

    // Confirm SyncBridge delivered live WS events (poll briefly under parallel CI load)
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const types = new Set(receivedWsEvents.map((e) => e.type));
      if (
        types.has("construct.created") &&
        types.has("verification.completed") &&
        types.has("migration.completed")
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    const eventTypes = new Set(receivedWsEvents.map((e) => e.type));
    expect(eventTypes.has("construct.created")).toBe(true);
    expect(eventTypes.has("verification.completed")).toBe(true);
    expect(eventTypes.has("migration.completed")).toBe(true);
  });

  it("executes notion_sync_database for dry-run preview, push, and pulling new Notion rows into the vault", async () => {
    const missingTokenRes = await client.callTool({
      name: "notion_sync_database",
      arguments: { databaseId: "11111111-1111-1111-1111-111111111111" },
    });
    expect(missingTokenRes.isError).toBe(true);

    const dbId = "11111111-2222-3333-4444-555555555555";
    const schemaProps: Record<string, unknown> = {
      Construct: { type: "title", title: {} },
    };
    const origFetch = globalThis.fetch;
    const pushedTitles: string[] = [];

    globalThis.fetch = (async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      const bodyStr = typeof init?.body === "string" ? init.body : undefined;
      const cleanPath = url.replace("https://api.notion.com/v1", "").split("?")[0];

      if (cleanPath === `/databases/${dbId}` && method === "GET") {
        return new Response(
          JSON.stringify({
            id: dbId,
            title: [{ plain_text: "MCP Registry DB" }],
            properties: schemaProps,
          }),
          { status: 200 },
        );
      }
      if (cleanPath === `/databases/${dbId}` && method === "PATCH") {
        const patch = JSON.parse(bodyStr ?? "{}") as { properties: Record<string, Record<string, unknown>> };
        for (const [k, v] of Object.entries(patch.properties)) {
          schemaProps[k] = { type: Object.keys(v)[0], ...v };
        }
        return new Response(JSON.stringify({ id: dbId, properties: schemaProps }), { status: 200 });
      }
      if (cleanPath === `/databases/${dbId}/query` && method === "POST") {
        return new Response(
          JSON.stringify({
            has_more: false,
            results: [
              {
                id: "notion-row-pull-1",
                url: "https://notion.so/pull1",
                last_edited_time: "2026-12-17T12:00:00.000Z",
                properties: {
                  Construct: { type: "title", title: [{ plain_text: "pMcpPulled" }] },
                  "pStash ID": { type: "rich_text", rich_text: [{ plain_text: "mcp-pulled-1" }] },
                  Topology: { type: "select", select: { name: "linear" } },
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (cleanPath === "/blocks/notion-row-pull-1/children" && method === "GET") {
        return new Response(
          JSON.stringify({
            has_more: false,
            results: [
              {
                type: "code",
                code: {
                  language: "plain text",
                  rich_text: [{ plain_text: "ATGGTGAGCAAGGGCGAGGAGCTG" }],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (cleanPath === "/pages" && method === "POST") {
        const body = JSON.parse(bodyStr ?? "{}") as {
          properties: { Construct?: { title?: Array<{ text?: { content?: string } }> } };
        };
        const title = body.properties.Construct?.title?.[0]?.text?.content ?? "";
        pushedTitles.push(title);
        return new Response(
          JSON.stringify({ id: `page-${pushedTitles.length}`, url: "https://notion.so/created" }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    try {
      const dry = await callJsonTool<{
        ok: boolean;
        dryRun: boolean;
        created: number;
        pulled: number;
        savedPaths: string[];
      }>(client, "notion_sync_database", {
        databaseId: dbId,
        token: "ntn_mcp_test",
        constructs: ["pUC19"],
        direction: "both",
        dryRun: true,
      });
      expect(dry.ok).toBe(true);
      expect(dry.dryRun).toBe(true);
      expect(dry.created).toBe(1);
      expect(dry.pulled).toBe(1);
      expect(dry.savedPaths).toEqual([]);
      expect(pushedTitles).toHaveLength(0);

      const applied = await callJsonTool<{
        ok: boolean;
        dryRun: boolean;
        created: number;
        pulled: number;
        savedPaths: string[];
        ensuredColumns: string[];
      }>(client, "notion_sync_database", {
        databaseId: dbId,
        token: "ntn_mcp_test",
        constructs: ["pUC19"],
        direction: "both",
        dryRun: false,
      });
      expect(applied.ok).toBe(true);
      expect(applied.dryRun).toBe(false);
      expect(applied.created).toBe(1);
      expect(applied.pulled).toBe(1);
      expect(pushedTitles).toEqual(["pUC19"]);
      expect(applied.ensuredColumns).toContain("Deep Link");
      expect(applied.savedPaths).toEqual(["pMcpPulled.pstash.json"]);
      expect(fs.existsSync(path.join(vaultDir, "pMcpPulled.pstash.json"))).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("@pstash/mcp-server Security & Hardening Regression Suite", () => {
  let tmpDir: string;
  let vaultDir: string;
  let outsideDir: string;
  let secureInstance: PStashMcpServerInstance;
  let secureClient: Client;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pstash-mcp-sec-"));
    vaultDir = path.join(tmpDir, "vault");
    outsideDir = path.join(tmpDir, "outside");
    fs.mkdirSync(path.join(vaultDir, "Vectors"), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    fs.writeFileSync(
      path.join(vaultDir, "Vectors", "Existing.dna"),
      writeSnapGene({ ...PUC19_CONSTRUCT, id: "existing-vec-1", name: "Existing" }, { format: "dna" }),
    );
    fs.writeFileSync(
      path.join(vaultDir, "EGFP.prot"),
      writeSnapGene(
        {
          ...PUC19_CONSTRUCT,
          id: "prot-egfp",
          name: "EGFP_Protein",
          topology: "linear",
          moleculeType: "protein",
          sequence: "MVSKGEELFTGVVPILVELDGDVNGHKFSVSGEGEGDATYGKLTLKFICTTGKLPVPWPTLVTTLTYGVQCFSRYPDHMKQHDFFKSAMPEGYVQERTIFFKDDGNYKTRAEVKFEGDTLVNRIELKGIDFKEDGNILGHKLEYNYNSHNVYIMADKQKNGIKVNFKIRHNIEDGSVQLADHYQQNTPIGDGPVLLPDNHYLSTQSALSKDPNEKRDHMVLLEFVTAAGITLGMDELYK",
          features: [],
          primers: [],
          history: [],
          alignments: [],
        },
        { format: "prot" },
      ),
    );
    fs.writeFileSync(
      path.join(outsideDir, "secret.pstash.json"),
      writePstash({ ...PUC19_CONSTRUCT, id: "secret-out", name: "SecretOutside" }),
      "utf8",
    );

    // Default allowExternalPaths = false
    secureInstance = createPStashMcpServer({
      vaultDir,
      enableSync: false,
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    secureClient = new Client({ name: "sec-client", version: "0.1.0" });
    await Promise.all([secureInstance.server.connect(st), secureClient.connect(ct)]);
  });

  afterAll(async () => {
    await secureClient.close();
    await secureInstance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("blocks external reads, writes, migrations, and symlink escapes by default", async () => {
    const outsideSecret = path.join(outsideDir, "secret.pstash.json");
    const outsideWrite = path.join(outsideDir, "pwned.gb");

    // 1. External construct read rejected
    const readRes = await secureClient.callTool({
      name: "construct_get",
      arguments: { construct: outsideSecret },
    });
    expect(readRes.isError).toBe(true);

    // 2. External export write rejected
    const exportRes = await secureClient.callTool({
      name: "construct_export",
      arguments: { construct: "Existing", format: "gb", outputPath: outsideWrite },
    });
    expect(exportRes.isError).toBe(true);
    expect(fs.existsSync(outsideWrite)).toBe(false);

    // 3. External migration scan rejected
    const migRes = await secureClient.callTool({
      name: "vault_migrate_import",
      arguments: { paths: [outsideDir], source: "auto" },
    });
    expect(migRes.isError).toBe(true);

    // 4. Symlink escape inside vault blocked by realpathSync
    const symlinkFile = path.join(vaultDir, "escape.pstash.json");
    const symlinkDir = path.join(vaultDir, "escape_dir");
    fs.symlinkSync(outsideSecret, symlinkFile);
    fs.symlinkSync(outsideDir, symlinkDir);

    const symlinkRead = await secureClient.callTool({
      name: "construct_get",
      arguments: { construct: "escape.pstash.json" },
    });
    expect(symlinkRead.isError).toBe(true);

    const symlinkWrite = await secureClient.callTool({
      name: "construct_export",
      arguments: {
        construct: "Existing",
        format: "gb",
        outputPath: "escape_dir/escaped_export.gb",
      },
    });
    expect(symlinkWrite.isError).toBe(true);
    expect(fs.existsSync(path.join(outsideDir, "escaped_export.gb"))).toBe(false);

    // Clean up symlinks for subsequent tests
    fs.unlinkSync(symlinkFile);
    fs.unlinkSync(symlinkDir);
  });

  it("blocks ZIP-slip traversal in VaultManager.writeNote()", () => {
    const vault = new VaultManager(vaultDir);
    expect(() =>
      vault.writeNote({
        id: "evil-note",
        title: "PwnedNote",
        folder: "../..",
        markdown: "# escaped",
        linkedConstructNames: [],
        attachments: [],
        sourceFile: "../../PwnedNote.html",
      }),
    ).toThrow(/ZIP-slip|traversal|outside/i);
    expect(fs.existsSync(path.join(tmpDir, "PwnedNote.md"))).toBe(false);
  });

  it("preserves existing subfolder constructs without duplicating into root during migration", async () => {
    const uniqueSeq = `ATGAAACGCATTAGCACCACCATTACCACCACCATCACCATTACCACAGGTAACGGTGCGGGCTGA${PUC19_CONSTRUCT.sequence.slice(0, 300)}`;
    const zipInsideVault = path.join(vaultDir, "incoming.zip");
    fs.writeFileSync(
      zipInsideVault,
      createZipArchive([
        {
          path: "ProjectB/FreshPlasmid.gb",
          data: encodeUtf8(
            writeGenBank({
              ...PUC19_CONSTRUCT,
              id: "fresh-1",
              name: "FreshPlasmid",
              sequence: uniqueSeq,
              features: [],
            }),
          ),
        },
      ]),
    );

    const mig = await callJsonTool<{
      ok: boolean;
      writtenConstructs: string[];
    }>(secureClient, "vault_migrate_import", {
      paths: ["incoming.zip"],
      source: "benchling",
      conflictStrategy: "skip",
    });
    expect(mig.ok).toBe(true);
    expect(mig.writtenConstructs).toEqual(["ProjectB/FreshPlasmid.pstash.json"]);
    // Existing construct in Vectors/Existing.dna MUST NOT be duplicated at vault root!
    expect(fs.existsSync(path.join(vaultDir, "Existing.pstash.json"))).toBe(false);
    expect(fs.existsSync(path.join(vaultDir, "Vectors", "Existing.dna"))).toBe(true);
  });

  it("surfaces explicit ambiguity error on duplicate construct names across folders", async () => {
    fs.mkdirSync(path.join(vaultDir, "FolderA"), { recursive: true });
    fs.mkdirSync(path.join(vaultDir, "FolderB"), { recursive: true });
    fs.writeFileSync(
      path.join(vaultDir, "FolderA", "DupPlasmid.pstash.json"),
      writePstash({ ...PUC19_CONSTRUCT, id: "dup-a", name: "DupPlasmid" }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(vaultDir, "FolderB", "DupPlasmid.pstash.json"),
      writePstash({ ...PUC19_CONSTRUCT, id: "dup-b", name: "DupPlasmid" }),
      "utf8",
    );

    const res = await secureClient.callTool({
      name: "construct_get",
      arguments: { construct: "DupPlasmid" },
    });
    expect(res.isError).toBe(true);
    const txt = (res.content as Array<{ text?: string }>)[0]?.text ?? "";
    expect(txt).toMatch(/Ambiguous/i);
  });

  it("rejects protein constructs in DNA-only tools, accepts Esp3I in Golden Gate, and avoids SyncBridge double-recording", async () => {
    const digestProt = await secureClient.callTool({
      name: "construct_simulate_digest",
      arguments: { construct: "EGFP_Protein", enzymes: ["EcoRI"] },
    });
    expect(digestProt.isError).toBe(true);

    const pcrProt = await secureClient.callTool({
      name: "pcr_design_primers",
      arguments: { construct: "EGFP_Protein", targetStart: 0, targetEnd: 100 },
    });
    expect(pcrProt.isError).toBe(true);

    const exportProtAsDna = await secureClient.callTool({
      name: "construct_export",
      arguments: { construct: "EGFP_Protein", format: "dna" },
    });
    expect(exportProtAsDna.isError).toBe(true);

    // Esp3I is accepted in prompt & Golden Gate schema
    const esp3iPrompt = await secureClient.getPrompt({
      name: "design_golden_gate_cloning",
      arguments: { backbone: "Vectors/Existing.dna", inserts: "ProjectB/FreshPlasmid.pstash.json", enzyme: "Esp3I" },
    });
    expect(esp3iPrompt.messages.length).toBeGreaterThan(0);

    // SyncBridge.emitNonBlocking records each event exactly ONCE
    const bridge = new SyncBridge({ enabled: true, wsUrl: "ws://127.0.0.1:1", connectTimeoutMs: 50 });
    bridge.emitConstructOpened("/tmp/test.dna", "test-id", false);
    expect(bridge.getRecentEvents()).toHaveLength(1);
  });

  it("blocks path traversal in construct_export_pdf while permitting in-vault PDF exports", async () => {
    const escapedPdf = path.resolve(vaultDir, "../../outside.pdf");
    const traversalRes = await secureClient.callTool({
      name: "construct_export_pdf",
      arguments: { construct: "Vectors/Existing.dna", outputPath: "../../outside.pdf" },
    });
    expect(traversalRes.isError).toBe(true);
    expect(fs.existsSync(escapedPdf)).toBe(false);

    const outsideAbsPdf = path.join(outsideDir, "escaped.pdf");
    const absRes = await secureClient.callTool({
      name: "construct_export_pdf",
      arguments: { construct: "Vectors/Existing.dna", outputPath: outsideAbsPdf },
    });
    expect(absRes.isError).toBe(true);
    expect(fs.existsSync(outsideAbsPdf)).toBe(false);

    // Valid vault-relative PDF export succeeds
    const validRes = await callJsonTool<{ ok: boolean; savedPath?: string; byteLength: number }>(
      secureClient,
      "construct_export_pdf",
      { construct: "Vectors/Existing.dna", outputPath: "reports/existing.pdf" },
    );
    expect(validRes.ok).toBe(true);
    expect(validRes.byteLength).toBeGreaterThan(100);
    expect(fs.existsSync(path.join(vaultDir, "reports", "existing.pdf"))).toBe(true);
  });
});
