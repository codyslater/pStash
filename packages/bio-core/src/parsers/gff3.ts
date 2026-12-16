/**
 * Full Read + Write GFF3 (.gff, .gff3) annotations + embedded `##FASTA` section codec.
 */

import type { Construct, Feature, Strand } from "../types/construct";
import { parseFasta, writeFasta } from "./fasta";
import {
  createBaseConstruct,
  defaultFeatureColor,
  fileStem,
  makeSlugId,
  normalizeFeatureType,
  resolveColor,
  toText,
} from "./utils";

export interface Gff3ParseResult {
  constructs: Construct[];
  annotationsBySeqId: Record<string, Feature[]>;
}

export interface Gff3WriteOptions {
  /** Include embedded `##FASTA` sequence section (default: true). */
  includeFasta?: boolean;
}

function decodeGffAttr(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

function encodeGffAttr(val: string): string {
  return val
    .replace(/%/g, "%25")
    .replace(/;/g, "%3B")
    .replace(/=/g, "%3D")
    .replace(/&/g, "%26")
    .replace(/,/g, "%2C")
    .replace(/\t/g, "%09")
    .replace(/\r/g, "%0D")
    .replace(/\n/g, "%0A");
}

/**
 * Parse a GFF3 file (with optional `##FASTA` embedded sequences) into constructs & feature map.
 */
export function parseGff3(
  input: Uint8Array | ArrayBuffer | string,
  filename?: string
): Gff3ParseResult {
  const text = toText(input);
  const fastaMarker = /^##FASTA\s*$/m.exec(text);
  const gffBody = fastaMarker ? text.slice(0, fastaMarker.index) : text;
  const fastaBody = fastaMarker
    ? text.slice(fastaMarker.index + fastaMarker[0].length).trim()
    : "";

  const annotationsBySeqId: Record<string, Feature[]> = {};
  const regionMeta: Record<string, { start: number; end: number; circular?: boolean }> = {};

  const lines = gffBody.split(/\r?\n/);
  let featureCounter = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("##sequence-region")) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        regionMeta[parts[1]] = {
          ...(regionMeta[parts[1]] ?? {}),
          start: parseInt(parts[2], 10) || 1,
          end: parseInt(parts[3], 10) || 0,
        };
      }
      continue;
    }
    if (line.startsWith("#")) continue;

    const cols = line.split("\t");
    if (cols.length < 8) continue;

    const [seqId, , rawType, startStr, endStr, , strandStr, , attrStr = ""] = cols;
    const start1 = parseInt(startStr, 10);
    const end1 = parseInt(endStr, 10);
    if (Number.isNaN(start1) || Number.isNaN(end1)) continue;

    const attrs: Record<string, string[]> = {};
    for (const pair of attrStr.split(";")) {
      const trimmed = pair.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const k = trimmed.slice(0, eq).trim();
      const rawVals = trimmed.slice(eq + 1).split(",");
      attrs[k] = rawVals.map((v) => decodeGffAttr(v.trim()));
    }

    if (attrs.Is_circular?.[0]?.toLowerCase() === "true") {
      regionMeta[seqId] = {
        ...(regionMeta[seqId] ?? { start: 1, end: end1 }),
        circular: true,
      };
      if (rawType.toLowerCase() === "region") continue;
    }

    const type = normalizeFeatureType(rawType);
    const strand: Strand = strandStr === "+" ? 1 : strandStr === "-" ? -1 : 0;
    const name = attrs.Name?.[0] ?? attrs.ID?.[0] ?? rawType;
    const color = attrs.color?.[0]
      ? resolveColor(attrs.color[0], type)
      : defaultFeatureColor(type);
    const notes = attrs.Note?.join("\n");

    const feature: Feature = {
      id: attrs.ID?.[0] ?? makeSlugId("gff", name, featureCounter++),
      name,
      type,
      segments: [{ start: Math.max(0, start1 - 1), end: Math.max(start1, end1) }],
      strand,
      color,
      ...(notes ? { notes } : {}),
      qualifiers: attrs,
    };

    if (!annotationsBySeqId[seqId]) {
      annotationsBySeqId[seqId] = [];
    }
    // Merge multi-segment features sharing identical ID (e.g., exons/origin-wrapping parts)
    const existing = attrs.ID?.[0]
      ? annotationsBySeqId[seqId].find((f) => f.id === attrs.ID[0])
      : undefined;
    if (existing) {
      existing.segments.push(...feature.segments);
    } else {
      annotationsBySeqId[seqId].push(feature);
    }
  }

  let constructs: Construct[] = [];
  if (fastaBody) {
    constructs = parseFasta(fastaBody, filename).map((c) => {
      const feats = annotationsBySeqId[c.name] ?? [];
      const meta = regionMeta[c.name];
      return {
        ...c,
        topology: meta?.circular ? "circular" : c.topology,
        features: feats,
        metadata: {
          ...c.metadata,
          sourceFormat: "gff3",
        },
      };
    });
  } else {
    // Annotation-only GFF3: emit constructs per seqId with empty sequence
    const seqIds = Object.keys(annotationsBySeqId);
    if (seqIds.length === 0) {
      const fallback = createBaseConstruct({
        name: fileStem(filename),
        sequence: "",
        sourceFormat: "gff3",
      });
      constructs = [fallback];
    } else {
      constructs = seqIds.map((seqId) => {
        const meta = regionMeta[seqId];
        const c = createBaseConstruct({
          name: seqId,
          sequence: "",
          topology: meta?.circular ? "circular" : "linear",
          sourceFormat: "gff3",
        });
        c.features = annotationsBySeqId[seqId];
        return c;
      });
    }
  }

  return { constructs, annotationsBySeqId };
}

