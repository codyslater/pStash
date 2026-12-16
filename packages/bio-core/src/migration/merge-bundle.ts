/**
 * Unified migration router (`migrateFromFiles`) and deterministic, idempotent
 * vault merge planner (`mergeMigrationBundle`) with skip / rename / overwrite
 * conflict strategies and dry-run preview statistics.
 */

import type { Construct } from "../types/construct";
import { detectFormat, isSnapGeneBytes } from "../parsers/detect";
import { decodeUtf8, fileExtension } from "../parsers/utils";
import { migrateApeFiles } from "./ape-migrator";
import { isZipBytes, readZipEntries } from "./archive-utils";
import { migrateBenchlingFiles } from "./benchling-migrator";
import { migrateGeneiousFiles } from "./geneious-migrator";
import { migrateSnapGeneFiles } from "./snapgene-migrator";
import type {
  CategoryMergeStats,
  ConcreteMigrationSource,
  ExistingVaultState,
  MergeBundleOptions,
  MigrateOptions,
  MigrationBundle,
  MigrationCategory,
  MigrationConflictStrategy,
  MigrationFileEntry,
  MigrationMergeResult,
} from "./types";

const ALL_CATEGORIES: readonly MigrationCategory[] = [
  "constructs",
  "customFeatures",
  "enzymeSets",
  "oligos",
  "preferences",
  "crisprGuides",
  "labNotes",
];

/** Create an empty `ExistingVaultState` snapshot. */
export function createEmptyVaultState(): ExistingVaultState {
  return {
    constructs: [],
    customFeatures: [],
    enzymeSets: [],
    oligos: [],
    crisprGuides: [],
    labNotes: [],
  };
}

/**
 * Automatically infer which legacy platform (`snapgene`, `benchling`, `ape`, `geneious`)
 * produced a given set of migration files.
 */
export function detectMigrationSource(
  entries: MigrationFileEntry[]
): ConcreteMigrationSource {
  const scores: Record<ConcreteMigrationSource, number> = {
    snapgene: 0,
    benchling: 0,
    ape: 0,
    geneious: 0,
  };

  for (const entry of entries) {
    const lower = entry.relativePath.toLowerCase();
    const ext = fileExtension(entry.relativePath);

    // Binary magic bytes first
    if (isSnapGeneBytes(entry.bytes)) {
      scores.snapgene += ext === ".ftrs" ? 10 : 5;
      continue;
    }

    if (ext === ".geneious") {
      scores.geneious += 10;
      continue;
    }

    if (ext === ".zip" && isZipBytes(entry.bytes)) {
      const det = detectFormat(entry.bytes, entry.relativePath);
      if (det.format === "geneious") {
        scores.geneious += 10;
      } else if (det.format === "benchling-zip") {
        scores.benchling += 10;
      } else {
        // Peek inside zip entries for hints
        try {
          const zEntries = readZipEntries(entry.bytes);
          for (const z of zEntries) {
            const zp = z.path.toLowerCase();
            if (zp.endsWith(".geneious")) scores.geneious += 8;
            if (zp.endsWith(".html") || zp.endsWith(".htm")) scores.benchling += 4;
            if (zp.endsWith(".csv")) scores.benchling += 3;
            if (zp.endsWith(".gb") || zp.endsWith(".gbk")) scores.benchling += 2;
            if (zp.endsWith(".dna") || zp.endsWith(".ftrs")) scores.snapgene += 5;
            if (zp.endsWith(".ape")) scores.ape += 5;
          }
        } catch {
          // ignore corrupted zip during sniff
        }
      }
      continue;
    }

    // Filename & path cues
    if (
      lower.includes("snapgene") ||
      ext === ".dna" ||
      ext === ".rna" ||
      ext === ".prot" ||
      ext === ".ftrs" ||
      lower.includes("dna files/") ||
      lower.includes("protein files/")
    ) {
      scores.snapgene += 6;
    }
    if (
      ext === ".ape" ||
      lower.includes("default_features") ||
      lower.includes("default_enzymes") ||
      lower.includes("/ape/")
    ) {
      scores.ape += 8;
    }
    if (
      lower.includes("benchling") ||
      ext === ".html" ||
      ext === ".htm"
    ) {
      scores.benchling += 5;
    }
    if (lower.includes("geneious")) {
      scores.geneious += 6;
    }

    // Content cues for text files
    if (ext === ".gb" || ext === ".gbk" || ext === ".txt" || ext === ".csv") {
      const preview = decodeUtf8(entry.bytes.subarray(0, 2048));
      if (preview.includes("/ApEinfo_")) scores.ape += 6;
      if (preview.includes("benchling") || /\bseq_[A-Za-z0-9]{6,}\b/.test(preview)) {
        scores.benchling += 6;
      }
      if (preview.includes("Geneious")) scores.geneious += 6;
      if (preview.includes("SnapGene")) scores.snapgene += 6;
    }
  }

  let best: ConcreteMigrationSource = "snapgene";
  let bestScore = -1;
  const order: ConcreteMigrationSource[] = [
    "snapgene",
    "benchling",
    "ape",
    "geneious",
  ];
  for (const src of order) {
    if (scores[src] > bestScore) {
      bestScore = scores[src];
      best = src;
    }
  }
  return best;
}

