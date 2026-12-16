/**
 * qPCR / TaqMan Hydrolysis Probe Designer & 6-Primer Isothermal LAMP Designer (`@pstash/bio-core`).
 */

import type { Construct } from "../types/index";
import { gcContent, reverseComplement } from "../sequence/iupac";
import { analyzeSecondaryStructure } from "./secondary-structure";
import { calculateTm } from "./tm";

export interface QpcrAssayOptions {
  targetStart?: number;
  targetEnd?: number;
  /** Desired amplicon size range (default: 75-150 bp for high qPCR efficiency). */
  minAmpliconBp?: number;
  maxAmpliconBp?: number;
  /** Target primer Tm (default: 60°C); TaqMan probe targets +8 to +10°C above primers. */
  targetPrimerTm?: number;
  /** Optional exon junction coordinate (0-indexed) that a primer or probe should span. */
  spanExonJunctionBp?: number;
  maxAssays?: number;
}

export interface QpcrOligoSpec {
  sequence: string;
  start: number;
  end: number;
  strand: 1 | -1;
  tm: number;
  gcPercent: number;
}

export interface QpcrTaqManAssay {
  id: string;
  forward: QpcrOligoSpec;
  reverse: QpcrOligoSpec;
  probe: QpcrOligoSpec;
  ampliconLength: number;
  spansExonJunction: boolean;
  score: number;
  warnings: string[];
}

export interface LampPrimerSet {
  id: string;
  f3: QpcrOligoSpec;
  b3: QpcrOligoSpec;
  f2: QpcrOligoSpec;
  f1c: QpcrOligoSpec;
  b2: QpcrOligoSpec;
  b1c: QpcrOligoSpec;
  /** Composite Inner Primers ready to order. */
  fipSequence: string;
  bipSequence: string;
  loopF?: QpcrOligoSpec;
  loopB?: QpcrOligoSpec;
  ampliconLength: number;
  score: number;
}

function makeOligoSpec(
  seq: string,
  start: number,
  end: number,
  strand: 1 | -1,
): QpcrOligoSpec {
  return {
    sequence: seq,
    start,
    end,
    strand,
    tm: Math.round(calculateTm(seq, { polymerase: "taq" }).tm * 10) / 10,
    gcPercent: Math.round(gcContent(seq) * 10) / 10,
  };
}

/**
 * Design ranked qPCR / TaqMan primer + hydrolysis probe assays (70-150 bp amplicons,
 * probe Tm 8-10°C above primers, avoiding 5'-G fluorescence quenching, optional exon-junction spanning).
 */
