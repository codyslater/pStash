/**
 * Restriction site finder and virtual digest engine.
 *
 * Supports:
 * - Circular wrap-around scanning (`seq + seq.slice(0, maxLen - 1)`)
 * - Type II palindromic, Type IIS asymmetric (both +1 and -1 strands), degenerate IUPAC,
 *   homing, and nicking enzymes
 * - Dam / Dcm / CpG methylation sensitivity & blocking
 * - Exact 5' / 3' / blunt overhang calculation on both CutSites and DigestFragments
 */

import { REBASE_ENZYMES, getEnzyme as getDefaultEnzyme } from "@pstash/bio-data";
import type { Construct, MethylationState, Topology } from "../types/construct";
import type {
  CutSite,
  DigestFragment,
  OverhangInfo,
  RestrictionEnzyme,
} from "../types/enzymes";
import { gcContent, iupacToRegex, reverseComplement } from "../sequence/iupac";
import { sliceCircular } from "../sequence/operations";
import { buildMethylationMasks, evaluateSiteMethylation } from "./methylation";
import type { OverhangEnd } from "./overhangs";

const DEFAULT_METHYLATION: MethylationState = {
  dam: true,
  dcm: true,
  cpg: false,
};

const BLUNT_END: OverhangInfo = {
  type: "blunt",
  sequence: "",
  length: 0,
};

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function isUnambiguousDna(seq: string): boolean {
  for (let i = 0; i < seq.length; i++) {
    const ch = seq[i];
    if (ch !== "A" && ch !== "C" && ch !== "G" && ch !== "T") return false;
  }
  return true;
}

function lookupEnzymeInList(
  name: string,
  list: readonly RestrictionEnzyme[],
): RestrictionEnzyme | undefined {
  const lower = name.trim().toLowerCase();
  const stripped = lower.replace(/(?:[-_ ]?(?:hf|v\d+|fd|fastdigest))+$/i, "");
  for (const enz of list) {
    const eLower = enz.name.toLowerCase();
    if (eLower === lower || eLower === stripped) return enz;
  }
  for (const enz of list) {
    if (enz.isoschizomers?.some((iso) => iso.toLowerCase() === lower || iso.toLowerCase() === stripped)) {
      return enz;
    }
  }
  return undefined;
}

/**
 * Resolve an array of enzyme names to `RestrictionEnzyme` definitions using either
 * a provided custom enzyme list or the default `@pstash/bio-data` REBASE database.
 */
export function resolveEnzymes(
  enzymeNames: readonly string[],
  customEnzymes?: readonly RestrictionEnzyme[],
): RestrictionEnzyme[] {
  const resolved: RestrictionEnzyme[] = [];
  const seen = new Set<string>();

  for (const name of enzymeNames) {
    const enz = customEnzymes
      ? lookupEnzymeInList(name, customEnzymes)
      : (getDefaultEnzyme(name) as RestrictionEnzyme | undefined);
    if (enz && !seen.has(enz.name)) {
      seen.add(enz.name);
      resolved.push(enz);
    }
  }
  return resolved;
}

export interface FindRestrictionSitesOptions {
  /** Custom enzyme database (defaults to `REBASE_ENZYMES` from `@pstash/bio-data`). */
  enzymes?: readonly RestrictionEnzyme[];
  /** Restrict search to specific enzyme names (case-insensitive, supports `-HF` aliases). */
  enzymeNames?: readonly string[];
  /** Return only enzymes that produce exactly 1 unblocked cut on the construct. */
  uniqueOnly?: boolean;
  /** Minimum unblocked cut count per enzyme. */
  minCuts?: number;
  /** Maximum unblocked cut count per enzyme. */
  maxCuts?: number;
  /** Include methylation-blocked sites in returned results (default: true). */
  includeBlocked?: boolean;
  /** Include single-strand nicking enzymes (default: true). */
  includeNicking?: boolean;
  /** Override construct methylation state (defaults to `construct.metadata.methylation`). */
  methylationOverride?: MethylationState;
}

