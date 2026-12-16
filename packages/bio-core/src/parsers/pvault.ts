/**
 * Full Read + Write pVault native `.pvault.json` codec with schema validation.
 */

import type {
  AlignmentRecord,
  AlignmentVariant,
  CloningHistoryNode,
  Construct,
  Feature,
  FeatureSegment,
  MoleculeType,
  Primer,
  Strand,
  Topology,
} from "../types/construct";
import {
  defaultFeatureColor,
  normalizeFeatureType,
  toText,
} from "./utils";

const VALID_TOPOLOGIES = new Set<Topology>(["circular", "linear"]);
const VALID_MOLECULE_TYPES = new Set<MoleculeType>([
  "dsDNA",
  "ssDNA",
  "RNA",
  "protein",
]);
const VALID_STRANDS = new Set<Strand>([1, -1, 0]);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function isNonNegativeInt(val: unknown): val is number {
  return typeof val === "number" && Number.isInteger(val) && val >= 0;
}

function validateFeatureSegment(
  rawSeg: unknown,
  featIdx: number,
  segIdx: number,
  seqLen: number,
  topology: Topology
): FeatureSegment {
  if (!isPlainObject(rawSeg)) {
    throw new Error(
      `Invalid .pvault.json: features[${featIdx}].segments[${segIdx}] must be an object`
    );
  }
  const { start, end } = rawSeg;
  if (!isNonNegativeInt(start) || !isNonNegativeInt(end)) {
    throw new Error(
      `Invalid .pvault.json: features[${featIdx}].segments[${segIdx}] requires non-negative integer start/end`
    );
  }
  if (seqLen > 0 && (start > seqLen || end > seqLen)) {
    throw new Error(
      `Invalid .pvault.json: features[${featIdx}].segments[${segIdx}] (${start}..${end}) exceeds sequence length (${seqLen})`
    );
  }
  if (topology === "linear" && start >= end) {
    throw new Error(
      `Invalid .pvault.json: features[${featIdx}].segments[${segIdx}] linear segment must have start < end (${start}..${end})`
    );
  }
  if (topology === "circular" && start === end && seqLen > 0) {
    throw new Error(
      `Invalid .pvault.json: features[${featIdx}].segments[${segIdx}] cannot be empty (${start}..${end})`
    );
  }
  return { start, end };
}

function validateFeature(
  rawFeat: unknown,
  idx: number,
  seqLen: number,
  topology: Topology
): Feature {
  if (!isPlainObject(rawFeat)) {
    throw new Error(`Invalid .pvault.json: features[${idx}] must be an object`);
  }
  if (typeof rawFeat.id !== "string" || !rawFeat.id.trim()) {
    throw new Error(`Invalid .pvault.json: features[${idx}].id must be a non-empty string`);
  }
  if (typeof rawFeat.name !== "string" || !rawFeat.name.trim()) {
    throw new Error(`Invalid .pvault.json: features[${idx}].name must be a non-empty string`);
  }
  if (!Array.isArray(rawFeat.segments) || rawFeat.segments.length === 0) {
    throw new Error(
      `Invalid .pvault.json: features[${idx}] ("${rawFeat.name}") must have a non-empty segments array`
    );
  }
  if (!VALID_STRANDS.has(rawFeat.strand as Strand)) {
    throw new Error(
      `Invalid .pvault.json: features[${idx}] ("${rawFeat.name}") has invalid strand "${String(rawFeat.strand)}"`
    );
  }

  const segments = rawFeat.segments.map((s, segIdx) =>
    validateFeatureSegment(s, idx, segIdx, seqLen, topology)
  );
  const type = normalizeFeatureType(
    typeof rawFeat.type === "string" ? rawFeat.type : undefined
  );
  const color =
    typeof rawFeat.color === "string" && rawFeat.color.trim()
      ? rawFeat.color.trim()
      : defaultFeatureColor(type);

  let qualifiers: Record<string, string[]> | undefined;
  if (rawFeat.qualifiers !== undefined) {
    if (!isPlainObject(rawFeat.qualifiers)) {
      throw new Error(
        `Invalid .pvault.json: features[${idx}].qualifiers must be an object`
      );
    }
    const cleanQ: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(rawFeat.qualifiers)) {
      if (Array.isArray(v)) {
        cleanQ[k] = v.filter((x): x is string => typeof x === "string");
      } else if (typeof v === "string") {
        cleanQ[k] = [v];
      }
    }
    qualifiers = cleanQ;
  }

  const translationTable =
    typeof rawFeat.translationTable === "number" &&
    Number.isInteger(rawFeat.translationTable) &&
    rawFeat.translationTable > 0
      ? rawFeat.translationTable
      : undefined;

  return {
    id: rawFeat.id.trim(),
    name: rawFeat.name.trim(),
    type,
    segments,
    strand: rawFeat.strand as Strand,
    color,
    ...(typeof rawFeat.notes === "string" ? { notes: rawFeat.notes } : {}),
    ...(qualifiers ? { qualifiers } : {}),
    ...(translationTable !== undefined ? { translationTable } : {}),
    ...(typeof rawFeat.label === "string" && rawFeat.label.trim()
      ? { label: rawFeat.label.trim() }
      : {}),
  };
}

