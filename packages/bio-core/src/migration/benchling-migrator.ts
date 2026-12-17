/**
 * Benchling export migrator:
 * - Accepts Benchling `.zip` exports (auto-extracted in-memory) or loose file trees
 * - Nested `.gb`/`.gbk`/`.fasta` constructs with preserved folder paths + Benchling registry IDs
 * - Feature Library CSV (`Name`/`Type`/`Pattern`) -> `CustomFeatureEntry[]`
 * - Oligos / Primers CSV (`Name`/`Bases`/`Tm`) -> `ImportedOligoEntry[]`
 * - Registry / Plasmid Metadata CSV -> cross-joined onto imported constructs
 * - CRISPR Guides CSV -> `ImportedCrisprEntry[]`
 * - HTML / Markdown Notebook exports -> Mini-ELN Markdown with `[[@ConstructName]]` links + attachments
 */

import {
  collectionRowsToConstructs,
  parseCollectionTable,
  parseCrisprTable,
  parseDelimitedRows,
  parseFeatureTable,
  parseOligoTable,
  type CollectionMetadataRow,
} from "../parsers/csv-tables";
import { detectFormat } from "../parsers/detect";
import { parseMultipleConstructs } from "../parsers/universal";
import { decodeUtf8, fileExtension, fileStem, makeSlugId } from "../parsers/utils";
import {
  htmlToMarkdown,
  isZipBytes,
  readZipEntries,
  sanitizeZipEntryPath,
} from "./archive-utils";
import type {
  CustomFeatureEntry,
  ImportedConstructEntry,
  ImportedCrisprEntry,
  ImportedLabNote,
  ImportedOligoEntry,
  MigrateOptions,
  MigrationBundle,
  MigrationDiagnostic,
  MigrationFileEntry,
} from "./types";

