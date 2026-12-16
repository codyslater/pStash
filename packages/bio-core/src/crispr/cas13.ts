/**
 * Cas13 RNA-Targeting Guide Designer (`RfxCas13d` / CasRx, `LwaCas13a`, `PspCas13b`).
 *
 * Implements Wessels et al. (Nature Biotech 2020) / CasRx-inspired RNA guide scoring:
 * - Targets the sense mRNA strand natively on `.rna` constructs AND strand-aware on `.dna` CDSs
 * - Evaluates crRNA Direct-Repeat + Spacer folding integrity (penalizes spacer–DR self-pairing)
 * - Evaluates local target-RNA accessibility (unpaired fraction / MFE around target window)
 * - Scores Cas13d seed-region sensitivity (spacer nt 15–21), GC balance, G-quadruplexes (`GGGG`),
 *   homopolymers, and Pol III `TTTT` terminators
 * - Generates ready-to-order duplex cloning oligos for `pXR003` (BbsI) & `pLentiRNAGuide` (BsmBI)
 *   plus full-length IVT / synthetic crRNA (`DR + spacer` or `spacer + DR` for Cas13b)
 */

import { CAS_ENZYMES, CRISPR_CLONING_VECTORS } from "@pstash/bio-data";
import type { Construct, CrisprGuide, Feature } from "../types/construct";
import type { CasEnzymeType, CrisprOptions, CrisprResult } from "../types/crispr";
import { gcContent, iupacMatches, reverseComplement } from "../sequence/iupac";
import { foldRnaMfe } from "../rna/folding";

export type Cas13EnzymeType = "RfxCas13d" | "LwaCas13a" | "PspCas13b";

export interface Cas13GuideMetadata {
  /** Sense target mRNA sequence (5'->3', U alphabet). */
  targetMrna: string;
  /** Antisense crRNA guide spacer (5'->3', U alphabet, reverse-complement of target mRNA). */
  guideRnaSpacer: string;
  /** Full-length IVT / synthetic crRNA (DR + spacer for Cas13d/a; spacer + DR for Cas13b). */
  fullCrRna: string;
  /** Direct repeat folding integrity score (0-100; 100 = DR hairpin preserved cleanly). */
  drIntegrityScore: number;
  /** Local target-RNA accessibility score (0-100; higher = less tightly folded target mRNA). */
  targetAccessibilityScore: number;
  /** Seed-region quality score (Cas13d nt 15-21). */
  seedScore: number;
  hasGQuadruplex: boolean;
  pfsContext: string;
  pXR003Oligos: { forward: string; reverse: string };
  pLentiRNAGuideOligos: { forward: string; reverse: string };
}

export interface Cas13Guide extends CrisprGuide {
  cas13: Cas13GuideMetadata;
}

export interface Cas13Result extends CrisprResult {
  guides: Cas13Guide[];
}

export function isCas13Enzyme(enzyme: CasEnzymeType | string): enzyme is Cas13EnzymeType {
  return enzyme === "RfxCas13d" || enzyme === "LwaCas13a" || enzyme === "PspCas13b";
}

function toRna(seq: string): string {
  return seq.toUpperCase().replace(/T/g, "U");
}

function toDna(seq: string): string {
  return seq.toUpperCase().replace(/U/g, "T");
}

