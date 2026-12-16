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

export interface SangerVerificationReport extends VerificationReport {
  /** Per-base read coverage depth array of length `constructLength`. */
  coverageByBase: number[];
  /** Percentage of construct bases covered with >= 1 matching read and 0 called variants (0-100). */
  verifiedPercent: number;
  /** Construct-level verification status ready for `Construct.metadata.inventory.sequenceVerified`. */
  verificationStatus: VerificationStatus;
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

  const start = Math.max(0, Math.min(seqLen, trace.trimStart));
  const end =
    trace.trimEnd > start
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
  readPos: number,
  strand: 1 | -1,
  type: VariantCall["type"],
  len: number,
): number | undefined {
  const n = trimmedQuals.length;
  if (n === 0) return undefined;

  if (type === "deletion") {
    // Average quality of flanking bases around deletion site
    const leftIdx = strand === 1 ? readPos - 1 : n - readPos;
    const rightIdx = strand === 1 ? readPos : n - 1 - readPos;
    const vals: number[] = [];
    if (leftIdx >= 0 && leftIdx < n) vals.push(trimmedQuals[leftIdx]);
    if (rightIdx >= 0 && rightIdx < n) vals.push(trimmedQuals[rightIdx]);
    if (vals.length === 0) return undefined;
    return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  }

  const count = Math.max(1, len);
  let sum = 0;
  let valid = 0;
  for (let k = 0; k < count; k++) {
    const qIdx = strand === 1 ? readPos + k : n - 1 - (readPos + k);
    if (qIdx >= 0 && qIdx < n) {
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
): void {
  if (refLen === 0) return;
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

  let acceptedReads = 0;

  for (let tIdx = 0; tIdx < traces.length; tIdx++) {
    const trace = traces[tIdx];
    const readName = trace.sampleName || trace.fileName || `sanger-${tIdx + 1}`;
    const trim = resolveTraceTrim(trace, errorProbCutoff, retrimWithMott);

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
    markCoverageSpan(coverageByBase, aln.refStart, aln.refEnd, aln.wrapsOrigin, refLen);

    // Annotate variant quality and map readPos back to raw trace coordinates
    const enrichedVariants: VariantCall[] = aln.variants.map((v) => {
      const qual = variantQuality(
        trimmedQuals,
        v.readPos,
        aln.strand,
        v.type,
        v.type === "insertion" ? v.readBase.length : v.refBase.length,
      );
      const rawReadPos =
        aln.strand === 1
          ? trim.trimStart + v.readPos
          : Math.max(trim.trimStart, trim.trimEnd - 1 - v.readPos);
      return {
        ...v,
        readPos: rawReadPos,
        quality: qual,
      };
    });

    const classified = classifyVariants(reference, enrichedVariants, codingFeatures);

    for (const v of classified) {
      variantPositions.add(v.refPos);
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

  let status: VerificationReport["status"];
  let verificationStatus: VerificationStatus;
  let passed: boolean;

  if (acceptedReads === 0 || coveredBases === 0 || coveragePercent < minCoveragePercent) {
    status = "insufficient_coverage";
    verificationStatus = "unverified";
    passed = false;
  } else if (variants.length > 0) {
    status = "mismatches";
    verificationStatus = "mismatches";
    passed = false;
  } else {
    status = "verified";
    verificationStatus = "verified";
    passed = true;
  }

  const summary =
    status === "verified"
      ? `100% identity across ${coveredBases.toLocaleString()} bp (${coveragePercent}% of ${refLen.toLocaleString()} bp; ${acceptedReads}/${traces.length} traces passed)`
      : status === "mismatches"
        ? `${variants.length} variant${variants.length === 1 ? "" : "s"} detected across ${coveredBases.toLocaleString()} bp (${acceptedReads}/${traces.length} traces aligned)`
        : `Insufficient coverage (${coveragePercent}%, ${acceptedReads}/${traces.length} traces aligned)`;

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
  };
}