export function designQpcrAssays(
  construct: Construct,
  options: QpcrAssayOptions = {},
): QpcrTaqManAssay[] {
  const fullSeq = construct.sequence.toUpperCase().replace(/U/g, "T");
  const startBound = Math.max(0, options.targetStart ?? 0);
  const endBound = Math.min(fullSeq.length, options.targetEnd ?? fullSeq.length);
  const minAmp = options.minAmpliconBp ?? 75;
  const maxAmp = options.maxAmpliconBp ?? 150;
  const targetPrimerTm = options.targetPrimerTm ?? 60;
  const targetProbeTm = targetPrimerTm + 9;
  const maxAssays = options.maxAssays ?? 5;

  if (endBound - startBound < minAmp) return [];

  const assays: QpcrTaqManAssay[] = [];
  const step = Math.max(4, Math.floor((endBound - startBound - minAmp) / 35));

  for (let fStart = startBound; fStart <= endBound - minAmp; fStart += step) {
    // Pick best forward primer length 18-24 nt
    let bestF: QpcrOligoSpec | null = null;
    let bestFDelta = Infinity;
    for (let fLen = 18; fLen <= 24; fLen++) {
      const fSeq = fullSeq.slice(fStart, fStart + fLen);
      if (fSeq.length < fLen || fSeq.includes("N")) continue;
      const spec = makeOligoSpec(fSeq, fStart, fStart + fLen, 1);
      if (spec.gcPercent < 35 || spec.gcPercent > 65) continue;
      const d = Math.abs(spec.tm - targetPrimerTm);
      if (d < bestFDelta) {
        bestFDelta = d;
        bestF = spec;
      }
    }
    if (!bestF || bestFDelta > 4.5) continue;

    const rTargetEnd = Math.min(endBound, fStart + Math.round((minAmp + maxAmp) / 2));
    let bestR: QpcrOligoSpec | null = null;
    let bestRDelta = Infinity;
    for (let rLen = 18; rLen <= 24; rLen++) {
      const rStart = rTargetEnd - rLen;
      if (rStart <= bestF.end + 25) continue;
      const rSeq = reverseComplement(fullSeq.slice(rStart, rTargetEnd));
      if (rSeq.includes("N")) continue;
      const spec = makeOligoSpec(rSeq, rStart, rTargetEnd, -1);
      if (spec.gcPercent < 35 || spec.gcPercent > 65) continue;
      const d = Math.abs(spec.tm - bestF.tm);
      if (d < bestRDelta) {
        bestRDelta = d;
        bestR = spec;
      }
    }
    if (!bestR || bestRDelta > 3.5) continue;

    // Pick best internal TaqMan probe between bestF.end + 2 and bestR.start - 2
    const innerStart = bestF.end + 2;
    const innerEnd = bestR.start - 2;
    let bestProbe: QpcrOligoSpec | null = null;
    let bestProbeDelta = Infinity;

    for (let pStart = innerStart; pStart <= innerEnd - 18; pStart += 2) {
      for (let pLen = 18; pLen <= 28; pLen += 2) {
        if (pStart + pLen > innerEnd) break;
        const rawFwd = fullSeq.slice(pStart, pStart + pLen);
        if (rawFwd.includes("N") || !/^[ACGT]+$/.test(rawFwd)) continue;
        const rawRev = reverseComplement(rawFwd);
        // Prefer strand with more C than G and no 5'-G (which quenches FAM)
        const cFwd = (rawFwd.match(/C/g) ?? []).length;
        const gFwd = (rawFwd.match(/G/g) ?? []).length;
        const useFwd = cFwd >= gFwd && !rawFwd.startsWith("G");
        const chosenSeq = useFwd ? rawFwd : !rawRev.startsWith("G") ? rawRev : rawFwd;
        const strand: 1 | -1 = chosenSeq === rawFwd ? 1 : -1;
        const spec = makeOligoSpec(chosenSeq, pStart, pStart + pLen, strand);
        const d = Math.abs(spec.tm - targetProbeTm) + (chosenSeq.startsWith("G") ? 6 : 0);
        if (d < bestProbeDelta) {
          bestProbeDelta = d;
          bestProbe = spec;
        }
      }
    }

    if (!bestProbe) continue;

    const warnings: string[] = [];
    if (bestProbe.sequence.startsWith("G")) {
      warnings.push("Probe starts with 5′ G (may partially quench FAM reporter).");
    }
    const tmGap = bestProbe.tm - (bestF.tm + bestR.tm) / 2;
    if (tmGap < 5) {
      warnings.push(`Probe Tm delta (+${tmGap.toFixed(1)}°C) is narrower than ideal +8–10°C.`);
    }
    const sec = analyzeSecondaryStructure(bestProbe.sequence);
    if (sec.hairpin.severity === "critical") {
      warnings.push("Probe has strong predicted hairpin.");
    }

    const junc = options.spanExonJunctionBp;
    const spansExonJunction =
      junc !== undefined &&
      ((bestF.start < junc && bestF.end > junc) ||
        (bestR.start < junc && bestR.end > junc) ||
        (bestProbe.start < junc && bestProbe.end > junc));

    const score = Math.max(
      10,
      Math.min(
        99,
        Math.round(
          (95 -
            bestFDelta * 3 -
            bestRDelta * 4 -
            Math.abs(tmGap - 9) * 2.5 -
            warnings.length * 8 +
            (spansExonJunction ? 10 : 0)) *
            10,
        ) / 10,
      ),
    );

    assays.push({
      id: `qpcr-${fStart}-${rTargetEnd}`,
      forward: bestF,
      reverse: bestR,
      probe: bestProbe,
      ampliconLength: rTargetEnd - fStart,
      spansExonJunction,
      score,
      warnings,
    });
  }

  assays.sort((a, b) => b.score - a.score);
  return assays.slice(0, maxAssays);
}

