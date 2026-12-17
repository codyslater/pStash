export type VectorClock = Record<string, number>;

export type ClockRelation = "equal" | "before" | "after" | "concurrent";

export type CrdtDocType =
  | "eln_entry"
  | "construct_metadata"
  | "construct_sequence";

export interface LamportStamp {
  lamport: number;
  wallTimeMs: number;
  clientId: string;
}

export interface LwwRegister<T = unknown> {
  value: T;
  stamp: LamportStamp;
}

export interface CrdtBlockState {
  blockId: string;
  afterId: string | null;
  kind: string;
  createdAt: LamportStamp;
  deleted: boolean;
  deletedAt?: LamportStamp;
  fields: Record<string, LwwRegister<unknown>>;
}

export interface CrdtDocumentState {
  docId: string;
  orgId: string;
  workspaceId: string;
  docType: CrdtDocType;
  vectorClock: VectorClock;
  maxLamport: number;
  fields: Record<string, LwwRegister<unknown>>;
  blocks: Record<string, CrdtBlockState>;
}

export type CrdtOperation =
  | {
      type: "set_field";
      key: string;
      value: unknown;
      stamp: LamportStamp;
    }
  | {
      type: "insert_block";
      blockId: string;
      afterId: string | null;
      kind: string;
      fields: Record<string, unknown>;
      stamp: LamportStamp;
    }
  | {
      type: "update_block_field";
      blockId: string;
      key: string;
      value: unknown;
      stamp: LamportStamp;
    }
  | {
      type: "delete_block";
      blockId: string;
      stamp: LamportStamp;
    };

export interface MaterializedBlock {
  blockId: string;
  afterId: string | null;
  kind: string;
  fields: Record<string, unknown>;
}

export interface MaterializedDocument {
  docId: string;
  orgId: string;
  workspaceId: string;
  docType: CrdtDocType;
  vectorClock: VectorClock;
  fields: Record<string, unknown>;
  blocks: MaterializedBlock[];
}

export interface SequenceConflict {
  start: number;
  end: number;
  baseSlice: string;
  localSlice: string;
  remoteSlice: string;
  reason: string;
}

export interface ThreeWaySequenceMergeResult {
  hasConflicts: boolean;
  mergedSequence: string | null;
  conflicts: SequenceConflict[];
  nonConflictingHunksApplied: number;
}

export interface PresenceEntry {
  clientId: string;
  userId: string;
  displayName: string;
  cursor?: { blockId?: string; offset?: number; positionBp?: number };
  selection?: { start: number; end: number };
  lastSeenAt: string;
}

export const FORBIDDEN_CRDT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function assertSafeCrdtKey(key: string, label = "key"): void {
  if (FORBIDDEN_CRDT_KEYS.has(key)) {
    throw new Error(`Forbidden CRDT ${label}: "${key}"`);
  }
}

function createNullProtoRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

export function incrementClock(clock: VectorClock, clientId: string): VectorClock {
  assertSafeCrdtKey(clientId, "clientId");
  const next = createNullProtoRecord<number>();
  for (const [k, v] of Object.entries(clock)) {
    assertSafeCrdtKey(k, "vectorClock key");
    next[k] = v;
  }
  next[clientId] = (next[clientId] ?? 0) + 1;
  return next;
}

export function mergeVectorClocks(a: VectorClock, b: VectorClock): VectorClock {
  const merged = createNullProtoRecord<number>();
  for (const [k, v] of Object.entries(a)) {
    assertSafeCrdtKey(k, "vectorClock key");
    merged[k] = v;
  }
  for (const [clientId, count] of Object.entries(b)) {
    assertSafeCrdtKey(clientId, "vectorClock key");
    merged[clientId] = Math.max(merged[clientId] ?? 0, count);
  }
  return merged;
}

