/**
 * Full Read + Write EMBL / ENA flat-file (.embl, .emb, .dat) & UniProt (.uniprot, .swiss) codec.
 */

import type { Construct, MoleculeType, Topology } from "../types/construct";
import {
  formatGenBankLocation,
  parseFeatureTableLines,
} from "./genbank";
import {
  createBaseConstruct,
  detectMoleculeType,
  fileStem,
  normalizeFeatureType,
  resolveColor,
  toText,
} from "./utils";

function parseSingleEmblRecord(
  recordText: string,
  filename?: string
): Construct {
  const lines = recordText.split(/\r?\n/);

  let name = fileStem(filename) || "Untitled";
  let topology: Topology = "linear";
  let moleculeType: MoleculeType | undefined;
  let accession = "";
  const descParts: string[] = [];
  const featureLines: string[] = [];
  const seqParts: string[] = [];
  let inSeq = false;
  let isUniprot = false;

  for (const line of lines) {
    if (/^\s*\/\/\s*$/.test(line)) break;

    if (inSeq) {
      if (line.trim() === "") {
        // Ignore blank lines inside SQ block
        continue;
      }
      if (line.startsWith("     ") || /^\s+[A-Za-z]/.test(line)) {
        seqParts.push(line.replace(/[\d\s]/g, ""));
        continue;
      } else {
        inSeq = false;
      }
    }

    if (/^ID {2,3}/.test(line)) {
      const rest = line.replace(/^ID {2,3}/, "").trim();
      const semiParts = rest.split(";").map((p) => p.trim());
      if (semiParts[0]) {
        name = semiParts[0].split(/\s+/)[0] || name;
      }
      // Strip construct name (semiParts[0]) before inspecting topology / molecule type
      // so entry names like `circular_rna_test` never trigger false classification.
      // For UniProt ID lines like `ID   GFP_AEQVI   Reviewed;   238 AA.`, strip only the entry name token.
      const idMeta =
        semiParts.length >= 2 &&
        !/\b(?:reviewed|unreviewed|standard)\b/i.test(semiParts[0])
          ? semiParts.slice(1).join("; ")
          : rest.replace(/^\S+\s*;?\s*/, "");
      const lower = idMeta.toLowerCase();

      if (lower.includes("circular")) topology = "circular";
      else if (lower.includes("linear")) topology = "linear";

      if (
        /\baa\./i.test(lower) ||
        /\b\d+\s+aa\b/i.test(lower) ||
        lower.includes("reviewed;") ||
        lower.includes("unreviewed;") ||
        /\bprotein\b/i.test(lower)
      ) {
        moleculeType = "protein";
        if (lower.includes("reviewed;") || lower.includes("unreviewed;")) {
          isUniprot = true;
        }
      } else if (/\bss-?dna\b/i.test(lower)) {
        moleculeType = "ssDNA";
      } else if (/\b(?:[a-z]{1,4}-?)?rna\b/i.test(lower)) {
        moleculeType = "RNA";
      } else if (/\b(?:ds-?)?dna\b|\bbp\b/i.test(lower)) {
        moleculeType = "dsDNA";
      }
      continue;
    }

    if (/^AC {2,3}/.test(line)) {
      const acc = line.replace(/^AC {2,3}/, "").trim().split(/[;\s]+/)[0];
      if (acc && !accession) accession = acc;
      continue;
    }

    if (/^DE {2,3}/.test(line)) {
      const de = line.replace(/^DE {2,3}/, "").trim();
      if (de.startsWith("RecName:")) isUniprot = true;
      descParts.push(de);
      continue;
    }

    if (/^FT {2,3}/.test(line)) {
      // Convert EMBL `FT   key          loc` (2- or 3-space) to GenBank-style 5-space feature line
      const body = line.startsWith("FT   ") ? line.slice(5) : line.slice(4);
      featureLines.push("     " + body);
      continue;
    }

    if (/^SQ(?: {2,3}|$)/.test(line)) {
      if (/\bAA\b/.test(line)) {
        moleculeType = "protein";
        isUniprot = true;
      }
      inSeq = true;
      continue;
    }
  }

  const sequence = seqParts.join("").toUpperCase();
  if (!sequence && featureLines.length === 0) {
    throw new Error("No valid EMBL/UniProt record found");
  }

  const resolvedMol = moleculeType ?? detectMoleculeType(sequence);
  const description = descParts.join("\n").trim() || undefined;

  const construct = createBaseConstruct({
    name,
    description,
    sequence,
    topology,
    moleculeType: resolvedMol,
    sourceFormat: isUniprot ? "uniprot" : "genbank",
    tags: isUniprot ? ["uniprot"] : ["embl"],
  });

  if (accession) {
    construct.metadata.inventory = {
      ...(construct.metadata.inventory ?? {}),
      ncbiAccession: accession,
    };
  }

  construct.features = parseFeatureTableLines(featureLines, sequence.length);
  return construct;
}

/** Parse a single- or multi-record EMBL / ENA or UniProt flat-file into `Construct[]`. */
export function parseEmblMulti(
  input: Uint8Array | ArrayBuffer | string,
  filename?: string
): Construct[] {
  const text = toText(input);
  const rawRecords = text
    .split(/^\s*\/\/\s*$/m)
    .map((r) => r.trim())
    .filter(
      (r) =>
        r.length > 0 &&
        (/^ID {2,3}/m.test(r) || /^SQ(?: {2,3}|$)/m.test(r) || /^FT {2,3}/m.test(r))
    );

  if (rawRecords.length === 0) {
    return [parseSingleEmblRecord(text, filename)];
  }
  return rawRecords.map((rec) => parseSingleEmblRecord(rec, filename));
}

