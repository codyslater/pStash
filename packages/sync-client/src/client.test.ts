import { describe, expect, it, vi } from "vitest";
import { PstashSyncClient, type WebSocketLike } from "./client";

class MockWebSocket implements WebSocketLike {
  readonly url: string;
  readonly protocols?: string | string[];
  readyState = 1;
  sent: string[] = [];
  closed = false;
  closeCalls: Array<{ code?: number; reason?: string }> = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;

  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closed = true;
    this.readyState = 3;
    this.closeCalls.push({ code, reason });
  }
}

describe("@pstash/sync-client H2.5 & M2.11", () => {
  it("H2.5: writes 3-way merged DNA sequence back to doc.fields.sequence on pullDeltas and ws sync_delta", async () => {
    const baseSeq =
      "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGAC";
    const local5PrimeEdit =
      "ATGAAAGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGAC";
    const remote3PrimeEdit =
      "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACTAA";
    const expectedMerged =
      "ATGAAAGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACTAA";

    // 1. pullDeltas path: higher remote Lamport clock must NOT overwrite disjoint 5' local edit
    let pullResponseDeltas: Array<Record<string, unknown>> = [];
    const pushedBodies: Array<Record<string, unknown>> = [];

    const clientA = new PstashSyncClient({
      baseUrl: "http://127.0.0.1:8787",
      token: "jwt.token.abc",
      orgId: "org-1",
      workspaceId: "ws-1",
      clientId: "client-A",
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes("/v1/sync/pull")) {
          return new Response(
            JSON.stringify({ headSeq: 1, deltas: pullResponseDeltas }),
            { status: 200 },
          );
        }
        if (url.includes("/v1/sync/push")) {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          pushedBodies.push(body);
          return new Response(
            JSON.stringify({ document: {}, lockState: "draft" }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      },
    });

    clientA.setBaseSequence("doc-seq-1", baseSeq);
    await clientA.enqueueEdit({
      docId: "doc-seq-1",
      docType: "construct_sequence",
      operations: [
        { type: "set_field", key: "sequence", value: local5PrimeEdit },
      ],
      reasonForChange: "Local 5' edit",
    });

    pullResponseDeltas = [
      {
        id: "delta-remote-1",
        seq: 1,
        docId: "doc-seq-1",
        docType: "construct_sequence",
        clientId: "client-B",
        vectorClock: { "client-B": 10 },
        operations: [
          {
            type: "set_field",
            key: "sequence",
            value: remote3PrimeEdit,
            stamp: { lamport: 10, wallTimeMs: Date.now() + 5000, clientId: "client-B" },
          },
        ],
      },
    ];

    const pulledCount = await clientA.pullDeltas("doc-seq-1");
    expect(pulledCount).toBe(1);
    expect(clientA.getConflicts()).toHaveLength(0);
    const snapA = clientA.getDocumentSnapshot("doc-seq-1");
    expect(snapA?.fields.sequence).toBe(expectedMerged);

    // Merged delta queued in outbox with higher Lamport stamp so flushOutbox propagates merged seq
    const flushRes = await clientA.flushOutbox();
    expect(flushRes.pushed).toBeGreaterThanOrEqual(2);
    const lastPush = pushedBodies[pushedBodies.length - 1] as {
      operations: Array<{ value: string; stamp: { lamport: number } }>;
    };
    expect(lastPush.operations[0].value).toBe(expectedMerged);
    expect(lastPush.operations[0].stamp.lamport).toBeGreaterThan(10);

    // 2. WebSocket sync_delta path: 3-way merge also applies cleanly and preserves both edits
    let wsInstance: MockWebSocket | null = null;
    const clientWs = new PstashSyncClient({
      baseUrl: "http://127.0.0.1:8787",
      token: "jwt.token.abc",
      orgId: "org-1",
      workspaceId: "ws-1",
      clientId: "client-W",
      webSocketFactory: (url, protocols) => {
        wsInstance = new MockWebSocket(url, protocols);
        return wsInstance;
      },
    });
    clientWs.connectWebSocket("doc-seq-ws");
    clientWs.setBaseSequence("doc-seq-ws", baseSeq);
    await clientWs.enqueueEdit({
      docId: "doc-seq-ws",
      docType: "construct_sequence",
      operations: [
        { type: "set_field", key: "sequence", value: local5PrimeEdit },
      ],
      reasonForChange: "Local 5' edit before WS delta",
    });

    wsInstance!.onmessage?.({
      data: JSON.stringify({
        type: "sync_delta",
        delta: {
          id: "ws-delta-1",
          seq: 5,
          docId: "doc-seq-ws",
          docType: "construct_sequence",
          clientId: "client-B",
          vectorClock: { "client-B": 25 },
          operations: [
            {
              type: "set_field",
              key: "sequence",
              value: remote3PrimeEdit,
              stamp: { lamport: 25, wallTimeMs: Date.now() + 9000, clientId: "client-B" },
            },
          ],
        },
      }),
    });

    expect(clientWs.getConflicts()).toHaveLength(0);
    expect(clientWs.getDocumentSnapshot("doc-seq-ws")?.fields.sequence).toBe(
      expectedMerged,
    );
    expect(await clientWs.getPendingOutboxCount()).toBe(2);
    clientWs.disconnect();
  });

  it("H2.5: backfills out-of-order insert_block after update_block_field/delete_block and matches RGA afterId DFS order", async () => {
    let deltas: Array<Record<string, unknown>> = [
      // Out-of-order: update_block_field (lamport 2) arrives before insert_block (lamport 1)
      {
        id: "d1",
        seq: 1,
        docId: "doc-rga",
        docType: "eln_entry",
        clientId: "peer-1",
        vectorClock: { "peer-1": 2 },
        operations: [
          {
            type: "update_block_field",
            blockId: "blk-root-1",
            key: "text",
            value: "Updated step 1",
            stamp: { lamport: 2, wallTimeMs: 2000, clientId: "peer-1" },
          },
        ],
      },
      // Child inserted after blk-root-1, plus root sibling blk-root-2 created later (lamport 4)
      {
        id: "d2",
        seq: 2,
        docId: "doc-rga",
        docType: "eln_entry",
        clientId: "peer-1",
        vectorClock: { "peer-1": 5 },
        operations: [
          {
            type: "insert_block",
            blockId: "blk-root-1",
            afterId: null,
            kind: "protocol_step",
            fields: { text: "Initial step 1" },
            stamp: { lamport: 1, wallTimeMs: 1000, clientId: "peer-1" },
          },
          {
            type: "insert_block",
            blockId: "blk-child-1a",
            afterId: "blk-root-1",
            kind: "substep",
            fields: { text: "Child of root-1" },
            stamp: { lamport: 3, wallTimeMs: 3000, clientId: "peer-1" },
          },
          {
            type: "insert_block",
            blockId: "blk-root-2",
            afterId: null,
            kind: "protocol_step",
            fields: { text: "Newer root-2" },
            stamp: { lamport: 4, wallTimeMs: 4000, clientId: "peer-1" },
          },
          // Out-of-order delete before insert
          {
            type: "delete_block",
            blockId: "blk-deleted",
            stamp: { lamport: 6, wallTimeMs: 6000, clientId: "peer-1" },
          },
          {
            type: "insert_block",
            blockId: "blk-deleted",
            afterId: null,
            kind: "protocol_step",
            fields: { text: "Should remain deleted" },
            stamp: { lamport: 5, wallTimeMs: 5000, clientId: "peer-1" },
          },
        ],
      },
    ];

    const client = new PstashSyncClient({
      baseUrl: "http://127.0.0.1:8787",
      token: "jwt.token.abc",
      orgId: "org-1",
      workspaceId: "ws-1",
      clientId: "client-local",
      fetchImpl: async () =>
        new Response(JSON.stringify({ headSeq: 2, deltas }), { status: 200 }),
    });

    await client.pullDeltas("doc-rga");
    const snap = client.getDocumentSnapshot("doc-rga");
    expect(snap).not.toBeNull();

    // RGA DFS order: root children sorted descending by createdAt: blk-root-2 (4), blk-root-1 (1)
    // DFS emits blk-root-2, then blk-root-1, then blk-root-1's child blk-child-1a!
    // blk-deleted stays deleted even though delete arrived before insert.
    expect(snap!.blocks.map((b) => b.blockId)).toEqual([
      "blk-root-2",
      "blk-root-1",
      "blk-child-1a",
    ]);
    const backfilled = snap!.blocks.find((b) => b.blockId === "blk-root-1")!;
    expect(backfilled.kind).toBe("protocol_step");
    expect(backfilled.afterId).toBeNull();
    expect(backfilled.fields.text).toBe("Updated step 1");
  });

  it("M2.11: detaches and closes prior ws on reconnect, guards invalid RFC 6455 subprotocol tokens, and catches reconnect timer errors", async () => {
    const createdSockets: MockWebSocket[] = [];
    const states: string[] = [];
    const RFC6455_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

    // 1. Re-calling connectWebSocket closes and detaches prior socket
    const client = new PstashSyncClient({
      baseUrl: "http://127.0.0.1:8787",
      token: "invalid=token=with=equals",
      orgId: "org-1",
      workspaceId: "ws-1",
      clientId: "client-ws-test",
      onConnectionStateChange: (s) => states.push(s),
      webSocketFactory: (url, protocols) => {
        const list = Array.isArray(protocols) ? protocols : protocols ? [protocols] : [];
        for (const p of list) {
          expect(RFC6455_TOKEN_RE.test(p)).toBe(true);
        }
        const sock = new MockWebSocket(url, protocols);
        createdSockets.push(sock);
        return sock;
      },
    });

    client.connectWebSocket("doc-1");
    expect(createdSockets).toHaveLength(1);
    const firstSock = createdSockets[0];
    // Invalid '=' token must not appear in negotiated protocols
    expect(firstSock.protocols).toEqual(["pstash.v1"]);

    client.connectWebSocket("doc-2");
    expect(createdSockets).toHaveLength(2);
    expect(firstSock.closed).toBe(true);
    expect(firstSock.onclose).toBeNull();
    expect(firstSock.onmessage).toBeNull();
    // Firing stale close on detached first socket must not clobber active second socket
    const secondSock = createdSockets[1];
    expect(secondSock.closed).toBe(false);
    client.disconnect();

    // 2. Real globalThis.WebSocket also must not throw SyntaxError on '=' token
    const realClient = new PstashSyncClient({
      baseUrl: "http://127.0.0.1:59999",
      wsUrl: "ws://127.0.0.1:59999/ws",
      token: "bad=token==",
      orgId: "org-1",
      workspaceId: "ws-1",
      clientId: "client-real-ws",
      reconnect: { enabled: false },
    });
    expect(() => realClient.connectWebSocket()).not.toThrow();
    realClient.disconnect();

    // 3. Reconnect timer catches synchronous throws from wsFactory without uncaught exception
    vi.useFakeTimers();
    try {
      let attempt = 0;
      const errStates: string[] = [];
      let sockRef: MockWebSocket | null = null;
      const flakyClient = new PstashSyncClient({
        baseUrl: "http://127.0.0.1:8787",
        token: "valid.jwt.token",
        orgId: "org-1",
        workspaceId: "ws-1",
        clientId: "client-flaky",
        reconnect: { enabled: true, baseDelayMs: 10, maxDelayMs: 20, maxAttempts: 1 },
        onConnectionStateChange: (s) => errStates.push(s),
        webSocketFactory: (url, protocols) => {
          attempt += 1;
          if (attempt >= 2) {
            throw new SyntaxError("Simulated synchronous throw inside timer");
          }
          sockRef = new MockWebSocket(url, protocols);
          return sockRef;
        },
      });
      flakyClient.connectWebSocket();
      sockRef!.onclose?.({});
      expect(() => vi.advanceTimersByTime(100)).not.toThrow();
      expect(errStates).toContain("disconnected");
      flakyClient.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });
});
