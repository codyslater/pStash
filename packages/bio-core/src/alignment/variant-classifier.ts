/**
 * CDS variant impact classification (Silent, Missense, Nonsense, In-frame Indel, Frameshift, Non-coding)
 * and coverage interval / summary helpers shared across Sanger, Nanopore, and CRISPR base-editing.
 */

import type {
  AlignmentVariant,
  Construct,
  Feature,
  FeatureSegment,
} from "../types/construct";
import type { CoverageInterval, VerificationReport } from "../types/alignment";
import { complement, reverseComplement } from "../sequence/iupac";
import { translateCodon, translateDna } from "../sequence/translation";

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

/**
 * Determine whether a construct Feature represents a translated coding sequence.
 */
export function isCodingFeature(feature: Feature): boolean {
  if (feature.type === "CDS") return true;
  if (
    (feature.type === "reporter" ||
      feature.type === "resistance" ||
      feature.type === "gene") &&
    feature.translationTable !== undefined
  ) {
    return true;
  }
  return false;
}

function expandSegmentCoords(seg: FeatureSegment, seqLen: number, circular: boolean): number[] {
  const coords: number[] = [];
  if (seqLen === 0) return coords;

  if (seg.start <= seg.end) {
    const s = Math.max(0, Math.min(seqLen, seg.start));
    const e = Math.max(0, Math.min(seqLen, seg.end));
    for (let p = s; p < e; p++) coords.push(p);
  } else if (circular) {
    const s = mod(seg.start, seqLen);
    const e = mod(seg.end, seqLen);
    for (let p = s; p < seqLen; p++) coords.push(p);
    for (let p = 0; p < e; p++) coords.push(p);
  }
  return coords;
}

export interface IndexedCodingFeature {
  feature: Feature;
  /** Construct base index for each 0-based CDS nucleotide position (5'->3' in coding frame). */
  cdsToConstruct: number[];
  /** Map from 0-based construct position -> 0-based CDS nucleotide index. */
  constructToCds: Map<number, number>;
  /** 5'->3' coding strand DNA sequence. */
  cdsSequence: string;
  translationTable: number;
}

/**
 * Build indexed coordinate maps for all coding features on a Construct, sorted from most specific
 * (shortest coding length, with `type === "CDS"` tie-breaker) to broadest.
 */
export function indexCodingFeatures(construct: Construct): IndexedCodingFeature[] {
  const seq = construct.sequence.toUpperCase();
  const seqLen = seq.length;
  const circular = construct.topology === "circular";
  const indexed: IndexedCodingFeature[] = [];

  for (const feature of construct.features) {
    if (!isCodingFeature(feature)) continue;
    const forwardCoords: number[] = [];
    for (const seg of feature.segments) {
      const segCoords = expandSegmentCoords(seg, seqLen, circular);
      for (let i = 0; i < segCoords.length; i++) {
        forwardCoords.push(segCoords[i]);
      }
    }
    if (forwardCoords.length < 3) continue;

    const cdsToConstruct =
      feature.strand === -1 ? forwardCoords.slice().reverse() : forwardCoords;
    const constructToCds = new Map<number, number>();
    const cdsChars = new Array<string>(cdsToConstruct.length);

    for (let i = 0; i < cdsToConstruct.length; i++) {
      const pos = cdsToConstruct[i];
      constructToCds.set(pos, i);
      const base = seq[pos] ?? "N";
      cdsChars[i] = feature.strand === -1 ? complement(base, false) : base;
    }

    indexed.push({
      feature,
      cdsToConstruct,
      constructToCds,
      cdsSequence: cdsChars.join(""),
      translationTable: feature.translationTable ?? 1,
    });
  }

  // Prefer the most specific (shortest) overlapping coding feature (e.g. "eGFP" over "6xHis-eGFP",
  // or "CDS" over an enclosing "gene"). On equal length, prefer explicit type === "CDS".
  indexed.sort((a, b) => {
    const lenDiff = a.cdsToConstruct.length - b.cdsToConstruct.length;
    if (lenDiff !== 0) return lenDiff;
    const aIsCds = a.feature.type === "CDS" ? 0 : 1;
    const bIsCds = b.feature.type === "CDS" ? 0 : 1;
    return aIsCds - bIsCds;
  });

  return indexed;
}

