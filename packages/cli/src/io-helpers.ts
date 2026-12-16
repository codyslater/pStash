/**
 * Shared CLI file I/O helpers for loading constructs, sequencing reads,
 * parsing part coordinate specs (`file.gb[:start-end][:rc]`), and writing
 * exported sequence/SVG/CSV/protocol files.
 */

import fs from "node:fs";
import path from "node:path";
import {
  type Ab1TraceData,
  type CloningPart,
  type Construct,
  type ExportFormat,
  type NanoporeReadInput,
  STARTER_PLASMIDS,
  exportCircularMapSvg,
  exportLinearMapSvg,
  parseConstruct,
  parseFasta,
  parseFastq,
  parseTrace,
  serializeConstruct,
  writeCgene,
} from "@crackgene/bio-core";

export type CliOutputFormat = ExportFormat | "svg";

export function loadConstructFromArg(fileOrStarter: string): {
  construct: Construct;
  filePath?: string;
} {
  const resolved = path.resolve(fileOrStarter);
  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    const bytes = new Uint8Array(fs.readFileSync(resolved));
    return {
      construct: parseConstruct(bytes, path.basename(resolved)),
      filePath: resolved,
    };
  }

  // Convenience fallback: allow referencing bundled starter plasmids by name/id (e.g. "pUC19", "pET28a-eGFP")
  const lower = fileOrStarter.trim().toLowerCase();
  const starter = STARTER_PLASMIDS.find(
    (s) => s.id.toLowerCase() === lower || s.name.toLowerCase() === lower,
  );
  if (starter) {
    return { construct: structuredClone(starter) };
  }

  throw new Error(`Construct file not found: "${fileOrStarter}"`);
}

export function normalizeCliFormat(raw?: string, outputPath?: string): CliOutputFormat {
  const fmt = raw?.toLowerCase().trim();
  if (fmt) {
    switch (fmt) {
      case "cgene":
      case "cgene.json":
      case "json":
        return "cgene";
      case "dna":
        return "dna";
      case "rna":
        return "rna";
      case "prot":
        return "prot";
      case "gb":
      case "gbk":
      case "genbank":
        return "genbank";
      case "ape":
        return "ape";
      case "fa":
      case "fasta":
        return "fasta";
      case "embl":
        return "embl";
      case "gff":
      case "gff3":
        return "gff3";
      case "svg":
        return "svg";
      default:
        throw new Error(`Unsupported format "${raw}". Expected dna|gb|ape|fasta|embl|gff3|cgene|svg.`);
    }
  }

  if (outputPath) {
    const lower = outputPath.toLowerCase();
    if (lower.endsWith(".cgene.json") || lower.endsWith(".json")) return "cgene";
    const ext = path.extname(lower);
    switch (ext) {
      case ".dna":
        return "dna";
      case ".rna":
        return "rna";
      case ".prot":
        return "prot";
      case ".gb":
      case ".gbk":
      case ".genbank":
        return "genbank";
      case ".ape":
        return "ape";
      case ".fa":
      case ".fasta":
      case ".fna":
      case ".faa":
        return "fasta";
      case ".embl":
      case ".emb":
        return "embl";
      case ".gff3":
      case ".gff":
        return "gff3";
      case ".svg":
        return "svg";
    }
  }

  return "cgene";
}

export function writeConstructToFile(
  construct: Construct,
  outputPath: string,
  options: {
    format?: string;
    theme?: "dark" | "light";
    mapType?: "circular" | "linear";
  } = {},
): { absolutePath: string; format: CliOutputFormat; sizeBytes: number } {
  const format = normalizeCliFormat(options.format, outputPath);
  const absPath = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });

  let payload: string | Uint8Array;
  if (format === "svg") {
    const layout = options.mapType ?? construct.topology;
    payload =
      layout === "circular"
        ? exportCircularMapSvg(construct, { theme: options.theme ?? "light" })
        : exportLinearMapSvg(construct, { theme: options.theme ?? "light" });
  } else if (format === "cgene") {
    payload = writeCgene(construct, true);
  } else {
    payload = serializeConstruct(construct, format);
  }

  if (typeof payload === "string") {
    fs.writeFileSync(absPath, payload, "utf8");
    return { absolutePath: absPath, format, sizeBytes: Buffer.byteLength(payload, "utf8") };
  }
  fs.writeFileSync(absPath, payload);
  return { absolutePath: absPath, format, sizeBytes: payload.byteLength };
}

/**
 * Parse a cloning part spec:
 * - `file.gb`
 * - `file.gb:100-900` (0-indexed half-open range)
 * - `file.gb:100-900:rc` (reverse-complemented)
 * - `file.gb:rc`
 */
export function parsePartSpec(spec: string): CloningPart {
  let remaining = spec.trim();
  let reverseComplement = false;
  let start: number | undefined;
  let end: number | undefined;

  if (remaining.toLowerCase().endsWith(":rc")) {
    reverseComplement = true;
    remaining = remaining.slice(0, -3);
  }

  // Check for trailing `:start-end` (careful with Windows drive letters like C:\...)
  const rangeMatch = /^(.*):(\d+)-(\d+)$/.exec(remaining);
  if (rangeMatch && rangeMatch[1].length > 1) {
    remaining = rangeMatch[1];
    start = Number.parseInt(rangeMatch[2], 10);
    end = Number.parseInt(rangeMatch[3], 10);
  }

  const { construct } = loadConstructFromArg(remaining);
  return {
    construct,
    start,
    end,
    reverseComplement,
    label: construct.name,
  };
}

export function parseEnzymeList(raw: string | string[]): string[] {
  const items = Array.isArray(raw) ? raw : [raw];
  return items
    .flatMap((entry) => entry.split(/[,\s]+/))
    .map((e) => e.trim())
    .filter((e) => e.length > 0);
}

export function loadTraceFile(filePath: string): Ab1TraceData {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Trace file not found: "${filePath}"`);
  }
  return parseTrace(new Uint8Array(fs.readFileSync(abs)), path.basename(abs));
}

export function loadReadsFromFile(filePath: string): NanoporeReadInput[] {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Read file not found: "${filePath}"`);
  }
  const bytes = new Uint8Array(fs.readFileSync(abs));
  const lower = abs.toLowerCase();
  if (
    lower.endsWith(".fastq") ||
    lower.endsWith(".fq") ||
    lower.endsWith(".fastq.gz") ||
    lower.endsWith(".fq.gz") ||
    (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) ||
    bytes[0] === 0x40
  ) {
    return parseFastq(bytes).map((r) => ({
      id: r.id,
      sequence: r.sequence,
      qualities: r.qualities,
    }));
  }
  return parseFasta(bytes, path.basename(abs)).map((c) => ({
    id: c.name,
    sequence: c.sequence,
  }));
}

export function findFeatureByName(construct: Construct, name: string) {
  const lower = name.toLowerCase();
  return (
    construct.features.find((f) => f.name.toLowerCase() === lower) ??
    construct.features.find((f) => f.label?.toLowerCase() === lower) ??
    construct.features.find((f) => f.name.toLowerCase().includes(lower))
  );
}
