/**
 * Sanger sequencing trace verification: Mott's quality trimming algorithm, circular-aware
 * auto-oriented alignment, CDS functional variant classification, and coverage ring reporting.
 */

import type {
  AlignmentRecord,
  Construct,
  VerificationStatus,
} from "../types/construct";
import type {
  Ab1TraceData,
  AlignmentOptions,
  BaseChannel,
  MixedPeakCall,
  MixedPeakSummary,
  VariantCall,
  VerificationReport,
} from "../types/alignment";
import { alignPairwise, createReferenceKmerIndex } from "./pairwise";
import {
  buildCoverageIntervals,
  classifyVariants,
  indexCodingFeatures,
  summarizeVariantImpacts,
} from "./variant-classifier";

export interface MottTrimResult {
  /** 0-indexed inclusive start of the high-quality core. */
  trimStart: number;
  /** 0-indexed exclusive end of the high-quality core. */
  trimEnd: number;
  /** Length of the trimmed region (`trimEnd - trimStart`). */
  trimmedLength: number;
  /** Mean Phred quality score across `[trimStart, trimEnd)`. */
  meanQuality: number;
}

/**
 * Mott's quality trimming algorithm (Phred / ABI / BioPython standard).
 *
 * For each base quality `Q_i`, computes error probability `p_i = 10^(-Q_i / 10)` and
 * running score `S += errorProbCutoff - p_i` (resetting `S` to 0 whenever `S <= 0`).
 * Returns the maximum-scoring contiguous half-open interval `[trimStart, trimEnd)`.
 *
 * @param qualities Per-base Phred quality scores (0-93).
 * @param errorProbCutoff Maximum tolerated base error probability (default: 0.05, ~Q13).
 */
export function trimByMottQuality(
  qualities: readonly number[],
  errorProbCutoff = 0.05,
): MottTrimResult {
  const n = qualities.length;
  if (n === 0) {
    return { trimStart: 0, trimEnd: 0, trimmedLength: 0, meanQuality: 0 };
  }
  // Quality-less AB1 traces (all-zero PCON tag): retain full sequence instead of discarding everything.
  if (qualities.every((q) => q === 0)) {
    return { trimStart: 0, trimEnd: n, trimmedLength: n, meanQuality: 0 };
  }

  let runningSum = 0;
  let currentStart = 0;
  let bestSum = 0;
  let bestStart = 0;
  let bestEnd = 0;

  for (let i = 0; i < n; i++) {
    const q = Math.max(0, qualities[i]);
    const errProb = Math.pow(10, -q / 10);
    runningSum += errorProbCutoff - errProb;

    if (runningSum <= 0) {
      runningSum = 0;
      currentStart = i + 1;
    } else if (runningSum > bestSum) {
      bestSum = runningSum;
      bestStart = currentStart;
      bestEnd = i + 1;
    }
  }

  const trimmedLength = Math.max(0, bestEnd - bestStart);
  if (trimmedLength === 0) {
    return { trimStart: 0, trimEnd: 0, trimmedLength: 0, meanQuality: 0 };
  }

  let qSum = 0;
  for (let i = bestStart; i < bestEnd; i++) {
    qSum += qualities[i];
  }

  return {
    trimStart: bestStart,
    trimEnd: bestEnd,
    trimmedLength,
    meanQuality: Math.round((qSum / trimmedLength) * 100) / 100,
  };
}

export interface DetectMixedPeaksOptions {
  /** Minimum `secondaryHeight / primaryHeight` ratio to call a mixed peak (default: 0.25). */
  secondaryRatioThreshold?: number;
  /** Minimum Phred quality score at a base to consider it (default: 0, evaluating all bases inside trim window). */
  minPhred?: number;
  /** Minimum primary peak fluorescence height to filter baseline noise (auto-scaled if omitted; 150 for standard ABIF traces). */
  minPrimaryHeight?: number;
  /** Half-window in trace samples around each `peakLocation` to measure peak maxima (default: 2). */
  windowHalfWidth?: number;
  /** Sliding window size in bp for indel-onset decomposition detection (default: 10). */
  indelWindowSize?: number;
  /** Minimum mixed peaks within `indelWindowSize` bp to flag sustained indel onset (default: 5). */
  indelMinPeaksInWindow?: number;
  /** Optional explicit 0-indexed trim start overriding `trace.trimStart`. */
  trimStart?: number;
  /** Optional explicit 0-indexed trim end overriding `trace.trimEnd`. */
  trimEnd?: number;
}