/**
 * Design 6-primer isothermal LAMP primer sets (`F3`, `B3`, `FIP = F1c+F2`, `BIP = B1c+B2`, `LoopF`, `LoopB`).
 */
export function designLampPrimers(
  construct: Construct,
  options: { targetStart?: number; targetEnd?: number; maxSets?: number } = {},
): LampPrimerSet[] {
  const fullSeq = construct.sequence.toUpperCase().replace(/U/g, "T");
  const start = Math.max(0, options.targetStart ?? 0);
  const end = Math.min(fullSeq.length, options.targetEnd ?? fullSeq.length);
  const maxSets = options.maxSets ?? 3;
  const availLen = end - start;
  if (availLen < 190) return [];

  const sets: LampPrimerSet[] = [];
  // Canonical 202-bp LAMP span when target >= 202 bp; compact 190-bp layout for 190..201 bp targets
  const compact = availLen < 202;
  const span = compact ? 190 : 202;
  const step = Math.max(10, Math.floor((availLen - span) / 8));

  for (let s = start; s <= end - span; s += step) {
    const win = fullSeq.slice(s, s + span);
    if (win.includes("N") || !/^[ACGT]+$/.test(win)) continue;

    // Canonical LAMP spacing across 202 bp (or compact 190 bp when target is 190-201 bp)
    const bShift = compact ? -12 : 0;
    const f3 = makeOligoSpec(fullSeq.slice(s, s + 20), s, s + 20, 1);
    const f2 = makeOligoSpec(fullSeq.slice(s + 24, s + 44), s + 24, s + 44, 1);
    const loopF = makeOligoSpec(reverseComplement(fullSeq.slice(s + 46, s + 64)), s + 46, s + 64, -1);
    const f1c = makeOligoSpec(reverseComplement(fullSeq.slice(s + 66, s + 88)), s + 66, s + 88, -1);
    const b1c = makeOligoSpec(fullSeq.slice(s + 106 + bShift, s + 128 + bShift), s + 106 + bShift, s + 128 + bShift, 1);
    const loopB = makeOligoSpec(fullSeq.slice(s + 130 + bShift, s + 148 + bShift), s + 130 + bShift, s + 148 + bShift, 1);
    const b2 = makeOligoSpec(reverseComplement(fullSeq.slice(s + 156 + bShift, s + 176 + bShift)), s + 156 + bShift, s + 176 + bShift, -1);
    const b3 = makeOligoSpec(reverseComplement(fullSeq.slice(s + 182 + bShift, s + 202 + bShift)), s + 182 + bShift, s + 202 + bShift, -1);

    const fipSequence = `${f1c.sequence}${f2.sequence}`;
    const bipSequence = `${b1c.sequence}${b2.sequence}`;

    const tmSpread =
      Math.abs(f3.tm - 60) +
      Math.abs(b3.tm - 60) +
      Math.abs(f1c.tm - 65) +
      Math.abs(b1c.tm - 65);
    const score = Math.max(20, Math.min(98, Math.round((96 - tmSpread * 1.4) * 10) / 10));

    sets.push({
      id: `lamp-${s}`,
      f3,
      b3,
      f2,
      f1c,
      b2,
      b1c,
      fipSequence,
      bipSequence,
      loopF,
      loopB,
      ampliconLength: span,
      score,
    });
  }

  sets.sort((a, b) => b.score - a.score);
  return sets.slice(0, maxSets);
}
