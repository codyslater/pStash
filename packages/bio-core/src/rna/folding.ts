/**
 * RNA Secondary Structure MFE Folding (Zuker-style Turner nearest-neighbor DP)
 * & mRNA / IVT Therapeutic Design (Uridine Depletion + UTR/PolyA Cassettes).
 *
 * Powers:
 * - Track D Cas13 crRNA–Direct-Repeat folding integrity & local target-RNA accessibility
 * - Track D Prime Editing epegRNA 3' motif/linker screening
 * - Track E RNA Arc Diagram Canvas (`RnaArcCanvas.tsx`) for sgRNAs, shRNAs, riboswitches, 5'-UTRs
 */

import type { TargetOrganism } from "../types/index";
import { CODON_TABLES } from "@pstash/bio-data";
import { translateDna } from "../sequence/translation";

export interface RnaBasePair {
  i: number;
  j: number;
  pair: string;
}

export interface RnaFoldResult {
  sequence: string;
  dotBracket: string;
  /** Minimum Free Energy in kcal/mol (more negative = more stable secondary structure). */
  mfeKcalMol: number;
  pairs: RnaBasePair[];
  pairedFraction: number;
  maxStemLength: number;
}

const VALID_PAIRS = new Set(["AU", "UA", "GC", "CG", "GU", "UG"]);

// Simplified Turner 2004 base-pair stacking energies (kcal/mol)
const STACK_ENERGY: Record<string, number> = {
  "GC:GC": -3.3,
  "GC:CG": -2.4,
  "CG:GC": -3.4,
  "CG:CG": -3.3,
  "GC:AU": -2.2,
  "GC:UA": -2.4,
  "CG:AU": -2.1,
  "CG:UA": -2.1,
  "AU:GC": -2.1,
  "AU:CG": -2.2,
  "UA:GC": -2.4,
  "UA:CG": -2.1,
  "AU:AU": -0.9,
  "AU:UA": -1.3,
  "UA:AU": -1.1,
  "UA:UA": -0.9,
  "GC:GU": -1.5,
  "GC:UG": -2.1,
  "CG:GU": -1.4,
  "CG:UG": -2.5,
  "GU:GC": -2.5,
  "UG:GC": -1.5,
  "GU:CG": -2.1,
  "UG:CG": -1.4,
  "AU:GU": -0.6,
  "AU:UG": -1.4,
  "UA:GU": -1.0,
  "UA:UG": -1.3,
  "GU:AU": -1.3,
  "UG:AU": -1.0,
  "GU:UA": -0.6,
  "UG:UA": -1.4,
  "GU:GU": -0.5,
  "GU:UG": -1.3,
  "UG:GU": -0.3,
  "UG:UG": -0.5,
};

const PAIR_INIT_ENERGY: Record<string, number> = {
  GC: -2.1,
  CG: -2.1,
  AU: -0.9,
  UA: -0.9,
  GU: -0.5,
  UG: -0.5,
};

function canPair(a: string, b: string): boolean {
  return VALID_PAIRS.has(a + b);
}

/**
 * Compute approximate Minimum Free Energy (MFE) RNA secondary structure using
 * dynamic programming with Turner nearest-neighbor stacking + hairpin loop initiation.
 * Capped at 320 nt for interactive <25ms latency.
 */
