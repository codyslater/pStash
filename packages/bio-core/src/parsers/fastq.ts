/**
 * Full Read (+ Write) FASTQ (.fastq, .fq, .fastq.gz, .fq.gz) codec.
 * Supports Sanger / ONT / Plasmidsaurus Phred+33 and legacy Illumina Phred+64 detection.
 */

import type { FastqRead } from "../types/alignment";
import { toText, toUint8Array } from "./utils";
import { gunzip } from "./zip";

export interface FastqParseOptions {
  /** Force ASCII quality offset (33 or 64). Defaults to auto-detection (33 default). */
  phredOffset?: 33 | 64;
}

function decodeQualities(qualStr: string, offset: 33 | 64): number[] {
  const out = new Array<number>(qualStr.length);
  for (let i = 0; i < qualStr.length; i++) {
    out[i] = Math.max(0, qualStr.charCodeAt(i) - offset);
  }
  return out;
}

function detectPhredOffset(rawQuals: string[]): 33 | 64 {
  let minCode = 255;
  let maxCode = 0;
  for (const q of rawQuals) {
    for (let i = 0; i < q.length; i++) {
      const code = q.charCodeAt(i);
      if (code < minCode) minCode = code;
      if (code > maxCode) maxCode = code;
    }
  }
  // Modern Sanger / ONT / PacBio HiFi / Plasmidsaurus Phred+33 uses ASCII 33..126 (Q0..Q93,
  // including high-Q HiFi reads with Q31..Q93 = ASCII 64..126 `'@'`..`'~'`).
  // Legacy Illumina 1.3-1.7 Phred+64 strictly uses ASCII 64..104 (Q0..Q40, `'@'`..`'h'`)
  // and never emits high Phred+33 markers above 104 (e.g. `'~'` = 126).
  if (minCode >= 64 && maxCode > 93 && maxCode <= 104) {
    return 64;
  }
  return 33;
}

/**
 * Parse a FASTQ text, raw buffer, or gzipped `.fastq.gz` buffer into `FastqRead[]`.
 */
export function parseFastq(
  input: Uint8Array | ArrayBuffer | string,
  options: FastqParseOptions = {}
): FastqRead[] {
  let text: string;
  if (typeof input === "string") {
    text = input;
  } else {
    const bytes = toUint8Array(input);
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      text = toText(gunzip(bytes));
    } else {
      text = toText(bytes);
    }
  }

  const lines = text.split(/\r\n|\n|\r/);
  const rawRecords: Array<{
    id: string;
    description?: string;
    sequence: string;
    qualityString: string;
  }> = [];

  let i = 0;
  while (i < lines.length) {
    // Skip empty lines
    while (i < lines.length && lines[i].trim() === "") i++;
    if (i >= lines.length) break;

    const headerLine = lines[i].trim();
    if (!headerLine.startsWith("@")) {
      throw new Error(
        `Invalid FASTQ record at line ${i + 1}: expected '@' header`
      );
    }
    const headerContent = headerLine.slice(1).trim();
    const spaceIdx = headerContent.search(/\s/);
    const id = spaceIdx === -1 ? headerContent : headerContent.slice(0, spaceIdx);
    const description =
      spaceIdx === -1 ? undefined : headerContent.slice(spaceIdx + 1).trim() || undefined;
    i++;

    // Read sequence lines until '+' separator
    let seq = "";
    while (i < lines.length && !lines[i].startsWith("+")) {
      const seqLine = lines[i];
      if (/\s/.test(seqLine)) {
        throw new Error(
          `Invalid FASTQ record "${id}": whitespace inside sequence line ${i + 1}`
        );
      }
      seq += seqLine;
      i++;
    }
    if (i >= lines.length || !lines[i].startsWith("+")) {
      throw new Error(`Invalid FASTQ record "${id}": missing '+' separator`);
    }
    i++; // skip '+' line

    // Read quality lines matching sequence length (preserve spaces/tabs to reject invalid Phred chars)
    let qual = "";
    while (i < lines.length && qual.length < seq.length) {
      const qLine = lines[i];
      i++;
      if (qLine === "") continue;
      qual += qLine;
    }

    const sequence = seq.toUpperCase();
    const qualityString = qual;
    if (qualityString.length !== sequence.length) {
      throw new Error(
        `FASTQ record "${id}" sequence length (${sequence.length}) != quality length (${qualityString.length})`
      );
    }
    for (let k = 0; k < qualityString.length; k++) {
      const code = qualityString.charCodeAt(k);
      if (code < 33 || code > 126) {
        throw new Error(
          `Invalid FASTQ quality character (ASCII ${code}) in record "${id}"`
        );
      }
    }

    rawRecords.push({
      id: id || `read_${rawRecords.length + 1}`,
      ...(description ? { description } : {}),
      sequence,
      qualityString,
    });
  }

  if (rawRecords.length === 0) {
    throw new Error("No valid FASTQ records found");
  }

  const offset =
    options.phredOffset ??
    detectPhredOffset(rawRecords.map((r) => r.qualityString));

  return rawRecords.map((r) => {
    const qualities = decodeQualities(r.qualityString, offset);
    // Normalize stored qualityString to Phred+33 per FastqRead contract
    const normalizedQualStr =
      offset === 33
        ? r.qualityString
        : qualities.map((q) => String.fromCharCode(Math.min(126, q + 33))).join("");
    return {
      id: r.id,
      ...(r.description ? { description: r.description } : {}),
      sequence: r.sequence,
      qualityString: normalizedQualStr,
      qualities,
    };
  });
}

/** Serialize `FastqRead[]` into Phred+33 FASTQ text. */
export function writeFastq(reads: FastqRead[]): string {
  const lines: string[] = [];
  for (const r of reads) {
    const header = r.description ? `@${r.id} ${r.description}` : `@${r.id}`;
    const qStr =
      r.qualities && r.qualities.length === r.sequence.length
        ? r.qualities
            .map((q) => String.fromCharCode(Math.min(126, Math.max(33, Math.round(q) + 33))))
            .join("")
        : r.qualityString;
    lines.push(header, r.sequence.toUpperCase(), "+", qStr);
  }
  return lines.join("\n") + "\n";
}
