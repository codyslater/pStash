/**
 * Full Read + Write FASTA / Multi-FASTA (.fa, .fasta, .fna, .faa, .fas) codec.
 * Automatically detects DNA / RNA / protein alphabet per record.
 */

import type { Construct } from "../types/construct";
import {
  createBaseConstruct,
  detectMoleculeType,
  fileExtension,
  fileStem,
  toText,
} from "./utils";

/** Parse a single- or multi-record FASTA file into `Construct[]`. */
export function parseFasta(
  input: Uint8Array | ArrayBuffer | string,
  filename?: string
): Construct[] {
  const text = toText(input);
  const lines = text.split(/\r\n|\n|\r/);
  const constructs: Construct[] = [];

  let currentName = "";
  let currentDesc: string | undefined;
  let seqParts: string[] = [];

  const ext = fileExtension(filename);

  const flush = () => {
    const sequence = seqParts.join("").replace(/[^A-Za-z*]/g, "").toUpperCase();
    if (!currentName && !sequence) return;
    const name = currentName || fileStem(filename) || `Sequence_${constructs.length + 1}`;
    const mol = ext === ".faa" ? "protein" : detectMoleculeType(sequence);
    constructs.push(
      createBaseConstruct({
        name,
        description: currentDesc,
        sequence,
        topology: "linear",
        moleculeType: mol,
        sourceFormat: "fasta",
      })
    );
    currentName = "";
    currentDesc = undefined;
    seqParts = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";")) continue;

    if (line.startsWith(">")) {
      flush();
      const header = line.slice(1).trim();
      const spaceIdx = header.search(/\s/);
      if (spaceIdx === -1) {
        currentName = header || fileStem(filename) || "Untitled";
        currentDesc = undefined;
      } else {
        currentName = header.slice(0, spaceIdx);
        const rest = header.slice(spaceIdx + 1).trim();
        currentDesc = rest || undefined;
      }
    } else {
      seqParts.push(line);
    }
  }
  flush();

  if (constructs.length === 0) {
    throw new Error("No valid FASTA records found");
  }
  return constructs;
}

/** Serialize one or more `Construct` objects to standard wrapped FASTA text. */
export function writeFasta(
  constructs: Construct | Construct[],
  lineWidth = 80
): string {
  const list = Array.isArray(constructs) ? constructs : [constructs];
  const blocks: string[] = [];

  for (const c of list) {
    const safeName = c.name.replace(/[\r\n]+/g, " ").trim() || "Construct";
    const safeDesc = c.description?.replace(/[\r\n]+/g, " ").trim();
    const header = safeDesc ? `>${safeName} ${safeDesc}` : `>${safeName}`;
    const lines = [header];
    const seq = c.sequence.toUpperCase();
    for (let i = 0; i < seq.length; i += lineWidth) {
      lines.push(seq.slice(i, i + lineWidth));
    }
    blocks.push(lines.join("\n"));
  }

  return blocks.join("\n") + "\n";
}