export function foldRnaMfe(rawSeq: string, maxLen = 320): RnaFoldResult {
  const seq = rawSeq
    .toUpperCase()
    .replace(/T/g, "U")
    .replace(/[^ACGU]/g, "")
    .slice(0, maxLen);
  const n = seq.length;
  if (n < 6) {
    return {
      sequence: seq,
      dotBracket: ".".repeat(n),
      mfeKcalMol: 0,
      pairs: [],
      pairedFraction: 0,
      maxStemLength: 0,
    };
  }

  const MIN_LOOP = 3;
  // W[i*n + j] = best MFE on [i..j], V[i*n + j] = best MFE given (i,j) paired
  const INF = 1e6;
  const W = new Float32Array(n * n);
  const V = new Float32Array(n * n).fill(INF);
  // W-table choice: -1 unpaired left, -2 unpaired right, -3 paired (enter V), >=0 bifurcation k
  const choice = new Int16Array(n * n);
  // V-table choice: 0 hairpin (empty interior), 1 stacked on V[i+1,j-1], 2 enclosed non-empty W[i+1,j-1]
  const vChoice = new Int8Array(n * n);
  // Track interior branch topology & unpaired gaps for accurate bulge / internal / multiloop penalties
  const wBranches = new Uint8Array(n * n);
  const wLeftGap = new Int16Array(n * n);
  const wRightGap = new Int16Array(n * n);
  const wUnpaired = new Int16Array(n * n);

  const idx = (i: number, j: number) => i * n + j;

  for (let span = MIN_LOOP + 1; span < n; span++) {
    for (let i = 0; i + span < n; i++) {
      const j = i + span;
      const a = seq[i];
      const b = seq[j];
      const pKey = a + b;

      if (canPair(a, b)) {
        const loopLen = j - i - 1;
        // Hairpin loop initiation penalty (Turner approximation)
        const hairpinPenalty =
          loopLen === 3 ? 5.4 : loopLen === 4 ? 5.6 : loopLen <= 6 ? 5.7 : 5.7 + 1.05 * Math.log(loopLen / 6);
        let bestV = hairpinPenalty + (PAIR_INIT_ENERGY[pKey] ?? -0.5);
        let bestVc = 0;

        // Stacked pair (i,j) enclosing (i+1, j-1)
        const innerV = V[idx(i + 1, j - 1)];
        if (innerV < INF / 2) {
          const innerKey = seq[i + 1] + seq[j - 1];
          const stack = STACK_ENERGY[`${pKey}:${innerKey}`] ?? -1.0;
          if (innerV + stack < bestV) {
            bestV = innerV + stack;
            bestVc = 1;
          }
        }

        // Bulge / internal loop or multiloop enclosed by (i,j) — ONLY valid when interior has enclosed pairs (innerW < 0)
        const innerCell = idx(i + 1, j - 1);
        const innerW = W[innerCell];
        if (innerW < 0) {
          const branches = wBranches[innerCell];
          const leftGap = wLeftGap[innerCell];
          const rightGap = wRightGap[innerCell];
          const loopSize = leftGap + rightGap;
          const closePenalty =
            pKey === "AU" || pKey === "UA" || pKey === "GU" || pKey === "UG"
              ? 0.7
              : 0;
          let loopPenalty = Infinity;

          if (branches >= 2) {
            loopPenalty =
              4.6 + 0.4 * (branches + 1) + 0.2 * Math.min(20, wUnpaired[innerCell]) + closePenalty;
          } else if (branches === 1 && loopSize > 0) {
            if (leftGap === 0 || rightGap === 0) {
              if (loopSize === 1) {
                const innerKey =
                  leftGap === 1
                    ? seq[i + 2] + seq[j - 1]
                    : seq[i + 1] + seq[j - 2];
                const bulgeStack = STACK_ENERGY[`${pKey}:${innerKey}`] ?? -1.0;
                loopPenalty = Math.max(0.4, 3.8 + bulgeStack);
              } else {
                const bulgeInit =
                  loopSize === 2
                    ? 2.8
                    : loopSize === 3
                      ? 3.2
                      : loopSize === 4
                        ? 3.6
                        : loopSize === 5
                          ? 4.0
                          : loopSize === 6
                            ? 4.4
                            : 4.4 + 1.05 * Math.log(loopSize / 6);
                loopPenalty = bulgeInit + closePenalty;
              }
            } else {
              const intInit =
                loopSize === 2
                  ? 1.1
                  : loopSize === 3
                    ? 2.0
                    : loopSize === 4
                      ? 1.7
                      : loopSize === 5
                        ? 1.8
                        : loopSize === 6
                          ? 2.0
                          : 2.0 + 1.05 * Math.log(loopSize / 6);
              const asym = Math.min(3.0, 0.6 * Math.abs(leftGap - rightGap));
              loopPenalty = intInit + asym + closePenalty;
            }
          }

          if (Number.isFinite(loopPenalty)) {
            const enclose = innerW + loopPenalty;
            if (enclose < bestV) {
              bestV = enclose;
              bestVc = 2;
            }
          }
        }

        V[idx(i, j)] = bestV;
        vChoice[idx(i, j)] = bestVc;
      }

      let bestW = W[idx(i + 1, j)];
      let bestChoice = -1;

      if (W[idx(i, j - 1)] < bestW) {
        bestW = W[idx(i, j - 1)];
        bestChoice = -2;
      }
      if (V[idx(i, j)] < bestW) {
        bestW = V[idx(i, j)];
        bestChoice = -3;
      }
      // Bifurcation (skip step for speed on long RNAs)
      const step = n > 140 ? 2 : 1;
      for (let k = i + MIN_LOOP; k < j - MIN_LOOP; k += step) {
        const split = W[idx(i, k)] + W[idx(k + 1, j)];
        if (split < bestW) {
          bestW = split;
          bestChoice = k;
        }
      }

      const cell = idx(i, j);
      W[cell] = bestW;
      choice[cell] = bestChoice;

      if (bestW >= 0) {
        wBranches[cell] = 0;
        wLeftGap[cell] = 0;
        wRightGap[cell] = 0;
        wUnpaired[cell] = j - i + 1;
      } else if (bestChoice === -3) {
        wBranches[cell] = 1;
        wLeftGap[cell] = 0;
        wRightGap[cell] = 0;
        wUnpaired[cell] = 0;
      } else if (bestChoice === -1) {
        const sub = idx(i + 1, j);
        const br = wBranches[sub];
        wBranches[cell] = br;
        wLeftGap[cell] = br === 1 ? wLeftGap[sub] + 1 : 0;
        wRightGap[cell] = br === 1 ? wRightGap[sub] : 0;
        wUnpaired[cell] = wUnpaired[sub] + 1;
      } else if (bestChoice === -2) {
        const sub = idx(i, j - 1);
        const br = wBranches[sub];
        wBranches[cell] = br;
        wLeftGap[cell] = br === 1 ? wLeftGap[sub] : 0;
        wRightGap[cell] = br === 1 ? wRightGap[sub] + 1 : 0;
        wUnpaired[cell] = wUnpaired[sub] + 1;
      } else {
        const cL = idx(i, bestChoice);
        const cR = idx(bestChoice + 1, j);
        const bL = wBranches[cL];
        const bR = wBranches[cR];
        if (bL === 0 && bR === 1) {
          wBranches[cell] = 1;
          wLeftGap[cell] = bestChoice - i + 1 + wLeftGap[cR];
          wRightGap[cell] = wRightGap[cR];
          wUnpaired[cell] = bestChoice - i + 1 + wUnpaired[cR];
        } else if (bL === 1 && bR === 0) {
          wBranches[cell] = 1;
          wLeftGap[cell] = wLeftGap[cL];
          wRightGap[cell] = wRightGap[cL] + (j - bestChoice);
          wUnpaired[cell] = wUnpaired[cL] + (j - bestChoice);
        } else {
          wBranches[cell] = Math.min(255, bL + bR);
          wLeftGap[cell] = 0;
          wRightGap[cell] = 0;
          wUnpaired[cell] =
            (bL === 0 ? bestChoice - i + 1 : wUnpaired[cL]) +
            (bR === 0 ? j - bestChoice : wUnpaired[cR]);
        }
      }
    }
  }

  // Two-state traceback ("W" vs "V") so traced base pairs always match the DP MFE exactly
  const pairs: RnaBasePair[] = [];
  const stack: Array<["W" | "V", number, number]> = [["W", 0, n - 1]];
  while (stack.length > 0) {
    const [state, i, j] = stack.pop()!;
    if (j - i <= MIN_LOOP) continue;
    if (state === "V") {
      pairs.push({ i, j, pair: seq[i] + seq[j] });
      const vc = vChoice[idx(i, j)];
      if (vc === 1) {
        stack.push(["V", i + 1, j - 1]);
      } else if (vc === 2) {
        stack.push(["W", i + 1, j - 1]);
      }
      // vc === 0 is a hairpin loop with empty unpaired interior
    } else {
      if (W[idx(i, j)] >= 0) continue;
      const c = choice[idx(i, j)];
      if (c === -1) {
        stack.push(["W", i + 1, j]);
      } else if (c === -2) {
        stack.push(["W", i, j - 1]);
      } else if (c === -3) {
        stack.push(["V", i, j]);
      } else if (c >= i && c < j) {
        stack.push(["W", i, c]);
        stack.push(["W", c + 1, j]);
      }
    }
  }

  pairs.sort((a, b) => a.i - b.i);
  const chars = new Array<string>(n).fill(".");
  for (const p of pairs) {
    chars[p.i] = "(";
    chars[p.j] = ")";
  }

  // Compute max contiguous stem length
  const pairMap = new Map<number, number>(pairs.map((p) => [p.i, p.j]));
  let maxStem = 0;
  for (const p of pairs) {
    if (pairMap.get(p.i - 1) === p.j + 1) continue;
    let len = 1;
    while (pairMap.get(p.i + len) === p.j - len) len++;
    if (len > maxStem) maxStem = len;
  }

  const mfe = Math.round(W[idx(0, n - 1)] * 100) / 100;
  return {
    sequence: seq,
    dotBracket: chars.join(""),
    mfeKcalMol: mfe > 0 ? 0 : mfe,
    pairs,
    pairedFraction: Math.round(((pairs.length * 2) / n) * 1000) / 1000,
    maxStemLength: maxStem,
  };
}