function validatePrimer(
  rawPrimer: unknown,
  idx: number,
  seqLen: number
): Primer {
  if (!isPlainObject(rawPrimer)) {
    throw new Error(`Invalid .pvault.json: primers[${idx}] must be an object`);
  }
  if (typeof rawPrimer.id !== "string" || !rawPrimer.id.trim()) {
    throw new Error(`Invalid .pvault.json: primers[${idx}].id must be a non-empty string`);
  }
  if (typeof rawPrimer.name !== "string" || !rawPrimer.name.trim()) {
    throw new Error(`Invalid .pvault.json: primers[${idx}].name must be a non-empty string`);
  }
  if (typeof rawPrimer.sequence !== "string" || !rawPrimer.sequence.trim()) {
    throw new Error(`Invalid .pvault.json: primers[${idx}].sequence must be a non-empty string`);
  }
  if (!isNonNegativeInt(rawPrimer.start) || !isNonNegativeInt(rawPrimer.end)) {
    throw new Error(
      `Invalid .pvault.json: primers[${idx}] requires non-negative integer start/end`
    );
  }
  if (seqLen > 0 && (rawPrimer.start > seqLen || rawPrimer.end > seqLen)) {
    throw new Error(
      `Invalid .pvault.json: primers[${idx}] coordinates (${rawPrimer.start}..${rawPrimer.end}) exceed sequence length (${seqLen})`
    );
  }
  if (rawPrimer.strand !== 1 && rawPrimer.strand !== -1) {
    throw new Error(
      `Invalid .pvault.json: primers[${idx}].strand must be 1 or -1 (got "${String(rawPrimer.strand)}")`
    );
  }

  return {
    id: rawPrimer.id.trim(),
    name: rawPrimer.name.trim(),
    sequence: rawPrimer.sequence.replace(/\s+/g, "").toUpperCase(),
    start: rawPrimer.start,
    end: rawPrimer.end,
    strand: rawPrimer.strand,
    ...(typeof rawPrimer.tailLength === "number" && Number.isInteger(rawPrimer.tailLength) && rawPrimer.tailLength >= 0
      ? { tailLength: rawPrimer.tailLength }
      : {}),
    ...(typeof rawPrimer.tm === "number" && Number.isFinite(rawPrimer.tm)
      ? { tm: rawPrimer.tm }
      : {}),
    ...(typeof rawPrimer.tmFull === "number" && Number.isFinite(rawPrimer.tmFull)
      ? { tmFull: rawPrimer.tmFull }
      : {}),
    ...(typeof rawPrimer.gcPercent === "number" && Number.isFinite(rawPrimer.gcPercent)
      ? { gcPercent: rawPrimer.gcPercent }
      : {}),
    ...(typeof rawPrimer.color === "string" && rawPrimer.color.trim()
      ? { color: rawPrimer.color.trim() }
      : {}),
    ...(typeof rawPrimer.notes === "string" ? { notes: rawPrimer.notes } : {}),
    ...(typeof rawPrimer.oligoId === "string" && rawPrimer.oligoId.trim()
      ? { oligoId: rawPrimer.oligoId.trim() }
      : {}),
  };
}

