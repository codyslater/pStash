/**
 * Restriction overhang compatibility and ligation scar analysis.
 *
 * Convention:
 * - Every `OverhangInfo.sequence` is written 5' -> 3' for that protruding single strand.
 * - Two ends are compatible iff both are blunt, OR they share the same overhang polarity
 *   (`5_prime` with `5_prime`, or `3_prime` with `3_prime`) and their 5'->3' overhang sequences
 *   are exact reverse complements of each other (so they base-pair antiparallel).
 */

import { getEnzyme as getDefaultEnzyme } from "@pstash/bio-data";
import type { OverhangInfo, RestrictionEnzyme } from "../types/enzymes";
import { iupacMatches, reverseComplement } from "../sequence/iupac";

export interface OverhangEnd extends OverhangInfo {
  /** Strand orientation of the cleavage site that generated this end (1 or -1). */
  strand?: 1 | -1;
}

export interface LigationCheckResult {
  compatible: boolean;
  /** Type of ligation junction ("sticky_5_prime", "sticky_3_prime", "blunt", or "incompatible"). */
  junctionType: "sticky_5_prime" | "sticky_3_prime" | "blunt" | "incompatible";
  /** True if the ligated junction recreates the recognition site of enzyme A (when known). */
  recreatesSiteA?: boolean;
  /** True if the ligated junction recreates the recognition site of enzyme B (when known). */
  recreatesSiteB?: boolean;
  /** True if ligating compatible ends from two different enzymes destroys both parent sites (e.g. BamHI + BglII). */
  destroysBothSites?: boolean;
  /** Predicted top-strand scar sequence across the ligated junction when both parent enzymes are provided. */
  scarSequence?: string;
  reason?: string;
}

/**
 * Determine whether two DNA ends have compatible overhangs for T4 DNA ligase joining.
 *
 * Examples:
 * - `BamHI` (5' GATC) + `BglII` (5' GATC) -> `true` (since `revComp("GATC") === "GATC"`)
 * - `EcoRI` (5' AATT) + `MfeI` (5' AATT) -> `true`
 * - `BsaI` right end (5' CTCC) + `BsaI` left end (5' GGAG) -> `true` (`revComp("CTCC") === "GGAG"`)
 * - `EcoRV` (blunt) + `SmaI` (blunt) -> `true`
 * - `EcoRI` (5' AATT) + `PstI` (3' TGCA) -> `false`
 */
export function areOverhangsCompatible(endA: OverhangEnd, endB: OverhangEnd): boolean {
  if (endA.type === "blunt" && endB.type === "blunt") {
    return true;
  }
  if (endA.type !== endB.type) {
    return false;
  }
  const seqA = endA.sequence.toUpperCase();
  const seqB = endB.sequence.toUpperCase();
  if (seqA.length === 0 || seqA.length !== seqB.length) {
    return false;
  }
  return seqA === reverseComplement(seqB, false);
}

function orientEnzymeForEnd(
  enzyme: RestrictionEnzyme,
  end: OverhangEnd | undefined,
  concreteTopOh: string | undefined,
): { rec: string; topCut: number; bottomCut: number } {
  const fwdRec = enzyme.recognitionSeq.toUpperCase();
  let strand: 1 | -1 = end?.strand ?? 1;

  if (
    end?.strand === undefined &&
    !enzyme.isPalindromic &&
    concreteTopOh &&
    concreteTopOh.length > 0
  ) {
    const minCut = Math.min(enzyme.topCutOffset, enzyme.bottomCutOffset);
    const maxCut = Math.max(enzyme.topCutOffset, enzyme.bottomCutOffset);
    if (minCut >= 0 && maxCut <= fwdRec.length) {
      const fwdOh = fwdRec.slice(minCut, maxCut);
      const revOh = reverseComplement(fwdOh, false);
      if (!iupacMatches(fwdOh, concreteTopOh) && iupacMatches(revOh, concreteTopOh)) {
        strand = -1;
      }
    }
  }

  if (strand === -1) {
    return {
      rec: reverseComplement(fwdRec, false),
      topCut: fwdRec.length - enzyme.bottomCutOffset,
      bottomCut: fwdRec.length - enzyme.topCutOffset,
    };
  }

  return {
    rec: fwdRec,
    topCut: enzyme.topCutOffset,
    bottomCut: enzyme.bottomCutOffset,
  };
}

/**
 * Compute the top-strand sequence reconstructed at the junction when joining
 * a left fragment cleaved by `leftEnzyme` (at its right end `fragAEnd`) to a right fragment
 * cleaved by `rightEnzyme` (at its left end `fragBEnd`).
 */
