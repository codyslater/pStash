/**
 * Automated 21 CFR Part 11 IQ / OQ / PQ Validation Report Generator for pStash.
 *
 * Usage:
 *   npx tsx scripts/run-iq-oq-pq.ts [--out-dir <dir>]
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  BIO_CORE_VERSION,
  parseGenBank,
  parsePstash,
  PUC19_CONSTRUCT,
  reverseComplement,
  STARTER_PLASMIDS,
  translateDna,
  writeGenBank,
  writePstash,
} from "../packages/bio-core/src/index";
import {
  InMemoryOutboxStorage,
  PstashSyncClient,
} from "../packages/sync-client/src/index";
import {
  applyCrdtOperations,
  canonicalizeJson,
  createEmptyDocument,
  detectThreeWaySequenceConflicts,
  InMemoryAuditBackingStore,
  InMemoryStepUpVerifier,
  issueJwtToken,
  LocalFsBlobStore,
  materializeDocument,
  PstashSyncServer,
  sha256Hex,
  verifyAuditChain,
} from "../packages/sync-server/src/index";

type QualificationPhase = "IQ" | "OQ" | "PQ";

interface CheckRecord {
  id: string;
  phase: QualificationPhase;
  title: string;
  passed: boolean;
  durationMs: number;
  evidence: string;
  error?: string;
}

interface IqOqPqReport {
  schema: "pstash.part11.iq_oq_pq.v1";
  generatedAt: string;
  reportDate: string;
  environment: {
    nodeVersion: string;
    platform: string;
    arch: string;
    hostname: string;
    bioCoreVersion: string;
  };
  summary: {
    totalChecks: number;
    passedChecks: number;
    failedChecks: number;
    overallStatus: "PASS" | "FAIL";
  };
  checks: CheckRecord[];
  sealSha256: string;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

function parseOutDirArg(argv: readonly string[]): string {
  const idx = argv.indexOf("--out-dir");
  if (idx !== -1 && argv[idx + 1]) {
    return path.resolve(process.cwd(), argv[idx + 1]);
  }
  return path.join(REPO_ROOT, "reports", "iq-oq-pq");
}

async function runCheck(
  id: string,
  phase: QualificationPhase,
  title: string,
  fn: () => Promise<string> | string,
): Promise<CheckRecord> {
  const started = performance.now();
  try {
    const evidence = await fn();
    return {
      id,
      phase,
      title,
      passed: true,
      durationMs: Math.round((performance.now() - started) * 100) / 100,
      evidence,
    };
  } catch (err) {
    return {
      id,
      phase,
      title,
      passed: false,
      durationMs: Math.round((performance.now() - started) * 100) / 100,
      evidence: "Check failed",
      error: err instanceof Error ? err.stack ?? err.message : String(err),
    };
  }
}

async function main(): Promise<void> {
  const outDir = parseOutDirArg(process.argv.slice(2));
  const checks: CheckRecord[] = [];

  // =========================================================================
  // IQ — Installation Qualification
  // =========================================================================
  checks.push(
    await runCheck("IQ-01", "IQ", "Node.js Runtime >= v20 & WebCrypto/SHA-256", () => {
      const major = Number(process.versions.node.split(".")[0]);
      assert.ok(major >= 20, `Expected Node >= 20, got ${process.versions.node}`);
      const digest = crypto
        .createHash("sha256")
        .update("pstash-iq-selftest", "utf8")
        .digest("hex");
      assert.equal(digest.length, 64);
      return `Node v${process.versions.node} (${process.platform}/${process.arch}); SHA-256 verified (${digest.slice(0, 12)}...)`;
    }),
  );

  checks.push(
    await runCheck(
      "IQ-02",
      "IQ",
      "Workspace Packages & PostgreSQL RLS Migration Integrity",
      async () => {
        const requiredFiles = [
          "packages/bio-core/package.json",
          "packages/sync-server/package.json",
          "packages/sync-client/package.json",
          "packages/sync-server/migrations/001_sync_rls.sql",
          ".github/workflows/release-desktop.yml",
        ];
        const digests: string[] = [];
        for (const rel of requiredFiles) {
          const full = path.join(REPO_ROOT, rel);
          const content = await fs.readFile(full, "utf8");
          assert.ok(content.length > 0, `Empty file: ${rel}`);
          const sha = sha256Hex(Buffer.from(content, "utf8"));
          digests.push(`${rel}=${sha.slice(0, 10)}`);
        }
        const sql = await fs.readFile(
          path.join(REPO_ROOT, "packages/sync-server/migrations/001_sync_rls.sql"),
          "utf8",
        );
        assert.ok(sql.includes("ENABLE ROW LEVEL SECURITY"));
        assert.ok(sql.includes("REVOKE UPDATE, DELETE, TRUNCATE ON audit_events"));
        return `Verified ${requiredFiles.length} critical artifacts (${digests.join(", ")})`;
      },
    ),
  );

  // =========================================================================
  // OQ — Operational Qualification
  // =========================================================================
  checks.push(
    await runCheck(
      "OQ-01",
      "OQ",
      "@pstash/bio-core Sequence, Translation & GenBank/pStash Roundtrip",
      () => {
        assert.equal(STARTER_PLASMIDS.length, 3);
        assert.equal(PUC19_CONSTRUCT.sequence.length, 2686);
        assert.equal(reverseComplement("ATGCN"), "NGCAT");
        assert.equal(translateDna("ATGGTGAGCAAG"), "MVSK");

        const gbText = writeGenBank(PUC19_CONSTRUCT);
        const parsedGb = parseGenBank(gbText);
        assert.equal(parsedGb.sequence.length, PUC19_CONSTRUCT.sequence.length);

        const pstashJson = writePstash(PUC19_CONSTRUCT);
        const parsedPv = parsePstash(pstashJson);
        assert.equal(parsedPv.name, PUC19_CONSTRUCT.name);
        assert.equal(parsedPv.sequence, PUC19_CONSTRUCT.sequence);
        return `pUC19 (${PUC19_CONSTRUCT.sequence.length} bp) GenBank & .pstash.json lossless roundtrip passed`;
      },
    ),
  );

  checks.push(
    await runCheck(
      "OQ-02",
      "OQ",
      "CRDT Commutative Convergence & 3-Way Sequence Conflict Detection",
      () => {
        const opA = {
          type: "set_field" as const,
          key: "title",
          value: "Construct-A",
          stamp: { lamport: 1, wallTimeMs: 100, clientId: "c1" },
        };
        const opB = {
          type: "set_field" as const,
          key: "host",
          value: "DH5a",
          stamp: { lamport: 1, wallTimeMs: 100, clientId: "c2" },
        };

        const d1 = createEmptyDocument({
          docId: "oq-crdt",
          orgId: "org",
          workspaceId: "ws",
          docType: "construct_metadata",
        });
        const d2 = createEmptyDocument({
          docId: "oq-crdt",
          orgId: "org",
          workspaceId: "ws",
          docType: "construct_metadata",
        });
        applyCrdtOperations(d1, [opA, opB]);
        applyCrdtOperations(d2, [opB, opA]);
        assert.deepEqual(materializeDocument(d1).fields, materializeDocument(d2).fields);

        const base = "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGAC";
        const conflict = detectThreeWaySequenceConflicts(
          base,
          "ATGCCCAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGAC",
          "ATGTTTAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGAC",
        );
        assert.equal(conflict.hasConflicts, true);
        assert.ok(conflict.conflicts.length > 0);
        return `Order-independent CRDT convergence verified; 3-way conflict detected at [${conflict.conflicts[0].start}, ${conflict.conflicts[0].end})`;
      },
    ),
  );

  // =========================================================================
  // PQ — Performance & 21 CFR Part 11 Compliance Qualification
  // =========================================================================
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "pstash-iqoqpq-"));
  const auditBacking = new InMemoryAuditBackingStore();
  const stepUpVerifier = new InMemoryStepUpVerifier();
  stepUpVerifier.registerPassword("pq-scientist", "sci-secret-11");
  stepUpVerifier.registerPassword("pq-reviewer", "rev-secret-11");
  stepUpVerifier.registerPassword("pq-qa", "qa-secret-11");

  const jwtSecret = "pstash-iqoqpq-validation-secret-32b!";
  const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const WS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const ORG_OTHER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const WS_OTHER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  const server = new PstashSyncServer({
    host: "127.0.0.1",
    port: 0,
    authConfig: {
      jwtHmacSecret: jwtSecret,
      issuer: "https://auth.pstash.validation",
      audience: "pstash-sync",
    },
    blobStore: new LocalFsBlobStore(tmpDir),
    auditBacking,
    stepUpVerifier,
  });

  try {
    const { url } = await server.start();
    const sciTok = await issueJwtToken({
      secret: jwtSecret,
      userId: "pq-scientist",
      email: "sci@pq.bio",
      displayName: "PQ Scientist",
      orgId: ORG,
      workspaceId: WS,
      role: "scientist",
      issuer: "https://auth.pstash.validation",
      audience: "pstash-sync",
    });
    const revTok = await issueJwtToken({
      secret: jwtSecret,
      userId: "pq-reviewer",
      email: "rev@pq.bio",
      displayName: "PQ Reviewer",
      orgId: ORG,
      workspaceId: WS,
      role: "reviewer",
      issuer: "https://auth.pstash.validation",
      audience: "pstash-sync",
    });
    const qaTok = await issueJwtToken({
      secret: jwtSecret,
      userId: "pq-qa",
      email: "qa@pq.bio",
      displayName: "PQ QA Lead",
      orgId: ORG,
      workspaceId: WS,
      role: "lab_admin",
      issuer: "https://auth.pstash.validation",
      audience: "pstash-sync",
    });
    const viewerTok = await issueJwtToken({
      secret: jwtSecret,
      userId: "pq-viewer",
      email: "viewer@pq.bio",
      displayName: "PQ Viewer",
      orgId: ORG,
      workspaceId: WS,
      role: "viewer",
      issuer: "https://auth.pstash.validation",
      audience: "pstash-sync",
    });
    const crossOrgTok = await issueJwtToken({
      secret: jwtSecret,
      userId: "pq-other",
      email: "other@pq.bio",
      displayName: "Other Org",
      orgId: ORG_OTHER,
      workspaceId: WS_OTHER,
      role: "org_admin",
      issuer: "https://auth.pstash.validation",
      audience: "pstash-sync",
    });

    checks.push(
      await runCheck(
        "PQ-01",
        "PQ",
        "Multi-Tenant RBAC Isolation & Offline Outbox Sync",
        async () => {
          const viewerWrite = await fetch(`${url}/v1/sync/push`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${viewerTok}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              docId: "pq-doc-1",
              clientId: "c-view",
              operations: [
                {
                  type: "set_field",
                  key: "name",
                  value: "blocked",
                  stamp: { lamport: 1, wallTimeMs: 1, clientId: "c-view" },
                },
              ],
              reasonForChange: "RBAC negative test",
            }),
          });
          assert.equal(viewerWrite.status, 403);

          const crossRead = await fetch(
            `${url}/v1/sync/pull?orgId=${ORG}&workspaceId=${WS}`,
            { headers: { authorization: `Bearer ${crossOrgTok}` } },
          );
          assert.equal(crossRead.status, 403);

          const client = new PstashSyncClient({
            baseUrl: url,
            token: sciTok,
            orgId: ORG,
            workspaceId: WS,
            clientId: "pq-desktop-1",
            outboxStorage: new InMemoryOutboxStorage(),
          });
          await client.enqueueEdit({
            docId: "pq-doc-1",
            docType: "construct_sequence",
            operations: [
              { type: "set_field", key: "name", value: "pUC19-PQ-Validated" },
              {
                type: "set_field",
                key: "sequence",
                value: PUC19_CONSTRUCT.sequence.slice(0, 120),
              },
            ],
            reasonForChange: "PQ baseline construct submission",
          });
          const flush = await client.flushOutbox();
          assert.equal(flush.pushed, 1);
          assert.equal(flush.remaining, 0);
          return "Viewer write rejected (403); cross-org pull rejected (403); outbox pushed 1 delta";
        },
      ),
    );

    checks.push(
      await runCheck(
        "PQ-02",
        "PQ",
        "Content-Addressed SHA-256 Blob Storage & Integrity Verification",
        async () => {
          const payload = Buffer.from(writeGenBank(PUC19_CONSTRUCT), "utf8");
          const digest = sha256Hex(payload);
          const putResp = await fetch(
            `${url}/v1/blobs/${digest}?filename=pUC19.gbk`,
            {
              method: "PUT",
              headers: {
                authorization: `Bearer ${sciTok}`,
                "content-type": "chemical/x-genbank",
              },
              body: payload,
            },
          );
          assert.equal(putResp.status, 201);
          const getResp = await fetch(`${url}/v1/blobs/${digest}`, {
            headers: { authorization: `Bearer ${viewerTok}` },
          });
          assert.equal(getResp.status, 200);
          const gotBuf = Buffer.from(await getResp.arrayBuffer());
          assert.equal(sha256Hex(gotBuf), digest);
          return `Stored and verified ${payload.byteLength}-byte GenBank blob (sha256=${digest.slice(0, 16)}...)`;
        },
      ),
    );

    checks.push(
      await runCheck(
        "PQ-03",
        "PQ",
        "21 CFR Part 11 E-Signature Lifecycle, Step-Up Auth & Post-Lock Immutability",
        async () => {
          const transition = async (
            token: string,
            targetState: string,
            meaning: string,
            credential: string,
            reason: string,
          ) => {
            const resp = await fetch(`${url}/v1/signatures/transition`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${token}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({
                docId: "pq-doc-1",
                targetState,
                meaning,
                stepUp: { method: "password", credential },
                reasonForChange: reason,
              }),
            });
            assert.equal(resp.status, 200, `Failed transition to ${targetState}`);
            return (await resp.json()) as {
              manifest: { manifestSha256: string };
            };
          };

          await transition(
            sciTok,
            "in_review",
            "Author",
            "sci-secret-11",
            "Author sign-off",
          );
          await transition(
            revTok,
            "witnessed",
            "Reviewer",
            "rev-secret-11",
            "Peer witness sign-off",
          );
          const locked = await transition(
            qaTok,
            "locked",
            "QA_Approver",
            "qa-secret-11",
            "QA final archival lock",
          );

          const postLock = await fetch(`${url}/v1/sync/push`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${sciTok}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              docId: "pq-doc-1",
              clientId: "pq-desktop-1",
              operations: [
                {
                  type: "set_field",
                  key: "name",
                  value: "Post-Lock Mutation",
                  stamp: { lamport: 99, wallTimeMs: 99, clientId: "pq-desktop-1" },
                },
              ],
              reasonForChange: "Should fail 423",
            }),
          });
          assert.equal(postLock.status, 423);
          return `Lifecycle draft->in_review->witnessed->locked verified; post-lock edit blocked (423); manifestSha256=${locked.manifest.manifestSha256.slice(0, 16)}...`;
        },
      ),
    );

    checks.push(
      await runCheck(
        "PQ-04",
        "PQ",
        "Cryptographic Audit Hash-Chain Verification & Tamper Detection",
        async () => {
          const intactResp = await fetch(`${url}/v1/audit/verify`, {
            headers: { authorization: `Bearer ${revTok}` },
          });
          assert.equal(intactResp.status, 200);
          const intact = (await intactResp.json()) as {
            valid: boolean;
            totalEvents: number;
            headHash: string;
          };
          assert.equal(intact.valid, true);

          const chain = auditBacking.getChain(ORG, WS);
          const saved = chain[0].reasonForChange;
          chain[0].reasonForChange = "PQ-TAMPER-TEST";
          const tampered = verifyAuditChain(chain);
          assert.equal(tampered.valid, false);
          assert.equal(tampered.firstBrokenSeq, 1);
          chain[0].reasonForChange = saved;
          assert.equal(verifyAuditChain(chain).valid, true);

          return `Audit chain intact (${intact.totalEvents} events, head=${intact.headHash.slice(0, 16)}...); single-field tamper detected at seq=1`;
        },
      ),
    );
  } finally {
    await server.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  const now = new Date();
  const generatedAt = now.toISOString();
  const reportDate = generatedAt.slice(0, 10);
  const passedChecks = checks.filter((c) => c.passed).length;
  const failedChecks = checks.length - passedChecks;

  const unsignedReport = {
    schema: "pstash.part11.iq_oq_pq.v1" as const,
    generatedAt,
    reportDate,
    environment: {
      nodeVersion: `v${process.versions.node}`,
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      bioCoreVersion: BIO_CORE_VERSION,
    },
    summary: {
      totalChecks: checks.length,
      passedChecks,
      failedChecks,
      overallStatus: failedChecks === 0 ? ("PASS" as const) : ("FAIL" as const),
    },
    checks,
  };

  const sealSha256 = crypto
    .createHash("sha256")
    .update(canonicalizeJson(unsignedReport), "utf8")
    .digest("hex");

  const finalReport: IqOqPqReport = {
    ...unsignedReport,
    sealSha256,
  };

  const markdownLines = [
    `# pStash 21 CFR Part 11 IQ / OQ / PQ Validation Report`,
    ``,
    `- **Report Date:** ${reportDate}`,
    `- **Generated At (UTC):** ${generatedAt}`,
    `- **Overall Status:** **${finalReport.summary.overallStatus}** (${passedChecks}/${checks.length} checks passed)`,
    `- **Runtime:** Node ${finalReport.environment.nodeVersion} (${finalReport.environment.platform}/${finalReport.environment.arch})`,
    `- **Bio-Core Version:** ${BIO_CORE_VERSION}`,
    `- **SHA-256 Report Seal:** \`${sealSha256}\``,
    ``,
    `## Summary by Qualification Check`,
    ``,
    `| ID | Phase | Check | Result | Duration (ms) | Evidence |`,
    `| --- | --- | --- | --- | ---: | --- |`,
    ...checks.map(
      (c) =>
        `| ${c.id} | ${c.phase} | ${c.title} | ${c.passed ? "PASS" : "FAIL"} | ${c.durationMs.toFixed(2)} | ${c.passed ? c.evidence : c.error ?? "Failed"} |`,
    ),
    ``,
  ];

  await fs.mkdir(outDir, { recursive: true });
  const baseName = `iq-oq-pq-${reportDate}`;
  const jsonPath = path.join(outDir, `${baseName}.json`);
  const mdPath = path.join(outDir, `${baseName}.md`);
  const shaPath = path.join(outDir, `${baseName}.sha256`);

  await fs.writeFile(jsonPath, JSON.stringify(finalReport, null, 2), "utf8");
  await fs.writeFile(mdPath, markdownLines.join("\n"), "utf8");
  await fs.writeFile(shaPath, `${sealSha256}  ${baseName}.json\n`, "utf8");

  console.log(
    `[iq-oq-pq] ${finalReport.summary.overallStatus} (${passedChecks}/${checks.length}) -> ${mdPath} (seal=${sealSha256.slice(0, 16)}...)`,
  );

  if (failedChecks > 0) {
    process.exitCode = 1;
  }
}

void main();
