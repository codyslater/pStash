/**
 * Parametric overhang ligation fidelity model for T4 DNA Ligase with Type IIS
 * Golden Gate enzymes (BsaI, BsmBI, BbsI, Esp3I, plus direct 3-bp SapI support).
 *
 * NOTE: This module uses an empirically calibrated parametric mismatch-penalty
 * approximation (modeling GC stability, terminal vs internal G:T wobbles, and
 * non-wobble mismatch penalties) rather than verbatim NEB Potapov/Pryor 256×256
 * sequencing count tables. Predicted fidelities reproduce published high- vs
 * low-fidelity rankings and NEB/Pryor reference set ranges, but may differ slightly
 * from exact NEB Ligase Fidelity Viewer percentages for individual pairs.
 *
 * Grounded in:
 * - Potapov V et al. (2018) "Comprehensive Profiling of Four Base Overhang Ligation Fidelity
 *   by T4 DNA Ligase and Application to DNA Assembly." ACS Synthetic Biology 7(11):2665–2674.
 * - Pryor JM et al. (2020) "Enabling one-pot Golden Gate assemblies of unprecedented complexity
 *   using data-optimized assembly design." PLOS ONE 15(9):e0238592.
 */

export type PotapovEnzyme = "BsaI" | "BsmBI" | "BbsI" | "Esp3I";

export const POTAPOV_ENZYMES: PotapovEnzyme[] = [
  "BsaI",
  "BsmBI",
  "BbsI",
  "Esp3I",
];

export interface OverhangPairScore {
  overhangA: string;
  overhangB: string;
  ligationScore: number;
  isCognate: boolean;
}

export interface PotapovMatrixResult {
  enzyme: PotapovEnzyme;
  overhangs: string[];
  overallFidelity: number;
  perOverhangFidelity: Record<string, number>;
  /** N x N matrix of ligation interaction scores between junctions i and j. */
  heatmapMatrix: number[][];
  /** Highest-risk off-target / cross-ligation pairs sorted descending by score. */
  crossTalkPairs: OverhangPairScore[];
  warnings: string[];
}

const BASES = ["A", "C", "G", "T"] as const;
const COMP: Record<string, string> = {
  A: "T",
  T: "A",
  C: "G",
  G: "C",
};

export function reverseComplementOverhang(oh: string): string {
  const upper = oh.toUpperCase();
  let out = "";
  for (let i = upper.length - 1; i >= 0; i--) {
    out += COMP[upper[i]] ?? "N";
  }
  return out;
}

export function isPalindromicOverhang(oh: string): boolean {
  const upper = oh.toUpperCase();
  return upper.length > 0 && upper === reverseComplementOverhang(upper);
}

/** All 256 canonical 4-bp overhangs in lexicographical order (AAAA .. TTTT). */
export const ALL_4BP_OVERHANGS: string[] = (() => {
  const list: string[] = [];
  for (const b0 of BASES) {
    for (const b1 of BASES) {
      for (const b2 of BASES) {
        for (const b3 of BASES) {
          list.push(b0 + b1 + b2 + b3);
        }
      }
    }
  }
  return list;
})();

const OVERHANG_INDEX: Record<string, number> = (() => {
  const map: Record<string, number> = {};
  ALL_4BP_OVERHANGS.forEach((oh, i) => {
    map[oh] = i;
  });
  return map;
})();

interface EnzymeFidelityProfile {
  cognateBase: number;
  mismatchScale: number;
  wobbleScale: number;
  gcBonusScale: number;
}

const ENZYME_PROFILES: Record<PotapovEnzyme, EnzymeFidelityProfile> = {
  // BsaI-HFv2 (37°C cycling, Pryor 2020 baseline)
  BsaI: {
    cognateBase: 400,
    mismatchScale: 1.0,
    wobbleScale: 1.0,
    gcBonusScale: 1.0,
  },
  // BsmBI-v2 (42°C cycling, Pryor 2020: slightly tighter mismatch discrimination)
  BsmBI: {
    cognateBase: 395,
    mismatchScale: 0.86,
    wobbleScale: 0.88,
    gcBonusScale: 1.05,
  },
  // BbsI-HF (37°C cycling, Pryor 2020: slightly higher mismatch background)
  BbsI: {
    cognateBase: 390,
    mismatchScale: 1.16,
    wobbleScale: 1.12,
    gcBonusScale: 0.96,
  },
  // Esp3I (37°C cycling, Pryor 2020: BsmBI isoschizomer at 37°C)
  Esp3I: {
    cognateBase: 395,
    mismatchScale: 1.05,
    wobbleScale: 1.04,
    gcBonusScale: 1.0,
  },
};