/**
 * Migrate a list of virtual file entries from SnapGene, Benchling, ApE, or Geneious
 * into a unified `MigrationBundle` (auto-detecting source when `source` is `"auto"` or omitted).
 */
export function migrateFromFiles(
  entries: MigrationFileEntry[],
  options: MigrateOptions = {}
): MigrationBundle {
  const source: ConcreteMigrationSource =
    !options.source || options.source === "auto"
      ? detectMigrationSource(entries)
      : options.source;

  switch (source) {
    case "snapgene":
      return migrateSnapGeneFiles(entries, options);
    case "benchling":
      return migrateBenchlingFiles(entries, options);
    case "ape":
      return migrateApeFiles(entries, options);
    case "geneious":
      return migrateGeneiousFiles(entries, options);
    default: {
      const exhaustive: never = source;
      throw new Error(`Unsupported migration source: ${String(exhaustive)}`);
    }
  }
}

// ============================================================================
// Idempotent Vault Merge Planner
// ============================================================================

function emptyStats(): CategoryMergeStats {
  return { imported: 0, skipped: 0, renamed: 0, overwritten: 0, failed: 0 };
}

function generateUniqueName(baseName: string, existingLowerNames: Set<string>): string {
  let n = 2;
  let candidate = `${baseName} (imported ${n})`;
  while (existingLowerNames.has(candidate.toLowerCase())) {
    n++;
    candidate = `${baseName} (imported ${n})`;
  }
  return candidate;
}

function cloneConstruct(c: Construct): Construct {
  return {
    ...c,
    features: c.features.map((f) => ({
      ...f,
      segments: f.segments.map((s) => ({ ...s })),
      ...(f.qualifiers ? { qualifiers: { ...f.qualifiers } } : {}),
    })),
    primers: c.primers.map((p) => ({ ...p })),
    history: c.history.map((h) => ({ ...h })),
    alignments: c.alignments.map((a) => ({ ...a })),
    ...(c.crisprGuides ? { crisprGuides: c.crisprGuides.map((g) => ({ ...g })) } : {}),
    metadata: {
      ...c.metadata,
      methylation: { ...c.metadata.methylation },
      tags: [...c.metadata.tags],
      ...(c.metadata.inventory ? { inventory: { ...c.metadata.inventory } } : {}),
      ...(c.metadata.preservedSnapGenePackets
        ? {
            preservedSnapGenePackets: c.metadata.preservedSnapGenePackets.map((p) => ({
              ...p,
            })),
          }
        : {}),
    },
  };
}