function validateHistoryNode(rawNode: unknown, idx: number, fallbackIso: string): CloningHistoryNode {
  if (!isPlainObject(rawNode)) {
    throw new Error(`Invalid .pvault.json: history[${idx}] must be an object`);
  }
  if (typeof rawNode.id !== "string" || !rawNode.id.trim()) {
    throw new Error(`Invalid .pvault.json: history[${idx}].id must be a non-empty string`);
  }
  if (typeof rawNode.operation !== "string" || !rawNode.operation.trim()) {
    throw new Error(`Invalid .pvault.json: history[${idx}].operation must be a string`);
  }
  if (typeof rawNode.summary !== "string") {
    throw new Error(`Invalid .pvault.json: history[${idx}].summary must be a string`);
  }
  const parentIds = Array.isArray(rawNode.parentIds)
    ? rawNode.parentIds.filter((p): p is string => typeof p === "string")
    : [];

  return {
    ...(rawNode as unknown as CloningHistoryNode),
    id: rawNode.id.trim(),
    timestamp: typeof rawNode.timestamp === "string" ? rawNode.timestamp : fallbackIso,
    parentIds,
  };
}

function validateAlignmentRecord(rawRec: unknown, idx: number, fallbackIso: string): AlignmentRecord {
  if (!isPlainObject(rawRec)) {
    throw new Error(`Invalid .pvault.json: alignments[${idx}] must be an object`);
  }
  if (typeof rawRec.id !== "string" || !rawRec.id.trim()) {
    throw new Error(`Invalid .pvault.json: alignments[${idx}].id must be a non-empty string`);
  }
  if (typeof rawRec.readName !== "string") {
    throw new Error(`Invalid .pvault.json: alignments[${idx}].readName must be a string`);
  }
  if (rawRec.strand !== 1 && rawRec.strand !== -1) {
    throw new Error(`Invalid .pvault.json: alignments[${idx}].strand must be 1 or -1`);
  }
  if (!isNonNegativeInt(rawRec.refStart) || !isNonNegativeInt(rawRec.refEnd)) {
    throw new Error(`Invalid .pvault.json: alignments[${idx}] requires non-negative integer refStart/refEnd`);
  }
  if (!Array.isArray(rawRec.variants)) {
    throw new Error(`Invalid .pvault.json: alignments[${idx}].variants must be an array`);
  }
  const variants: AlignmentVariant[] = rawRec.variants.map((v, vIdx) => {
    if (!isPlainObject(v)) {
      throw new Error(`Invalid .pvault.json: alignments[${idx}].variants[${vIdx}] must be an object`);
    }
    if (
      !isNonNegativeInt(v.refPos) ||
      !isNonNegativeInt(v.refEnd) ||
      !isNonNegativeInt(v.readPos)
    ) {
      throw new Error(
        `Invalid .pvault.json: alignments[${idx}].variants[${vIdx}] requires non-negative integer refPos/refEnd/readPos`
      );
    }
    return v as unknown as AlignmentVariant;
  });

  return {
    ...(rawRec as unknown as AlignmentRecord),
    id: rawRec.id.trim(),
    readName: rawRec.readName,
    strand: rawRec.strand,
    refStart: rawRec.refStart,
    refEnd: rawRec.refEnd,
    variants,
    passed: Boolean(rawRec.passed),
    createdAt: typeof rawRec.createdAt === "string" ? rawRec.createdAt : fallbackIso,
  };
}

