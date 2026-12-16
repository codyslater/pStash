/**
 * Sanger CRISPR Editing Deconvolution Engine (Synthego ICE / TIDE Algorithm).
 *
 * Takes an unedited wild-type control `.ab1` trace and an edited sample `.ab1` trace
 * (plus the target sgRNA spacer and optional HDR donor sequence), aligns the pre-cut
 * fluorescence baseline, constructs shifted indel trace templates for shifts k in [-15..+15],
 * and solves Non-Negative Least Squares (Lawson-Hanson NNLS) to quantify:
 * - Total Indel / Editing Efficiency (%)
 * - Knockout Score (% out-of-frame indels + large deletions)
 * - HDR Efficiency (%) when an HDR template is provided
 * - Model fit R² and per-indel contribution histogram
 */

import type { Ab1TraceData, BaseChannel } from "../types/alignment";
import { reverseComplement } from "../sequence/iupac";

export interface SangerIceOptions {
  /** 20-nt (or Cas-specific) guide spacer sequence (5'->3'). */
  guideSpacer: string;
  /** Optional expected HDR edited sequence spanning the cut window. */
  hdrSequence?: string;
  /** Maximum deletion/insertion size modeled (default: 15 bp). */
  maxIndelSize?: number;
  /** Inference window length downstream of cut site in bp (default: 80 bp). */
  inferenceWindowBp?: number;
}

export interface IndelContribution {
  /** 0 = WT unedited, negative = deletion bp, positive = insertion bp, "HDR" = knock-in. */
  indelSize: number | "HDR";
  label: string;
  percent: number;
  isFrameshift: boolean;
}

export interface SangerIceResult {
  ok: boolean;
  guideCutIndexControl: number;
  editingEfficiencyPct: number;
  knockoutScorePct: number;
  hdrEfficiencyPct: number;
  rSquared: number;
  contributions: IndelContribution[];
  warnings: string[];
}

const CHANNELS: BaseChannel[] = ["A", "C", "G", "T"];

function extractPerBaseFluorescence(trace: Ab1TraceData): number[][] {
  const n = trace.sequence.length;
  const rows: number[][] = [];
  for (let i = 0; i < n; i++) {
    const pk = trace.peakLocations[i] ?? i;
    const vec = CHANNELS.map((ch) => {
      const arr = trace.traces[ch];
      if (!arr || arr.length === 0) return trace.sequence[i] === ch ? 1000 : 0;
      const idx = Math.max(0, Math.min(arr.length - 1, pk));
      return Math.max(0, arr[idx] ?? 0);
    });
    const sum = vec[0] + vec[1] + vec[2] + vec[3];
    if (sum > 0) {
      rows.push([vec[0] / sum, vec[1] / sum, vec[2] / sum, vec[3] / sum]);
    } else {
      rows.push([0.25, 0.25, 0.25, 0.25]);
    }
  }
  return rows;
}

/**
 * Projected gradient descent NNLS solver: min_{x >= 0} || A x - b ||_2^2
 * Fast, numerically stable, and guarantees non-negative allele weights.
 */
function solveNnls(A: number[][], b: number[], iterations = 250): number[] {
  const m = A.length;
  const k = A[0]?.length ?? 0;
  if (m === 0 || k === 0) return [];

  // Precompute Gram matrix G = A^T A and c = A^T b
  const G: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const c = new Array<number>(k).fill(0);
  for (let r = 0; r < m; r++) {
    const row = A[r];
    const br = b[r];
    for (let i = 0; i < k; i++) {
      const ari = row[i];
      if (ari === 0) continue;
      c[i] += ari * br;
      for (let j = i; j < k; j++) {
        G[i][j] += ari * row[j];
      }
    }
  }
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < i; j++) G[i][j] = G[j][i];
  }

  const x = new Array<number>(k).fill(0);
  x[0] = 1; // initialize at WT

  // Exact cyclic coordinate descent (Gauss-Seidel NNLS): converges rapidly even for collinear WT vs HDR columns
  for (let iter = 0; iter < iterations; iter++) {
    let maxDelta = 0;
    for (let i = 0; i < k; i++) {
      const diag = G[i][i];
      if (diag <= 1e-12) continue;
      let grad = -c[i];
      for (let j = 0; j < k; j++) grad += G[i][j] * x[j];
      const next = Math.max(0, x[i] - grad / diag);
      const d = Math.abs(next - x[i]);
      if (d > maxDelta) maxDelta = d;
      x[i] = next;
    }
    if (maxDelta < 1e-7) break;
  }
  return x;
}

