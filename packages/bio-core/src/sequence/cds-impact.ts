/**
 * Live CDS edit impact analyzer: checks every overlapping coding feature before and after
 * a proposed sequence replacement / insertion / deletion to flag frameshifts, premature
 * stop codons (nonsense), in-frame indels, missense, and silent mutations before applying.
 */

import type { Construct, Feature, FeatureSegment } from "../types/construct";
import { cleanPastedDna, normalizeSequence, reverseComplement } from "./iupac";
import { replaceRange } from "./operations";
import { translateDna } from "./translation";

export type CdsEditImpactKind =
  | "none"
  | "silent"
  | "missense"
  | "nonsense"
  | "in_frame_indel"
  | "frameshift";

export interface CdsEditImpact {
  featureId: string;
  featureName: string;
  impact: CdsEditImpactKind;
  /** Net change in coding sequence length (bp) for this feature (`newLen - oldLen`). */
  deltaBp: number;
  /** Human-readable impact summary for UI banners and tooltips. */
  summary: string;
  /** True if the edit introduces a new premature stop codon (`*`) before the terminal stop. */
  introducesPrematureStop: boolean;
  /** Alias for `introducesPrematureStop`. */
  prematureStop: boolean;
  /** True when the edit shifts the coding reading frame (`deltaBp % 3 !== 0`). */
  frameshift: boolean;
  /** Original translated protein length in aa (excluding terminal stop codon). */
  oldAaLength: number;
  /** Resulting translated protein length in aa (up to first stop codon or end). */
  newAaLength: number;
}

export interface CdsEditImpactReport {
  severity: "ok" | "warning" | "danger";
  affectedFeatures: CdsEditImpact[];
  /** Alias for `affectedFeatures`. */
  impacts: CdsEditImpact[];
}

function isEvaluatedCodingFeature(feature: Feature): boolean {
  if (feature.type === "CDS") return true;
  if (feature.type === "reporter") return true;
  if (
    (feature.type === "gene" || feature.type === "resistance") &&
    feature.translationTable !== undefined
  ) {
    return true;
  }
  return false;
}

function expandSegments(segments: readonly FeatureSegment[], seqLen: number): FeatureSegment[] {
  const out: FeatureSegment[] = [];
  if (seqLen === 0) return out;
  for (const seg of segments) {
    if (seg.start <= seg.end) {
      const s = Math.max(0, Math.min(seqLen, seg.start));
      const e = Math.max(0, Math.min(seqLen, seg.end));
      if (e > s) out.push({ start: s, end: e });
    } else {
      if (seg.start < seqLen) out.push({ start: seg.start, end: seqLen });
      if (seg.end > 0) out.push({ start: 0, end: Math.min(seqLen, seg.end) });
    }
  }
  return out;
}

function extractFeatureCodingSequence(construct: Construct, feature: Feature): string {
  const seq = construct.sequence.toUpperCase();
  const expanded = expandSegments(feature.segments, seq.length);
  let dna = "";
  for (const seg of expanded) {
    dna += seq.slice(seg.start, seg.end);
  }
  if (feature.strand === -1) {
    return reverseComplement(dna, construct.moleculeType === "RNA");
  }
  return dna;
}

function featureWrapsOrigin(feature: Feature, seqLen: number): boolean {
  if (seqLen === 0) return false;
  const segs = feature.segments;
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (seg.start > seg.end && seg.start < seqLen && seg.end > 0) {
      return true;
    }
    if (
      i + 1 < segs.length &&
      seg.start <= seg.end &&
      segs[i + 1].start <= segs[i + 1].end &&
      seg.end === seqLen &&
      segs[i + 1].start === 0
    ) {
      return true;
    }
  }
  return false;
}

function segmentOverlapsEdit(
  seg: FeatureSegment,
  editStart: number,
  editEnd: number,
  seqLen: number,
  isCircular: boolean,
): boolean {
  if (editStart === editEnd) {
    // Pure insertion: strictly interior to the coding segment affects its reading frame/sequence
    return editStart > seg.start && editStart < seg.end;
  }
  if (isCircular && editStart > editEnd) {
    // Wrap-around edit covers [editStart, seqLen) and [0, editEnd)
    return (editStart < seg.end && seqLen > seg.start) || (0 < seg.end && editEnd > seg.start);
  }
  return editStart < seg.end && editEnd > seg.start;
}

function countProteinDifferences(a: string, b: string): number {
  const minLen = Math.min(a.length, b.length);
  let diffs = Math.abs(a.length - b.length);
  for (let i = 0; i < minLen; i++) {
    if (a[i] !== b[i]) diffs++;
  }
  return diffs;
}

function formatSigned(n: number): string {
  return n >= 0 ? `+${n}` : `${n}`;
}

/**
 * Analyze the coding-sequence impact of replacing `[start, end)` with `replacementSeq`
 * (covers replacements, pure insertions when `start === end`, and deletions when `replacementSeq === ""`).
 */
