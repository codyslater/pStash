/**
 * Canonical types & OS path discovery constants for CrackGene's zero-friction
 * migration engine (SnapGene, Benchling, ApE, Geneious Prime).
 *
 * 100% pure TypeScript — zero Node `fs`/`path` imports.
 */

import type {
  Construct,
  CrisprGuide,
  FeatureType,
  Strand,
} from "../types/construct";

export type MigrationSource =
  | "snapgene"
  | "benchling"
  | "ape"
  | "geneious"
  | "auto";

export type ConcreteMigrationSource = Exclude<MigrationSource, "auto">;

export type MigrationCategory =
  | "constructs"
  | "customFeatures"
  | "enzymeSets"
  | "oligos"
  | "preferences"
  | "crisprGuides"
  | "labNotes";

export type MigrationConflictStrategy = "skip" | "rename" | "overwrite";

export interface MigrationFileEntry {
  /** Relative path inside export folder, ZIP archive, or OS app-support directory. */
  relativePath: string;
  /** Raw file bytes (binary-safe for .dna, .ftrs, .geneious, .zip, etc.). */
  bytes: Uint8Array;
  /** Optional ISO-8601 last-modified timestamp. */
  modifiedAt?: string;
}

export interface CustomFeatureEntry {
  id: string;
  name: string;
  type: FeatureType;
  /** Uppercase 5'->3' DNA/RNA or protein motif. */
  sequence: string;
  moleculeType: "DNA" | "RNA" | "protein";
  /** Normalized #RRGGBB color. */
  color: string;
  strand: Strand;
  notes?: string;
  qualifiers?: Record<string, string[]>;
  sourceFile: string;
}

export interface CustomEnzymeSet {
  id: string;
  name: string;
  /** Canonical REBASE enzyme names. */
  enzymes: string[];
  /** Names not recognized in REBASE catalog (surfaced as warnings). */
  unresolvedEnzymes: string[];
  suppliers?: string[];
  sourceFile: string;
}

export interface ImportedOligoEntry {
  id: string;
  name: string;
  /** Uppercase 5'->3' oligo sequence. */
  sequence: string;
  notes?: string;
  tmReported?: number;
  boxLocation?: string;
  registryId?: string;
  tags: string[];
  sourceFile: string;
}

export interface UserPreferencesMigration {
  defaultEnzymeSet?: string;
  preferredSuppliers?: string[];
  uniqueCuttersOnly?: boolean;
  minRecognitionLength?: number;
  showDamMethylation?: boolean;
  showDcmMethylation?: boolean;
  showCpGMethylation?: boolean;
  featureTypeColors?: Partial<Record<FeatureType, string>>;
  defaultGeneticCode?: number;
  sourceFile: string;
}

export interface ImportedLabNote {
  id: string;
  title: string;
  folder: string;
  /** Clean Markdown with construct references rewritten to `[[@ConstructName]]`. */
  markdown: string;
  linkedConstructNames: string[];
  attachments: Array<{ filename: string; bytes: Uint8Array }>;
  sourceFile: string;
}

export interface ImportedConstructEntry {
  /** Preserved collection/project subfolder path (empty string for root). */
  folder: string;
  construct: Construct;
  sourceFile: string;
  originalFormat: string;
}

export interface ImportedCrisprEntry {
  constructName?: string;
  guide: CrisprGuide;
  sourceFile: string;
}

export interface MigrationDiagnostic {
  level: "info" | "warning" | "error";
  code: string;
  file: string;
  message: string;
  guidance?: string;
}

export interface MigrationBundle {
  schemaVersion: "1.0.0";
  source: ConcreteMigrationSource;
  detectedAt: string;
  constructs: ImportedConstructEntry[];
  customFeatures: CustomFeatureEntry[];
  enzymeSets: CustomEnzymeSet[];
  oligos: ImportedOligoEntry[];
  preferences?: UserPreferencesMigration;
  crisprGuides: ImportedCrisprEntry[];
  labNotes: ImportedLabNote[];
  diagnostics: MigrationDiagnostic[];
}

export interface MigrateOptions {
  /** Source platform or `"auto"` to sniff from file contents & layout. */
  source?: MigrationSource;
  /** Also harvest embedded primers from imported constructs into `oligos`. */
  extractEmbeddedPrimers?: boolean;
  /** Optional canonical enzyme name catalog to validate enzyme sets against. */
  knownEnzymes?: Iterable<string>;
}

export interface ExistingVaultState {
  constructs: Construct[];
  customFeatures: CustomFeatureEntry[];
  enzymeSets: CustomEnzymeSet[];
  oligos: ImportedOligoEntry[];
  preferences?: UserPreferencesMigration;
  crisprGuides: ImportedCrisprEntry[];
  labNotes: ImportedLabNote[];
}

export interface CategoryMergeStats {
  imported: number;
  skipped: number;
  renamed: number;
  overwritten: number;
  failed: number;
}

export interface MigrationMergeSummary {
  dryRun: boolean;
  conflictStrategy: MigrationConflictStrategy;
  source: ConcreteMigrationSource;
  counts: {
    constructs: CategoryMergeStats;
    customFeatures: CategoryMergeStats;
    enzymeSets: CategoryMergeStats;
    oligos: CategoryMergeStats;
    preferences: { applied: boolean };
    crisprGuides: CategoryMergeStats;
    labNotes: CategoryMergeStats;
  };
  renamedItems: Array<{
    category: MigrationCategory;
    originalName: string;
    newName: string;
  }>;
}

