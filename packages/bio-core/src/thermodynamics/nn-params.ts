/**
 * Nearest-neighbor DNA thermodynamic parameters, optical constants, and polymerase profiles.
 *
 * References:
 * - SantaLucia, J. Jr. (1998). "A unified view of polymer, dumbbell, and oligonucleotide DNA
 *   nearest-neighbor thermodynamics." Proc. Natl. Acad. Sci. USA 95(4):1460–1465.
 * - SantaLucia, J. Jr. & Hicks, D. (2004). "The thermodynamics of DNA structural motifs."
 *   Annu. Rev. Biophys. Biomol. Struct. 33:415–440.
 * - Breslauer, K. J. et al. (1986). "Predicting DNA duplex stability from the base sequence."
 *   Proc. Natl. Acad. Sci. USA 83(11):3746–3750.
 * - Owczarzy, R. et al. (2004). Biochemistry 43(12):3537–3554 (monovalent salt correction).
 * - Owczarzy, R. et al. (2008). Biochemistry 47(19):5336–5353 (divalent Mg2+ + mixed salt correction).
 * - Tataurov, A. V., You, Y., & Owczarzy, R. (2008). Biophys. Chem. 133:66–70 (extinction coefficients).
 */

import type { PolymeraseId, PolymeraseProfile } from "../types/thermo";

/** Thermodynamic nearest-neighbor step parameters. */
export interface NnPairParam {
  /** Enthalpy change ΔH° in kcal/mol. */
  dH: number;
  /** Entropy change ΔS° in cal/(mol·K). */
  dS: number;
}

/** Universal gas constant R in cal/(mol·K). */
export const GAS_CONSTANT_CAL = 1.98720425864083;

/** Standard 0°C in Kelvin. */
export const KELVIN_OFFSET = 273.15;

/**
 * SantaLucia (1998) unified nearest-neighbor parameters for all 16 Watson-Crick DNA dinucleotide steps
 * at 1 M NaCl. Key is the 5'->3' dinucleotide on the top strand.
 */
export const NN_PARAMS_SANTALUCIA_1998: Readonly<Record<string, NnPairParam>> = {
  AA: { dH: -7.9, dS: -22.2 },
  TT: { dH: -7.9, dS: -22.2 },
  AT: { dH: -7.2, dS: -20.4 },
  TA: { dH: -7.2, dS: -21.3 },
  CA: { dH: -8.5, dS: -22.7 },
  TG: { dH: -8.5, dS: -22.7 },
  GT: { dH: -8.4, dS: -22.4 },
  AC: { dH: -8.4, dS: -22.4 },
  CT: { dH: -7.8, dS: -21.0 },
  AG: { dH: -7.8, dS: -21.0 },
  GA: { dH: -8.2, dS: -22.2 },
  TC: { dH: -8.2, dS: -22.2 },
  CG: { dH: -10.6, dS: -27.2 },
  GC: { dH: -9.8, dS: -24.4 },
  GG: { dH: -8.0, dS: -19.9 },
  CC: { dH: -8.0, dS: -19.9 },
};

/**
 * SantaLucia (1998) duplex initiation & terminal parameters (per terminal base pair).
 * Note: Equivalent to SantaLucia & Hicks (2004) universal initiation (+0.2, -5.7)
 * plus terminal A·T penalty (+2.2, +6.9) per A/T end.
 */
export const INITIATION_SANTALUCIA_1998 = {
  /** Per-end initiation when terminal base pair is G·C. */
  terminalGC: { dH: 0.1, dS: -2.8 } as NnPairParam,
  /** Per-end initiation when terminal base pair is A·T. */
  terminalAT: { dH: 2.3, dS: 4.1 } as NnPairParam,
  /** Universal two-end helix initiation (SantaLucia & Hicks 2004 formulation). */
  universalInit: { dH: 0.2, dS: -5.7 } as NnPairParam,
  /** Per-end terminal A·T penalty relative to universal initiation. */
  terminalATPenalty: { dH: 2.2, dS: 6.9 } as NnPairParam,
  /** Entropy correction for self-complementary (palindromic) duplexes. */
  symmetryCorrection: { dH: 0.0, dS: -1.4 } as NnPairParam,
} as const;