function cloneVaultState(state: ExistingVaultState): ExistingVaultState {
  return {
    constructs: state.constructs.map(cloneConstruct),
    customFeatures: state.customFeatures.map((f) => ({ ...f })),
    enzymeSets: state.enzymeSets.map((e) => ({
      ...e,
      enzymes: [...e.enzymes],
      unresolvedEnzymes: [...e.unresolvedEnzymes],
      ...(e.suppliers ? { suppliers: [...e.suppliers] } : {}),
    })),
    oligos: state.oligos.map((o) => ({ ...o, tags: [...o.tags] })),
    ...(state.preferences
      ? {
          preferences: {
            ...state.preferences,
            ...(state.preferences.preferredSuppliers
              ? { preferredSuppliers: [...state.preferences.preferredSuppliers] }
              : {}),
            ...(state.preferences.featureTypeColors
              ? { featureTypeColors: { ...state.preferences.featureTypeColors } }
              : {}),
          },
        }
      : {}),
    crisprGuides: state.crisprGuides.map((g) => ({
      ...g,
      guide: { ...g.guide },
    })),
    labNotes: state.labNotes.map((n) => ({
      ...n,
      linkedConstructNames: [...n.linkedConstructNames],
      attachments: n.attachments.map((a) => ({ ...a })),
    })),
  };
}

/**
 * Merge a `MigrationBundle` into an existing CrackGene vault state deterministically
 * and idempotently, honoring `conflictStrategy` (`"skip" | "rename" | "overwrite"`)
 * and `dryRun` preview mode.
 */
