/**
 * Lightweight progressive Multi-Sequence Alignment (Clustal-style UPGMA guide tree
 * with affine-gap profile-profile Needleman-Wunsch alignment).
 */

import type { MsaResult } from "../types/alignment";
import { alignPairwise } from "./pairwise";

export interface MsaSequenceInput {
  id: string;
  name?: string;
  sequence: string;
}

export interface MsaOptions {
  matchScore?: number;
  mismatchPenalty?: number;
  gapOpenPenalty?: number;
  gapExtendPenalty?: number;
}

export interface MsaFullResult extends MsaResult {
  /** Symmetric N x N pairwise sequence identity matrix (0-100%). */
  identityMatrix: number[][];
}

interface AlignmentProfile {
  indices: number[];
  /** Aligned gapped rows, all of identical length `length`. */
  rows: string[];
  length: number;
}

const NEG_INF = -1e9;
const SRC_M = 1;
const SRC_D = 2; // gap in profile B (consumes col of A)
const SRC_I = 3; // gap in profile A (consumes col of B)

function normalizeSeq(seq: string): string {
  return seq.toUpperCase().replace(/\s+/g, "").replace(/-/g, "");
}

function columnPairScore(
  rowsA: string[],
  colA: number,
  rowsB: string[],
  colB: number,
  matchScore: number,
  mismatchScore: number,
  gapExtendPenalty: number,
): number {
  let sum = 0;
  let pairs = 0;
  const nA = rowsA.length;
  const nB = rowsB.length;

  for (let a = 0; a < nA; a++) {
    const chA = rowsA[a][colA];
    for (let b = 0; b < nB; b++) {
      const chB = rowsB[b][colB];
      pairs++;
      if (chA === "-" && chB === "-") {
        sum += 0;
      } else if (chA === "-" || chB === "-") {
        sum -= gapExtendPenalty;
      } else if (chA === chB) {
        sum += matchScore;
      } else {
        sum += mismatchScore;
      }
    }
  }
  return pairs > 0 ? sum / pairs : 0;
}

/**
 * Align two MSA profiles using affine-gap profile-profile Needleman-Wunsch DP.
 */
