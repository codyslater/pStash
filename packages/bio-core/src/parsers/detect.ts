/**
 * Magic-byte, text-header, and extension format sniffer for pStash.
 * Recognizes all Tier 1 (R/W), Tier 2 (Full Read), and Tier 3 (Proprietary/Guided) formats.
 */

import { decodeLatin1, fileExtension, toText, toUint8Array } from "./utils";
import { gunzip, isZipBytes, readZipEntries } from "./zip";

export type DetectedFormatId =
  // Tier 1 (Full Read + Write)
  | "pstash"
  | "snapgene-dna"
  | "snapgene-rna"
  | "snapgene-prot"
  | "snapgene-ftrs"
  | "genbank"
  | "ape"
  | "fasta"
  | "embl"
  | "gff3"
  | "csv-oligos"
  | "csv-features"
  | "csv-collection"
  // Tier 2 (Full Read / Import)
  | "ab1"
  | "scf"
  | "ztr"
  | "fastq"
  | "fastq-gz"
  | "xdna"
  | "geneious"
  | "vector-nti"
  | "sbol"
  | "uniprot"
  | "gcg"
  | "clustal"
  | "raw-text"
  | "benchling-zip"
  | "zip-bundle"
  // Tier 3 (Opaque Proprietary with Guided Export)
  | "unsupported-proprietary"
  | "unknown";

export type FormatTier = 1 | 2 | 3;

export interface DetectedFormatInfo {
  format: DetectedFormatId;
  tier: FormatTier;
  mimeType: string;
  extension?: string;
  software?: string;
  guidance?: string;
}

interface ProprietaryHint {
  software: string;
  guidance: string;
}

const PROPRIETARY_HINTS: Record<string, ProprietaryHint> = {
  ".clc": {
    software: "QIAGEN CLC Workbench",
    guidance:
      "In CLC Workbench, select your sequence(s) and choose File → Export → GenBank (.gb) or FASTA (.fasta), then drag the exported file into pStash.",
  },
  ".sbd": {
    software: "DNASTAR Lasergene SeqBuilder",
    guidance:
      "In SeqBuilder Pro, choose File → Export Sequence → GenBank (.gb) or SnapGene (.dna), then drag the exported file into pStash.",
  },
  ".cx5": {
    software: "Clone Manager",
    guidance:
      "In Clone Manager, choose File → Save As / Export → GenBank (.gb), then drag the exported file into pStash.",
  },
  ".cm5": {
    software: "Clone Manager",
    guidance:
      "In Clone Manager, choose File → Save As / Export → GenBank (.gb), then drag the exported file into pStash.",
  },
  ".mv": {
    software: "MacVector",
    guidance:
      "In MacVector, choose File → Export → GenBank (.gb) or FASTA (.fasta), then drag the exported file into pStash.",
  },
  ".mvn": {
    software: "MacVector",
    guidance:
      "In MacVector, choose File → Export → GenBank (.gb) or FASTA (.fasta), then drag the exported file into pStash.",
  },
  ".cow": {
    software: "SerialCloner / Legacy Binary",
    guidance:
      "Export your construct as GenBank (.gb) or DNA Strider (.xdna), then drag the exported file into pStash.",
  },
  ".alf": {
    software: "Pharmacia ALF Chromatogram",
    guidance:
      "Convert the chromatogram to ABIF (.ab1) or Staden SCF (.scf) and drag into pStash.",
  },
};

function matchesBytes(bytes: Uint8Array, offset: number, sig: number[]): boolean {
  if (bytes.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (bytes[offset + i] !== sig[i]) return false;
  }
  return true;
}

/** Check if bytes start with the 19-byte SnapGene binary cookie (`0x09 00 00 00 0E "SnapGene"`). */
export function isSnapGeneBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 19) return false;
  return (
    bytes[0] === 0x09 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x00 &&
    bytes[4] === 0x0e &&
    decodeLatin1(bytes, 5, 13) === "SnapGene"
  );
}