function findPatternPositions(searchStr: string, pattern: string, maxStart: number): number[] {
  const positions: number[] = [];
  if (isUnambiguousDna(pattern)) {
    let idx = searchStr.indexOf(pattern, 0);
    while (idx !== -1 && idx < maxStart) {
      positions.push(idx);
      idx = searchStr.indexOf(pattern, idx + 1);
    }
    return positions;
  }

  const regex = iupacToRegex(pattern, { flags: "g" });
  let match: RegExpExecArray | null;
  while ((match = regex.exec(searchStr)) !== null) {
    if (match.index >= maxStart) break;
    positions.push(match.index);
    regex.lastIndex = match.index + 1;
  }
  return positions;
}

/**
 * Scan a construct (circular or linear) for restriction enzyme recognition and cleavage sites.
 */
export function findRestrictionSites(
  construct: Pick<Construct, "sequence" | "topology"> & {
    metadata?: { methylation?: MethylationState };
  },
  options: FindRestrictionSitesOptions = {},
): CutSite[] {
  const seq = construct.sequence.toUpperCase();
  const len = seq.length;
  if (len === 0) return [];

  const topology: Topology = construct.topology;
  const {
    enzymes,
    enzymeNames,
    uniqueOnly = false,
    minCuts,
    maxCuts,
    includeBlocked = true,
    includeNicking = true,
    methylationOverride,
  } = options;

  let candidateEnzymes: readonly RestrictionEnzyme[];
  if (enzymeNames && enzymeNames.length > 0) {
    candidateEnzymes = resolveEnzymes(enzymeNames, enzymes);
  } else {
    candidateEnzymes = enzymes ?? (REBASE_ENZYMES as readonly RestrictionEnzyme[]);
  }

  if (!includeNicking) {
    candidateEnzymes = candidateEnzymes.filter(
      (e) => e.enzymeClass !== "Nicking" && e.nickingStrand === undefined,
    );
  }

  if (candidateEnzymes.length === 0) return [];

  const methState: MethylationState =
    methylationOverride ?? construct.metadata?.methylation ?? DEFAULT_METHYLATION;
  const masks = buildMethylationMasks(seq, topology, methState);

  let maxRecLen = 0;
  for (const e of candidateEnzymes) {
    if (e.recognitionSeq.length > maxRecLen) maxRecLen = e.recognitionSeq.length;
  }
  const searchStr =
    topology === "circular" ? seq + seq.slice(0, Math.min(len, Math.max(0, maxRecLen - 1))) : seq;

  const allSites: CutSite[] = [];

  for (const enzyme of candidateEnzymes) {
    const rec = enzyme.recognitionSeq.toUpperCase();
    const recLen = rec.length;
    if (recLen === 0 || recLen > len) continue;

    const maxStart = topology === "circular" ? len : len - recLen + 1;
    const enzymeHits: CutSite[] = [];

    const addSite = (recStart: number, strand: 1 | -1) => {
      const recEndRaw = recStart + recLen;
      const rawTopCut =
        strand === 1 ? recStart + enzyme.topCutOffset : recEndRaw - enzyme.bottomCutOffset;
      const rawBottomCut =
        strand === 1 ? recStart + enzyme.bottomCutOffset : recEndRaw - enzyme.topCutOffset;

      if (topology === "linear") {
        if (rawTopCut < 0 || rawTopCut > len || rawBottomCut < 0 || rawBottomCut > len) {
          return;
        }
      }

      const topCut = topology === "circular" ? mod(rawTopCut, len) : rawTopCut;
      const bottomCut = topology === "circular" ? mod(rawBottomCut, len) : rawBottomCut;
      const recEnd =
        topology === "circular" && recEndRaw > len ? mod(recEndRaw, len) : recEndRaw;

      let overhang: OverhangInfo;
      if (enzyme.overhangType === "blunt" || rawTopCut === rawBottomCut) {
        overhang = {
          type: "blunt",
          sequence: "",
          length: 0,
          enzymeName: enzyme.name,
        };
      } else if (rawTopCut < rawBottomCut) {
        const ohSeq = sliceCircular(seq, rawTopCut, rawBottomCut, topology);
        overhang = {
          type: "5_prime",
          sequence: ohSeq,
          length: ohSeq.length,
          enzymeName: enzyme.name,
        };
      } else {
        const ohSeq = sliceCircular(seq, rawBottomCut, rawTopCut, topology);
        overhang = {
          type: "3_prime",
          sequence: ohSeq,
          length: ohSeq.length,
          enzymeName: enzyme.name,
        };
      }

      const meth = evaluateSiteMethylation(
        recStart,
        recLen,
        enzyme.methylation,
        methState,
        masks,
        rec,
        strand,
      );

      enzymeHits.push({
        enzymeName: enzyme.name,
        recognitionSeq: rec,
        recognitionStart: recStart,
        recognitionEnd: recEnd,
        topCut,
        bottomCut,
        strand,
        overhang,
        methylationBlocked: meth.blocked,
        methylationWarnings: meth.warnings,
      });
    };

    // Forward strand scan
    const fwdPositions = findPatternPositions(searchStr, rec, maxStart);
    for (const pos of fwdPositions) {
      addSite(pos, 1);
    }

    // Reverse strand scan for asymmetric enzymes (including palindromic recognition sequences with asymmetric cleavage)
    if (!enzyme.isPalindromic) {
      const rcRec = reverseComplement(rec, false);
      const revPositions =
        rcRec === rec ? fwdPositions : findPatternPositions(searchStr, rcRec, maxStart);
      for (const pos of revPositions) {
        addSite(pos, -1);
      }
    }

    if (enzymeHits.length === 0) continue;

    const unblockedCount = enzymeHits.filter((s) => !s.methylationBlocked).length;
    for (const hit of enzymeHits) {
      hit.totalCutsForEnzyme = unblockedCount;
    }

    if (uniqueOnly && unblockedCount !== 1) continue;
    if (minCuts !== undefined && unblockedCount < minCuts) continue;
    if (maxCuts !== undefined && unblockedCount > maxCuts) continue;

    for (const hit of enzymeHits) {
      if (!includeBlocked && hit.methylationBlocked) continue;
      allSites.push(hit);
    }
  }

  allSites.sort(
    (a, b) =>
      a.topCut - b.topCut ||
      a.bottomCut - b.bottomCut ||
      a.recognitionStart - b.recognitionStart ||
      a.enzymeName.localeCompare(b.enzymeName),
  );
  return allSites;
}