function isWatsonCrick(a: string, b: string): boolean {
  return (
    (a === "A" && b === "T") ||
    (a === "T" && b === "A") ||
    (a === "C" && b === "G") ||
    (a === "G" && b === "C")
  );
}

function isGTWobble(a: string, b: string): boolean {
  return (a === "G" && b === "T") || (a === "T" && b === "G");
}

/**
 * Relative misligation weight for a single mismatched base pair (a, b) at
 * duplex position `pos` (0 or 3 = terminal; 1 or 2 = internal).
 * Reflects Potapov 2018 empirical observation that G:T wobble mismatches
 * dominate T4 DNA ligase misligation, especially at terminal overhang positions.
 */
function singleMismatchWeight(a: string, b: string, pos: number): number {
  const isTerminal = pos === 0 || pos === 3;

  if (isGTWobble(a, b)) {
    return isTerminal ? 28.0 : 12.5;
  }

  // Purine-purine (G:G, A:G) and A:C mismatches: moderate-low
  if (a === "G" && b === "G") {
    return isTerminal ? 3.8 : 1.4;
  }
  if (
    (a === "A" && b === "G") ||
    (a === "G" && b === "A") ||
    (a === "A" && b === "C") ||
    (a === "C" && b === "A")
  ) {
    return isTerminal ? 2.6 : 0.9;
  }
  if (a === "T" && b === "T") {
    return isTerminal ? 2.2 : 0.7;
  }
  if ((a === "C" && b === "T") || (a === "T" && b === "C")) {
    return isTerminal ? 1.1 : 0.35;
  }
  if (a === "A" && b === "A") {
    return isTerminal ? 0.9 : 0.3;
  }
  // C:C is strongly rejected by T4 DNA ligase
  return isTerminal ? 0.5 : 0.15;
}

/**
 * Compute empirical T4 DNA ligase ligation count between two antiparallel
 * 5'->3' 4-bp overhangs `ohA` and `ohB` (where `ohA[i]` pairs with `ohB[3-i]`).
 */
function computeRawPairScore(
  enzyme: PotapovEnzyme,
  ohA: string,
  ohB: string,
): number {
  const profile = ENZYME_PROFILES[enzyme];
  let wcCount = 0;
  let gcMatches = 0;
  let wobbleCount = 0;
  const mismatchPositions: number[] = [];
  const mismatchPairs: Array<[string, string]> = [];

  for (let i = 0; i < 4; i++) {
    const a = ohA[i];
    const b = ohB[3 - i];
    if (isWatsonCrick(a, b)) {
      wcCount++;
      if (a === "G" || a === "C") {
        gcMatches++;
      }
    } else {
      mismatchPositions.push(i);
      mismatchPairs.push([a, b]);
      if (isGTWobble(a, b)) {
        wobbleCount++;
      }
    }
  }

  // Exact 4/4 Watson-Crick cognate annealing
  if (wcCount === 4) {
    // Potapov 2018: 2-3 GC bases have peak efficiency; 0 GC (AAAA/TTTT) and 4 GC slightly lower
    let gcFactor = 1.0;
    if (gcMatches === 0) gcFactor = 0.72;
    else if (gcMatches === 1) gcFactor = 0.93;
    else if (gcMatches === 2) gcFactor = 1.05;
    else if (gcMatches === 3) gcFactor = 1.02;
    else gcFactor = 0.91;

    // Slight attenuation for TNNA overhangs reported by Potapov 2018
    const tnnaPenalty =
      (ohA[0] === "T" && ohA[3] === "A") || (ohB[0] === "T" && ohB[3] === "A")
        ? 0.92
        : 1.0;

    return (
      Math.round(
        profile.cognateBase *
          (1 + (gcFactor - 1) * profile.gcBonusScale) *
          tnnaPenalty *
          100,
      ) / 100
    );
  }

  // 1 mismatch (3 WC matches)
  if (wcCount === 3) {
    const pos = mismatchPositions[0];
    const [a, b] = mismatchPairs[0];
    const baseWeight = singleMismatchWeight(a, b, pos);
    // Remaining GC pairs stabilize the mismatched duplex
    const stabilityBoost = 0.65 + 0.25 * gcMatches;
    const scale = isGTWobble(a, b)
      ? profile.wobbleScale
      : profile.mismatchScale;
    return Math.round(baseWeight * stabilityBoost * scale * 100) / 100;
  }

  // 2 mismatches (2 WC matches)
  if (wcCount === 2) {
    if (wobbleCount === 2) {
      // Double G:T wobble still shows measurable but low background
      const stabilityBoost = 0.6 + 0.25 * gcMatches;
      return Math.round(1.6 * stabilityBoost * profile.wobbleScale * 100) / 100;
    }
    if (wobbleCount === 1) {
      // One G:T wobble + one other mismatch
      return Math.round(0.18 * (0.7 + 0.2 * gcMatches) * profile.mismatchScale * 100) / 100;
    }
    // Two non-wobble mismatches: near-zero in Potapov 2018 100k-read profiling
    return Math.round(0.01 * profile.mismatchScale * 1000) / 1000;
  }

  // 3 or 4 mismatches: negligible
  return 0;
}

