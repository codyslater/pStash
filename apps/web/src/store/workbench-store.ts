/**
 * CrackGene Workbench Zustand Store
 *
 * Manages constructs, open tabs, bidirectional selection, view/map/theme settings,
 * undo/redo history stack, oligos, Mini-ELN lab notes, custom features & enzyme sets,
 * multi-format file import/export, migration bundles, toasts, and live WS sync events.
 */

import { create } from "zustand";
import {
  type Construct,
  type CustomEnzymeSet,
  type CustomFeatureEntry,
  type ExistingVaultState,
  type MigrationBundle,
  type MigrationConflictStrategy,
  type MigrationFileEntry,
  type MigrationMergeResult,
  type PolymeraseId,
  type Primer,
  type SyncEvent,
  type VerificationReport,
  calculateTm,
  cleanPastedDna,
  createBaseConstruct,
  deleteRange,
  detectFormat,
  exportCircularMapSvg,
  exportLinearMapSvg,
  insertSequence,
  mergeMigrationBundle,
  migrateFromFiles,
  parseMultipleConstructs,
  parseTrace,
  replaceRange,
  reverseComplementConstruct,
  rotateOrigin,
  serializeConstruct,
  verifySangerTraces,
} from "@crackgene/bio-core";
import {
  PET28A_EGFP_CONSTRUCT,
  PUC19_CONSTRUCT,
  PX330_CAS9_CONSTRUCT,
} from "@crackgene/bio-core/fixtures";
import {
  DEFAULT_SEQUENCE_TRACKS,
  type SequenceTrackVisibility,
} from "../canvas";

export type ViewMode = "split" | "map" | "sequence";
export type MapMode = "circular" | "linear";
export type ThemeMode = "dark" | "light";
export type SidebarTab = "vault" | "oligos" | "notes";
export type InspectorTab =
  | "features"
  | "enzymes"
  | "primers"
  | "verify"
  | "crispr"
  | "codon"
  | "gel"
  | "history";
export type WizardTab =
  | "gibson"
  | "golden_gate"
  | "restriction"
  | "pcr_sdm"
  | "batch";
export type ExportFileFormat = "dna" | "gb" | "ape" | "fasta" | "cgene" | "svg";
export type WsBridgeStatus = "disconnected" | "connected";

export interface BaseSelection {
  start: number;
  end: number;
  wrapsOrigin?: boolean;
}

export interface LabNote {
  id: string;
  title: string;
  content: string;
  tags: string[];
  updatedAt: string;
  linkedConstructNames?: string[];
}

export interface ToastItem {
  id: string;
  kind: "info" | "success" | "warning" | "error";
  title: string;
  description?: string;
}

export interface WizardState {
  isOpen: boolean;
  tab: WizardTab;
}

interface UndoEntry {
  constructId: string;
  previous: Construct;
  summary: string;
}

const STORAGE_KEY = "crackgene.workbench.v1";
const MAX_HISTORY = 50;

export const DEFAULT_ACTIVE_ENZYMES: string[] = [
  "EcoRI",
  "BamHI",
  "HindIII",
  "NotI",
  "XhoI",
  "NdeI",
  "SalI",
  "KpnI",
  "SacI",
  "XbaI",
  "SpeI",
  "PstI",
  "NcoI",
  "BsaI",
  "BsmBI",
  "BbsI",
];

function cloneConstruct(c: Construct): Construct {
  return JSON.parse(JSON.stringify(c)) as Construct;
}

function buildStarterOligos(): Primer[] {
  const defs: Array<{
    id: string;
    name: string;
    sequence: string;
    start: number;
    end: number;
    strand: 1 | -1;
    notes: string;
  }> = [
    {
      id: "oligo-egfp-fwd",
      name: "eGFP_Fwd",
      sequence: "ATGGTGAGCAAGGGCGAGGAG",
      start: 5130,
      end: 5151,
      strand: 1,
      notes: "Amplifies eGFP 5' start codon on pET28a-eGFP",
    },
    {
      id: "oligo-egfp-rev",
      name: "eGFP_Rev",
      sequence: "TTACTTGTACAGCTCGTCCATGCC",
      start: 5826,
      end: 5850,
      strand: -1,
      notes: "Amplifies eGFP 3' stop codon on pET28a-eGFP",
    },
    {
      id: "oligo-m13-fwd",
      name: "M13_Fwd",
      sequence: "GTAAAACGACGGCCAGT",
      start: 378,
      end: 395,
      strand: 1,
      notes: "Universal M13 (-20) sequencing primer for pUC19 MCS",
    },
    {
      id: "oligo-t7-promoter",
      name: "T7_Promoter",
      sequence: "TAATACGACTCACTATAGGG",
      start: 4983,
      end: 5003,
      strand: 1,
      notes: "Standard T7 sequencing primer for pET vectors",
    },
  ];

  return defs.map((d) => {
    const tmRes = calculateTm(d.sequence, { polymerase: "q5" });
    return {
      ...d,
      tm: Number(tmRes.tm.toFixed(1)),
      tmFull: Number(tmRes.tm.toFixed(1)),
      gcPercent: Number(tmRes.gcPercent.toFixed(1)),
      color: "#14B8A6",
    };
  });
}

