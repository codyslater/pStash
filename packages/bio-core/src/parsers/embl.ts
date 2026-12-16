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
  resolveColor,
  toText,
} from "./utils";

/** Parse an EMBL / ENA or UniProt flat-file into a `Construct`. */
export function parseEmbl(
  input: Uint8Array | ArrayBuffer | string,
  filename?: string
): Construct {
  const text = toText(input);
  const lines = text.split(/\r?\n/);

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
    if (line.startsWith("//")) break;

    if (inSeq) {
      if (line.startsWith("     ") || /^\s+[A-Za-z]/.test(line)) {
        seqParts.push(line.replace(/[\d\s]/g, ""));
        continue;
      } else {
        inSeq = false;
      }
    }

    if (line.startsWith("ID   ")) {
      const rest = line.slice(5).trim();
      const semiParts = rest.split(";").map((p) => p.trim());
      if (semiParts[0]) {
        name = semiParts[0].split(/\s+/)[0] || name;
      }
      const lower = rest.toLowerCase();
      if (lower.includes("circular")) topology = "circular";
      else if (lower.includes("linear")) topology = "linear";

      if (lower.includes(" aa.") || lower.includes("reviewed;") || lower.includes("unreviewed;")) {
        moleculeType = "protein";
        isUniprot = true;
      } else if (lower.includes("rna")) {
        moleculeType = "RNA";
      } else if (lower.includes("dna") || lower.includes("bp")) {
        moleculeType = "dsDNA";
      }
      continue;
    }

    if (line.startsWith("AC   ")) {
      const acc = line.slice(5).trim().split(/[;\s]+/)[0];
      if (acc && !accession) accession = acc;
      continue;
    }

    if (line.startsWith("DE   ")) {
      const de = line.slice(5).trim();
      if (de.startsWith("RecName:")) isUniprot = true;
      descParts.push(de);
      continue;
    }

    if (line.startsWith("FT   ")) {
      // Convert EMBL `FT   key          loc` to GenBank-style 5-space feature line
      featureLines.push("     " + line.slice(5));
      continue;
    }

    if (line.startsWith("SQ   ")) {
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
  const description = descParts.join(" ").trim() || undefined;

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
        : "other DNA";
  const unit = construct.moleculeType === "protein" ? "AA" : "BP";
  const accession = construct.metadata.inventory?.ncbiAccession ?? idName;

  lines.push(
    `ID   ${idName}; SV 1; ${topo}; ${molClass}; SYN; UNC; ${construct.sequence.length} ${unit}.`
  );
  lines.push("XX");
  lines.push(`AC   ${accession};`);
  lines.push("XX");
  lines.push(`DE   ${construct.description ?? construct.name}`);
  lines.push("XX");
  lines.push("FH   Key             Location/Qualifiers");
  lines.push("FH");

  for (const f of construct.features) {
    const key = f.type.slice(0, 15).padEnd(16);
    const loc = formatGenBankLocation(
      f.segments,
      f.strand,
      construct.sequence.length,
      construct.topology
    );
    lines.push(`FT   ${key}${loc}`);
    const label = (f.label || f.name).replace(/"/g, '""');
    lines.push(`FT                   /label="${label}"`);
    if (f.notes) {
      lines.push(`FT                   /note="${f.notes.replace(/"/g, '""')}"`);
    }
    if (f.color) {
      lines.push(`FT                   /color="${resolveColor(f.color, f.type)}"`);
    }
    if (f.translationTable) {
      lines.push(`FT                   /transl_table=${f.translationTable}`);
    }
    if (f.qualifiers) {
      for (const [k, vals] of Object.entries(f.qualifiers)) {
        if (k === "label" || k === "note" || k === "color" || k === "transl_table") {
          continue;
        }
        for (const v of vals) {
          lines.push(`FT                   /${k}="${v.replace(/"/g, '""')}"`);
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