export function compareVectorClocks(
  a: VectorClock,
  b: VectorClock,
): ClockRelation {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let aGreater = false;
  let bGreater = false;

  for (const k of keys) {
    const va = a[k] ?? 0;
    const vb = b[k] ?? 0;
    if (va > vb) aGreater = true;
    if (vb > va) bGreater = true;
  }

  if (!aGreater && !bGreater) return "equal";
  if (aGreater && !bGreater) return "after";
  if (!aGreater && bGreater) return "before";
  return "concurrent";
}

/**
 * Total deterministic ordering on Lamport timestamps.
 * Primary: higher lamport counter wins; tie-breaker 1: higher wallTimeMs;
 * tie-breaker 2: lexicographically larger clientId.
 */
export function compareStamps(a: LamportStamp, b: LamportStamp): number {
  if (a.lamport !== b.lamport) return a.lamport - b.lamport;
  if (a.wallTimeMs !== b.wallTimeMs) return a.wallTimeMs - b.wallTimeMs;
  if (a.clientId === b.clientId) return 0;
  return a.clientId < b.clientId ? -1 : 1;
}

function lwwWins(incoming: LamportStamp, current?: LamportStamp): boolean {
  if (!current) return true;
  return compareStamps(incoming, current) > 0;
}

export function createEmptyDocument(params: {
  docId: string;
  orgId: string;
  workspaceId: string;
  docType: CrdtDocType;
}): CrdtDocumentState {
  return {
    docId: params.docId,
    orgId: params.orgId,
    workspaceId: params.workspaceId,
    docType: params.docType,
    vectorClock: createNullProtoRecord<number>(),
    maxLamport: 0,
    fields: createNullProtoRecord<LwwRegister<unknown>>(),
    blocks: createNullProtoRecord<CrdtBlockState>(),
  };
}

/**
 * Applies a batch of CRDT operations deterministically (commutative & idempotent).
 */
export function applyCrdtOperations(
  doc: CrdtDocumentState,
  operations: readonly CrdtOperation[],
  incomingClock?: VectorClock,
): CrdtDocumentState {
  for (const op of operations) {
    assertSafeCrdtKey(op.stamp.clientId, "clientId");
    doc.maxLamport = Math.max(doc.maxLamport, op.stamp.lamport);
    const nextClock = createNullProtoRecord<number>();
    for (const [k, v] of Object.entries(doc.vectorClock)) {
      assertSafeCrdtKey(k, "vectorClock key");
      nextClock[k] = v;
    }
    nextClock[op.stamp.clientId] = Math.max(
      nextClock[op.stamp.clientId] ?? 0,
      op.stamp.lamport,
    );
    doc.vectorClock = nextClock;

    switch (op.type) {
      case "set_field": {
        assertSafeCrdtKey(op.key, "field key");
        const existing = Object.prototype.hasOwnProperty.call(doc.fields, op.key)
          ? doc.fields[op.key]
          : undefined;
        if (lwwWins(op.stamp, existing?.stamp)) {
          doc.fields[op.key] = {
            value: structuredClone(op.value),
            stamp: { ...op.stamp },
          };
        }
        break;
      }

      case "insert_block": {
        assertSafeCrdtKey(op.blockId, "blockId");
        if (op.afterId !== null) {
          assertSafeCrdtKey(op.afterId, "afterId");
        }
        for (const k of Object.keys(op.fields)) {
          assertSafeCrdtKey(k, "block field key");
        }
        let block = Object.prototype.hasOwnProperty.call(doc.blocks, op.blockId)
          ? doc.blocks[op.blockId]
          : undefined;
        if (!block) {
          block = {
            blockId: op.blockId,
            afterId: op.afterId,
            kind: op.kind,
            createdAt: { ...op.stamp },
            deleted: false,
            fields: createNullProtoRecord<LwwRegister<unknown>>(),
          };
          doc.blocks[op.blockId] = block;
        } else if (compareStamps(op.stamp, block.createdAt) < 0) {
          block.createdAt = { ...op.stamp };
          block.afterId = op.afterId;
          block.kind = op.kind;
        }
        for (const [k, v] of Object.entries(op.fields)) {
          const existing = Object.prototype.hasOwnProperty.call(block.fields, k)
            ? block.fields[k]
            : undefined;
          if (lwwWins(op.stamp, existing?.stamp)) {
            block.fields[k] = {
              value: structuredClone(v),
              stamp: { ...op.stamp },
            };
          }
        }
        break;
      }

      case "update_block_field": {
        assertSafeCrdtKey(op.blockId, "blockId");
        assertSafeCrdtKey(op.key, "block field key");
        let block = Object.prototype.hasOwnProperty.call(doc.blocks, op.blockId)
          ? doc.blocks[op.blockId]
          : undefined;
        if (!block) {
          // Out-of-order delivery: create tombstone/placeholder shell until insert arrives
          block = {
            blockId: op.blockId,
            afterId: null,
            kind: "unknown",
            createdAt: { ...op.stamp },
            deleted: false,
            fields: createNullProtoRecord<LwwRegister<unknown>>(),
          };
          doc.blocks[op.blockId] = block;
        }
        const existing = Object.prototype.hasOwnProperty.call(block.fields, op.key)
          ? block.fields[op.key]
          : undefined;
        if (lwwWins(op.stamp, existing?.stamp)) {
          block.fields[op.key] = {
            value: structuredClone(op.value),
            stamp: { ...op.stamp },
          };
        }
        break;
      }

      case "delete_block": {
        assertSafeCrdtKey(op.blockId, "blockId");
        let block = Object.prototype.hasOwnProperty.call(doc.blocks, op.blockId)
          ? doc.blocks[op.blockId]
          : undefined;
        if (!block) {
          block = {
            blockId: op.blockId,
            afterId: null,
            kind: "unknown",
            createdAt: { ...op.stamp },
            deleted: true,
            deletedAt: { ...op.stamp },
            fields: createNullProtoRecord<LwwRegister<unknown>>(),
          };
          doc.blocks[op.blockId] = block;
        } else if (!block.deleted || lwwWins(op.stamp, block.deletedAt)) {
          block.deleted = true;
          block.deletedAt = { ...op.stamp };
        }
        break;
      }
    }
  }

  if (incomingClock) {
    doc.vectorClock = mergeVectorClocks(doc.vectorClock, incomingClock);
  }
  return doc;
}

