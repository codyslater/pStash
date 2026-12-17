import {
  PersistentOutboxQueue,
  type CrdtOperation,
  type OutboxEntry,
  type OutboxStorage,
  type SyncDocType,
  type VectorClock,
} from "./outbox";

export interface PresenceEntry {
  clientId: string;
  userId: string;
  displayName: string;
  cursor?: { blockId?: string; offset?: number; positionBp?: number };
  selection?: { start: number; end: number };
  lastSeenAt: string;
}

export interface SequenceConflict {
  docId: string;
  start: number;
  end: number;
  baseSlice: string;
  localSlice: string;
  remoteSlice: string;
  reason: string;
}

export interface LocalDocumentSnapshot {
  docId: string;
  orgId: string;
  workspaceId: string;
  docType: SyncDocType;
  vectorClock: VectorClock;
  fields: Record<string, unknown>;
  blocks: Array<{
    blockId: string;
    afterId: string | null;
    kind: string;
    fields: Record<string, unknown>;
  }>;
  lockState: "draft" | "in_review" | "witnessed" | "locked";
}

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export type WebSocketFactory = (
  url: string,
  protocols?: string | string[],
) => WebSocketLike;

export interface SyncClientOptions {
  baseUrl: string;
  wsUrl?: string;
  token: string;
  orgId: string;
  workspaceId: string;
  clientId: string;
  outboxStorage?: OutboxStorage;
  fetchImpl?: typeof fetch;
  webSocketFactory?: WebSocketFactory;
  reconnect?: {
    enabled?: boolean;
    baseDelayMs?: number;
    maxDelayMs?: number;
    maxAttempts?: number;
  };
  onDocumentUpdated?: (doc: LocalDocumentSnapshot) => void;
  onPresenceUpdated?: (docId: string, presence: PresenceEntry[]) => void;
  onConflict?: (conflict: SequenceConflict) => void;
  onConnectionStateChange?: (
    state: "disconnected" | "connecting" | "connected" | "reconnecting",
  ) => void;
}

export interface SyncFlushResult {
  pushed: number;
  failed: number;
  remaining: number;
  errors: Array<{ entryId: string; status?: number; message: string }>;
}

interface InternalLwwDoc {
  docId: string;
  orgId: string;
  workspaceId: string;
  docType: SyncDocType;
  vectorClock: VectorClock;
  maxLamport: number;
  fieldStamps: Record<string, { lamport: number; wallTimeMs: number; clientId: string }>;
  fields: Record<string, unknown>;
  blocks: Record<
    string,
    {
      blockId: string;
      afterId: string | null;
      kind: string;
      createdAt: { lamport: number; wallTimeMs: number; clientId: string };
      deleted: boolean;
      deletedAt?: { lamport: number; wallTimeMs: number; clientId: string };
      fieldStamps: Record<string, { lamport: number; wallTimeMs: number; clientId: string }>;
      fields: Record<string, unknown>;
    }
  >;
  lockState: "draft" | "in_review" | "witnessed" | "locked";
}

function compareStamp(
  a: { lamport: number; wallTimeMs: number; clientId: string },
  b: { lamport: number; wallTimeMs: number; clientId: string },
): number {
  if (a.lamport !== b.lamport) return a.lamport - b.lamport;
  if (a.wallTimeMs !== b.wallTimeMs) return a.wallTimeMs - b.wallTimeMs;
  if (a.clientId === b.clientId) return 0;
  return a.clientId < b.clientId ? -1 : 1;
}

