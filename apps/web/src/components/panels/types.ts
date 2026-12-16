import type {
  Ab1TraceData,
  Construct,
  CustomEnzymeSet,
  CustomFeatureEntry,
  PolymeraseId,
  Primer,
  VerificationReport,
} from "@pvault/bio-core";

export type InspectorTab =
  | "features"
  | "enzymes"
  | "primers"
  | "verify"
  | "crispr"
  | "codon"
  | "gel"
  | "protein"
  | "history";

export interface InspectorPanelProps {
  construct: Construct;
  allConstructs?: Construct[];
  oligos?: Primer[];
  selection: { start: number; end: number; wrapsOrigin?: boolean } | null;
  theme: "dark" | "light";
  activeEnzymes: string[];
  customFeatures?: CustomFeatureEntry[];
  customEnzymeSets?: CustomEnzymeSet[];
  defaultPolymerase?: PolymeraseId;
  colorBlindSafe?: boolean;
  storedVerificationReport?: VerificationReport | null;
  storedTraces?: Ab1TraceData[];
  onSelectRange: (start: number, end: number) => void;
  onUpdateConstruct: (updated: Construct, summary?: string) => void;
  onSelectEnzymes: (enzymes: string[]) => void;
  onAddPrimer: (primer: Primer) => void;
  onOpenConstruct?: (id: string) => void;
  onCreateConstruct?: (construct: Construct) => void;
  onLaunchCloningWizard?: (
    tab?: "gibson" | "golden_gate" | "restriction" | "pcr_sdm" | "batch" | "gateway" | "topo_ta"
  ) => void;
  onCopyCli?: (cmd: string) => void;
  onRotateOrigin?: (newOrigin: number) => void;
}

export interface RightInspectorPanelProps extends InspectorPanelProps {
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
}
