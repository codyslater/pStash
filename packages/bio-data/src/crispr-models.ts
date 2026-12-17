/**
 * CRISPR Cas endonuclease specifications and a Doench et al. (2016)-inspired
 * linear/logistic positional on-target sgRNA efficiency heuristic (not the verbatim
 * Azimuth gradient-boosted regression tree).
 *
 * Reference:
 * - Doench JG et al. (2016) "Optimized sgRNA design to maximize activity and minimize
 *   off-target effects of CRISPR-Cas9." Nature Biotechnology 34, 184–191.
 * - Kleinstiver BP et al. (2015) / Walton RT et al. (2020, Science) for SpRY / xCas9 / Cas12a.
 */

export type CasEnzymeType =
  | "SpCas9"
  | "SaCas9"
  | "Cas12a"
  | "SpRY"
  | "xCas9"
  | "RfxCas13d"
  | "LwaCas13a"
  | "PspCas13b";

export interface CasEnzymeSpec {
  id: CasEnzymeType;
  name: string;
  targetNucleicAcid?: "DNA" | "RNA";
  pam: string;
  pamSide: "3_prime" | "5_prime";
  spacerLength: number;
  cutOffsetFromPam: number;
  /** Direct repeat sequence for RNA-targeting Cas13 orthologs (5' or 3' of spacer). */
  directRepeat?: string;
  directRepeatSide?: "5_prime" | "3_prime";
  /** Optional 5' PFS motif (e.g., "D" for PspCas13b) and 3' PFS motif(s) (e.g., ["H"] for LwaCas13a). */
  pfs5Prime?: string;
  pfs3Prime?: string[];
  /** Empirically active CBE/ABE base-editing window in 1-based protospacer coordinates [start, end]. */
  baseEditingWindow: [number, number];
  defaultCloningAdapters?: {
    vector: string;
    forwardPrefix: string;
    reversePrefix: string;
    prependGForU6: boolean;
  };
}

export const CAS_ENZYMES: Record<CasEnzymeType, CasEnzymeSpec> = {
  SpCas9: {
    id: "SpCas9",
    name: "Streptococcus pyogenes Cas9 (SpCas9)",
    pam: "NGG",
    pamSide: "3_prime",
    spacerLength: 20,
    cutOffsetFromPam: -3,
    baseEditingWindow: [4, 8],
    defaultCloningAdapters: {
      vector: "pX330_BbsI",
      forwardPrefix: "CACC",
      reversePrefix: "AAAC",
      prependGForU6: true,
    },
  },
  SaCas9: {
    id: "SaCas9",
    name: "Staphylococcus aureus Cas9 (SaCas9)",
    pam: "NNGRRT",
    pamSide: "3_prime",
    spacerLength: 21,
    cutOffsetFromPam: -3,
    baseEditingWindow: [4, 8],
    defaultCloningAdapters: {
      vector: "pX601_BsaI",
      forwardPrefix: "CACC",
      reversePrefix: "AAAC",
      prependGForU6: true,
    },
  },
  Cas12a: {
    id: "Cas12a",
    name: "Acidaminococcus/Lachnospiraceae Cas12a (Cpf1)",
    pam: "TTTV",
    pamSide: "5_prime",
    spacerLength: 23,
    cutOffsetFromPam: 18,
    baseEditingWindow: [8, 13],
    defaultCloningAdapters: {
      vector: "pY010_BsmBI",
      forwardPrefix: "AGAT",
      reversePrefix: "AAAA",
      prependGForU6: false,
    },
  },
  SpRY: {
    id: "SpRY",
    name: "Near-PAMless SpCas9 variant (SpRY)",
    pam: "NRN",
    pamSide: "3_prime",
    spacerLength: 20,
    cutOffsetFromPam: -3,
    baseEditingWindow: [4, 8],
    defaultCloningAdapters: {
      vector: "pX330_BbsI",
      forwardPrefix: "CACC",
      reversePrefix: "AAAC",
      prependGForU6: true,
    },
  },
  xCas9: {
    id: "xCas9",
    name: "Broad-PAM SpCas9 variant (xCas9 3.7)",
    targetNucleicAcid: "DNA",
    pam: "NG",
    pamSide: "3_prime",
    spacerLength: 20,
    cutOffsetFromPam: -3,
    baseEditingWindow: [4, 8],
    defaultCloningAdapters: {
      vector: "pX330_BbsI",
      forwardPrefix: "CACC",
      reversePrefix: "AAAC",
      prependGForU6: true,
    },
  },
  RfxCas13d: {
    id: "RfxCas13d",
    name: "Ruminococcus flavefaciens Cas13d (CasRx · RNA)",
    targetNucleicAcid: "RNA",
    pam: "",
    pamSide: "3_prime",
    spacerLength: 23,
    cutOffsetFromPam: 0,
    directRepeat: "AACCCCTACCAACTGGTCGGGGTTTGAAAC",
    directRepeatSide: "5_prime",
    baseEditingWindow: [15, 21],
    defaultCloningAdapters: {
      vector: "pXR003_BbsI",
      forwardPrefix: "AAAC",
      reversePrefix: "AAAA",
      prependGForU6: false,
    },
  },
  LwaCas13a: {
    id: "LwaCas13a",
    name: "Leptotrichia wadei Cas13a (RNA · 3′ H PFS)",
    targetNucleicAcid: "RNA",
    pam: "H",
    pamSide: "3_prime",
    spacerLength: 28,
    cutOffsetFromPam: 0,
    directRepeat: "GATTTAGACTACCCCAAAAACGAAGGGGACTAAAAC",
    directRepeatSide: "5_prime",
    pfs3Prime: ["H"],
    baseEditingWindow: [12, 20],
    defaultCloningAdapters: {
      vector: "pXR003_BbsI",
      forwardPrefix: "AAAC",
      reversePrefix: "AAAA",
      prependGForU6: false,
    },
  },
  PspCas13b: {
    id: "PspCas13b",
    name: "Prevotella sp. P5-125 Cas13b (RNA · 5′ D + 3′ NAN/NNA PFS)",
    targetNucleicAcid: "RNA",
    pam: "NAN",
    pamSide: "3_prime",
    spacerLength: 30,
    cutOffsetFromPam: 0,
    directRepeat: "GTTGTGGAAGGTCCAGTTTTGAGGGGCTATTACAAC",
    directRepeatSide: "3_prime",
    pfs5Prime: "D",
    pfs3Prime: ["NAN", "NNA"],
    baseEditingWindow: [14, 24],
    defaultCloningAdapters: {
      vector: "pC0043_BbsI",
      forwardPrefix: "CACC",
      reversePrefix: "CAAC",
      prependGForU6: false,
    },
  },
};

