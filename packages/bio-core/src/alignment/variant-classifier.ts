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
  if (
    feature.type === "CDS" ||
    feature.type === "reporter" ||
    feature.type === "resistance"
  ) {
    return true;
  }
  if (feature.type === "gene" && feature.translationTable !== undefined) {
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
  deletedCdsIndices: Set<number>;
} | null {
  if (delLen <= 0 || seqLen <= 0) return null;
  for (const cf of codingFeatures) {
    let minCdsIdx = Number.POSITIVE_INFINITY;
    let maxCdsIdx = -1;
    let overlapLen = 0;
    const deletedCdsIndices = new Set<number>();
    for (let d = 0; d < delLen; d++) {
      const pos = circular ? mod(refPos + d, seqLen) : refPos + d;
      if (pos < 0 || pos >= seqLen) continue;
      const idx = cf.constructToCds.get(pos);
      if (idx !== undefined) {
        if (!deletedCdsIndices.has(idx)) {
          deletedCdsIndices.add(idx);
          overlapLen++;
          if (idx < minCdsIdx) minCdsIdx = idx;
          if (idx > maxCdsIdx) maxCdsIdx = idx;
        }
      }
    }
    if (overlapLen > 0) {
      return { cf, minCdsIdx, maxCdsIdx, overlapLen, deletedCdsIndices };
    }
  }
  return null;
}

