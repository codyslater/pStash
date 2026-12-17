import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import {
  type Construct,
  PET28A_EGFP_CONSTRUCT,
  PUC19_CONSTRUCT,
  createBaseConstruct,
  createZipArchive,
  encodeUtf8,
  parseMultipleConstructs,
  reverseComplement,
  translateFeature,
  writePstash,
  writeGenBank,
  writeSnapGene,
} from "@pstash/bio-core";

const CLI_BIN = path.resolve(__dirname, "../dist/index.js");

function runCliCmd(
  args: string[],
  envOverrides: Record<string, string> = {},
): { status: number; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      NO_COLOR: "1",
      PSTASH_DISABLE_SYNC: "1",
      ...envOverrides,
    },
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function runCliAsync(
  args: string[],
  envOverrides: Record<string, string> = {},
): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_BIN, ...args], {
      env: {
        ...process.env,
        NO_COLOR: "1",
        PSTASH_DISABLE_SYNC: "1",
        ...envOverrides,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    child.on("close", (code) => {
      resolve({ status: code ?? 1, stdout, stderr });
    });
  });
}

function runCliJson<T = Record<string, unknown>>(
  args: string[],
  expectedStatus = 0,
  envOverrides: Record<string, string> = {},
): T {
  const res = runCliCmd(args, envOverrides);
  expect(res.status, `CLI stderr: ${res.stderr}\nstdout: ${res.stdout}`).toBe(expectedStatus);
  // Strict --json check: stdout MUST parse cleanly with zero stray non-JSON text
  return JSON.parse(res.stdout) as T;
}