function findOverlappingFeatureName(construct: Construct, refPos: number): string | undefined {
  const seqLen = construct.sequence.length;
  const circular = construct.topology === "circular";
  let best: { name: string; span: number } | null = null;

  for (const f of construct.features) {
    let totalSpan = 0;
    let hits = false;
    for (const seg of f.segments) {
      if (seg.start <= seg.end) {
        totalSpan += seg.end - seg.start;
        if (refPos >= seg.start && refPos < seg.end) hits = true;
      } else if (circular) {
        totalSpan += seqLen - seg.start + seg.end;
        if (refPos >= seg.start || refPos < seg.end) hits = true;
      }
    }
    if (hits && (!best || totalSpan < best.span)) {
      best = { name: f.name, span: totalSpan };
    }
  }
  return best?.name;
}

function findCodingFeatureForDeletion(
  codingFeatures: IndexedCodingFeature[],
  refPos: number,
  delLen: number,
  seqLen: number,
  circular: boolean,
): {
  cf: IndexedCodingFeature;
  minCdsIdx: number;
  maxCdsIdx: number;
  overlapLen: number;
} | null {
  if (delLen <= 0 || seqLen <= 0) return null;
  for (const cf of codingFeatures) {
    let minCdsIdx = Number.POSITIVE_INFINITY;
    let maxCdsIdx = -1;
    let overlapLen = 0;
    for (let d = 0; d < delLen; d++) {
      const pos = circular ? mod(refPos + d, seqLen) : refPos + d;
      if (pos < 0 || pos >= seqLen) continue;
      const idx = cf.constructToCds.get(pos);
      if (idx !== undefined) {
        overlapLen++;
        if (idx < minCdsIdx) minCdsIdx = idx;
        if (idx > maxCdsIdx) maxCdsIdx = idx;
      }
    }
    if (overlapLen > 0) {
      return { cf, minCdsIdx, maxCdsIdx, overlapLen };
    }
  }
  return null;
}

function findCodingFeatureForVariant(
  codingFeatures: IndexedCodingFeature[],
  refPos: number,
  isInsertion: boolean,
): { cf: IndexedCodingFeature; cdsIdx: number } | null {
  for (const cf of codingFeatures) {
    const idx = cf.constructToCds.get(refPos);
    if (idx === undefined) continue;
    // An insertion at refPos occurs immediately BEFORE refPos on the forward strand.
    // Ignore insertions right at the very 5' boundary before the first base of the CDS.
    if (isInsertion) {
      if (cf.feature.strand === -1) {
        // On -1 strand, forward refPos is immediately downstream of cdsIdx in CDS order.
        // Boundary before the lowest forward coord (i.e. 3' end of -1 CDS) is outside.
        if (idx >= cf.cdsToConstruct.length - 1) continue;
      } else {
        if (idx === 0) continue;
      }
    }
    return { cf, cdsIdx: idx };
  }
  return null;
}

export interface SingleSubstitutionEffect {
  impact: AlignmentVariant["impact"];
  featureName?: string;
  aaChange?: string;
}

/**
 * Predict the coding impact and protein notation (e.g. "Y67H", "Q88*", "L65L")
 * of a single-nucleotide substitution at `refPos` (forward-strand 0-indexed) to `forwardAltBase`.
 */
export function classifySingleSubstitution(
  construct: Construct,
  refPos: number,
  forwardAltBase: string,
  preindexed?: IndexedCodingFeature[],
): SingleSubstitutionEffect {
  const codingFeatures = preindexed ?? indexCodingFeatures(construct);
  const hit = findCodingFeatureForVariant(codingFeatures, refPos, false);
  if (!hit) {
    return {
      impact: "non_coding",
      featureName: findOverlappingFeatureName(construct, refPos),
    };
  }

  const { cf, cdsIdx } = hit;
  const codonIndex = Math.floor(cdsIdx / 3);
  const codonOffset = cdsIdx % 3;
  if (codonIndex * 3 + 3 > cf.cdsSequence.length) {
    return {
      impact: "non_coding",
      featureName: cf.feature.name,
    };
  }

  const refCodon = cf.cdsSequence.slice(codonIndex * 3, codonIndex * 3 + 3);
  const altBaseCoding =
    cf.feature.strand === -1
      ? complement(forwardAltBase.toUpperCase(), false)
      : forwardAltBase.toUpperCase();

  const mutCodon =
    refCodon.slice(0, codonOffset) + altBaseCoding + refCodon.slice(codonOffset + 1);

  const refAa = translateCodon(refCodon, cf.translationTable);
  const mutAa = translateCodon(mutCodon, cf.translationTable);
  const aaPos = codonIndex + 1;

  if (mutAa === refAa) {
    return {
      impact: "silent",
      featureName: cf.feature.name,
      aaChange: `${refAa}${aaPos}${mutAa}`,
    };
  }
  if (mutAa === "*" && refAa !== "*") {
    return {
      impact: "nonsense",
      featureName: cf.feature.name,
      aaChange: `${refAa}${aaPos}*`,
    };
  }
  return {
    impact: "missense",
    featureName: cf.feature.name,
    aaChange: `${refAa}${aaPos}${mutAa}`,
  };
}