function reconstructJunctionSequence(
  leftEnzyme: RestrictionEnzyme,
  rightEnzyme: RestrictionEnzyme,
  fragAEnd?: OverhangEnd,
  fragBEnd?: OverhangEnd,
): string | undefined {
  // Only deterministic when cleavage cuts within the recognition sequence (Type II).
  if (leftEnzyme.enzymeClass === "TypeIIS" || rightEnzyme.enzymeClass === "TypeIIS") {
    return undefined;
  }

  // Left side contributes recognition bases up to lMin (5' overhang) or lMax (3' overhang) / topCut (blunt),
  // overhang in the middle (using actual concrete overhang bases when available for degenerate/non-palindromic sites),
  // and right side contributes recognition bases after rMax.
  if (leftEnzyme.overhangType === "blunt" && rightEnzyme.overhangType === "blunt") {
    const l = orientEnzymeForEnd(leftEnzyme, fragAEnd, undefined);
    const r = orientEnzymeForEnd(rightEnzyme, fragBEnd, undefined);
    if (l.topCut < 0 || l.topCut > l.rec.length || r.topCut < 0 || r.topCut > r.rec.length) {
      return undefined;
    }
    return l.rec.slice(0, l.topCut) + r.rec.slice(r.topCut);
  }
  if (leftEnzyme.overhangType === "5_prime" && rightEnzyme.overhangType === "5_prime") {
    const expectedOhLen = Math.abs(rightEnzyme.bottomCutOffset - rightEnzyme.topCutOffset);
    const concreteOh =
      fragBEnd && fragBEnd.sequence.length === expectedOhLen
        ? fragBEnd.sequence.toUpperCase()
        : fragAEnd && fragAEnd.sequence.length === expectedOhLen
          ? reverseComplement(fragAEnd.sequence.toUpperCase(), false)
          : undefined;
    const l = orientEnzymeForEnd(leftEnzyme, fragAEnd, concreteOh);
    const r = orientEnzymeForEnd(rightEnzyme, fragBEnd, concreteOh);
    const lMin = Math.min(l.topCut, l.bottomCut);
    const lMax = Math.max(l.topCut, l.bottomCut);
    const rMin = Math.min(r.topCut, r.bottomCut);
    const rMax = Math.max(r.topCut, r.bottomCut);
    if (lMin < 0 || lMax > l.rec.length || rMin < 0 || rMax > r.rec.length) {
      return undefined;
    }
    return l.rec.slice(0, lMin) + (concreteOh ?? r.rec.slice(rMin, rMax)) + r.rec.slice(rMax);
  }
  if (leftEnzyme.overhangType === "3_prime" && rightEnzyme.overhangType === "3_prime") {
    const expectedOhLen = Math.abs(leftEnzyme.bottomCutOffset - leftEnzyme.topCutOffset);
    const concreteOh =
      fragAEnd && fragAEnd.sequence.length === expectedOhLen
        ? fragAEnd.sequence.toUpperCase()
        : fragBEnd && fragBEnd.sequence.length === expectedOhLen
          ? reverseComplement(fragBEnd.sequence.toUpperCase(), false)
          : undefined;
    const l = orientEnzymeForEnd(leftEnzyme, fragAEnd, concreteOh);
    const r = orientEnzymeForEnd(rightEnzyme, fragBEnd, concreteOh);
    const lMin = Math.min(l.topCut, l.bottomCut);
    const lMax = Math.max(l.topCut, l.bottomCut);
    const rMin = Math.min(r.topCut, r.bottomCut);
    const rMax = Math.max(r.topCut, r.bottomCut);
    if (lMin < 0 || lMax > l.rec.length || rMin < 0 || rMax > r.rec.length) {
      return undefined;
    }
    return l.rec.slice(0, lMin) + (concreteOh ?? l.rec.slice(lMin, lMax)) + r.rec.slice(rMax);
  }
  return undefined;
}

/**
 * Check whether two fragment ends can be ligated, and determine whether the resulting
 * junction recreates or destroys the originating restriction sites (e.g., BamHI + BglII -> GGATCT scar).
 */