function detectThreeWayConflictSimple(
  docId: string,
  baseSeq: string,
  localSeq: string,
  remoteSeq: string,
): { conflict: SequenceConflict | null; merged: string | null } {
  if (localSeq === remoteSeq) return { conflict: null, merged: localSeq };
  if (localSeq === baseSeq) return { conflict: null, merged: remoteSeq };
  if (remoteSeq === baseSeq) return { conflict: null, merged: localSeq };

  let lPrefix = 0;
  while (
    lPrefix < baseSeq.length &&
    lPrefix < localSeq.length &&
    baseSeq[lPrefix] === localSeq[lPrefix]
  ) {
    lPrefix++;
  }
  let lBaseEnd = baseSeq.length;
  let lTargetEnd = localSeq.length;
  while (
    lBaseEnd > lPrefix &&
    lTargetEnd > lPrefix &&
    baseSeq[lBaseEnd - 1] === localSeq[lTargetEnd - 1]
  ) {
    lBaseEnd--;
    lTargetEnd--;
  }

  let rPrefix = 0;
  while (
    rPrefix < baseSeq.length &&
    rPrefix < remoteSeq.length &&
    baseSeq[rPrefix] === remoteSeq[rPrefix]
  ) {
    rPrefix++;
  }
  let rBaseEnd = baseSeq.length;
  let rTargetEnd = remoteSeq.length;
  while (
    rBaseEnd > rPrefix &&
    rTargetEnd > rPrefix &&
    baseSeq[rBaseEnd - 1] === remoteSeq[rTargetEnd - 1]
  ) {
    rBaseEnd--;
    rTargetEnd--;
  }

  const overlaps = lPrefix < rBaseEnd && rPrefix < lBaseEnd;
  if (!overlaps) {
    // Non-overlapping edits: apply right-most first
    const hunks = [
      { start: lPrefix, end: lBaseEnd, rep: localSeq.slice(lPrefix, lTargetEnd) },
      { start: rPrefix, end: rBaseEnd, rep: remoteSeq.slice(rPrefix, rTargetEnd) },
    ].sort((a, b) => b.start - a.start);
    let merged = baseSeq;
    for (const h of hunks) {
      merged = merged.slice(0, h.start) + h.rep + merged.slice(h.end);
    }
    return { conflict: null, merged };
  }

  const start = Math.min(lPrefix, rPrefix);
  const end = Math.max(lBaseEnd, rBaseEnd);
  return {
    conflict: {
      docId,
      start,
      end,
      baseSlice: baseSeq.slice(start, end),
      localSlice: localSeq.slice(lPrefix, lTargetEnd),
      remoteSlice: remoteSeq.slice(rPrefix, rTargetEnd),
      reason: `Concurrent overlapping sequence edit at [${start}, ${end})`,
    },
    merged: null,
  };
}

/**
 * Offline-first multiplayer CRDT sync client with persistent outbox,
 * exponential-backoff WebSocket reconnection, presence, and 3-way conflict surfacing.
 */
export class PstashSyncClient {
  private readonly baseUrl: string;
  private readonly wsUrl: string;
  private readonly token: string;
  private readonly orgId: string;
  private readonly workspaceId: string;
  private readonly clientId: string;
  private readonly outbox: PersistentOutboxQueue;
  private readonly fetchFn: typeof fetch;
  private readonly wsFactory: WebSocketFactory;
  private readonly reconnectOpts: Required<
    NonNullable<SyncClientOptions["reconnect"]>
  >;

  private readonly docs = new Map<string, InternalLwwDoc>();
  private readonly baseSequences = new Map<string, string>();
  private readonly conflicts: SequenceConflict[] = [];
  private readonly presenceByDoc = new Map<string, PresenceEntry[]>();
  private readonly subscribedDocs = new Set<string>();

  private lastPulledSeq = 0;
  private ws: WebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private manualDisconnect = false;

  private readonly onDocumentUpdated?: SyncClientOptions["onDocumentUpdated"];
  private readonly onPresenceUpdated?: SyncClientOptions["onPresenceUpdated"];
  private readonly onConflict?: SyncClientOptions["onConflict"];
  private readonly onConnectionStateChange?: SyncClientOptions["onConnectionStateChange"];

  constructor(options: SyncClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.wsUrl =
      options.wsUrl ??
      this.baseUrl.replace(/^http:/, "ws:").replace(/^https:/, "wss:") + "/ws";
    this.token = options.token;
    this.orgId = options.orgId;
    this.workspaceId = options.workspaceId;
    this.clientId = options.clientId;
    this.outbox = new PersistentOutboxQueue(options.outboxStorage);
    this.fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.wsFactory =
      options.webSocketFactory ??
      ((url: string, protocols?: string | string[]) =>
        new globalThis.WebSocket(url, protocols) as unknown as WebSocketLike);
    this.reconnectOpts = {
      enabled: options.reconnect?.enabled ?? true,
      baseDelayMs: options.reconnect?.baseDelayMs ?? 250,
      maxDelayMs: options.reconnect?.maxDelayMs ?? 15_000,
      maxAttempts: options.reconnect?.maxAttempts ?? 12,
    };

    this.onDocumentUpdated = options.onDocumentUpdated;
    this.onPresenceUpdated = options.onPresenceUpdated;
    this.onConflict = options.onConflict;
    this.onConnectionStateChange = options.onConnectionStateChange;
  }