const BASE_CHANNELS: readonly BaseChannel[] = ["A", "C", "G", "T"];

const MIXED_PAIR_TO_IUPAC: Readonly<Record<string, string>> = {
  AC: "M",
  AG: "R",
  AT: "W",
  CG: "S",
  CT: "Y",
  GT: "K",
};

function pairToIupac(b1: BaseChannel, b2: BaseChannel): string {
  const key = b1 < b2 ? `${b1}${b2}` : `${b2}${b1}`;
  return MIXED_PAIR_TO_IUPAC[key] ?? "N";
}

/**
 * Analyze 4-dye Sanger fluorescence traces at each `peakLocation` to detect heterozygous
 * or mixed-colony double peaks (`secondaryHeight / primaryHeight >= 0.25`), assign IUPAC
 * ambiguity codes (`R/Y/S/W/K/M`), and detect sustained >=10-bp indel-onset trace decomposition.
 */
export function detectMixedPeaks(
  trace: Ab1TraceData,
  options: DetectMixedPeaksOptions = {},
): MixedPeakSummary {
  const secondaryRatioThreshold = options.secondaryRatioThreshold ?? 0.25;
  const minPhred = options.minPhred ?? 0;
  const windowHalfWidth = Math.max(0, options.windowHalfWidth ?? 2);
  const indelWindowSize = Math.max(3, options.indelWindowSize ?? 10);
  const indelMinPeaksInWindow = Math.max(2, options.indelMinPeaksInWindow ?? 5);

  const baseCount = Math.min(trace.sequence.length, trace.peakLocations.length);
  if (baseCount === 0) {
    return {
      peaks: [],
      indelOnsetPosition: null,
      indelOnsetReadPos: null,
      mixedPeakRate: 0,
      evaluatedBases: 0,
    };
  }

  const rawTrimStart = options.trimStart ?? trace.trimStart;
  const rawTrimEnd = options.trimEnd ?? trace.trimEnd;
  if (rawTrimStart !== undefined && rawTrimEnd !== undefined && rawTrimEnd <= rawTrimStart) {
    return {
      peaks: [],
      indelOnsetPosition: null,
      indelOnsetReadPos: null,
      mixedPeakRate: 0,
      evaluatedBases: 0,
    };
  }
  const evalStart = Math.max(0, Math.min(baseCount, rawTrimStart ?? 0));
  const evalEnd =
    rawTrimEnd !== undefined
      ? Math.max(evalStart, Math.min(baseCount, rawTrimEnd))
      : baseCount;
  if (evalEnd <= evalStart) {
    return {
      peaks: [],
      indelOnsetPosition: null,
      indelOnsetReadPos: null,
      mixedPeakRate: 0,
      evaluatedBases: 0,
    };
  }

  // Estimate signal scale if minPrimaryHeight not explicitly set so both standard ABIF (500-4000)
  // and normalized synthetic traces work accurately without calling baseline noise.
  let minPrimaryHeight = options.minPrimaryHeight;
  if (minPrimaryHeight === undefined) {
    let maxSignal = 0;
    for (const ch of BASE_CHANNELS) {
      const arr = trace.traces[ch];
      if (!arr) continue;
      for (let i = evalStart; i < evalEnd; i++) {
        const loc = trace.peakLocations[i];
        if (loc >= 0 && loc < arr.length && arr[loc] > maxSignal) {
          maxSignal = arr[loc];
        }
      }
    }
    minPrimaryHeight = maxSignal > 300 ? 150 : maxSignal * 0.15;
  }

  const peaks: MixedPeakCall[] = [];
  let evaluatedBases = 0;

  for (let i = evalStart; i < evalEnd; i++) {
    const phred = i < trace.qualities.length ? trace.qualities[i] : undefined;
    if (phred !== undefined && phred < minPhred) continue;

    const sampleIndex = trace.peakLocations[i];
    if (sampleIndex === undefined || sampleIndex < 0) continue;

    evaluatedBases++;

    let primaryBase: BaseChannel = "A";
    let primaryHeight = -1;
    let secondaryBase: BaseChannel = "C";
    let secondaryHeight = -1;

    for (const ch of BASE_CHANNELS) {
      const channelData = trace.traces[ch];
      if (!channelData || channelData.length === 0) continue;

      const lo = Math.max(0, sampleIndex - windowHalfWidth);
      const hi = Math.min(channelData.length - 1, sampleIndex + windowHalfWidth);
      let maxVal = 0;
      for (let s = lo; s <= hi; s++) {
        if (channelData[s] > maxVal) maxVal = channelData[s];
      }

      if (maxVal > primaryHeight) {
        secondaryBase = primaryBase;
        secondaryHeight = primaryHeight;
        primaryBase = ch;
        primaryHeight = maxVal;
      } else if (maxVal > secondaryHeight) {
        secondaryBase = ch;
        secondaryHeight = maxVal;
      }
    }

    if (primaryHeight < minPrimaryHeight || primaryHeight <= 0 || secondaryHeight <= 0) {
      continue;
    }

    const ratio = secondaryHeight / primaryHeight;
    if (ratio >= secondaryRatioThreshold) {
      peaks.push({
        readPos: i,
        sampleIndex,
        primaryBase,
        secondaryBase,
        iupacCode: pairToIupac(primaryBase, secondaryBase),
        secondaryRatio: Math.round(ratio * 1000) / 1000,
        primaryHeight: Math.round(primaryHeight * 100) / 100,
        secondaryHeight: Math.round(secondaryHeight * 100) / 100,
        ...(phred !== undefined ? { phred } : {}),
      });
    }
  }

  // Detect sustained indel-onset trace decomposition: first mixed peak starting a
  // `indelWindowSize`-bp window containing at least `indelMinPeaksInWindow` mixed peaks.
  let indelOnsetPosition: number | null = null;
  for (let i = 0; i < peaks.length; i++) {
    const startPos = peaks[i].readPos;
    const windowEnd = startPos + indelWindowSize;
    let countInWindow = 0;
    for (let j = i; j < peaks.length && peaks[j].readPos < windowEnd; j++) {
      countInWindow++;
    }
    if (countInWindow >= indelMinPeaksInWindow) {
      indelOnsetPosition = startPos;
      break;
    }
  }

  const mixedPeakRate =
    evaluatedBases > 0 ? Math.round((peaks.length / evaluatedBases) * 10000) / 10000 : 0;

  return {
    peaks,
    indelOnsetPosition,
    indelOnsetReadPos: indelOnsetPosition,
    mixedPeakRate,
    evaluatedBases,
  };
}