export interface CrisprCloningVectorPreset {
  id: string;
  name: string;
  enzyme: string;
  forwardPrefix: string;
  reversePrefix: string;
  prependGForU6: boolean;
}

export const CRISPR_CLONING_VECTORS: Record<string, CrisprCloningVectorPreset> = {
  pX330_BbsI: {
    id: "pX330_BbsI",
    name: "pX330 / pX458 / pX459 (BbsI)",
    enzyme: "BbsI",
    forwardPrefix: "CACC",
    reversePrefix: "AAAC",
    prependGForU6: true,
  },
  pXR003_BbsI: {
    id: "pXR003_BbsI",
    name: "pXR003 CasRx gRNA (BbsI)",
    enzyme: "BbsI",
    forwardPrefix: "AAAC",
    reversePrefix: "AAAA",
    prependGForU6: false,
  },
  pLentiRNAGuide_BsmBI: {
    id: "pLentiRNAGuide_BsmBI",
    name: "pLentiRNAGuide Cas13 (BsmBI · Addgene #138150/#138151)",
    enzyme: "BsmBI",
    forwardPrefix: "AAAC",
    reversePrefix: "AAAA",
    prependGForU6: false,
  },
  pC0043_BbsI: {
    id: "pC0043_BbsI",
    name: "pC0043 PspCas13b crRNA (BbsI · Addgene #103854)",
    enzyme: "BbsI",
    forwardPrefix: "CACC",
    reversePrefix: "CAAC",
    prependGForU6: false,
  },
  lentiCRISPRv2_BsmBI: {
    id: "lentiCRISPRv2_BsmBI",
    name: "lentiCRISPRv2 / lentiGuide-Puro (BsmBI/Esp3I)",
    enzyme: "BsmBI",
    forwardPrefix: "CACC",
    reversePrefix: "AAAC",
    prependGForU6: true,
  },
  pX601_BsaI: {
    id: "pX601_BsaI",
    name: "pX601 SaCas9 AAV (BsaI · Addgene #61591)",
    enzyme: "BsaI",
    forwardPrefix: "CACC",
    reversePrefix: "AAAC",
    prependGForU6: true,
  },
  pY010_BsmBI: {
    id: "pY010_BsmBI",
    name: "pY010 AsCas12a / Cpf1 (BsmBI · Addgene #69982)",
    enzyme: "BsmBI",
    forwardPrefix: "AGAT",
    reversePrefix: "AAAA",
    prependGForU6: false,
  },
};