export interface SimulateDigestOptions {
  /** Custom enzyme database (defaults to `REBASE_ENZYMES`). */
  enzymes?: readonly RestrictionEnzyme[];
  /** Whether to respect construct Dam/Dcm/CpG methylation blocking (default: true). */
  respectMethylation?: boolean;
  /** Override methylation state explicitly. */
  methylationOverride?: MethylationState;
}

/**
 * Derive the 5'->3' single-stranded overhang on the left or right end of a digested fragment.
 */
function makeFragmentEnd(cut: CutSite, side: "left" | "right"): OverhangEnd {
  const oh = cut.overhang;
  const strandMeta = cut.strand === -1 ? { strand: -1 as const } : {};
  if (oh.type === "blunt" || oh.length === 0) {
    return {
      type: "blunt",
      sequence: "",
      length: 0,
      enzymeName: cut.enzymeName,
      ...strandMeta,
    };
  }
  if (oh.type === "5_prime") {
    // Top strand protrudes on the left end (5'->3' = oh.sequence);
    // Bottom strand protrudes on the right end (5'->3' = revComp(oh.sequence)).
    return {
      type: "5_prime",
      sequence: side === "left" ? oh.sequence : reverseComplement(oh.sequence, false),
      length: oh.length,
      enzymeName: cut.enzymeName,
      ...strandMeta,
    };
  }
  // 3_prime overhang:
  // Bottom strand protrudes on the left end (5'->3' = revComp(oh.sequence));
  // Top strand protrudes on the right end (5'->3' = oh.sequence).
  return {
    type: "3_prime",
    sequence: side === "right" ? oh.sequence : reverseComplement(oh.sequence, false),
    length: oh.length,
    enzymeName: cut.enzymeName,
    ...strandMeta,
  };
}

/**
 * Simulate an in-silico restriction digest of a circular or linear construct.
 * Returns exact `DigestFragment[]` with overhangs, coordinates, wrap-around flags, and GC%.
 */
