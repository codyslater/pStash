/**
 * Cloning wizards, Golden Gate Potapov fidelity, domestication, PCR/SDM,
 * combinatorial batch assembly, and oligo ordering contracts.
 */

import type { Construct, Primer } from "./construct";
import type { TargetOrganism } from "./crispr";
import type { ThermoParams } from "./thermo";

export interface CloningPart {
  construct: Construct;
  /** Optional 0-indexed half-open subregion of the construct to use as the fragment. */
  start?: number;
  end?: number;
  /** Flip fragment orientation relative to the parent construct. */
  reverseComplement?: boolean;
  /** Optional explicit label used in history DAG and primer naming. */
  label?: string;
}

export interface JunctionPreview {
  index: number;
  leftPartName: string;
  rightPartName: string;
  /** Junction position (0-indexed) in the assembled product construct. */
  position: number;
  /** Overlap or scar sequence at this junction (5' -> 3'). */
  junctionSequence: string;
  /** Overlap Tm (°C) for Gibson/HiFi or overhang fidelity (0-1) for Golden Gate. */
  metricValue?: number;
  metricLabel?: string;
  /** Frame preservation check if joining coding regions. */
  inFrame?: boolean;
  warnings: string[];
}

export interface PrimerOrderEntry {
  name: string;
  sequence: string;
  length: number;
  scale: "25nm" | "100nm" | "250nm" | "1um";
  purification: "STD" | "PAGE" | "HPLC";
  tm?: number;
  gcPercent?: number;
  /** Assigned 96-well plate coordinate (e.g. "A01" .. "H12") for batch orders. */
  wellPosition?: string;
  plateNumber?: number;
  notes?: string;
}

export interface CloningResult {
  construct: Construct;
  primers: Primer[];
  primerOrders: PrimerOrderEntry[];
  junctions: JunctionPreview[];
  warnings: string[];
  /** Human-readable wet-lab bench protocol steps (Markdown). */
  protocolMarkdown: string;
  /** Optional Golden Gate fidelity report when produced by Golden Gate cloning. */
  goldenGateReport?: GoldenGateFidelityReport;
}

export interface RestrictionCloningOptions {
  vector: Construct;
  inserts: CloningPart[];
  /** Enzyme(s) cutting the vector (1 for single digest, 2 for directional double digest). */
  vectorEnzymes: string[];
  /** Enzyme(s) cutting each insert (defaults to vectorEnzymes). */
  insertEnzymes?: string[];
  /** Whether to dephosphorylate vector ends (CIP/rSAP) to suppress self-ligation warnings. */
  dephosphorylateVector?: boolean;
  productName?: string;
}

export interface GibsonOptions {
  /** Ordered fragments to assemble seamlessly into a circular (or linear) construct. */
  parts: CloningPart[];
  /** Desired overlap length in bp (default: 25, typical range 15-40). */
  overlapLength?: number;
  /** Target overlap Tm in °C (default: 52°C for NEBuilder HiFi / Gibson). */
  targetOverlapTm?: number;
  /** Target circular or linear assembled product (default: "circular"). */
  outputTopology?: "circular" | "linear";
  thermo?: ThermoParams;
  productName?: string;
}

export type GoldenGateEnzyme = "BsaI" | "BsmBI" | "BbsI" | "SapI" | "PaqCI";

export interface GoldenGateOptions {
  /** Backbone / destination construct plus ordered insert parts. */
  backbone: CloningPart;
  inserts: CloningPart[];
  enzyme: GoldenGateEnzyme;
  /** Optional explicit 4-bp (or 3-bp for SapI) overhangs at each junction. Auto-selected for max Potapov fidelity if omitted. */
  overhangs?: string[];
  /** Automatically propose/apply silent domestication for internal Type IIS sites. */
  autoDomesticate?: boolean;
  /** Host organism for codon-aware silent domestication (default: "ecoli"). */
  organism?: TargetOrganism;
  /** Optional 5' protective clamp bases upstream of the Type IIS recognition site (default: "AATG" / 4-6 nt). */
  clampLength?: number;
  thermo?: ThermoParams;
  productName?: string;
}

export interface OverhangPairScore {
  overhangA: string;
  overhangB: string;
  /** Empirical ligation count / relative frequency from Potapov/Pryor matrix. */
  ligationScore: number;
  isCognate: boolean;
}