function resolveSenseTarget(
  construct: Construct,
  options: CrisprOptions,
): {
  senseDna: string;
  offsetStart: number;
  strand: 1 | -1;
  targetName: string;
} {
  const fullDna = toDna(construct.sequence);
  if (construct.moleculeType === "RNA") {
    const start = Math.max(0, options.targetStart ?? 0);
    const end = Math.min(fullDna.length, options.targetEnd ?? fullDna.length);
    return {
      senseDna: fullDna.slice(start, end),
      offsetStart: start,
      strand: 1,
      targetName: construct.name,
    };
  }

  // On DNA constructs, resolve target CDS feature (strand-aware!) or explicit range
  let targetFeat: Feature | undefined;
  if (options.targetFeatureName) {
    targetFeat = construct.features.find(
      (f) => f.name.toLowerCase() === options.targetFeatureName!.toLowerCase(),
    );
  } else if (options.targetStart !== undefined && options.targetEnd !== undefined) {
    targetFeat = construct.features.find(
      (f) =>
        (f.type === "CDS" || f.type === "reporter" || f.type === "gene") &&
        f.segments.some((s) => s.start <= options.targetStart! && s.end >= options.targetEnd!),
    );
  } else {
    targetFeat = construct.features.find(
      (f) => (f.type === "CDS" || f.type === "reporter") && f.segments.length > 0,
    );
  }

  if (targetFeat && targetFeat.segments.length > 0) {
    const start = Math.max(options.targetStart ?? targetFeat.segments[0].start, targetFeat.segments[0].start);
    const end = Math.min(
      options.targetEnd ?? targetFeat.segments[targetFeat.segments.length - 1].end,
      targetFeat.segments[targetFeat.segments.length - 1].end,
    );
    const raw = fullDna.slice(start, end);
    const strand: 1 | -1 = targetFeat.strand === -1 ? -1 : 1;
    return {
      senseDna: strand === -1 ? reverseComplement(raw) : raw,
      offsetStart: start,
      strand,
      targetName: targetFeat.name,
    };
  }

  const start = Math.max(0, options.targetStart ?? 0);
  const end = Math.min(fullDna.length, options.targetEnd ?? fullDna.length);
  return {
    senseDna: fullDna.slice(start, end),
    offsetStart: start,
    strand: 1,
    targetName: construct.name,
  };
}

function checkPfs(
  senseDna: string,
  pos: number,
  spacerLen: number,
  enzyme: Cas13EnzymeType,
): { ok: boolean; pfsLabel: string } {
  const spec = CAS_ENZYMES[enzyme];
  const fivePrimeBase = pos > 0 ? senseDna[pos - 1] : "N";
  const threePrimeSeq = senseDna.slice(pos + spacerLen, pos + spacerLen + 3);

  if (enzyme === "RfxCas13d") {
    return { ok: true, pfsLabel: "PFS-free" };
  }
  if (enzyme === "LwaCas13a") {
    const pfs3 = threePrimeSeq[0] ?? "";
    if (!pfs3 || !iupacMatches("H", pfs3)) return { ok: false, pfsLabel: "" };
    return { ok: true, pfsLabel: `3′ ${toRna(pfs3)} (H)` };
  }
  // PspCas13b: 5' D (A/G/U) and 3' NAN or NNA
  if (pos < 1 || threePrimeSeq.length < 3) return { ok: false, pfsLabel: "" };
  const ok5 = iupacMatches(spec.pfs5Prime ?? "D", fivePrimeBase);
  const ok3 = iupacMatches("NAN", threePrimeSeq) || iupacMatches("NNA", threePrimeSeq);
  if (!ok5 || !ok3) return { ok: false, pfsLabel: "" };
  return { ok: true, pfsLabel: `5′ ${toRna(fivePrimeBase)} / 3′ ${toRna(threePrimeSeq)}` };
}

/**
 * Score Cas13 crRNA efficacy (0–100) following Wessels et al. / CasRx determinants.
 */
