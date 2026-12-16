/**
 * Full Read + Write GenBank (.gb, .gbk, .genbank, .gp) & ApE (.ape) codec.
 *
 * Supports:
 * - Circular & linear LOCUS parsing (modern NCBI, SnapGene, Benchling, ApE, Vector NTI)
 * - Complex locations: `complement(join(...))` origin-wrapping segments, `order(...)`, fuzzy bounds
 * - Multi-line quoted & unquoted qualifiers
 * - `/ApEinfo_fwdcolor` & `/ApEinfo_revcolor` including Tcl/Tk named colors -> `#RRGGBB`
 * - Benchling & Vector NTI (`VNTNAME|`) comment metadata extraction
 */

import type {
  Construct,
  Feature,
  FeatureSegment,
  MoleculeType,
  Strand,
  Topology,
} from "../types/construct";
import {
  createBaseConstruct,
  defaultFeatureColor,
  detectMoleculeType,
  fileStem,
  makeSlugId,
  normalizeFeatureType,
  resolveColor,
  toText,
} from "./utils";

export interface GenBankWriteOptions {
  /** Include `/ApEinfo_fwdcolor` and `/ApEinfo_revcolor` qualifiers (default: true). */
  apeColors?: boolean;
}

// ============================================================================
// GenBank / EMBL Location Expression Parser (shared with embl.ts!)
// ============================================================================

export interface ParsedLocation {
  segments: FeatureSegment[];
  strand: Strand;
}

/**
 * Parse a GenBank/EMBL location string (e.g. `complement(join(2500..2686,1..120))`)
 * into 0-indexed half-open `FeatureSegment[]` and `Strand`.
 */
export function parseGenBankLocation(
  locationRaw: string,
  seqLen = 0
): ParsedLocation {
  const loc = locationRaw.replace(/\s+/g, "");
  let strand: Strand = 1;
  const segments: FeatureSegment[] = [];

  function parseExpr(expr: string, currentStrand: 1 | -1): void {
    if (expr.startsWith("complement(") && expr.endsWith(")")) {
      const inner = expr.slice("complement(".length, -1);
      strand = currentStrand === 1 ? -1 : 1;
      parseExpr(inner, currentStrand === 1 ? -1 : 1);
      return;
    }
    if (
      (expr.startsWith("join(") || expr.startsWith("order(")) &&
      expr.endsWith(")")
    ) {
      const openIdx = expr.indexOf("(");
      const inner = expr.slice(openIdx + 1, -1);
      const parts = splitTopLevelCommas(inner);
      const beforeLen = segments.length;
      const allPartsIndividuallyComplemented =
        currentStrand === 1 &&
        parts.length > 1 &&
        parts.every(
          (p) => p.startsWith("complement(") && p.endsWith(")")
        );
      for (const part of parts) {
        parseExpr(part, currentStrand);
      }
      // INSDC/NCBI `join(complement(high),complement(low))` lists exons in 5'->3'
      // transcriptional order (descending forward coordinates). Reverse collected
      // segments so internal `segments` always follow forward-strand ascending order,
      // matching `extractFeatureSequence`'s `RC(concat)` invariant.
      if (allPartsIndividuallyComplemented && segments.length - beforeLen > 1) {
        const reversed = segments.slice(beforeLen).reverse();
        segments.splice(beforeLen, reversed.length, ...reversed);
      }
      return;
    }

    // Strip accession prefix if remote location (e.g. J00194.1:100..202)
    const clean = expr.includes(":") ? expr.slice(expr.lastIndexOf(":") + 1) : expr;

    // Range: <100..>200 or 100..200
    const rangeMatch = /^[<>]?(\d+)\.\.[<>]?(\d+)$/.exec(clean);
    if (rangeMatch) {
      const s1 = parseInt(rangeMatch[1], 10);
      const e1 = parseInt(rangeMatch[2], 10);
      const start = Math.max(0, s1 - 1);
      const end = seqLen > 0 ? Math.min(e1, seqLen) : e1;
      segments.push({ start, end });
      return;
    }

    // Between bases: 42^43
    const caretMatch = /^(\d+)\^(\d+)$/.exec(clean);
    if (caretMatch) {
      const pos = Math.max(0, parseInt(caretMatch[1], 10));
      segments.push({ start: pos, end: pos });
      return;
    }

    // Single base: 42
    const singleMatch = /^[<>]?(\d+)$/.exec(clean);
    if (singleMatch) {
      const p1 = parseInt(singleMatch[1], 10);
      segments.push({ start: Math.max(0, p1 - 1), end: p1 });
    }
  }

  parseExpr(loc, 1);

  return {
    segments: segments.length > 0 ? segments : [{ start: 0, end: 0 }],
    strand,
  };
}

