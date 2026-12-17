import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  issueJwtToken,
  ScopedApiTokenStore,
} from "./auth/rbac";
import {
  LocalFsBlobStore,
  S3HttpBlobStore,
  sha256Hex,
} from "./blobs/blob-store";
import {
  InMemoryAuditBackingStore,
  verifyAuditChain,
} from "./compliance/audit-chain";
import {
  generateTotpCode,
  InMemoryStepUpVerifier,
  LocalTsaSigner,
} from "./compliance/e-signatures";
import {
  applyCrdtOperations,
  createEmptyDocument,
  detectThreeWaySequenceConflicts,
  materializeDocument,
  type CrdtOperation,
} from "./crdt/doc-engine";
import { createSyncServerFromEnv, PstashSyncServer } from "./server";

const JWT_SECRET = "pstash-test-jwt-secret-32bytes-minimum!";
const ORG_A = "11111111-1111-4111-8111-111111111111";
const WS_A = "22222222-2222-4222-8222-222222222222";
const ORG_B = "33333333-3333-4333-8333-333333333333";
const WS_B = "44444444-4444-4444-8444-444444444444";

describe("pStash Sync Server & 21 CFR Part 11 Compliance Integration", () => {
  let tmpBlobDir: string;
  let server: PstashSyncServer;
  let baseUrl: string;
  let wsUrl: string;
  let auditBacking: InMemoryAuditBackingStore;
  let stepUpVerifier: InMemoryStepUpVerifier;
  let apiTokenStore: ScopedApiTokenStore;

  let scientistToken: string;
  let reviewerToken: string;
  let qaAdminToken: string;
  let viewerToken: string;
  let orgBScientistToken: string;

  beforeAll(async () => {
    tmpBlobDir = await fs.mkdtemp(path.join(os.tmpdir(), "pstash-sync-test-"));
    auditBacking = new InMemoryAuditBackingStore();
    stepUpVerifier = new InMemoryStepUpVerifier();
    apiTokenStore = new ScopedApiTokenStore();

    stepUpVerifier.registerPassword("user-scientist", "sci-pass-2026!");
    stepUpVerifier.registerPassword("user-reviewer", "rev-pass-2026!");
    stepUpVerifier.registerPassword("user-qa", "qa-pass-2026!");

    server = new PstashSyncServer({
      host: "127.0.0.1",
      port: 0,
      authConfig: {
        jwtHmacSecret: JWT_SECRET,
        issuer: "https://auth.pstash.test",
        audience: "pstash-sync",
        apiTokenStore,
      },
      blobStore: new LocalFsBlobStore(tmpBlobDir),
      auditBacking,
      stepUpVerifier,
    });

    const started = await server.start();
    baseUrl = started.url;
    wsUrl = started.wsUrl;

    scientistToken = await issueJwtToken({
      secret: JWT_SECRET,
      userId: "user-scientist",
      email: "alice@orgA.bio",
      displayName: "Dr. Alice",
      orgId: ORG_A,
      workspaceId: WS_A,
      role: "scientist",
      issuer: "https://auth.pstash.test",
      audience: "pstash-sync",
    });

    reviewerToken = await issueJwtToken({
      secret: JWT_SECRET,
      userId: "user-reviewer",
      email: "bob@orgA.bio",
      displayName: "Dr. Bob",
      orgId: ORG_A,
      workspaceId: WS_A,
      role: "reviewer",
      issuer: "https://auth.pstash.test",
      audience: "pstash-sync",
    });

    qaAdminToken = await issueJwtToken({
      secret: JWT_SECRET,
      userId: "user-qa",
      email: "qa@orgA.bio",
      displayName: "QA Lead Carol",
      orgId: ORG_A,
      workspaceId: WS_A,
      role: "lab_admin",
      issuer: "https://auth.pstash.test",
      audience: "pstash-sync",
    });

    viewerToken = await issueJwtToken({
      secret: JWT_SECRET,
      userId: "user-viewer",
      email: "viewer@orgA.bio",
      displayName: "Viewer Dan",
      orgId: ORG_A,
      workspaceId: WS_A,
      role: "viewer",
      issuer: "https://auth.pstash.test",
      audience: "pstash-sync",
    });

    orgBScientistToken = await issueJwtToken({
      secret: JWT_SECRET,
      userId: "user-orgb",
      email: "eve@orgB.bio",
      displayName: "Dr. Eve",
      orgId: ORG_B,
      workspaceId: WS_B,
      role: "scientist",
      issuer: "https://auth.pstash.test",
      audience: "pstash-sync",
    });
  });

  afterAll(async () => {
    await server.close();
    await fs.rm(tmpBlobDir, { recursive: true, force: true });
  });

  it("responds healthy on /health and enforces multi-tenant RBAC isolation", async () => {
    const healthResp = await fetch(`${baseUrl}/health`);
    expect(healthResp.status).toBe(200);
    const health = (await healthResp.json()) as { status: string };
    expect(health.status).toBe("ok");

    // Unauthenticated rejected 401
    const unauthResp = await fetch(`${baseUrl}/v1/sync/pull`);
    expect(unauthResp.status).toBe(401);

    // Viewer blocked from write (403)
    const viewerPush = await fetch(`${baseUrl}/v1/sync/push`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${viewerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        docId: "construct-rbac-test",
        clientId: "client-viewer",
        operations: [
          {
            type: "set_field",
            key: "name",
            value: "Unauthorized Edit",
            stamp: { lamport: 1, wallTimeMs: 1000, clientId: "client-viewer" },
          },
        ],
        reasonForChange: "viewer should be denied",
      }),
    });
    expect(viewerPush.status).toBe(403);

    // Scoped API token works for permitted action and rejects unpermitted action
    const { rawToken } = apiTokenStore.issueToken({
      userId: "user-svc",
      email: "svc@orgA.bio",
      displayName: "Pipeline Runner",
      orgId: ORG_A,
      workspaceId: WS_A,
      role: "scientist",
      scopes: ["sync:pull", "doc:read"],
    });
    const scopedPull = await fetch(`${baseUrl}/v1/sync/pull`, {
      headers: { authorization: `Bearer ${rawToken}` },
    });
    expect(scopedPull.status).toBe(200);

    const scopedPush = await fetch(`${baseUrl}/v1/sync/push`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${rawToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        docId: "construct-rbac-test",
        clientId: "svc",
        operations: [
          {
            type: "set_field",
            key: "name",
            value: "Denied",
            stamp: { lamport: 1, wallTimeMs: 1000, clientId: "svc" },
          },
        ],
        reasonForChange: "missing sync:push scope",
      }),
    });
    expect(scopedPush.status).toBe(403);

    // Cross-org access rejected 403
    const crossOrgPull = await fetch(
      `${baseUrl}/v1/sync/pull?orgId=${ORG_A}&workspaceId=${WS_A}`,
      {
        headers: { authorization: `Bearer ${orgBScientistToken}` },
      },
    );
    expect(crossOrgPull.status).toBe(403);
  });

  it("converges deterministically on concurrent offline CRDT edits from two clients and detects 3-way sequence conflicts", async () => {
    const docId = "eln-crdt-convergence";

    // Two clients make concurrent offline edits (overlapping wallTime, distinct fields + blocks + same field tie-break)
    const clientAOps: CrdtOperation[] = [
      {
        type: "set_field",
        key: "title",
        value: "pET28a-eGFP Gibson Assembly",
        stamp: { lamport: 1, wallTimeMs: 2000, clientId: "client-A" },
      },
      {
        type: "set_field",
        key: "sharedNote",
        value: "From Client A",
        stamp: { lamport: 2, wallTimeMs: 2001, clientId: "client-A" },
      },
      {
        type: "insert_block",
        blockId: "blk-a1",
        afterId: null,
        kind: "protocol_step",
        fields: { text: "Digest pET28a with NdeI/XhoI" },
        stamp: { lamport: 3, wallTimeMs: 2002, clientId: "client-A" },
      },
    ];

    const clientBOps: CrdtOperation[] = [
      {
        type: "set_field",
        key: "strain",
        value: "BL21(DE3)",
        stamp: { lamport: 1, wallTimeMs: 2000, clientId: "client-B" },
      },
      {
        type: "set_field",
        key: "sharedNote",
        value: "From Client B",
        stamp: { lamport: 2, wallTimeMs: 2001, clientId: "client-B" },
      },
      {
        type: "insert_block",
        blockId: "blk-b1",
        afterId: null,
        kind: "protocol_step",
        fields: { text: "Verify insert by Sanger sequencing" },
        stamp: { lamport: 3, wallTimeMs: 2002, clientId: "client-B" },
      },
    ];

    // Connect a WebSocket listener in ORG_A using subprotocol bearer auth (not query string)
    const ws = new WebSocket(`${wsUrl}?docId=${docId}`, [
      "pstash.v1",
      `pstash.auth.${viewerToken}`,
    ]);
    const wsMessages: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.on("message", (buf) => {
      wsMessages.push(JSON.parse(buf.toString()) as Record<string, unknown>);
    });

    // Push Client A then Client B to server
    const pushA = await fetch(`${baseUrl}/v1/sync/push`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${scientistToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        docId,
        docType: "eln_entry",
        clientId: "client-A",
        vectorClock: { "client-A": 3 },
        operations: clientAOps,
        reasonForChange: "Offline ELN edit batch from Client A",
      }),
    });
    expect(pushA.status).toBe(200);

    const pushB = await fetch(`${baseUrl}/v1/sync/push`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${scientistToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        docId,
        docType: "eln_entry",
        clientId: "client-B",
        vectorClock: { "client-B": 3 },
        operations: clientBOps,
        reasonForChange: "Offline ELN edit batch from Client B",
      }),
    });
    expect(pushB.status).toBe(200);

    // Local reverse-order replay (Client B then Client A) must converge identically to server state
    const docResp = await fetch(`${baseUrl}/v1/crdt/${docId}`, {
      headers: { authorization: `Bearer ${scientistToken}` },
    });
    expect(docResp.status).toBe(200);
    const serverDocPayload = (await docResp.json()) as {
      document: ReturnType<typeof materializeDocument>;
    };

    const reverseDoc = createEmptyDocument({
      docId,
      orgId: ORG_A,
      workspaceId: WS_A,
      docType: "eln_entry",
    });
    applyCrdtOperations(reverseDoc, clientBOps, { "client-B": 3 });
    applyCrdtOperations(reverseDoc, clientAOps, { "client-A": 3 });
    const reverseMat = materializeDocument(reverseDoc);

    expect(reverseMat.fields).toEqual(serverDocPayload.document.fields);
    expect(reverseMat.blocks).toEqual(serverDocPayload.document.blocks);
    expect(reverseMat.vectorClock).toEqual({ "client-A": 3, "client-B": 3 });
    // clientId tie-breaker: "client-B" > "client-A"
    expect(serverDocPayload.document.fields.sharedNote).toBe("From Client B");

    // Verify WS broadcast reached ORG_A listener
    await new Promise((r) => setTimeout(r, 50));
    ws.close();
    expect(wsMessages.some((m) => m.type === "sync_delta")).toBe(true);

    // 3-way sequence conflict detection: disjoint edits merge cleanly; overlapping edits surface conflict
    const baseSeq = "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGAC";
    const localDisjoint =
      "ATGAAAGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGAC";
    const remoteDisjoint =
      "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACTAA";

    const cleanMerge = detectThreeWaySequenceConflicts(
      baseSeq,
      localDisjoint,
      remoteDisjoint,
    );
    expect(cleanMerge.hasConflicts).toBe(false);
    expect(cleanMerge.mergedSequence).toBe(
      "ATGAAAGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACTAA",
    );

    const localConflict = "ATGCCCAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGAC";
    const remoteConflict = "ATGTTTAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGAC";
    const conflictResult = detectThreeWaySequenceConflicts(
      baseSeq,
      localConflict,
      remoteConflict,
    );
    expect(conflictResult.hasConflicts).toBe(true);
    expect(conflictResult.mergedSequence).toBeNull();
    expect(conflictResult.conflicts.length).toBeGreaterThan(0);
  });

  it("uploads, downloads, and verifies content-addressed SHA-256 blobs (local + S3 adapter)", async () => {
    const ab1Payload = Buffer.from(
      "ABIF\x00\x65MockSangerChromatogramTracePayloadForpUC19",
      "utf8",
    );
    const expectedDigest = sha256Hex(ab1Payload);

    // Reject mismatched SHA-256 digest
    const badDigest = "f".repeat(64);
    const badPut = await fetch(
      `${baseUrl}/v1/blobs/${badDigest}?filename=trace.ab1`,
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${scientistToken}`,
          "content-type": "application/x-ab1",
        },
        body: ab1Payload,
      },
    );
    expect(badPut.status).toBe(422);

    // Valid upload
    const putResp = await fetch(
      `${baseUrl}/v1/blobs/${expectedDigest}?filename=pUC19_M13F.ab1`,
      {
        method: "PUT",
        headers: {
          authorization: `Bearer ${scientistToken}`,
          "content-type": "application/x-ab1",
        },
        body: ab1Payload,
      },
    );
    expect(putResp.status).toBe(201);

    // Download & verify digest and security headers
    const getResp = await fetch(`${baseUrl}/v1/blobs/${expectedDigest}`, {
      headers: { authorization: `Bearer ${viewerToken}` },
    });
    expect(getResp.status).toBe(200);
    expect(getResp.headers.get("x-content-sha256")).toBe(expectedDigest);
    expect(getResp.headers.get("x-content-type-options")).toBe("nosniff");
    expect(getResp.headers.get("content-disposition")).toBe("attachment");
    expect(getResp.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    );
    const downloaded = Buffer.from(await getResp.arrayBuffer());
    expect(downloaded.equals(ab1Payload)).toBe(true);

    // Org B cannot access Org A's blob by SHA-256
    const crossOrgBlob = await fetch(`${baseUrl}/v1/blobs/${expectedDigest}`, {
      headers: { authorization: `Bearer ${orgBScientistToken}` },
    });
    expect(crossOrgBlob.status).toBe(404);

    // S3HttpBlobStore signs AWS SigV4 requests and verifies SHA-256 roundtrip
    const inMemoryS3 = new Map<string, { data: Buffer; contentType: string }>();
    const s3Store = new S3HttpBlobStore({
      endpoint: "https://s3.local.test",
      bucket: "pstash-blobs",
      region: "us-east-1",
      accessKeyId: "AKIAEXAMPLE",
      secretAccessKey: "secret-key-example",
      fetchImpl: async (input, init) => {
        const url = new URL(typeof input === "string" ? input : input.toString());
        const headers = new Headers(init?.headers);
        expect(headers.get("Authorization")).toContain("AWS4-HMAC-SHA256");
        const key = url.pathname;
        if (init?.method === "PUT") {
          const bodyBuf = Buffer.from(init.body as Uint8Array);
          inMemoryS3.set(key, {
            data: bodyBuf,
            contentType: headers.get("content-type") ?? "application/octet-stream",
          });
          return new Response(null, { status: 200 });
        }
        const entry = inMemoryS3.get(key);
        if (!entry) return new Response(null, { status: 404 });
        return new Response(new Uint8Array(entry.data), {
          status: 200,
          headers: { "content-type": entry.contentType },
        });
      },
    });
    const s3Meta = await s3Store.put({
      orgId: ORG_A,
      workspaceId: WS_A,
      data: ab1Payload,
      contentType: "application/x-ab1",
      createdBy: "user-scientist",
    });
    expect(s3Meta.sha256).toBe(expectedDigest);
    const s3Get = await s3Store.get(ORG_A, WS_A, expectedDigest);
    expect(s3Get?.data.equals(ab1Payload)).toBe(true);
  });

  it("enforces 21 CFR Part 11 e-signature lifecycle (draft -> in_review -> witnessed -> locked), blocks post-lock edits, and detects audit tampering", async () => {
    const docId = "construct-part11-signed";

    // Create initial document in draft state
    const createResp = await fetch(`${baseUrl}/v1/sync/push`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${scientistToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        docId,
        docType: "construct_sequence",
        clientId: "bench-mac-1",
        operations: [
          {
            type: "set_field",
            key: "name",
            value: "pAAV-CAG-Cas9-v2",
            stamp: { lamport: 1, wallTimeMs: 5000, clientId: "bench-mac-1" },
          },
          {
            type: "set_field",
            key: "sequence",
            value: "ATGGACAAGAAGTACTCCATTGGGCTCGATATCGGCACAAACAGCGTCGGC",
            stamp: { lamport: 2, wallTimeMs: 5001, clientId: "bench-mac-1" },
          },
        ],
        reasonForChange: "Initial validated construct sequence submission",
      }),
    });
    expect(createResp.status).toBe(200);

    // 1) Invalid step-up password must fail 401
    const badStepUp = await fetch(`${baseUrl}/v1/signatures/sign`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${scientistToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        docId,
        targetState: "in_review",
        meaning: "Author",
        stepUp: { method: "password", credential: "wrong-password" },
        reasonForChange: "Submit construct for QA review",
      }),
    });
    expect(badStepUp.status).toBe(401);

    // 2) Cannot skip draft -> locked directly (409)
    const skipTransition = await fetch(`${baseUrl}/v1/signatures/transition`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${qaAdminToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        docId,
        targetState: "locked",
        meaning: "QA_Approver",
        stepUp: { method: "password", credential: "qa-pass-2026!" },
        reasonForChange: "Attempt illegal state skip",
      }),
    });
    expect(skipTransition.status).toBe(409);

    // 3) Valid draft -> in_review (Author)
    const step1 = await fetch(`${baseUrl}/v1/signatures/sign`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${scientistToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        docId,
        targetState: "in_review",
        meaning: "Author",
        stepUp: { method: "password", credential: "sci-pass-2026!" },
        reasonForChange: "Author attestation and submission for review",
      }),
    });
    expect(step1.status).toBe(200);

    // 4) Valid in_review -> witnessed (Reviewer, distinct from Author)
    const step2 = await fetch(`${baseUrl}/v1/signatures/sign`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${reviewerToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        docId,
        targetState: "witnessed",
        meaning: "Reviewer",
        stepUp: { method: "password", credential: "rev-pass-2026!" },
        reasonForChange: "Independent peer review and trace verification",
      }),
    });
    expect(step2.status).toBe(200);

    // 5) Valid witnessed -> locked (QA_Approver)
    const step3 = await fetch(`${baseUrl}/v1/signatures/transition`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${qaAdminToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        docId,
        targetState: "locked",
        meaning: "QA_Approver",
        stepUp: { method: "password", credential: "qa-pass-2026!" },
        reasonForChange: "Final QA approval and archival record lock",
        includeTsaTimestamp: true,
      }),
    });
    expect(step3.status).toBe(200);
    const lockPayload = (await step3.json()) as {
      state: string;
      manifest: {
        manifestSha256: string;
        contentSha256: string;
        signatures: Array<{ tsaToken?: { messageImprintSha256: string } }>;
      };
    };
    expect(lockPayload.state).toBe("locked");
    expect(lockPayload.manifest.manifestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(lockPayload.manifest.signatures).toHaveLength(3);
    expect(
      lockPayload.manifest.signatures[2].tsaToken?.messageImprintSha256,
    ).toBe(lockPayload.manifest.contentSha256);

    // 6) Post-lock edits MUST be blocked (423 Locked)
    const postLockEdit = await fetch(`${baseUrl}/v1/sync/push`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${scientistToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        docId,
        clientId: "bench-mac-1",
        operations: [
          {
            type: "set_field",
            key: "name",
            value: "Mutated After Lock",
            stamp: { lamport: 99, wallTimeMs: 9999, clientId: "bench-mac-1" },
          },
        ],
        reasonForChange: "Unauthorized post-lock edit",
      }),
    });
    expect(postLockEdit.status).toBe(423);

    // 7) Audit chain verification passes while intact, and CSV export succeeds for reviewer
    const verifyIntactResp = await fetch(`${baseUrl}/v1/audit/verify`, {
      headers: { authorization: `Bearer ${reviewerToken}` },
    });
    expect(verifyIntactResp.status).toBe(200);
    const verifyIntact = (await verifyIntactResp.json()) as {
      valid: boolean;
      totalEvents: number;
    };
    expect(verifyIntact.valid).toBe(true);
    expect(verifyIntact.totalEvents).toBeGreaterThanOrEqual(5);

    const csvResp = await fetch(`${baseUrl}/v1/audit?format=csv`, {
      headers: { authorization: `Bearer ${reviewerToken}` },
    });
    expect(csvResp.status).toBe(200);
    const csvText = await csvResp.text();
    expect(csvText).toContain("reason_for_change");
    expect(csvText).toContain("Final QA approval and archival record lock");

    // 8) Tamper a single historical field/reason in the backing store and verify immediate detection
    const rawChain = auditBacking.getChain(ORG_A, WS_A);
    const originalReason = rawChain[0].reasonForChange;
    rawChain[0].reasonForChange = "Tampered historical reason";

    const tamperedVerifyResp = await fetch(`${baseUrl}/v1/audit/verify`, {
      headers: { authorization: `Bearer ${reviewerToken}` },
    });
    expect(tamperedVerifyResp.status).toBe(409);
    const tamperedVerify = (await tamperedVerifyResp.json()) as {
      valid: boolean;
      firstBrokenSeq?: number;
      errors: Array<{ kind: string; seq: number }>;
    };
    expect(tamperedVerify.valid).toBe(false);
    expect(tamperedVerify.firstBrokenSeq).toBe(1);
    expect(tamperedVerify.errors[0].kind).toBe("event_hash_mismatch");

    // Restore so any subsequent checks remain clean
    rawChain[0].reasonForChange = originalReason;
    expect(verifyAuditChain(rawChain).valid).toBe(true);
  });

  it("blocks prototype pollution CRDT keys and enforces secure startup defaults", async () => {
    // 1. HTTP push rejects __proto__, constructor, and prototype in field keys, blockId, and block fields
    for (const badBody of [
      `{"docId":"proto-test","clientId":"c1","operations":[{"type":"set_field","key":"__proto__","value":{"polluted":true},"stamp":{"lamport":1,"wallTimeMs":1000,"clientId":"c1"}}]}`,
      `{"docId":"proto-test","clientId":"c1","operations":[{"type":"set_field","key":"constructor","value":"bad","stamp":{"lamport":1,"wallTimeMs":1000,"clientId":"c1"}}]}`,
      `{"docId":"proto-test","clientId":"c1","operations":[{"type":"insert_block","blockId":"prototype","afterId":null,"kind":"step","fields":{"text":"ok"},"stamp":{"lamport":1,"wallTimeMs":1000,"clientId":"c1"}}]}`,
      `{"docId":"proto-test","clientId":"c1","operations":[{"type":"insert_block","blockId":"blk-1","afterId":null,"kind":"step","fields":{"__proto__":{"polluted":true}},"stamp":{"lamport":1,"wallTimeMs":1000,"clientId":"c1"}}]}`,
      `{"docId":"proto-test","clientId":"c1","operations":[{"type":"update_block_field","blockId":"blk-1","key":"prototype","value":"bad","stamp":{"lamport":1,"wallTimeMs":1000,"clientId":"c1"}}]}`,
    ]) {
      const resp = await fetch(`${baseUrl}/v1/sync/push`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${scientistToken}`,
          "content-type": "application/json",
        },
        body: badBody,
      });
      expect(resp.status).toBe(400);
    }

    // 2. Direct CRDT engine also throws on forbidden keys
    const doc = createEmptyDocument({
      docId: "proto-direct",
      orgId: ORG_A,
      workspaceId: WS_A,
      docType: "eln_entry",
    });
    expect(() =>
      applyCrdtOperations(doc, [
        {
          type: "set_field",
          key: "__proto__",
          value: "x",
          stamp: { lamport: 1, wallTimeMs: 1, clientId: "c1" },
        },
      ]),
    ).toThrow(/Forbidden CRDT/);

    // 3. Startup defaults to 127.0.0.1 and refuses weak/unset JWT or TSA secret on 0.0.0.0 or production
    const prevHost = process.env.PSTASH_SYNC_HOST;
    const prevSecret = process.env.PSTASH_JWT_SECRET;
    const prevTsaSecret = process.env.PSTASH_TSA_SECRET;
    const prevEnv = process.env.NODE_ENV;
    try {
      delete process.env.PSTASH_SYNC_HOST;
      delete process.env.PSTASH_JWT_SECRET;
      delete process.env.PSTASH_TSA_SECRET;
      process.env.NODE_ENV = "development";
      const localSrv = createSyncServerFromEnv();
      expect(localSrv.host).toBe("127.0.0.1");

      // Non-loopback without strong secret must throw
      process.env.PSTASH_SYNC_HOST = "0.0.0.0";
      expect(() => createSyncServerFromEnv()).toThrow(/PSTASH_JWT_SECRET/);

      // Short secret (<32 chars) in production must throw even on loopback
      process.env.PSTASH_SYNC_HOST = "127.0.0.1";
      process.env.NODE_ENV = "production";
      process.env.PSTASH_JWT_SECRET = "too-short-secret";
      expect(() => createSyncServerFromEnv()).toThrow(/PSTASH_JWT_SECRET/);

      // Missing PSTASH_TSA_SECRET in production must throw
      process.env.PSTASH_JWT_SECRET = "a".repeat(32);
      expect(() => createSyncServerFromEnv()).toThrow(/PSTASH_TSA_SECRET/);

      // Strong JWT + TSA secrets (>=32 chars) succeed
      process.env.PSTASH_TSA_SECRET = "b".repeat(32);
      const prodSrv = createSyncServerFromEnv();
      expect(prodSrv.host).toBe("127.0.0.1");
    } finally {
      if (prevHost === undefined) delete process.env.PSTASH_SYNC_HOST;
      else process.env.PSTASH_SYNC_HOST = prevHost;
      if (prevSecret === undefined) delete process.env.PSTASH_JWT_SECRET;
      else process.env.PSTASH_JWT_SECRET = prevSecret;
      if (prevTsaSecret === undefined) delete process.env.PSTASH_TSA_SECRET;
      else process.env.PSTASH_TSA_SECRET = prevTsaSecret;
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
    }

    // 4. Hardening regressions: RFC 6238 TOTP + replay block, TSA placeholder reject, malformed URI 400, WS ?token= reject
    const verifier = new InMemoryStepUpVerifier();
    const base32Secret = "JBSWY3DPEHPK3PXP";
    verifier.registerTotpSecret("u1", base32Secret);
    const codeNow = generateTotpCode(base32Secret, Date.now());
    expect(await verifier.verify("u1", { method: "totp", credential: codeNow })).toBe(true);
    expect(await verifier.verify("u1", { method: "totp", credential: codeNow })).toBe(false);
    expect(await verifier.verify("u1", { method: "webauthn", credential: "x" })).toBe(false);

    expect(() => new LocalTsaSigner("urn:test", "pstash-tsa-key")).toThrow();

    const badUriRes = await fetch(`${baseUrl}/v1/crdt/%E0%A4%A`, {
      headers: { authorization: `Bearer ${scientistToken}` },
    });
    expect(badUriRes.status).toBe(400);

    await expect(
      new Promise<void>((resolve, reject) => {
        const wsLegacy = new WebSocket(
          `${wsUrl}?token=${encodeURIComponent(viewerToken)}`,
        );
        wsLegacy.once("open", () => {
          wsLegacy.close();
          resolve();
        });
        wsLegacy.once("error", reject);
        wsLegacy.once("unexpected-response", () => reject(new Error("rejected")));
      }),
    ).rejects.toThrow();
  });
});