export interface SangerVerifyOptions extends AlignmentOptions {
  /** Mott error probability cutoff (default: 0.05; overridden by `trimQualityThreshold` if provided without `errorProbCutoff`). */
  errorProbCutoff?: number;
  /** Re-run Mott quality trimming on trace qualities (default: true). */
  retrimWithMott?: boolean;
  /** Minimum trimmed read length required to align (default: 15). */
  minTrimmedLength?: number;
  /** Minimum percent identity for an aligned trace to be accepted (default: 70). */
  minIdentityPercent?: number;
  /** Minimum % of construct covered to pass (default: 0; requires at least 1 aligned base). */
  minCoveragePercent?: number;
}

export interface TraceMixedPeakCall extends MixedPeakCall {
  /** Identifier of the originating Sanger trace (sampleName or fileName). */
  traceId?: string;
}

export interface SangerVerificationReport extends VerificationReport {
  /** Per-base read coverage depth array of length `constructLength`. */
  coverageByBase: number[];
  /** Percentage of construct bases covered with >= 1 matching read and 0 called variants (0-100). */
  verifiedPercent: number;
  /** Construct-level verification status ready for `Construct.metadata.inventory.sequenceVerified`. */
  verificationStatus: VerificationStatus;
  /** Heterozygous / mixed-peak summary across evaluated Sanger trace(s). */
  mixedPeaks?: Omit<MixedPeakSummary, "peaks"> & { peaks: TraceMixedPeakCall[] };
  /** Per-trace mixed-peak summaries keyed by trace index order. */
  mixedPeaksByTrace?: Array<{
    fileName: string;
    sampleName?: string;
    summary: Omit<MixedPeakSummary, "peaks"> & { peaks: TraceMixedPeakCall[] };
  }>;
}