export function simulateDigest(
  construct: Pick<Construct, "sequence" | "topology"> & {
    metadata?: { methylation?: MethylationState };
  },
  enzymeNames: readonly string[],
  options: SimulateDigestOptions = {},
): DigestFragment[] {
  const seq = construct.sequence.toUpperCase();
  const len = seq.length;
  if (len === 0) return [];

  const respectMethylation = options.respectMethylation ?? true;
  const methylationOverride: MethylationState | undefined =
    options.methylationOverride ??
    (respectMethylation ? undefined : { dam: false, dcm: false, cpg: false });

  const rawCuts =
    enzymeNames.length > 0
      ? findRestrictionSites(construct, {
          enzymes: options.enzymes,
          enzymeNames,
          includeBlocked: false,
          includeNicking: false,
          methylationOverride,
        })
      : [];

  // Deduplicate identical (topCut, bottomCut) pairs (e.g. isoschizomers cutting at the exact same phosphodiester bonds)
  const uniqueCuts: CutSite[] = [];
  const seenPos = new Set<string>();
  for (const cut of rawCuts) {
    if (construct.topology === "linear" && (cut.topCut <= 0 || cut.topCut >= len)) {
      continue;
    }
    const key = `${cut.topCut}:${cut.bottomCut}`;
    if (!seenPos.has(key)) {
      seenPos.add(key);
      uniqueCuts.push(cut);
    }
  }

  // Uncut construct (0 active double-strand cuts)
  if (uniqueCuts.length === 0) {
    return [
      {
        index: 0,
        length: len,
        start: 0,
        end: len,
        wrapsOrigin: false,
        sequence: seq,
        leftEnd: { ...BLUNT_END },
        rightEnd: { ...BLUNT_END },
        gcPercent: Number(gcContent(seq).toFixed(2)),
      },
    ];
  }

  const fragments: DigestFragment[] = [];

  if (construct.topology === "circular") {
    if (uniqueCuts.length === 1) {
      const cut = uniqueCuts[0];
      const fragSeq = seq.slice(cut.topCut) + seq.slice(0, cut.topCut);
      fragments.push({
        index: 0,
        length: fragSeq.length,
        start: cut.topCut,
        end: cut.topCut === 0 ? len : cut.topCut,
        wrapsOrigin: cut.topCut > 0,
        sequence: fragSeq,
        leftEnd: makeFragmentEnd(cut, "left"),
        rightEnd: makeFragmentEnd(cut, "right"),
        leftEnzyme: cut.enzymeName,
        rightEnzyme: cut.enzymeName,
        gcPercent: Number(gcContent(fragSeq).toFixed(2)),
      });
      return fragments;
    }

    for (let i = 0; i < uniqueCuts.length; i++) {
      const leftCut = uniqueCuts[i];
      const rightCut = uniqueCuts[(i + 1) % uniqueCuts.length];
      const start = leftCut.topCut;
      const rawEnd = rightCut.topCut;
      const isLast = i === uniqueCuts.length - 1;
      const wrapsOrigin = isLast && rawEnd > 0 && rawEnd <= start;
      const end = isLast && rawEnd === 0 ? len : rawEnd;
      const fragSeq = wrapsOrigin ? seq.slice(start) + seq.slice(0, end) : seq.slice(start, end);

      fragments.push({
        index: i,
        length: fragSeq.length,
        start,
        end,
        wrapsOrigin,
        sequence: fragSeq,
        leftEnd: makeFragmentEnd(leftCut, "left"),
        rightEnd: makeFragmentEnd(rightCut, "right"),
        leftEnzyme: leftCut.enzymeName,
        rightEnzyme: rightCut.enzymeName,
        gcPercent: Number(gcContent(fragSeq).toFixed(2)),
      });
    }
    return fragments;
  }

  // Linear construct: k cuts yield k + 1 fragments
  let prevPos = 0;
  let prevCut: CutSite | undefined;

  for (let i = 0; i <= uniqueCuts.length; i++) {
    const nextCut = i < uniqueCuts.length ? uniqueCuts[i] : undefined;
    const nextPos = nextCut ? nextCut.topCut : len;
    const fragSeq = seq.slice(prevPos, nextPos);

    fragments.push({
      index: i,
      length: fragSeq.length,
      start: prevPos,
      end: nextPos,
      wrapsOrigin: false,
      sequence: fragSeq,
      leftEnd: prevCut ? makeFragmentEnd(prevCut, "left") : { ...BLUNT_END },
      rightEnd: nextCut ? makeFragmentEnd(nextCut, "right") : { ...BLUNT_END },
      leftEnzyme: prevCut?.enzymeName,
      rightEnzyme: nextCut?.enzymeName,
      gcPercent: Number(gcContent(fragSeq).toFixed(2)),
    });

    prevPos = nextPos;
    prevCut = nextCut;
  }

  return fragments;
}