function sniffSnapGeneSubtype(
  bytes: Uint8Array,
  ext: string
): DetectedFormatId {
  if (ext === ".ftrs") return "snapgene-ftrs";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seqType = view.getUint16(13, false);

  // Also scan first few packet headers to disambiguate RNA (0x20) / Protein (0x15)
  let pos = 19;
  let sawProteinPacket = false;
  let sawRnaPacket = false;
  let sawDnaPacket = false;
  let scanned = 0;
  while (pos + 5 <= bytes.length && scanned < 16) {
    const pType = bytes[pos];
    const pLen = view.getUint32(pos + 1, false);
    if (pType === 0x15) sawProteinPacket = true;
    else if (pType === 0x20) sawRnaPacket = true;
    else if (pType === 0x00 || pType === 0x01) sawDnaPacket = true;
    pos += 5 + pLen;
    scanned++;
  }

  if (sawProteinPacket || seqType === 2 || ext === ".prot") {
    return "snapgene-prot";
  }
  if (sawRnaPacket || seqType === 3 || ext === ".rna") {
    return "snapgene-rna";
  }
  if (sawDnaPacket || seqType === 1) {
    return "snapgene-dna";
  }
  return "snapgene-dna";
}

function isXdnaBinary(bytes: Uint8Array): boolean {
  if (bytes.length < 112) return false;
  const version = bytes[0];
  const seqType = bytes[1];
  const topology = bytes[2];
  if (version !== 0 || seqType < 1 || seqType > 4 || topology > 1) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seqLen = view.getUint32(28, false);
  const comLen = view.getUint32(96, false);
  if (seqLen === 0 || seqLen > 100_000_000) return false;
  if (112 + seqLen + comLen > bytes.length) return false;
  // Verify the first few sequence characters look like printable ASCII letters
  const sampleEnd = Math.min(112 + seqLen, 112 + 32);
  let alpha = 0;
  for (let i = 112; i < sampleEnd; i++) {
    const ch = bytes[i];
    if ((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 42) {
      alpha++;
    }
  }
  return alpha > 0 && alpha / (sampleEnd - 112) >= 0.8;
}

function sniffZipSubtype(bytes: Uint8Array, ext: string): DetectedFormatInfo {
  try {
    const entries = readZipEntries(bytes);
    const filePaths = entries
      .filter((e) => !e.isDirectory)
      .map((e) => e.path.toLowerCase());

    const hasGeneiousEntry = filePaths.some((p) => p.endsWith(".geneious"));
    if (ext === ".geneious" || hasGeneiousEntry) {
      return {
        format: "geneious",
        tier: 2,
        mimeType: "application/x-geneious",
        extension: ".geneious",
        software: "Geneious Prime",
      };
    }

    // Check XML entries for <geneiousDocument> or <charSequence>
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      if (entry.path.toLowerCase().endsWith(".xml") || entry.path.toLowerCase().endsWith(".geneious")) {
        const preview = decodeLatin1(entry.data, 0, 512);
        if (preview.includes("<geneiousDocument") || preview.includes("<charSequence")) {
          return {
            format: "geneious",
            tier: 2,
            mimeType: "application/x-geneious",
            extension: ".geneious",
            software: "Geneious Prime",
          };
        }
      }
    }

    const hasGb = filePaths.some((p) => p.endsWith(".gb") || p.endsWith(".gbk"));
    const hasCsvOrHtml = filePaths.some(
      (p) => p.endsWith(".csv") || p.endsWith(".html") || p.endsWith(".htm")
    );
    if (hasGb && hasCsvOrHtml) {
      return {
        format: "benchling-zip",
        tier: 2,
        mimeType: "application/zip",
        extension: ".zip",
        software: "Benchling",
      };
    }

    return {
      format: "zip-bundle",
      tier: 2,
      mimeType: "application/zip",
      extension: ext || ".zip",
    };
  } catch {
    if (ext === ".geneious") {
      return {
        format: "geneious",
        tier: 2,
        mimeType: "application/x-geneious",
        extension: ".geneious",
        software: "Geneious Prime",
      };
    }
    return {
      format: "zip-bundle",
      tier: 2,
      mimeType: "application/zip",
      extension: ext || ".zip",
    };
  }
}