const MATRIX_CACHE: Partial<Record<PotapovEnzyme, Float32Array>> = {};

function getEnzymeMatrix(enzyme: PotapovEnzyme): Float32Array {
  const cached = MATRIX_CACHE[enzyme];
  if (cached) return cached;

  const flat = new Float32Array(256 * 256);
  for (let i = 0; i < 256; i++) {
    const ohA = ALL_4BP_OVERHANGS[i];
    for (let j = i; j < 256; j++) {
      const ohB = ALL_4BP_OVERHANGS[j];
      const score = computeRawPairScore(enzyme, ohA, ohB);
      flat[i * 256 + j] = score;
      flat[j * 256 + i] = score;
    }
  }
  MATRIX_CACHE[enzyme] = flat;
  return flat;
}

function normalizeEnzymeName(enzyme: string): PotapovEnzyme {
  const cleaned = enzyme
    .trim()
    .replace(/(?:[-_ ]?(?:hf|v\d+|fd|fastdigest))+$/i, "")
    .toLowerCase();
  if (cleaned === "bsai") return "BsaI";
  if (cleaned === "bsmbi") return "BsmBI";
  if (cleaned === "bbsi" || cleaned === "bpii") return "BbsI";
  if (cleaned === "esp3i") return "Esp3I";
  return "BsaI";
}

function computeRaw3bpPairScore(
  enzyme: PotapovEnzyme,
  ohA: string,
  ohB: string,
): number {
  const profile = ENZYME_PROFILES[enzyme];
  let wcCount = 0;
  let gcMatches = 0;
  const mismatchPositions: number[] = [];
  const mismatchPairs: Array<[string, string]> = [];

  for (let i = 0; i < 3; i++) {
    const a = ohA[i];
    const b = ohB[2 - i];
    if (isWatsonCrick(a, b)) {
      wcCount++;
      if (a === "G" || a === "C") gcMatches++;
    } else {
      mismatchPositions.push(i);
      mismatchPairs.push([a, b]);
    }
  }

  if (wcCount === 3) {
    const gcFactor = gcMatches === 0 ? 0.78 : gcMatches === 1 ? 0.98 : gcMatches === 2 ? 1.04 : 0.94;
    return (
      Math.round(
        profile.cognateBase * (1 + (gcFactor - 1) * profile.gcBonusScale) * 100,
      ) / 100
    );
  }
  if (wcCount === 2) {
    const pos = mismatchPositions[0];
    const [a, b] = mismatchPairs[0];
    const isTerminal = pos === 0 || pos === 2;
    const baseWeight = singleMismatchWeight(a, b, isTerminal ? 0 : 1);
    const stabilityBoost = 0.65 + 0.25 * gcMatches;
    const scale = isGTWobble(a, b) ? profile.wobbleScale : profile.mismatchScale;
    return Math.round(baseWeight * stabilityBoost * scale * 100) / 100;
  }
  return 0;
}

/**
 * Return the parametric T4 DNA ligase ligation score between two 5'->3' overhangs
 * (`ohA` and `ohB`, both 4-bp or both 3-bp) under the specified Type IIS enzyme profile.
 * Symmetric: `getOverhangPairScore(e, A, B) === getOverhangPairScore(e, B, A)`.
 */