function expandZipEntries(
  entries: MigrationFileEntry[],
  diagnostics: MigrationDiagnostic[]
): MigrationFileEntry[] {
  const expanded: MigrationFileEntry[] = [];
  for (const entry of entries) {
    const ext = fileExtension(entry.relativePath);
    if (ext === ".zip") {
      if (!isZipBytes(entry.bytes)) {
        diagnostics.push({
          level: "error",
          code: "PARSE_ERROR",
          file: entry.relativePath,
          message: "Invalid or corrupted ZIP archive (missing PK signature)",
        });
        continue;
      }
      try {
        const zipFiles = readZipEntries(entry.bytes);
        for (const zf of zipFiles) {
          if (zf.isDirectory) continue;
          const safePath = sanitizeZipEntryPath(zf.path);
          if (!safePath) continue;
          // Skip macOS AppleDouble junk entries (root or nested)
          if (
            safePath.startsWith("__MACOSX/") ||
            safePath.startsWith("._") ||
            safePath.includes("/._")
          ) {
            continue;
          }
          expanded.push({
            relativePath: safePath,
            bytes: zf.data,
            modifiedAt: entry.modifiedAt,
          });
        }
      } catch (err) {
        diagnostics.push({
          level: "error",
          code: "PARSE_ERROR",
          file: entry.relativePath,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } else {
      const safePath = sanitizeZipEntryPath(entry.relativePath) || entry.relativePath;
      if (
        safePath.startsWith("__MACOSX/") ||
        safePath.startsWith("._") ||
        safePath.includes("/._")
      ) {
        continue;
      }
      expanded.push({
        ...entry,
        relativePath: safePath,
      });
    }
  }
  return expanded;
}

function folderOf(relativePath: string): string {
  const safe = sanitizeZipEntryPath(relativePath);
  const parts = safe.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function classifyBenchlingCsv(
  text: string
): "features" | "crispr" | "oligos" | "collection" | "unknown" {
  const rows = parseDelimitedRows(text);
  if (rows.length < 2) return "unknown";
  const headers = rows[0].map((h) => h.trim().toLowerCase());

  const hasPam = headers.some((h) => /^pam$/.test(h));
  const hasGuide = headers.some((h) =>
    /^(spacer|guide|guide sequence|target|target sequence|bases|sequence)$/.test(h)
  );
  if (hasPam && hasGuide) return "crispr";

  const hasPattern = headers.some((h) => /^(pattern|match type|feature type)$/.test(h));
  const hasTypeAndSeq =
    headers.includes("type") &&
    headers.some((h) => h === "pattern" || h === "sequence" || h === "bases");
  if (hasPattern || (hasTypeAndSeq && !headers.some((h) => /tm|melting/.test(h)))) {
    return "features";
  }

  const hasOligoCols =
    headers.some((h) => /^(bases|sequence|oligo sequence|primer sequence)$/.test(h)) &&
    (headers.some((h) => /tm|melting|length|oligo|primer/.test(h)) ||
      !headers.some((h) => /^(resistance|backbone|strain|sequence verified)$/.test(h)));

  if (
    headers.some((h) => /^(resistance|backbone|strain|sequence verified|box location)$/.test(h))
  ) {
    return "collection";
  }
  if (hasOligoCols) return "oligos";
  return "unknown";
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rewrite mentions of imported construct names in Markdown text into `[[@ConstructName]]`
 * wiki-links (longest construct names matched first, avoiding already-linked `[[@...]]`).
 */
function rewriteConstructLinks(
  markdown: string,
  constructNames: string[]
): { markdown: string; linkedConstructNames: string[] } {
  const sortedNames = [...new Set(constructNames)]
    .filter((n) => n.length >= 2)
    .sort((a, b) => b.length - a.length);

  let updated = markdown;
  const linked = new Set<string>();

  for (const name of sortedNames) {
    // Match construct name as a whole token ONLY outside existing `[[@...]]` wiki-links
    // so shorter names never nest inside longer linked names containing spaces/punctuation.
    const re = new RegExp(
      `(?<![A-Za-z0-9_-])${escapeRegExp(name)}(?![A-Za-z0-9_-])`,
      "g"
    );
    const segments = updated.split(/(\[\[@[^\]]+\]\])/g);
    let matched = false;
    for (let i = 0; i < segments.length; i++) {
      if (segments[i].startsWith("[[@") && segments[i].endsWith("]]")) {
        continue;
      }
      if (re.test(segments[i])) {
        matched = true;
        re.lastIndex = 0;
        segments[i] = segments[i].replace(re, `[[@${name}]]`);
      }
    }
    if (matched) {
      linked.add(name);
      updated = segments.join("");
    }
  }

  return { markdown: updated, linkedConstructNames: [...linked] };
}

/**
 * Migrate Benchling ZIP archives or file trees into a `MigrationBundle`.
 */
export function migrateBenchlingFiles(
  rawEntries: MigrationFileEntry[],
  options: MigrateOptions = {}
): MigrationBundle {
  const diagnostics: MigrationDiagnostic[] = [];
  const entries = expandZipEntries(rawEntries, diagnostics);
  const constructs: ImportedConstructEntry[] = [];
  const customFeatures: CustomFeatureEntry[] = [];
  const oligos: ImportedOligoEntry[] = [];
  const crisprGuides: ImportedCrisprEntry[] = [];

  const pendingNotes: Array<{
    id: string;
    title: string;
    folder: string;
    rawMarkdown: string;
    sourceFile: string;
  }> = [];
  const attachmentsByFolder = new Map<
    string,
    Array<{ filename: string; bytes: Uint8Array }>
  >();
  const metadataRows: CollectionMetadataRow[] = [];

  for (const entry of entries) {
    const ext = fileExtension(entry.relativePath);
    const folder = folderOf(entry.relativePath);

    try {
      // 1. HTML / Markdown Notebook entries
      if (ext === ".html" || ext === ".htm" || ext === ".md") {
        const text = decodeUtf8(entry.bytes);
        const titleMatch = ext.startsWith(".htm")
          ? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text) ??
            /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(text)
          : /^#\s+(.+)$/m.exec(text);
        const title =
          titleMatch?.[1]?.replace(/<[^>]+>/g, "").trim() ||
          fileStem(entry.relativePath);
        const rawMarkdown = ext.startsWith(".htm") ? htmlToMarkdown(text) : text.trim();

        pendingNotes.push({
          id: makeSlugId("eln-note", title, pendingNotes.length),
          title,
          folder,
          rawMarkdown,
          sourceFile: entry.relativePath,
        });
        continue;
      }

      // 2. Image / PDF notebook attachments
      if (/\.(png|jpe?g|gif|webp|svg|pdf)$/i.test(ext)) {
        const filename = entry.relativePath.split(/[\\/]/).pop() ?? entry.relativePath;
        if (!attachmentsByFolder.has(folder)) attachmentsByFolder.set(folder, []);
        attachmentsByFolder.get(folder)!.push({ filename, bytes: entry.bytes });
        continue;
      }

      // 3. CSV / TSV tables (Feature Library, Oligos, CRISPR, Registry Metadata)
      if (ext === ".csv" || ext === ".tsv") {
        const text = decodeUtf8(entry.bytes);
        const kind = classifyBenchlingCsv(text);

        if (kind === "features") {
          const rows = parseFeatureTable(text);
          for (const r of rows) {
            customFeatures.push({
              ...r,
              sourceFile: entry.relativePath,
            });
          }
          continue;
        }
        if (kind === "crispr") {
          const rows = parseCrisprTable(text);
          for (const r of rows) {
            crisprGuides.push({
              ...(r.constructName ? { constructName: r.constructName } : {}),
              guide: r.guide,
              sourceFile: entry.relativePath,
            });
          }
          continue;
        }
        if (kind === "oligos") {
          const rows = parseOligoTable(text);
          for (const r of rows) {
            oligos.push({
              id: r.id,
              name: r.name,
              sequence: r.sequence,
              ...(r.notes ? { notes: r.notes } : {}),
              ...(r.tm !== undefined ? { tmReported: r.tm } : {}),
              ...(r.boxLocation ? { boxLocation: r.boxLocation } : {}),
              ...(r.registryId ? { registryId: r.registryId } : {}),
              tags: r.tags,
              sourceFile: entry.relativePath,
            });
          }
          continue;
        }
        if (kind === "collection") {
          const rows = parseCollectionTable(text);
          metadataRows.push(...rows);
          // If the CSV itself contains sequences, also turn them into constructs
          const seqConstructs = collectionRowsToConstructs(rows);
          for (const c of seqConstructs) {
            constructs.push({
              folder,
              construct: c,
              sourceFile: entry.relativePath,
              originalFormat: "csv-collection",
            });
          }
          continue;
        }
      }

      // 4. Constructs (.gb, .gbk, .fasta, .fa, .dna, .pstash.json, etc.)
      const detected = detectFormat(entry.bytes, entry.relativePath);
      if (detected.format === "unsupported-proprietary") {
        diagnostics.push({
          level: "warning",
          code: "PROPRIETARY_FORMAT",
          file: entry.relativePath,
          message: `${detected.software ?? "Proprietary"} file cannot be decoded natively.`,
          guidance: detected.guidance,
        });
        continue;
      }

      if (
        detected.format === "genbank" ||
        detected.format === "ape" ||
        detected.format === "fasta" ||
        detected.format === "snapgene-dna" ||
        detected.format === "snapgene-rna" ||
        detected.format === "snapgene-prot" ||
        detected.format === "pstash" ||
        detected.format === "embl" ||
        detected.format === "gff3"
      ) {
        const parsed = parseMultipleConstructs(entry.bytes, entry.relativePath);
        for (const c of parsed) {
          if (folder && !c.metadata.tags.includes(`folder:${folder}`)) {
            c.metadata.tags.push(`folder:${folder}`);
          }
          constructs.push({
            folder,
            construct: c,
            sourceFile: entry.relativePath,
            originalFormat: detected.format,
          });
          if (options.extractEmbeddedPrimers && c.primers.length > 0) {
            for (const p of c.primers) {
              oligos.push({
                id: makeSlugId("bench-primer", p.name, oligos.length),
                name: p.name,
                sequence: p.sequence,
                ...(p.notes ? { notes: p.notes } : {}),
                tags: [`from:${c.name}`],
                sourceFile: entry.relativePath,
              });
            }
          }
        }
      }
    } catch (err) {
      diagnostics.push({
        level: "error",
        code: "PARSE_ERROR",
        file: entry.relativePath,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Cross-join Benchling Registry / Plasmid Metadata CSV onto imported constructs
  if (metadataRows.length > 0) {
    const byName = new Map<string, CollectionMetadataRow>();
    const byId = new Map<string, CollectionMetadataRow>();
    for (const row of metadataRows) {
      byName.set(row.name.toLowerCase(), row);
      if (row.entityId) byId.set(row.entityId.toLowerCase(), row);
    }

    for (const item of constructs) {
      const c = item.construct;
      const benchTag = c.metadata.tags.find((t) => t.startsWith("benchling:"));
      const entityId = benchTag?.slice("benchling:".length).toLowerCase();
      const match =
        (entityId ? byId.get(entityId) : undefined) ??
        byName.get(c.name.toLowerCase());
      if (!match) continue;

      c.metadata.inventory = {
        ...(c.metadata.inventory ?? {}),
        ...(match.resistance ? { resistance: match.resistance } : {}),
        ...(match.strain ? { strain: match.strain } : {}),
        ...(match.boxLocation ? { boxLocation: match.boxLocation } : {}),
        ...(match.sequenceVerified ? { sequenceVerified: match.sequenceVerified } : {}),
      };
      for (const tag of match.tags) {
        if (!c.metadata.tags.includes(tag)) c.metadata.tags.push(tag);
      }
      if (match.entityId && !c.metadata.tags.includes(`benchling:${match.entityId}`)) {
        c.metadata.tags.push(`benchling:${match.entityId}`);
      }
    }
  }

  // Rewrite Benchling Notebook HTML/MD construct mentions into `[[@ConstructName]]`
  const constructNames = constructs.map((c) => c.construct.name);
  const labNotes: ImportedLabNote[] = pendingNotes.map((note) => {
    const { markdown, linkedConstructNames } = rewriteConstructLinks(
      note.rawMarkdown,
      constructNames
    );
    const folderAttachments = attachmentsByFolder.get(note.folder) ?? [];
    return {
      id: note.id,
      title: note.title,
      folder: note.folder,
      markdown,
      linkedConstructNames,
      attachments: folderAttachments,
      sourceFile: note.sourceFile,
    };
  });

  return {
    schemaVersion: "1.0.0",
    source: "benchling",
    detectedAt: new Date().toISOString(),
    constructs,
    customFeatures,
    enzymeSets: [],
    oligos,
    crisprGuides,
    labNotes,
    diagnostics,
  };
}