  private getOrCreateLocalDoc(
    docId: string,
    docType: SyncDocType = "construct_metadata",
  ): InternalLwwDoc {
    let doc = this.docs.get(docId);
    if (!doc) {
      doc = {
        docId,
        orgId: this.orgId,
        workspaceId: this.workspaceId,
        docType,
        vectorClock: {},
        maxLamport: 0,
        fieldStamps: {},
        fields: {},
        blocks: {},
        lockState: "draft",
      };
      this.docs.set(docId, doc);
    }
    return doc;
  }

  private applyOpsLocally(
    doc: InternalLwwDoc,
    operations: readonly CrdtOperation[],
    incomingClock?: VectorClock,
  ): void {
    for (const op of operations) {
      doc.maxLamport = Math.max(doc.maxLamport, op.stamp.lamport);
      doc.vectorClock[op.stamp.clientId] = Math.max(
        doc.vectorClock[op.stamp.clientId] ?? 0,
        op.stamp.lamport,
      );

      if (op.type === "set_field") {
        const cur = doc.fieldStamps[op.key];
        if (!cur || compareStamp(op.stamp, cur) > 0) {
          doc.fieldStamps[op.key] = { ...op.stamp };
          doc.fields[op.key] = structuredClone(op.value);
        }
      } else if (op.type === "insert_block") {
        let blk = doc.blocks[op.blockId];
        if (!blk) {
          blk = {
            blockId: op.blockId,
            afterId: op.afterId,
            kind: op.kind,
            createdAt: { ...op.stamp },
            deleted: false,
            fieldStamps: {},
            fields: {},
          };
          doc.blocks[op.blockId] = blk;
        }
        for (const [k, v] of Object.entries(op.fields)) {
          const cur = blk.fieldStamps[k];
          if (!cur || compareStamp(op.stamp, cur) > 0) {
            blk.fieldStamps[k] = { ...op.stamp };
            blk.fields[k] = structuredClone(v);
          }
        }
      } else if (op.type === "update_block_field") {
        let blk = doc.blocks[op.blockId];
        if (!blk) {
          blk = {
            blockId: op.blockId,
            afterId: null,
            kind: "unknown",
            createdAt: { ...op.stamp },
            deleted: false,
            fieldStamps: {},
            fields: {},
          };
          doc.blocks[op.blockId] = blk;
        }
        const cur = blk.fieldStamps[op.key];
        if (!cur || compareStamp(op.stamp, cur) > 0) {
          blk.fieldStamps[kOrKey(op.key)] = { ...op.stamp };
          blk.fields[op.key] = structuredClone(op.value);
        }
      } else if (op.type === "delete_block") {
        const blk = doc.blocks[op.blockId];
        if (blk && (!blk.deleted || !blk.deletedAt || compareStamp(op.stamp, blk.deletedAt) > 0)) {
          blk.deleted = true;
          blk.deletedAt = { ...op.stamp };
        }
      }
    }
    if (incomingClock) {
      for (const [cid, count] of Object.entries(incomingClock)) {
        doc.vectorClock[cid] = Math.max(doc.vectorClock[cid] ?? 0, count);
      }
    }
  }

  getDocumentSnapshot(docId: string): LocalDocumentSnapshot | null {
    const doc = this.docs.get(docId);
    if (!doc) return null;

    const blocks = Object.values(doc.blocks)
      .filter((b) => !b.deleted)
      .sort((a, b) => compareStamp(b.createdAt, a.createdAt))
      .map((b) => ({
        blockId: b.blockId,
        afterId: b.afterId,
        kind: b.kind,
        fields: structuredClone(b.fields),
      }));

    return {
      docId: doc.docId,
      orgId: doc.orgId,
      workspaceId: doc.workspaceId,
      docType: doc.docType,
      vectorClock: { ...doc.vectorClock },
      fields: structuredClone(doc.fields),
      blocks,
      lockState: doc.lockState,
    };
  }

  getConflicts(): SequenceConflict[] {
    return structuredClone(this.conflicts);
  }

  getPresence(docId: string): PresenceEntry[] {
    return structuredClone(this.presenceByDoc.get(docId) ?? []);
  }

  async getPendingOutboxCount(): Promise<number> {
    return this.outbox.size();
  }

  setBaseSequence(docId: string, baseSequence: string): void {
    this.baseSequences.set(docId, baseSequence);
  }