/**
 * Breslauer (1986) nearest-neighbor parameters (used by Thermo / NEB Phusion Tm calculator).
 */
export const NN_PARAMS_BRESLAUER_1986: Readonly<Record<string, NnPairParam>> = {
  AA: { dH: -9.1, dS: -24.0 },
  TT: { dH: -9.1, dS: -24.0 },
  AT: { dH: -8.6, dS: -23.9 },
  TA: { dH: -6.0, dS: -16.9 },
  CA: { dH: -5.8, dS: -12.9 },
  TG: { dH: -5.8, dS: -12.9 },
  GT: { dH: -6.5, dS: -17.3 },
  AC: { dH: -6.5, dS: -17.3 },
  CT: { dH: -7.8, dS: -20.8 },
  AG: { dH: -7.8, dS: -20.8 },
  GA: { dH: -5.6, dS: -13.5 },
  TC: { dH: -5.6, dS: -13.5 },
  CG: { dH: -11.9, dS: -27.8 },
  GC: { dH: -11.1, dS: -26.7 },
  GG: { dH: -11.0, dS: -26.6 },
  CC: { dH: -11.0, dS: -26.6 },
};

/** Finnzymes / Thermo Phusion Breslauer helix initiation entropy (cal/(mol·K)). */
export const BRESLAUER_INITIATION: Readonly<NnPairParam> = {
  dH: 0.0,
  dS: -10.8,
};

/**
 * Owczarzy et al. (2008) Table 1 divalent Mg2+ salt-correction empirical constants.
 */
export const OWCZARZY_2008_COEFFS = {
  a: 3.92e-5,
  b: -9.11e-6,
  c: 6.26e-5,
  d: 1.42e-5,
  e: -4.82e-4,
  f: 5.25e-4,
  g: 8.31e-5,
} as const;

/**
 * SantaLucia & Hicks (2004) DNA hairpin loop destabilization free energies ΔG°_37 (kcal/mol)
 * for loop lengths 3..9 nt in 1 M NaCl. Longer loops use Jacobson-Stockmayer extrapolation.
 */
export const HAIRPIN_LOOP_DG37: Readonly<Record<number, number>> = {
  3: 3.5,
  4: 3.5,
  5: 3.3,
  6: 4.0,
  7: 4.2,
  8: 4.3,
  9: 4.5,
};

/**
 * Anhydrous free-acid ssDNA nucleotide residue molecular weights (Da, g/mol).
 * Standard unmodified 5'-OH / 3'-OH synthetic oligo MW = sum(residues) - 61.96 Da.
 */
export const SSDNA_BASE_MW_DA: Readonly<Record<string, number>> = {
  A: 313.21,
  T: 304.2,
  C: 289.18,
  G: 329.21,
};

/** Removal of terminal 5'-phosphate (-HPO3 + H) for unmodified synthetic ssDNA oligos. */
export const SSDNA_OH_CORRECTION_DA = 61.96;

/**
 * Nearest-neighbor molar extinction coefficients at 260 nm for ssDNA (L/(mol·cm)),
 * per Tataurov et al. (2008) / IDT OligoAnalyzer.
 */
export const EXTINCTION_MONOMER_260: Readonly<Record<string, number>> = {
  A: 15400,
  C: 7400,
  G: 11500,
  T: 8700,
};

export const EXTINCTION_DIMER_260: Readonly<Record<string, number>> = {
  AA: 27400,
  AC: 21200,
  AG: 25000,
  AT: 22800,
  CA: 21200,
  CC: 14600,
  CG: 18000,
  CT: 15200,
  GA: 25200,
  GC: 17600,
  GG: 21600,
  GT: 20000,
  TA: 23400,
  TC: 16200,
  TG: 19000,
  TT: 16800,
};

