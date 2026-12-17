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
      isPlaceholder?: boolean;
      fieldStamps: Record<string, { lamport: number; wallTimeMs: number; clientId: string }>;
      fields: Record<string, unknown>;
    }
  >;
  lockState: "draft" | "in_review" | "witnessed" | "locked";
}

const FORBIDDEN_CRDT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const RFC6455_SUBPROTOCOL_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function isSafeCrdtKey(key: string): boolean {
  return !FORBIDDEN_CRDT_KEYS.has(key);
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

  const overlaps =
    lPrefix === lBaseEnd && rPrefix === rBaseEnd
      ? lPrefix === rPrefix
      : lPrefix === lBaseEnd
        ? lPrefix >= rPrefix && lPrefix <= rBaseEnd
        : rPrefix === rBaseEnd
          ? rPrefix >= lPrefix && rPrefix <= lBaseEnd
          : lPrefix < rBaseEnd && rPrefix < lBaseEnd;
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
  private readonly appliedDeltaIds = new Set<string>();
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
        vectorClock: Object.create(null) as VectorClock,
        maxLamport: 0,
        fieldStamps: Object.create(null) as InternalLwwDoc["fieldStamps"],
        fields: Object.create(null) as Record<string, unknown>,
        blocks: Object.create(null) as InternalLwwDoc["blocks"],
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
      if (!isSafeCrdtKey(op.stamp.clientId)) continue;
      doc.maxLamport = Math.max(doc.maxLamport, op.stamp.lamport);
      doc.vectorClock[op.stamp.clientId] = Math.max(
        doc.vectorClock[op.stamp.clientId] ?? 0,
        op.stamp.lamport,
      );

      if (op.type === "set_field") {
        if (!isSafeCrdtKey(op.key)) continue;
        const cur = Object.prototype.hasOwnProperty.call(doc.fieldStamps, op.key)
          ? doc.fieldStamps[op.key]
          : undefined;
        if (!cur || compareStamp(op.stamp, cur) > 0) {
          doc.fieldStamps[op.key] = { ...op.stamp };
          doc.fields[op.key] = structuredClone(op.value);
        }
      } else if (op.type === "insert_block") {
        if (!isSafeCrdtKey(op.blockId)) continue;
        if (op.afterId !== null && !isSafeCrdtKey(op.afterId)) continue;
        let blk = Object.prototype.hasOwnProperty.call(doc.blocks, op.blockId)
          ? doc.blocks[op.blockId]
          : undefined;
        if (!blk) {
          blk = {
            blockId: op.blockId,
            afterId: op.afterId,
            kind: op.kind,
            createdAt: { ...op.stamp },
            deleted: false,
            isPlaceholder: false,
            fieldStamps: Object.create(null) as InternalLwwDoc["blocks"][string]["fieldStamps"],
            fields: Object.create(null) as Record<string, unknown>,
          };
          doc.blocks[op.blockId] = blk;
        } else if (blk.isPlaceholder || compareStamp(op.stamp, blk.createdAt) < 0) {
          blk.createdAt = { ...op.stamp };
          blk.afterId = op.afterId;
          blk.kind = op.kind;
          blk.isPlaceholder = false;
        }
        for (const [k, v] of Object.entries(op.fields)) {
          if (!isSafeCrdtKey(k)) continue;
          const cur = Object.prototype.hasOwnProperty.call(blk.fieldStamps, k)
            ? blk.fieldStamps[k]
            : undefined;
          if (!cur || compareStamp(op.stamp, cur) > 0) {
            blk.fieldStamps[k] = { ...op.stamp };
            blk.fields[k] = structuredClone(v);
          }
        }
      } else if (op.type === "update_block_field") {
        if (!isSafeCrdtKey(op.blockId) || !isSafeCrdtKey(op.key)) continue;
        let blk = Object.prototype.hasOwnProperty.call(doc.blocks, op.blockId)
          ? doc.blocks[op.blockId]
          : undefined;
        if (!blk) {
          blk = {
            blockId: op.blockId,
            afterId: null,
            kind: "unknown",
            createdAt: { ...op.stamp },
            deleted: false,
            isPlaceholder: true,
            fieldStamps: Object.create(null) as InternalLwwDoc["blocks"][string]["fieldStamps"],
            fields: Object.create(null) as Record<string, unknown>,
          };
          doc.blocks[op.blockId] = blk;
        }
        const cur = Object.prototype.hasOwnProperty.call(blk.fieldStamps, op.key)
          ? blk.fieldStamps[op.key]
          : undefined;
        if (!cur || compareStamp(op.stamp, cur) > 0) {
          blk.fieldStamps[kOrKey(op.key)] = { ...op.stamp };
          blk.fields[op.key] = structuredClone(op.value);
        }
      } else if (op.type === "delete_block") {
        if (!isSafeCrdtKey(op.blockId)) continue;
        let blk = Object.prototype.hasOwnProperty.call(doc.blocks, op.blockId)
          ? doc.blocks[op.blockId]
          : undefined;
        if (!blk) {
          blk = {
            blockId: op.blockId,
            afterId: null,
            kind: "unknown",
            createdAt: { ...op.stamp },
            deleted: true,
            deletedAt: { ...op.stamp },
            isPlaceholder: true,
            fieldStamps: Object.create(null) as InternalLwwDoc["blocks"][string]["fieldStamps"],
            fields: Object.create(null) as Record<string, unknown>,
          };
          doc.blocks[op.blockId] = blk;
        } else if (!blk.deleted || !blk.deletedAt || compareStamp(op.stamp, blk.deletedAt) > 0) {
          blk.deleted = true;
          blk.deletedAt = { ...op.stamp };
        }
      }
    }
    if (incomingClock) {
      for (const [cid, count] of Object.entries(incomingClock)) {
        if (!isSafeCrdtKey(cid)) continue;
        doc.vectorClock[cid] = Math.max(doc.vectorClock[cid] ?? 0, count);
      }
    }
  }

  getDocumentSnapshot(docId: string): LocalDocumentSnapshot | null {
    const doc = this.docs.get(docId);
    if (!doc) return null;

    const fields: Record<string, unknown> = {};
    for (const key of Object.keys(doc.fields).sort()) {
      if (!isSafeCrdtKey(key)) continue;
      fields[key] = structuredClone(doc.fields[key]);
    }

    const allBlocks = Object.values(doc.blocks);
    const childrenByParent = new Map<string, InternalLwwDoc["blocks"][string][]>();
    const rootKey = "__ROOT__";

    for (const blk of allBlocks) {
      const parentKey =
        blk.afterId && Object.prototype.hasOwnProperty.call(doc.blocks, blk.afterId)
          ? blk.afterId
          : rootKey;
      const list = childrenByParent.get(parentKey) ?? [];
      list.push(blk);
      childrenByParent.set(parentKey, list);
    }

    for (const list of childrenByParent.values()) {
      list.sort((a, b) => {
        const cmp = compareStamp(b.createdAt, a.createdAt);
        if (cmp !== 0) return cmp;
        return a.blockId.localeCompare(b.blockId);
      });
    }

    const blocks: LocalDocumentSnapshot["blocks"] = [];
    const visited = new Set<string>();
    const dfs = (parentKey: string): void => {
      const children = childrenByParent.get(parentKey);
      if (!children) return;
      for (const child of children) {
        if (visited.has(child.blockId)) continue;
        visited.add(child.blockId);
        if (!child.deleted) {
          const blkFields: Record<string, unknown> = {};
          for (const k of Object.keys(child.fields).sort()) {
            if (!isSafeCrdtKey(k)) continue;
            blkFields[k] = structuredClone(child.fields[k]);
          }
          blocks.push({
            blockId: child.blockId,
            afterId: child.afterId,
            kind: child.kind,
            fields: blkFields,
          });
        }
        dfs(child.blockId);
      }
    };
    dfs(rootKey);

    const vectorClock: VectorClock = {};
    for (const k of Object.keys(doc.vectorClock)) {
      if (!isSafeCrdtKey(k)) continue;
      vectorClock[k] = doc.vectorClock[k];
    }

    return {
      docId: doc.docId,
      orgId: doc.orgId,
      workspaceId: doc.workspaceId,
      docType: doc.docType,
      vectorClock,
      fields,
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

  private applyIncomingDelta(delta: {
    id?: string;
    seq: number;
    docId: string;
    docType: SyncDocType;
    clientId?: string;
    vectorClock: VectorClock;
    operations: CrdtOperation[];
  }): Omit<OutboxEntry, "id" | "createdAt" | "attempts"> | null {
    if (delta.id) {
      if (this.appliedDeltaIds.has(delta.id)) {
        return null;
      }
      this.appliedDeltaIds.add(delta.id);
    }

    const doc = this.getOrCreateLocalDoc(delta.docId, delta.docType);
    const localSeq =
      typeof doc.fields.sequence === "string" ? doc.fields.sequence : null;
    const remoteSeqOp = [...delta.operations]
      .reverse()
      .find(
        (op): op is Extract<CrdtOperation, { type: "set_field" }> =>
          op.type === "set_field" &&
          op.key === "sequence" &&
          typeof op.value === "string",
      );

    let mergedSequenceToWrite: string | null = null;

    if (remoteSeqOp && typeof remoteSeqOp.value === "string") {
      if (delta.clientId !== this.clientId && localSeq !== null) {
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
          if (check.merged !== remoteSeqOp.value) {
            mergedSequenceToWrite = check.merged;
          }
        }
      } else if (localSeq === null || !this.baseSequences.has(delta.docId)) {
        this.baseSequences.set(delta.docId, remoteSeqOp.value);
      }
    }

    this.applyOpsLocally(doc, delta.operations, delta.vectorClock);

    let localDeltaToEnqueue: Omit<
      OutboxEntry,
      "id" | "createdAt" | "attempts"
    > | null = null;

    if (mergedSequenceToWrite !== null) {
      doc.maxLamport =
        Math.max(
          doc.maxLamport,
          doc.fieldStamps["sequence"]?.lamport ?? 0,
        ) + 1;
      const mergedStamp = {
        lamport: doc.maxLamport,
        wallTimeMs: Date.now(),
        clientId: this.clientId,
      };
      doc.vectorClock[this.clientId] = Math.max(
        doc.vectorClock[this.clientId] ?? 0,
        doc.maxLamport,
      );
      doc.fieldStamps["sequence"] = mergedStamp;
      doc.fields["sequence"] = mergedSequenceToWrite;

      if (doc.lockState === "draft") {
        localDeltaToEnqueue = {
          orgId: this.orgId,
          workspaceId: this.workspaceId,
          docId: delta.docId,
          docType: doc.docType,
          clientId: this.clientId,
          vectorClock: { ...doc.vectorClock },
          operations: [
            {
              type: "set_field",
              key: "sequence",
              value: mergedSequenceToWrite,
              stamp: mergedStamp,
            },
          ],
          reasonForChange: "3-way sequence auto-merge",
        };
      }
    }

    this.lastPulledSeq = Math.max(this.lastPulledSeq, delta.seq);
    const snapshot = this.getDocumentSnapshot(delta.docId);
    if (snapshot) this.onDocumentUpdated?.(snapshot);

    return localDeltaToEnqueue;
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
        id?: string;
        seq: number;
        docId: string;
        docType: SyncDocType;
        clientId: string;
        vectorClock: VectorClock;
        operations: CrdtOperation[];
      }>;
    };

    for (const delta of payload.deltas) {
      const mergedDelta = this.applyIncomingDelta(delta);
      if (mergedDelta) {
        await this.outbox.enqueue(mergedDelta);
      }
    }

    return payload.deltas.length;
  }

  connectWebSocket(docId?: string): void {
    this.manualDisconnect = false;
    if (docId) this.subscribedDocs.add(docId);

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.ws) {
      const prev = this.ws;
      this.ws = null;
      prev.onopen = null;
      prev.onmessage = null;
      prev.onclose = null;
      prev.onerror = null;
      try {
        prev.close(1000, "reconnect");
      } catch {
        // Ignore close errors on stale socket
      }
    }

    const url = new URL(this.wsUrl);
    url.searchParams.set("clientId", this.clientId);
    if (docId) url.searchParams.set("docId", docId);

    this.onConnectionStateChange?.(
      this.reconnectAttempt > 0 ? "reconnecting" : "connecting",
    );

    const hasValidSubprotocolToken =
      this.token.length > 0 && RFC6455_SUBPROTOCOL_TOKEN_RE.test(this.token);
    const protocols = hasValidSubprotocolToken
      ? ["pstash.v1", `pstash.auth.${this.token}`]
      : ["pstash.v1"];
    const ws = this.wsFactory(url.toString(), protocols);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.reconnectAttempt = 0;
      this.onConnectionStateChange?.("connected");
      for (const roomDocId of this.subscribedDocs) {
        ws.send(JSON.stringify({ type: "subscribe", docId: roomDocId }));
      }
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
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
            id?: string;
            seq: number;
            docId: string;
            docType: SyncDocType;
            clientId?: string;
            vectorClock: VectorClock;
            operations: CrdtOperation[];
          };
          const mergedDelta = this.applyIncomingDelta(d);
          if (mergedDelta) {
            void this.outbox.enqueue(mergedDelta).catch(() => undefined);
          }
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
      if (this.ws !== ws) return;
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
        try {
          this.connectWebSocket();
        } catch {
          if (
            this.reconnectOpts.enabled &&
            this.reconnectAttempt < this.reconnectOpts.maxAttempts
          ) {
            this.scheduleReconnect();
          } else {
            this.onConnectionStateChange?.("disconnected");
          }
        }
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