function splitTopLevelCommas(str: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(str.slice(start));
  return parts.filter((p) => p.length > 0);
}

/** Format 0-indexed half-open segments + strand into a GenBank/EMBL location string. */
export function formatGenBankLocation(
  segments: FeatureSegment[],
  strand: Strand,
  seqLen = 0,
  topology: Topology = "linear"
): string {
  const validSegs = segments.length > 0 ? segments : [{ start: 0, end: 0 }];
  const formattedSegs: string[] = [];

  for (const seg of validSegs) {
    if (seg.start > seg.end) {
      // Explicit circular origin-wrapping segment (e.g. { start: 25, end: 5 } on circular seqLen=30)
      if (topology === "circular" && seqLen > 0) {
        const start1 = seg.start + 1;
        if (start1 <= seqLen) {
          formattedSegs.push(start1 === seqLen ? `${seqLen}` : `${start1}..${seqLen}`);
        }
        if (seg.end > 0) {
          formattedSegs.push(seg.end === 1 ? "1" : `1..${seg.end}`);
        }
      } else {
        formattedSegs.push(`${seg.start + 1}..${seg.end}`);
      }
      continue;
    }

    if (seg.start === seg.end) {
      // Caret inter-base site: { start: p, end: p } represents `p^p+1` (between 1-based p and p+1)
      const p = seg.start;
      if (p > 0) {
        if (topology === "circular" && seqLen > 0 && p >= seqLen) {
          formattedSegs.push(`${seqLen}^1`);
        } else {
          formattedSegs.push(`${p}^${p + 1}`);
        }
      } else if (topology === "circular" && seqLen > 0) {
        formattedSegs.push(`${seqLen}^1`);
      } else {
        formattedSegs.push("1^2");
      }
      continue;
    }

    const start1 = seg.start + 1;
    const end1 = seg.end;
    if (start1 === end1) {
      formattedSegs.push(`${start1}`);
    } else {
      formattedSegs.push(`${start1}..${end1}`);
    }
  }

  const base =
    formattedSegs.length === 1
      ? formattedSegs[0]
      : `join(${formattedSegs.join(",")})`;

  return strand === -1 ? `complement(${base})` : base;
}

// ============================================================================
// GenBank Feature Table Parser
// ============================================================================

