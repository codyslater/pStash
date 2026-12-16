/**
 * Whole-plasmid sequencing verification supporting both:
 * 1. Plasmidsaurus / assembled circular consensus FASTA (handling arbitrary origin rotation & RC), and
 * 2. Raw Nanopore FASTQ read piles (auto-orienting across circular origin, pileup consensus,
 *    depth profiling, homopolymer/sequencing-noise filtering via minAlleleFraction & minDepth).
 */

import type {
  AlignmentRecord,
  Construct,
  VerificationStatus,
} from "../types/construct";
import type {
  AlignmentOptions,
  VariantCall,
  VerificationReport,
} from "../types/alignment";
import { reverseComplement } from "../sequence/iupac";
import {
  alignPairwise,
  createReferenceKmerIndex,
  findSeedClusters,
} from "./pairwise";
import {
  buildCoverageIntervals,
  classifyVariants,
  indexCodingFeatures,
  summarizeVariantImpacts,
} from "./variant-classifier";

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

const BASES = ["A", "C", "G", "T"] as const;

function baseToIndex(ch: string): number {
  switch (ch) {
    case "A":
      return 0;
    case "C":
      return 1;
    case "G":
      return 2;
    case "T":
      return 3;
    default:
      return -1;
  }
}

export interface NanoporeReadInput {
  id: string;
  sequence: string;
  qualities?: number[];
}

export interface WholePlasmidVerifyOptions extends AlignmentOptions {
  /** Minimum allele fraction required to call a variant in read-pile mode (default: 0.35). */
  minAlleleFraction?: number;
  /** Minimum covering read depth required to call a variant in read-pile mode (default: 5). */
  minDepth?: number;
  /** Minimum % of reference covered by >= 1 read to pass verification (default: 95). */
  minCoveragePercent?: number;
  /** Minimum per-read alignment identity % to retain a read in pileup (default: 75). */
  minReadIdentity?: number;
  /** Execution mode: auto-detect single assembled consensus vs read pile (default: "auto"). */
  verificationMode?: "auto" | "consensus" | "read_pile";
}

export interface WholePlasmidVerificationReport extends VerificationReport {
  /** Detected or forced verification mode. */
  verificationMode: "consensus" | "read_pile";
  /** Per-base read coverage depth array of length `constructLength`. */
  coverageByBase: number[];
  /** Depth statistics across the construct. */
  meanDepth: number;
  minDepth: number;
  maxDepth: number;
  medianDepth: number;
  /** Reconstructed / oriented consensus sequence aligned to reference origin 0. */
  consensusSequence: string;
  /** Construct-level verification status ready for `Construct.metadata.inventory.sequenceVerified`. */
  verificationStatus: VerificationStatus;
}

function computeDepthStats(coverageByBase: number[]): {
  meanDepth: number;
  minDepth: number;
  maxDepth: number;
  medianDepth: number;
} {
  const n = coverageByBase.length;
  if (n === 0) {
    return { meanDepth: 0, minDepth: 0, maxDepth: 0, medianDepth: 0 };
  }
  let sum = 0;
  let min = coverageByBase[0];
  let max = coverageByBase[0];
  for (let i = 0; i < n; i++) {
    const d = coverageByBase[i];
    sum += d;
    if (d < min) min = d;
    if (d > max) max = d;
  }
  const sorted = coverageByBase.slice().sort((a, b) => a - b);
  const mid = Math.floor(n / 2);
  const medianDepth =
    n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;

  return {
    meanDepth: Math.round((sum / n) * 100) / 100,
    minDepth: min,
    maxDepth: max,
    medianDepth: Math.round(medianDepth * 100) / 100,
  };
}