function sniffCsvSubtype(text: string): DetectedFormatId | null {
  const firstLine = text.split(/\r\n|\n|\r/, 1)[0]?.trim() ?? "";
  if (!firstLine) return null;
  const delim = firstLine.includes("\t") ? "\t" : firstLine.includes(",") ? "," : null;
  if (!delim) return null;
  const cols = firstLine
    .split(delim)
    .map((c) => c.trim().replace(/^"|"$/g, "").toLowerCase());
  if (cols.length < 2) return null;

  const hasName = cols.some((c) => /^(name|primer|oligo|feature|construct|id|label)$/.test(c));
  const hasSeq = cols.some((c) =>
    /^(sequence|bases|oligo sequence|primer sequence|pattern|dna sequence)$/.test(c)
  );
  if (!hasName && !hasSeq) return null;

  if (
    cols.some((c) => /^(pattern|match type|feature type)$/.test(c)) ||
    (cols.includes("type") && cols.some((c) => c === "pattern" || c === "sequence") && cols.includes("color"))
  ) {
    return "csv-features";
  }
  if (
    cols.some((c) => /^(tm|melting temp|binding region|5' extension|primer|oligo)$/.test(c)) ||
    cols.includes("bases")
  ) {
    return "csv-oligos";
  }
  if (cols.some((c) => /^(backbone|resistance|strain|topology|circular)$/.test(c))) {
    return "csv-collection";
  }
  if (hasName && hasSeq) {
    return "csv-oligos";
  }
  return null;
}

function isFastqText(text: string): boolean {
  const lines = text.split(/\r\n|\n|\r/);
  let idx = 0;
  while (idx < lines.length && lines[idx].trim() === "") idx++;
  if (idx >= lines.length || !lines[idx].startsWith("@")) return false;

  let checkedRecords = 0;
  while (idx < lines.length && checkedRecords < 32) {
    while (idx < lines.length && lines[idx].trim() === "") idx++;
    if (idx >= lines.length) break;
    const header = lines[idx].trim();
    if (!header.startsWith("@") || header.length < 2) return false;
    idx++;

    // Scan past 0 or more wrapped sequence lines until '+' separator
    let seqLen = 0;
    while (idx < lines.length && idx < 2048) {
      const rawLine = lines[idx];
      if (rawLine.startsWith("+")) {
        break;
      }
      if (!rawLine.trim()) {
        idx++;
        continue;
      }
      if (/\s/.test(rawLine) || !/^[A-Za-z.\-*]+$/.test(rawLine)) {
        return false;
      }
      seqLen += rawLine.length;
      idx++;
    }
    if (idx >= lines.length || !lines[idx].startsWith("+")) {
      return false;
    }
    idx++; // skip '+'

    // Read quality lines matching sequence length (reject ASCII < 33 or > 126 including space/tab/DEL)
    let qualLen = 0;
    while (idx < lines.length && qualLen < seqLen) {
      const qLine = lines[idx];
      idx++;
      if (qLine === "") continue;
      for (let k = 0; k < qLine.length; k++) {
        const code = qLine.charCodeAt(k);
        if (code < 33 || code > 126) return false;
      }
      qualLen += qLine.length;
    }
    if (qualLen !== seqLen) return false;
    checkedRecords++;
    if (seqLen > 0) return true;
  }
  return checkedRecords > 0;
}

function isPureIupacText(text: string): boolean {
  const stripped = text.replace(/[\s0-9\r\n]/g, "");
  if (stripped.length < 4) return false;
  // Valid IUPAC nucleotides + standard 20 amino acids + B/Z/J/X + stop `*`
  if (!/^[ACGTURYSWKMBDHVNacgturyswkmbdhvnEFILPQZJXefilpqzjx*]+$/.test(stripped)) {
    return false;
  }

  // Pure canonical DNA/RNA (A/C/G/T/U/N only)
  const isPureCoreNuc = /^[ACGTUNacgtun]+$/.test(stripped);
  const lines = text
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (isPureCoreNuc) {
    // Guard against rare Title-Case English phrases that happen to use only A/C/G/T/U/N (e.g. "A cat")
    const alphaTokens = text
      .trim()
      .split(/\s+/)
      .filter((t) => /[A-Za-z]/.test(t));
    if (
      alphaTokens.length >= 2 &&
      /^[A-Z][a-z]*$/.test(alphaTokens[0]) &&
      alphaTokens.some((t) => /^[a-z]+$/.test(t))
    ) {
      return false;
    }
    return true;
  }

  // Non-pure-ACGTUN (degenerate DNA or protein, including `X` and `*`):
  // Reject English prose by inspecting line tokenization and casing.
  const hasUpper = /[A-Z]/.test(stripped);
  const hasLower = /[a-z]/.test(stripped);
  const upperStripped = stripped.toUpperCase();
  let coreNucCount = 0;
  for (let i = 0; i < upperStripped.length; i++) {
    const c = upperStripped[i];
    if (c === "A" || c === "C" || c === "G" || c === "T" || c === "U" || c === "N") {
      coreNucCount++;
    }
  }
  const coreNucRatio = coreNucCount / upperStripped.length;

  // Reject mixed-case prose unless overwhelmingly DNA/RNA (e.g. annotated lowercase/uppercase DNA)
  if (hasUpper && hasLower && coreNucRatio < 0.75) {
    return false;
  }

  for (const line of lines) {
    const alphaTokens = line
      .split(/\s+/)
      .filter((t) => /[A-Za-z*]/.test(t));
    if (alphaTokens.length >= 2) {
      // Allow uniform-width sequence blocks (e.g., 10-mer blocks `MVSKGEELFT GVVPILVELD`)
      // but reject varying-length space-separated words (e.g., "Please read this file").
      const firstLen = alphaTokens[0].length;
      if (firstLen < 5) return false;
      for (let i = 1; i < alphaTokens.length; i++) {
        const isLast = i === alphaTokens.length - 1;
        if (isLast ? alphaTokens[i].length > firstLen : alphaTokens[i].length !== firstLen) {
          return false;
        }
      }
    }
  }

  // Single-word lowercase strings that aren't predominantly ACGTUN (e.g. "readme", "license") are likely prose
  if (hasLower && !hasUpper && coreNucRatio < 0.75 && stripped.length < 20) {
    return false;
  }

  // Very short all-caps words like "README" or "LICENSE" (no `*` and low ACGTUN ratio) are likely prose
  if (!stripped.includes("*") && coreNucRatio < 0.75 && stripped.length < 10) {
    return false;
  }

  return true;
}

/**
 * Sniff format by binary magic bytes first, then text headers, then extension fallback.
 */
export function detectFormat(
  input: Uint8Array | ArrayBuffer | string,
  filename?: string
): DetectedFormatInfo {
  return detectFormatInternal(input, filename, true);
}

function detectFormatInternal(
  input: Uint8Array | ArrayBuffer | string,
  filename: string | undefined,
  allowGzipUnwrap: boolean
): DetectedFormatInfo {
  const ext = fileExtension(filename);
  const bytes = toUint8Array(input);

  // 1. Binary magic bytes first (never trust extension alone)
  if (isSnapGeneBytes(bytes)) {
    const sub = sniffSnapGeneSubtype(bytes, ext);
    return {
      format: sub,
      tier: 1,
      mimeType: "application/x-snapgene",
      extension:
        sub === "snapgene-ftrs"
          ? ".ftrs"
          : sub === "snapgene-rna"
            ? ".rna"
            : sub === "snapgene-prot"
              ? ".prot"
              : ".dna",
      software: "SnapGene",
    };
  }

  // ABIF (.ab1/.abi/.fsa)
  if (matchesBytes(bytes, 0, [0x41, 0x42, 0x49, 0x46])) {
    return {
      format: "ab1",
      tier: 2,
      mimeType: "application/x-abif",
      extension: ext || ".ab1",
      software: "Applied Biosystems ABIF",
    };
  }

  // Staden SCF (.scf)
  if (matchesBytes(bytes, 0, [0x2e, 0x73, 0x63, 0x66])) {
    return {
      format: "scf",
      tier: 2,
      mimeType: "application/x-scf",
      extension: ".scf",
      software: "Staden SCF",
    };
  }

  // Staden ZTR (.ztr)
  if (matchesBytes(bytes, 0, [0xae, 0x5a, 0x54, 0x52, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return {
      format: "ztr",
      tier: 2,
      mimeType: "application/x-ztr",
      extension: ".ztr",
      software: "Staden ZTR",
    };
  }

  // ZIP (.geneious, Benchling .zip, or generic ZIP bundle)
  if (isZipBytes(bytes)) {
    return sniffZipSubtype(bytes, ext);
  }

  // Gzip / BGZF (.fastq.gz, .fq.gz, .gb.gz, .gb.bgz, .fasta.gz, .pro.gz, .embl.gz, .gff3.gz, etc.)
  if (allowGzipUnwrap && matchesBytes(bytes, 0, [0x1f, 0x8b])) {
    const lowerFile = (filename?.split(/[\\/]/).pop() ?? "").toLowerCase();
    if (ext === ".bam" || lowerFile.endsWith(".bam")) {
      return {
        format: "unsupported-proprietary",
        tier: 3,
        mimeType: "application/octet-stream",
        extension: ".bam",
        software: "BAM Binary Alignment",
        guidance:
          "Convert BAM to SAM or FASTQ using `samtools fastq` or `samtools view` before importing.",
      };
    }
    try {
      const decompressed = gunzip(bytes);
      if (matchesBytes(decompressed, 0, [0x42, 0x41, 0x4d, 0x01])) {
        return {
          format: "unsupported-proprietary",
          tier: 3,
          mimeType: "application/octet-stream",
          extension: ".bam",
          software: "BAM Binary Alignment",
          guidance:
            "Convert BAM to SAM or FASTQ using `samtools fastq` or `samtools view` before importing.",
        };
      }
      const innerFilename = filename
        ? filename.replace(/\.(?:gz|bgz|bgzf)$/i, "")
        : undefined;
      const inner = detectFormatInternal(decompressed, innerFilename, false);
      if (inner.format === "fastq") {
        return {
          format: "fastq-gz",
          tier: 2,
          mimeType: "application/gzip",
          extension: ext || ".fastq.gz",
        };
      }
      return inner;
    } catch {
      return {
        format: "unknown",
        tier: 3,
        mimeType: "application/gzip",
        extension: ext || ".gz",
      };
    }
  }

  // DNA Strider / SerialCloner (.xdna)
  if (isXdnaBinary(bytes)) {
    return {
      format: "xdna",
      tier: 2,
      mimeType: "application/x-xdna",
      extension: ".xdna",
      software: "DNA Strider / SerialCloner",
    };
  }

  // Check Tier 3 opaque proprietary binaries early if content contains non-text binary bytes
  if (ext && PROPRIETARY_HINTS[ext]) {
    const hint = PROPRIETARY_HINTS[ext];
    return {
      format: "unsupported-proprietary",
      tier: 3,
      mimeType: "application/octet-stream",
      extension: ext,
      software: hint.software,
      guidance: hint.guidance,
    };
  }

  // 2. Text header inspection (normalize CR/CRLF -> LF so classic Mac `\r` works with multiline regexes)
  const text = (typeof input === "string" ? input : toText(bytes))
    .replace(/\r\n|\r/g, "\n")
    .trimStart();
  if (!text) {
    return { format: "unknown", tier: 3, mimeType: "application/octet-stream", extension: ext || undefined };
  }

  // pStash native JSON (.pstash.json)
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "schemaVersion" in parsed &&
        typeof parsed.sequence === "string"
      ) {
        return {
          format: "pstash",
          tier: 1,
          mimeType: "application/json",
          extension: ".pstash.json",
          software: "pStash",
        };
      }
    } catch {
      // Not valid JSON; continue sniffing
    }
  }

  // GenBank / ApE / Vector NTI (.gb, .gbk, .ape, .ma4, .pa4)
  if (/^LOCUS\s+/m.test(text.slice(0, 2048))) {
    if (text.includes("/ApEinfo_") || ext === ".ape") {
      return {
        format: "ape",
        tier: 1,
        mimeType: "text/plain",
        extension: ".ape",
        software: "ApE",
      };
    }
    if (
      text.includes("VNTNAME|") ||
      text.includes("Vector NTI") ||
      ext === ".ma4" ||
      ext === ".pa4"
    ) {
      return {
        format: "vector-nti",
        tier: 2,
        mimeType: "text/plain",
        extension: ext || ".ma4",
        software: "Vector NTI",
      };
    }
    return {
      format: "genbank",
      tier: 1,
      mimeType: "text/plain",
      extension: ext || ".gb",
    };
  }

  // Standalone Vector NTI VNTNAME| text record
  if (text.includes("VNTNAME|") || ext === ".ma4" || ext === ".pa4") {
    return {
      format: "vector-nti",
      tier: 2,
      mimeType: "text/plain",
      extension: ext || ".ma4",
      software: "Vector NTI",
    };
  }

  // EMBL / UniProt
  if (/^ID\s{2,}/m.test(text.slice(0, 512)) && (/^SQ(?:\s{2,}|\s*$)/m.test(text) || /^FT\s{2,}/m.test(text))) {
    if (
      /^DE\s+RecName:/m.test(text) ||
      /^SQ\s+SEQUENCE\s+\d+\s+AA/m.test(text) ||
      ext === ".uniprot" ||
      ext === ".swiss"
    ) {
      return {
        format: "uniprot",
        tier: 2,
        mimeType: "text/plain",
        extension: ext || ".uniprot",
        software: "UniProt",
      };
    }
    return {
      format: "embl",
      tier: 1,
      mimeType: "text/plain",
      extension: ext || ".embl",
    };
  }

  // GFF3
  if (/^##gff-version\s+3/im.test(text) || ext === ".gff3" || ext === ".gff") {
    return {
      format: "gff3",
      tier: 1,
      mimeType: "text/tab-separated-values",
      extension: ext || ".gff3",
    };
  }

  // SBOL 2 / SBOL 3 XML
  if (
    (text.startsWith("<?xml") || text.startsWith("<rdf:RDF") || text.includes("<sbol:")) &&
    (text.includes("sbols.org") || text.includes("<sbol:Sequence") || text.includes("<sbol:Component"))
  ) {
    return {
      format: "sbol",
      tier: 2,
      mimeType: "application/rdf+xml",
      extension: ext || ".sbol",
      software: "SBOL",
    };
  }

  // Clustal alignment (.aln, .clustal)
  if (/^CLUSTAL\b/i.test(text) || ext === ".aln" || ext === ".clustal") {
    return {
      format: "clustal",
      tier: 2,
      mimeType: "text/plain",
      extension: ext || ".aln",
      software: "Clustal",
    };
  }

  // GCG Wisconsin format (.gcg)
  if (/Length:\s*\d+[\s\S]{0,120}Check:\s*\d+\s*\.\./m.test(text.slice(0, 4096)) || ext === ".gcg") {
    return {
      format: "gcg",
      tier: 2,
      mimeType: "text/plain",
      extension: ".gcg",
      software: "GCG Wisconsin",
    };
  }

  // FASTA (including leading `;`-commented FASTA)
  const firstNonCommentLine = text
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith(";"));
  if (firstNonCommentLine?.startsWith(">")) {
    return {
      format: "fasta",
      tier: 1,
      mimeType: "text/plain",
      extension: ext || ".fasta",
    };
  }

  // FASTQ (single-line or multi-line wrapped sequence scanning past sequence lines for '+')
  if (isFastqText(text)) {
    return {
      format: "fastq",
      tier: 2,
      mimeType: "text/plain",
      extension: ext || ".fastq",
    };
  }

  // CSV/TSV oligo, feature, or collection tables
  if (ext === ".csv" || ext === ".tsv" || text.includes(",") || text.includes("\t")) {
    const csvType = sniffCsvSubtype(text);
    if (csvType) {
      return {
        format: csvType,
        tier: 1,
        mimeType: ext === ".tsv" ? "text/tab-separated-values" : "text/csv",
        extension: ext || ".csv",
      };
    }
  }

  // Raw plain-text IUPAC sequence
  if (isPureIupacText(text)) {
    return {
      format: "raw-text",
      tier: 2,
      mimeType: "text/plain",
      extension: ext || ".txt",
    };
  }

  return {
    format: "unknown",
    tier: 3,
    mimeType: "application/octet-stream",
    extension: ext || undefined,
  };
}
