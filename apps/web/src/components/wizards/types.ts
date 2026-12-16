import type { Construct, PolymeraseId, Primer } from "@crackgene/bio-core";

export type WizardTab =
  | "gibson"
  | "golden_gate"
  | "restriction"
  | "pcr_sdm"
  | "batch";

export interface CloningWizardModalProps {
  isOpen: boolean;
  initialTab?: WizardTab;
  initialSubMode?: "pcr" | "sdm";
  selection?: { start: number; end: number; wrapsOrigin?: boolean } | null;
  defaultPolymerase?: PolymeraseId;
  colorBlindSafe?: boolean;
  constructs: Construct[];
  activeConstruct: Construct | null;
  theme: "dark" | "light";
  onClose: () => void;
  onConstructCreated: (construct: Construct, primers?: Primer[]) => void;
  onBatchCreated?: (constructs: Construct[], primers: Primer[]) => void;
  onCopyCli?: (cmd: string) => void;
}

export interface WizardPanelProps {
  constructs: Construct[];
  activeConstruct: Construct | null;
  initialSubMode?: "pcr" | "sdm";
  selection?: { start: number; end: number; wrapsOrigin?: boolean } | null;
  defaultPolymerase?: PolymeraseId;
  colorBlindSafe?: boolean;
  theme: "dark" | "light";
  onClose: () => void;
  onConstructCreated: (construct: Construct, primers?: Primer[]) => void;
  onBatchCreated?: (constructs: Construct[], primers: Primer[]) => void;
  onCopyCli?: (cmd: string) => void;
}