export function parseFeatureTableLines(
  featureLines: string[],
  seqLen: number
): Feature[] {
  const features: Feature[] = [];
  let currentKey = "";
  let currentLoc = "";
  let rawQualLines: string[] = [];

  const flushFeature = () => {
    if (!currentKey) return;
    const qualifiers: Record<string, string[]> = {};

    // Reassemble qualifiers (each starts with `/`)
    let qKey = "";
    let qVal = "";
    let qHasExplicitValue = false;
    let inQuotes = false;

    const flushQual = () => {
      if (!qKey) return;
      let val = qVal.trim();
      if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
        val = val.slice(1, -1).replace(/""/g, '"');
      }
      if (!qualifiers[qKey]) qualifiers[qKey] = [];
      qualifiers[qKey].push(qHasExplicitValue ? val : "true");
      qKey = "";
      qVal = "";
      qHasExplicitValue = false;
      inQuotes = false;
    };

    for (const line of rawQualLines) {
      const trimmed = line.trim();
      if (!inQuotes && trimmed.startsWith("/")) {
        flushQual();
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx === -1) {
          qKey = trimmed.slice(1).trim();
          qVal = "true";
          qHasExplicitValue = false;
        } else {
          qKey = trimmed.slice(1, eqIdx).trim();
          qVal = trimmed.slice(eqIdx + 1);
          qHasExplicitValue = true;
          if (qVal.startsWith('"')) {
            // Count unescaped quotes
            const withoutEscaped = qVal.slice(1).replace(/""/g, "");
            inQuotes = !withoutEscaped.includes('"');
          }
        }
      } else if (qKey) {
        // Continuation line: join with space for text, or no space for translation
        const sep = qKey === "translation" ? "" : " ";
        qVal += sep + trimmed;
        if (inQuotes) {
          const withoutEscaped = trimmed.replace(/""/g, "");
          if (withoutEscaped.includes('"')) {
            inQuotes = false;
          }
        }
      }
    }
    flushQual();

    const parsedLoc = parseGenBankLocation(currentLoc, seqLen);
    const type = normalizeFeatureType(currentKey);

    const name =
      qualifiers.label?.[0] ||
      qualifiers.ApEinfo_label?.[0] ||
      qualifiers.gene?.[0] ||
      qualifiers.product?.[0] ||
      qualifiers.standard_name?.[0] ||
      qualifiers.note?.[0]?.slice(0, 48) ||
      currentKey;

    const label = qualifiers.label?.[0] || qualifiers.ApEinfo_label?.[0];
    const nonEmptyNotes = qualifiers.note?.filter((n) => n.length > 0);
    const notes = nonEmptyNotes && nonEmptyNotes.length > 0 ? nonEmptyNotes.join("\n") : undefined;
    const translTable = qualifiers.transl_table?.[0]
      ? parseInt(qualifiers.transl_table[0], 10)
      : undefined;

    // Color priority: ApEinfo_fwdcolor / ApEinfo_revcolor (matching strand) -> /color -> /vntifkey -> semantic default
    const rawColor =
      parsedLoc.strand === -1
        ? qualifiers.ApEinfo_revcolor?.[0] ??
          qualifiers.ApEinfo_fwdcolor?.[0] ??
          qualifiers.color?.[0]
        : qualifiers.ApEinfo_fwdcolor?.[0] ??
          qualifiers.ApEinfo_revcolor?.[0] ??
          qualifiers.color?.[0];

    const color = rawColor
      ? resolveColor(rawColor, type)
      : defaultFeatureColor(type);

    features.push({
      id: makeSlugId("gb-feat", name, features.length),
      name,
      type,
      segments: parsedLoc.segments,
      strand: parsedLoc.strand,
      color,
      ...(notes ? { notes } : {}),
      ...(label && label !== name ? { label } : {}),
      ...(translTable && !Number.isNaN(translTable) ? { translationTable: translTable } : {}),
      ...(Object.keys(qualifiers).length > 0 ? { qualifiers } : {}),
    });

    currentKey = "";
    currentLoc = "";
    rawQualLines = [];
  };

  for (const line of featureLines) {
    // New feature header: 5 spaces + key (cols 5..20) + location (col 21+)
    const featHeaderMatch = /^ {5}(\S+)\s+(.+)$/.exec(line);
    if (featHeaderMatch && !featHeaderMatch[1].startsWith("/")) {
      flushFeature();
      currentKey = featHeaderMatch[1];
      currentLoc = featHeaderMatch[2].trim();
      continue;
    }

    // Continuation of location or qualifier (typically 21 spaces, tolerant of 6+ spaces)
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (rawQualLines.length === 0 && !trimmed.startsWith("/")) {
      currentLoc += trimmed;
    } else {
      rawQualLines.push(trimmed);
    }
  }
  flushFeature();

  return features;
}

// ============================================================================
// Single & Multi-Record GenBank / ApE Parser
// ============================================================================