export function checkEditCdsImpact(
  construct: Construct,
  start: number,
  end: number,
  replacementSeq: string,
): CdsEditImpactReport {
  const seqLen = construct.sequence.length;
  const isCircular = construct.topology === "circular";

  const cleanRep =
    construct.moleculeType === "RNA"
      ? normalizeSequence(replacementSeq, "RNA")
      : cleanPastedDna(replacementSeq, true).sequence;

  const editStart = Math.max(0, Math.min(seqLen, start));
  const editEnd = Math.max(0, Math.min(seqLen, end));

  const overlapping: Feature[] = [];
  for (const f of construct.features) {
    if (!isEvaluatedCodingFeature(f)) continue;
    const segs = expandSegments(f.segments, seqLen);
    const originInsertionInterior =
      isCircular &&
      editStart === editEnd &&
      (editStart === 0 || editStart === seqLen) &&
      featureWrapsOrigin(f, seqLen);
    if (
      originInsertionInterior ||
      segs.some((seg) => segmentOverlapsEdit(seg, editStart, editEnd, seqLen, isCircular))
    ) {
      overlapping.push(f);
    }
  }

  if (overlapping.length === 0) {
    return {
      severity: "ok",
      affectedFeatures: [],
      impacts: [],
    };
  }

  const editedConstruct = replaceRange(construct, editStart, editEnd, cleanRep);
  const editedById = new Map<string, Feature>();
  for (const f of editedConstruct.features) {
    editedById.set(f.id, f);
  }

  const affectedFeatures: CdsEditImpact[] = [];

  for (const f of overlapping) {
    const table = f.translationTable ?? 1;
    const oldCds = extractFeatureCodingSequence(construct, f);
    const updatedFeature = editedById.get(f.id);
    const newCds = updatedFeature ? extractFeatureCodingSequence(editedConstruct, updatedFeature) : "";

    const deltaBp = newCds.length - oldCds.length;
    const oldProteinRaw = translateDna(oldCds, { table, includeStopSymbol: true });
    const newProteinRaw = translateDna(newCds, { table, includeStopSymbol: true });

    const oldHasTerminalStop = oldProteinRaw.endsWith("*");
    const oldFirstStop = oldProteinRaw.indexOf("*");
    const oldAaLength = oldFirstStop !== -1 ? oldFirstStop : oldProteinRaw.length;
    const oldHadInternalStop =
      oldFirstStop !== -1 && oldFirstStop < oldProteinRaw.length - 1;

    const newFirstStop = newProteinRaw.indexOf("*");
    const newAaLength = newFirstStop !== -1 ? newFirstStop : newProteinRaw.length;
    const newHasInternalStop =
      newFirstStop !== -1 && newFirstStop < newProteinRaw.length - 1;

    const frameshift = newCds.length > 0 && Math.abs(deltaBp) % 3 !== 0;

    // A premature stop is introduced if a stop codon now appears before the end of the translated
    // ORF (and wasn't already present at or before that codon) or truncates the original protein.
    const introducesPrematureStop =
      newCds.length > 0 &&
      newFirstStop !== -1 &&
      ((newHasInternalStop && (!oldHadInternalStop || newFirstStop < oldFirstStop)) ||
        (newFirstStop < oldAaLength && (!oldHasTerminalStop || newFirstStop < newProteinRaw.length - 1)));

    let impact: CdsEditImpactKind;
    let summary: string;

    if (newCds.length === 0) {
      impact = "frameshift";
      summary = `${f.name}: entire coding sequence deleted (${formatSigned(deltaBp)} bp)`;
    } else if (frameshift) {
      impact = "frameshift";
      summary = `${f.name}: frameshift (${formatSigned(deltaBp)} bp)${
        introducesPrematureStop ? ` — premature stop (*) at aa ${newFirstStop + 1}` : ""
      }`;
    } else if (deltaBp !== 0) {
      const deltaAa = deltaBp / 3;
      if (introducesPrematureStop) {
        impact = "nonsense";
        summary = `${f.name}: in-frame ${deltaBp > 0 ? "insertion" : "deletion"} (${formatSigned(deltaBp)} bp) introduces premature stop (*) at aa ${newFirstStop + 1}`;
      } else {
        impact = "in_frame_indel";
        summary = `${f.name}: in-frame ${deltaBp > 0 ? "insertion" : "deletion"} (${formatSigned(deltaBp)} bp / ${formatSigned(deltaAa)} aa)`;
      }
    } else if (newCds === oldCds) {
      impact = "none";
      summary = `${f.name}: no sequence change`;
    } else if (newProteinRaw === oldProteinRaw) {
      impact = "silent";
      summary = `${f.name}: silent (synonymous) substitution`;
    } else if (introducesPrematureStop) {
      impact = "nonsense";
      summary = `${f.name}: nonsense mutation — introduces premature stop (*) at aa ${newFirstStop + 1}`;
    } else {
      impact = "missense";
      const aaDiffs = countProteinDifferences(oldProteinRaw, newProteinRaw);
      summary = `${f.name}: missense mutation (${aaDiffs} aa changed)`;
    }

    affectedFeatures.push({
      featureId: f.id,
      featureName: f.name,
      impact,
      deltaBp,
      summary,
      introducesPrematureStop,
      prematureStop: introducesPrematureStop,
      frameshift,
      oldAaLength,
      newAaLength,
    });
  }

  let severity: "ok" | "warning" | "danger" = "ok";
  for (const item of affectedFeatures) {
    if (item.impact === "frameshift" || item.impact === "nonsense" || item.introducesPrematureStop) {
      severity = "danger";
      break;
    }
    if (item.impact === "in_frame_indel" || item.impact === "missense") {
      severity = "warning";
    }
  }

  return {
    severity,
    affectedFeatures,
    impacts: affectedFeatures,
  };
}