function buildStarterNotes(): LabNote[] {
  const now = new Date().toISOString();
  return [
    {
      id: "note-egfp-bfp-log",
      title: "eGFP → BFP (Y66H) Cloning & Verification",
      tags: ["mutagenesis", "eGFP", "expression"],
      updatedAt: now,
      linkedConstructNames: ["pET28a-eGFP", "pUC19", "pX330-Cas9"],
      content: `# eGFP Expression & Y66H Mutagenesis Log

## Objective
Verify our starter bacterial expression vector [[@pET28a-eGFP]] and prepare a site-directed mutagenesis (SDM) reaction converting chromophore **Tyr66 (TAC) → His66 (CAC)** to shift emission to blue (BFP).

## Cloning & Reference Vectors
- Expression backbone: [[@pET28a-eGFP]] (KanR, BL21(DE3), 6,052 bp)
- High-copy control / subcloning shuttle: [[@pUC19]] (AmpR, DH5α, 2,686 bp)
- Mammalian CRISPR vector for follow-up KO screens: [[@pX330-Cas9]] (dual BbsI gRNA cassette)

## Next Bench Steps
1. Run **PCR / SDM Wizard** (\`Cmd+K\` → *PCR / Mutagenesis*) on \`eGFP\` with \`Y66H\`.
2. Verify miniprep clones by dragging Sanger \`.ab1\` traces onto the **Verify** inspector tab.
3. Check NdeI/BamHI diagnostic digest in the **Gel** tab (expected ~720 bp insert + 5.3 kb backbone).
`,
    },
    {
      id: "note-golden-gate-checklist",
      title: "Golden Gate BsaI Assembly Standards",
      tags: ["golden-gate", "protocol"],
      updatedAt: now,
      linkedConstructNames: ["pUC19", "pX330-Cas9"],
      content: `# Type IIS Assembly Checklist

- Always check internal **BsaI** (\`GGTCTC\`) and **BbsI** (\`GAAGAC\`) sites before ordering primers.
- Use CrackGene's **1-Click Domestication** in the Golden Gate wizard or type \`domesticate BsaI\` in the Bio Console (\`Ctrl+\`\`).
- Target Potapov fidelity **≥ 98%** across all 4-bp overhang sets.
- Reference vectors in vault: [[@pUC19]] and [[@pX330-Cas9]].
`,
    },
  ];
}

function createStarterConstructs(): Construct[] {
  return [
    cloneConstruct(PET28A_EGFP_CONSTRUCT),
    cloneConstruct(PUC19_CONSTRUCT),
    cloneConstruct(PX330_CAS9_CONSTRUCT),
  ];
}

function extractWikilinks(markdown: string): string[] {
  const matches = new Set<string>();
  const re = /\[\[@([^\]]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    const name = m[1].trim();
    if (name) matches.add(name);
  }
  return Array.from(matches);
}

interface PersistedSnapshot {
  constructs?: Construct[];
  openTabIds?: string[];
  activeConstructId?: string | null;
  viewMode?: ViewMode;
  mapMode?: MapMode;
  theme?: ThemeMode;
  defaultPolymerase?: PolymeraseId;
  activeEnzymes?: string[];
  customFeatures?: CustomFeatureEntry[];
  customEnzymeSets?: CustomEnzymeSet[];
  oligos?: Primer[];
  notes?: LabNote[];
  activeNoteId?: string | null;
  leftSidebarOpen?: boolean;
  rightInspectorOpen?: boolean;
  rightInspectorTab?: InspectorTab;
  sidebarTab?: SidebarTab;
}

function loadPersistedState(): PersistedSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedSnapshot;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePersist(state: WorkbenchState): void {
  if (typeof window === "undefined") return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const snapshot: PersistedSnapshot = {
        constructs: state.constructs,
        openTabIds: state.openTabIds,
        activeConstructId: state.activeConstructId,
        viewMode: state.viewMode,
        mapMode: state.mapMode,
        theme: state.theme,
        defaultPolymerase: state.defaultPolymerase,
        activeEnzymes: state.activeEnzymes,
        customFeatures: state.customFeatures,
        customEnzymeSets: state.customEnzymeSets,
        oligos: state.oligos,
        notes: state.notes,
        activeNoteId: state.activeNoteId,
        leftSidebarOpen: state.leftSidebarOpen,
        rightInspectorOpen: state.rightInspectorOpen,
        rightInspectorTab: state.rightInspectorTab,
        sidebarTab: state.sidebarTab,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // Ignore storage quota errors gracefully
    }
  }, 250);
}

let themeTransitionTimer: ReturnType<typeof setTimeout> | null = null;

function applyThemeClass(theme: ThemeMode, animate = false): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (animate) {
    root.classList.add("cg-theme-transitioning");
    if (themeTransitionTimer) clearTimeout(themeTransitionTimer);
    themeTransitionTimer = setTimeout(() => {
      root.classList.remove("cg-theme-transitioning");
      themeTransitionTimer = null;
    }, 240);
  }
  if (theme === "light") {
    root.classList.remove("dark");
    root.classList.add("light");
  } else {
    root.classList.remove("light");
    root.classList.add("dark");
  }
}

function sanitizeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "construct";
}