export interface MigrationMergeResult {
  summary: MigrationMergeSummary;
  /** Resulting state (equals a clone of existingState when `dryRun: true`). */
  mergedState: ExistingVaultState;
  diagnostics: MigrationDiagnostic[];
}

export interface MergeBundleOptions {
  /** Compute exact counts and conflict plan without mutating/applying changes. */
  dryRun?: boolean;
  /** Subset of categories to merge (defaults to all categories). */
  include?: MigrationCategory[];
}

// ============================================================================
// Known OS Discovery Path Constants (Pure Data — Zero FS Access)
// ============================================================================

export interface AppPathSpec {
  kind: "preferences" | "customFeatures" | "enzymeSets" | "primers" | "dataDir";
  path: string;
  description: string;
}

export type PlatformKey = "darwin" | "win32" | "linux";

/**
 * Verified default macOS, Windows, and Linux configuration & data paths for
 * SnapGene, ApE, and Geneious Prime. Consumed by Tauri Desktop & Node CLI
 * explicit-consent auto-discovery probes.
 */
export const KnownAppPaths: Record<
  "snapgene" | "ape" | "geneious",
  Record<PlatformKey, readonly AppPathSpec[]>
> = {
  snapgene: {
    darwin: [
      {
        kind: "customFeatures",
        path: "~/Library/Application Support/SnapGene/customCommonFeatures.ftrs",
        description: "SnapGene Custom Common Features database",
      },
      {
        kind: "dataDir",
        path: "~/Library/Application Support/SnapGene/",
        description: "SnapGene Application Support directory",
      },
      {
        kind: "preferences",
        path: "~/.config/GSLBiotech/SnapGene.ini",
        description: "SnapGene Qt QSettings INI",
      },
      {
        kind: "preferences",
        path: "~/Library/Preferences/com.gslbiotech.SnapGene.plist",
        description: "SnapGene macOS Preferences plist",
      },
      {
        kind: "preferences",
        path: "~/Library/Preferences/com.snapgene.SnapGene.plist",
        description: "SnapGene (Dotmatics) macOS Preferences plist",
      },
    ],
    win32: [
      {
        kind: "customFeatures",
        path: "%APPDATA%\\SnapGene\\customCommonFeatures.ftrs",
        description: "SnapGene Custom Common Features database",
      },
      {
        kind: "dataDir",
        path: "%APPDATA%\\SnapGene\\",
        description: "SnapGene AppData directory",
      },
      {
        kind: "preferences",
        path: "%APPDATA%\\GSLBiotech\\SnapGene.ini",
        description: "SnapGene INI settings",
      },
    ],
    linux: [
      {
        kind: "customFeatures",
        path: "~/.local/share/SnapGene/customCommonFeatures.ftrs",
        description: "SnapGene Custom Common Features database",
      },
      {
        kind: "dataDir",
        path: "~/.local/share/SnapGene/",
        description: "SnapGene data directory",
      },
      {
        kind: "preferences",
        path: "~/.snapgene/SnapGene.ini",
        description: "SnapGene INI settings",
      },
      {
        kind: "preferences",
        path: "~/.config/GSLBiotech/SnapGene.ini",
        description: "SnapGene Qt QSettings INI",
      },
    ],
  },
  ape: {
    darwin: [
      {
        kind: "dataDir",
        path: "~/Library/Preferences/ApE/",
        description: "ApE Preferences & Accessory Files (Default_Features.txt, Default_Enzymes.txt)",
      },
      {
        kind: "dataDir",
        path: "~/Library/Application Support/ApE/",
        description: "ApE Application Support directory",
      },
      {
        kind: "customFeatures",
        path: "/Applications/ApE.app/Contents/Resources/Scripts/Accessory Files/Features/Default_Features.txt",
        description: "ApE bundled default features",
      },
      {
        kind: "enzymeSets",
        path: "/Applications/ApE.app/Contents/Resources/Scripts/Accessory Files/Enzymes/Default_Enzymes.txt",
        description: "ApE bundled default enzymes",
      },
    ],
    win32: [
      {
        kind: "dataDir",
        path: "%APPDATA%\\ApE\\",
        description: "ApE AppData directory",
      },
    ],
    linux: [
      {
        kind: "dataDir",
        path: "~/.ApE/",
        description: "ApE user configuration directory",
      },
    ],
  },
  geneious: {
    darwin: [
      {
        kind: "dataDir",
        path: "~/Geneious * Data/",
        description: "Geneious Prime local workspace directory",
      },
      {
        kind: "preferences",
        path: "~/Library/Application Support/Geneious/",
        description: "Geneious Prime Application Support directory",
      },
    ],
    win32: [
      {
        kind: "dataDir",
        path: "%USERPROFILE%\\Geneious * Data\\",
        description: "Geneious Prime local workspace directory",
      },
      {
        kind: "preferences",
        path: "%APPDATA%\\Geneious\\",
        description: "Geneious Prime AppData directory",
      },
    ],
    linux: [
      {
        kind: "dataDir",
        path: "~/Geneious * Data/",
        description: "Geneious Prime local workspace directory",
      },
      {
        kind: "preferences",
        path: "~/.geneious/",
        description: "Geneious Prime user config directory",
      },
    ],
  },
};