function verifyAssembledConsensus(
  reference: Construct,
  read: NanoporeReadInput,
  options: WholePlasmidVerifyOptions,
  verifiedAt: string,
): WholePlasmidVerificationReport {
  const refSeq = reference.sequence.toUpperCase().replace(/U/g, "T");
  const refLen = refSeq.length;
  const circular = options.circularReference ?? reference.topology === "circular";
  const minCoveragePercent = options.minCoveragePercent ?? 95;
  const rawQuery = read.sequence.toUpperCase().replace(/U/g, "T").replace(/\s+/g, "");
  const codingFeatures = indexCodingFeatures(reference);

  const coverageByBase = new Array<number>(refLen).fill(0);

  if (refLen === 0 || rawQuery.length === 0) {
    return {
      constructId: reference.id,
      constructName: reference.name,
      constructLength: refLen,
      verifiedAt,
      verificationMode: "consensus",
      passed: false,
      status: "insufficient_coverage",
      verificationStatus: "unverified",
      coveragePercent: 0,
      coverageByBase,
      coverageIntervals: [],
      meanDepth: 0,
      minDepth: 0,
      maxDepth: 0,
      medianDepth: 0,
      consensusSequence: "",
      alignments: [],
      variants: [],
      impactSummary: summarizeVariantImpacts([]),
      summary: "Empty consensus sequence provided.",
    };
  }

  const refIndex = createReferenceKmerIndex(refSeq, circular, rawQuery.length >= 25 ? 11 : 7);
  const rcQuery = reverseComplement(rawQuery, false);

  const fwdClusters = findSeedClusters(refIndex, rawQuery, 2);
  const revClusters = findSeedClusters(refIndex, rcQuery, 2);
  const fwdHits = fwdClusters[0]?.hits ?? 0;
  const revHits = revClusters[0]?.hits ?? 0;

  const isFullCircularLength =
    circular && Math.abs(rawQuery.length - refLen) <= Math.max(50, refLen * 0.15);

  let strand: 1 | -1 = 1;
  let orientedQuery = rawQuery;
  let alignedConsensus = rawQuery;
  let identityPercent = 0;
  let alignedLength = rawQuery.length;
  let refStart = 0;
  let refEnd = refLen;
  let wrapsOrigin = false;
  let rawVariants: VariantCall[] = [];

  if (isFullCircularLength && Math.max(fwdHits, revHits) > 0) {
    const useRev = revHits > fwdHits;
    strand = useRev ? -1 : 1;
    orientedQuery = useRev ? rcQuery : rawQuery;
    const bestCluster = (useRev ? revClusters : fwdClusters)[0];

    // Cut BOTH circular sequences inside an exact k-mer anchor match so mutations near
    // origin 0 are never split across the alignment boundary.
    const anchorRef = mod(bestCluster.bestAnchorRef, refLen);
    const anchorQuery = mod(bestCluster.bestAnchorQuery, orientedQuery.length);

    const rotRef = refSeq.slice(anchorRef) + refSeq.slice(0, anchorRef);
    const rotQuery =
      orientedQuery.slice(anchorQuery) + orientedQuery.slice(0, anchorQuery);

    const aln = alignPairwise(rotRef, rotQuery, {
      ...options,
      mode: "global",
      autoOrient: false,
      circularReference: false,
      readName: read.id,
    });

    identityPercent = aln.identityPercent;
    alignedLength = orientedQuery.length;
    refStart = 0;
    refEnd = refLen;
    wrapsOrigin = false;

    // Rotate consensus sequence back to reference origin 0 directly via the alignment
    // coordinate mapping at refPos === 0 (accurate even when indels sit upstream of anchorRef).
    const targetRotRefIdx = mod(refLen - anchorRef, refLen);
    let originInRotQuery = mod(orientedQuery.length - anchorRef, orientedQuery.length);
    if (targetRotRefIdx === 0) {
      originInRotQuery = 0;
    } else if (aln.alignedRef.length > 0) {
      let rPos = 0;
      let qPos = 0;
      for (let k = 0; k < aln.alignedRef.length; k++) {
        const rCh = aln.alignedRef[k];
        const qCh = aln.alignedRead[k];
        if (rCh !== "-" && rPos === targetRotRefIdx) {
          originInRotQuery = qPos;
          break;
        }
        if (rCh !== "-") rPos++;
        if (qCh !== "-") qPos++;
      }
    }
    const shiftToOrigin = mod(anchorQuery + originInRotQuery, orientedQuery.length);
    alignedConsensus =
      orientedQuery.slice(shiftToOrigin) + orientedQuery.slice(0, shiftToOrigin);

    // Map variant coordinates back to original reference coordinates
    rawVariants = aln.variants.map((v, idx) => {
      const origPos = mod(v.refPos + anchorRef, refLen);
      let origEnd: number;
      if (v.type === "insertion") {
        origEnd = origPos;
      } else if (v.type === "deletion") {
        const rawEnd = origPos + v.refBase.length;
        origEnd = rawEnd <= refLen ? rawEnd : mod(rawEnd, refLen);
      } else {
        origEnd = origPos + 1;
      }
      return {
        ...v,
        id: `wp-var-${idx + 1}`,
        refPos: origPos,
        refEnd: origEnd,
        readPos: mod(v.readPos + anchorQuery, orientedQuery.length),
      };
    });

    // Mark covered reference positions
    coverageByBase.fill(1);
  } else {
    // Partial contig or linear construct: semi-global circular-aware alignment
    const aln = alignPairwise(refSeq, rawQuery, {
      ...options,
      mode: "semi_global",
      autoOrient: true,
      circularReference: circular,
      readName: read.id,
      referenceIndex: refIndex,
    });

    strand = aln.strand;
    orientedQuery = strand === 1 ? rawQuery : rcQuery;
    alignedConsensus = orientedQuery;
    identityPercent = aln.identityPercent;
    alignedLength = aln.alignedRead.replace(/-/g, "").length;
    refStart = aln.refStart;
    refEnd = aln.refEnd;
    wrapsOrigin = aln.wrapsOrigin;
    rawVariants = aln.variants;

    if (aln.alignedRef.length > 0) {
      let rPos = aln.refStart;
      for (let k = 0; k < aln.alignedRef.length; k++) {
        if (aln.alignedRef[k] !== "-") {
          coverageByBase[circular ? mod(rPos, refLen) : rPos]++;
          rPos++;
        }
      }
    }
  }

  rawVariants.sort((a, b) => a.refPos - b.refPos || a.id.localeCompare(b.id));
  const classifiedVariants = classifyVariants(reference, rawVariants, codingFeatures);
  const impactSummary = summarizeVariantImpacts(classifiedVariants);
  const coverageIntervals = buildCoverageIntervals(coverageByBase);
  const depthStats = computeDepthStats(coverageByBase);

  let coveredBases = 0;
  for (let i = 0; i < refLen; i++) {
    if (coverageByBase[i] > 0) coveredBases++;
  }
  const coveragePercent =
    refLen > 0 ? Math.round((coveredBases / refLen) * 10000) / 100 : 0;

  let status: VerificationReport["status"];
  let verificationStatus: VerificationStatus;
  let passed: boolean;

  if (coveragePercent < minCoveragePercent) {
    status = "insufficient_coverage";
    verificationStatus = "unverified";
    passed = false;
  } else if (classifiedVariants.length > 0) {
    status = "mismatches";
    verificationStatus = "mismatches";
    passed = false;
  } else {
    status = "verified";
    verificationStatus = "verified";
    passed = true;
  }

  const record: AlignmentRecord = {
    id: `aln-consensus-1`,
    readName: read.id,
    readFormat: "consensus",
    strand,
    refStart,
    refEnd,
    wrapsOrigin,
    alignedLength,
    identityPercent,
    variants: classifiedVariants,
    passed: classifiedVariants.length === 0 && coveragePercent >= minCoveragePercent,
    createdAt: verifiedAt,
  };

  const summary =
    status === "verified"
      ? `100% identity across ${coveredBases.toLocaleString()} bp (circular consensus verified)`
      : status === "mismatches"
        ? `${classifiedVariants.length} variant${classifiedVariants.length === 1 ? "" : "s"} called across ${coveredBases.toLocaleString()} bp (${identityPercent}% identity)`
        : `Insufficient coverage (${coveragePercent}% of ${refLen.toLocaleString()} bp)`;

  return {
    constructId: reference.id,
    constructName: reference.name,
    constructLength: refLen,
    verifiedAt,
    verificationMode: "consensus",
    passed,
    status,
    verificationStatus,
    coveragePercent,
    coverageByBase,
    coverageIntervals,
    ...depthStats,
    consensusSequence: alignedConsensus,
    alignments: [record],
    variants: classifiedVariants,
    impactSummary,
    summary,
  };
}