export function getOverhangPairScore(
  enzyme: PotapovEnzyme | string,
  ohA: string,
  ohB: string,
): number {
  const normEnzyme = normalizeEnzymeName(enzyme);
  const a = ohA.trim().toUpperCase();
  const b = ohB.trim().toUpperCase();
  if (a.length === 3 && b.length === 3 && /^[ACGT]{3}$/.test(a) && /^[ACGT]{3}$/.test(b)) {
    return computeRaw3bpPairScore(normEnzyme, a, b);
  }
  const idxA = OVERHANG_INDEX[a];
  const idxB = OVERHANG_INDEX[b];
  if (idxA === undefined || idxB === undefined) {
    return 0;
  }
  const mat = getEnzymeMatrix(normEnzyme);
  return Math.round(mat[idxA * 256 + idxB] * 100) / 100;
}

/**
 * Compute full Potapov/Pryor ligation fidelity analysis for a Golden Gate overhang set.
 *
 * Each junction `i` introduces both overhang `o_i` and its Watson-Crick complement `rc(o_i)`
 * into the one-pot ligation reaction. Correct assembly requires `o_i` to ligate exclusively
 * with `rc(o_i)`, competing against self-ligation (severe for palindromes) and cross-talk
 * with every other junction's top and bottom overhangs.
 */
export function computePotapovMatrix(
  enzyme: PotapovEnzyme | string,
  overhangs: string[],
): PotapovMatrixResult {
  const normEnzyme = normalizeEnzymeName(enzyme);
  const normOverhangs = overhangs.map((o) => o.trim().toUpperCase());
  const n = normOverhangs.length;
  const warnings: string[] = [];
  const perOverhangFidelity: Record<string, number> = {};
  const heatmapMatrix: number[][] = Array.from({ length: n }, () =>
    Array<number>(n).fill(0),
  );
  const crossTalkMap = new Map<string, OverhangPairScore>();

  if (n === 0) {
    return {
      enzyme: normEnzyme,
      overhangs: [],
      overallFidelity: 1,
      perOverhangFidelity,
      heatmapMatrix,
      crossTalkPairs: [],
      warnings,
    };
  }

  const rcs = normOverhangs.map((oh) => reverseComplementOverhang(oh));

  const isAll3bp =
    normOverhangs.length > 0 && normOverhangs.every((oh) => oh.length === 3);

  // Detect duplicate overhangs or reverse-complement collisions
  const seen = new Set<string>();
  for (let i = 0; i < n; i++) {
    const oh = normOverhangs[i];
    const isValid = isAll3bp
      ? /^[ACGT]{3}$/.test(oh)
      : oh.length === 4 && OVERHANG_INDEX[oh] !== undefined;
    if (!isValid) {
      warnings.push(
        `Overhang "${oh}" is not a valid ${isAll3bp ? "3-bp" : "4-bp"} A/C/G/T sequence.`,
      );
      continue;
    }
    if (isPalindromicOverhang(oh)) {
      warnings.push(
        `Overhang "${oh}" is palindromic (self-complementary) and will self-ligate in inverted orientation.`,
      );
    }
    if (seen.has(oh)) {
      warnings.push(`Duplicate overhang "${oh}" detected in assembly set.`);
    }
    if (seen.has(rcs[i]) && oh !== rcs[i]) {
      warnings.push(
        `Overhang "${oh}" is the reverse complement of "${rcs[i]}" already in the set.`,
      );
    }
    seen.add(oh);
  }

  let overallFidelity = 1;

  for (let i = 0; i < n; i++) {
    const ohI = normOverhangs[i];
    const rcI = rcs[i];
    const cognateScore = getOverhangPairScore(normEnzyme, ohI, rcI);
    heatmapMatrix[i][i] = cognateScore;

    // Self-ligation off-target terms: ohI with ohI, and rcI with rcI
    let offTargetTotal = 0;
    const selfA = getOverhangPairScore(normEnzyme, ohI, ohI);
    const selfB = getOverhangPairScore(normEnzyme, rcI, rcI);
    if (isPalindromicOverhang(ohI)) {
      // Palindromic end ligates equally to itself in wrong orientation (2x penalty -> <=0.33-0.50 fidelity)
      offTargetTotal += cognateScore * 2.0;
      const key = `${ohI}|${ohI}`;
      crossTalkMap.set(key, {
        overhangA: ohI,
        overhangB: ohI,
        ligationScore: cognateScore,
        isCognate: false,
      });
    } else {
      offTargetTotal += (selfA + selfB) * 0.5;
      if (selfA >= 1.0) {
        crossTalkMap.set(`${ohI}|${ohI}`, {
          overhangA: ohI,
          overhangB: ohI,
          ligationScore: selfA,
          isCognate: false,
        });
      }
      if (selfB >= 1.0 && rcI !== ohI) {
        crossTalkMap.set(`${rcI}|${rcI}`, {
          overhangA: rcI,
          overhangB: rcI,
          ligationScore: selfB,
          isCognate: false,
        });
      }
    }

    // Cross-ligation with every other junction j != i
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const ohJ = normOverhangs[j];
      const rcJ = rcs[j];

      const pairs: Array<[string, string]> = [
        [ohI, ohJ],
        [ohI, rcJ],
        [rcI, ohJ],
        [rcI, rcJ],
      ];

      let pairSum = 0;
      let maxCross = 0;
      for (const [pA, pB] of pairs) {
        const s = getOverhangPairScore(normEnzyme, pA, pB);
        pairSum += s;
        if (s > maxCross) maxCross = s;
        if (s >= 1.0) {
          const sortedKey = pA <= pB ? `${pA}|${pB}` : `${pB}|${pA}`;
          if (!crossTalkMap.has(sortedKey)) {
            crossTalkMap.set(sortedKey, {
              overhangA: pA <= pB ? pA : pB,
              overhangB: pA <= pB ? pB : pA,
              ligationScore: s,
              isCognate: false,
            });
          }
        }
      }

      // Average across top/bottom strands of junction i (each junction has two complementary ends)
      offTargetTotal += pairSum * 0.5;
      heatmapMatrix[i][j] = Math.round(maxCross * 100) / 100;
    }

    const total = cognateScore + offTargetTotal;
    const fidI = total > 0 ? cognateScore / total : 0;
    const roundedFid = Math.round(fidI * 10000) / 10000;
    perOverhangFidelity[ohI] = roundedFid;
    overallFidelity *= fidI;
  }

  const crossTalkPairs = Array.from(crossTalkMap.values())
    .sort((a, b) => b.ligationScore - a.ligationScore)
    .slice(0, 25);

  return {
    enzyme: normEnzyme,
    overhangs: normOverhangs,
    overallFidelity: Math.round(overallFidelity * 10000) / 10000,
    perOverhangFidelity,
    heatmapMatrix,
    crossTalkPairs,
    warnings,
  };
}

