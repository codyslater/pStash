import type { Construct, Primer } from "@crackgene/bio-core";

export type WizardTab =
  | "gibson"
  | "golden_gate"
  | "restriction"
  | "pcr_sdm"
  | "batch";

export interface CloningWizardModalProps {
  isOpen: boolean;
  initialTab?: WizardTab;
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
  theme: "dark" | "light";
  onClose: () => void;
  onConstructCreated: (construct: Construct, primers?: Primer[]) => void;
  onBatchCreated?: (constructs: Construct[], primers: Primer[]) => void;
  onCopyCli?: (cmd: string) => void;
}