/**
 * Deterministic RGA-style topological order over blocks:
 * Children placed after the same `afterId` are sorted descending by `createdAt`
 * (newest insert closer to parent, deterministic tie-breaking via `compareStamps`),
 * yielding identical block order across all peers regardless of operation arrival order.
 */
export function materializeDocument(doc: CrdtDocumentState): MaterializedDocument {
  const fields: Record<string, unknown> = {};
  for (const key of Object.keys(doc.fields).sort()) {
    if (FORBIDDEN_CRDT_KEYS.has(key)) continue;
    fields[key] = structuredClone(doc.fields[key].value);
  }

  const allBlocks = Object.values(doc.blocks);
  const childrenByParent = new Map<string, CrdtBlockState[]>();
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
      const cmp = compareStamps(b.createdAt, a.createdAt);
      if (cmp !== 0) return cmp;
      return a.blockId.localeCompare(b.blockId);
    });
  }

  const ordered: MaterializedBlock[] = [];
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
          if (FORBIDDEN_CRDT_KEYS.has(k)) continue;
          blkFields[k] = structuredClone(child.fields[k].value);
        }
        ordered.push({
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
    if (FORBIDDEN_CRDT_KEYS.has(k)) continue;
    vectorClock[k] = doc.vectorClock[k];
  }

  return {
    docId: doc.docId,
    orgId: doc.orgId,
    workspaceId: doc.workspaceId,
    docType: doc.docType,
    vectorClock,
    fields,
    blocks: ordered,
  };
}

interface SequenceHunk {
  start: number;
  end: number;
  replacement: string;
}

/**
 * Computes a minimal contiguous diff hunk [start, end) -> replacement between base and target.
 * Uses prefix/suffix trimming and Myers-like anchor fallback for multi-hunk disjoint edits.
 */