/**
 * Classify a list of AlignmentVariant calls against all annotated CDS features on `construct`.
 * Substitutions falling in the same codon of the same CDS are evaluated jointly so multi-nucleotide
 * codon changes translate accurately.
 */
export function classifyVariants(
  construct: Construct,
  variants: AlignmentVariant[],
  preindexed?: IndexedCodingFeature[],
): AlignmentVariant[] {
  if (variants.length === 0) return [];
  const codingFeatures = preindexed ?? indexCodingFeatures(construct);

  // Group single-base substitutions by (featureId, codonIndex) for joint codon translation
  const codonOverrides = new Map<string, Map<number, string>>();
  for (const v of variants) {
    if (v.type !== "substitution" && v.type !== "ambiguous") continue;
    if (v.readBase.length !== 1) continue;
    const hit = findCodingFeatureForVariant(codingFeatures, v.refPos, false);
    if (!hit) continue;
    const codonIdx = Math.floor(hit.cdsIdx / 3);
    const codonOff = hit.cdsIdx % 3;
    const key = `${hit.cf.feature.id}:${codonIdx}`;
    let map = codonOverrides.get(key);
    if (!map) {
      map = new Map<number, string>();
      codonOverrides.set(key, map);
    }
    const codingBase =
      hit.cf.feature.strand === -1
        ? complement(v.readBase.toUpperCase(), false)
        : v.readBase.toUpperCase();
    map.set(codonOff, codingBase);
  }

  const seqLen = construct.sequence.length;
  const circular = construct.topology === "circular";

  return variants.map((v) => {
    if (v.type === "deletion") {
      const delLen =
        v.refBase.length > 0
          ? v.refBase.length
          : v.refEnd >= v.refPos
            ? v.refEnd - v.refPos
            : circular && seqLen > 0
              ? seqLen - v.refPos + v.refEnd
              : 0;
      const delHit = findCodingFeatureForDeletion(
        codingFeatures,
        v.refPos,
        Math.max(1, delLen),
        seqLen,
        circular,
      );

      if (!delHit) {
        let nonCodingName = findOverlappingFeatureName(construct, v.refPos);
        if (!nonCodingName && delLen > 1 && seqLen > 0) {
          for (let d = 1; d < delLen && !nonCodingName; d++) {
            const p = circular ? mod(v.refPos + d, seqLen) : v.refPos + d;
            if (p >= 0 && p < seqLen) {
              nonCodingName = findOverlappingFeatureName(construct, p);
            }
          }
        }
        return {
          ...v,
          impact: "non_coding",
          featureName: nonCodingName,
          aaChange: undefined,
        };
      }

      const { cf, minCdsIdx, maxCdsIdx, overlapLen } = delHit;
      const startCodonIdx = Math.floor(minCdsIdx / 3);
      const endCodonIdx = Math.floor(maxCdsIdx / 3);
      const startAaPos = startCodonIdx + 1;
      const endAaPos = endCodonIdx + 1;
      const startCodon =
        startCodonIdx * 3 + 3 <= cf.cdsSequence.length
          ? cf.cdsSequence.slice(startCodonIdx * 3, startCodonIdx * 3 + 3)
          : "";
      const endCodon =
        endCodonIdx * 3 + 3 <= cf.cdsSequence.length
          ? cf.cdsSequence.slice(endCodonIdx * 3, endCodonIdx * 3 + 3)
          : "";
      const startRefAa =
        startCodon.length === 3 ? translateCodon(startCodon, cf.translationTable) : "X";
      const endRefAa =
        endCodon.length === 3 ? translateCodon(endCodon, cf.translationTable) : "X";

      // Boundary-spanning start-codon deletion or non-multiple-of-3 coding deletion -> frameshift
      const spansStartCodonBoundary = overlapLen < delLen && minCdsIdx < 3;
      if (overlapLen % 3 !== 0 || spansStartCodonBoundary) {
        return {
          ...v,
          impact: "frameshift",
          featureName: cf.feature.name,
          aaChange: `${startRefAa}${startAaPos}fs`,
        };
      }

      const aaChange =
        startAaPos === endAaPos
          ? `${startRefAa}${startAaPos}del`
          : `${startRefAa}${startAaPos}_${endRefAa}${endAaPos}del`;

      return {
        ...v,
        impact: "in_frame_indel",
        featureName: cf.feature.name,
        aaChange,
      };
    }

    const isInsertion = v.type === "insertion";
    const hit = findCodingFeatureForVariant(codingFeatures, v.refPos, isInsertion);

    if (!hit) {
      const nonCodingName = findOverlappingFeatureName(construct, v.refPos);
      return {
        ...v,
        impact: "non_coding",
        featureName: nonCodingName,
        aaChange: undefined,
      };
    }

    const { cf, cdsIdx } = hit;
    const codonIndex = Math.floor(cdsIdx / 3);
    const aaPos = codonIndex + 1;
    const codonStart = codonIndex * 3;
    const refCodon =
      codonStart + 3 <= cf.cdsSequence.length
        ? cf.cdsSequence.slice(codonStart, codonStart + 3)
        : "";
    const refAa = refCodon.length === 3 ? translateCodon(refCodon, cf.translationTable) : "X";

    if (v.type === "insertion") {
      const indelLen = v.readBase.length;
      if (indelLen % 3 !== 0) {
        return {
          ...v,
          impact: "frameshift",
          featureName: cf.feature.name,
          aaChange: `${refAa}${aaPos}fs`,
        };
      }

      const insCoding =
        cf.feature.strand === -1
          ? reverseComplement(v.readBase.toUpperCase(), false)
          : v.readBase.toUpperCase();
      const insAa = translateDna(insCoding, { table: cf.translationTable });
      const aaChange = `${refAa}${aaPos}ins${insAa}`;

      return {
        ...v,
        impact: "in_frame_indel",
        featureName: cf.feature.name,
        aaChange,
      };
    }

    // Substitution or ambiguous base
    if (refCodon.length < 3) {
      return {
        ...v,
        impact: "non_coding",
        featureName: cf.feature.name,
        aaChange: undefined,
      };
    }

    const key = `${cf.feature.id}:${codonIndex}`;
    const overrides = codonOverrides.get(key);
    const codonChars = [refCodon[0], refCodon[1], refCodon[2]];
    if (overrides) {
      for (const [off, base] of overrides.entries()) {
        codonChars[off] = base;
      }
    } else {
      const codonOff = cdsIdx % 3;
      codonChars[codonOff] =
        cf.feature.strand === -1
          ? complement(v.readBase.toUpperCase(), false)
          : v.readBase.toUpperCase();
    }

    const mutCodon = codonChars.join("");
    const mutAa = translateCodon(mutCodon, cf.translationTable);

    let impact: AlignmentVariant["impact"];
    let aaChange: string;
    if (mutAa === refAa) {
      impact = "silent";
      aaChange = `${refAa}${aaPos}${mutAa}`;
    } else if (mutAa === "*" && refAa !== "*") {
      impact = "nonsense";
      aaChange = `${refAa}${aaPos}*`;
    } else {
      impact = "missense";
      aaChange = `${refAa}${aaPos}${mutAa}`;
    }

    return {
      ...v,
      impact,
      featureName: cf.feature.name,
      aaChange,
    };
  });
}

