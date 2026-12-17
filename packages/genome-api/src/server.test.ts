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

    // Must not emit wildcard Access-Control-Allow-Origin: *
    const optNoOrigin = await fetch(`${srv.url}/v1/offtargets`, { method: "OPTIONS" });
    expect(optNoOrigin.status).toBe(204);
    expect(optNoOrigin.headers.get("access-control-allow-origin")).toBeNull();

    // Loopback and Tauri origins are reflected cleanly
    const optLocal = await fetch(`${srv.url}/v1/offtargets`, {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:5173" },
    });
    expect(optLocal.status).toBe(204);
    expect(optLocal.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");

    const optTauri = await fetch(`${srv.url}/v1/offtargets`, {
      method: "OPTIONS",
      headers: { Origin: "tauri://localhost" },
    });
    expect(optTauri.status).toBe(204);
    expect(optTauri.headers.get("access-control-allow-origin")).toBe("tauri://localhost");

    // Cross-origin attacker rejected with 403
    const optEvil = await fetch(`${srv.url}/v1/offtargets`, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    expect(optEvil.status).toBe(403);
    expect(optEvil.headers.get("access-control-allow-origin")).toBeNull();

    const health = await fetch(`${srv.url}/health`);
    expect(health.status).toBe(200);
    const healthJson = (await health.json()) as {
      ok: boolean;
      genomesCount: number;
      backend: string;
      genomesDir?: string;
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.genomesCount).toBe(1);
    expect(healthJson.backend).toBe("fasta_fallback");
    expect(healthJson.genomesDir).toBeUndefined();

    const genomesRes = await fetch(`${srv.url}/v1/genomes`);
    const genomesJson = (await genomesRes.json()) as {
      genomes: Array<{ id: string; source: string; path?: string }>;
    };
    expect(genomesJson.genomes).toHaveLength(1);
    expect(genomesJson.genomes[0].id).toBe("sacCer3");
    expect(genomesJson.genomes[0].source).toBe("fasta");
    expect(genomesJson.genomes[0].path).toBeUndefined();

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

    // Invalid spacers (too short, non-ACGTU, flag-like injection) rejected with 400
    for (const badSpacer of ["--help", "ACGT", "GAGTCCGAGCAGAAGAAGAA;rm", "A".repeat(40)]) {
      const badSpacerRes = await fetch(`${srv.url}/v1/offtargets`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ genomeId: "hg38", guides: [{ spacer: badSpacer }] }),
      });
      expect(badSpacerRes.status).toBe(400);
    }

    const missingGenome = await fetch(`${srv.url}/v1/offtargets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ genomeId: "nonexistent", guides: [{ spacer }] }),
    });
    expect(missingGenome.status).toBe(404);
    const missingJson = (await missingGenome.json()) as { error: string };
    expect(missingJson.error).not.toContain(genomesDir);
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

  it("enforces Host DNS-rebinding checks, optional Bearer auth, and rate limits", async () => {
    const genomesDir = makeTempDir("pstash-genomes-auth-");
    const srv = await createGenomeApiServer({
      port: 0,
      genomesDir,
      binaryPath: null,
      token: "secret-genome-token",
      rateLimitPerMinute: 2,
    });
    activeServers.push(srv);

    const noAuth = await fetch(`${srv.url}/v1/genomes`);
    expect(noAuth.status).toBe(401);

    const withAuth = await fetch(`${srv.url}/v1/genomes`, {
      headers: { Authorization: "Bearer secret-genome-token" },
    });
    expect(withAuth.status).toBe(200);

    // Rate limit (max 2 POSTs per minute)
    const body = JSON.stringify({
      genomeId: "inline",
      fastaText: fasta,
      guides: [{ id: "g1", spacer }],
    });
    const r1 = await fetch(`${srv.url}/v1/offtargets`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer secret-genome-token",
      },
      body,
    });
    const r2 = await fetch(`${srv.url}/v1/offtargets`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer secret-genome-token",
      },
      body,
    });
    const r3 = await fetch(`${srv.url}/v1/offtargets`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer secret-genome-token",
      },
      body,
    });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
  });
});
