import type {
  Construct,
  PolymeraseId,
  Primer,
  VerificationStatus,
} from "@pstash/bio-core";
import type { RegistryEntity } from "@pstash/lims-core";

export type SidebarTab = "vault" | "oligos" | "notes";

export type ConstructExportFormat =
  | "dna"
  | "gb"
  | "ape"
  | "fasta"
  | "embl"
  | "gff3"
  | "pstash"
  | "svg";

export interface LabNote {
  id: string;
  title: string;
  content: string;
  tags: string[];
  updatedAt: string;
  linkedConstructNames?: string[];
}

export interface LeftSidebarRailProps {
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  constructs: Construct[];
  activeConstructId: string | null;
  oligos: Primer[];
  notes: LabNote[];
  activeNoteId: string | null;
  theme: "dark" | "light";
  defaultPolymerase?: PolymeraseId;
  onSelectConstruct: (id: string) => void;
  onSelectConstructRange?: (
    id: string,
    start: number,
    end: number,
    wrapsOrigin?: boolean,
  ) => void;
  onImportFiles: (files: FileList | File[]) => void;
  onCreateConstruct: () => void;
  onDeleteConstruct: (id: string) => void;
  onRenameConstruct?: (id: string, newName: string) => void;
  onDuplicateConstruct?: (id: string) => void;
  onToggleTopology?: (id: string) => void;
  onExportConstruct: (construct: Construct, format: ConstructExportFormat) => void;
  onOpenMigrationWizard: () => void;
  vaultFolderPath?: string | null;
  diskSourcesByConstructId?: Record<string, { path: string; format: string; recordIndex: number; recordName: string }>;
  onOpenVaultFolder?: () => void;
  onSaveConstructToDisk?: (constructId: string) => void;
  onAddOligo: (oligo: Primer) => void;
  onDeleteOligo: (id: string) => void;
  onSelectNote: (id: string) => void;
  onCreateNote: () => void;
  onUpdateNote: (note: LabNote) => void;
  onDeleteNote: (id: string) => void;
  onOpenConstructByName: (name: string) => void;
  registryEntities?: RegistryEntity[];
  onOpenRegistryEntity?: (entityId: string) => void;
  onOpenOrderPlanner?: () => void;
}

export interface VaultExplorerProps {
  constructs: Construct[];
  activeConstructId: string | null;
  theme: "dark" | "light";
  onSelectConstruct: (id: string) => void;
  onSelectConstructRange?: (
    id: string,
    start: number,
    end: number,
    wrapsOrigin?: boolean,
  ) => void;
  onImportFiles: (files: FileList | File[]) => void;
  onCreateConstruct: () => void;
  onDeleteConstruct: (id: string) => void;
  onRenameConstruct?: (id: string, newName: string) => void;
  onDuplicateConstruct?: (id: string) => void;
  onToggleTopology?: (id: string) => void;
  onExportConstruct: (construct: Construct, format: ConstructExportFormat) => void;
  onOpenMigrationWizard: () => void;
  vaultFolderPath?: string | null;
  diskSourcesByConstructId?: Record<string, { path: string; format: string; recordIndex: number; recordName: string }>;
  onOpenVaultFolder?: () => void;
  onSaveConstructToDisk?: (constructId: string) => void;
}

export interface OligoLibraryPanelProps {
  oligos: Primer[];
  constructs: Construct[];
  theme: "dark" | "light";
  defaultPolymerase?: PolymeraseId;
  onAddOligo: (oligo: Primer) => void;
  onDeleteOligo: (id: string) => void;
  onOpenConstructByName: (name: string) => void;
  /** Optional: shows an "Order Planner" shortcut in the toolbar. */
  onOpenOrderPlanner?: () => void;
}

export interface LabNotesPanelProps {
  notes: LabNote[];
  activeNoteId: string | null;
  constructs: Construct[];
  theme: "dark" | "light";
  onSelectNote: (id: string) => void;
  onCreateNote: () => void;
  onUpdateNote: (note: LabNote) => void;
  onDeleteNote: (id: string) => void;
  onOpenConstructByName: (name: string) => void;
  registryEntities?: RegistryEntity[];
  onOpenRegistryEntity?: (entityId: string) => void;
}

/**
 * Derive effective sequence verification status for a construct, prioritizing
 * explicit inventory metadata and falling back to attached alignment records.
 */
export function resolveVerificationStatus(construct: Construct): VerificationStatus {
  const explicit = construct.metadata.inventory?.sequenceVerified;
  if (explicit) return explicit;
  if (construct.alignments.length > 0) {
    const hasFailure = construct.alignments.some(
      (a) => !a.passed || a.variants.some((v) => v.impact !== "exact"),
    );
    return hasFailure ? "mismatches" : "verified";
  }
  return "unverified";
}

/**
 * Format construct length in bp with locale separators (e.g. `2,686 bp`).
 */
export function formatBpLength(construct: Construct): string {
  const len = construct.sequence.length.toLocaleString();
  if (construct.moleculeType === "protein") return `${len} aa`;
  if (construct.moleculeType === "ssDNA" || construct.moleculeType === "RNA") {
    return `${len} nt`;
  }
  return `${len} bp`;
}
