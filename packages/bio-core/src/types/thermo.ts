/**
 * Oligonucleotide thermodynamics, secondary structure, and primer design contracts.
 */

export type PolymeraseId = "q5" | "phusion" | "taq" | "basic";

export interface PolymeraseProfile {
  id: PolymeraseId;
  name: string;
  vendor: string;
  /** Default monovalent salt concentration (mM). */
  monovalentMolarityMm: number;
  /** Default divalent Mg2+ concentration (mM). */
  mg2MolarityMm: number;
  /** Default total dNTP concentration (mM). */
  dntpMolarityMm: number;
  /** Default primer concentration (nM). */
  primerConcentrationNm: number;
  /** Empirically calibrated annealing temperature offset (°C) applied to min(Tm1, Tm2). */
  annealingOffsetC: number;
  /** Maximum recommended annealing temperature (°C), e.g. 72°C for Q5/Phusion. */
  maxAnnealingTempC: number;
  /** Recommended extension rate (sec per kb). */
  extensionSecPerKb: number;
  /** Formula model used for Tm calculation. */
  tmMethod: "santalucia_owczarzy" | "q5_empirical" | "breslauer";
}

export interface ThermoParams {
  /** Polymerase profile preset (overrides default ion concentrations unless explicitly specified). */
  polymerase?: PolymeraseId;
  /** Primer concentration in nM (default: 500 nM for Q5/Phusion, 250 nM for Taq). */
  primerConcentrationNm?: number;
  /** Monovalent cation concentration [Na+ + K+] in mM (default: 50 mM). */
  monovalentMm?: number;
  /** Divalent Mg2+ concentration in mM (default: 2.0 mM for Q5, 1.5 mM for Taq). */
  mg2Mm?: number;
  /** Total dNTP concentration in mM (default: 0.8 mM = 4 x 200 uM). */
  dntpMm?: number;
  /** Reaction temperature in °C for deltaG evaluation (default: 37°C or annealing temp). */
  temperatureC?: number;
}

export interface TmResult {
  sequence: string;
  length: number;
  /** Melting temperature in °C. */
  tm: number;
  /** Basic Wallace / salt-adjusted Tm in °C for reference. */
  tmBasic: number;
  /** GC content percentage (0-100). */
  gcPercent: number;
  /** Enthalpy change ΔH° in kcal/mol. */
  deltaH: number;
  /** Entropy change ΔS° in cal/(mol·K). */
  deltaS: number;
  /** Gibbs free energy ΔG° at evaluation temperature in kcal/mol. */
  deltaG: number;
  /** Molecular weight of ssDNA oligo in Da (g/mol). */
  molecularWeightDa: number;
  /** Extinction coefficient ε260 in L/(mol·cm). */
  extinctionCoeff260: number;
  /** Whether the 3' end has a G or C clamp (1-2 G/C in last 2 bases, not >3 G/C in last 5). */
  hasGcClamp: boolean;
  /** Longest single-base homopolymer run. */
  maxHomopolymer: number;
  polymerase: PolymeraseId;
}

export interface SecondaryStructureResult {
  kind: "hairpin" | "self_dimer" | "hetero_dimer";
  /** Minimum free energy ΔG in kcal/mol (more negative = stronger undesired structure). */
  deltaG: number;
  /** Estimated melting temperature of the secondary structure in °C. */
  tm: number;
  /** Length of the longest contiguous Watson-Crick paired duplex stem. */
  stemLength: number;
  /** True if the 3' end of either primer is directly involved in base-pairing (high polymerase extension risk). */
  involves3PrimeEnd: boolean;
  /** ASCII alignment visualization of the predicted structure. */
  alignmentDiagram: string;
  /** Risk classification for wet-lab PCR reliability. */
  severity: "none" | "low" | "warning" | "critical";
}

export interface PrimerDesignOptions {
  /** 0-indexed start of region to amplify. */
  targetStart: number;
  /** 0-indexed exclusive end of region to amplify. */
  targetEnd: number;
  /** Target annealing Tm in °C (default: 62°C for Q5, 58°C for Taq). */
  targetTm?: number;
  /** Acceptable Tm tolerance ±°C (default: 3°C). */
  tmTolerance?: number;
  /** Maximum allowed Tm difference between forward and reverse primers (default: 3°C). */
  maxTmDiff?: number;
  minLength?: number;
  maxLength?: number;
  minGcPercent?: number;
  maxGcPercent?: number;
  requireGcClamp?: boolean;
  /** Optional 5' non-annealing tail for forward primer. */
  forwardTail?: string;
  /** Optional 5' non-annealing tail for reverse primer. */
  reverseTail?: string;
  /** Polymerase & salt parameters. */
  thermo?: ThermoParams;
  /** Number of ranked candidate pairs to return (default: 5). */
  maxPairs?: number;
}

export interface DesignedPrimer {
  name: string;
  /** Full 5' -> 3' primer sequence (tail + annealing region). */
  sequence: string;
  /** Annealing-only 3' portion. */
  annealingSequence: string;
  /** Non-annealing 5' tail (if any). */
  tailSequence: string;
  start: number;
  end: number;
  strand: 1 | -1;
  annealingTm: TmResult;
  fullTm: TmResult;
  hairpin: SecondaryStructureResult;
  selfDimer: SecondaryStructureResult;
  /** Number of potential off-target binding sites on the template construct. */
  offTargetBindings: number;
}

export interface PrimerPairResult {
  forward: DesignedPrimer;
  reverse: DesignedPrimer;
  /** Recommended PCR annealing temperature Ta (°C) for the selected polymerase. */
  recommendedTa: number;
  /** Expected PCR amplicon size in bp (including tails). */
  ampliconLength: number;
  /** Expected amplicon DNA sequence. */
  ampliconSequence: string;
  heteroDimer: SecondaryStructureResult;
  /** Composite quality score (0-100, higher is better). */
  score: number;
  warnings: string[];
}