function extractSequenceHunks(base: string, target: string): SequenceHunk[] {
  if (base === target) return [];

  // Tokenize into small chunks if strings are long to find exact unchanged anchors
  let prefix = 0;
  const minLen = Math.min(base.length, target.length);
  while (prefix < minLen && base[prefix] === target[prefix]) {
    prefix++;
  }

  let baseEnd = base.length;
  let targetEnd = target.length;
  while (
    baseEnd > prefix &&
    targetEnd > prefix &&
    base[baseEnd - 1] === target[targetEnd - 1]
  ) {
    baseEnd--;
    targetEnd--;
  }

  const baseMid = base.slice(prefix, baseEnd);
  const targetMid = target.slice(prefix, targetEnd);

  // Attempt to split into disjoint hunks when an unchanged anchor >= 8 chars exists inside the diff region
  if (baseMid.length >= 16 && targetMid.length >= 16) {
    const anchorLen = 10;
    for (let i = 1; i <= baseMid.length - anchorLen; i++) {
      const anchor = baseMid.slice(i, i + anchorLen);
      const j = targetMid.indexOf(anchor);
      if (j > 0) {
        // Expand anchor forward while characters match
        let ext = anchorLen;
        while (
          i + ext < baseMid.length &&
          j + ext < targetMid.length &&
          baseMid[i + ext] === targetMid[j + ext]
        ) {
          ext++;
        }
        const left = extractSequenceHunks(
          base.slice(prefix, prefix + i),
          target.slice(prefix, prefix + j),
        ).map((h) => ({
          start: h.start + prefix,
          end: h.end + prefix,
          replacement: h.replacement,
        }));
        const right = extractSequenceHunks(
          base.slice(prefix + i + ext, baseEnd),
          target.slice(prefix + j + ext, targetEnd),
        ).map((h) => ({
          start: h.start + prefix + i + ext,
          end: h.end + prefix + i + ext,
          replacement: h.replacement,
        }));
        return [...left, ...right];
      }
    }
  }

  return [
    {
      start: prefix,
      end: baseEnd,
      replacement: targetMid,
    },
  ];
}

function hunksOverlap(a: SequenceHunk, b: SequenceHunk): boolean {
  if (a.start === a.end && b.start === b.end) {
    return a.start === b.start;
  }
  if (a.start === a.end) {
    return a.start >= b.start && a.start <= b.end;
  }
  if (b.start === b.end) {
    return b.start >= a.start && b.start <= a.end;
  }
  return a.start < b.end && b.start < a.end;
}

/**
 * Deterministic 3-way sequence conflict detector and auto-merger.
 * Disjoint sequence edits (e.g., 5' tag edit + 3' terminator edit) converge cleanly;
 * overlapping divergent edits produce explicit SequenceConflict entries.
 */