export function canLigate(
  fragAEnd: OverhangEnd,
  fragBEnd: OverhangEnd,
  options?: {
    enzymeA?: RestrictionEnzyme;
    enzymeB?: RestrictionEnzyme;
    resolveEnzyme?: (name: string) => RestrictionEnzyme | undefined;
  },
): LigationCheckResult {
  const compatible = areOverhangsCompatible(fragAEnd, fragBEnd);
  if (!compatible) {
    const reason =
      fragAEnd.type !== fragBEnd.type
        ? `Incompatible overhang polarities: ${fragAEnd.type} vs ${fragBEnd.type}`
        : `Non-complementary overhangs: 5'-${fragAEnd.sequence}-3' vs 5'-${fragBEnd.sequence}-3'`;
    return {
      compatible: false,
      junctionType: "incompatible",
      reason,
    };
  }

  const junctionType: LigationCheckResult["junctionType"] =
    fragAEnd.type === "blunt"
      ? "blunt"
      : fragAEnd.type === "5_prime"
        ? "sticky_5_prime"
        : "sticky_3_prime";

  const resolveFn =
    options?.resolveEnzyme ??
    ((name: string) => getDefaultEnzyme(name) as RestrictionEnzyme | undefined);

  const enzymeA =
    options?.enzymeA ??
    (fragAEnd.enzymeName ? resolveFn(fragAEnd.enzymeName) : undefined);
  const enzymeB =
    options?.enzymeB ??
    (fragBEnd.enzymeName ? resolveFn(fragBEnd.enzymeName) : undefined);

  const matchesEnzyme = (enzyme: RestrictionEnzyme, seq: string): boolean => {
    const rec = enzyme.recognitionSeq.toUpperCase();
    const rcRec = reverseComplement(rec, false);
    if (seq.length < rec.length) return false;
    for (let i = 0; i <= seq.length - rec.length; i++) {
      const sub = seq.slice(i, i + rec.length);
      if (iupacMatches(rec, sub) || iupacMatches(rcRec, sub)) {
        return true;
      }
    }
    return false;
  };

  if (!enzymeA || !enzymeB) {
    // If both ends came from the exact same named enzyme (and neither resolved as Type IIS), site is generally recreated
    if (
      fragAEnd.enzymeName &&
      fragBEnd.enzymeName &&
      fragAEnd.enzymeName.toLowerCase() === fragBEnd.enzymeName.toLowerCase()
    ) {
      const known = enzymeA ?? enzymeB;
      if (known && known.enzymeClass === "TypeIIS") {
        const topOh =
          fragAEnd.type === "5_prime"
            ? fragBEnd.sequence.toUpperCase()
            : fragAEnd.sequence.toUpperCase();
        const recreates = matchesEnzyme(known, topOh);
        return {
          compatible: true,
          junctionType,
          recreatesSiteA: recreates,
          recreatesSiteB: recreates,
          destroysBothSites: !recreates,
        };
      }
      return {
        compatible: true,
        junctionType,
        recreatesSiteA: true,
        recreatesSiteB: true,
        destroysBothSites: false,
      };
    }
    return {
      compatible: true,
      junctionType,
    };
  }

  // Type IIS enzymes cut outside their recognition site, so scarless Golden Gate ligation
  // excises and destroys the parent recognition sites (unless the junction overhang itself contains the motif).
  if (enzymeA.enzymeClass === "TypeIIS" || enzymeB.enzymeClass === "TypeIIS") {
    const topOh =
      fragAEnd.type === "5_prime"
        ? fragBEnd.sequence.toUpperCase()
        : fragAEnd.sequence.toUpperCase();
    const recreatesSiteA =
      enzymeA.enzymeClass === "TypeIIS" ? matchesEnzyme(enzymeA, topOh) : undefined;
    const recreatesSiteB =
      enzymeB.enzymeClass === "TypeIIS" ? matchesEnzyme(enzymeB, topOh) : undefined;
    const destroysBothSites =
      recreatesSiteA === false && recreatesSiteB === false ? true : undefined;
    return {
      compatible: true,
      junctionType,
      ...(recreatesSiteA !== undefined ? { recreatesSiteA } : {}),
      ...(recreatesSiteB !== undefined ? { recreatesSiteB } : {}),
      ...(destroysBothSites !== undefined ? { destroysBothSites } : {}),
    };
  }

  const scarSequence = reconstructJunctionSequence(enzymeA, enzymeB, fragAEnd, fragBEnd);
  if (!scarSequence) {
    return {
      compatible: true,
      junctionType,
    };
  }

  const recreatesSiteA = matchesEnzyme(enzymeA, scarSequence);
  const recreatesSiteB = matchesEnzyme(enzymeB, scarSequence);

  return {
    compatible: true,
    junctionType,
    recreatesSiteA,
    recreatesSiteB,
    destroysBothSites: !recreatesSiteA && !recreatesSiteB,
    scarSequence,
  };
}