  /**
   * Queues a local offline/online edit into the persistent outbox and updates local CRDT state.
   */
  async enqueueEdit(params: {
    docId: string;
    docType?: SyncDocType;
    operations: Array<
      | { type: "set_field"; key: string; value: unknown }
      | {
          type: "insert_block";
          blockId: string;
          afterId: string | null;
          kind: string;
          fields: Record<string, unknown>;
        }
      | { type: "update_block_field"; blockId: string; key: string; value: unknown }
      | { type: "delete_block"; blockId: string }
    >;
    reasonForChange: string;
  }): Promise<{ entry: OutboxEntry; snapshot: LocalDocumentSnapshot }> {
    const doc = this.getOrCreateLocalDoc(
      params.docId,
      params.docType ?? "construct_metadata",
    );
    if (doc.lockState === "locked") {
      throw new Error(`Document '${params.docId}' is locked locally`);
    }

    const stampedOps: CrdtOperation[] = params.operations.map((op) => {
      doc.maxLamport += 1;
      return {
        ...op,
        stamp: {
          lamport: doc.maxLamport,
          wallTimeMs: Date.now(),
          clientId: this.clientId,
        },
      };
    });

    this.applyOpsLocally(doc, stampedOps);
    const entry = await this.outbox.enqueue({
      orgId: this.orgId,
      workspaceId: this.workspaceId,
      docId: params.docId,
      docType: doc.docType,
      clientId: this.clientId,
      vectorClock: { ...doc.vectorClock },
      operations: stampedOps,
      reasonForChange: params.reasonForChange,
    });

    const snapshot = this.getDocumentSnapshot(params.docId)!;
    this.onDocumentUpdated?.(snapshot);
    return { entry, snapshot };
  }

  /**
   * Flushes pending outbox mutations in FIFO order to the sync server.
   */
  async flushOutbox(): Promise<SyncFlushResult> {
    const pending = await this.outbox.listPending();
    let pushed = 0;
    let failed = 0;
    const errors: SyncFlushResult["errors"] = [];

    for (const entry of pending) {
      try {
        const resp = await this.fetchFn(`${this.baseUrl}/v1/sync/push`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            orgId: entry.orgId,
            workspaceId: entry.workspaceId,
            docId: entry.docId,
            docType: entry.docType,
            clientId: entry.clientId,
            vectorClock: entry.vectorClock,
            operations: entry.operations,
            reasonForChange: entry.reasonForChange,
          }),
        });

