/**
 * Full Read + Write CrackGene native `.cgene.json` codec with schema validation.
 */

import type { Construct, MoleculeType, Topology } from "../types/construct";
import { toText } from "./utils";

const VALID_TOPOLOGIES = new Set<Topology>(["circular", "linear"]);
const VALID_MOLECULE_TYPES = new Set<MoleculeType>([
  "dsDNA",
  "ssDNA",
  "RNA",
  "protein",
]);

/** Validate and parse a `.cgene.json` document into a canonical `Construct`. */
export function parseCgene(input: Uint8Array | ArrayBuffer | string): Construct {
  const text = toText(input);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `Invalid .cgene.json JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid .cgene.json: root must be a JSON object");
  }

  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== "1.0.0") {
    throw new Error(
      `Unsupported .cgene.json schemaVersion "${String(obj.schemaVersion)}" (expected "1.0.0")`
    );
  }
  if (typeof obj.id !== "string" || !obj.id.trim()) {
    throw new Error("Invalid .cgene.json: missing string field `id`");
  }
  if (typeof obj.name !== "string" || !obj.name.trim()) {
    throw new Error("Invalid .cgene.json: missing string field `name`");
  }
  if (typeof obj.sequence !== "string") {
    throw new Error("Invalid .cgene.json: missing string field `sequence`");
  }
  if (!VALID_TOPOLOGIES.has(obj.topology as Topology)) {
    throw new Error(
      `Invalid .cgene.json: invalid topology "${String(obj.topology)}"`
    );
  }
  if (!VALID_MOLECULE_TYPES.has(obj.moleculeType as MoleculeType)) {
    throw new Error(
      `Invalid .cgene.json: invalid moleculeType "${String(obj.moleculeType)}"`
    );
  }
  if (!Array.isArray(obj.features)) {
    throw new Error("Invalid .cgene.json: `features` must be an array");
  }
  if (!Array.isArray(obj.primers)) {
    throw new Error("Invalid .cgene.json: `primers` must be an array");
  }
  if (!Array.isArray(obj.history)) {
    throw new Error("Invalid .cgene.json: `history` must be an array");
  }
  if (!Array.isArray(obj.alignments)) {
    throw new Error("Invalid .cgene.json: `alignments` must be an array");
  }
  if (!obj.metadata || typeof obj.metadata !== "object") {
    throw new Error("Invalid .cgene.json: missing `metadata` object");
  }

  const meta = obj.metadata as Record<string, unknown>;
  const now = new Date().toISOString();
  const methylation =
    meta.methylation && typeof meta.methylation === "object"
      ? {
          dam: Boolean((meta.methylation as Record<string, unknown>).dam),
          dcm: Boolean((meta.methylation as Record<string, unknown>).dcm),
          cpg: Boolean((meta.methylation as Record<string, unknown>).cpg),
        }
      : { dam: false, dcm: false, cpg: false };

  return {
    ...(obj as unknown as Construct),
    schemaVersion: "1.0.0",
    sequence: obj.sequence.replace(/\s+/g, "").toUpperCase(),
    metadata: {
      ...(meta as unknown as Construct["metadata"]),
      createdAt: typeof meta.createdAt === "string" ? meta.createdAt : now,
      updatedAt: typeof meta.updatedAt === "string" ? meta.updatedAt : now,
      methylation,
      tags: Array.isArray(meta.tags) ? (meta.tags as string[]) : [],
    },
  };
}

/** Serialize a canonical `Construct` to `.cgene.json`. */
export function writeCgene(construct: Construct, pretty = true): string {
  const normalized: Construct = {
    ...construct,
    schemaVersion: "1.0.0",
    sequence: construct.sequence.toUpperCase(),
  };
  return JSON.stringify(normalized, null, pretty ? 2 : undefined) + "\n";
}