describe("@pstash/cli E2E", () => {
  let tmpDir: string;
  let puc19Path: string;
  let egfpPath: string;
  let insertBsaIPath: string;

  beforeAll(() => {
    if (!fs.existsSync(CLI_BIN)) {
      throw new Error(`Built CLI binary not found at ${CLI_BIN}. Run npm run build:cli first.`);
    }
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pstash-cli-test-"));
    puc19Path = path.join(tmpDir, "pUC19.pstash.json");
    egfpPath = path.join(tmpDir, "pET28a-eGFP.dna");
    insertBsaIPath = path.join(tmpDir, "InsertWithBsaI.pstash.json");

    fs.writeFileSync(puc19Path, writePstash(PUC19_CONSTRUCT), "utf8");
    fs.writeFileSync(egfpPath, writeSnapGene(PET28A_EGFP_CONSTRUCT, { format: "dna" }));

    const cds =
      "ATGGCTAGCAAAGGTCTCAAAGTTACCGGCGAAGAACTGTTCACCGGCGTTGTGCCGATCCTGGTGGAACTGGATGGCGACGTGAACGGCCACAAATTCAGCGTGTCCGGCGAGGGTGAAGGCGATGCCACCTACGGCAAGCTGACCCTGAAGTTCATCTGCACCACCGGCAAGCTGCCCGTGCCCTGGCCCACCCTCGTGACCACCCTGACCTACGGCGTGCAGTGCTTCAGCCGCTAA";
    fs.writeFileSync(
      insertBsaIPath,
      writePstash({
        ...PUC19_CONSTRUCT,
        id: "insert-bsai",
        name: "InsertWithBsaI",
        topology: "linear",
        sequence: cds,
        features: [
          {
            id: "cds-1",
            name: "ReporterCDS",
            type: "CDS",
            segments: [{ start: 0, end: cds.length }],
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
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("inspects constructs in both human and strict --json modes", () => {
    const json = runCliJson<{
      ok: boolean;
      name: string;
      length: number;
      topology: string;
      uniqueCutterCount: number;
    }>(["inspect", puc19Path, "--json"]);
    expect(json.ok).toBe(true);
    expect(json.name).toBe("pUC19");
    expect(json.length).toBe(2686);
    expect(json.topology).toBe("circular");
    expect(json.uniqueCutterCount).toBeGreaterThan(20);

    const human = runCliCmd(["inspect", puc19Path]);
    expect(human.status).toBe(0);
    expect(human.stdout).toContain("pUC19");
    expect(human.stdout).toContain("2,686 bp");
  });

  it("converts .pstash.json <-> .dna <-> .gb <-> .svg losslessly", () => {
    const dnaOut = path.join(tmpDir, "pUC19_out.dna");
    const gbOut = path.join(tmpDir, "pUC19_out.gb");
    const svgOut = path.join(tmpDir, "pUC19_map.svg");

    const r1 = runCliJson<{ ok: boolean; format: string; length: number }>([
      "convert",
      puc19Path,
      "-o",
      dnaOut,
      "--json",
    ]);
    expect(r1.format).toBe("dna");
    expect(r1.length).toBe(2686);

    const r2 = runCliJson<{ ok: boolean; format: string; length: number }>([
      "convert",
      dnaOut,
      "-o",
      gbOut,
      "--json",
    ]);
    expect(r2.format).toBe("genbank");
    expect(r2.length).toBe(2686);

    const r3 = runCliJson<{ ok: boolean; format: string; sizeBytes: number }>([
      "convert",
      gbOut,
      "-o",
      svgOut,
      "--theme",
      "dark",
      "--json",
    ]);
    expect(r3.format).toBe("svg");
    expect(fs.readFileSync(svgOut, "utf8")).toContain("<svg");
  });

  it("simulates digest with ASCII agarose gel and --json output", () => {
    const json = runCliJson<{
      ok: boolean;
      fragmentCount: number;
      fragmentSizesBp: number[];
      gel: { lanes: unknown[] };
    }>(["digest", puc19Path, "-e", "EcoRI,HindIII", "--gel", "--agarose", "1.0", "--json"]);
    expect(json.ok).toBe(true);
    expect(json.fragmentCount).toBe(2);
    expect(json.fragmentSizesBp[0] + json.fragmentSizesBp[1]).toBe(2686);
    expect(json.gel.lanes).toHaveLength(3);

    const ascii = runCliCmd(["digest", puc19Path, "-e", "EcoRI,HindIII", "--gel"]);
    expect(ascii.status).toBe(0);
    expect(ascii.stdout).toContain("Virtual Agarose Gel");
    expect(ascii.stdout).toContain("Wells");
  });

  it("domesticates BsaI silently and clones via Golden Gate, SDM Y66H, and diffs binary .dna files", () => {
    const domOut = path.join(tmpDir, "InsertDom.pstash.json");
    const dom = runCliJson<{
      ok: boolean;
      sitesRemoved: number;
      sitesRemaining: number;
      proteinIdentityPreserved: boolean;
    }>(["domesticate", insertBsaIPath, "-e", "BsaI", "--organism", "ecoli", "-o", domOut, "--json"]);
    expect(dom.ok).toBe(true);
    expect(dom.sitesRemoved).toBe(1);
    expect(dom.sitesRemaining).toBe(0);
    expect(dom.proteinIdentityPreserved).toBe(true);

    const ggOut = path.join(tmpDir, "GG_product.pstash.json");
    const ggCsv = path.join(tmpDir, "GG_primers.csv");
    const ggProto = path.join(tmpDir, "GG_protocol.md");
    const gg = runCliJson<{
      ok: boolean;
      length: number;
      goldenGateReport: { overallFidelity: number };
    }>([
      "clone",
      "goldengate",
      `${puc19Path}:400-2200`,
      insertBsaIPath,
      "-e",
      "BsaI",
      "-o",
      ggOut,
      "--primers-csv",
      ggCsv,
      "--protocol",
      ggProto,
      "--json",
    ]);
    expect(gg.ok).toBe(true);
    expect(gg.length).toBeGreaterThan(1900);
    expect(gg.goldenGateReport.overallFidelity).toBeGreaterThan(0.8);
    expect(fs.existsSync(ggCsv)).toBe(true);
    expect(fs.existsSync(ggProto)).toBe(true);

    // SDM Y66H on pET28a-eGFP.dna -> save as .dna and run semantic binary diff!
    const bfpDna = path.join(tmpDir, "pET28a-eBFP.dna");
    const sdm = runCliJson<{
      ok: boolean;
      codonChange: { refAa: string; altAa: string };
    }>([
      "clone",
      "sdm",
      egfpPath,
      "--feature",
      "eGFP",
      "--mutation",
      "Y66H",
      "-o",
      bfpDna,
      "--json",
    ]);
    expect(sdm.ok).toBe(true);
    expect(sdm.codonChange.refAa).toBe("Y");
    expect(sdm.codonChange.altAa).toBe("H");

    const diff = runCliJson<{
      ok: boolean;
      identicalSequence: boolean;
      aminoAcidDiffs: Array<{ refAa: string; altAa: string }>;
    }>(["diff", egfpPath, bfpDna, "--json"]);
    expect(diff.ok).toBe(true);
    expect(diff.identicalSequence).toBe(false);
    expect(diff.aminoAcidDiffs.some((d) => d.refAa === "Y" && d.altAa === "H")).toBe(true);
  });

  it("verifies whole-plasmid consensus with exit code 0 for exact match and exit code 1 for mutations", () => {
    const exactFa = path.join(tmpDir, "exact_consensus.fa");
    const rotated = PUC19_CONSTRUCT.sequence.slice(300) + PUC19_CONSTRUCT.sequence.slice(0, 300);
    fs.writeFileSync(exactFa, `>exact\n${rotated}\n`, "utf8");

    const passRes = runCliJson<{ ok: boolean; passed: boolean; coveragePercent: number }>(
      ["verify", puc19Path, exactFa, "--fastq", "--json"],
      0,
    );
    expect(passRes.ok).toBe(true);
    expect(passRes.passed).toBe(true);
    expect(passRes.coveragePercent).toBeGreaterThanOrEqual(99);

    // Introduce point mutation in AmpR coding region -> expect exit code 1!
    const mutatedSeq =
      PUC19_CONSTRUCT.sequence.slice(0, 1900) +
      (PUC19_CONSTRUCT.sequence[1900] === "A" ? "G" : "A") +
      PUC19_CONSTRUCT.sequence.slice(1901);
    const mutFa = path.join(tmpDir, "mutated_consensus.fa");
    fs.writeFileSync(mutFa, `>mutated\n${mutatedSeq}\n`, "utf8");

    const failRes = runCliJson<{ ok: boolean; passed: boolean; variants: unknown[] }>(
      ["verify", puc19Path, mutFa, "--fastq", "--json"],
      1,
    );
    expect(failRes.ok).toBe(false);
    expect(failRes.passed).toBe(false);
    expect(failRes.variants.length).toBeGreaterThan(0);
  });

  it("runs crispr, codon-opt, primers, migrate (dry-run + apply + idempotent), init-agent, git-init, and live WS open", async () => {
    const crispr = runCliJson<{ ok: boolean; guides: Array<{ spacer: string }> }>([
      "crispr",
      egfpPath,
      "--cas",
      "SpCas9",
      "--feature",
      "eGFP",
      "--top",
      "5",
      "--json",
    ]);
    expect(crispr.ok).toBe(true);
    expect(crispr.guides.length).toBeGreaterThan(0);
    expect(crispr.guides.length).toBeLessThanOrEqual(5);

    const opt = runCliJson<{
      ok: boolean;
      proteinIdentityVerified: boolean;
      remainingForbiddenSites: unknown[];
    }>([
      "codon-opt",
      insertBsaIPath,
      "--feature",
      "ReporterCDS",
      "--organism",
      "human",
      "--avoid",
      "BsaI,BsmBI",
      "--seed",
      "7",
      "--json",
    ]);
    expect(opt.ok).toBe(true);
    expect(opt.proteinIdentityVerified).toBe(true);
    expect(opt.remainingForbiddenSites).toHaveLength(0);

    const primerCheck = runCliJson<{ ok: boolean; tm: { tm: number } }>([
      "primers",
      "check",
      "GTAAAACGACGGCCAGTGAATT",
      "--polymerase",
      "q5",
      "--json",
    ]);
    expect(primerCheck.ok).toBe(true);
    expect(primerCheck.tm.tm).toBeGreaterThan(50);

    // Benchling ZIP migration (dry-run, apply, idempotent second run)
    const migrateVault = path.join(tmpDir, "migrated_vault");
    const zipBytes = createZipArchive([
      {
        path: "Vectors/pUC19_Benchling.gb",
        data: encodeUtf8(writeGenBank({ ...PUC19_CONSTRUCT, name: "pUC19_Benchling" })),
      },
      {
        path: "Oligos.csv",
        data: encodeUtf8("Name,Bases,Notes\nSeqF,TGTAAAACGACGGCCAGT,Fwd\n"),
      },
    ]);
    const zipPath = path.join(tmpDir, "benchling.zip");
    fs.writeFileSync(zipPath, zipBytes);

    const dry = runCliJson<{
      ok: boolean;
      dryRun: boolean;
      counts: { constructs: { imported: number } };
    }>(["migrate", "--from", "benchling", zipPath, "--vault", migrateVault, "--dry-run", "--json"]);
    expect(dry.ok).toBe(true);
    expect(dry.dryRun).toBe(true);
    expect(dry.counts.constructs.imported).toBe(1);
    expect(fs.existsSync(migrateVault)).toBe(false);

    const applied = runCliJson<{
      ok: boolean;
      counts: { constructs: { imported: number }; oligos: { imported: number } };
    }>(["migrate", "--from", "benchling", zipPath, "--vault", migrateVault, "--json"]);
    expect(applied.ok).toBe(true);
    expect(applied.counts.constructs.imported).toBe(1);
    expect(applied.counts.oligos.imported).toBe(1);

    const second = runCliJson<{
      ok: boolean;
      counts: { constructs: { imported: number; skipped: number } };
    }>([
      "migrate",
      "--from",
      "benchling",
      zipPath,
      "--vault",
      migrateVault,
      "--conflict",
      "skip",
      "--json",
    ]);
    expect(second.ok).toBe(true);
    expect(second.counts.constructs.imported).toBe(0);
    expect(second.counts.constructs.skipped).toBe(1);

    // init-agent & git-init
    const agentDir = path.join(tmpDir, "agent_docs");
    const initAgent = runCliJson<{ ok: boolean; files: string[]; toolCount: number }>([
      "init-agent",
      "--dir",
      agentDir,
      "--json",
    ]);
    expect(initAgent.ok).toBe(true);
    expect(initAgent.toolCount).toBeGreaterThanOrEqual(35);
    expect(fs.existsSync(path.join(agentDir, "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(agentDir, "AGENTS.md"))).toBe(true);

    const gitInit = runCliJson<{ ok: boolean; gitattributesPath: string }>([
      "git-init",
      "--dir",
      agentDir,
      "--json",
    ]);
    expect(gitInit.ok).toBe(true);
    expect(fs.readFileSync(gitInit.gitattributesPath, "utf8")).toContain("*.dna diff=snapgene");

    // Live WebSocket `pstash open` verification (use async spawn so test event loop services WS)
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => wss.once("listening", resolve));
    const addr = wss.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const received: Array<{ type: string }> = [];
    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        received.push(JSON.parse(raw.toString("utf8")) as { type: string });
      });
    });

    const openRaw = await runCliAsync(
      ["open", puc19Path, "--ws-url", `ws://127.0.0.1:${port}`, "--json"],
      { PSTASH_DISABLE_SYNC: "0" },
    );
    expect(openRaw.status).toBe(0);
    const openRes = JSON.parse(openRaw.stdout) as { ok: boolean; delivered: boolean };
    expect(openRes.ok).toBe(true);
    expect(openRes.delivered).toBe(true);
    expect(received.some((m) => m.type === "construct.opened")).toBe(true);

    await new Promise<void>((resolve) => wss.close(() => resolve()));

    // Additional coverage: annotate, textconv, clone gibson, primers design
    const ann = runCliJson<{ ok: boolean; totalFeatureCount: number }>([
      "annotate",
      puc19Path,
      "--replace-existing",
      "--json",
    ]);
    expect(ann.ok).toBe(true);
    expect(ann.totalFeatureCount).toBeGreaterThan(0);

    const tc = runCliCmd(["textconv", egfpPath]);
    expect(tc.status).toBe(0);
    expect(tc.stdout).toContain("Name: pET28a-eGFP");

    const gibson = runCliJson<{ ok: boolean; length: number }>([
      "clone",
      "gibson",
      `${puc19Path}:0-1500`,
      insertBsaIPath,
      "--json",
    ]);
    expect(gibson.ok).toBe(true);
    expect(gibson.length).toBe(1500 + 240);

    const pdesign = runCliJson<{ ok: boolean; pairCount: number }>([
      "primers",
      "design",
      puc19Path,
      "--start",
      "400",
      "--end",
      "900",
      "--polymerase",
      "q5",
      "--json",
    ]);
    expect(pdesign.ok).toBe(true);
    expect(pdesign.pairCount).toBeGreaterThan(0);
  });

  it("executes properly when invoked through a symlink (npm link / npm i -g regression)", () => {
    const symlinkBin = path.join(tmpDir, "pstash-symlink.mjs");
    fs.symlinkSync(CLI_BIN, symlinkBin);

    const res = spawnSync(process.execPath, [symlinkBin, "starters", "--json"], {
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1", PSTASH_DISABLE_SYNC: "1" },
    });
    expect(res.status, `stderr: ${res.stderr}`).toBe(0);
    const parsed = JSON.parse(res.stdout) as { ok: boolean; starters: unknown[] };
    expect(parsed.ok).toBe(true);
    expect(parsed.starters.length).toBeGreaterThan(0);
  });

  it("emits valid JSON { ok: false, error } on Commander parse errors when --json is passed", () => {
    const missingOpt = runCliCmd(["convert", "pUC19", "--json"]);
    expect(missingOpt.status).not.toBe(0);
    const parsedMissing = JSON.parse(missingOpt.stdout) as { ok: boolean; error: string };
    expect(parsedMissing.ok).toBe(false);
    expect(parsedMissing.error).toMatch(/output/i);

    const unknownOpt = runCliCmd(["inspect", "pUC19", "--definitely-unknown-flag", "--json"]);
    expect(unknownOpt.status).not.toBe(0);
    const parsedUnknown = JSON.parse(unknownOpt.stdout) as { ok: boolean; error: string };
    expect(parsedUnknown.ok).toBe(false);
    expect(parsedUnknown.error).toMatch(/unknown option/i);
  });

  it("rejects protein constructs in DNA-only commands and blocks invalid numbers/enzymes/enums", () => {
    const protPath = path.join(tmpDir, "egfp.prot");
    fs.writeFileSync(
      protPath,
      writeSnapGene(
        {
          ...PUC19_CONSTRUCT,
          id: "cli-prot-egfp",
          name: "EGFP_Prot",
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

    // Protein rejected across DNA-only commands
    for (const args of [
      ["digest", protPath, "-e", "EcoRI", "--json"],
      ["primers", "design", protPath, "--json"],
      ["domesticate", protPath, "-e", "BsaI", "--json"],
      ["crispr", protPath, "--json"],
      ["codon-opt", protPath, "--organism", "ecoli", "--json"],
      ["convert", protPath, "-o", path.join(tmpDir, "bad.dna"), "--json"],
    ]) {
      const parsed = runCliJson<{ ok: boolean; error: string }>(args, 1);
      expect(parsed.ok).toBe(false);
      expect(parsed.error.length).toBeGreaterThan(0);
    }

    // NaN SDM position rejected cleanly
    const badSdm = runCliJson<{ ok: boolean; error: string }>(
      ["clone", "sdm", "pUC19", "--position", "abc", "--seq", "AAA", "--json"],
      1,
    );
    expect(badSdm.ok).toBe(false);
    expect(badSdm.error).toMatch(/--position/i);

    // Unknown enzyme & negative agarose rejected in digest
    const unknownEnz = runCliJson<{ ok: boolean; error: string }>(
      ["digest", "pUC19", "-e", "EcoR1", "--json"],
      1,
    );
    expect(unknownEnz.ok).toBe(false);
    expect(unknownEnz.error).toMatch(/Unknown restriction enzyme/i);

    const negAgarose = runCliJson<{ ok: boolean; error: string }>(
      ["digest", "pUC19", "-e", "EcoRI", "--agarose", "-5", "--json"],
      1,
    );
    expect(negAgarose.ok).toBe(false);

    // Invalid primer sequence / polymerase / order format rejected
    const badPrimer = runCliJson<{ ok: boolean; error: string }>(
      ["primers", "check", "12345", "--polymerase", "bogus", "--json"],
      1,
    );
    expect(badPrimer.ok).toBe(false);

    const badOrderFmt = runCliJson<{ ok: boolean; error: string }>(
      ["primers", "order", "pUC19", "--format", "bogus", "--json"],
      1,
    );
    expect(badOrderFmt.ok).toBe(false);

    // Virtual starter plasmid rejected for --save without -o and for open
    const starterSave = runCliJson<{ ok: boolean; error: string }>(
      ["annotate", "pUC19", "--save", "--json"],
      1,
    );
    expect(starterSave.ok).toBe(false);
    expect(starterSave.error).toMatch(/virtual starter/i);

    const starterOpen = runCliJson<{ ok: boolean; error: string }>(["open", "pUC19", "--json"], 1);
    expect(starterOpen.ok).toBe(false);
    expect(starterOpen.error).toMatch(/virtual starter/i);

    // Mutually exclusive --ab1 and --fastq rejected
    const bothFlags = runCliJson<{ ok: boolean; error: string }>(
      ["verify", "pUC19", puc19Path, "--ab1", "--fastq", "--json"],
      1,
    );
    expect(bothFlags.ok).toBe(false);
  });

  it("loads .pstash/custom-features.json in `pstash annotate` and prints --help examples", () => {
    const customVault = path.join(tmpDir, "custom_feat_vault");
    fs.mkdirSync(path.join(customVault, ".pstash"), { recursive: true });
    const motif = "ATGAAACGCATTAGCACCACCATTACCACCACCATCACCATTACCACAGGTAACGGTGCGGGCTGA";
    fs.writeFileSync(
      path.join(customVault, ".pstash", "custom-features.json"),
      JSON.stringify([
        {
          id: "cf-1",
          name: "LabCustomTag",
          type: "misc_feature",
          sequence: motif,
          strand: 1,
          color: "#FF00AA",
        },
      ]),
      "utf8",
    );
    const targetFasta = path.join(customVault, "unannotated.fa");
    fs.writeFileSync(targetFasta, `>CustomTest\nAAAAA${motif}TTTTT\n`, "utf8");

    const ann = runCliJson<{
      ok: boolean;
      newFeatures: Array<{ name: string }>;
    }>(["annotate", targetFasta, "--vault", customVault, "--json"]);
    expect(ann.ok).toBe(true);
    expect(ann.newFeatures.some((f) => f.name === "LabCustomTag")).toBe(true);

    // Verify usage examples in --help
    const help = runCliCmd(["--help"]);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("Examples:");
    expect(help.stdout).toContain("pUC19:400-2200:rc");
  });

  it("preserves untouched multi-record entries across convert, annotate --save, codon-opt, and domesticate; redirects FASTA annotate --save to .pstash.json", () => {
    const rec0 = createBaseConstruct({
      name: "MultiZero",
      sequence:
        "ATGAAACGCATTAGCACCACCATTGGTCTCACCACCATCACCATTACCACAGGTAACGGTGCGGGCTGA",
      topology: "linear",
      moleculeType: "dsDNA",
    });
    rec0.features = [
      {
        id: "cds-0",
        name: "ZeroCds",
        type: "CDS",
        strand: 1,
        segments: [{ start: 0, end: 69 }],
        color: "#22c55e",
      },
    ];
    const rec1 = createBaseConstruct({
      name: "MultiOne",
      sequence:
        "ATGAGAAGGCTAATACCCGGACTAAGAAGGCTAATACCCGGACTAAGAAGGCTAATACCCGGACTATAA",
      topology: "linear",
      moleculeType: "dsDNA",
    });
    rec1.features = [
      {
        id: "cds-1",
        name: "OneCds",
        type: "CDS",
        strand: 1,
        segments: [{ start: 0, end: 69 }],
        color: "#3b82f6",
      },
    ];

    const multiGb = path.join(tmpDir, "cli_multi.gb");
    fs.writeFileSync(
      multiGb,
      `${writeGenBank(rec0).trimEnd()}\n${writeGenBank(rec1).trimEnd()}\n`,
      "utf8",
    );

    // 1. convert multi.gb -o out.fasta converts ALL records
    const outFa = path.join(tmpDir, "cli_multi_out.fasta");
    const convAll = runCliJson<{ ok: boolean; recordCount: number }>([
      "convert",
      multiGb,
      "-o",
      outFa,
      "--json",
    ]);
    expect(convAll.ok).toBe(true);
    expect(convAll.recordCount).toBe(2);
    const parsedOutFa = parseMultipleConstructs(new Uint8Array(fs.readFileSync(outFa)), "cli_multi_out.fasta");
    expect(parsedOutFa.map((r) => r.name)).toEqual(["MultiZero", "MultiOne"]);

    // Converting multi-record into single-record .dna refuses silent truncation
    const convTrunc = runCliJson<{ ok: boolean; error: string }>(
      ["convert", multiGb, "-o", path.join(tmpDir, "bad_multi.dna"), "--json"],
      1,
    );
    expect(convTrunc.ok).toBe(false);
    expect(convTrunc.error).toMatch(/single-record format/i);

    // 2. domesticate record #0 in-place into multi.gb preserves untouched record #1
    const dom = runCliJson<{ ok: boolean; sitesRemoved: number }>([
      "domesticate",
      `${multiGb}#0`,
      "-e",
      "BsaI",
      "-o",
      multiGb,
      "--json",
    ]);
    expect(dom.ok).toBe(true);
    expect(dom.sitesRemoved).toBeGreaterThanOrEqual(1);
    const afterDom = parseMultipleConstructs(new Uint8Array(fs.readFileSync(multiGb)), "cli_multi.gb");
    expect(afterDom.length).toBe(2);
    expect(afterDom[1].name).toBe("MultiOne");
    expect(afterDom[1].sequence).toBe(rec1.sequence);

    // 3. codon-opt record #1 in-place into multi.gb preserves record #0
    const opt = runCliJson<{ ok: boolean; proteinIdentityVerified: boolean }>([
      "codon-opt",
      `${multiGb}#1`,
      "--organism",
      "ecoli",
      "--feature",
      "OneCds",
      "-o",
      multiGb,
      "--json",
    ]);
    expect(opt.ok).toBe(true);
    expect(opt.proteinIdentityVerified).toBe(true);
    const afterOpt = parseMultipleConstructs(new Uint8Array(fs.readFileSync(multiGb)), "cli_multi.gb");
    expect(afterOpt.length).toBe(2);
    expect(afterOpt[0].sequence).toBe(afterDom[0].sequence);
    expect(afterOpt[1].name).toBe("MultiOne");

    // 4. pstash annotate foo.fa --save writes foo.pstash.json and leaves foo.fa untouched
    const rawFa = path.join(tmpDir, "annotate_me.fa");
    const rawFaContent = `>annotate_me\n${PUC19_CONSTRUCT.sequence}\n`;
    fs.writeFileSync(rawFa, rawFaContent, "utf8");
    const annSave = runCliJson<{
      ok: boolean;
      totalFeatureCount: number;
      savedPath: string;
      warning?: string;
    }>(["annotate", rawFa, "--save", "--json"]);
    expect(annSave.ok).toBe(true);
    expect(annSave.totalFeatureCount).toBeGreaterThan(0);
    expect(annSave.savedPath).toBe(path.join(tmpDir, "annotate_me.pstash.json"));
    expect(annSave.warning).toMatch(/FASTA/i);
    expect(fs.readFileSync(rawFa, "utf8")).toBe(rawFaContent);
    const savedAnn = JSON.parse(fs.readFileSync(annSave.savedPath, "utf8")) as Construct;
    expect(savedAnn.features.length).toBe(annSave.totalFeatureCount);
  });

  it("handles reverse-strand codon-opt, batch filename dedup, RNA->.dna rejection, ladder validation, primers --start, parsePartSpec :rc:range, verify --mode, and strict --port", () => {
    // 1. Reverse-strand CDS codon-opt preserves 100% protein identity
    const codingSeq =
      "ATGAGAAGGCTAATACCCGGACTAAGAAGGCTAATACCCGGACTAAGAAGGCTAATACCCGGACTATAA";
    const flank = "GGATCCATCGATCG";
    const revCds = createBaseConstruct({
      name: "CliRevCds",
      sequence: flank + reverseComplement(codingSeq) + flank,
      topology: "linear",
      moleculeType: "dsDNA",
    });
    revCds.features = [
      {
        id: "rev-1",
        name: "RevORF",
        type: "CDS",
        strand: -1,
        segments: [{ start: flank.length, end: flank.length + codingSeq.length }],
        color: "#22c55e",
      },
    ];
    const revIn = path.join(tmpDir, "cli_rev.pstash.json");
    const revOut = path.join(tmpDir, "cli_rev_opt.pstash.json");
    fs.writeFileSync(revIn, writePstash(revCds), "utf8");
    const expectedAa = translateFeature(revCds, revCds.features[0]);

    const revOpt = runCliJson<{ ok: boolean; proteinIdentityVerified: boolean; codonsChanged: number }>([
      "codon-opt",
      revIn,
      "--feature",
      "RevORF",
      "--organism",
      "ecoli",
      "-o",
      revOut,
      "--json",
    ]);
    expect(revOpt.ok).toBe(true);
    expect(revOpt.proteinIdentityVerified).toBe(true);
    expect(revOpt.codonsChanged).toBeGreaterThan(0);
    const revAfter = JSON.parse(fs.readFileSync(revOut, "utf8")) as Construct;
    expect(translateFeature(revAfter, revAfter.features[0])).toBe(expectedAa);

    // 2. CLI clone batch deduplicates colliding filenames
    const p1 = path.join(tmpDir, "dup_p1.pstash.json");
    const p2 = path.join(tmpDir, "dup_p2.pstash.json");
    fs.writeFileSync(
      p1,
      writePstash(
        createBaseConstruct({
          name: "SamePart",
          sequence: "GCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTAGCTA",
          topology: "linear",
          moleculeType: "dsDNA",
        }),
      ),
      "utf8",
    );
    fs.writeFileSync(
      p2,
      writePstash(
        createBaseConstruct({
          name: "SamePart",
          sequence: "CGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGAT",
          topology: "linear",
          moleculeType: "dsDNA",
        }),
      ),
      "utf8",
    );
    const batchDir = path.join(tmpDir, "cli_batch_dedup");
    const batch = runCliJson<{ ok: boolean; totalCombinations: number; writtenFiles: string[] }>([
      "clone",
      "batch",
      `${puc19Path}:400-1800`,
      "--method",
      "gibson",
      "--slot",
      `gene=${p1},${p2}`,
      "-o",
      batchDir,
      "--json",
    ]);
    expect(batch.ok).toBe(true);
    expect(batch.totalCombinations).toBe(2);
    expect(new Set(batch.writtenFiles).size).toBe(2);
    for (const f of batch.writtenFiles) {
      expect(fs.existsSync(f)).toBe(true);
    }

    // 3. Reject exporting RNA as SnapGene .dna (suggest .rna)
    const rnaPath = path.join(tmpDir, "test_guide.pstash.json");
    fs.writeFileSync(
      rnaPath,
      writePstash(
        createBaseConstruct({
          name: "TestGuideRNA",
          sequence: "GGGCGAUUCGAAGCUUAGCCGAUCGUAGCUAGCUAGCUAGCUA",
          topology: "linear",
          moleculeType: "RNA",
        }),
      ),
      "utf8",
    );
    const rnaToDna = runCliJson<{ ok: boolean; error: string }>(
      ["convert", rnaPath, "-o", path.join(tmpDir, "bad_rna.dna"), "--json"],
      1,
    );
    expect(rnaToDna.ok).toBe(false);
    expect(rnaToDna.error).toMatch(/\.rna/i);

    // 4. Reject unknown --ladder in digest
    const badLadder = runCliJson<{ ok: boolean; error: string }>(
      ["digest", "pUC19", "-e", "EcoRI", "--gel", "--ladder", "bogus_ladder", "--json"],
      1,
    );
    expect(badLadder.ok).toBe(false);
    expect(badLadder.error).toMatch(/--ladder/i);

    // 5. primers design --start <n> without --end keeps start and defaults end = min(len, start + 500)
    const startOnly = runCliJson<{ ok: boolean; targetStart: number; targetEnd: number }>([
      "primers",
      "design",
      puc19Path,
      "--start",
      "600",
      "--json",
    ]);
    expect(startOnly.ok).toBe(true);
    expect(startOnly.targetStart).toBe(600);
    expect(startOnly.targetEnd).toBe(1100);

    // 6. parsePartSpec accepts both file:start-end:rc AND file:rc:start-end
    const gib1 = runCliJson<{ ok: boolean; length: number }>([
      "clone",
      "gibson",
      `${puc19Path}:0-1500`,
      `${insertBsaIPath}:0-180:rc`,
      "--json",
    ]);
    const gib2 = runCliJson<{ ok: boolean; length: number }>([
      "clone",
      "gibson",
      `${puc19Path}:0-1500`,
      `${insertBsaIPath}:rc:0-180`,
      "--json",
    ]);
    expect(gib1.ok).toBe(true);
    expect(gib2.ok).toBe(true);
    expect(gib1.length).toBe(1680);
    expect(gib2.length).toBe(1680);

    // 7. verify supports --mode consensus|read_pile|auto and rejects invalid --mode
    const consensusFa = path.join(tmpDir, "mode_consensus.fasta");
    fs.writeFileSync(consensusFa, `>consensus\n${PUC19_CONSTRUCT.sequence}\n`, "utf8");
    const verMode = runCliJson<{ ok: boolean; passed: boolean }>([
      "verify",
      puc19Path,
      consensusFa,
      "--mode",
      "consensus",
      "--json",
    ]);
    expect(verMode.ok).toBe(true);
    expect(verMode.passed).toBe(true);

    const badMode = runCliJson<{ ok: boolean; error: string }>(
      ["verify", puc19Path, consensusFa, "--mode", "invalid_mode", "--json"],
      1,
    );
    expect(badMode.ok).toBe(false);
    expect(badMode.error).toMatch(/--mode/i);

    // 8. pstash mcp --http --port 0abc rejected strictly
    const badMcpPort = runCliCmd(["mcp", "--http", "--port", "0abc"]);
    expect(badMcpPort.status).not.toBe(0);
    expect(badMcpPort.stderr).toMatch(/Invalid --port/i);
  });
});