function scoreCas13Guide(
  guideDna: string,
  targetWindowDna: string,
  enzyme: Cas13EnzymeType,
): {
  onTargetScore: number;
  drIntegrityScore: number;
  targetAccessibilityScore: number;
  seedScore: number;
  hasGQuadruplex: boolean;
  hasPolyT: boolean;
  fullCrRna: string;
  selfCompScore: number;
} {
  const spec = CAS_ENZYMES[enzyme];
  const drRna = toRna(spec.directRepeat ?? "");
  const guideRna = toRna(guideDna);
  const fullCrRna =
    spec.directRepeatSide === "3_prime" ? `${guideRna}${drRna}` : `${drRna}${guideRna}`;

  // 1. Direct-repeat folding integrity (check if spacer pairs into DR stem-loop)
  const drFold = foldRnaMfe(drRna, 80);
  const fullFold = foldRnaMfe(fullCrRna, 100);
  const drStart = spec.directRepeatSide === "3_prime" ? guideRna.length : 0;
  const drEnd = drStart + drRna.length;
  let crossPairs = 0;
  for (const p of fullFold.pairs) {
    const iInDr = p.i >= drStart && p.i < drEnd;
    const jInDr = p.j >= drStart && p.j < drEnd;
    if (iInDr !== jInDr) crossPairs++;
  }
  const drIntegrityScore = Math.max(0, Math.min(100, Math.round(100 - crossPairs * 14)));
  const selfCompScore = Math.min(100, Math.round(crossPairs * 12 + Math.abs(fullFold.mfeKcalMol - drFold.mfeKcalMol) * 3));

  // 2. Local target-RNA accessibility (less negative MFE / lower paired fraction = more accessible)
  const targetFold = foldRnaMfe(targetWindowDna, 90);
  const targetAccessibilityScore = Math.max(
    5,
    Math.min(100, Math.round(100 - targetFold.pairedFraction * 75 - Math.abs(targetFold.mfeKcalMol) * 1.4)),
  );

  // 3. Seed-region sensitivity (Cas13d nt 15-21 prefers balanced GC & avoids A/U extremes or homopolymers)
  const [seedStart1, seedEnd1] = spec.baseEditingWindow;
  const seed = guideDna.slice(Math.max(0, seedStart1 - 1), Math.min(guideDna.length, seedEnd1));
  const seedGc = gcContent(seed);
  let seedScore = 88;
  if (seedGc < 28 || seedGc > 72) seedScore -= 22;
  if (/(.)\1{3,}/.test(seed)) seedScore -= 18;
  // Wessels et al. CasRx nucleotide preference: G/C enrichment in seed boosts activity, U at pos 18 penalized
  if (enzyme === "RfxCas13d" && guideRna[17] === "U") seedScore -= 8;
  seedScore = Math.max(10, Math.min(100, seedScore));

  // 4. Overall GC, G-quadruplex (GGGG), homopolymers, Pol III TTTT
  const gc = gcContent(guideDna);
  const hasGQuadruplex = guideDna.includes("GGGG");
  const hasPolyT = guideDna.includes("TTTT");
  let gcScore = 92;
  if (gc < 35) gcScore -= (35 - gc) * 2.2;
  else if (gc > 65) gcScore -= (gc - 65) * 2.2;

  let composite =
    0.34 * drIntegrityScore +
    0.28 * targetAccessibilityScore +
    0.22 * seedScore +
    0.16 * Math.max(0, gcScore);

  if (hasGQuadruplex) composite -= 22;
  if (hasPolyT) composite -= 25;
  if (/(A{5,}|C{5,}|G{5,}|T{5,})/.test(guideDna)) composite -= 10;

  return {
    onTargetScore: Math.max(1, Math.min(99, Math.round(composite * 10) / 10)),
    drIntegrityScore,
    targetAccessibilityScore,
    seedScore,
    hasGQuadruplex,
    hasPolyT,
    fullCrRna,
    selfCompScore,
  };
}

/**
 * Design ranked Cas13 RNA-targeting guides (`RfxCas13d`, `LwaCas13a`, `PspCas13b`)
 * for either a native `.rna` construct or a `.dna` construct's coding sense strand.
 */
