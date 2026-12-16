import type {
  Construct,
  CustomEnzymeSet,
  CustomFeatureEntry,
  Primer,
} from "@crackgene/bio-core";

export type InspectorTab =
  | "features"
  | "enzymes"
  | "primers"
  | "verify"
  | "crispr"
  | "codon"
  | "gel"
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
  onSelectRange: (start: number, end: number) => void;
  onUpdateConstruct: (updated: Construct) => void;
  onSelectEnzymes: (enzymes: string[]) => void;
  onAddPrimer: (primer: Primer) => void;
  onOpenConstruct?: (id: string) => void;
  onCopyCli?: (cmd: string) => void;
  onRotateOrigin?: (newOrigin: number) => void;
}

export interface RightInspectorPanelProps extends InspectorPanelProps {
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
}