function parseSingleGenBankRecord(
  recordText: string,
  filename?: string
): Construct {
  const lines = recordText.split(/\r?\n/);
  let name = fileStem(filename) || "Untitled";
  let topology: Topology = "linear";
  let moleculeType: MoleculeType | undefined;
  let description = "";
  let accession = "";
  const comments: string[] = [];
  const featureLines: string[] = [];
  const seqParts: string[] = [];
  const tags: string[] = [];

  let section: "header" | "definition" | "comment" | "features" | "origin" =
    "header";

  for (const line of lines) {
    if (line.startsWith("//")) break;

    if (line.startsWith("LOCUS")) {
      section = "header";
      const tokens = line.trim().split(/\s+/);
      if (tokens[1] && tokens[1] !== "Exported") {
        name = tokens[1];
      }
      // Strip `LOCUS <name>` before inspecting length units, molecule type, and topology
      // so locus names like `AA`, `RNA`, or `circular_test` never trigger false classification.
      const locusRest = line.replace(/^LOCUS\s+\S+/i, "");
      const lowerRest = locusRest.toLowerCase();
      if (lowerRest.includes("circular")) {
        topology = "circular";
      } else if (lowerRest.includes("linear")) {
        topology = "linear";
      }
      if (/\b\d+\s+aa\b/i.test(locusRest) || /\bprotein\b|\bprt\b/i.test(lowerRest)) {
        moleculeType = "protein";
      } else if (/\bss-dna\b/i.test(lowerRest)) {
        moleculeType = "ssDNA";
      } else if (/\brna\b|\bmrna\b/i.test(lowerRest)) {
        moleculeType = "RNA";
      } else if (/\bds-dna\b|\bdna\b/i.test(lowerRest)) {
        moleculeType = "dsDNA";
      }
      continue;
    }

    if (line.startsWith("DEFINITION")) {
      section = "definition";
      description = line.slice(10).trim();
      continue;
    }

    if (line.startsWith("ACCESSION")) {
      section = "header";
      accession = line.slice(9).trim().split(/\s+/)[0] ?? "";
      continue;
    }

    if (line.startsWith("COMMENT")) {
      section = "comment";
      comments.push(line.slice(7).trim());
      continue;
    }

    if (line.startsWith("FEATURES")) {
      section = "features";
      continue;
    }

    if (line.startsWith("ORIGIN")) {
      section = "origin";
      continue;
    }

    if (
      /^[A-Z]{2,}\s/.test(line) &&
      !line.startsWith(" ")
    ) {
      section = "header";
      continue;
    }

    if (section === "definition" && line.startsWith(" ")) {
      description += " " + line.trim();
    } else if (section === "comment" && line.startsWith(" ")) {
      comments.push(line.trim());
    } else if (section === "features") {
      featureLines.push(line);
    } else if (section === "origin") {
      seqParts.push(line.replace(/[\d\s]/g, ""));
    }
  }

  const sequence = seqParts.join("").toUpperCase();
  const resolvedMolecule = moleculeType ?? detectMoleculeType(sequence);

  // Extract Vector NTI VNTNAME| or Benchling metadata from comments
  const commentBlock = comments.join("\n");
  const vntName = /VNTNAME\|([^|\r\n]+)/.exec(commentBlock);
  if (vntName && vntName[1].trim()) {
    name = vntName[1].trim();
  }
  const benchlingId = /\b(seq_[A-Za-z0-9]+)\b/.exec(commentBlock);
  if (benchlingId) {
    tags.push(`benchling:${benchlingId[1]}`);
  }
  if (recordText.includes("/ApEinfo_")) {
    tags.push("ape");
  }

  const cleanDesc =
    description && description !== "." ? description.replace(/\.$/, "") : undefined;

  const construct = createBaseConstruct({
    name,
    description: cleanDesc,
    sequence,
    topology,
    moleculeType: resolvedMolecule,
    sourceFormat: "genbank",
    tags,
  });

  if (accession && accession !== "." && accession !== name) {
    construct.metadata.inventory = {
      ...(construct.metadata.inventory ?? {}),
      ncbiAccession: accession,
    };
  }

  construct.features = parseFeatureTableLines(featureLines, sequence.length);
  return construct;
}

/** Parse a GenBank or ApE text/buffer into a single `Construct`. */
export function parseGenBank(
  input: Uint8Array | ArrayBuffer | string,
  filename?: string
): Construct {
  const constructs = parseGenBankMulti(input, filename);
  if (constructs.length === 0) {
    throw new Error("No valid GenBank record found");
  }
  return constructs[0];
}

/** Parse a single- or multi-record GenBank / ApE file into `Construct[]`. */
export function parseGenBankMulti(
  input: Uint8Array | ArrayBuffer | string,
  filename?: string
): Construct[] {
  const text = toText(input);
  const rawRecords = text
    .split(/^\/\/\s*$/m)
    .map((r) => r.trim())
    .filter((r) => r.length > 0 && /^LOCUS\s+/m.test(r));

  if (rawRecords.length === 0 && /^LOCUS\s+/m.test(text)) {
    return [parseSingleGenBankRecord(text, filename)];
  }
  return rawRecords.map((rec) => parseSingleGenBankRecord(rec, filename));
}

// ============================================================================
// GenBank / ApE Writer
// ============================================================================

function formatGenBankDate(iso?: string): string {
  const months = [
    "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
    "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
  ];
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return "01-JAN-2026";
  const day = String(d.getUTCDate()).padStart(2, "0");
  const mon = months[d.getUTCMonth()];
  const yr = d.getUTCFullYear();
  return `${day}-${mon}-${yr}`;
}