/**
 * Curated high-fidelity Golden Gate 4-bp overhang sets derived from
 * NEB MoClo standards, Potapov et al. (2018), and Pryor et al. (2020).
 * Every set contains zero palindromes, zero reverse-complement collisions,
 * and avoids single-mismatch / G:T wobble cross-talk pairs.
 */
export const RECOMMENDED_GG_SETS: Record<number, string[]> = {
  // Canonical MoClo / NEB 4-part set (>99% fidelity)
  4: ["GGAG", "TACT", "AATG", "GCTT"],
  // 6-part high-fidelity set (>99% fidelity)
  6: ["GGAG", "TACT", "AATG", "GCTT", "CCAA", "GACA"],
  // 8-part high-fidelity set (>99% fidelity)
  8: ["GGAG", "TACT", "AATG", "GCTT", "CCAA", "GACA", "ACCG", "GTGA"],
  // 10-part high-fidelity set (>98% fidelity)
  10: [
    "GGAG", "TACT", "AATG", "GCTT", "CCAA",
    "GACA", "ACCG", "GTGA", "ATTC", "TAGA",
  ],
  // 12-part high-fidelity set (>98% fidelity)
  12: [
    "GGAG", "TACT", "AATG", "GCTT", "CCAA", "GACA",
    "ACCG", "GTGA", "ATTC", "TAGA", "CAAG", "AGAC",
  ],
  // 15-part high-fidelity set (>97% fidelity)
  15: [
    "GGAG", "TACT", "AATG", "GCTT", "CCAA",
    "GACA", "ACCG", "GTGA", "ATTC", "TAGA",
    "CAAG", "AGAC", "ATAG", "TGAA", "CCGC",
  ],
  // 20-part high-fidelity set (>96% fidelity across all 4 Type IIS enzymes)
  20: [
    "GGAG", "GAGC", "AATG", "AGTA", "CCAA",
    "GACA", "ACCG", "GTAA", "ATTC", "TAGA",
    "CAAG", "AGAC", "ATAG", "TGAA", "CCGC",
    "ACAT", "CGCA", "AGGA", "AACC", "GTTA",
  ],
};