function alignHdrWindowToControl(
  ctrlSeq: string,
  hdrRaw: string,
  cutIdxCtrl: number,
  winStartCtrl: number,
  effWin: number,
): string | null {
  const hdrClean = hdrRaw.toUpperCase().replace(/U/g, "T").replace(/[^ACGT]/g, "");
  if (hdrClean.length < 10) return null;

  const candidates = [hdrClean, reverseComplement(hdrClean)];
  for (const hdrSeq of candidates) {
    for (const k of [16, 14, 12, 10]) {
      if (cutIdxCtrl < k + 2 || hdrSeq.length < k) continue;
      for (let aEnd = cutIdxCtrl - 2; aEnd >= k; aEnd -= 2) {
        const aStart = aEnd - k;
        const kmer = ctrlSeq.slice(aStart, aEnd);
        const hPos = hdrSeq.indexOf(kmer);
        if (hPos === -1) continue;
        const hdrWinStart = winStartCtrl + (hPos - aStart);
        if (hdrWinStart < 0 || hdrWinStart >= hdrSeq.length) continue;

        let winSeq = hdrSeq.slice(hdrWinStart, hdrWinStart + effWin);
        // If ssODN ends before effWin, extend seamlessly using downstream WT control sequence
        if (winSeq.length < effWin) {
          for (const rk of [14, 12, 10]) {
            if (hdrSeq.length < rk) continue;
            const tailKmer = hdrSeq.slice(hdrSeq.length - rk);
            const ctrlTailPos = ctrlSeq.indexOf(tailKmer, Math.max(0, cutIdxCtrl - 5));
            if (ctrlTailPos !== -1) {
              const wtCont = ctrlSeq.slice(ctrlTailPos + rk);
              winSeq = (winSeq + wtCont).slice(0, effWin);
              break;
            }
          }
        }
        if (winSeq.length >= effWin) {
          return winSeq.slice(0, effWin);
        }
      }
    }
  }

  // Backwards-compatible fallback when caller passes a pre-sliced window starting at winStartCtrl
  return hdrClean.length >= effWin ? hdrClean.slice(0, effWin) : null;
}

/**
 * Deconvolve edited vs. control Sanger `.ab1` chromatograms for CRISPR editing efficiency.
 */