/** Validate and parse a `.pvault.json` document into a canonical `Construct`. */
export function parsePvault(input: Uint8Array | ArrayBuffer | string): Construct {
  const text = toText(input);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `Invalid .pvault.json JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!isPlainObject(raw)) {
    throw new Error("Invalid .pvault.json: root must be a JSON object");
  }

  const obj = raw;
  if (obj.schemaVersion !== "1.0.0") {
    throw new Error(
      `Unsupported .pvault.json schemaVersion "${String(obj.schemaVersion)}" (expected "1.0.0")`
    );
  }
  if (typeof obj.id !== "string" || !obj.id.trim()) {
    throw new Error("Invalid .pvault.json: missing string field `id`");
  }
  if (typeof obj.name !== "string" || !obj.name.trim()) {
    throw new Error("Invalid .pvault.json: missing string field `name`");
  }
  if (typeof obj.sequence !== "string") {
    throw new Error("Invalid .pvault.json: missing string field `sequence`");
  }
  if (!VALID_TOPOLOGIES.has(obj.topology as Topology)) {
    throw new Error(
      `Invalid .pvault.json: invalid topology "${String(obj.topology)}"`
    );
  }
  if (!VALID_MOLECULE_TYPES.has(obj.moleculeType as MoleculeType)) {
    throw new Error(
      `Invalid .pvault.json: invalid moleculeType "${String(obj.moleculeType)}"`
    );
  }
  if (!Array.isArray(obj.features)) {
    throw new Error("Invalid .pvault.json: `features` must be an array");
  }
  if (!Array.isArray(obj.primers)) {
    throw new Error("Invalid .pvault.json: `primers` must be an array");
  }
  if (!Array.isArray(obj.history)) {
    throw new Error("Invalid .pvault.json: `history` must be an array");
  }
  if (!Array.isArray(obj.alignments)) {
    throw new Error("Invalid .pvault.json: `alignments` must be an array");
  }
  if (!isPlainObject(obj.metadata)) {
    throw new Error("Invalid .pvault.json: missing `metadata` object");
  }
  if (obj.crisprGuides !== undefined && !Array.isArray(obj.crisprGuides)) {
    throw new Error("Invalid .pvault.json: `crisprGuides` must be an array when present");
  }

  const topology = obj.topology as Topology;
  const moleculeType = obj.moleculeType as MoleculeType;
  const cleanSeq = obj.sequence.replace(/\s+/g, "").toUpperCase();
  const now = new Date().toISOString();

  const features = obj.features.map((f, idx) =>
    validateFeature(f, idx, cleanSeq.length, topology)
  );
  const primers = obj.primers.map((p, idx) =>
    validatePrimer(p, idx, cleanSeq.length)
  );
  const history = obj.history.map((h, idx) => validateHistoryNode(h, idx, now));
  const alignments = obj.alignments.map((a, idx) =>
    validateAlignmentRecord(a, idx, now)
  );

  const meta = obj.metadata;
  const methylation = isPlainObject(meta.methylation)
    ? {
        dam: Boolean(meta.methylation.dam),
        dcm: Boolean(meta.methylation.dcm),
        cpg: Boolean(meta.methylation.cpg),
      }
    : { dam: false, dcm: false, cpg: false };

  return {
    ...(obj as unknown as Construct),
    schemaVersion: "1.0.0",
    id: obj.id.trim(),
    name: obj.name.trim(),
    topology,
    moleculeType,
    sequence: cleanSeq,
    features,
    primers,
    history,
    alignments,
    metadata: {
      ...(meta as unknown as Construct["metadata"]),
      createdAt: typeof meta.createdAt === "string" ? meta.createdAt : now,
      updatedAt: typeof meta.updatedAt === "string" ? meta.updatedAt : now,
      methylation,
      tags: Array.isArray(meta.tags)
        ? meta.tags.filter((t): t is string => typeof t === "string")
        : [],
    },
  };
}

/** Serialize a canonical `Construct` to `.pvault.json`. */
export function writePvault(construct: Construct, pretty = true): string {
  const normalized: Construct = {
    ...construct,
    schemaVersion: "1.0.0",
    sequence: construct.sequence.toUpperCase(),
  };
  return JSON.stringify(normalized, null, pretty ? 2 : undefined) + "\n";
}