function alignProfiles(
  profA: AlignmentProfile,
  profB: AlignmentProfile,
  matchScore: number,
  mismatchScore: number,
  gapOpen: number,
  gapExtend: number,
): AlignmentProfile {
  const lenA = profA.length;
  const lenB = profB.length;
  const cols = lenB + 1;

  let prevM = new Float64Array(cols).fill(NEG_INF);
  let prevD = new Float64Array(cols).fill(NEG_INF);
  let prevI = new Float64Array(cols).fill(NEG_INF);
  let currM = new Float64Array(cols).fill(NEG_INF);
  let currD = new Float64Array(cols).fill(NEG_INF);
  let currI = new Float64Array(cols).fill(NEG_INF);

  const tb = new Uint8Array((lenA + 1) * cols);

  prevM[0] = 0;
  for (let j = 1; j <= lenB; j++) {
    prevI[j] = -(gapOpen + (j - 1) * gapExtend);
    tb[j] = (j === 1 ? SRC_M : SRC_I) << 4;
  }

  for (let i = 1; i <= lenA; i++) {
    currM.fill(NEG_INF);
    currD.fill(NEG_INF);
    currI.fill(NEG_INF);

    const rowOff = i * cols;
    currD[0] = -(gapOpen + (i - 1) * gapExtend);
    tb[rowOff] = (i === 1 ? SRC_M : SRC_D) << 2;

    for (let j = 1; j <= lenB; j++) {
      // D: gap in B, advance A (from i-1, j)
      const dFromM = prevM[j] - gapOpen;
      const dFromD = prevD[j] - gapExtend;
      const dFromI = prevI[j] - gapOpen;
      let dVal = dFromM;
      let dSrc = SRC_M;
      if (dFromD > dVal) {
        dVal = dFromD;
        dSrc = SRC_D;
      }
      if (dFromI > dVal) {
        dVal = dFromI;
        dSrc = SRC_I;
      }

      // I: gap in A, advance B (from i, j-1)
      const iFromM = currM[j - 1] - gapOpen;
      const iFromI = currI[j - 1] - gapExtend;
      const iFromD = currD[j - 1] - gapOpen;
      let iVal = iFromM;
      let iSrc = SRC_M;
      if (iFromI > iVal) {
        iVal = iFromI;
        iSrc = SRC_I;
      }
      if (iFromD > iVal) {
        iVal = iFromD;
        iSrc = SRC_D;
      }

      // M: align column i-1 of A with column j-1 of B
      let bestPrev = prevM[j - 1];
      let mSrc = SRC_M;
      if (prevD[j - 1] > bestPrev) {
        bestPrev = prevD[j - 1];
        mSrc = SRC_D;
      }
      if (prevI[j - 1] > bestPrev) {
        bestPrev = prevI[j - 1];
        mSrc = SRC_I;
      }

      const sub = columnPairScore(
        profA.rows,
        i - 1,
        profB.rows,
        j - 1,
        matchScore,
        mismatchScore,
        gapExtend,
      );
      currM[j] = bestPrev + sub;
      currD[j] = dVal;
      currI[j] = iVal;
      tb[rowOff + j] = mSrc | (dSrc << 2) | (iSrc << 4);
    }

    const tmpM = prevM;
    prevM = currM;
    currM = tmpM;
    const tmpD = prevD;
    prevD = currD;
    currD = tmpD;
    const tmpI = prevI;
    prevI = currI;
    currI = tmpI;
  }

  let state = SRC_M;
  let best = prevM[lenB];
  if (prevD[lenB] > best) {
    best = prevD[lenB];
    state = SRC_D;
  }
  if (prevI[lenB] > best) {
    state = SRC_I;
  }

  const outA: string[][] = profA.rows.map(() => []);
  const outB: string[][] = profB.rows.map(() => []);

  let i = lenA;
  let j = lenB;

  while (i > 0 || j > 0) {
    const code = tb[i * cols + j];
    if (state === SRC_M && i > 0 && j > 0) {
      for (let r = 0; r < profA.rows.length; r++) outA[r].push(profA.rows[r][i - 1]);
      for (let r = 0; r < profB.rows.length; r++) outB[r].push(profB.rows[r][j - 1]);
      state = code & 3;
      i--;
      j--;
    } else if (state === SRC_D && i > 0) {
      for (let r = 0; r < profA.rows.length; r++) outA[r].push(profA.rows[r][i - 1]);
      for (let r = 0; r < profB.rows.length; r++) outB[r].push("-");
      state = (code >> 2) & 3;
      i--;
    } else if (j > 0) {
      for (let r = 0; r < profA.rows.length; r++) outA[r].push("-");
      for (let r = 0; r < profB.rows.length; r++) outB[r].push(profB.rows[r][j - 1]);
      state = (code >> 4) & 3;
      j--;
    } else {
      for (let r = 0; r < profA.rows.length; r++) outA[r].push(profA.rows[r][i - 1]);
      for (let r = 0; r < profB.rows.length; r++) outB[r].push("-");
      i--;
    }
  }

  const mergedRows: string[] = [];
  for (const chars of outA) {
    chars.reverse();
    mergedRows.push(chars.join(""));
  }
  for (const chars of outB) {
    chars.reverse();
    mergedRows.push(chars.join(""));
  }

  return {
    indices: [...profA.indices, ...profB.indices],
    rows: mergedRows,
    length: mergedRows[0]?.length ?? 0,
  };
}

function computeIdentityMatrixFromAligned(alignedSeqs: string[]): number[][] {
  const n = alignedSeqs.length;
  const matrix: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(100));
  const alnLen = alignedSeqs[0]?.length ?? 0;

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let matches = 0;
      let activeCols = 0;
      const a = alignedSeqs[i];
      const b = alignedSeqs[j];
      for (let c = 0; c < alnLen; c++) {
        if (a[c] === "-" && b[c] === "-") continue;
        activeCols++;
        if (a[c] === b[c]) matches++;
      }
      const pct =
        activeCols > 0 ? Math.round((matches / activeCols) * 10000) / 100 : 100;
      matrix[i][j] = pct;
      matrix[j][i] = pct;
    }
  }
  return matrix;
}

/**
 * Perform progressive Multi-Sequence Alignment across 2+ homologous DNA/RNA/protein sequences.
 * Returns aligned gapped sequences in input order, majority consensus sequence, per-column
 * conservation scores in `[0, 1]`, and the symmetric pairwise percent identity matrix.
 */