/** NEB Q5 High-Fidelity DNA Polymerase profile (1x Q5 Reaction Buffer). */
export const NEB_Q5: PolymeraseProfile = {
  id: "q5",
  name: "NEB Q5 High-Fidelity DNA Polymerase",
  vendor: "NEB",
  monovalentMolarityMm: 50,
  mg2MolarityMm: 2.0,
  dntpMolarityMm: 0.8,
  primerConcentrationNm: 500,
  annealingOffsetC: 1,
  maxAnnealingTempC: 72,
  extensionSecPerKb: 30,
  tmMethod: "q5_empirical",
};

/** NEB / Thermo Phusion High-Fidelity DNA Polymerase profile (1x Phusion HF Buffer). */
export const NEB_PHUSION: PolymeraseProfile = {
  id: "phusion",
  name: "NEB Phusion High-Fidelity DNA Polymerase",
  vendor: "NEB",
  monovalentMolarityMm: 50,
  mg2MolarityMm: 1.5,
  dntpMolarityMm: 0.8,
  primerConcentrationNm: 500,
  annealingOffsetC: 3,
  maxAnnealingTempC: 72,
  extensionSecPerKb: 30,
  tmMethod: "breslauer",
};

/** NEB Standard Taq / OneTaq DNA Polymerase profile (1x Standard Taq Buffer). */
export const NEB_TAQ: PolymeraseProfile = {
  id: "taq",
  name: "NEB Taq / OneTaq DNA Polymerase",
  vendor: "NEB",
  monovalentMolarityMm: 50,
  mg2MolarityMm: 1.5,
  dntpMolarityMm: 0.8,
  primerConcentrationNm: 200,
  annealingOffsetC: -5,
  maxAnnealingTempC: 68,
  extensionSecPerKb: 60,
  tmMethod: "santalucia_owczarzy",
};

/** Basic standard oligo Tm profile (50 mM Na+, 0 mM Mg2+, 250 nM oligo). */
export const BASIC: PolymeraseProfile = {
  id: "basic",
  name: "Basic Oligo (50 mM Na+)",
  vendor: "Standard",
  monovalentMolarityMm: 50,
  mg2MolarityMm: 0,
  dntpMolarityMm: 0,
  primerConcentrationNm: 250,
  annealingOffsetC: -5,
  maxAnnealingTempC: 68,
  extensionSecPerKb: 60,
  tmMethod: "santalucia_owczarzy",
};

/** Canonical map of polymerase profiles keyed by PolymeraseId. */
export const POLYMERASE_PROFILES: Readonly<Record<PolymeraseId, PolymeraseProfile>> = {
  q5: NEB_Q5,
  phusion: NEB_PHUSION,
  taq: NEB_TAQ,
  basic: BASIC,
};

/**
 * Resolve a polymerase profile by PolymeraseId or alias (e.g. "q5", "NEB_Q5", "phusion", "NEB_TAQ", "BASIC").
 */
export function getPolymeraseProfile(
  profileOrId?: PolymeraseId | PolymeraseProfile | string,
): PolymeraseProfile {
  if (!profileOrId) return NEB_Q5;
  if (typeof profileOrId !== "string") return profileOrId;
  const normalized = profileOrId.trim().toLowerCase();
  if (normalized === "q5" || normalized === "neb_q5" || normalized === "neb-q5") {
    return NEB_Q5;
  }
  if (
    normalized === "phusion" ||
    normalized === "neb_phusion" ||
    normalized === "neb-phusion"
  ) {
    return NEB_PHUSION;
  }
  if (
    normalized === "taq" ||
    normalized === "neb_taq" ||
    normalized === "neb-taq" ||
    normalized === "onetaq"
  ) {
    return NEB_TAQ;
  }
  if (normalized === "basic" || normalized === "oligo") {
    return BASIC;
  }
  return NEB_Q5;
}