function wrapGenBankQualifier(key: string, value: string): string[] {
  const escaped = value.replace(/"/g, '""');
  const full =
    key === "transl_table" && /^\d+$/.test(value)
      ? `/${key}=${value}`
      : `/${key}="${escaped}"`;
  const maxWidth = 58; // 80 - 21 spaces indent
  const out: string[] = [];
  const indent = " ".repeat(21);

  if (key === "translation") {
    // Translation qualifiers are rejoined without spaces on parse, so fixed-width wrapping is lossless
    let remaining = full;
    while (remaining.length > maxWidth) {
      out.push(indent + remaining.slice(0, maxWidth));
      remaining = remaining.slice(maxWidth);
    }
    if (remaining.length > 0) {
      out.push(indent + remaining);
    }
    return out;
  }

  // Wrap text qualifiers cleanly on word (space) boundaries so re-parsing (which rejoins
  // continuation lines with a single space) never injects spaces inside words or tokens.
  let remaining = full;
  let isFirstLine = true;
  const minPrefixSplit = key.length + 3; // after `/key="`
  while (remaining.length > maxWidth) {
    const searchStart = isFirstLine ? minPrefixSplit : 1;
    let splitIdx = remaining.lastIndexOf(" ", maxWidth);
    if (splitIdx < searchStart) {
      // No space within maxWidth: look for the next space after maxWidth so unbreakable tokens stay intact
      const nextSpace = remaining.indexOf(" ", Math.max(maxWidth, searchStart));
      if (nextSpace === -1) {
        break;
      }
      splitIdx = nextSpace;
    }
    out.push(indent + remaining.slice(0, splitIdx));
    remaining = remaining.slice(splitIdx + 1);
    isFirstLine = false;
  }
  if (remaining.length > 0) {
    out.push(indent + remaining);
  }
  return out;
}

/**
 * Serialize a canonical `Construct` to a standards-compliant GenBank / ApE flat file.
 */
export function writeGenBank(
  construct: Construct,
  options: GenBankWriteOptions = {}
): string {
  const includeApeColors = options.apeColors ?? true;
  const lines: string[] = [];

  const locusName = construct.name
    .replace(/\s+/g, "_")
    .replace(/[^A-Za-z0-9_.-]/g, "")
    .slice(0, 24) || "Construct";
  const unit = construct.moleculeType === "protein" ? "aa" : "bp";
  const molStr =
    construct.moleculeType === "protein"
      ? "PRT"
      : construct.moleculeType === "RNA"
        ? "RNA"
        : construct.moleculeType === "ssDNA"
          ? "ss-DNA"
          : "ds-DNA";
  const topoStr = construct.topology === "circular" ? "circular" : "linear";
  const dateStr = formatGenBankDate(construct.metadata.updatedAt);

  lines.push(
    `LOCUS       ${locusName.padEnd(16)} ${String(construct.sequence.length).padStart(11)} ${unit}    ${molStr.padEnd(7)} ${topoStr.padEnd(8)} SYN ${dateStr}`
  );
  lines.push(
    `DEFINITION  ${construct.description ? `${construct.description}.` : "."}`
  );
  lines.push(
    `ACCESSION   ${construct.metadata.inventory?.ncbiAccession ?? locusName}`
  );
  lines.push(
    `VERSION     ${construct.metadata.inventory?.ncbiAccession ?? locusName}`
  );
  lines.push("KEYWORDS    .");
  lines.push("SOURCE      synthetic construct");
  lines.push("  ORGANISM  synthetic construct");
  lines.push("            .");
  lines.push("FEATURES             Location/Qualifiers");

  for (const f of construct.features) {
    const key = f.type.slice(0, 15).padEnd(16);
    const loc = formatGenBankLocation(
      f.segments,
      f.strand,
      construct.sequence.length,
      construct.topology
    );
    lines.push(`     ${key}${loc}`);

    const emitted = new Set<string>();
    const labelValue = f.label || f.name;
    lines.push(...wrapGenBankQualifier("label", labelValue));
    emitted.add("label");

    if (f.notes) {
      lines.push(...wrapGenBankQualifier("note", f.notes));
      emitted.add("note");
    }
    if (f.translationTable) {
      lines.push(
        ...wrapGenBankQualifier("transl_table", String(f.translationTable))
      );
      emitted.add("transl_table");
    }

    if (includeApeColors && f.color) {
      const hex = resolveColor(f.color, f.type);
      lines.push(...wrapGenBankQualifier("ApEinfo_fwdcolor", hex));
      lines.push(...wrapGenBankQualifier("ApEinfo_revcolor", hex));
      emitted.add("ApEinfo_fwdcolor");
      emitted.add("ApEinfo_revcolor");
    }

    if (f.qualifiers) {
      for (const [k, vals] of Object.entries(f.qualifiers)) {
        if (emitted.has(k)) continue;
        for (const v of vals) {
          lines.push(...wrapGenBankQualifier(k, v));
        }
      }
    }
  }

  lines.push("ORIGIN");
  const seqLower = construct.sequence.toLowerCase();
  for (let i = 0; i < seqLower.length; i += 60) {
    const idxStr = String(i + 1).padStart(9);
    const chunks: string[] = [];
    for (let j = i; j < Math.min(i + 60, seqLower.length); j += 10) {
      chunks.push(seqLower.slice(j, j + 10));
    }
    lines.push(`${idxStr} ${chunks.join(" ")}`);
  }
  lines.push("//");

  return lines.join("\n") + "\n";
}