function triggerDownload(data: string | Uint8Array, filename: string, mimeType: string): void {
  let blobPart: BlobPart;
  if (typeof data === "string") {
    blobPart = data;
  } else {
    const ab = new ArrayBuffer(data.byteLength);
    new Uint8Array(ab).set(data);
    blobPart = ab;
  }
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface WorkbenchState {
  constructs: Construct[];
  openTabIds: string[];
  activeConstructId: string | null;
  selection: BaseSelection | null;
  selectedFeatureId: string | null;
  hoverBp: number | null;
  pendingScrollBp: number | null;

  viewMode: ViewMode;
  mapMode: MapMode;
  theme: ThemeMode;
  publicationMode: boolean;
  lastSyncPulseAt: number;
  defaultPolymerase: PolymeraseId;
  activeEnzymes: string[];
  sequenceTracks: SequenceTrackVisibility;

  customFeatures: CustomFeatureEntry[];
  customEnzymeSets: CustomEnzymeSet[];
  oligos: Primer[];
  notes: LabNote[];
  activeNoteId: string | null;
  verificationReports: Record<string, VerificationReport>;

  leftSidebarOpen: boolean;
  rightInspectorOpen: boolean;
  rightInspectorTab: InspectorTab;
  sidebarTab: SidebarTab;
  terminalOpen: boolean;
  commandPaletteOpen: boolean;
  settingsOpen: boolean;
  migrationWizardOpen: boolean;
  wizardState: WizardState;

  toasts: ToastItem[];
  wsBridgeStatus: WsBridgeStatus;
  dirtyConstructIds: string[];
  undoStack: UndoEntry[];
  redoStack: UndoEntry[];

  // Actions
  selectConstruct: (id: string) => void;
  openConstructByName: (name: string) => void;
  closeTab: (id: string) => void;
  setSelection: (selection: BaseSelection | null) => void;
  selectRange: (start: number, end: number, wrapsOrigin?: boolean, scroll?: boolean) => void;
  setSelectedFeatureId: (id: string | null) => void;
  setHoverBp: (bp: number | null) => void;
  requestScrollToBp: (bp: number) => void;
  clearPendingScrollBp: () => void;

  setViewMode: (mode: ViewMode) => void;
  toggleSplitView: () => void;
  setMapMode: (mode: MapMode) => void;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  togglePublicationMode: () => void;
  setDefaultPolymerase: (pol: PolymeraseId) => void;
  setActiveEnzymes: (enzymes: string[]) => void;
  updateSequenceTracks: (patch: Partial<SequenceTrackVisibility>) => void;

  setLeftSidebarOpen: (open: boolean) => void;
  setRightInspectorOpen: (open: boolean) => void;
  setRightInspectorTab: (tab: InspectorTab) => void;
  setSidebarTab: (tab: SidebarTab) => void;
  setTerminalOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setMigrationWizardOpen: (open: boolean) => void;
  openWizard: (tab?: WizardTab) => void;
  closeWizard: () => void;

  updateConstruct: (updated: Construct, summary?: string) => void;
  addConstruct: (construct: Construct, openTab?: boolean) => void;
  addConstructsBatch: (constructs: Construct[], primers?: Primer[]) => void;
  createNewConstruct: (partial?: {
    name?: string;
    sequence?: string;
    topology?: "circular" | "linear";
  }) => Construct;
  deleteConstruct: (id: string) => void;
  rotateActiveOrigin: (newOrigin0: number) => void;
  flipActiveConstruct: () => void;
  editActiveSequence: (
    mode: "replace" | "insert" | "delete",
    start: number,
    end: number,
    rawSeq?: string,
  ) => void;
  undo: () => void;
  redo: () => void;

  addPrimerToActive: (primer: Primer) => void;
  addOligo: (oligo: Primer) => void;
  deleteOligo: (id: string) => void;

  addCustomFeature: (feature: CustomFeatureEntry) => void;
  deleteCustomFeature: (id: string) => void;
  addCustomEnzymeSet: (set: CustomEnzymeSet) => void;
  deleteCustomEnzymeSet: (id: string) => void;

  selectNote: (id: string) => void;
  createNote: () => void;
  updateNote: (note: LabNote) => void;
  deleteNote: (id: string) => void;

  importFiles: (files: FileList | File[]) => Promise<void>;
  exportConstruct: (construct: Construct, format: ExportFileFormat) => void;
  applyMigrationBundle: (
    bundle: MigrationBundle,
    conflictStrategy: MigrationConflictStrategy,
    dryRun?: boolean,
  ) => MigrationMergeResult;

  addToast: (toast: Omit<ToastItem, "id">) => void;
  dismissToast: (id: string) => void;
  setWsBridgeStatus: (status: WsBridgeStatus) => void;
  handleSyncEvent: (event: SyncEvent) => void;
  copyToClipboard: (text: string, label?: string) => void;
  resetStarterVault: () => void;
}

const persisted = loadPersistedState();
const initialConstructs =
  persisted?.constructs && persisted.constructs.length > 0
    ? persisted.constructs
    : createStarterConstructs();
const initialOpenTabIds =
  persisted?.openTabIds && persisted.openTabIds.length > 0
    ? persisted.openTabIds.filter((id) =>
        initialConstructs.some((c) => c.id === id),
      )
    : initialConstructs.slice(0, 3).map((c) => c.id);
const initialActiveId =
  persisted?.activeConstructId &&
  initialConstructs.some((c) => c.id === persisted.activeConstructId)
    ? persisted.activeConstructId
    : (initialOpenTabIds[0] ?? initialConstructs[0]?.id ?? null);
const initialNotes =
  persisted?.notes && persisted.notes.length > 0
    ? persisted.notes
    : buildStarterNotes();
const initialTheme: ThemeMode = persisted?.theme === "light" ? "light" : "dark";
applyThemeClass(initialTheme);

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  constructs: initialConstructs,
  openTabIds:
    initialOpenTabIds.length > 0
      ? initialOpenTabIds
      : initialActiveId
        ? [initialActiveId]
        : [],
  activeConstructId: initialActiveId,
  selection: null,
  selectedFeatureId: null,
  hoverBp: null,
  pendingScrollBp: null,

  viewMode: persisted?.viewMode ?? "split",
  mapMode: persisted?.mapMode ?? "circular",
  theme: initialTheme,
  publicationMode: false,
  lastSyncPulseAt: 0,
  defaultPolymerase: persisted?.defaultPolymerase ?? "q5",
  activeEnzymes:
    persisted?.activeEnzymes && persisted.activeEnzymes.length > 0
      ? persisted.activeEnzymes
      : DEFAULT_ACTIVE_ENZYMES,
  sequenceTracks: { ...DEFAULT_SEQUENCE_TRACKS },

  customFeatures: persisted?.customFeatures ?? [],
  customEnzymeSets: persisted?.customEnzymeSets ?? [],
  oligos:
    persisted?.oligos && persisted.oligos.length > 0
      ? persisted.oligos
      : buildStarterOligos(),
  notes: initialNotes,
  activeNoteId: persisted?.activeNoteId ?? initialNotes[0]?.id ?? null,
  verificationReports: {},

  leftSidebarOpen: persisted?.leftSidebarOpen ?? true,
  rightInspectorOpen: persisted?.rightInspectorOpen ?? true,
  rightInspectorTab: persisted?.rightInspectorTab ?? "features",
  sidebarTab: persisted?.sidebarTab ?? "vault",
  terminalOpen: false,
  commandPaletteOpen: false,
  settingsOpen: false,
  migrationWizardOpen: false,
  wizardState: { isOpen: false, tab: "golden_gate" },

  toasts: [],
  wsBridgeStatus: "disconnected",
  dirtyConstructIds: [],
  undoStack: [],
  redoStack: [],

  selectConstruct: (id) => {
    set((state) => {
      const target = state.constructs.find((c) => c.id === id);
      if (!target) return state;
      const openTabIds = state.openTabIds.includes(id)
        ? state.openTabIds
        : [...state.openTabIds, id];
      const next: Partial<WorkbenchState> = {
        activeConstructId: id,
        openTabIds,
        selection: null,
        selectedFeatureId: null,
        mapMode: target.topology === "linear" ? "linear" : state.mapMode,
      };
      return next;
    });
    schedulePersist(get());
  },

  openConstructByName: (name) => {
    const lower = name.trim().toLowerCase();
    const match = get().constructs.find(
      (c) =>
        c.name.toLowerCase() === lower ||
        c.id.toLowerCase() === lower ||
        c.name.toLowerCase().includes(lower),
    );
    if (match) {
      get().selectConstruct(match.id);
      get().addToast({
        kind: "info",
        title: `Opened ${match.name}`,
        description: `${match.sequence.length.toLocaleString()} bp · ${match.topology}`,
      });
    } else {
      get().addToast({
        kind: "warning",
        title: `Construct "${name}" not found in vault`,
      });
    }
  },

  closeTab: (id) => {
    set((state) => {
      const idx = state.openTabIds.indexOf(id);
      if (idx === -1) return state;
      const nextTabs = state.openTabIds.filter((tid) => tid !== id);
      let nextActive = state.activeConstructId;
      if (state.activeConstructId === id) {
        nextActive =
          nextTabs[Math.min(idx, nextTabs.length - 1)] ?? nextTabs[0] ?? null;
      }
      return {
        openTabIds: nextTabs,
        activeConstructId: nextActive,
        selection: null,
        selectedFeatureId: null,
      };
    });
    schedulePersist(get());
  },

  setSelection: (selection) => set({ selection }),

  selectRange: (start, end, wrapsOrigin, scroll = true) => {
    const active = get().constructs.find((c) => c.id === get().activeConstructId);
    const len = active?.sequence.length ?? 0;
    if (len === 0) return;
    const normStart = ((Math.floor(start) % len) + len) % len;
    let normEnd = Math.floor(end);
    if (normEnd > len) normEnd = len;
    if (normEnd < 0) normEnd = 0;
    const wraps = wrapsOrigin ?? normStart > normEnd;
    set({
      selection: { start: normStart, end: normEnd, wrapsOrigin: wraps },
      ...(scroll ? { pendingScrollBp: normStart } : {}),
    });
  },

  setSelectedFeatureId: (id) => set({ selectedFeatureId: id }),
  setHoverBp: (bp) => set({ hoverBp: bp }),
  requestScrollToBp: (bp) => set({ pendingScrollBp: bp }),
  clearPendingScrollBp: () => set({ pendingScrollBp: null }),

  setViewMode: (viewMode) => {
    set({ viewMode });
    schedulePersist(get());
  },

  toggleSplitView: () => {
    const cur = get().viewMode;
    const next: ViewMode = cur === "split" ? "map" : "split";
    set({ viewMode: next });
    schedulePersist(get());
  },

  setMapMode: (mapMode) => {
    set({ mapMode });
    schedulePersist(get());
  },

  setTheme: (theme) => {
    applyThemeClass(theme, true);
    set({ theme });
    schedulePersist(get());
  },

  toggleTheme: () => {
    const next: ThemeMode = get().theme === "dark" ? "light" : "dark";
    applyThemeClass(next, true);
    set({ theme: next });
    schedulePersist(get());
  },

  togglePublicationMode: () => {
    const next = !get().publicationMode;
    set({ publicationMode: next });
    get().addToast({
      kind: "info",
      title: next ? "Publication Mode enabled" : "Publication Mode disabled",
      description: next
        ? "Print-white vector layout with ≤10 unique cutters ready for SVG / 2× PNG export"
        : "Restored interactive workbench overlays",
    });
  },

  setDefaultPolymerase: (defaultPolymerase) => {
    set({ defaultPolymerase });
    schedulePersist(get());
  },

  setActiveEnzymes: (activeEnzymes) => {
    set({ activeEnzymes });
    schedulePersist(get());
  },

  updateSequenceTracks: (patch) =>
    set((state) => ({
      sequenceTracks: { ...state.sequenceTracks, ...patch },
    })),

  setLeftSidebarOpen: (leftSidebarOpen) => {
    set({ leftSidebarOpen });
    schedulePersist(get());
  },
  setRightInspectorOpen: (rightInspectorOpen) => {
    set({ rightInspectorOpen });
    schedulePersist(get());
  },
  setRightInspectorTab: (rightInspectorTab) => {
    set({ rightInspectorTab, rightInspectorOpen: true });
    schedulePersist(get());
  },
  setSidebarTab: (sidebarTab) => {
    set({ sidebarTab, leftSidebarOpen: true });
    schedulePersist(get());
  },
  setTerminalOpen: (terminalOpen) => set({ terminalOpen }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setMigrationWizardOpen: (migrationWizardOpen) => set({ migrationWizardOpen }),
  openWizard: (tab) =>
    set((state) => ({
      wizardState: {
        isOpen: true,
        tab: tab ?? state.wizardState.tab,
      },
    })),
  closeWizard: () =>
    set((state) => ({
      wizardState: { ...state.wizardState, isOpen: false },
    })),

  updateConstruct: (updated, summary = "Edit construct") => {
    set((state) => {
      const prev = state.constructs.find((c) => c.id === updated.id);
      if (!prev) return state;
      const stamped: Construct = {
        ...updated,
        metadata: {
          ...updated.metadata,
          updatedAt: new Date().toISOString(),
        },
      };
      const nextUndo = [
        ...state.undoStack.slice(-(MAX_HISTORY - 1)),
        { constructId: prev.id, previous: cloneConstruct(prev), summary },
      ];
      const dirtyConstructIds = state.dirtyConstructIds.includes(updated.id)
        ? state.dirtyConstructIds
        : [...state.dirtyConstructIds, updated.id];

      return {
        constructs: state.constructs.map((c) =>
          c.id === updated.id ? stamped : c,
        ),
        undoStack: nextUndo,
        redoStack: [],
        dirtyConstructIds,
      };
    });
    schedulePersist(get());
  },

  addConstruct: (construct, openTab = true) => {
    set((state) => {
      const existingIdx = state.constructs.findIndex(
        (c) => c.id === construct.id,
      );
      const constructs =
        existingIdx >= 0
          ? state.constructs.map((c, i) => (i === existingIdx ? construct : c))
          : [construct, ...state.constructs];
      const openTabIds =
        openTab && !state.openTabIds.includes(construct.id)
          ? [...state.openTabIds, construct.id]
          : state.openTabIds;
      return {
        constructs,
        openTabIds,
        ...(openTab
          ? {
              activeConstructId: construct.id,
              selection: null,
              selectedFeatureId: null,
            }
          : {}),
      };
    });
    schedulePersist(get());
  },

  addConstructsBatch: (newConstructs, primers = []) => {
    if (newConstructs.length === 0) return;
    set((state) => {
      const existingIds = new Set(state.constructs.map((c) => c.id));
      const uniqueNew = newConstructs.map((c, idx) =>
        existingIds.has(c.id)
          ? { ...c, id: `${c.id}-${Date.now()}-${idx}` }
          : c,
      );
      const first = uniqueNew[0];
      const openTabIds = state.openTabIds.includes(first.id)
        ? state.openTabIds
        : [...state.openTabIds, first.id];

      // Deduplicate incoming primers into global oligo library
      const existingSeqs = new Set(
        state.oligos.map((o) => o.sequence.toUpperCase()),
      );
      const addedOligos: Primer[] = [];
      for (const p of primers) {
        const up = p.sequence.toUpperCase();
        if (!existingSeqs.has(up)) {
          existingSeqs.add(up);
          addedOligos.push(p);
        }
      }

      return {
        constructs: [...uniqueNew, ...state.constructs],
        openTabIds,
        activeConstructId: first.id,
        oligos: [...addedOligos, ...state.oligos],
      };
    });
    schedulePersist(get());
  },

  createNewConstruct: (partial) => {
    const count = get().constructs.length + 1;
    const cleaned = partial?.sequence ? cleanPastedDna(partial.sequence, true) : null;
    const seq =
      (cleaned && cleaned.sequence.length > 0 ? cleaned.sequence : "") ||
      "ATGCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGTAA";
    const created = createBaseConstruct({
      name:
        partial?.name?.trim() ||
        cleaned?.extractedName ||
        `Untitled Construct ${count}`,
      sequence: seq,
      topology: partial?.topology ?? "linear",
      moleculeType: "dsDNA",
      description: "Created in CrackGene workbench",
      tags: ["custom"],
    });
    get().addConstruct(created, true);
    get().addToast({
      kind: "success",
      title: `Created ${created.name}`,
      description: `${created.sequence.length.toLocaleString()} bp · ${created.topology}`,
    });
    return created;
  },

  deleteConstruct: (id) => {
    const target = get().constructs.find((c) => c.id === id);
    if (!target) return;
    set((state) => {
      const constructs = state.constructs.filter((c) => c.id !== id);
      const openTabIds = state.openTabIds.filter((tid) => tid !== id);
      let activeConstructId = state.activeConstructId;
      if (activeConstructId === id) {
        activeConstructId = openTabIds[0] ?? constructs[0]?.id ?? null;
        if (activeConstructId && !openTabIds.includes(activeConstructId)) {
          openTabIds.push(activeConstructId);
        }
      }
      return {
        constructs,
        openTabIds,
        activeConstructId,
        selection: null,
        selectedFeatureId: null,
      };
    });
    get().addToast({
      kind: "info",
      title: `Deleted ${target.name}`,
    });
    schedulePersist(get());
  },

  rotateActiveOrigin: (newOrigin0) => {
    const state = get();
    const active = state.constructs.find((c) => c.id === state.activeConstructId);
    if (!active) return;
    if (active.topology !== "circular") {
      state.addToast({
        kind: "warning",
        title: "Origin rotation requires a circular construct",
      });
      return;
    }
    const len = active.sequence.length;
    if (len === 0) return;
    const norm = ((Math.floor(newOrigin0) % len) + len) % len;
    if (norm === 0) {
      state.addToast({ kind: "info", title: "Origin is already at bp 1" });
      return;
    }
    const rotated = rotateOrigin(active, norm);
    state.updateConstruct(rotated, `Set origin to bp ${norm + 1}`);
    set({ selection: null, selectedFeatureId: null });
    state.addToast({
      kind: "success",
      title: `Rotated origin to bp ${(norm + 1).toLocaleString()}`,
      description: `${active.name} now starts at previous bp ${(norm + 1).toLocaleString()}`,
    });
  },

  flipActiveConstruct: () => {
    const state = get();
    const active = state.constructs.find((c) => c.id === state.activeConstructId);
    if (!active) return;
    const flipped = reverseComplementConstruct(active);
    state.updateConstruct(flipped, "Flip construct (5'↔3' reverse complement)");
    set({ selection: null, selectedFeatureId: null });
    state.addToast({
      kind: "success",
      title: `Flipped ${active.name}`,
      description: "Reverse-complemented sequence, features, primers & annotations",
    });
  },

  editActiveSequence: (mode, start, end, rawSeq = "") => {
    const state = get();
    const active = state.constructs.find((c) => c.id === state.activeConstructId);
    if (!active) return;

    const cleaned = cleanPastedDna(rawSeq, true).sequence;
    let updated: Construct;
    let summary: string;
    let nextSelection: BaseSelection | null = null;

    if (mode === "delete") {
      if (end <= start) return;
      updated = deleteRange(active, start, end);
      summary = `Delete ${end - start} bp (${start + 1}..${end})`;
      nextSelection = null;
    } else if (mode === "insert") {
      if (!cleaned) return;
      updated = insertSequence(active, start, cleaned);
      summary = `Insert ${cleaned.length} bp at bp ${start + 1}`;
      nextSelection = { start, end: start + cleaned.length, wrapsOrigin: false };
    } else {
      if (end <= start && !cleaned) return;
      updated = replaceRange(active, start, end, cleaned);
      summary = `Replace ${end - start} bp with ${cleaned.length} bp at bp ${start + 1}`;
      nextSelection =
        cleaned.length > 0
          ? { start, end: start + cleaned.length, wrapsOrigin: false }
          : null;
    }

    state.updateConstruct(updated, summary);
    set({ selection: nextSelection, selectedFeatureId: null });
    state.addToast({
      kind: "success",
      title: summary,
      description: `${updated.sequence.length.toLocaleString()} bp total (Cmd+Z to undo)`,
    });
  },

  undo: () => {
    const state = get();
    const last = state.undoStack[state.undoStack.length - 1];
    if (!last) return;
    const current = state.constructs.find((c) => c.id === last.constructId);
    if (!current) return;

    set({
      constructs: state.constructs.map((c) =>
        c.id === last.constructId ? last.previous : c,
      ),
      undoStack: state.undoStack.slice(0, -1),
      redoStack: [
        ...state.redoStack.slice(-(MAX_HISTORY - 1)),
        {
          constructId: current.id,
          previous: cloneConstruct(current),
          summary: last.summary,
        },
      ],
    });
    get().addToast({ kind: "info", title: `Undid: ${last.summary}` });
    schedulePersist(get());
  },

  redo: () => {
    const state = get();
    const last = state.redoStack[state.redoStack.length - 1];
    if (!last) return;
    const current = state.constructs.find((c) => c.id === last.constructId);
    if (!current) return;

    set({
      constructs: state.constructs.map((c) =>
        c.id === last.constructId ? last.previous : c,
      ),
      redoStack: state.redoStack.slice(0, -1),
      undoStack: [
        ...state.undoStack.slice(-(MAX_HISTORY - 1)),
        {
          constructId: current.id,
          previous: cloneConstruct(current),
          summary: last.summary,
        },
      ],
    });
    get().addToast({ kind: "info", title: `Redid: ${last.summary}` });
    schedulePersist(get());
  },

  addPrimerToActive: (primer) => {
    const state = get();
    const active = state.constructs.find(
      (c) => c.id === state.activeConstructId,
    );
    if (!active) return;
    const updated: Construct = {
      ...active,
      primers: [...active.primers, primer],
    };
    state.updateConstruct(updated, `Add primer ${primer.name}`);
    state.addOligo(primer);
  },

  addOligo: (oligo) => {
    set((state) => {
      if (
        state.oligos.some(
          (o) =>
            o.id === oligo.id ||
            (o.name === oligo.name &&
              o.sequence.toUpperCase() === oligo.sequence.toUpperCase()),
        )
      ) {
        return state;
      }
      return { oligos: [oligo, ...state.oligos] };
    });
    schedulePersist(get());
  },

  deleteOligo: (id) => {
    set((state) => ({
      oligos: state.oligos.filter((o) => o.id !== id),
    }));
    schedulePersist(get());
  },

  addCustomFeature: (feature) => {
    set((state) => ({
      customFeatures: [feature, ...state.customFeatures],
    }));
    schedulePersist(get());
  },

  deleteCustomFeature: (id) => {
    set((state) => ({
      customFeatures: state.customFeatures.filter((f) => f.id !== id),
    }));
    schedulePersist(get());
  },

  addCustomEnzymeSet: (enzSet) => {
    set((state) => ({
      customEnzymeSets: [enzSet, ...state.customEnzymeSets],
    }));
    schedulePersist(get());
  },

  deleteCustomEnzymeSet: (id) => {
    set((state) => ({
      customEnzymeSets: state.customEnzymeSets.filter((s) => s.id !== id),
    }));
    schedulePersist(get());
  },

  selectNote: (id) => {
    set({ activeNoteId: id });
    schedulePersist(get());
  },

  createNote: () => {
    const active = get().constructs.find(
      (c) => c.id === get().activeConstructId,
    );
    const id = `note-${Date.now()}`;
    const note: LabNote = {
      id,
      title: active ? `${active.name} Experiment Notes` : "New Lab Note",
      content: active
        ? `# ${active.name} Notes\n\nWorking with [[@${active.name}]] (${active.sequence.length.toLocaleString()} bp).\n\n## Observations\n- \n`
        : "# Experiment Log\n\nLink constructs with `[[@ConstructName]]`.\n",
      tags: active ? [active.name] : ["notes"],
      updatedAt: new Date().toISOString(),
      linkedConstructNames: active ? [active.name] : [],
    };
    set((state) => ({
      notes: [note, ...state.notes],
      activeNoteId: note.id,
      sidebarTab: "notes",
      leftSidebarOpen: true,
    }));
    schedulePersist(get());
  },

  updateNote: (updated) => {
    const enriched: LabNote = {
      ...updated,
      updatedAt: new Date().toISOString(),
      linkedConstructNames: extractWikilinks(updated.content),
    };
    set((state) => ({
      notes: state.notes.map((n) => (n.id === enriched.id ? enriched : n)),
    }));
    schedulePersist(get());
  },

  deleteNote: (id) => {
    set((state) => {
      const notes = state.notes.filter((n) => n.id !== id);
      const activeNoteId =
        state.activeNoteId === id ? (notes[0]?.id ?? null) : state.activeNoteId;
      return { notes, activeNoteId };
    });
    schedulePersist(get());
  },

  importFiles: async (fileList) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const importedConstructs: Construct[] = [];
    const traceFiles: Array<{ name: string; bytes: Uint8Array }> = [];
    const migrationEntries: MigrationFileEntry[] = [];

    for (const file of files) {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const lower = file.name.toLowerCase();

      if (
        lower.endsWith(".zip") ||
        lower.endsWith(".ftrs") ||
        lower.endsWith(".ini") ||
        lower.endsWith(".plist") ||
        lower.includes("default_features") ||
        lower.includes("default_enzymes")
      ) {
        migrationEntries.push({
          relativePath:
            (file as File & { webkitRelativePath?: string })
              .webkitRelativePath || file.name,
          bytes,
          modifiedAt: new Date(file.lastModified).toISOString(),
        });
        continue;
      }

      if (
        lower.endsWith(".ab1") ||
        lower.endsWith(".abi") ||
        lower.endsWith(".scf") ||
        lower.endsWith(".ztr")
      ) {
        traceFiles.push({ name: file.name, bytes });
        continue;
      }

      try {
        const det = detectFormat(bytes, file.name);
        if (det.format === "benchling-zip") {
          migrationEntries.push({
            relativePath: file.name,
            bytes,
            modifiedAt: new Date(file.lastModified).toISOString(),
          });
          continue;
        }
        const parsed = parseMultipleConstructs(bytes, file.name);
        importedConstructs.push(...parsed);
      } catch (err) {
        get().addToast({
          kind: "error",
          title: `Failed to import ${file.name}`,
          description:
            err instanceof Error ? err.message : "Unrecognized file format",
        });
      }
    }

    if (migrationEntries.length > 0) {
      try {
        const bundle = migrateFromFiles(migrationEntries, {
          source: "auto",
          extractEmbeddedPrimers: true,
        });
        const merged = get().applyMigrationBundle(bundle, "rename", false);
        const cCount = merged.summary.counts.constructs.imported;
        const fCount = merged.summary.counts.customFeatures.imported;
        const nCount = merged.summary.counts.labNotes.imported;
        get().addToast({
          kind: "success",
          title: `Migrated ${bundle.source} archive`,
          description: `${cCount} constructs · ${fCount} custom features · ${nCount} notes`,
        });
      } catch (err) {
        get().addToast({
          kind: "error",
          title: "Archive migration failed",
          description: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (importedConstructs.length > 0) {
      get().addConstructsBatch(importedConstructs);
      get().addToast({
        kind: "success",
        title:
          importedConstructs.length === 1
            ? `Imported ${importedConstructs[0].name}`
            : `Imported ${importedConstructs.length} constructs`,
        description: `${importedConstructs[0].sequence.length.toLocaleString()} bp`,
      });
    }

    if (traceFiles.length > 0) {
      const active = get().constructs.find(
        (c) => c.id === get().activeConstructId,
      );
      if (!active) {
        get().addToast({
          kind: "warning",
          title: "Open a plasmid before verifying Sanger traces",
        });
        return;
      }
      try {
        const parsedTraces = traceFiles.map((tf) =>
          parseTrace(tf.bytes, tf.name),
        );
        const report = verifySangerTraces(active, parsedTraces);
        const updated: Construct = {
          ...active,
          alignments: [...active.alignments, ...report.alignments],
          metadata: {
            ...active.metadata,
            inventory: {
              ...active.metadata.inventory,
              sequenceVerified: report.passed ? "verified" : "mismatches",
            },
          },
        };
        get().updateConstruct(
          updated,
          `Verify with ${traceFiles.length} Sanger trace(s)`,
        );
        set((state) => ({
          verificationReports: {
            ...state.verificationReports,
            [active.id]: report,
          },
          rightInspectorTab: "verify",
          rightInspectorOpen: true,
        }));
        get().addToast({
          kind: report.passed ? "success" : "warning",
          title: report.passed
            ? `Sanger Verified (${report.coveragePercent.toFixed(1)}% cov)`
            : `Sanger Mismatches Detected (${report.variants.length})`,
          description: `${traceFiles.map((t) => t.name).join(", ")}`,
        });
      } catch (err) {
        get().addToast({
          kind: "error",
          title: "Sanger trace verification failed",
          description: err instanceof Error ? err.message : String(err),
        });
      }
    }
  },

  exportConstruct: (construct, format) => {
    const safeName = sanitizeFileName(construct.name);
    const theme = get().theme;
    const publicationMode = get().publicationMode;
    const activeEnzymes = get().activeEnzymes;
    try {
      if (format === "svg") {
        const svgTheme = publicationMode ? "light" : theme === "light" ? "light" : "dark";
        const svg =
          construct.topology === "circular" && get().mapMode === "circular"
            ? exportCircularMapSvg(construct, {
                theme: svgTheme,
                enzymes: activeEnzymes,
                ...(publicationMode ? { maxEnzymes: 10, showScaleBar: true } : {}),
              })
            : exportLinearMapSvg(construct, {
                theme: svgTheme,
                enzymes: activeEnzymes,
                ...(publicationMode ? { maxEnzymes: 10, showScaleBar: true } : {}),
              });
        triggerDownload(svg, `${safeName}.svg`, "image/svg+xml;charset=utf-8");
      } else {
        const mapFmt = format === "gb" ? "genbank" : format;
        const payload = serializeConstruct(construct, mapFmt);
        const extMap: Record<Exclude<ExportFileFormat, "svg">, string> = {
          dna: ".dna",
          gb: ".gb",
          ape: ".ape",
          fasta: ".fasta",
          cgene: ".cgene.json",
        };
        const mimeMap: Record<Exclude<ExportFileFormat, "svg">, string> = {
          dna: "application/octet-stream",
          gb: "text/plain;charset=utf-8",
          ape: "text/plain;charset=utf-8",
          fasta: "text/plain;charset=utf-8",
          cgene: "application/json;charset=utf-8",
        };
        triggerDownload(
          payload,
          `${safeName}${extMap[format]}`,
          mimeMap[format],
        );
      }
      get().addToast({
        kind: "success",
        title: `Exported ${construct.name} (.${format === "cgene" ? "cgene.json" : format})`,
      });
    } catch (err) {
      get().addToast({
        kind: "error",
        title: `Export failed`,
        description: err instanceof Error ? err.message : String(err),
      });
    }
  },

  applyMigrationBundle: (bundle, conflictStrategy, dryRun = false) => {
    const state = get();
    const existingState: ExistingVaultState = {
      constructs: state.constructs,
      customFeatures: state.customFeatures,
      enzymeSets: state.customEnzymeSets,
      oligos: state.oligos.map((o) => ({
        id: o.id,
        name: o.name,
        sequence: o.sequence,
        notes: o.notes,
        tmReported: o.tm,
        tags: [],
        sourceFile: "vault",
      })),
      crisprGuides: [],
      labNotes: state.notes.map((n) => ({
        id: n.id,
        title: n.title,
        folder: "",
        markdown: n.content,
        linkedConstructNames: n.linkedConstructNames ?? extractWikilinks(n.content),
        attachments: [],
        sourceFile: "vault",
      })),
    };

    const result = mergeMigrationBundle(existingState, bundle, conflictStrategy, {
      dryRun,
    });

    if (!dryRun) {
      const mergedConstructs = result.mergedState.constructs;
      const mergedOligos: Primer[] = result.mergedState.oligos.map((o) => {
        const existing = state.oligos.find((p) => p.id === o.id);
        if (existing) return existing;
        const tmRes = calculateTm(o.sequence, {
          polymerase: state.defaultPolymerase,
        });
        return {
          id: o.id,
          name: o.name,
          sequence: o.sequence,
          start: 0,
          end: o.sequence.length,
          strand: 1,
          tm: Number(tmRes.tm.toFixed(1)),
          gcPercent: Number(tmRes.gcPercent.toFixed(1)),
          notes: o.notes,
          color: "#14B8A6",
        };
      });
      const mergedNotes: LabNote[] = result.mergedState.labNotes.map((n) => {
        const existing = state.notes.find((ln) => ln.id === n.id);
        return {
          id: n.id,
          title: n.title,
          content: n.markdown,
          tags: existing?.tags ?? [bundle.source, "migrated"],
          updatedAt: new Date().toISOString(),
          linkedConstructNames: n.linkedConstructNames,
        };
      });

      const firstNewConstruct = bundle.constructs[0]?.construct;
      const openConstruct = firstNewConstruct
        ? mergedConstructs.find(
            (c) =>
              c.id === firstNewConstruct.id ||
              c.name === firstNewConstruct.name,
          )
        : undefined;

      set((prev) => ({
        constructs: mergedConstructs,
        customFeatures: result.mergedState.customFeatures,
        customEnzymeSets: result.mergedState.enzymeSets,
        oligos: mergedOligos,
        notes: mergedNotes,
        ...(openConstruct
          ? {
              activeConstructId: openConstruct.id,
              openTabIds: prev.openTabIds.includes(openConstruct.id)
                ? prev.openTabIds
                : [...prev.openTabIds, openConstruct.id],
            }
          : {}),
      }));
      schedulePersist(get());
    }

    return result;
  },

  addToast: (toast) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((state) => ({
      toasts: [...state.toasts.slice(-4), { ...toast, id }],
    }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 3800);
  },

  dismissToast: (id) =>
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    })),

  setWsBridgeStatus: (wsBridgeStatus) => set({ wsBridgeStatus }),

  handleSyncEvent: (event) => {
    switch (event.type) {
      case "construct.created": {
        const { construct, openInTab = true } = event.payload;
        get().addConstruct(construct, openInTab);
        set({ lastSyncPulseAt: Date.now() });
        get().addToast({
          kind: "success",
          title: `Live Sync: Created ${construct.name}`,
          description: `From ${event.source.toUpperCase()}`,
        });
        break;
      }
      case "construct.updated": {
        const { construct, summary } = event.payload;
        const exists = get().constructs.some((c) => c.id === construct.id);
        if (exists) {
          get().updateConstruct(construct, summary ?? `Synced from ${event.source}`);
        } else {
          get().addConstruct(construct, true);
        }
        set({ lastSyncPulseAt: Date.now() });
        get().addToast({
          kind: "info",
          title: `Live Sync: Updated ${construct.name}`,
          description: summary ?? `From ${event.source.toUpperCase()}`,
        });
        break;
      }
      case "construct.deleted": {
        get().deleteConstruct(event.payload.constructId);
        break;
      }
      case "construct.opened": {
        if (event.payload.constructId) {
          get().selectConstruct(event.payload.constructId);
        } else if (event.payload.filePath) {
          const base = event.payload.filePath
            .split(/[/\\]/)
            .pop()
            ?.replace(/\.[^.]+$/, "");
          if (base) get().openConstructByName(base);
        }
        break;
      }
      case "selection.changed": {
        if (event.payload.constructId === get().activeConstructId) {
          get().selectRange(event.payload.start, event.payload.end);
          set({ lastSyncPulseAt: Date.now() });
        }
        break;
      }
      case "digest.preview": {
        if (event.payload.enzymes.length > 0) {
          get().setActiveEnzymes(event.payload.enzymes);
          get().setRightInspectorTab("gel");
        }
        break;
      }
      case "verification.completed": {
        const { report } = event.payload;
        set((state) => ({
          verificationReports: {
            ...state.verificationReports,
            [report.constructId]: report,
          },
          rightInspectorTab: "verify",
          rightInspectorOpen: true,
        }));
        break;
      }
      case "workspace.reloaded":
      case "bridge.ping":
      case "bridge.pong":
        break;
    }
  },

  copyToClipboard: (text, label) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {
        // fallback ignored
      });
    }
    get().addToast({
      kind: "success",
      title: label ? `Copied ${label}` : "Copied to clipboard",
      description: text.length > 68 ? `${text.slice(0, 68)}…` : text,
    });
  },

  resetStarterVault: () => {
    const starters = createStarterConstructs();
    const notes = buildStarterNotes();
    const oligos = buildStarterOligos();
    set({
      constructs: starters,
      openTabIds: starters.map((c) => c.id),
      activeConstructId: starters[0].id,
      selection: null,
      selectedFeatureId: null,
      oligos,
      notes,
      activeNoteId: notes[0].id,
      activeEnzymes: DEFAULT_ACTIVE_ENZYMES,
      undoStack: [],
      redoStack: [],
      dirtyConstructIds: [],
    });
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(STORAGE_KEY);
    }
    get().addToast({
      kind: "info",
      title: "Reset workspace to starter plasmids",
    });
  },
}));