export interface MrnaIvtOptimizationResult {
  originalRna: string;
  optimizedRna: string;
  proteinSequence: string;
  originalUridinePercent: number;
  optimizedUridinePercent: number;
  utr5Preset: string;
  utr3Preset: string;
  polyALength: number;
  fullIvtTranscript: string;
}

const STANDARD_5UTR_HBB = "ACAUUUGCUUCUGACACAACUGUGUUCACUAGCAACCUCAAACAGACACC";
const STANDARD_3UTR_HBB = "GCUCGCUUUCUUGCUGUCCAAUUUCUAUUAAAGGUUCCUUUGUUCCCUAAGUCCAACUACUAAACUGGGGGAUAUUAUGAAGGGCCUUGAGCAUCUGGAUUCUGCCUAAUAAAAAACAUUUAUUUUCAUUGCAA";

/**
 * Uridine-deplete a coding sequence for N1-methylpseudouridine IVT mRNA therapeutics
 * (minimizes TLR7/8 innate immune activation while keeping 100% protein identity & good host CAI).
 */
export function optimizeMrnaIvt(
  codingDnaOrRna: string,
  options: { organism?: TargetOrganism; polyALength?: number } = {},
): MrnaIvtOptimizationResult {
  const organism = options.organism ?? "human";
  const polyALength = options.polyALength ?? 100;
  const dna = codingDnaOrRna.toUpperCase().replace(/U/g, "T").replace(/[^ACGT]/g, "");
  const cleanLen = dna.length - (dna.length % 3);
  const trimmedDna = dna.slice(0, cleanLen);
  const protein = translateDna(trimmedDna, { stopAtFirstStop: false });
  const table = CODON_TABLES[organism];

  // Group synonymous codons by amino acid
  const byAa = new Map<string, Array<{ codon: string; uCount: number; fraction: number }>>();
  for (const [codon, entry] of Object.entries(table.entries)) {
    const uCount = (codon.match(/T/g) ?? []).length;
    const list = byAa.get(entry.aminoAcid) ?? [];
    list.push({ codon, uCount, fraction: entry.fraction });
    byAa.set(entry.aminoAcid, list);
  }

  const outCodons: string[] = [];
  for (let i = 0; i < trimmedDna.length; i += 3) {
    const orig = trimmedDna.slice(i, i + 3);
    const aa = table.entries[orig]?.aminoAcid;
    const candidates = aa ? byAa.get(aa) : undefined;
    if (!candidates || candidates.length === 0) {
      outCodons.push(orig);
      continue;
    }
    // Prefer lowest uridine count among codons with viable usage (>= 12% fraction)
    const viable = candidates.filter((c) => c.fraction >= 0.12);
    const pool = viable.length > 0 ? viable : candidates;
    pool.sort((a, b) => a.uCount - b.uCount || b.fraction - a.fraction);
    outCodons.push(pool[0].codon);
  }

  const origRna = trimmedDna.replace(/T/g, "U");
  const optRna = outCodons.join("").replace(/T/g, "U");
  const pctU = (s: string) =>
    s.length === 0 ? 0 : Math.round((((s.match(/U/g) ?? []).length) / s.length) * 1000) / 10;

  return {
    originalRna: origRna,
    optimizedRna: optRna,
    proteinSequence: protein,
    originalUridinePercent: pctU(origRna),
    optimizedUridinePercent: pctU(optRna),
    utr5Preset: `HBB 5′ UTR (${STANDARD_5UTR_HBB.length} nt)`,
    utr3Preset: `HBB 3′ UTR (${STANDARD_3UTR_HBB.length} nt)`,
    polyALength,
    fullIvtTranscript: `${STANDARD_5UTR_HBB}${optRna}${STANDARD_3UTR_HBB}${"A".repeat(polyALength)}`,
  };
}