/** Parse an EMBL / ENA or UniProt flat-file into a single `Construct`. */
export function parseEmbl(
  input: Uint8Array | ArrayBuffer | string,
  filename?: string
): Construct {
  const constructs = parseEmblMulti(input, filename);
  if (constructs.length === 0) {
    throw new Error("No valid EMBL/UniProt record found");
  }
  return constructs[0];
}

function formatEmblQualifier(
  key: string,
  value: string,
  unquoted = false
): string[] {
  const prefix = "FT                   ";
  const normalized = value.replace(/\r\n?/g, "\n");
  if (unquoted) {
    return [`${prefix}/${key}=${normalized.replace(/\n+/g, " ").trim()}`];
  }
  const escaped = normalized.replace(/"/g, '""');
  const parts = escaped.split("\n");
  if (parts.length === 1) {
    return [`${prefix}/${key}="${parts[0]}"`];
  }
  const out: string[] = [];
  out.push(`${prefix}/${key}="${parts[0]}`);
  for (let i = 1; i < parts.length - 1; i++) {
    out.push(`${prefix}${parts[i]}`);
  }
  out.push(`${prefix}${parts[parts.length - 1]}"`);
  return out;
}

/** Serialize a canonical `Construct` into an EMBL / ENA flat file. */
export function writeEmbl(construct: Construct): string {
  const lines: string[] = [];
  const idName = construct.name.replace(/[^A-Za-z0-9_.-]/g, "_") || "Construct";
  const topo = construct.topology;
  const molClass =
    construct.moleculeType === "protein"
      ? "protein"
      : construct.moleculeType === "RNA"
        ? "other RNA"
        : construct.moleculeType === "ssDNA"
          ? "ss-DNA"
          : "other DNA";
  const unit = construct.moleculeType === "protein" ? "AA" : "BP";
  const accession = construct.metadata.inventory?.ncbiAccession ?? idName;

  lines.push(
    `ID   ${idName}; SV 1; ${topo}; ${molClass}; SYN; UNC; ${construct.sequence.length} ${unit}.`
  );
  lines.push("XX");
  lines.push(`AC   ${accession};`);
  lines.push("XX");
  const descText = (construct.description ?? construct.name).replace(/\r\n?/g, "\n");
  for (const deLine of descText.split("\n")) {
    lines.push(`DE   ${deLine}`);
  }
  lines.push("XX");
  lines.push("FH   Key             Location/Qualifiers");
  lines.push("FH");

  for (const f of construct.features) {
    const origKey = f.qualifiers?._gb_key?.[0];
    const keyStr =
      origKey && normalizeFeatureType(origKey) === f.type ? origKey : f.type;
    const key = keyStr.length >= 16 ? `${keyStr} ` : keyStr.padEnd(16);
    const loc = formatGenBankLocation(
      f.segments,
      f.strand,
      construct.sequence.length,
      construct.topology
    );
    lines.push(`FT   ${key}${loc}`);
    lines.push(...formatEmblQualifier("label", f.label || f.name));
    if (f.notes) {
      lines.push(...formatEmblQualifier("note", f.notes));
    }
    if (f.color) {
      lines.push(...formatEmblQualifier("color", resolveColor(f.color, f.type)));
    }
    if (f.translationTable) {
      lines.push(
        ...formatEmblQualifier("transl_table", String(f.translationTable), true)
      );
    }
    if (f.qualifiers) {
      for (const [k, vals] of Object.entries(f.qualifiers)) {
        if (
          k === "_gb_key" ||
          k === "label" ||
          k === "note" ||
          k === "color" ||
          k === "transl_table"
        ) {
          continue;
        }
        for (const v of vals) {
          lines.push(...formatEmblQualifier(k, v));
        }
      }
    }
  }

  lines.push("XX");
  const seqLower = construct.sequence.toLowerCase();
  let a = 0;
  let c = 0;
  let g = 0;
  let t = 0;
  let other = 0;
  for (let i = 0; i < seqLower.length; i++) {
    const ch = seqLower[i];
    if (ch === "a") a++;
    else if (ch === "c") c++;
    else if (ch === "g") g++;
    else if (ch === "t" || ch === "u") t++;
    else other++;
  }
  lines.push(
    `SQ   Sequence ${seqLower.length} ${unit}; ${a} A; ${c} C; ${g} G; ${t} T; ${other} other;`
  );

  for (let i = 0; i < seqLower.length; i += 60) {
    const row = seqLower.slice(i, i + 60);
    const chunks: string[] = [];
    for (let j = 0; j < row.length; j += 10) {
      chunks.push(row.slice(j, j + 10));
    }
    const padded = chunks.join(" ").padEnd(65);
    const endPos = Math.min(i + 60, seqLower.length);
    lines.push(`     ${padded} ${String(endPos).padStart(9)}`);
  }
  lines.push("//");

  return lines.join("\n") + "\n";
}

/** Serialize multiple canonical `Construct` objects into a multi-record EMBL / ENA flat file. */
export function writeEmblMulti(constructs: Construct[]): string {
  return constructs.map((c) => writeEmbl(c)).join("");
}