export function designCas13Guides(
  construct: Construct,
  options: CrisprOptions & { casEnzyme?: Cas13EnzymeType } = {},
): Cas13Result {
  const enzyme: Cas13EnzymeType =
    options.casEnzyme && isCas13Enzyme(options.casEnzyme)
      ? options.casEnzyme
      : "RfxCas13d";
  const spec = CAS_ENZYMES[enzyme];
  const spacerLen = spec.spacerLength;
  const minGc = options.minGcPercent ?? 25;
  const maxGc = options.maxGcPercent ?? 75;
  const excludePolyT = options.excludePolyT ?? true;
  const maxGuides = options.maxGuides ?? 25;

  const { senseDna, offsetStart, strand, targetName } = resolveSenseTarget(construct, options);
  const warnings: string[] = [];

  if (senseDna.length < spacerLen + 4) {
    return {
      constructId: construct.id,
      casEnzyme: enzyme,
      targetStart: offsetStart,
      targetEnd: offsetStart + senseDna.length,
      totalCandidatesScanned: 0,
      guides: [],
      warnings: [`Target sequence (${senseDna.length} nt) is shorter than ${enzyme} spacer length (${spacerLen} nt).`],
    };
  }

  // Count exact 16-mer uniqueness across sense target for local specificity scoring
  const kmerCounts = new Map<string, number>();
  for (let i = 0; i <= senseDna.length - 16; i++) {
    const k = senseDna.slice(i, i + 16);
    kmerCounts.set(k, (kmerCounts.get(k) ?? 0) + 1);
  }

  const pXR003 = CRISPR_CLONING_VECTORS.pXR003_BbsI;
  const pLenti = CRISPR_CLONING_VECTORS.pLentiRNAGuide_BsmBI;
  const vectorChoice = options.cloningVector ?? (spec.defaultCloningAdapters?.vector as CrisprOptions["cloningVector"]) ?? "pXR003_BbsI";

  // Sample positions cleanly on very long transcripts to keep latency < 80 ms
  const step = senseDna.length > 2500 ? Math.max(1, Math.floor(senseDna.length / 800)) : 1;
  const candidates: Cas13Guide[] = [];
  let scanned = 0;

  for (let pos = 0; pos <= senseDna.length - spacerLen; pos += step) {
    const pfs = checkPfs(senseDna, pos, spacerLen, enzyme);
    if (!pfs.ok) continue;
    scanned++;

    const targetSliceDna = senseDna.slice(pos, pos + spacerLen);
    if (targetSliceDna.includes("N")) continue;

    // Guide spacer is antisense (reverse-complement of sense mRNA target)
    const guideDna = reverseComplement(targetSliceDna);
    const gc = Math.round(gcContent(guideDna) * 10) / 10;
    if (gc < minGc || gc > maxGc) continue;
    if (excludePolyT && guideDna.includes("TTTT")) continue;

    const winStart = Math.max(0, pos - 20);
    const winEnd = Math.min(senseDna.length, pos + spacerLen + 20);
    const targetWindow = senseDna.slice(winStart, winEnd);

    const scored = scoreCas13Guide(guideDna, targetWindow, enzyme);
    const kmerHits = kmerCounts.get(targetSliceDna.slice(0, 16)) ?? 1;
    const specificityScore = kmerHits <= 1 ? 100 : Math.max(20, 100 - (kmerHits - 1) * 28);

    const constructStart =
      strand === 1
        ? offsetStart + pos
        : Math.max(0, offsetStart + senseDna.length - (pos + spacerLen));
    const constructEnd = constructStart + spacerLen;

    const pXR003Oligos = {
      forward: `${pXR003.forwardPrefix}${guideDna}`,
      reverse: `${pXR003.reversePrefix}${reverseComplement(guideDna)}`,
    };
    const pLentiRNAGuideOligos = {
      forward: `${pLenti.forwardPrefix}${guideDna}`,
      reverse: `${pLenti.reversePrefix}${reverseComplement(guideDna)}`,
    };

    const chosenOligos =
      vectorChoice === "none"
        ? undefined
        : vectorChoice === "pLentiRNAGuide_BsmBI"
          ? { vector: pLenti.name, ...pLentiRNAGuideOligos }
          : { vector: pXR003.name, ...pXR003Oligos };

    candidates.push({
      id: `cas13-${enzyme}-${constructStart}`,
      spacer: guideDna,
      pam: pfs.pfsLabel,
      casEnzyme: enzyme,
      start: constructStart,
      end: constructEnd,
      strand,
      cutPosition: constructStart + Math.floor(spacerLen / 2),
      onTargetScore: scored.onTargetScore,
      specificityScore,
      gcPercent: gc,
      hasPolyT: scored.hasPolyT,
      selfComplementarityScore: scored.selfCompScore,
      cloningOligos: chosenOligos,
      notes: `Targets ${targetName} sense mRNA · DR ${scored.drIntegrityScore}% · Access ${scored.targetAccessibilityScore}% · Seed ${scored.seedScore}%`,
      cas13: {
        targetMrna: toRna(targetSliceDna),
        guideRnaSpacer: toRna(guideDna),
        fullCrRna: scored.fullCrRna,
        drIntegrityScore: scored.drIntegrityScore,
        targetAccessibilityScore: scored.targetAccessibilityScore,
        seedScore: scored.seedScore,
        hasGQuadruplex: scored.hasGQuadruplex,
        pfsContext: pfs.pfsLabel,
        pXR003Oligos,
        pLentiRNAGuideOligos,
      },
    });
  }

  candidates.sort((a, b) => b.onTargetScore - a.onTargetScore || b.specificityScore - a.specificityScore);
  const top = candidates.slice(0, maxGuides);

  return {
    constructId: construct.id,
    casEnzyme: enzyme,
    targetStart: offsetStart,
    targetEnd: offsetStart + senseDna.length,
    totalCandidatesScanned: scanned,
    guides: top,
    warnings,
  };
}