function resolveTraceTrim(
  trace: Ab1TraceData,
  errorProbCutoff: number,
  retrimWithMott: boolean,
): MottTrimResult {
  const seqLen = trace.sequence.length;
  if (retrimWithMott && trace.qualities.length > 0) {
    const res = trimByMottQuality(trace.qualities, errorProbCutoff);
    return {
      trimStart: Math.min(res.trimStart, seqLen),
      trimEnd: Math.min(res.trimEnd, seqLen),
      trimmedLength: Math.max(0, Math.min(res.trimEnd, seqLen) - Math.min(res.trimStart, seqLen)),
      meanQuality: res.meanQuality,
    };
  }

  if (
    trace.trimStart !== undefined &&
    trace.trimEnd !== undefined &&
    trace.trimEnd <= trace.trimStart
  ) {
    return { trimStart: 0, trimEnd: 0, trimmedLength: 0, meanQuality: 0 };
  }

  const start = Math.max(0, Math.min(seqLen, trace.trimStart ?? 0));
  const end =
    trace.trimEnd !== undefined
      ? Math.max(start, Math.min(seqLen, trace.trimEnd))
      : seqLen;

  let qSum = 0;
  let qCount = 0;
  for (let i = start; i < end && i < trace.qualities.length; i++) {
    qSum += trace.qualities[i];
    qCount++;
  }

  return {
    trimStart: start,
    trimEnd: end,
    trimmedLength: end - start,
    meanQuality:
      qCount > 0 ? Math.round((qSum / qCount) * 100) / 100 : trace.meanQuality,
  };
}

function variantQuality(
  trimmedQuals: number[],
  trimmedSeqLen: number,
  readPos: number,
  strand: 1 | -1,
  type: VariantCall["type"],
  len: number,
): number | undefined {
  const qLen = trimmedQuals.length;
  if (qLen === 0 || trimmedSeqLen === 0) return undefined;

  if (type === "deletion") {
    // Average quality of flanking bases around deletion site
    const leftIdx = strand === 1 ? readPos - 1 : trimmedSeqLen - readPos;
    const rightIdx = strand === 1 ? readPos : trimmedSeqLen - 1 - readPos;
    const vals: number[] = [];
    if (leftIdx >= 0 && leftIdx < qLen) vals.push(trimmedQuals[leftIdx]);
    if (rightIdx >= 0 && rightIdx < qLen) vals.push(trimmedQuals[rightIdx]);
    if (vals.length === 0) return undefined;
    return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  }

  const count = Math.max(1, len);
  let sum = 0;
  let valid = 0;
  for (let k = 0; k < count; k++) {
    const qIdx = strand === 1 ? readPos + k : trimmedSeqLen - 1 - (readPos + k);
    if (qIdx >= 0 && qIdx < qLen) {
      sum += trimmedQuals[qIdx];
      valid++;
    }
  }
  return valid > 0 ? Math.round(sum / valid) : undefined;
}

function markCoverageSpan(
  coverageByBase: number[],
  refStart: number,
  refEnd: number,
  wrapsOrigin: boolean,
  refLen: number,
  alignedRefBases?: number,
): void {
  if (refLen === 0) return;
  if (
    (alignedRefBases !== undefined && alignedRefBases >= refLen) ||
    (wrapsOrigin && refStart === refEnd)
  ) {
    for (let p = 0; p < refLen; p++) coverageByBase[p]++;
    return;
  }
  if (!wrapsOrigin) {
    const s = Math.max(0, Math.min(refLen, refStart));
    const e = Math.max(0, Math.min(refLen, refEnd));
    for (let p = s; p < e; p++) coverageByBase[p]++;
  } else {
    for (let p = Math.max(0, refStart); p < refLen; p++) coverageByBase[p]++;
    for (let p = 0; p < Math.min(refLen, refEnd); p++) coverageByBase[p]++;
  }
}

/**
 * Verify a reference Construct against one or more Sanger `.ab1` traces.
 *
 * Performs Mott quality trimming, circular-aware auto-oriented alignment,
 * CDS variant classification (Silent / Missense / Nonsense / In-frame Indel / Frameshift),
 * per-base coverage calculation, and constructs `AlignmentRecord[]` for UI rendering.
 */
