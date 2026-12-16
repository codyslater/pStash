import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  createGenomeApiServer,
  resolveOfftargetBinary,
  type GenomeApiServerInstance,
} from "./server";

const activeServers: GenomeApiServerInstance[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("@pstash/genome-api HTTP microservice", () => {
  const spacer = "GAGTCCGAGCAGAAGAAGAA";
  const fasta = [
    ">chr1",
    `${"C".repeat(20)}${spacer}AGG${"T".repeat(20)}AAGTCCGAGCAGAAGAAGAATGG${"T".repeat(20)}`,
    ">chr2",
    `${"C".repeat(20)}ATGTCCGAGCAGAAGAAGAACGG${"T".repeat(20)}`,
  ].join("\n");
  const gtf = 'chr2\tRefSeq\tCDS\t21\t40\t.\t+\t0\tgene_id "ENSG2"; gene_name "TP53";\n';

  it("serves /health, CORS headers, and /v1/genomes for FASTA files", async () => {
    const genomesDir = makeTempDir("pstash-genomes-");
    fs.writeFileSync(path.join(genomesDir, "sacCer3.fa"), fasta);
    fs.writeFileSync(path.join(genomesDir, "sacCer3.gtf"), gtf);

    const srv = await createGenomeApiServer({
      port: 0,
      genomesDir,
      binaryPath: null,
    });
    activeServers.push(srv);

    const optRes = await fetch(`${srv.url}/v1/offtargets`, { method: "OPTIONS" });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-origin")).toBe("*");

    const health = await fetch(`${srv.url}/health`);
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as {
      ok: boolean;
      genomesCount: number;
      backend: string;
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.genomesCount).toBe(1);
    expect(healthJson.backend).toBe("fasta_fallback");

    const genomesRes = await fetch(`${srv.url}/v1/genomes`);
    const genomesJson = (await genomesRes.json()) as {
      genomes: Array<{ id: string; source: string }>;
    };
    expect(genomesJson.genomes).toHaveLength(1);
    expect(genomesJson.genomes[0].id).toBe("sacCer3");
    expect(genomesJson.genomes[0].source).toBe("fasta");

    const qRes = await fetch(`${srv.url}/v1/offtargets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        genomeId: "sacCer3",
        guides: [{ id: "g1", spacer }],
      }),
    });
    expect(qRes.status).toBe(200);
    const qJson = (await qRes.json()) as {
      ok: boolean;
      reports: Array<{
        totalOffTargets: number;
        exonicOffTargets: number;
        hits: Array<{ regionClass: string; gene: string | null }>;
      }>;
    };
    expect(qJson.ok).toBe(true);
    expect(qJson.reports[0].totalOffTargets).toBe(2);
    expect(qJson.reports[0].exonicOffTargets).toBe(1);
    expect(qJson.reports[0].hits[0].regionClass).toBe("CDS");
    expect(qJson.reports[0].hits[0].gene).toBe("TP53");
  });

  it("enforces request body size limits and input validation", async () => {
    const genomesDir = makeTempDir("pstash-genomes-limit-");
    const srv = await createGenomeApiServer({
      port: 0,
      genomesDir,
      binaryPath: null,
      maxBodyBytes: 256,
    });
    activeServers.push(srv);

    const tooBig = await fetch(`${srv.url}/v1/offtargets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        genomeId: "hg38",
        guides: [{ spacer }],
        fastaText: "A".repeat(400),
      }),
    });
    expect(tooBig.status).toBe(413);

    const badReq = await fetch(`${srv.url}/v1/offtargets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ genomeId: "hg38", guides: [] }),
    });
    expect(badReq.status).toBe(400);

    const missingGenome = await fetch(`${srv.url}/v1/offtargets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ genomeId: "nonexistent", guides: [{ spacer }] }),
    });
    expect(missingGenome.status).toBe(404);
  });

  it("delegates to pstash-offtarget binary when .pvgenome index is present", async () => {
    const bin = resolveOfftargetBinary();
    const genomesDir = makeTempDir("pstash-genomes-bin-");
    const tmpFasta = path.join(genomesDir, "_src.fa");
    const tmpGtf = path.join(genomesDir, "_src.gtf");
    const outIdx = path.join(genomesDir, "synth_bin.pvgenome");

    fs.writeFileSync(tmpFasta, fasta);
    fs.writeFileSync(tmpGtf, gtf);

    if (!bin) {
      // Ensure binary exists if running in fresh environment with Cargo installed
      const here = path.dirname(fileURLToPath(import.meta.url));
      const crateDir = path.resolve(here, "../../crispr-index");
      try {
        execFileSync("cargo", ["build", "--bin", "pstash-offtarget"], {
          cwd: crateDir,
          stdio: "ignore",
        });
      } catch {
        return;
      }
    }
    const resolvedBin = resolveOfftargetBinary();
    if (!resolvedBin) return;

    execFileSync(resolvedBin!, [
      "build",
      "--fasta",
      tmpFasta,
      "--gtf",
      tmpGtf,
      "--out",
      outIdx,
      "--genome-id",
      "synth_bin",
    ]);
    fs.unlinkSync(tmpFasta);
    fs.unlinkSync(tmpGtf);

    const srv = await createGenomeApiServer({
      port: 0,
      genomesDir,
      binaryPath: resolvedBin,
    });
    activeServers.push(srv);

    const res = await fetch(`${srv.url}/v1/offtargets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        genomeId: "synth_bin",
        guides: [{ id: "g1", spacer }],
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      reports: Array<{
        source: string;
        totalOffTargets: number;
        exonicOffTargets: number;
        hits: Array<{ regionClass: string; gene: string | null }>;
      }>;
    };
    expect(json.ok).toBe(true);
    expect(json.reports[0].source).toBe("binary");
    expect(json.reports[0].totalOffTargets).toBe(2);
    expect(json.reports[0].exonicOffTargets).toBe(1);
    expect(json.reports[0].hits[0].regionClass).toBe("CDS");
    expect(json.reports[0].hits[0].gene).toBe("TP53");
  }, 120_000);
});