export interface DoenchRs2Weights {
  /** Logistic regression intercept used by the Doench 2016-inspired 30-mer heuristic. */
  intercept: number;
  /** Window layout: [0..3]=4nt upstream, [4..23]=20nt spacer, [24..26]=PAM (NGG), [27..29]=3nt downstream. */
  contextLength: number;
  spacerOffset: number;
  spacerLength: number;
  /** Single-nucleotide positional weights indexed by 0-based position in 30-mer context. */
  singleNt: Record<number, Record<string, number>>;
  /** Dinucleotide positional weights indexed by 0-based start position in 30-mer context. */
  dinucleotide: Record<number, Record<string, number>>;
  /** GC content penalty/bonus weights on the 20-nt protospacer. */
  gc: {
    lowThreshold: number;
    highThreshold: number;
    lowSlope: number;
    highSlope: number;
    optimalBonus: number;
  };
  /** Penalty applied when spacer contains Pol III TTTT termination tract. */
  polyTPenalty: number;
}

/**
 * Doench (2014/2016)-inspired linear/logistic positional single-nucleotide and
 * dinucleotide heuristic weights over the canonical 30-nt context (not the exact
 * Azimuth gradient-boosted regression tree):
 *   indices  0..3  : 4 bp upstream of protospacer
 *   indices  4..23 : 20 bp protospacer (spacer positions 1..20)
 *   indices 24..26 : 3 bp PAM (NGG)
 *   indices 27..29 : 3 bp downstream of PAM
 */
export const DOENCH_RS2_WEIGHTS: DoenchRs2Weights = {
  intercept: 0.59763615,
  contextLength: 30,
  spacerOffset: 4,
  spacerLength: 20,
  singleNt: {
    // Upstream context (0..3)
    1: { G: -0.184, T: 0.064 },
    2: { G: -0.275, C: 0.145, A: 0.092 },
    3: { G: -0.145, C: 0.112 },
    // Protospacer positions 1..20 (context indices 4..23)
    4: { G: 0.125, T: -0.142, C: 0.045 },
    5: { A: 0.056, C: -0.072, G: 0.095 },
    6: { G: 0.088, T: -0.082 },
    7: { C: 0.074, G: -0.045 },
    8: { A: 0.062, T: -0.055 },
    9: { G: 0.084, C: 0.052, T: -0.094 },
    10: { C: 0.064, A: -0.052 },
    11: { T: -0.078, G: 0.058 },
    12: { A: 0.072, G: -0.064 },
    13: { A: 0.085, C: 0.042, T: -0.065 },
    14: { A: 0.094, G: 0.068, T: -0.098 },
    15: { G: -0.074, A: 0.082, C: 0.054 },
    16: { A: 0.118, G: 0.075, T: -0.112 },
    17: { G: 0.142, A: 0.086, C: -0.094, T: -0.126 },
    18: { A: 0.135, G: 0.092, T: -0.148 },
    // Spacer pos 16 (index 19): C strongly favored, G disfavored
    19: { C: 0.245, A: 0.078, G: -0.218, T: -0.105 },
    // Spacer pos 17 (index 20): A/C favored, T disfavored
    20: { A: 0.168, C: 0.132, G: -0.085, T: -0.214 },
    // Spacer pos 18 (index 21): C/A favored, T disfavored
    21: { C: 0.194, A: 0.124, G: -0.072, T: -0.246 },
    // Spacer pos 19 (index 22): A/G favored, T/C disfavored
    22: { A: 0.215, G: 0.168, C: -0.134, T: -0.249 },
    // Spacer pos 20 (index 23, immediately 5' of PAM): G strongly favored, C/T strongly disfavored
    23: { G: 0.528, A: 0.082, T: -0.286, C: -0.498 },
    // PAM position N (index 24): C strongly favored, T strongly disfavored
    24: { C: 0.312, G: 0.148, A: -0.042, T: -0.418 },
    // Downstream +1 after PAM (index 27): C/A favored, G disfavored
    27: { C: 0.184, A: 0.122, T: -0.044, G: -0.262 },
    // Downstream +2 (index 28)
    28: { A: 0.088, T: -0.062, G: -0.084 },
    // Downstream +3 (index 29)
    29: { C: 0.064, G: -0.072 },
  },
  dinucleotide: {
    1: { GT: -0.212, GG: -0.142 },
    2: { GC: -0.186, CA: 0.134 },
    4: { GT: -0.154, GG: 0.118, TT: -0.162 },
    10: { TT: -0.128, AA: 0.092 },
    14: { TT: -0.145, AG: 0.112 },
    16: { GT: -0.172, AA: 0.138, TT: -0.184 },
    17: { GG: 0.144, TT: -0.196, GC: 0.086 },
    18: { GT: -0.192, AC: 0.148, TT: -0.224 },
    19: { CA: 0.184, CC: 0.122, GT: -0.236, GG: -0.184 },
    20: { AC: 0.172, TT: -0.258, TG: -0.164 },
    21: { CA: 0.196, CG: 0.118, TT: -0.292, TC: -0.175 },
    22: { AG: 0.242, GG: 0.218, CC: -0.264, TC: -0.215, TT: -0.312 },
    // Spacer pos 20 + PAM N boundary (index 23..24)
    23: { GC: 0.296, GG: 0.182, GT: -0.268, CT: -0.342, CC: -0.224 },
    // Downstream of PAM (index 26..27)
    26: { GC: 0.164, GA: 0.112, GG: -0.218 },
  },
  gc: {
    lowThreshold: 0.4,
    highThreshold: 0.6,
    lowSlope: -3.2,
    highSlope: -2.8,
    optimalBonus: 0.22,
  },
  polyTPenalty: -0.85,
};

