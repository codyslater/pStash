/**
 * Safe local CrackGene vault I/O manager.
 *
 * Reads and writes:
 * - Constructs: `.cgene.json`, `.dna`, `.rna`, `.prot`, `.gb`/`.gbk`/`.ape`, `.fa`/`.fasta`, `.embl`, `.gff3`, `.xdna`, `.geneious`, `.sbol`
 * - Sequencing reads/traces: `.ab1`/`.abi`/`.scf`/`.ztr`, `.fastq`/`.fq`/`.fastq.gz`, `.fa`/`.fasta`
 * - Vault libraries: `oligos.json`, `notes/*.md`, `preferences.json` (or `.crackgene/preferences.json`),
 *   `.crackgene/custom-features.json`, `.crackgene/enzyme-sets.json`
 */

import fs from "node:fs";
import path from "node:path";
import {
  type Ab1TraceData,
  type Construct,
  type CustomEnzymeSet,
  type CustomFeatureEntry,
  type ExistingVaultState,
  type ExportFormat,
  type ImportedCrisprEntry,
  type ImportedLabNote,
  type ImportedOligoEntry,
  type MigrationFileEntry,
  type NanoporeReadInput,
  type UserPreferencesMigration,
  parseConstruct,
  parseFasta,
  parseFastq,
  parseTrace,
  serializeConstruct,
  writeCgene,
} from "@crackgene/bio-core";

export interface VaultConstructSummary {
  id: string;
  name: string;
  relativePath: string;
  absolutePath: string;
  format: string;
  length: number;
  topology: Construct["topology"];
  moleculeType: Construct["moleculeType"];
  featureCount: number;
  primerCount: number;
  verificationStatus: string;
  tags: string[];
  updatedAt: string;
}

export interface VaultNoteSummary {
  id: string;
  title: string;
  relativePath: string;
  absolutePath: string;
}

const CONSTRUCT_EXTENSIONS = new Set([
  ".cgene.json",
  ".dna",
  ".rna",
  ".prot",
  ".gb",
  ".gbk",
  ".genbank",
  ".ape",
  ".fa",
  ".fasta",
  ".fna",
  ".faa",
  ".embl",
  ".gff3",
  ".gff",
  ".xdna",
  ".geneious",
  ".sbol",
]);

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".crackgene",
  "originals",
  "dist",
]);

function isConstructFilename(filename: string): boolean {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".cgene.json")) return true;
  const ext = path.extname(lower);
  return CONSTRUCT_EXTENSIONS.has(ext);
}

export function sanitizeFilename(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._]+|[._]+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 120) : "construct";
}

export function extensionForFormat(format: ExportFormat | "svg"): string {
  switch (format) {
    case "cgene":
      return ".cgene.json";
    case "dna":
      return ".dna";
    case "rna":
      return ".rna";
    case "prot":
      return ".prot";
    case "genbank":
      return ".gb";
    case "ape":
      return ".ape";
    case "fasta":
      return ".fa";
    case "embl":
      return ".embl";
    case "gff3":
      return ".gff3";
    case "svg":
      return ".svg";
  }
}

export function formatFromFilename(filename: string): ExportFormat | "svg" {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".cgene.json")) return "cgene";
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
    default:
      return "cgene";
  }
}

export class VaultManager {
  readonly rootDir: string;

  constructor(vaultDir?: string) {
    this.rootDir = path.resolve(vaultDir ?? process.env.CRACKGENE_VAULT ?? process.cwd());
  }

  ensureVaultDir(): void {
    fs.mkdirSync(this.rootDir, { recursive: true });
  }

  /**
   * Resolve a relative path strictly inside the vault (preventing path traversal).
   * Absolute paths are allowed only when `allowOutsideVault` is true (e.g. external read files).
   */
  resolvePath(targetPath: string, allowOutsideVault = false): string {
    if (path.isAbsolute(targetPath)) {
      const normalized = path.resolve(targetPath);
      if (!allowOutsideVault && !this.isInsideVault(normalized)) {
        throw new Error(`Path "${targetPath}" is outside the configured vault "${this.rootDir}"`);
      }
      return normalized;
    }
    const resolved = path.resolve(this.rootDir, targetPath);
    if (!this.isInsideVault(resolved)) {
      throw new Error(`Relative path "${targetPath}" escapes the vault root`);
    }
    return resolved;
  }

  isInsideVault(absPath: string): boolean {
    const rel = path.relative(this.rootDir, absPath);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  }