export function alignMultipleSequences(
  sequences: MsaSequenceInput[],
  options: MsaOptions = {},
): MsaFullResult {
  const n = sequences.length;
  if (n === 0) {
    return {
      sequences: [],
      consensus: "",
      conservation: [],
      alignmentLength: 0,
      identityMatrix: [],
    };
  }

  const cleaned = sequences.map((s) => ({
    id: s.id,
    name: s.name ?? s.id,
    sequence: normalizeSeq(s.sequence),
  }));

  if (n === 1) {
    const seq = cleaned[0].sequence;
    return {
      sequences: [{ id: cleaned[0].id, name: cleaned[0].name, alignedSequence: seq }],
      consensus: seq,
      conservation: new Array<number>(seq.length).fill(1),
      alignmentLength: seq.length,
      identityMatrix: [[100]],
    };
  }

  const matchScore = options.matchScore ?? 2;
  const mismatchScore = -Math.abs(options.mismatchPenalty ?? 2);
  const gapOpen = Math.abs(options.gapOpenPenalty ?? 5);
  const gapExtend = Math.abs(options.gapExtendPenalty ?? 1);

  // Step 1: Compute pairwise distance matrix via global pairwise alignments
  const dist: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const aln = alignPairwise(cleaned[i].sequence, cleaned[j].sequence, {
        mode: "global",
        autoOrient: false,
        circularReference: false,
        matchScore,
        mismatchPenalty: Math.abs(mismatchScore),
        gapOpenPenalty: gapOpen,
        gapExtendPenalty: gapExtend,
      });
      const d = 1 - aln.identityPercent / 100;
      dist[i][j] = d;
      dist[j][i] = d;
    }
  }

  // Step 2: UPGMA progressive profile-profile merging
  const clusters: AlignmentProfile[] = cleaned.map((s, idx) => ({
    indices: [idx],
    rows: [s.sequence],
    length: s.sequence.length,
  }));

  const clusterDist = (a: AlignmentProfile, b: AlignmentProfile): number => {
    let sum = 0;
    for (const ia of a.indices) {
      for (const ib of b.indices) {
        sum += dist[ia][ib];
      }
    }
    return sum / (a.indices.length * b.indices.length);
  };

  while (clusters.length > 1) {
    let bestI = 0;
    let bestJ = 1;
    let bestD = Infinity;

    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const d = clusterDist(clusters[i], clusters[j]);
        if (d < bestD) {
          bestD = d;
          bestI = i;
          bestJ = j;
        }
      }
    }

    const merged = alignProfiles(
      clusters[bestI],
      clusters[bestJ],
      matchScore,
      mismatchScore,
      gapOpen,
      gapExtend,
    );
    clusters.splice(bestJ, 1);
    clusters[bestI] = merged;
  }

  // Step 3: Restore original sequence ordering
  const finalProfile = clusters[0];
  const orderedAligned = new Array<string>(n);
  for (let r = 0; r < finalProfile.indices.length; r++) {
    orderedAligned[finalProfile.indices[r]] = finalProfile.rows[r];
  }

  const alignmentLength = finalProfile.length;

  // Step 4: Compute consensus and per-column conservation (0..1)
  const consensusChars = new Array<string>(alignmentLength);
  const conservation = new Array<number>(alignmentLength);

  for (let c = 0; c < alignmentLength; c++) {
    const counts = new Map<string, number>();
    let gapCount = 0;
    for (let r = 0; r < n; r++) {
      const ch = orderedAligned[r][c];
      if (ch === "-") {
        gapCount++;
      } else {
        counts.set(ch, (counts.get(ch) ?? 0) + 1);
      }
    }

    let modalChar = "-";
    let modalCount = 0;
    for (const [ch, cnt] of counts.entries()) {
      if (cnt > modalCount) {
        modalCount = cnt;
        modalChar = ch;
      }
    }

    consensusChars[c] = gapCount > n / 2 ? "-" : modalChar;
    conservation[c] = Math.round((modalCount / n) * 10000) / 10000;
  }

  const identityMatrix = computeIdentityMatrixFromAligned(orderedAligned);

  return {
    sequences: cleaned.map((s, idx) => ({
      id: s.id,
      name: s.name,
      alignedSequence: orderedAligned[idx],
    })),
    consensus: consensusChars.join(""),
    conservation,
    alignmentLength,
    identityMatrix,
  };
}