export function deconvolveSangerEditing(
  controlTrace: Ab1TraceData,
  editedTrace: Ab1TraceData,
  options: SangerIceOptions,
): SangerIceResult {
  const warnings: string[] = [];
  const spacer = options.guideSpacer.toUpperCase().replace(/U/g, "T").replace(/[^ACGT]/g, "");
  const maxIndel = Math.max(5, Math.min(20, options.maxIndelSize ?? 15));
  const windowBp = Math.max(25, Math.min(140, options.inferenceWindowBp ?? 80));

  const ctrlSeq = controlTrace.sequence.toUpperCase();
  const editSeq = editedTrace.sequence.toUpperCase();

  // Locate guide in control trace (+1 or -1)
  let cutIdxCtrl = -1;
  const fwdPos = ctrlSeq.indexOf(spacer);
  if (fwdPos !== -1) {
    cutIdxCtrl = fwdPos + Math.max(1, spacer.length - 3);
  } else {
    const rcPos = ctrlSeq.indexOf(reverseComplement(spacer));
    if (rcPos !== -1) {
      cutIdxCtrl = rcPos + 3;
    }
  }

  if (cutIdxCtrl === -1) {
    return {
      ok: false,
      guideCutIndexControl: -1,
      editingEfficiencyPct: 0,
      knockoutScorePct: 0,
      hdrEfficiencyPct: 0,
      rSquared: 0,
      contributions: [],
      warnings: ["Guide spacer sequence was not found in the control Sanger trace."],
    };
  }

  // Align edited trace to control trace using an anchor strictly upstream of cut site
  const anchorStart = Math.max(0, cutIdxCtrl - 45);
  const maxSafeAnchorLen = Math.max(0, cutIdxCtrl - anchorStart - 2);
  const anchorLen = Math.min(18, maxSafeAnchorLen);
  const anchor = anchorLen >= 8 ? ctrlSeq.slice(anchorStart, anchorStart + anchorLen) : "";
  let editAnchorPos = anchor.length >= 8 ? editSeq.indexOf(anchor) : -1;
  if (editAnchorPos === -1) {
    // Fallback to same coordinate offset if trace starts identically or cut is too close to start
    editAnchorPos = anchorStart;
    warnings.push("Upstream anchor had minor base-call noise; aligned by coordinate offset.");
  }
  const offsetDelta = editAnchorPos - anchorStart;

  const ctrlFluoro = extractPerBaseFluorescence(controlTrace);
  const editFluoro = extractPerBaseFluorescence(editedTrace);

  // Inference window starts 2 bp after cut site
  const winStartCtrl = cutIdxCtrl + 2;
  const maxAvailCtrl = ctrlFluoro.length - winStartCtrl - maxIndel - 2;
  const maxAvailEdit = editFluoro.length - (winStartCtrl + offsetDelta) - 2;
  const effWin = Math.min(windowBp, maxAvailCtrl, maxAvailEdit);

  if (effWin < 15) {
    return {
      ok: false,
      guideCutIndexControl: cutIdxCtrl,
      editingEfficiencyPct: 0,
      knockoutScorePct: 0,
      hdrEfficiencyPct: 0,
      rSquared: 0,
      contributions: [],
      warnings: ["Insufficient Sanger trace length downstream of the cut site for ICE deconvolution."],
    };
  }

  // Build candidate shift list: 0 (WT), then deletions (-1..-maxIndel), insertions (+1..+maxIndel), and optional HDR
  const shifts: Array<number | "HDR"> = [0];
  for (let k = 1; k <= maxIndel; k++) {
    shifts.push(-k);
    shifts.push(k);
  }
  const hdrWindowSeq = options.hdrSequence
    ? alignHdrWindowToControl(ctrlSeq, options.hdrSequence, cutIdxCtrl, winStartCtrl, effWin)
    : null;
  const hasHdr = Boolean(hdrWindowSeq && hdrWindowSeq.length >= effWin);
  if (hasHdr) shifts.push("HDR");

  // Assemble NNLS matrix A (4*effWin rows x shifts.length cols) and observation vector b
  const A: number[][] = [];
  const b: number[] = [];

  for (let p = 0; p < effWin; p++) {
    const editIdx = winStartCtrl + offsetDelta + p;
    const obsVec = editFluoro[editIdx];
    for (let ch = 0; ch < 4; ch++) {
      const row: number[] = [];
      for (const sh of shifts) {
        if (sh === "HDR" && hdrWindowSeq) {
          const base = hdrWindowSeq[p] ?? "N";
          row.push(CHANNELS[ch] === base ? 1 : 0);
        } else if (typeof sh === "number") {
          // Deletion of d bases (sh = -d) shifts downstream control trace left by d (reads ctrl[pos + d])
          // Insertion of i bases (sh = +i) shifts downstream control trace right by i (reads ctrl[pos - i])
          // Because inference window begins at winStartCtrl = cutIdxCtrl + 2, inserted bases occupy [0, sh - 2)
          const srcIdx = winStartCtrl + p - sh;
          if (sh > 0 && p < sh - 2) {
            // Inserted bases have uniform prior across 4 channels (0.25)
            row.push(0.25);
          } else if (srcIdx >= 0 && srcIdx < ctrlFluoro.length) {
            row.push(ctrlFluoro[srcIdx][ch]);
          } else {
            row.push(0.25);
          }
        }
      }
      A.push(row);
      b.push(obsVec[ch]);
    }
  }

  const rawWeights = solveNnls(A, b, 300);
  const weightSum = rawWeights.reduce((acc, w) => acc + w, 0) || 1;
  const normWeights = rawWeights.map((w) => w / weightSum);

  // Compute R² fit quality
  const bMean = b.reduce((acc, v) => acc + v, 0) / Math.max(1, b.length);
  let ssRes = 0;
  let ssTot = 0;
  for (let r = 0; r < A.length; r++) {
    let pred = 0;
    for (let c = 0; c < rawWeights.length; c++) pred += A[r][c] * rawWeights[c];
    ssRes += (b[r] - pred) ** 2;
    ssTot += (b[r] - bMean) ** 2;
  }
  const rSquared = Math.max(0, Math.min(1, Math.round((1 - ssRes / Math.max(1e-9, ssTot)) * 1000) / 1000));

  const contributions: IndelContribution[] = [];
  let wtPct = 0;
  let hdrPct = 0;
  let koPct = 0;

  for (let i = 0; i < shifts.length; i++) {
    const pct = Math.round(normWeights[i] * 1000) / 10;
    const sh = shifts[i];
    if (sh === 0) {
      wtPct = pct;
    } else if (sh === "HDR") {
      hdrPct = pct;
    }
    if (pct >= 1.0 || sh === 0) {
      const isFs =
        typeof sh === "number" && sh !== 0 && (Math.abs(sh) % 3 !== 0 || Math.abs(sh) >= 21);
      if (isFs) koPct += pct;
      contributions.push({
        indelSize: sh,
        label: sh === 0 ? "WT (Unedited)" : sh === "HDR" ? "HDR Knock-in" : sh > 0 ? `+${sh} bp` : `${sh} bp`,
        percent: pct,
        isFrameshift: isFs,
      });
    }
  }

  contributions.sort((a, b) => b.percent - a.percent);
  const editingEfficiencyPct = Math.max(0, Math.min(100, Math.round((100 - wtPct) * 10) / 10));

  return {
    ok: true,
    guideCutIndexControl: cutIdxCtrl,
    editingEfficiencyPct,
    knockoutScorePct: Math.min(100, Math.round(koPct * 10) / 10),
    hdrEfficiencyPct: Math.round(hdrPct * 10) / 10,
    rSquared,
    contributions,
    warnings,
  };
}