        if (!resp.ok) {
          const msg = await resp.text();
          await this.outbox.recordFailure(entry.id, msg);
          failed += 1;
          errors.push({ entryId: entry.id, status: resp.status, message: msg });
          if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
            continue;
          }
          break;
        }

        const payload = (await resp.json()) as {
          document: LocalDocumentSnapshot;
          lockState: LocalDocumentSnapshot["lockState"];
        };
        const doc = this.getOrCreateLocalDoc(entry.docId, entry.docType);
        doc.lockState = payload.lockState;
        await this.outbox.markAcked(entry.id);
        pushed += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.outbox.recordFailure(entry.id, msg);
        failed += 1;
        errors.push({ entryId: entry.id, message: msg });
        break;
      }
    }

    return {
      pushed,
      failed,
      remaining: await this.outbox.size(),
      errors,
    };
  }

  /**
   * Pulls remote deltas since `lastPulledSeq`, checks 3-way sequence conflicts,
   * and updates local materialized state.
   */
  async pullDeltas(docIdFilter?: string): Promise<number> {
    const params = new URLSearchParams({
      orgId: this.orgId,
      workspaceId: this.workspaceId,
      sinceSeq: String(this.lastPulledSeq),
    });
    if (docIdFilter) params.set("docId", docIdFilter);

    const resp = await this.fetchFn(
      `${this.baseUrl}/v1/sync/pull?${params.toString()}`,
      {
        headers: { authorization: `Bearer ${this.token}` },
      },
    );
    if (!resp.ok) {
      throw new Error(`Sync pull failed (${resp.status}): ${await resp.text()}`);
    }

    const payload = (await resp.json()) as {
      headSeq: number;
      deltas: Array<{
        seq: number;
        docId: string;
        docType: SyncDocType;
        clientId: string;
        vectorClock: VectorClock;
        operations: CrdtOperation[];
      }>;
    };

    for (const delta of payload.deltas) {
      const doc = this.getOrCreateLocalDoc(delta.docId, delta.docType);
      const localSeq =
        typeof doc.fields.sequence === "string" ? doc.fields.sequence : null;
      const remoteSeqOp = [...delta.operations]
        .reverse()
        .find((op) => op.type === "set_field" && op.key === "sequence");

      if (
        delta.clientId !== this.clientId &&
        localSeq !== null &&
        remoteSeqOp &&
        remoteSeqOp.type === "set_field" &&
        typeof remoteSeqOp.value === "string"
      ) {
        const baseSeq = this.baseSequences.get(delta.docId) ?? localSeq;
        const check = detectThreeWayConflictSimple(
          delta.docId,
          baseSeq,
          localSeq,
          remoteSeqOp.value,
        );
        if (check.conflict) {
          this.conflicts.push(check.conflict);
          this.onConflict?.(check.conflict);
        } else if (check.merged !== null) {
          this.baseSequences.set(delta.docId, check.merged);
        }
      }

      this.applyOpsLocally(doc, delta.operations, delta.vectorClock);
      this.lastPulledSeq = Math.max(this.lastPulledSeq, delta.seq);
      const snapshot = this.getDocumentSnapshot(delta.docId);
      if (snapshot) this.onDocumentUpdated?.(snapshot);
    }

    return payload.deltas.length;
  }

  connectWebSocket(docId?: string): void {
    this.manualDisconnect = false;
    if (docId) this.subscribedDocs.add(docId);

    const url = new URL(this.wsUrl);
    url.searchParams.set("clientId", this.clientId);
    if (docId) url.searchParams.set("docId", docId);

    this.onConnectionStateChange?.(
      this.reconnectAttempt > 0 ? "reconnecting" : "connecting",
    );

    const protocols = this.token
      ? ["pstash.v1", `pstash.auth.${this.token}`]
      : ["pstash.v1"];
    const ws = this.wsFactory(url.toString(), protocols);
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectAttempt = 0;
      this.onConnectionStateChange?.("connected");
      for (const roomDocId of this.subscribedDocs) {
        ws.send(JSON.stringify({ type: "subscribe", docId: roomDocId }));
      }
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        if (msg.type === "presence" && typeof msg.docId === "string") {
          const list = Array.isArray(msg.presence)
            ? (msg.presence as PresenceEntry[])
            : [];
          this.presenceByDoc.set(msg.docId, list);
          this.onPresenceUpdated?.(msg.docId, list);
        } else if (msg.type === "sync_delta" && msg.delta && typeof msg.delta === "object") {
          const d = msg.delta as {
            seq: number;
            docId: string;
            docType: SyncDocType;
            vectorClock: VectorClock;
            operations: CrdtOperation[];
          };
          const doc = this.getOrCreateLocalDoc(d.docId, d.docType);
          this.applyOpsLocally(doc, d.operations, d.vectorClock);
          this.lastPulledSeq = Math.max(this.lastPulledSeq, d.seq);
          const snap = this.getDocumentSnapshot(d.docId);
          if (snap) this.onDocumentUpdated?.(snap);
        } else if (
          msg.type === "signature_transition" &&
          typeof msg.docId === "string" &&
          typeof msg.state === "string"
        ) {
          const doc = this.docs.get(msg.docId);
          if (doc) {
            doc.lockState = msg.state as LocalDocumentSnapshot["lockState"];
            const snap = this.getDocumentSnapshot(msg.docId);
            if (snap) this.onDocumentUpdated?.(snap);
          }
        }
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onclose = () => {
      this.ws = null;
      if (this.manualDisconnect) {
        this.onConnectionStateChange?.("disconnected");
        return;
      }
      if (
        this.reconnectOpts.enabled &&
        this.reconnectAttempt < this.reconnectOpts.maxAttempts
      ) {
        this.scheduleReconnect();
      } else {
        this.onConnectionStateChange?.("disconnected");
      }
    };

    ws.onerror = () => {
      // Let onclose drive exponential backoff reconnection
    };
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const expDelay = Math.min(
      this.reconnectOpts.maxDelayMs,
      this.reconnectOpts.baseDelayMs * Math.pow(2, this.reconnectAttempt),
    );
    const jitter = Math.floor(Math.random() * Math.min(150, expDelay * 0.25));
    this.reconnectAttempt += 1;
    this.onConnectionStateChange?.("reconnecting");

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualDisconnect) {
        this.connectWebSocket();
      }
    }, expDelay + jitter);
  }

  updatePresence(
    docId: string,
    cursor?: PresenceEntry["cursor"],
    selection?: PresenceEntry["selection"],
  ): void {
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(
        JSON.stringify({
          type: "presence_update",
          docId,
          cursor,
          selection,
        }),
      );
    }
  }

  disconnect(): void {
    this.manualDisconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close(1000, "client_disconnect");
      this.ws = null;
    }
    this.onConnectionStateChange?.("disconnected");
  }
}

function kOrKey(k: string): string {
  return k;
}