export function verifySangerTraces(
  reference: Construct,
  traces: Ab1TraceData[],
  options: SangerVerifyOptions = {},
): SangerVerificationReport {
  const verifiedAt = new Date().toISOString();
  const refLen = reference.sequence.length;
  const circular = options.circularReference ?? reference.topology === "circular";
  const errorProbCutoff =
    options.errorProbCutoff ??
    (options.trimQualityThreshold !== undefined
      ? Math.pow(10, -options.trimQualityThreshold / 10)
      : 0.05);
  const retrimWithMott = options.retrimWithMott ?? true;
  const minTrimmedLength = options.minTrimmedLength ?? 15;
  const minIdentityPercent = options.minIdentityPercent ?? 70;
  const minCoveragePercent = options.minCoveragePercent ?? 0;

  const refIndex = createReferenceKmerIndex(reference.sequence, circular, 11);
  const codingFeatures = indexCodingFeatures(reference);

  const coverageByBase = new Array<number>(refLen).fill(0);
  const variantPositions = new Set<number>();
  const alignments: AlignmentRecord[] = [];
  const consolidatedMap = new Map<string, VariantCall>();
  const computedTrims: MottTrimResult[] = new Array(traces.length);
  const traceIds: string[] = new Array(traces.length);
  const alignedTraceIndices = new Set<number>();

  let acceptedReads = 0;

  for (let tIdx = 0; tIdx < traces.length; tIdx++) {
    const trace = traces[tIdx];
    const readName = trace.sampleName || trace.fileName || `sanger-${tIdx + 1}`;
    const trim = resolveTraceTrim(trace, errorProbCutoff, retrimWithMott);
    computedTrims[tIdx] = trim;
    traceIds[tIdx] = readName;

    if (trim.trimmedLength < minTrimmedLength) {
      alignments.push({
        id: `aln-sanger-${tIdx + 1}`,
        readName,
        readFormat: "ab1",
        strand: 1,
        refStart: 0,
        refEnd: 0,
        wrapsOrigin: false,
        alignedLength: 0,
        identityPercent: 0,
        meanQuality: trim.meanQuality,
        variants: [],
        passed: false,
        sourceFile: trace.fileName,
        createdAt: verifiedAt,
      });
      continue;
    }

    const trimmedSeq = trace.sequence.slice(trim.trimStart, trim.trimEnd);
    const trimmedQuals = trace.qualities.slice(trim.trimStart, trim.trimEnd);

    const aln = alignPairwise(reference.sequence, trimmedSeq, {
      ...options,
      mode: options.mode ?? "semi_global",
      autoOrient: options.autoOrient ?? true,
      circularReference: circular,
      readName,
      referenceIndex: refIndex,
    });

    const alignedBaseCount = aln.matches + aln.mismatches;
    if (alignedBaseCount < minTrimmedLength || aln.identityPercent < minIdentityPercent) {
      alignments.push({
        id: `aln-sanger-${tIdx + 1}`,
        readName,
        readFormat: "ab1",
        strand: aln.strand,
        refStart: aln.refStart,
        refEnd: aln.refEnd,
        wrapsOrigin: aln.wrapsOrigin,
        alignedLength: alignedBaseCount,
        identityPercent: aln.identityPercent,
        meanQuality: trim.meanQuality,
        variants: [],
        passed: false,
        sourceFile: trace.fileName,
        createdAt: verifiedAt,
      });
      continue;
    }

    acceptedReads++;
    alignedTraceIndices.add(tIdx);
    const alignedRefBases = aln.matches + aln.mismatches + aln.deletions;
    markCoverageSpan(
      coverageByBase,
      aln.refStart,
      aln.refEnd,
      aln.wrapsOrigin,
      refLen,
      alignedRefBases,
    );

    // Annotate variant quality and map readPos back to raw trace coordinates
    const trimmedSeqLen = trimmedSeq.length;
    const enrichedVariants: VariantCall[] = aln.variants.map((v) => {
      const varLen = v.type === "insertion" ? v.readBase.length : v.refBase.length;
      const qual = variantQuality(
        trimmedQuals,
        trimmedSeqLen,
        v.readPos,
        aln.strand,
        v.type,
        varLen,
      );
      let rawReadPos: number;
      if (aln.strand === 1) {
        rawReadPos = trim.trimStart + v.readPos;
      } else if (v.type === "insertion") {
        rawReadPos = Math.max(0, trim.trimEnd - (v.readPos + v.readBase.length));
      } else {
        rawReadPos = Math.max(trim.trimStart, trim.trimEnd - 1 - v.readPos);
      }
      return {
        ...v,
        readPos: rawReadPos,
        quality: qual,
      };
    });

    const classified = classifyVariants(reference, enrichedVariants, codingFeatures);

    for (const v of classified) {
      if (v.type === "deletion") {
        const delLen =
          v.refBase.length > 0
            ? v.refBase.length
            : v.refEnd >= v.refPos
              ? v.refEnd - v.refPos
              : circular && refLen > 0
                ? refLen - v.refPos + v.refEnd
                : 1;
        for (let d = 0; d < Math.max(1, delLen); d++) {
          const p =
            circular && refLen > 0
              ? (((v.refPos + d) % refLen) + refLen) % refLen
              : v.refPos + d;
          if (p >= 0 && p < refLen) variantPositions.add(p);
        }
      } else {
        variantPositions.add(v.refPos);
      }
      const key = `${v.refPos}:${v.refEnd}:${v.type}:${v.refBase}:${v.readBase}`;
      const existing = consolidatedMap.get(key);
      if (!existing || (v.quality ?? 0) > (existing.quality ?? 0)) {
        consolidatedMap.set(key, v);
      }
    }

    alignments.push({
      id: `aln-sanger-${tIdx + 1}`,
      readName,
      readFormat: "ab1",
      strand: aln.strand,
      refStart: aln.refStart,
      refEnd: aln.refEnd,
      wrapsOrigin: aln.wrapsOrigin,
      alignedLength: aln.alignedRead.replace(/-/g, "").length,
      identityPercent: aln.identityPercent,
      meanQuality: trim.meanQuality,
      variants: classified,
      passed: classified.length === 0,
      sourceFile: trace.fileName,
      createdAt: verifiedAt,
    });
  }

  const variants = Array.from(consolidatedMap.values()).sort(
    (a, b) => a.refPos - b.refPos || a.id.localeCompare(b.id),
  );
  const impactSummary = summarizeVariantImpacts(variants);
  const coverageIntervals = buildCoverageIntervals(coverageByBase);

  let coveredBases = 0;
  let verifiedBases = 0;
  for (let i = 0; i < refLen; i++) {
    if (coverageByBase[i] > 0) {
      coveredBases++;
      if (!variantPositions.has(i)) {
        verifiedBases++;
      }
    }
  }

  const coveragePercent =
    refLen > 0 ? Math.round((coveredBases / refLen) * 10000) / 100 : 0;
  const verifiedPercent =
    refLen > 0 ? Math.round((verifiedBases / refLen) * 10000) / 100 : 0;

  const mixedPeaksByTrace = traces.map((trace, tIdx) => {
    const trim = computedTrims[tIdx];
    const traceId = traceIds[tIdx] || trace.sampleName || trace.fileName || `sanger-${tIdx + 1}`;
    const rawSummary = detectMixedPeaks(trace, {
      trimStart: trim?.trimStart ?? trace.trimStart,
      trimEnd: trim?.trimEnd ?? trace.trimEnd,
    });
    const taggedPeaks: TraceMixedPeakCall[] = rawSummary.peaks.map((p) => ({
      ...p,
      traceId,
    }));
    return {
      fileName: trace.fileName,
      ...(trace.sampleName ? { sampleName: trace.sampleName } : {}),
      summary: {
        ...rawSummary,
        peaks: taggedPeaks,
      },
    };
  });

  const combinedPeaks: TraceMixedPeakCall[] = [];
  let earliestIndelOnset: number | null = null;
  let totalEvaluatedBases = 0;
  let hasSevereMixedPeaks = false;
  let alignedIndelOnset: number | null = null;
  let maxAlignedMixedRate = 0;

  for (let tIdx = 0; tIdx < mixedPeaksByTrace.length; tIdx++) {
    const entry = mixedPeaksByTrace[tIdx];
    totalEvaluatedBases += entry.summary.evaluatedBases;
    for (const p of entry.summary.peaks) {
      combinedPeaks.push(p);
    }
    if (
      entry.summary.indelOnsetPosition !== null &&
      (earliestIndelOnset === null || entry.summary.indelOnsetPosition < earliestIndelOnset)
    ) {
      earliestIndelOnset = entry.summary.indelOnsetPosition;
    }
    if (alignedTraceIndices.has(tIdx)) {
      const traceHasSevereMixed =
        entry.summary.indelOnsetPosition !== null || entry.summary.mixedPeakRate >= 0.15;
      if (traceHasSevereMixed) {
        hasSevereMixedPeaks = true;
        if (alignments[tIdx]) {
          alignments[tIdx].passed = false;
        }
      }
      if (
        entry.summary.indelOnsetPosition !== null &&
        (alignedIndelOnset === null || entry.summary.indelOnsetPosition < alignedIndelOnset)
      ) {
        alignedIndelOnset = entry.summary.indelOnsetPosition;
      }
      if (entry.summary.mixedPeakRate > maxAlignedMixedRate) {
        maxAlignedMixedRate = entry.summary.mixedPeakRate;
      }
    }
  }

  const mixedPeaks: Omit<MixedPeakSummary, "peaks"> & { peaks: TraceMixedPeakCall[] } =
    mixedPeaksByTrace.length === 1
      ? mixedPeaksByTrace[0].summary
      : {
          peaks: combinedPeaks,
          indelOnsetPosition: earliestIndelOnset,
          indelOnsetReadPos: earliestIndelOnset,
          mixedPeakRate:
            totalEvaluatedBases > 0
              ? Math.round((combinedPeaks.length / totalEvaluatedBases) * 10000) / 10000
              : 0,
          evaluatedBases: totalEvaluatedBases,
        };

  let status: VerificationReport["status"];
  let verificationStatus: VerificationStatus;
  let passed: boolean;

  if (acceptedReads === 0 || coveredBases === 0 || coveragePercent < minCoveragePercent) {
    status = "insufficient_coverage";
    verificationStatus = "unverified";
    passed = false;
  } else if (variants.length > 0 || hasSevereMixedPeaks) {
    status = "mismatches";
    verificationStatus = "mismatches";
    passed = false;
  } else {
    status = "verified";
    verificationStatus = "verified";
    passed = true;
  }

  let summary: string;
  if (status === "verified") {
    summary = `100% identity across ${coveredBases.toLocaleString()} bp (${coveragePercent}% of ${refLen.toLocaleString()} bp; ${acceptedReads}/${traces.length} traces passed)`;
  } else if (status === "mismatches") {
    if (hasSevereMixedPeaks) {
      const mixedNote =
        alignedIndelOnset !== null
          ? `heterozygous indel decomposition detected (indel onset at pos ${alignedIndelOnset}, ${(maxAlignedMixedRate * 100).toFixed(1)}% mixed peaks)`
          : `elevated mixed peaks detected (${(maxAlignedMixedRate * 100).toFixed(1)}% mixed peak rate)`;
      summary =
        variants.length > 0
          ? `${variants.length} variant${variants.length === 1 ? "" : "s"} detected and ${mixedNote} across ${coveredBases.toLocaleString()} bp (${acceptedReads}/${traces.length} traces aligned)`
          : `Mixed peaks / ${mixedNote} across ${coveredBases.toLocaleString()} bp (${acceptedReads}/${traces.length} traces aligned)`;
    } else {
      summary = `${variants.length} variant${variants.length === 1 ? "" : "s"} detected across ${coveredBases.toLocaleString()} bp (${acceptedReads}/${traces.length} traces aligned)`;
    }
  } else {
    summary = `Insufficient coverage (${coveragePercent}%, ${acceptedReads}/${traces.length} traces aligned)`;
  }

  return {
    constructId: reference.id,
    constructName: reference.name,
    constructLength: refLen,
    verifiedAt,
    passed,
    status,
    verificationStatus,
    coveragePercent,
    verifiedPercent,
    coverageByBase,
    coverageIntervals,
    alignments,
    variants,
    impactSummary,
    summary,
    mixedPeaks,
    mixedPeaksByTrace,
  };
}