function findCodingFeatureForVariant(
  codingFeatures: IndexedCodingFeature[],
  refPos: number,
  isInsertion: boolean,
  seqLen = 0,
  circular = false,
): { cf: IndexedCodingFeature; cdsIdx: number } | null {
  for (const cf of codingFeatures) {
    const idx = cf.constructToCds.get(refPos);
    if (idx === undefined) continue;
    // An insertion at refPos occurs immediately BEFORE refPos on the forward strand.
    // It is strictly exonic iff BOTH refPos and its immediately preceding construct base
    // belong to the CDS and are consecutive in CDS order (this excludes 5'/3' CDS boundaries
    // AND intronic insertions immediately before exon 2+, while allowing circular origin-wrapping exons).
    if (isInsertion) {
      const prevPos = circular && seqLen > 0 ? mod(refPos - 1, seqLen) : refPos - 1;
      const prevIdx = cf.constructToCds.get(prevPos);
      if (prevIdx === undefined || Math.abs(idx - prevIdx) !== 1) {
        continue;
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

  const seqLen = construct.sequence.length;
  const circular = construct.topology === "circular";

  // Group single-base substitutions by (featureId, codonIndex) -> Map<codonOff, Set<codingBase>>
  // so distinct positions in the same codon combine jointly WITHOUT letting conflicting variants
  // at the exact same refPos overwrite each other.
  const codonOverrides = new Map<string, Map<number, Set<string>>>();
  for (const v of variants) {
    if (v.type !== "substitution" && v.type !== "ambiguous") continue;
    if (v.readBase.length !== 1) continue;
    const hit = findCodingFeatureForVariant(codingFeatures, v.refPos, false, seqLen, circular);
    if (!hit) continue;
    const codonIdx = Math.floor(hit.cdsIdx / 3);
    const codonOff = hit.cdsIdx % 3;
    const key = `${hit.cf.feature.id}:${codonIdx}`;
    let map = codonOverrides.get(key);
    if (!map) {
      map = new Map<number, Set<string>>();
      codonOverrides.set(key, map);
    }
    const codingBase =
      hit.cf.feature.strand === -1
        ? complement(v.readBase.toUpperCase(), false)
        : v.readBase.toUpperCase();
    let bases = map.get(codonOff);
    if (!bases) {
      bases = new Set<string>();
      map.set(codonOff, bases);
    }
    bases.add(codingBase);
  }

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

      const { cf, minCdsIdx, maxCdsIdx, overlapLen, deletedCdsIndices } = delHit;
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

      // Reconstruct affected reference codons and mutated coding sequence for 3n-bp deletions
      const totalCompleteCodons = Math.floor(cf.cdsSequence.length / 3);
      const spanStartNt = startCodonIdx * 3;
      const spanEndNt = Math.min(totalCompleteCodons * 3, (endCodonIdx + 1) * 3);
      const refSpanDna =
        spanEndNt > spanStartNt ? cf.cdsSequence.slice(spanStartNt, spanEndNt) : "";
      let mutSpanDna = "";
      for (let idx = spanStartNt; idx < spanEndNt; idx++) {
        if (!deletedCdsIndices.has(idx)) {
          mutSpanDna += cf.cdsSequence[idx];
        }
      }

      const refAas =
        refSpanDna.length >= 3
          ? translateDna(refSpanDna, { table: cf.translationTable, includeStopSymbol: true })
          : "";
      const mutAas =
        mutSpanDna.length >= 3
          ? translateDna(mutSpanDna, { table: cf.translationTable, includeStopSymbol: true })
          : "";

      // Exact START codon loss (deleting codon 0 or destroying initiation codon) -> severe frameshift impact
      if (startCodonIdx === 0 && (minCdsIdx === 0 || (mutAas.length > 0 && mutAas[0] !== refAas[0]))) {
        return {
          ...v,
          impact: "frameshift",
          featureName: cf.feature.name,
          aaChange: `${startRefAa}1?`,
        };
      }

      // Terminal STOP codon loss (readthrough) -> severe nonsense impact
      const terminalCodonIdx = totalCompleteCodons - 1;
      if (
        endCodonIdx === terminalCodonIdx &&
        refAas.endsWith("*") &&
        !mutAas.endsWith("*")
      ) {
        return {
          ...v,
          impact: "nonsense",
          featureName: cf.feature.name,
          aaChange: `*${terminalCodonIdx + 1}ext*?`,
        };
      }

      // Cross-codon chimeric deletion creating a premature STOP codon -> nonsense
      if (!refAas.includes("*") && mutAas.includes("*")) {
        const aaChange =
          startAaPos === endAaPos
            ? `${startRefAa}${startAaPos}delins${mutAas}`
            : `${startRefAa}${startAaPos}_${endRefAa}${endAaPos}delins${mutAas}`;
        return {
          ...v,
          impact: "nonsense",
          featureName: cf.feature.name,
          aaChange,
        };
      }

      // Clean codon-aligned deletion vs chimeric cross-codon delins
      if (mutAas.length === 0) {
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

      // Trim identical prefix/suffix amino acids to report exact chimeric replacement
      let p = 0;
      while (p < refAas.length && p < mutAas.length && refAas[p] === mutAas[p]) p++;
      let s = 0;
      while (
        s < refAas.length - p &&
        s < mutAas.length - p &&
        refAas[refAas.length - 1 - s] === mutAas[mutAas.length - 1 - s]
      ) {
        s++;
      }
      const remRef = refAas.slice(p, refAas.length - s);
      const remMut = mutAas.slice(p, mutAas.length - s);
      const effStartPos = startAaPos + p;
      const effEndPos = endAaPos - s;

      let aaChange: string;
      if (remMut.length === 0 && remRef.length > 0) {
        aaChange =
          remRef.length === 1
            ? `${remRef[0]}${effStartPos}del`
            : `${remRef[0]}${effStartPos}_${remRef[remRef.length - 1]}${effEndPos}del`;
      } else if (remRef.length > 0) {
        aaChange =
          remRef.length === 1
            ? `${remRef[0]}${effStartPos}delins${remMut}`
            : `${remRef[0]}${effStartPos}_${remRef[remRef.length - 1]}${effEndPos}delins${remMut}`;
      } else {
        aaChange = `${startRefAa}${startAaPos}_${endRefAa}${endAaPos}del`;
      }

      return {
        ...v,
        impact: "in_frame_indel",
        featureName: cf.feature.name,
        aaChange,
      };
    }

    const isInsertion = v.type === "insertion";
    const hit = findCodingFeatureForVariant(codingFeatures, v.refPos, isInsertion, seqLen, circular);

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
      // In 5'->3' CDS order, an insertion before forward refPos sits before cdsIdx on +1 strand,
      // and immediately after cdsIdx (i.e. at cdsIdx + 1) on -1 strand.
      const cdsInsertOffset = cf.feature.strand === -1 ? cdsIdx + 1 : cdsIdx;
      const offsetInCodon = cdsInsertOffset % 3;

      if (offsetInCodon === 0) {
        const insAa = translateDna(insCoding, {
          table: cf.translationTable,
          includeStopSymbol: true,
        });
        const impact: AlignmentVariant["impact"] = insAa.includes("*")
          ? "nonsense"
          : "in_frame_indel";
        return {
          ...v,
          impact,
          featureName: cf.feature.name,
          aaChange: `${refAa}${aaPos}ins${insAa}`,
        };
      }

      // Insertion splits a codon: reconstruct affected codon + inserted sequence and translate
      const splitCodonIdx = Math.floor(cdsInsertOffset / 3);
      const splitAaPos = splitCodonIdx + 1;
      const splitRefCodon =
        splitCodonIdx * 3 + 3 <= cf.cdsSequence.length
          ? cf.cdsSequence.slice(splitCodonIdx * 3, splitCodonIdx * 3 + 3)
          : "";
      if (splitRefCodon.length === 3) {
        const splitRefAa = translateCodon(splitRefCodon, cf.translationTable);
        const mutDna =
          splitRefCodon.slice(0, offsetInCodon) + insCoding + splitRefCodon.slice(offsetInCodon);
        const mutAas = translateDna(mutDna, {
          table: cf.translationTable,
          includeStopSymbol: true,
        });
        const impact: AlignmentVariant["impact"] =
          splitRefAa !== "*" && mutAas.includes("*") ? "nonsense" : "in_frame_indel";
        let aaChange: string;
        if (mutAas.startsWith(splitRefAa)) {
          aaChange = `${splitRefAa}${splitAaPos}ins${mutAas.slice(1)}`;
        } else if (mutAas.endsWith(splitRefAa)) {
          aaChange = `${splitRefAa}${splitAaPos}ins${mutAas.slice(0, -1)}`;
        } else {
          aaChange = `${splitRefAa}${splitAaPos}delins${mutAas}`;
        }
        return {
          ...v,
          impact,
          featureName: cf.feature.name,
          aaChange,
        };
      }

      const insAa = translateDna(insCoding, {
        table: cf.translationTable,
        includeStopSymbol: true,
      });
      return {
        ...v,
        impact: insAa.includes("*") ? "nonsense" : "in_frame_indel",
        featureName: cf.feature.name,
        aaChange: `${refAa}${aaPos}ins${insAa}`,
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
    const codonOff = cdsIdx % 3;
    const codonChars = [refCodon[0], refCodon[1], refCodon[2]];
    if (overrides) {
      for (const [off, bases] of overrides.entries()) {
        if (off !== codonOff && bases.size === 1) {
          codonChars[off] = bases.values().next().value!;
        }
      }
    }
    // Always apply THIS variant's own coding base at its own codon offset
    codonChars[codonOff] =
      cf.feature.strand === -1
        ? complement(v.readBase.toUpperCase(), false)
        : v.readBase.toUpperCase();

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