export interface GoldenGateFidelityReport {
  enzyme: GoldenGateEnzyme;
  overhangs: string[];
  /** Overall estimated assembly fidelity (0.0 - 1.0, e.g. 0.994 = 99.4%). */
  overallFidelity: number;
  /** Per-overhang correct-ligation fidelity (0.0 - 1.0). */
  perOverhangFidelity: Record<string, number>;
  /** Full N x N mismatch heatmap matrix (rows/cols match `overhangs`). */
  heatmapMatrix: number[][];
  /** Highest-risk off-target / cross-ligation pairs. */
  crossTalkPairs: OverhangPairScore[];
  /** Detected internal Type IIS recognition sites in backbone or inserts. */
  internalSites: Array<{
    partName: string;
    position: number;
    strand: 1 | -1;
    recognitionSeq: string;
  }>;
  warnings: string[];
}

export interface DomesticationMutation {
  /** 0-indexed nucleotide position mutated. */
  position: number;
  refBase: string;
  altBase: string;
  /** Affected CDS feature name (if mutation is inside a CDS). */
  cdsName?: string;
  refCodon?: string;
  altCodon?: string;
  /** Preserved amino acid single-letter code (must match before/after for silent domestication). */
  aminoAcid?: string;
  /** Host organism codon usage frequency of replacement codon (0-1). */
  codonFrequency?: number;
  isSilent: boolean;
}

export interface DomesticationResult {
  originalConstruct: Construct;
  domesticatedConstruct: Construct;
  enzyme: string;
  organism: TargetOrganism;
  sitesRemoved: number;
  sitesRemaining: number;
  mutations: DomesticationMutation[];
  /** Guaranteed true only if every overlapping CDS translates to 100% identical amino acid sequence. */
  proteinIdentityPreserved: boolean;
  warnings: string[];
}

export interface PcrOptions {
  template: Construct;
  /** Explicit forward primer sequence OR 0-indexed start coordinate to auto-design. */
  forwardPrimer?: string;
  /** Explicit reverse primer sequence OR 0-indexed end coordinate to auto-design. */
  reversePrimer?: string;
  /** 0-indexed start coordinate when auto-designing primers. */
  targetStart?: number;
  /** 0-indexed exclusive end coordinate when auto-designing primers. */
  targetEnd?: number;
  forwardTail?: string;
  reverseTail?: string;
  thermo?: ThermoParams;
  productName?: string;
}

export interface MutagenesisOptions {
  template: Construct;
  mode: "substitution" | "insertion" | "deletion" | "codon_change";
  /** 0-indexed nucleotide start position (required for substitution/insertion/deletion). */
  position?: number;
  /** Number of bases to replace or delete (for substitution/deletion). */
  length?: number;
  /** Replacement or inserted DNA sequence (5' -> 3'). */
  newSequence?: string;
  /** CDS feature name + AA mutation string (e.g. "Y66H") for `codon_change` mode. */
  cdsFeatureName?: string;
  aaMutation?: string;
  /** Primer design strategy: Q5 back-to-back non-overlapping (default) or QuikChange overlapping. */
  strategy?: "q5_back_to_back" | "quikchange_overlapping";
  organism?: TargetOrganism;
  thermo?: ThermoParams;
  productName?: string;
}

export interface BatchSlot {
  slotName: string;
  parts: CloningPart[];
}

export interface BatchAssemblySpec {
  method: "golden_gate" | "gibson";
  backbone: CloningPart;
  slots: BatchSlot[];
  goldenGateEnzyme?: GoldenGateEnzyme;
  overlapLength?: number;
  organism?: TargetOrganism;
  thermo?: ThermoParams;
  /** Optional naming template (e.g. "{backbone}-{slot0}-{slot1}"). */
  namePrefix?: string;
}

export interface BatchAssemblyResult {
  constructs: Construct[];
  /** De-duplicated minimal primer order sheet across all combinatorial constructs. */
  deduplicatedPrimers: PrimerOrderEntry[];
  totalCombinations: number;
  /** Mean Golden Gate Potapov fidelity across all combinations (if Golden Gate). */
  meanFidelity?: number;
  warnings: string[];
  plateMapCsv: string;
}