export function mergeMigrationBundle(
  existingState: ExistingVaultState,
  bundle: MigrationBundle,
  conflictStrategy: MigrationConflictStrategy = "skip",
  options: MergeBundleOptions = {}
): MigrationMergeResult {
  const dryRun = options.dryRun ?? false;
  const includeSet = new Set<MigrationCategory>(
    options.include ?? ALL_CATEGORIES
  );

  // Work on a deep clone so existingState is never mutated
  const working = cloneVaultState(existingState);
  const counts = {
    constructs: emptyStats(),
    customFeatures: emptyStats(),
    enzymeSets: emptyStats(),
    oligos: emptyStats(),
    preferences: { applied: false },
    crisprGuides: emptyStats(),
    labNotes: emptyStats(),
  };
  const renamedItems: Array<{
    category: MigrationCategory;
    originalName: string;
    newName: string;
  }> = [];

  // 1. Constructs (conflict key: normalized name OR identical sequence + topology)
  if (includeSet.has("constructs")) {
    const names = new Set(working.constructs.map((c) => c.name.toLowerCase()));
    for (const item of bundle.constructs) {
      const incoming = cloneConstruct(item.construct);
      const conflictIdx = working.constructs.findIndex(
        (c) =>
          c.name.toLowerCase() === incoming.name.toLowerCase() ||
          (incoming.sequence.length > 0 &&
            c.sequence === incoming.sequence &&
            c.topology === incoming.topology)
      );

      if (conflictIdx === -1) {
        working.constructs.push(incoming);
        names.add(incoming.name.toLowerCase());
        counts.constructs.imported++;
      } else if (conflictStrategy === "skip") {
        counts.constructs.skipped++;
      } else if (conflictStrategy === "overwrite") {
        working.constructs[conflictIdx] = incoming;
        counts.constructs.overwritten++;
      } else {
        const newName = generateUniqueName(incoming.name, names);
        renamedItems.push({
          category: "constructs",
          originalName: incoming.name,
          newName,
        });
        incoming.name = newName;
        incoming.id = `${incoming.id}-${working.constructs.length + 1}`;
        working.constructs.push(incoming);
        names.add(newName.toLowerCase());
        counts.constructs.renamed++;
        counts.constructs.imported++;
      }
    }
  }

  // 2. Custom Features (conflict key: normalized name + type, or identical name + sequence)
  if (includeSet.has("customFeatures")) {
    const names = new Set(working.customFeatures.map((f) => f.name.toLowerCase()));
    for (const item of bundle.customFeatures) {
      const incoming = { ...item };
      const conflictIdx = working.customFeatures.findIndex(
        (f) =>
          f.name.toLowerCase() === incoming.name.toLowerCase() ||
          (f.sequence === incoming.sequence && f.type === incoming.type)
      );

      if (conflictIdx === -1) {
        working.customFeatures.push(incoming);
        names.add(incoming.name.toLowerCase());
        counts.customFeatures.imported++;
      } else if (conflictStrategy === "skip") {
        counts.customFeatures.skipped++;
      } else if (conflictStrategy === "overwrite") {
        working.customFeatures[conflictIdx] = incoming;
        counts.customFeatures.overwritten++;
      } else {
        const newName = generateUniqueName(incoming.name, names);
        renamedItems.push({
          category: "customFeatures",
          originalName: incoming.name,
          newName,
        });
        incoming.name = newName;
        incoming.id = `${incoming.id}-${working.customFeatures.length + 1}`;
        working.customFeatures.push(incoming);
        names.add(newName.toLowerCase());
        counts.customFeatures.renamed++;
        counts.customFeatures.imported++;
      }
    }
  }

  // 3. Enzyme Sets (conflict key: normalized name)
  if (includeSet.has("enzymeSets")) {
    const names = new Set(working.enzymeSets.map((e) => e.name.toLowerCase()));
    for (const item of bundle.enzymeSets) {
      const incoming = {
        ...item,
        enzymes: [...item.enzymes],
        unresolvedEnzymes: [...item.unresolvedEnzymes],
        ...(item.suppliers ? { suppliers: [...item.suppliers] } : {}),
      };
      const conflictIdx = working.enzymeSets.findIndex(
        (e) => e.name.toLowerCase() === incoming.name.toLowerCase()
      );

      if (conflictIdx === -1) {
        working.enzymeSets.push(incoming);
        names.add(incoming.name.toLowerCase());
        counts.enzymeSets.imported++;
      } else if (conflictStrategy === "skip") {
        counts.enzymeSets.skipped++;
      } else if (conflictStrategy === "overwrite") {
        working.enzymeSets[conflictIdx] = incoming;
        counts.enzymeSets.overwritten++;
      } else {
        const newName = generateUniqueName(incoming.name, names);
        renamedItems.push({
          category: "enzymeSets",
          originalName: incoming.name,
          newName,
        });
        incoming.name = newName;
        incoming.id = `${incoming.id}-${working.enzymeSets.length + 1}`;
        working.enzymeSets.push(incoming);
        names.add(newName.toLowerCase());
        counts.enzymeSets.renamed++;
        counts.enzymeSets.imported++;
      }
    }
  }

  // 4. Oligos (conflict key: normalized name OR identical 5'->3' sequence)
  if (includeSet.has("oligos")) {
    const names = new Set(working.oligos.map((o) => o.name.toLowerCase()));
    for (const item of bundle.oligos) {
      const incoming = { ...item, tags: [...item.tags] };
      const conflictIdx = working.oligos.findIndex(
        (o) =>
          o.name.toLowerCase() === incoming.name.toLowerCase() ||
          o.sequence.toUpperCase() === incoming.sequence.toUpperCase()
      );

      if (conflictIdx === -1) {
        working.oligos.push(incoming);
        names.add(incoming.name.toLowerCase());
        counts.oligos.imported++;
      } else if (conflictStrategy === "skip") {
        counts.oligos.skipped++;
      } else if (conflictStrategy === "overwrite") {
        working.oligos[conflictIdx] = incoming;
        counts.oligos.overwritten++;
      } else {
        const newName = generateUniqueName(incoming.name, names);
        renamedItems.push({
          category: "oligos",
          originalName: incoming.name,
          newName,
        });
        incoming.name = newName;
        incoming.id = `${incoming.id}-${working.oligos.length + 1}`;
        working.oligos.push(incoming);
        names.add(newName.toLowerCase());
        counts.oligos.renamed++;
        counts.oligos.imported++;
      }
    }
  }

  // 5. Preferences
  if (includeSet.has("preferences") && bundle.preferences) {
    if (!working.preferences || conflictStrategy === "overwrite") {
      working.preferences = {
        ...(working.preferences ?? {}),
        ...bundle.preferences,
        featureTypeColors: {
          ...(working.preferences?.featureTypeColors ?? {}),
          ...(bundle.preferences.featureTypeColors ?? {}),
        },
      };
      counts.preferences.applied = true;
    } else if (conflictStrategy === "skip") {
      // Fill in only missing fields when skipping existing preferences
      working.preferences = {
        ...bundle.preferences,
        ...working.preferences,
        featureTypeColors: {
          ...(bundle.preferences.featureTypeColors ?? {}),
          ...(working.preferences.featureTypeColors ?? {}),
        },
      };
      counts.preferences.applied = true;
    } else {
      working.preferences = {
        ...working.preferences,
        ...bundle.preferences,
        featureTypeColors: {
          ...(working.preferences.featureTypeColors ?? {}),
          ...(bundle.preferences.featureTypeColors ?? {}),
        },
      };
      counts.preferences.applied = true;
    }
  }

  // 6. CRISPR Guides (conflict key: constructName + spacer + pam)
  if (includeSet.has("crisprGuides")) {
    for (const item of bundle.crisprGuides) {
      const incoming = { ...item, guide: { ...item.guide } };
      const conflictIdx = working.crisprGuides.findIndex(
        (g) =>
          (g.constructName ?? "").toLowerCase() ===
            (incoming.constructName ?? "").toLowerCase() &&
          g.guide.spacer === incoming.guide.spacer &&
          g.guide.pam === incoming.guide.pam
      );

      if (conflictIdx === -1) {
        working.crisprGuides.push(incoming);
        counts.crisprGuides.imported++;
      } else if (conflictStrategy === "skip") {
        counts.crisprGuides.skipped++;
      } else if (conflictStrategy === "overwrite") {
        working.crisprGuides[conflictIdx] = incoming;
        counts.crisprGuides.overwritten++;
      } else {
        incoming.guide.id = `${incoming.guide.id}-${working.crisprGuides.length + 1}`;
        working.crisprGuides.push(incoming);
        counts.crisprGuides.renamed++;
        counts.crisprGuides.imported++;
      }
    }
  }

  // 7. Lab Notes (conflict key: title + folder)
  if (includeSet.has("labNotes")) {
    const titles = new Set(working.labNotes.map((n) => n.title.toLowerCase()));
    for (const item of bundle.labNotes) {
      const incoming = {
        ...item,
        linkedConstructNames: [...item.linkedConstructNames],
        attachments: item.attachments.map((a) => ({ ...a })),
      };
      const conflictIdx = working.labNotes.findIndex(
        (n) =>
          n.title.toLowerCase() === incoming.title.toLowerCase() &&
          n.folder.toLowerCase() === incoming.folder.toLowerCase()
      );

      if (conflictIdx === -1) {
        working.labNotes.push(incoming);
        titles.add(incoming.title.toLowerCase());
        counts.labNotes.imported++;
      } else if (conflictStrategy === "skip") {
        counts.labNotes.skipped++;
      } else if (conflictStrategy === "overwrite") {
        working.labNotes[conflictIdx] = incoming;
        counts.labNotes.overwritten++;
      } else {
        const newTitle = generateUniqueName(incoming.title, titles);
        renamedItems.push({
          category: "labNotes",
          originalName: incoming.title,
          newName: newTitle,
        });
        incoming.title = newTitle;
        incoming.id = `${incoming.id}-${working.labNotes.length + 1}`;
        working.labNotes.push(incoming);
        titles.add(newTitle.toLowerCase());
        counts.labNotes.renamed++;
        counts.labNotes.imported++;
      }
    }
  }

  return {
    summary: {
      dryRun,
      conflictStrategy,
      source: bundle.source,
      counts,
      renamedItems,
    },
    mergedState: dryRun ? cloneVaultState(existingState) : working,
    diagnostics: [...bundle.diagnostics],
  };
}