/**
 * Convenience scorer applying DOENCH_RS2_WEIGHTS to a 30-nt context (4bp upstream + 20bp spacer + 3bp PAM + 3bp downstream).
 * Returns an on-target efficacy score in [0, 100], or 0 when the context is invalid (length !== 30,
 * non-DNA characters, or missing/ambiguous bases inside the 20-nt protospacer).
 */
export function scoreDoenchRS2(seq: string): number {
  const upper = seq.trim().toUpperCase().replace(/U/g, "T");
  const w = DOENCH_RS2_WEIGHTS;
  if (upper.length !== w.contextLength) return 0;
  if (!/^[ACGTN]{30}$/.test(upper)) return 0;

  const context30 = upper;
  const spacer20 = context30.slice(w.spacerOffset, w.spacerOffset + w.spacerLength);
  if (!/^[ACGT]{20}$/.test(spacer20)) return 0;

  let score = w.intercept;

  for (let i = 0; i < 30; i++) {
    const posWeights = w.singleNt[i];
    if (posWeights) {
      const nt = context30[i];
      if (nt && posWeights[nt] !== undefined) {
        score += posWeights[nt];
      }
    }
    if (i < 29) {
      const diWeights = w.dinucleotide[i];
      if (diWeights) {
        const di = context30.slice(i, i + 2);
        if (diWeights[di] !== undefined) {
          score += diWeights[di];
        }
      }
    }
  }

  // GC content adjustment on spacer
  let gcCount = 0;
  let validLen = 0;
  for (let i = 0; i < spacer20.length; i++) {
    const b = spacer20[i];
    if (b === "G" || b === "C") {
      gcCount++;
      validLen++;
    } else if (b === "A" || b === "T") {
      validLen++;
    }
  }
  const gcFrac = validLen > 0 ? gcCount / validLen : 0.5;
  if (gcFrac < w.gc.lowThreshold) {
    score += (w.gc.lowThreshold - gcFrac) * w.gc.lowSlope;
  } else if (gcFrac > w.gc.highThreshold) {
    score += (gcFrac - w.gc.highThreshold) * w.gc.highSlope;
  } else {
    score += w.gc.optimalBonus;
  }

  if (spacer20.includes("TTTT")) {
    score += w.polyTPenalty;
  }

  const prob = 1 / (1 + Math.exp(-score));
  return Math.round(Math.max(0, Math.min(100, prob * 100)) * 10) / 10;
}
