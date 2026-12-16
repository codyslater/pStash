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
  type CustomFeatureEntry,
  type ExportFormat,
  type NanoporeReadInput,
  STARTER_PLASMIDS,
  exportCircularMapSvg,
  exportLinearMapSvg,
  parseConstruct,
  parseFasta,
  parseFastq,
  parseTrace,
  resolveEnzymes,
  serializeConstruct,
  writeCgene,
} from "@crackgene/bio-core";

export type CliOutputFormat = ExportFormat | "svg";

export const VALID_POLYMERASES = ["q5", "phusion", "taq", "basic"] as const;
export const VALID_ORGANISMS = ["ecoli", "human", "mouse", "yeast", "cho", "insect"] as const;
export const VALID_GOLDEN_GATE_ENZYMES = ["BsaI", "BsmBI", "BbsI", "Esp3I", "SapI", "PaqCI"] as const;
export const VALID_PRIMER_ORDER_FORMATS = [
  "idt_bulk_tsv",
  "idt_bulk_csv",
  "idt_plate",
  "twist_csv",
  "genscript_csv",
] as const;

export function assertDnaConstruct(construct: Construct, commandName: string): void {
  if (construct.moleculeType === "protein" || construct.moleculeType === "RNA") {
    throw new Error(
      `Command "${commandName}" requires a DNA construct, but "${construct.name}" has moleculeType "${construct.moleculeType}".`,
    );
  }
}

export function assertNucleicConstruct(construct: Construct, commandName: string): void {
  if (construct.moleculeType === "protein") {
    throw new Error(
      `Command "${commandName}" requires a DNA or RNA construct, but "${construct.name}" is a protein construct.`,
    );
  }
}

export function parseStrictInt(
  raw: string,
  flagName: string,
  bounds?: { min?: number; max?: number },
): number {
  const trimmed = raw.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) {
    throw new Error(`Invalid ${flagName} value "${raw}". Expected an integer.`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Invalid ${flagName} value "${raw}". Expected a finite integer.`);
  }
  if (bounds?.min !== undefined && value < bounds.min) {
    throw new Error(`Invalid ${flagName} value ${value}. Must be >= ${bounds.min}.`);
  }
  if (bounds?.max !== undefined && value > bounds.max) {
    throw new Error(`Invalid ${flagName} value ${value}. Must be <= ${bounds.max}.`);
  }
  return value;
}

export function parseStrictFloat(
  raw: string,
  flagName: string,
  bounds?: { min?: number; max?: number },
): number {
  const trimmed = raw.trim();
  if (!trimmed || !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid ${flagName} value "${raw}". Expected a finite number.`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid ${flagName} value "${raw}". Expected a finite number.`);
  }
  if (bounds?.min !== undefined && value < bounds.min) {
    throw new Error(`Invalid ${flagName} value ${value}. Must be >= ${bounds.min}.`);
  }
  if (bounds?.max !== undefined && value > bounds.max) {
    throw new Error(`Invalid ${flagName} value ${value}. Must be <= ${bounds.max}.`);
  }
  return value;
}

export function assertOneOf<T extends string>(
  raw: string,
  allowed: readonly T[],
  flagName: string,
  caseInsensitive = true,
): T {
  const candidate = raw.trim();
  const match = caseInsensitive
    ? allowed.find((item) => item.toLowerCase() === candidate.toLowerCase())
    : allowed.find((item) => item === candidate);
  if (!match) {
    throw new Error(
      `Invalid ${flagName} "${raw}". Expected one of: ${allowed.join(" | ")}.`,
    );
  }
  return match;
}

export function assertKnownEnzymes(enzymes: string[]): void {
  const unknown = enzymes.filter((name) => resolveEnzymes([name]).length === 0);
  if (unknown.length > 0) {
    throw new Error(
      `Unknown restriction enzyme(s): ${unknown.join(", ")}. Verify spelling against REBASE (e.g. EcoRI, HindIII, BsaI).`,
    );
  }
}

/**
 * Load `.crackgene/custom-features.json` from an explicit `--vault` directory
 * or by walking upward from `startDir` (input file directory or cwd).
 */
export function loadVaultCustomFeatures(
  explicitVaultDir?: string,
  startDir?: string,
): { features: CustomFeatureEntry[]; sourcePath?: string } {
  const readFromDir = (dir: string): { features: CustomFeatureEntry[]; sourcePath?: string } | null => {
    const candidate = path.join(dir, ".crackgene", "custom-features.json");
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, "utf8")) as unknown;
      if (Array.isArray(parsed)) {
        return { features: parsed as CustomFeatureEntry[], sourcePath: candidate };
      }
    } catch {
      // ignore malformed file
    }
    return null;
  };

  if (explicitVaultDir) {
    const found = readFromDir(path.resolve(explicitVaultDir));
    return found ?? { features: [] };
  }

  let current = path.resolve(startDir ?? process.cwd());
  for (let depth = 0; depth < 12; depth++) {
    const found = readFromDir(current);
    if (found) return found;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  if (process.env.CRACKGENE_VAULT) {
    const found = readFromDir(path.resolve(process.env.CRACKGENE_VAULT));
    if (found) return found;
  }

  return { features: [] };
}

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
  if (construct.moleculeType === "protein" && (format === "dna" || format === "rna")) {
    throw new Error(
      `Cannot write protein construct "${construct.name}" as SnapGene nucleotide format "${format}". Use .prot, .fa, .gb, .cgene.json, or .svg.`,
    );
  }
  if (construct.moleculeType !== "protein" && format === "prot") {
    throw new Error(
      `Cannot write ${construct.moleculeType} construct "${construct.name}" as SnapGene protein format (.prot).`,
    );
  }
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
  const lower = name.trim().toLowerCase();
  const exactName = construct.features.filter((f) => f.name.toLowerCase() === lower);
  if (exactName.length === 1) return exactName[0];
  if (exactName.length > 1) {
    throw new Error(
      `Ambiguous feature name "${name}" on "${construct.name}": matched ${exactName.length} features (${exactName.map((f) => `${f.name}@${(f.segments[0]?.start ?? 0) + 1}`).join(", ")}).`,
    );
  }

  const exactLabel = construct.features.filter((f) => f.label?.toLowerCase() === lower);
  if (exactLabel.length === 1) return exactLabel[0];
  if (exactLabel.length > 1) {
    throw new Error(
      `Ambiguous feature label "${name}" on "${construct.name}": matched ${exactLabel.length} features.`,
    );
  }

  const partial = construct.features.filter((f) => f.name.toLowerCase().includes(lower));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new Error(
      `Ambiguous feature query "${name}" on "${construct.name}": matches multiple features (${partial.map((f) => f.name).join(", ")}). Specify an exact feature name.`,
    );
  }
  return undefined;
}