  /** List all parseable construct files in the vault. */
  listConstructs(options?: { folder?: string; tag?: string; query?: string }): VaultConstructSummary[] {
    if (!fs.existsSync(this.rootDir)) return [];

    const startDir = options?.folder ? this.resolvePath(options.folder) : this.rootDir;
    if (!fs.existsSync(startDir)) return [];

    const files = this.walkConstructFiles(startDir);
    const summaries: VaultConstructSummary[] = [];

    for (const absPath of files) {
      try {
        const bytes = fs.readFileSync(absPath);
        const construct = parseConstruct(new Uint8Array(bytes), path.basename(absPath));
        const relPath = path.relative(this.rootDir, absPath).split(path.sep).join("/");

        if (options?.tag) {
          const wanted = options.tag.toLowerCase();
          if (!construct.metadata.tags.some((t) => t.toLowerCase() === wanted)) {
            continue;
          }
        }
        if (options?.query) {
          const q = options.query.toLowerCase();
          const match =
            construct.name.toLowerCase().includes(q) ||
            construct.id.toLowerCase().includes(q) ||
            relPath.toLowerCase().includes(q) ||
            (construct.description?.toLowerCase().includes(q) ?? false);
          if (!match) continue;
        }

        summaries.push({
          id: construct.id,
          name: construct.name,
          relativePath: relPath,
          absolutePath: absPath,
          format: formatFromFilename(absPath),
          length: construct.sequence.length,
          topology: construct.topology,
          moleculeType: construct.moleculeType,
          featureCount: construct.features.length,
          primerCount: construct.primers.length,
          verificationStatus: construct.metadata.inventory?.sequenceVerified ?? "unverified",
          tags: construct.metadata.tags,
          updatedAt: construct.metadata.updatedAt,
        });
      } catch {
        // Ignore non-construct files gracefully
      }
    }

    summaries.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    return summaries;
  }

  /**
   * Load a construct by exact path (relative to vault or absolute), construct ID,
   * construct name, or filename stem.
   */
  loadConstruct(ref: string): { construct: Construct; absolutePath: string; relativePath: string } {
    const trimmed = ref.trim();
    if (!trimmed) {
      throw new Error("Construct reference must be a non-empty name, ID, or file path.");
    }

    // 1. Direct file path (absolute or relative to vault)
    const directCandidates: string[] = [];
    if (path.isAbsolute(trimmed)) {
      directCandidates.push(path.resolve(trimmed));
    } else {
      try {
        directCandidates.push(this.resolvePath(trimmed));
      } catch {
        // ignore invalid relative path
      }
      if (!trimmed.endsWith(".cgene.json")) {
        try {
          directCandidates.push(this.resolvePath(`${trimmed}.cgene.json`));
        } catch {
          // ignore
        }
      }
    }

    for (const candidate of directCandidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const bytes = fs.readFileSync(candidate);
        const construct = parseConstruct(new Uint8Array(bytes), path.basename(candidate));
        const rel = this.isInsideVault(candidate)
          ? path.relative(this.rootDir, candidate).split(path.sep).join("/")
          : candidate;
        return { construct, absolutePath: candidate, relativePath: rel };
      }
    }

    // 2. Search vault constructs by ID, exact name, or filename stem
    const lowerRef = trimmed.toLowerCase();
    const files = fs.existsSync(this.rootDir) ? this.walkConstructFiles(this.rootDir) : [];
    for (const absPath of files) {
      try {
        const bytes = fs.readFileSync(absPath);
        const construct = parseConstruct(new Uint8Array(bytes), path.basename(absPath));
        const base = path.basename(absPath).toLowerCase();
        const stem = base.replace(/\.cgene\.json$/i, "").replace(/\.[^.]+$/, "");
        if (
          construct.id.toLowerCase() === lowerRef ||
          construct.name.toLowerCase() === lowerRef ||
          base === lowerRef ||
          stem === lowerRef
        ) {
          const rel = path.relative(this.rootDir, absPath).split(path.sep).join("/");
          return { construct, absolutePath: absPath, relativePath: rel };
        }
      } catch {
        // skip unreadable files
      }
    }