export function detectThreeWaySequenceConflicts(
  baseSequence: string,
  localSequence: string,
  remoteSequence: string,
): ThreeWaySequenceMergeResult {
  if (localSequence === remoteSequence) {
    return {
      hasConflicts: false,
      mergedSequence: localSequence,
      conflicts: [],
      nonConflictingHunksApplied: localSequence === baseSequence ? 0 : 1,
    };
  }
  if (localSequence === baseSequence) {
    return {
      hasConflicts: false,
      mergedSequence: remoteSequence,
      conflicts: [],
      nonConflictingHunksApplied: 1,
    };
  }
  if (remoteSequence === baseSequence) {
    return {
      hasConflicts: false,
      mergedSequence: localSequence,
      conflicts: [],
      nonConflictingHunksApplied: 1,
    };
  }

  const localHunks = extractSequenceHunks(baseSequence, localSequence);
  const remoteHunks = extractSequenceHunks(baseSequence, remoteSequence);

  const conflicts: SequenceConflict[] = [];
  const acceptedHunks: SequenceHunk[] = [];

  for (const lh of localHunks) {
    const overlappingRemote = remoteHunks.filter((rh) => hunksOverlap(lh, rh));
    if (overlappingRemote.length === 0) {
      acceptedHunks.push(lh);
      continue;
    }

    let identical = false;
    for (const rh of overlappingRemote) {
      if (
        lh.start === rh.start &&
        lh.end === rh.end &&
        lh.replacement === rh.replacement
      ) {
        identical = true;
      } else {
        const start = Math.min(lh.start, rh.start);
        const end = Math.max(lh.end, rh.end);
        conflicts.push({
          start,
          end,
          baseSlice: baseSequence.slice(start, end),
          localSlice: lh.replacement,
          remoteSlice: rh.replacement,
          reason: `Overlapping concurrent sequence edit at [${start}, ${end})`,
        });
      }
    }
    if (identical) {
      acceptedHunks.push(lh);
    }
  }

  for (const rh of remoteHunks) {
    const overlapsLocal = localHunks.some((lh) => hunksOverlap(lh, rh));
    if (!overlapsLocal) {
      acceptedHunks.push(rh);
    }
  }

  if (conflicts.length > 0) {
    return {
      hasConflicts: true,
      mergedSequence: null,
      conflicts,
      nonConflictingHunksApplied: 0,
    };
  }

  // Apply non-overlapping hunks in reverse coordinate order
  const sorted = [...acceptedHunks].sort((a, b) => b.start - a.start || b.end - a.end);
  let merged = baseSequence;
  for (const h of sorted) {
    merged = merged.slice(0, h.start) + h.replacement + merged.slice(h.end);
  }

  return {
    hasConflicts: false,
    mergedSequence: merged,
    conflicts: [],
    nonConflictingHunksApplied: sorted.length,
  };
}

export class CrdtDocumentEngine {
  private readonly docs = new Map<string, CrdtDocumentState>();
  private readonly presence = new Map<string, Map<string, PresenceEntry>>();

  private key(orgId: string, workspaceId: string, docId: string): string {
    return JSON.stringify([orgId, workspaceId, docId]);
  }

  getDocument(
    orgId: string,
    workspaceId: string,
    docId: string,
  ): CrdtDocumentState | null {
    return this.docs.get(this.key(orgId, workspaceId, docId)) ?? null;
  }

  getOrCreateDocument(params: {
    orgId: string;
    workspaceId: string;
    docId: string;
    docType?: CrdtDocType;
  }): CrdtDocumentState {
    const k = this.key(params.orgId, params.workspaceId, params.docId);
    let doc = this.docs.get(k);
    if (!doc) {
      doc = createEmptyDocument({
        docId: params.docId,
        orgId: params.orgId,
        workspaceId: params.workspaceId,
        docType: params.docType ?? "construct_metadata",
      });
      this.docs.set(k, doc);
    }
    return doc;
  }

  applyOperations(params: {
    orgId: string;
    workspaceId: string;
    docId: string;
    docType?: CrdtDocType;
    operations: readonly CrdtOperation[];
    incomingClock?: VectorClock;
  }): MaterializedDocument {
    const doc = this.getOrCreateDocument(params);
    applyCrdtOperations(doc, params.operations, params.incomingClock);
    return materializeDocument(doc);
  }

  updatePresence(
    orgId: string,
    workspaceId: string,
    docId: string,
    entry: PresenceEntry,
  ): PresenceEntry[] {
    const k = this.key(orgId, workspaceId, docId);
    let room = this.presence.get(k);
    if (!room) {
      room = new Map();
      this.presence.set(k, room);
    }
    room.set(entry.clientId, entry);
    return Array.from(room.values());
  }

  removePresence(
    orgId: string,
    workspaceId: string,
    docId: string,
    clientId: string,
  ): PresenceEntry[] {
    const k = this.key(orgId, workspaceId, docId);
    const room = this.presence.get(k);
    if (!room) return [];
    room.delete(clientId);
    return Array.from(room.values());
  }

  getPresence(
    orgId: string,
    workspaceId: string,
    docId: string,
  ): PresenceEntry[] {
    const room = this.presence.get(this.key(orgId, workspaceId, docId));
    return room ? Array.from(room.values()) : [];
  }
}