function verifyNanoporeReadPile(
  reference: Construct,
  reads: NanoporeReadInput[],
  options: WholePlasmidVerifyOptions,
  verifiedAt: string,
): WholePlasmidVerificationReport {
  const refSeq = reference.sequence.toUpperCase().replace(/U/g, "T");
  const refLen = refSeq.length;
  const circular = options.circularReference ?? reference.topology === "circular";
  const minAlleleFraction = options.minAlleleFraction ?? 0.35;
  const minDepth = options.minDepth ?? 5;
  const minCoveragePercent = options.minCoveragePercent ?? 95;
  const minReadIdentity = options.minReadIdentity ?? 75;
  const minAltReads = minDepth <= 2 ? 1 : 2;

  const refIndex = createReferenceKmerIndex(refSeq, circular, 11);
  const codingFeatures = indexCodingFeatures(reference);

  // Per-base pileup accumulators
  const coverageByBase = new Array<number>(refLen).fill(0);
  const baseCounts = new Uint32Array(refLen * 4);
  const baseQualSums = new Uint32Array(refLen * 4);
  const insCounts: Array<Map<string, number> | null> = new Array(refLen).fill(null);
  const delCounts: Array<Map<string, number> | null> = new Array(refLen).fill(null);

  const alignments: AlignmentRecord[] = [];
  let acceptedReads = 0;

  for (let rIdx = 0; rIdx < reads.length; rIdx++) {
    const read = reads[rIdx];
    const cleanSeq = read.sequence.toUpperCase().replace(/U/g, "T").replace(/\s+/g, "");
    if (cleanSeq.length < 20) continue;

    const aln = alignPairwise(refSeq, cleanSeq, {
      ...options,
      mode: options.mode ?? "semi_global",
      autoOrient: options.autoOrient ?? true,
      circularReference: circular,
      readName: read.id,
      referenceIndex: refIndex,
    });

    const meanQual =
      read.qualities && read.qualities.length > 0
        ? Math.round(
            (read.qualities.reduce((a, b) => a + b, 0) / read.qualities.length) * 100,
          ) / 100
        : undefined;

    if (aln.alignedRef.length === 0 || aln.identityPercent < minReadIdentity) {
      alignments.push({
        id: `aln-ont-${rIdx + 1}`,
        readName: read.id,
        readFormat: read.qualities && read.qualities.length > 0 ? "fastq" : "fasta",
        strand: aln.strand,
        refStart: aln.refStart,
        refEnd: aln.refEnd,
        wrapsOrigin: aln.wrapsOrigin,
        alignedLength: aln.alignedRead.replace(/-/g, "").length,
        identityPercent: aln.identityPercent,
        meanQuality: meanQual,
        variants: [],
        passed: false,
        createdAt: verifiedAt,
      });
      continue;
    }

    acceptedReads++;

    // Accumulate pileup from gapped alignment
    const aRef = aln.alignedRef;
    const aRead = aln.alignedRead;
    const aLen = aRef.length;
    const quals = read.qualities;
    const qLen = cleanSeq.length;

    let rPos = aln.refStart;
    let qPos = aln.readStart;
    let k = 0;

    while (k < aLen) {
      const rCh = aRef[k];
      const qCh = aRead[k];

      if (rCh === "-") {
        let insSeq = "";
        while (k < aLen && aRef[k] === "-") {
          insSeq += aRead[k];
          qPos++;
          k++;
        }
        const pos = circular ? mod(rPos, refLen) : rPos;
        if (pos >= 0 && pos < refLen) {
          let map = insCounts[pos];
          if (!map) {
            map = new Map<string, number>();
            insCounts[pos] = map;
          }
          map.set(insSeq, (map.get(insSeq) ?? 0) + 1);
        }
      } else if (qCh === "-") {
        const startR = rPos;
        let delSeq = "";
        while (k < aLen && aRead[k] === "-") {
          const p = circular ? mod(rPos, refLen) : rPos;
          if (p >= 0 && p < refLen) coverageByBase[p]++;
          delSeq += aRef[k];
          rPos++;
          k++;
        }
        const pos = circular ? mod(startR, refLen) : startR;
        if (pos >= 0 && pos < refLen) {
          let map = delCounts[pos];
          if (!map) {
            map = new Map<string, number>();
            delCounts[pos] = map;
          }
          map.set(delSeq, (map.get(delSeq) ?? 0) + 1);
        }
      } else {
        const pos = circular ? mod(rPos, refLen) : rPos;
        if (pos >= 0 && pos < refLen) {
          coverageByBase[pos]++;
          const bIdx = baseToIndex(qCh);
          if (bIdx >= 0) {
            baseCounts[pos * 4 + bIdx]++;
            if (quals && quals.length === qLen) {
              const rawQIdx = aln.strand === 1 ? qPos : qLen - 1 - qPos;
              if (rawQIdx >= 0 && rawQIdx < quals.length) {
                baseQualSums[pos * 4 + bIdx] += quals[rawQIdx];
              }
            }
          }
        }
        rPos++;
        qPos++;
        k++;
      }
    }

    alignments.push({
      id: `aln-ont-${rIdx + 1}`,
      readName: read.id,
      readFormat: read.qualities && read.qualities.length > 0 ? "fastq" : "fasta",
      strand: aln.strand,
      refStart: aln.refStart,
      refEnd: aln.refEnd,
      wrapsOrigin: aln.wrapsOrigin,
      alignedLength: aRead.replace(/-/g, "").length,
      identityPercent: aln.identityPercent,
      meanQuality: meanQual,
      variants: [], // consensus-level variants are called from the full pileup below
      passed: true,
      createdAt: verifiedAt,
    });
  }

  // Call true consensus variants from pileup using a 2-pass loop so origin-wrapping deletions
  // populate `deletedMask[0..k]` BEFORE bases `0..k` are emitted into `consensusParts`.
  const rawVariants: VariantCall[] = [];
  const deletedMask = new Uint8Array(refLen);
  const consensusParts: string[] = [];
  let varCounter = 0;

  // Helper for consensus insertion selection (clusters same-length multi-bp noisy ONT insertions)
  const resolveInsertionCall = (
    iMap: Map<string, number>,
  ): { seq: string; count: number } => {
    let bestExactSeq = "";
    let bestExactCount = 0;
    const byLength = new Map<number, Array<{ seq: string; count: number }>>();
    for (const [seq, count] of iMap.entries()) {
      if (count > bestExactCount) {
        bestExactCount = count;
        bestExactSeq = seq;
      }
      if (seq.length >= 2) {
        let bucket = byLength.get(seq.length);
        if (!bucket) {
          bucket = [];
          byLength.set(seq.length, bucket);
        }
        bucket.push({ seq, count });
      }
    }
    let bestSeq = bestExactSeq;
    let bestCount = bestExactCount;

    for (const [len, items] of byLength.entries()) {
      if (items.length <= 1) continue;
      // Compute per-position majority consensus across reads sharing this insertion length
      let consensus = "";
      for (let p = 0; p < len; p++) {
        const colCounts = [0, 0, 0, 0];
        for (const it of items) {
          const bIdx = baseToIndex(it.seq[p]);
          if (bIdx >= 0) colCounts[bIdx] += it.count;
        }
        let maxB = 0;
        for (let b = 1; b < 4; b++) {
          if (colCounts[b] > colCounts[maxB]) maxB = b;
        }
        consensus += BASES[maxB];
      }
      // Count only reads sufficiently similar (>=60% identity) to this length-cluster consensus
      let clusterSupport = 0;
      for (const it of items) {
        let matches = 0;
        for (let p = 0; p < len; p++) {
          if (it.seq[p] === consensus[p]) matches++;
        }
        if (matches / len >= 0.6) {
          clusterSupport += it.count;
        }
      }
      if (clusterSupport > bestCount) {
        bestCount = clusterSupport;
        bestSeq = consensus;
      }
    }
    return { seq: bestSeq, count: bestCount };
  };

  // Pass 1: Call all deletions across 0..refLen-1 and populate `deletedMask` (including origin-wrapping spans)
  for (let pos = 0; pos < refLen; pos++) {
    if (deletedMask[pos] === 1) continue;
    const depth = coverageByBase[pos];
    const dMap = delCounts[pos];
    if (!dMap || depth < minDepth) continue;

    let bestDel = "";
    let bestCount = 0;
    for (const [seq, count] of dMap.entries()) {
      if (count > bestCount) {
        bestCount = count;
        bestDel = seq;
      }
    }
    if (bestCount >= minAltReads && bestCount / depth >= minAlleleFraction) {
      const rawEnd = pos + bestDel.length;
      const normEnd = circular && rawEnd > refLen ? mod(rawEnd, refLen) : rawEnd;
      rawVariants.push({
        id: `pileup-v-${++varCounter}`,
        refPos: pos,
        refEnd: normEnd,
        readPos: pos,
        refBase: bestDel,
        readBase: "",
        type: "deletion",
        impact: "non_coding",
      });
      for (let d = 0; d < bestDel.length; d++) {
        const dp = circular ? mod(pos + d, refLen) : pos + d;
        if (dp < refLen) deletedMask[dp] = 1;
      }
    }
  }

  // Pass 2: Emit insertions, skip deleted positions, and call substitutions / reference consensus
  for (let pos = 0; pos < refLen; pos++) {
    const depth = coverageByBase[pos];

    // 1. Check insertions immediately before pos
    const iMap = insCounts[pos];
    if (iMap && depth >= minDepth) {
      const { seq: bestIns, count: bestCount } = resolveInsertionCall(iMap);
      if (bestIns.length > 0 && bestCount >= minAltReads && bestCount / depth >= minAlleleFraction) {
        rawVariants.push({
          id: `pileup-v-${++varCounter}`,
          refPos: pos,
          refEnd: pos,
          readPos: pos,
          refBase: "",
          readBase: bestIns,
          type: "insertion",
          impact: "non_coding",
        });
        consensusParts.push(bestIns);
      }
    }

    // 2. Skip bases masked by any deletion (including origin-wrapping deletions from Pass 1)
    if (deletedMask[pos] === 1) {
      continue;
    }

    // 3. Check substitutions and emit consensus base (always emit refCh when no variant is called)
    const refCh = refSeq[pos];
    const refBaseIdx = baseToIndex(refCh);
    const offset = pos * 4;

    let bestAltIdx = -1;
    let bestAltCount = 0;

    for (let b = 0; b < 4; b++) {
      const cnt = baseCounts[offset + b];
      if (b !== refBaseIdx && cnt > bestAltCount) {
        bestAltCount = cnt;
        bestAltIdx = b;
      }
    }

    if (
      depth >= minDepth &&
      bestAltIdx >= 0 &&
      bestAltCount >= minAltReads &&
      bestAltCount / depth >= minAlleleFraction
    ) {
      const altBase = BASES[bestAltIdx];
      const qualSum = baseQualSums[offset + bestAltIdx];
      const meanAltQual =
        qualSum > 0 ? Math.round(qualSum / bestAltCount) : undefined;

      rawVariants.push({
        id: `pileup-v-${++varCounter}`,
        refPos: pos,
        refEnd: pos + 1,
        readPos: pos,
        refBase: refCh,
        readBase: altBase,
        type: "substitution",
        impact: "non_coding",
        quality: meanAltQual,
      });
      consensusParts.push(altBase);
    } else {
      // No variant met calling thresholds: keep reference base so `status: "verified"` never
      // contradicts `consensusSequence`.
      consensusParts.push(refCh);
    }
  }

  rawVariants.sort((a, b) => a.refPos - b.refPos || a.id.localeCompare(b.id));

  const classifiedVariants = classifyVariants(reference, rawVariants, codingFeatures);
  const impactSummary = summarizeVariantImpacts(classifiedVariants);
  const coverageIntervals = buildCoverageIntervals(coverageByBase);
  const depthStats = computeDepthStats(coverageByBase);

  let coveredBases = 0;
  for (let i = 0; i < refLen; i++) {
    if (coverageByBase[i] > 0) coveredBases++;
  }
  const coveragePercent =
    refLen > 0 ? Math.round((coveredBases / refLen) * 10000) / 100 : 0;

  let status: VerificationReport["status"];
  let verificationStatus: VerificationStatus;
  let passed: boolean;

  if (acceptedReads === 0 || coveragePercent < minCoveragePercent) {
    status = "insufficient_coverage";
    verificationStatus = "unverified";
    passed = false;
  } else if (classifiedVariants.length > 0) {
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
      ? `100% identity across ${coveredBases.toLocaleString()} bp (${acceptedReads}/${reads.length} reads, ${depthStats.meanDepth}x mean depth)`
      : status === "mismatches"
        ? `${classifiedVariants.length} consensus variant${classifiedVariants.length === 1 ? "" : "s"} called across ${coveredBases.toLocaleString()} bp (${acceptedReads}/${reads.length} reads, ${depthStats.meanDepth}x mean depth)`
        : `Insufficient coverage (${coveragePercent}% of ${refLen.toLocaleString()} bp, ${acceptedReads}/${reads.length} reads aligned)`;

  return {
    constructId: reference.id,
    constructName: reference.name,
    constructLength: refLen,
    verifiedAt,
    verificationMode: "read_pile",
    passed,
    status,
    verificationStatus,
    coveragePercent,
    coverageByBase,
    coverageIntervals,
    ...depthStats,
    consensusSequence: consensusParts.join(""),
    alignments,
    variants: classifiedVariants,
    impactSummary,
    summary,
  };
}

/**
 * Verify a whole plasmid Construct against either:
 * - A single Plasmidsaurus/assembled circular consensus FASTA (even if rotated or reverse-complemented), OR
 * - A pile of raw Nanopore FASTQ reads (filtering low-support sequencing & homopolymer noise).
 */
export function verifyWholePlasmid(
  reference: Construct,
  reads: NanoporeReadInput[],
  options: WholePlasmidVerifyOptions = {},
): WholePlasmidVerificationReport {
  const verifiedAt = new Date().toISOString();

  if (reads.length === 0) {
    const refLen = reference.sequence.length;
    return {
      constructId: reference.id,
      constructName: reference.name,
      constructLength: refLen,
      verifiedAt,
      verificationMode: options.verificationMode === "consensus" ? "consensus" : "read_pile",
      passed: false,
      status: "insufficient_coverage",
      verificationStatus: "unverified",
      coveragePercent: 0,
      coverageByBase: new Array<number>(refLen).fill(0),
      coverageIntervals: [],
      meanDepth: 0,
      minDepth: 0,
      maxDepth: 0,
      medianDepth: 0,
      consensusSequence: "",
      alignments: [],
      variants: [],
      impactSummary: summarizeVariantImpacts([]),
      summary: "No sequencing reads provided.",
    };
  }

  const mode =
    options.verificationMode && options.verificationMode !== "auto"
      ? options.verificationMode
      : reads.length === 1
        ? "consensus"
        : "read_pile";

  if (mode === "consensus") {
    return verifyAssembledConsensus(reference, reads[0], options, verifiedAt);
  }
  return verifyNanoporeReadPile(reference, reads, options, verifiedAt);
}