/**
 * Summarize variant counts by functional impact.
 */
export function summarizeVariantImpacts(
  variants: AlignmentVariant[],
): VerificationReport["impactSummary"] {
  const summary: VerificationReport["impactSummary"] = {
    silent: 0,
    missense: 0,
    nonsense: 0,
    inFrameIndel: 0,
    frameshift: 0,
    nonCoding: 0,
  };
  for (const v of variants) {
    switch (v.impact) {
      case "silent":
        summary.silent++;
        break;
      case "missense":
        summary.missense++;
        break;
      case "nonsense":
        summary.nonsense++;
        break;
      case "in_frame_indel":
        summary.inFrameIndel++;
        break;
      case "frameshift":
        summary.frameshift++;
        break;
      case "non_coding":
        summary.nonCoding++;
        break;
      case "exact":
        break;
    }
  }
  return summary;
}

/**
 * Convert a per-base coverage depth array into run-length encoded non-zero CoverageInterval[].
 */
export function buildCoverageIntervals(coverageByBase: number[]): CoverageInterval[] {
  const intervals: CoverageInterval[] = [];
  const len = coverageByBase.length;
  let i = 0;
  while (i < len) {
    const depth = coverageByBase[i];
    if (depth <= 0) {
      i++;
      continue;
    }
    const start = i;
    while (i < len && coverageByBase[i] === depth) {
      i++;
    }
    intervals.push({ start, end: i, depth });
  }
  return intervals;
}