/** Serialize a canonical `Construct` to GFF3 format (with optional embedded `##FASTA`). */
export function writeGff3(
  construct: Construct,
  options: Gff3WriteOptions = {}
): string {
  const includeFasta = options.includeFasta ?? true;
  const seqId = construct.name.replace(/\s+/g, "_") || "construct";
  const lines: string[] = [
    "##gff-version 3",
    `##sequence-region ${seqId} 1 ${Math.max(1, construct.sequence.length)}`,
  ];

  if (construct.topology === "circular" && construct.sequence.length > 0) {
    lines.push(
      [
        seqId,
        "CrackGene",
        "region",
        "1",
        String(construct.sequence.length),
        ".",
        "+",
        ".",
        `ID=${encodeGffAttr(seqId)};Name=${encodeGffAttr(construct.name)};Is_circular=true`,
      ].join("\t")
    );
  }

  for (const f of construct.features) {
    const strand = f.strand === 1 ? "+" : f.strand === -1 ? "-" : ".";
    const phase = f.type === "CDS" ? "0" : ".";
    const attrs: string[] = [
      `ID=${encodeGffAttr(f.id)}`,
      `Name=${encodeGffAttr(f.name)}`,
      `color=${encodeGffAttr(resolveColor(f.color, f.type))}`,
    ];
    if (f.notes) {
      attrs.push(`Note=${encodeGffAttr(f.notes)}`);
    }
    const attrJoined = attrs.join(";");

    for (const seg of f.segments) {
      const start1 = seg.start + 1;
      const end1 = Math.max(start1, seg.end);
      lines.push(
        [
          seqId,
          "CrackGene",
          f.type,
          String(start1),
          String(end1),
          ".",
          strand,
          phase,
          attrJoined,
        ].join("\t")
      );
    }
  }

  if (includeFasta && construct.sequence.length > 0) {
    lines.push("##FASTA");
    lines.push(writeFasta({ ...construct, name: seqId }).trimEnd());
  }

  return lines.join("\n") + "\n";
}