    throw new Error(`Construct "${ref}" not found in vault "${this.rootDir}".`);
  }

  /**
   * Save a construct inside the vault (defaults to `<sanitized-name>.cgene.json`).
   */
  saveConstruct(
    construct: Construct,
    options?: { relativePath?: string; folder?: string; format?: ExportFormat },
  ): { absolutePath: string; relativePath: string } {
    this.ensureVaultDir();
    const format: ExportFormat =
      options?.format ??
      (options?.relativePath
        ? (formatFromFilename(options.relativePath) === "svg"
            ? "cgene"
            : (formatFromFilename(options.relativePath) as ExportFormat))
        : "cgene");

    let relPath = options?.relativePath;
    if (!relPath) {
      const ext = extensionForFormat(format);
      const fileName = `${sanitizeFilename(construct.name)}${ext}`;
      relPath = options?.folder ? path.join(options.folder, fileName) : fileName;
    }

    const absPath = this.resolvePath(relPath, false);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });

    const serialized =
      format === "cgene" ? writeCgene(construct, true) : serializeConstruct(construct, format);
    if (typeof serialized === "string") {
      fs.writeFileSync(absPath, serialized, "utf8");
    } else {
      fs.writeFileSync(absPath, serialized);
    }

    return {
      absolutePath: absPath,
      relativePath: path.relative(this.rootDir, absPath).split(path.sep).join("/"),
    };
  }

  /** Write arbitrary text or binary output file (inside vault unless absolute path is given). */
  writeOutputFile(
    targetPath: string,
    content: string | Uint8Array,
    allowOutsideVault = true,
  ): string {
    const absPath = this.resolvePath(targetPath, allowOutsideVault);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    if (typeof content === "string") {
      fs.writeFileSync(absPath, content, "utf8");
    } else {
      fs.writeFileSync(absPath, content);
    }
    return absPath;
  }

  /** Load a Sanger chromatogram trace (`.ab1`, `.scf`, `.ztr`). */
  loadTrace(filePath: string): Ab1TraceData {
    const absPath = this.resolvePath(filePath, true);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Trace file not found: ${absPath}`);
    }
    const bytes = fs.readFileSync(absPath);
    return parseTrace(new Uint8Array(bytes), path.basename(absPath));
  }

  /** Load Nanopore/Plasmidsaurus FASTQ or FASTA reads from a file path. */
  loadSequencingReads(filePath: string): NanoporeReadInput[] {
    const absPath = this.resolvePath(filePath, true);
    if (!fs.existsSync(absPath)) {
      throw new Error(`Read file not found: ${absPath}`);
    }
    const bytes = new Uint8Array(fs.readFileSync(absPath));
    const lower = absPath.toLowerCase();
    if (
      lower.endsWith(".fastq") ||
      lower.endsWith(".fq") ||
      lower.endsWith(".fastq.gz") ||
      lower.endsWith(".fq.gz")
    ) {
      return parseFastq(bytes).map((r) => ({
        id: r.id,
        sequence: r.sequence,
        qualities: r.qualities,
      }));
    }
    if (
      lower.endsWith(".fa") ||
      lower.endsWith(".fasta") ||
      lower.endsWith(".fna") ||
      lower.endsWith(".fas")
    ) {
      return parseFasta(bytes, path.basename(absPath)).map((c) => ({
        id: c.name,
        sequence: c.sequence,
      }));
    }
    // Auto-sniff: try FASTQ first if starts with '@' or gzip, else FASTA
    if ((bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) || bytes[0] === 0x40) {
      return parseFastq(bytes).map((r) => ({
        id: r.id,
        sequence: r.sequence,
        qualities: r.qualities,
      }));
    }
    return parseFasta(bytes, path.basename(absPath)).map((c) => ({
      id: c.name,
      sequence: c.sequence,
    }));
  }

  // ---- Vault Libraries: Oligos, Custom Features, Enzyme Sets, Preferences, Notes ----

  readOligos(): ImportedOligoEntry[] {
    const p = path.join(this.rootDir, "oligos.json");
    if (!fs.existsSync(p)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as unknown;
      return Array.isArray(parsed) ? (parsed as ImportedOligoEntry[]) : [];
    } catch {
      return [];
    }
  }

  writeOligos(oligos: ImportedOligoEntry[]): string {
    this.ensureVaultDir();
    const p = path.join(this.rootDir, "oligos.json");
    fs.writeFileSync(p, `${JSON.stringify(oligos, null, 2)}\n`, "utf8");
    return p;
  }

  readCustomFeatures(): CustomFeatureEntry[] {
    const p = path.join(this.rootDir, ".crackgene", "custom-features.json");
    if (!fs.existsSync(p)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as unknown;
      return Array.isArray(parsed) ? (parsed as CustomFeatureEntry[]) : [];
    } catch {
      return [];
    }
  }

  writeCustomFeatures(features: CustomFeatureEntry[]): string {
    const dir = path.join(this.rootDir, ".crackgene");
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, "custom-features.json");
    fs.writeFileSync(p, `${JSON.stringify(features, null, 2)}\n`, "utf8");
    return p;
  }

  readEnzymeSets(): CustomEnzymeSet[] {
    const p = path.join(this.rootDir, ".crackgene", "enzyme-sets.json");
    if (!fs.existsSync(p)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as unknown;
      return Array.isArray(parsed) ? (parsed as CustomEnzymeSet[]) : [];
    } catch {
      return [];
    }
  }

  writeEnzymeSets(sets: CustomEnzymeSet[]): string {
    const dir = path.join(this.rootDir, ".crackgene");
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, "enzyme-sets.json");
    fs.writeFileSync(p, `${JSON.stringify(sets, null, 2)}\n`, "utf8");
    return p;
  }

  readPreferences(): UserPreferencesMigration | undefined {
    const candidates = [
      path.join(this.rootDir, "preferences.json"),
      path.join(this.rootDir, ".crackgene", "preferences.json"),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        try {
          return JSON.parse(fs.readFileSync(p, "utf8")) as UserPreferencesMigration;
        } catch {
          // try next
        }
      }
    }
    return undefined;
  }

  writePreferences(prefs: UserPreferencesMigration): string {
    this.ensureVaultDir();
    const rootPrefs = path.join(this.rootDir, "preferences.json");
    fs.writeFileSync(rootPrefs, `${JSON.stringify(prefs, null, 2)}\n`, "utf8");
    const hiddenDir = path.join(this.rootDir, ".crackgene");
    fs.mkdirSync(hiddenDir, { recursive: true });
    fs.writeFileSync(
      path.join(hiddenDir, "preferences.json"),
      `${JSON.stringify(prefs, null, 2)}\n`,
      "utf8",
    );
    return rootPrefs;
  }

  readCrisprGuides(): ImportedCrisprEntry[] {
    const p = path.join(this.rootDir, ".crackgene", "crispr-guides.json");
    if (!fs.existsSync(p)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as unknown;
      return Array.isArray(parsed) ? (parsed as ImportedCrisprEntry[]) : [];
    } catch {
      return [];
    }
  }

  writeCrisprGuides(guides: ImportedCrisprEntry[]): string {
    const dir = path.join(this.rootDir, ".crackgene");
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, "crispr-guides.json");
    fs.writeFileSync(p, `${JSON.stringify(guides, null, 2)}\n`, "utf8");
    return p;
  }

  listNotes(): VaultNoteSummary[] {
    const notesDir = path.join(this.rootDir, "notes");
    if (!fs.existsSync(notesDir)) return [];
    const results: VaultNoteSummary[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name.endsWith(".md")) {
          const rel = path.relative(this.rootDir, full).split(path.sep).join("/");
          results.push({
            id: rel,
            title: entry.name.replace(/\.md$/i, ""),
            relativePath: rel,
            absolutePath: full,
          });
        }
      }
    };
    walk(notesDir);
    return results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  }

  readNotes(): ImportedLabNote[] {
    const notesDir = path.join(this.rootDir, "notes");
    if (!fs.existsSync(notesDir)) return [];
    return this.listNotes().map((n) => {
      const markdown = fs.readFileSync(n.absolutePath, "utf8");
      const folder = path.dirname(path.relative(notesDir, n.absolutePath));
      return {
        id: n.id,
        title: n.title,
        folder: folder === "." ? "" : folder.split(path.sep).join("/"),
        markdown,
        linkedConstructNames: [],
        attachments: [],
        sourceFile: n.relativePath,
      };
    });
  }

  writeNote(note: ImportedLabNote): string {
    const notesDir = path.join(this.rootDir, "notes", note.folder || "");
    fs.mkdirSync(notesDir, { recursive: true });
    const fileName = `${sanitizeFilename(note.title)}.md`;
    const full = path.join(notesDir, fileName);
    fs.writeFileSync(full, note.markdown, "utf8");
    if (note.attachments.length > 0) {
      const assetsDir = path.join(this.rootDir, "notes", "assets");
      fs.mkdirSync(assetsDir, { recursive: true });
      for (const att of note.attachments) {
        fs.writeFileSync(path.join(assetsDir, sanitizeFilename(att.filename)), att.bytes);
      }
    }
    return full;
  }

  /** Load full vault state into `ExistingVaultState` for deterministic migration merging. */
  loadExistingVaultState(): ExistingVaultState {
    const constructSummaries = this.listConstructs();
    const constructs: Construct[] = [];
    for (const s of constructSummaries) {
      try {
        constructs.push(this.loadConstruct(s.absolutePath).construct);
      } catch {
        // skip
      }
    }
    return {
      constructs,
      customFeatures: this.readCustomFeatures(),
      enzymeSets: this.readEnzymeSets(),
      oligos: this.readOligos(),
      preferences: this.readPreferences(),
      crisprGuides: this.readCrisprGuides(),
      labNotes: this.readNotes(),
    };
  }

  /** Persist a merged `ExistingVaultState` back to disk. */
  applyMergedVaultState(
    mergedState: ExistingVaultState,
    constructFolderMap?: Map<string, string>,
  ): { writtenConstructs: string[] } {
    this.ensureVaultDir();
    const writtenConstructs: string[] = [];

    for (const construct of mergedState.constructs) {
      const folder = constructFolderMap?.get(construct.name) ?? "";
      const saved = this.saveConstruct(construct, {
        folder: folder || undefined,
        format: "cgene",
      });
      writtenConstructs.push(saved.relativePath);
    }

    if (mergedState.customFeatures.length > 0) {
      this.writeCustomFeatures(mergedState.customFeatures);
    }
    if (mergedState.enzymeSets.length > 0) {
      this.writeEnzymeSets(mergedState.enzymeSets);
    }
    if (mergedState.oligos.length > 0) {
      this.writeOligos(mergedState.oligos);
    }
    if (mergedState.preferences) {
      this.writePreferences(mergedState.preferences);
    }
    if (mergedState.crisprGuides.length > 0) {
      this.writeCrisprGuides(mergedState.crisprGuides);
    }
    for (const note of mergedState.labNotes) {
      this.writeNote(note);
    }

    return { writtenConstructs };
  }

  /** Recursively collect `MigrationFileEntry[]` from input files, folders, or ZIP archives. */
  collectMigrationFiles(inputPaths: string[]): {
    entries: MigrationFileEntry[];
    scannedPaths: string[];
    missingPaths: string[];
  } {
    const entries: MigrationFileEntry[] = [];
    const scannedPaths: string[] = [];
    const missingPaths: string[] = [];

    const visitFile = (absFile: string, relBase: string): void => {
      const stat = fs.statSync(absFile);
      const rel = path.relative(relBase, absFile).split(path.sep).join("/") || path.basename(absFile);
      entries.push({
        relativePath: rel,
        bytes: new Uint8Array(fs.readFileSync(absFile)),
        modifiedAt: stat.mtime.toISOString(),
      });
      scannedPaths.push(absFile);
    };

    const visitDir = (absDir: string, rootBase: string): void => {
      for (const item of fs.readdirSync(absDir, { withFileTypes: true })) {
        if (item.name.startsWith(".") && item.name !== ".ftrs") continue;
        if (IGNORED_DIRS.has(item.name)) continue;
        const full = path.join(absDir, item.name);
        if (item.isDirectory()) {
          visitDir(full, rootBase);
        } else if (item.isFile()) {
          visitFile(full, rootBase);
        }
      }
    };

    for (const rawPath of inputPaths) {
      const abs = path.isAbsolute(rawPath)
        ? path.resolve(rawPath)
        : path.resolve(this.rootDir, rawPath);
      if (!fs.existsSync(abs)) {
        // Also try resolving against process.cwd() if different from rootDir
        const cwdAbs = path.resolve(process.cwd(), rawPath);
        if (!fs.existsSync(cwdAbs)) {
          missingPaths.push(rawPath);
          continue;
        }
        const stat = fs.statSync(cwdAbs);
        if (stat.isDirectory()) visitDir(cwdAbs, cwdAbs);
        else if (stat.isFile()) visitFile(cwdAbs, path.dirname(cwdAbs));
        continue;
      }

      const stat = fs.statSync(abs);
      if (stat.isDirectory()) {
        visitDir(abs, abs);
      } else if (stat.isFile()) {
        visitFile(abs, path.dirname(abs));
      }
    }

    return { entries, scannedPaths, missingPaths };
  }

  private walkConstructFiles(dir: string): string[] {
    const out: string[] = [];
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...this.walkConstructFiles(full));
      } else if (entry.isFile() && isConstructFilename(entry.name)) {
        out.push(full);
      }
    }
    return out;
  }
}
