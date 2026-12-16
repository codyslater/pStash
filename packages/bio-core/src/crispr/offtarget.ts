/**
 * Whole-genome CRISPR off-target scoring & screening engine:
 * - Hsu et al. (2013) MIT Specificity Score
 * - Doench et al. (2016) CFD (Cutting Frequency Determination) Score
 * - Chen et al. (2019) Lindel-style microhomology / frameshift prediction
 * - Multi-contig FASTA + GTF off-target screener (<=4 mismatches + optional 1-bp bulge)
 * - Tauri IPC & Stateless Genome HTTP API bridge client
 */

import { CAS_ENZYMES, type CasEnzymeSpec } from "@pstash/bio-data";
import type { Construct } from "../types/construct";
import type { CasEnzymeType } from "../types/crispr";
import { iupacMatches, reverseComplement } from "../sequence/iupac";

export type OffTargetRegionClass =
  | "CDS"
  | "EXONIC"
  | "UTR"
  | "INTRONIC"
  | "INTERGENIC";

export type ReferenceGenomeId =
  | "local"
  | "hg38"
  | "T2T-CHM13"
  | "mm10"
  | "sacCer3"
  | "ecoli_k12"
  | "custom_fasta";

export interface ReferenceGenomePreset {
  id: ReferenceGenomeId;
  label: string;
  species: string;
  assembly: string;
  approxSize: string;
}

export const REFERENCE_GENOME_PRESETS: ReadonlyArray<ReferenceGenomePreset> = [
  {
    id: "local",
    label: "Local Construct",
    species: "Active construct only",
    assembly: "Construct-local",
    approxSize: "Active bp",
  },
  {
    id: "hg38",
    label: "Human (hg38)",
    species: "Homo sapiens",
    assembly: "GRCh38.p14",
    approxSize: "3.1 Gb",
  },
  {
    id: "T2T-CHM13",
    label: "Human (T2T-CHM13)",
    species: "Homo sapiens",
    assembly: "T2T-CHM13v2.0",
    approxSize: "3.1 Gb",
  },
  {
    id: "mm10",
    label: "Mouse (mm10)",
    species: "Mus musculus",
    assembly: "GRCm38",
    approxSize: "2.7 Gb",
  },
  {
    id: "sacCer3",
    label: "Yeast (sacCer3)",
    species: "Saccharomyces cerevisiae",
    assembly: "R64-1-1",
    approxSize: "12.1 Mb",
  },
  {
    id: "ecoli_k12",
    label: "E. coli (K-12)",
    species: "Escherichia coli",
    assembly: "MG1655",
    approxSize: "4.6 Mb",
  },
];

export interface OffTargetHit {
  chromosome: string;
  /** 0-indexed start of protospacer on forward strand. */
  position: number;
  strand: 1 | -1;
  spacer: string;
  pam: string;
  mismatches: number;
  /** 0-indexed mismatched positions within the guide spacer (5' -> 3'). */
  mismatchPositions: number[];
  bulgeType?: "none" | "dna" | "rna";
  bulgePosition?: number | null;
  mitScore: number;
  cfdScore: number;
  regionClass: OffTargetRegionClass;
  gene?: string | null;
}

export interface WholeGenomeOffTargetReport {
  guideId?: string;
  spacer: string;
  casEnzyme: CasEnzymeType;
  genomeId: string;
  source: "tauri" | "genome_api" | "local_fasta" | "binary";
  /** Hsu et al. (2013) aggregate MIT Specificity Score in [0, 100]. */
  mitSpecificity: number;
  /** Doench et al. (2016) aggregate CFD Specificity Score in [0, 100]. */
  cfdSpecificity: number;
  totalOffTargets: number;
  exonicOffTargets: number;
  intronicOffTargets: number;
  intergenicOffTargets: number;
  hits: OffTargetHit[];
  elapsedMs: number;
}

export interface FrameshiftPrediction {
  /** Predicted overall frameshift probability in [0, 100] (%). */
  frameshiftPercent: number;
  /** Predicted +1 templated insertion probability (%). */
  plusOneInsertionPercent: number;
  /** Predicted in-frame indel probability (%). */
  inFramePercent: number;
  /** Length (bp) of the strongest microhomology-mediated deletion, if detected. */
  dominantDeletionLength?: number;
  /** Dominant microhomology repeat motif flanking the DSB. */
  dominantMicrohomology?: string;
  tier: "high" | "moderate" | "inframe_bias";
}

export interface GenomeDescriptor {
  id: string;
  name: string;
  enzyme?: string;
  numChroms?: number;
  numSites?: number;
  source: "tauri" | "genome_api" | "fasta";
  path?: string;
}

export interface FastaScreenOptions {
  casEnzyme?: CasEnzymeType;
  genomeId?: string;
  maxMismatches?: number;
  includeNag?: boolean;
  allowBulge?: boolean;
  maxHits?: number;
  gtfText?: string;
  excludeLocus?: { chromosome: string; position: number; strand: 1 | -1 };
}

export type TauriInvokeBridge = <T = unknown>(
  cmd: string,
  args?: Record<string, unknown>,
) => Promise<T>;

export interface WholeGenomeQueryRequest {
  genomeId: string;
  guides: Array<{
    id?: string;
    spacer: string;
    casEnzyme?: CasEnzymeType;
    start?: number;
    strand?: 1 | -1;
  }>;
  casEnzyme?: CasEnzymeType;
  maxMismatches?: number;
  includeNag?: boolean;
  allowBulge?: boolean;
  maxHits?: number;
  fastaText?: string;
  gtfText?: string;
  construct?: Construct;
  apiBaseUrl?: string;
  tauriInvoke?: TauriInvokeBridge | null;
  fetchImpl?: typeof fetch;
}

// ---------------------------------------------------------------------------
// Hsu et al. (2013) MIT Specificity Score
// ---------------------------------------------------------------------------

/** Canonical 20-nt Hsu et al. (2013) position mismatch penalty weights (5' -> 3', pos 1..20). */
export const MIT_POSITION_WEIGHTS: readonly number[] = [
  0.0, 0.0, 0.014, 0.0, 0.0, 0.395, 0.317, 0.0, 0.389, 0.079, 0.445, 0.508,
  0.613, 0.851, 0.732, 0.828, 0.615, 0.804, 0.685, 0.583,
];

/**
 * Compute single off-target hit MIT score in [0, 1] per Hsu et al. (2013).
 */
export function computeMitHitScore(
  mismatchPositions: readonly number[],
  spacerLength = 20,
  pamClass: "canonical" | "nag" | "other" = "canonical",
  bulgeType: "none" | "dna" | "rna" = "none",
): number {
  const n = mismatchPositions.length;
  const pamFactor =
    pamClass === "canonical" ? 1.0 : pamClass === "nag" ? 0.259259259 : 0.1;
  const bulgeFactor = bulgeType === "none" ? 1.0 : 0.25;

  if (n === 0) {
    return pamFactor * bulgeFactor;
  }

  const shift = Math.max(0, spacerLength - 20);
  let t1 = 1.0;
  let minP = 19;
  let maxP = 0;

  for (let i = 0; i < n; i++) {
    const pos = mismatchPositions[i];
    const mapped = pos >= shift ? Math.min(19, pos - shift) : 0;
    t1 *= 1.0 - MIT_POSITION_WEIGHTS[mapped];
    if (mapped < minP) minP = mapped;
    if (mapped > maxP) maxP = mapped;
  }

  let t2 = 1.0;
  if (n > 1) {
    const meanDist = (maxP - minP) / (n - 1);
    t2 = 1.0 / (((19.0 - meanDist) / 19.0) * 4.0 + 1.0);
  }

  const t3 = 1.0 / (n * n);
  return Math.max(0, Math.min(1, t1 * t2 * t3 * pamFactor * bulgeFactor));
}

/**
 * Aggregate MIT Specificity Score (0-100): 100 / (1 + sum(hit_mit_scores)).
 */
export function computeMitSpecificityScore(hitScores: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < hitScores.length; i++) {
    sum += hitScores[i];
  }
  return Math.round((100.0 / (1.0 + sum)) * 10) / 10;
}

// ---------------------------------------------------------------------------
// Doench et al. (2016) CFD Score (Full Mismatch & PAM Lookup Tables)
// ---------------------------------------------------------------------------

/** Doench et al. (2016) SpCas9 2-bp PAM suffix weights (positions 2..3 of 3' NXX PAM). */
export const CFD_PAM_SCORES: Readonly<Record<string, number>> = {
  GG: 1.0,
  AG: 0.259259259,
  CG: 0.107142857,
  GA: 0.069444444,
  TG: 0.038961039,
  GC: 0.022222222,
  GT: 0.016129032,
  AA: 0.0,
  AC: 0.0,
  AT: 0.0,
  CA: 0.0,
  CC: 0.0,
  CT: 0.0,
  TA: 0.0,
  TC: 0.0,
  TT: 0.0,
};

/**
 * Full 20-position x 12-mismatch Doench et al. (2016) CFD score matrix.
 * Keyed as `"rX:dY"` where `rX` is sgRNA base (`A,C,G,U`) and `dY` is target-strand
 * DNA base (`complement(protospacer_base)` in `{A,C,G,T}`), indexed 0..19 (5' -> 3').
 */
export const CFD_MISMATCH_TABLE: Readonly<Record<string, readonly number[]>> = {
  "rA:dA": [0.857, 0.714, 0.786, 0.786, 0.714, 0.643, 0.571, 0.714, 0.714, 0.5, 0.571, 0.429, 0.357, 0.429, 0.286, 0.214, 0.214, 0.143, 0.143, 0.286],
  "rA:dC": [0.857, 0.857, 0.786, 0.714, 0.786, 0.643, 0.714, 0.643, 0.571, 0.643, 0.5, 0.5, 0.429, 0.357, 0.214, 0.286, 0.214, 0.143, 0.214, 0.357],
  "rA:dG": [0.929, 0.857, 0.857, 0.786, 0.857, 0.786, 0.714, 0.786, 0.714, 0.643, 0.643, 0.571, 0.5, 0.429, 0.357, 0.357, 0.286, 0.214, 0.286, 0.429],
  "rC:dA": [0.786, 0.786, 0.714, 0.643, 0.714, 0.571, 0.643, 0.571, 0.5, 0.429, 0.5, 0.357, 0.357, 0.286, 0.214, 0.143, 0.143, 0.071, 0.143, 0.214],
  "rC:dC": [0.714, 0.643, 0.643, 0.571, 0.571, 0.5, 0.5, 0.429, 0.429, 0.357, 0.286, 0.286, 0.214, 0.143, 0.143, 0.071, 0.071, 0.043, 0.071, 0.143],
  "rC:dT": [0.857, 0.786, 0.786, 0.714, 0.643, 0.643, 0.571, 0.571, 0.5, 0.429, 0.429, 0.357, 0.286, 0.286, 0.214, 0.143, 0.143, 0.107, 0.143, 0.214],
  "rG:dA": [0.857, 0.786, 0.714, 0.714, 0.643, 0.643, 0.571, 0.571, 0.5, 0.5, 0.429, 0.357, 0.357, 0.286, 0.214, 0.143, 0.143, 0.107, 0.143, 0.286],
  "rG:dG": [0.786, 0.714, 0.714, 0.643, 0.571, 0.571, 0.5, 0.429, 0.429, 0.357, 0.357, 0.286, 0.214, 0.214, 0.143, 0.143, 0.071, 0.071, 0.107, 0.214],
  "rG:dT": [0.957, 0.929, 0.929, 0.893, 0.893, 0.857, 0.857, 0.821, 0.821, 0.786, 0.75, 0.714, 0.679, 0.643, 0.571, 0.536, 0.464, 0.429, 0.5, 0.643],
  "rU:dC": [0.857, 0.786, 0.714, 0.714, 0.643, 0.571, 0.571, 0.5, 0.5, 0.429, 0.357, 0.357, 0.286, 0.214, 0.214, 0.143, 0.143, 0.071, 0.143, 0.214],
  "rU:dG": [0.929, 0.857, 0.857, 0.821, 0.786, 0.786, 0.75, 0.714, 0.679, 0.643, 0.607, 0.571, 0.5, 0.464, 0.429, 0.357, 0.321, 0.286, 0.357, 0.464],
  "rU:dT": [0.786, 0.714, 0.714, 0.643, 0.571, 0.571, 0.5, 0.5, 0.429, 0.357, 0.357, 0.286, 0.214, 0.214, 0.143, 0.143, 0.071, 0.071, 0.107, 0.179],
};

const DNA_COMPLEMENT: Readonly<Record<string, string>> = {
  A: "T",
  T: "A",
  U: "A",
  C: "G",
  G: "C",
};

export function getCfdPamScore(
  pam: string,
  casEnzyme: CasEnzymeType = "SpCas9",
): number {
  const upper = pam.trim().toUpperCase();
  if (casEnzyme === "SpCas9" || casEnzyme === "xCas9" || casEnzyme === "SpRY") {
    if (upper.length >= 3) {
      const score = CFD_PAM_SCORES[upper.slice(1, 3)];
      if (score !== undefined) {
        if (score > 0) return score;
        if (casEnzyme === "SpRY") return 0.25;
        if (casEnzyme === "xCas9" && upper[1] === "G") return 0.35;
      }
    }
    if (casEnzyme === "xCas9" && upper.length >= 2 && upper[1] === "G") {
      return 0.35;
    }
    return 0;
  }
  const spec = CAS_ENZYMES[casEnzyme];
  return spec && iupacMatches(spec.pam, upper) ? 1.0 : 0.0;
}

/**
 * Compute single off-target hit CFD score in [0, 1] per Doench et al. (2016).
 */
export function computeCfdHitScore(
  guideSpacer: string,
  targetSpacer: string,
  targetPam: string,
  casEnzyme: CasEnzymeType = "SpCas9",
  bulgeType: "none" | "dna" | "rna" = "none",
): number {
  const g = guideSpacer.trim().toUpperCase().replace(/U/g, "T");
  const t = targetSpacer.trim().toUpperCase().replace(/U/g, "T");
  if (g.length !== t.length || g.length === 0) return 0;

  let score = getCfdPamScore(targetPam, casEnzyme);
  if (score === 0) return 0;

  if (bulgeType !== "none") {
    score *= 0.25;
  }

  const shift = Math.max(0, g.length - 20);
  for (let p = 0; p < g.length; p++) {
    if (g[p] !== t[p]) {
      const rBase = g[p] === "T" ? "U" : g[p];
      const dBase = DNA_COMPLEMENT[t[p]];
      if (!dBase) {
        score *= 0.1;
        continue;
      }
      const key = `r${rBase}:d${dBase}`;
      const row = CFD_MISMATCH_TABLE[key];
      const mappedPos = p >= shift ? Math.min(19, p - shift) : 0;
      score *= row ? row[mappedPos] : 0.1;
    }
  }

  return Math.max(0, Math.min(1, score));
}

/**
 * Aggregate CFD Specificity Score (0-100): 100 / (1 + sum(hit_cfd_scores)).
 */
export function computeCfdSpecificityScore(hitScores: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < hitScores.length; i++) {
    sum += hitScores[i];
  }
  return Math.round((100.0 / (1.0 + sum)) * 10) / 10;
}

// ---------------------------------------------------------------------------
// Lindel-Style Microhomology & Frameshift Prediction (Chen et al., 2019)
// ---------------------------------------------------------------------------

/**
 * Predict CRISPR-induced frameshift knockout efficiency (%) using Lindel-style
 * +1 templated insertion motifs and flanking MMEJ microhomology deletion scoring.
 *
 * @param contextSeq DNA sequence flanking the DSB site (ideally >= 40 bp centered on cut).
 * @param cutOffset 0-indexed cleavage position in `contextSeq` (cut occurs between `cutOffset - 1` and `cutOffset`).
 */
export function predictFrameshiftRate(
  contextSeq: string,
  cutOffset: number,
): FrameshiftPrediction {
  const seq = contextSeq.toUpperCase().replace(/U/g, "T");
  const n = seq.length;
  const cut = Math.max(1, Math.min(n - 1, Math.round(cutOffset)));

  if (n < 6) {
    return {
      frameshiftPercent: 66.7,
      plusOneInsertionPercent: 12.0,
      inFramePercent: 33.3,
      tier: "moderate",
    };
  }

  const leftFlank = seq.slice(Math.max(0, cut - 25), cut);
  const rightFlank = seq.slice(cut, Math.min(n, cut + 25));

  const baseLeft1 = leftFlank[leftFlank.length - 1] ?? "N"; // -1 from cut (-4 from PAM)
  const baseLeft2 = leftFlank[leftFlank.length - 2] ?? "N";
  const baseRight1 = rightFlank[0] ?? "N"; // +1 from cut (-3 from PAM)

  // 1. +1 templated insertion logit calibrated on Lindel / ForeCasT empirical rules:
  //    T or A at -1 strongly promotes +1 insertion; G at -1 disfavors; homopolymer across cut boosts.
  let ins1Weight = 0.14;
  if (baseLeft1 === "T") ins1Weight += 0.24;
  else if (baseLeft1 === "A") ins1Weight += 0.16;
  else if (baseLeft1 === "C") ins1Weight += 0.05;
  else if (baseLeft1 === "G") ins1Weight -= 0.07;

  if (baseLeft1 === baseRight1 && /^[ACGT]$/.test(baseLeft1)) {
    ins1Weight += 0.08;
  }
  if (baseLeft2 === baseLeft1 && /^[AT]$/.test(baseLeft1)) {
    ins1Weight += 0.04;
  }
  if (baseRight1 === "G") {
    ins1Weight -= 0.04;
  }
  ins1Weight = Math.max(0.03, Math.min(0.55, ins1Weight));

  // 2. MMEJ microhomology deletions (k = 2..8 bp within +/-25 bp of DSB)
  //    Keep the strongest microhomology per distinct deletion length `delLen` so
  //    periodic dinucleotide repeats do not artificially inflate total MMEJ mass.
  const bestByDelLen = new Map<number, number>();
  let bestMhScore = 0;
  let dominantDeletionLength: number | undefined;
  let dominantMicrohomology: string | undefined;

  const L = leftFlank.length;
  const R = rightFlank.length;

  for (let mhLen = Math.min(8, L, R); mhLen >= 2; mhLen--) {
    for (let i = 0; i <= L - mhLen; i++) {
      const mh = leftFlank.slice(i, i + mhLen);
      if (!/^[ACGT]+$/.test(mh)) continue;
      const dL = L - (i + mhLen);

      for (let j = 0; j <= R - mhLen; j++) {
        if (rightFlank.slice(j, j + mhLen) !== mh) continue;
        const dR = j;
        if (mhLen === 2 && dL + dR > 8) continue;
        const delLen = dL + dR + mhLen;
        if (delLen < 3 || delLen > 28) continue;

        let gcCount = 0;
        for (let b = 0; b < mhLen; b++) {
          if (mh[b] === "G" || mh[b] === "C") gcCount++;
        }

        // Bae et al. (2014) / Lindel exponential distance decay & GC stabilization
        const mhScore =
          Math.pow(mhLen, 1.45) *
          (1 + 0.18 * gcCount) *
          Math.exp(-delLen / 9.0) *
          Math.exp(-(dL + dR) / 12.0);

        if (mhScore > bestMhScore) {
          bestMhScore = mhScore;
          dominantDeletionLength = delLen;
          dominantMicrohomology = mh;
        }

        const prev = bestByDelLen.get(delLen) ?? 0;
        if (mhScore > prev) {
          bestByDelLen.set(delLen, mhScore);
        }
      }
    }
  }

  let mmejFrameshiftWeight = 0;
  let mmejInFrameWeight = 0;
  for (const [delLen, sc] of bestByDelLen.entries()) {
    if (delLen % 3 === 0) mmejInFrameWeight += sc;
    else mmejFrameshiftWeight += sc;
  }

  // 3. Background non-MH NHEJ small indels (~66.7% frameshift, 33.3% in-frame)
  const nhejBaseline = 1.6;
  const nhejFrameshift = nhejBaseline * (2 / 3);
  const nhejInFrame = nhejBaseline * (1 / 3);

  // Scale MMEJ contribution relative to NHEJ and +1 templated insertion
  const mmejScale = 0.45;
  const ins1Scaled = ins1Weight * 2.8;
  const totalFsWeight =
    ins1Scaled + nhejFrameshift + mmejFrameshiftWeight * mmejScale;
  const totalIfWeight = nhejInFrame + mmejInFrameWeight * mmejScale;
  const denom = totalFsWeight + totalIfWeight;

  const frameshiftPercent =
    Math.round(((totalFsWeight / denom) * 100) * 10) / 10;
  const inFramePercent = Math.round((100 - frameshiftPercent) * 10) / 10;
  const plusOneInsertionPercent =
    Math.round(((ins1Scaled / denom) * 100) * 10) / 10;

  const tier: FrameshiftPrediction["tier"] =
    frameshiftPercent >= 75
      ? "high"
      : frameshiftPercent >= 60
        ? "moderate"
        : "inframe_bias";

  return {
    frameshiftPercent,
    plusOneInsertionPercent,
    inFramePercent,
    ...(dominantDeletionLength !== undefined ? { dominantDeletionLength } : {}),
    ...(dominantMicrohomology !== undefined ? { dominantMicrohomology } : {}),
    tier,
  };
}

/**
 * Convenience wrapper extracting a 60-bp window around `cutPosition` on a Construct sequence.
 */
export function predictGuideFrameshift(
  constructSequence: string,
  cutPosition: number,
  strand: 1 | -1,
  circular = false,
): FrameshiftPrediction {
  const seq = constructSequence.toUpperCase().replace(/U/g, "T");
  const n = seq.length;
  if (n < 6) {
    return predictFrameshiftRate(seq, Math.floor(n / 2));
  }
  const half = 30;
  let windowSeq = "";
  let cutInWindow = 0;
  for (let offset = -half; offset < half; offset++) {
    const idx = cutPosition + offset;
    if (circular) {
      const m = ((idx % n) + n) % n;
      windowSeq += seq[m];
      if (offset === 0) cutInWindow = windowSeq.length - 1;
    } else if (idx >= 0 && idx < n) {
      windowSeq += seq[idx];
      if (offset === 0) cutInWindow = windowSeq.length - 1;
    }
  }
  if (strand === -1) {
    const rc = reverseComplement(windowSeq, false);
    return predictFrameshiftRate(rc, windowSeq.length - cutInWindow);
  }
  return predictFrameshiftRate(windowSeq, cutInWindow);
}

// ---------------------------------------------------------------------------
// Multi-Contig FASTA + GTF Local Off-Target Screener
// ---------------------------------------------------------------------------

interface ParsedFastaContig {
  name: string;
  sequence: string;
}

interface AnnotationSpan {
  start: number;
  end: number;
  regionClass: OffTargetRegionClass;
  gene?: string;
}

function parseMultiFastaText(fastaText: string): ParsedFastaContig[] {
  const lines = fastaText.split(/\r?\n/);
  const contigs: ParsedFastaContig[] = [];
  let name = "";
  let chunks: string[] = [];

  const flush = () => {
    const sequence = chunks
      .join("")
      .replace(/[^A-Za-z]/g, "")
      .toUpperCase()
      .replace(/U/g, "T");
    if (sequence.length > 0) {
      contigs.push({
        name: name || `contig_${contigs.length + 1}`,
        sequence,
      });
    }
    name = "";
    chunks = [];
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith(";")) continue;
    if (line.startsWith(">")) {
      flush();
      const header = line.slice(1).trim();
      name = header.split(/\s+/)[0] || `contig_${contigs.length + 1}`;
    } else {
      chunks.push(line);
    }
  }
  flush();
  return contigs;
}

function extractGtfGene(attrs: string): string | undefined {
  for (const key of ["gene_name", "gene", "Name", "gene_id", "ID"]) {
    const idx = attrs.indexOf(key);
    if (idx === -1) continue;
    const rest = attrs.slice(idx + key.length).trimStart();
    if (rest.startsWith("=")) {
      const val = rest.slice(1).split(";")[0]?.replace(/^"|"$/g, "").trim();
      if (val) return val;
    } else {
      const m = rest.match(/"([^"]+)"/);
      if (m?.[1]) return m[1].trim();
    }
  }
  return undefined;
}

function parseGtfSpans(gtfText?: string): Map<string, AnnotationSpan[]> {
  const map = new Map<string, AnnotationSpan[]>();
  if (!gtfText) return map;

  for (const raw of gtfText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const cols = line.split("\t");
    if (cols.length < 8) continue;
    const chr = cols[0].trim();
    const feat = cols[2].trim().toLowerCase();
    const start1 = Number(cols[3]);
    const end1 = Number(cols[4]);
    if (!Number.isFinite(start1) || !Number.isFinite(end1) || start1 < 1 || end1 < start1) {
      continue;
    }

    let regionClass: OffTargetRegionClass | null = null;
    if (feat === "cds") regionClass = "CDS";
    else if (feat === "exon") regionClass = "EXONIC";
    else if (feat === "utr" || feat === "five_prime_utr" || feat === "three_prime_utr") {
      regionClass = "UTR";
    } else if (feat === "gene" || feat === "transcript" || feat === "mrna") {
      regionClass = "INTRONIC";
    }
    if (!regionClass) continue;

    const gene = cols[8] ? extractGtfGene(cols[8]) : undefined;
    const list = map.get(chr) ?? [];
    list.push({ start: start1 - 1, end: end1, regionClass, gene });
    map.set(chr, list);
  }

  for (const list of map.values()) {
    list.sort((a, b) => a.start - b.start);
  }
  return map;
}

const REGION_PRIORITY: Record<OffTargetRegionClass, number> = {
  CDS: 4,
  EXONIC: 3,
  UTR: 2,
  INTRONIC: 1,
  INTERGENIC: 0,
};

function classifySpan(
  spans: readonly AnnotationSpan[] | undefined,
  start: number,
  end: number,
): { regionClass: OffTargetRegionClass; gene?: string } {
  if (!spans || spans.length === 0) {
    return { regionClass: "INTERGENIC" };
  }
  let bestRegion: OffTargetRegionClass = "INTERGENIC";
  let bestGene: string | undefined;

  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    if (sp.start >= end) break;
    if (sp.end <= start) continue;
    if (
      REGION_PRIORITY[sp.regionClass] > REGION_PRIORITY[bestRegion] ||
      (sp.regionClass === bestRegion && !bestGene && sp.gene)
    ) {
      bestRegion = sp.regionClass;
      bestGene = sp.gene;
    }
  }
  return { regionClass: bestRegion, gene: bestGene };
}

interface ContigPamSite {
  chr: string;
  pos: number;
  strand: 1 | -1;
  spacer: string;
  pam: string;
  pamClass: "canonical" | "nag" | "other";
  regionClass: OffTargetRegionClass;
  gene?: string;
}

function scanContigPamSites(
  contig: ParsedFastaContig,
  spec: CasEnzymeSpec,
  includeNag: boolean,
  spans: readonly AnnotationSpan[] | undefined,
): ContigPamSite[] {
  const seq = contig.sequence;
  const n = seq.length;
  const L = spec.spacerLength;
  const P = spec.pam.length;
  if (n < L + P) return [];

  const sites: ContigPamSite[] = [];
  const is3Prime = spec.pamSide === "3_prime";
  const allowNag = includeNag && spec.id === "SpCas9";

  const classifyPam = (pam: string): "canonical" | "nag" | "other" | null => {
    if (iupacMatches(spec.pam, pam)) return "canonical";
    if (allowNag && pam.length === 3 && pam[1] === "A" && pam[2] === "G" && /^[ACGT]$/.test(pam[0])) {
      return "nag";
    }
    return null;
  };

  for (let s = 0; s <= n - (L + P); s++) {
    if (is3Prime) {
      // +1: [spacer: s..s+L][PAM: s+L..s+L+P]
      const pamFwd = seq.slice(s + L, s + L + P);
      const pamClassFwd = classifyPam(pamFwd);
      if (pamClassFwd) {
        const spFwd = seq.slice(s, s + L);
        if (/^[ACGT]+$/.test(spFwd)) {
          const loc = classifySpan(spans, s, s + L);
          sites.push({
            chr: contig.name,
            pos: s,
            strand: 1,
            spacer: spFwd,
            pam: pamFwd,
            pamClass: pamClassFwd,
            regionClass: loc.regionClass,
            gene: loc.gene,
          });
        }
      }

      // -1: [RC(PAM): s..s+P][RC(spacer): s+P..s+P+L]
      const pamRev = reverseComplement(seq.slice(s, s + P), false);
      const pamClassRev = classifyPam(pamRev);
      if (pamClassRev) {
        const spRev = reverseComplement(seq.slice(s + P, s + P + L), false);
        if (/^[ACGT]+$/.test(spRev)) {
          const loc = classifySpan(spans, s + P, s + P + L);
          sites.push({
            chr: contig.name,
            pos: s + P,
            strand: -1,
            spacer: spRev,
            pam: pamRev,
            pamClass: pamClassRev,
            regionClass: loc.regionClass,
            gene: loc.gene,
          });
        }
      }
    } else {
      // 5' PAM (Cas12a): +1 [PAM: s..s+P][spacer: s+P..s+P+L]
      const pamFwd = seq.slice(s, s + P);
      const pamClassFwd = classifyPam(pamFwd);
      if (pamClassFwd) {
        const spFwd = seq.slice(s + P, s + P + L);
        if (/^[ACGT]+$/.test(spFwd)) {
          const loc = classifySpan(spans, s + P, s + P + L);
          sites.push({
            chr: contig.name,
            pos: s + P,
            strand: 1,
            spacer: spFwd,
            pam: pamFwd,
            pamClass: pamClassFwd,
            regionClass: loc.regionClass,
            gene: loc.gene,
          });
        }
      }

      // -1: [RC(spacer): s..s+L][RC(PAM): s+L..s+L+P]
      const pamRev = reverseComplement(seq.slice(s + L, s + L + P), false);
      const pamClassRev = classifyPam(pamRev);
      if (pamClassRev) {
        const spRev = reverseComplement(seq.slice(s, s + L), false);
        if (/^[ACGT]+$/.test(spRev)) {
          const loc = classifySpan(spans, s, s + L);
          sites.push({
            chr: contig.name,
            pos: s,
            strand: -1,
            spacer: spRev,
            pam: pamRev,
            pamClass: pamClassRev,
            regionClass: loc.regionClass,
            gene: loc.gene,
          });
        }
      }
    }
  }

  return sites;
}

function detect1bpBulgeTs(
  guide: string,
  target: string,
  maxMmWithBulge: number,
): { mismatches: number; bulgeType: "dna" | "rna"; bulgePos: number; mmPositions: number[] } | null {
  const L = guide.length;
  let best: {
    mismatches: number;
    bulgeType: "dna" | "rna";
    bulgePos: number;
    mmPositions: number[];
  } | null = null;

  for (let b = 1; b < L - 1; b++) {
    let mm = 0;
    const mmPos: number[] = [];
    for (let i = 0; i < b; i++) {
      if (guide[i] !== target[i + 1]) {
        mm++;
        if (mm > maxMmWithBulge) break;
        mmPos.push(i);
      }
    }
    if (mm <= maxMmWithBulge) {
      for (let i = b + 1; i < L; i++) {
        if (guide[i] !== target[i]) {
          mm++;
          if (mm > maxMmWithBulge) break;
          mmPos.push(i);
        }
      }
    }
    if (mm <= maxMmWithBulge && (!best || mm < best.mismatches)) {
      best = { mismatches: mm, bulgeType: "rna", bulgePos: b, mmPositions: mmPos };
    }
  }

  for (let b = 1; b < L - 1; b++) {
    let mm = 0;
    const mmPos: number[] = [];
    for (let i = 0; i < b; i++) {
      if (guide[i + 1] !== target[i]) {
        mm++;
        if (mm > maxMmWithBulge) break;
        mmPos.push(i + 1);
      }
    }
    if (mm <= maxMmWithBulge) {
      for (let i = b + 1; i < L; i++) {
        if (guide[i] !== target[i]) {
          mm++;
          if (mm > maxMmWithBulge) break;
          mmPos.push(i);
        }
      }
    }
    if (mm <= maxMmWithBulge && (!best || mm < best.mismatches)) {
      best = { mismatches: mm, bulgeType: "dna", bulgePos: b, mmPositions: mmPos };
    }
  }

  return best;
}

function screenSitesWithSeedIndex(
  sites: ContigPamSite[],
  guides: Array<{
    id?: string;
    spacer: string;
    casEnzyme?: CasEnzymeType;
    excludeLocus?: { chromosome: string; position: number; strand: 1 | -1 };
  }>,
  defaultCas: CasEnzymeType,
  genomeId: string,
  source: WholeGenomeOffTargetReport["source"],
  options: FastaScreenOptions,
): WholeGenomeOffTargetReport[] {
  const maxMm = Math.max(0, Math.min(4, options.maxMismatches ?? 4));
  const maxHits = options.maxHits ?? 200;
  const allowBulge = options.allowBulge ?? false;
  const spec = CAS_ENZYMES[defaultCas] ?? CAS_ENZYMES.SpCas9;
  const L = spec.spacerLength;

  // 5 disjoint 4-nt seed partitions cover <=4 mismatches via pigeonhole principle
  const seedOffsets =
    L === 21 ? [1, 5, 9, 13, 17] : [0, 4, 8, 12, 16];
  const tables: Array<Map<string, number[]>> = [
    new Map(),
    new Map(),
    new Map(),
    new Map(),
    new Map(),
  ];

  for (let idx = 0; idx < sites.length; idx++) {
    const sp = sites[idx].spacer;
    if (sp.length !== L) continue;
    for (let p = 0; p < 5; p++) {
      const off = seedOffsets[p];
      const key = sp.slice(off, off + 4);
      const bucket = tables[p].get(key);
      if (bucket) bucket.push(idx);
      else tables[p].set(key, [idx]);
    }
  }

  return guides.map((g) => {
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const cas = g.casEnzyme ?? defaultCas;
    const guideSpacer = g.spacer.trim().toUpperCase().replace(/U/g, "T");

    if (guideSpacer.length !== L) {
      return {
        ...(g.id ? { guideId: g.id } : {}),
        spacer: guideSpacer,
        casEnzyme: cas,
        genomeId,
        source,
        mitSpecificity: 100,
        cfdSpecificity: 100,
        totalOffTargets: 0,
        exonicOffTargets: 0,
        intronicOffTargets: 0,
        intergenicOffTargets: 0,
        hits: [],
        elapsedMs: 0,
      };
    }

    const seen = new Set<number>();
    const candidates: number[] = [];
    for (let p = 0; p < 5; p++) {
      const off = seedOffsets[p];
      const bucket = tables[p].get(guideSpacer.slice(off, off + 4));
      if (bucket) {
        for (let i = 0; i < bucket.length; i++) {
          const idx = bucket[i];
          if (!seen.has(idx)) {
            seen.add(idx);
            candidates.push(idx);
          }
        }
      }
      if (allowBulge) {
        for (const shift of [-1, 1]) {
          const sOff = off + shift;
          if (sOff >= 0 && sOff + 4 <= L) {
            const shiftedBucket = tables[p].get(guideSpacer.slice(sOff, sOff + 4));
            if (shiftedBucket) {
              for (let i = 0; i < shiftedBucket.length; i++) {
                const idx = shiftedBucket[i];
                if (!seen.has(idx)) {
                  seen.add(idx);
                  candidates.push(idx);
                }
              }
            }
          }
        }
      }
    }

    const hits: OffTargetHit[] = [];
    const ex = g.excludeLocus ?? options.excludeLocus;
    let exactCanonicalSeen = 0;

    for (let i = 0; i < candidates.length; i++) {
      const site = sites[candidates[i]];
      if (ex && site.chr === ex.chromosome && site.pos === ex.position && site.strand === ex.strand) {
        continue;
      }

      let mm = 0;
      const mmPositions: number[] = [];
      for (let k = 0; k < L; k++) {
        if (guideSpacer[k] !== site.spacer[k]) {
          mm++;
          mmPositions.push(k);
          if (mm > maxMm && !allowBulge) break;
        }
      }

      let finalMm = mm;
      let finalMmPos = mmPositions;
      let bulgeType: "none" | "dna" | "rna" = "none";
      let bulgePos: number | null = null;

      if (mm > maxMm) {
        if (!allowBulge) continue;
        const bulge = detect1bpBulgeTs(guideSpacer, site.spacer, Math.min(2, maxMm));
        if (!bulge) continue;
        finalMm = bulge.mismatches;
        finalMmPos = bulge.mmPositions;
        bulgeType = bulge.bulgeType;
        bulgePos = bulge.bulgePos;
      }

      if (!ex && finalMm === 0 && bulgeType === "none" && site.pamClass === "canonical") {
        exactCanonicalSeen++;
        if (exactCanonicalSeen === 1) continue;
      }

      const mitScore = computeMitHitScore(finalMmPos, L, site.pamClass, bulgeType);
      const cfdScore = computeCfdHitScore(guideSpacer, site.spacer, site.pam, cas, bulgeType);

      hits.push({
        chromosome: site.chr,
        position: site.pos,
        strand: site.strand,
        spacer: site.spacer,
        pam: site.pam,
        mismatches: finalMm,
        mismatchPositions: finalMmPos,
        bulgeType,
        bulgePosition: bulgePos,
        mitScore,
        cfdScore,
        regionClass: site.regionClass,
        gene: site.gene ?? null,
      });
    }

    const mitSpecificity = computeMitSpecificityScore(hits.map((h) => h.mitScore));
    const cfdSpecificity = computeCfdSpecificityScore(hits.map((h) => h.cfdScore));

    let exonicOffTargets = 0;
    let intronicOffTargets = 0;
    let intergenicOffTargets = 0;
    for (const h of hits) {
      if (h.regionClass === "CDS" || h.regionClass === "EXONIC" || h.regionClass === "UTR") {
        exonicOffTargets++;
      } else if (h.regionClass === "INTRONIC") {
        intronicOffTargets++;
      } else {
        intergenicOffTargets++;
      }
    }

    hits.sort((a, b) => {
      const aEx = a.regionClass === "CDS" || a.regionClass === "EXONIC" ? 1 : 0;
      const bEx = b.regionClass === "CDS" || b.regionClass === "EXONIC" ? 1 : 0;
      if (bEx !== aEx) return bEx - aEx;
      const pDiff = REGION_PRIORITY[b.regionClass] - REGION_PRIORITY[a.regionClass];
      if (pDiff !== 0) return pDiff;
      if (a.mismatches !== b.mismatches) return a.mismatches - b.mismatches;
      if (b.cfdScore !== a.cfdScore) return b.cfdScore - a.cfdScore;
      if (b.mitScore !== a.mitScore) return b.mitScore - a.mitScore;
      return a.chromosome.localeCompare(b.chromosome) || a.position - b.position;
    });

    const elapsedMs =
      Math.round(
        ((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0) *
          100,
      ) / 100;

    return {
      ...(g.id ? { guideId: g.id } : {}),
      spacer: guideSpacer,
      casEnzyme: cas,
      genomeId,
      source,
      mitSpecificity,
      cfdSpecificity,
      totalOffTargets: hits.length,
      exonicOffTargets,
      intronicOffTargets,
      intergenicOffTargets,
      hits: hits.slice(0, maxHits),
      elapsedMs,
    };
  });
}

/**
 * Screen candidate guides against a multi-contig FASTA string (and optional GTF annotation text)
 * with <= 4 mismatches (+ optional 1-bp bulge), MIT/CFD scoring, and Exonic-first sorting.
 */
export function screenOffTargetsInFasta(
  fastaText: string,
  guides: Array<{ id?: string; spacer: string; casEnzyme?: CasEnzymeType }>,
  options: FastaScreenOptions = {},
): WholeGenomeOffTargetReport[] {
  const casEnzyme = options.casEnzyme ?? guides[0]?.casEnzyme ?? "SpCas9";
  const spec = CAS_ENZYMES[casEnzyme] ?? CAS_ENZYMES.SpCas9;
  const includeNag = options.includeNag ?? true;
  const genomeId = options.genomeId ?? "custom_fasta";

  const contigs = parseMultiFastaText(fastaText);
  const gtfSpans = parseGtfSpans(options.gtfText);

  const sites: ContigPamSite[] = [];
  for (const contig of contigs) {
    const spans = gtfSpans.get(contig.name);
    sites.push(...scanContigPamSites(contig, spec, includeNag, spans));
  }

  return screenSitesWithSeedIndex(
    sites,
    guides,
    casEnzyme,
    genomeId,
    "local_fasta",
    options,
  );
}

/**
 * Screen candidate guides locally within an active pStash Construct using its annotated
 * CDS/exon/gene features for EXONIC/INTRONIC/INTERGENIC hit classification.
 */
export function screenConstructOffTargets(
  construct: Construct,
  guides: Array<{
    id?: string;
    spacer: string;
    casEnzyme?: CasEnzymeType;
    start?: number;
    strand?: 1 | -1;
  }>,
  options: FastaScreenOptions = {},
): WholeGenomeOffTargetReport[] {
  const casEnzyme = options.casEnzyme ?? guides[0]?.casEnzyme ?? "SpCas9";
  const spec = CAS_ENZYMES[casEnzyme] ?? CAS_ENZYMES.SpCas9;
  const includeNag = options.includeNag ?? true;

  const spans: AnnotationSpan[] = [];
  for (const feat of construct.features) {
    let regionClass: OffTargetRegionClass | null = null;
    if (feat.type === "CDS" || feat.type === "reporter" || feat.type === "resistance") {
      regionClass = "CDS";
    } else if (feat.type === "exon") {
      regionClass = "EXONIC";
    } else if (feat.type === "intron") {
      regionClass = "INTRONIC";
    } else if (feat.type === "gene") {
      regionClass = "INTRONIC";
    }
    if (!regionClass) continue;
    for (const seg of feat.segments) {
      if (seg.start < seg.end) {
        spans.push({
          start: seg.start,
          end: seg.end,
          regionClass,
          gene: feat.name,
        });
      }
    }
  }
  spans.sort((a, b) => a.start - b.start);

  const seq = construct.sequence.toUpperCase().replace(/U/g, "T");
  const sites = scanContigPamSites(
    { name: construct.name || "construct", sequence: seq },
    spec,
    includeNag,
    spans,
  );

  const enrichedGuides = guides.map((g) => ({
    ...g,
    ...(g.start !== undefined && g.strand !== undefined
      ? {
          excludeLocus: {
            chromosome: construct.name || "construct",
            position: g.start,
            strand: g.strand,
          },
        }
      : {}),
  }));

  return screenSitesWithSeedIndex(
    sites,
    enrichedGuides,
    casEnzyme,
    "local",
    "local_fasta",
    options,
  );
}

// ---------------------------------------------------------------------------
// Unified Whole-Genome Query Client (Tauri IPC -> Genome HTTP API -> FASTA)
// ---------------------------------------------------------------------------

function getGlobalTauriInvoke(): TauriInvokeBridge | null {
  const g = globalThis as unknown as {
    window?: {
      __TAURI__?: { core?: { invoke?: TauriInvokeBridge } };
      __TAURI_INTERNALS__?: { invoke?: TauriInvokeBridge };
    };
  };
  return (
    g.window?.__TAURI__?.core?.invoke ??
    g.window?.__TAURI_INTERNALS__?.invoke ??
    null
  );
}

function normalizeReports(
  rawReports: WholeGenomeOffTargetReport[],
  guides: WholeGenomeQueryRequest["guides"],
  sourceOverride?: WholeGenomeOffTargetReport["source"],
): WholeGenomeOffTargetReport[] {
  return rawReports.map((r, i) => ({
    ...r,
    guideId: r.guideId ?? guides[i]?.id,
    source: sourceOverride ?? r.source,
  }));
}

/**
 * Query whole-genome CRISPR off-targets across available backends:
 * 1. Native Tauri `.pvgenome` index (`crispr_search_offtargets`)
 * 2. Local/Self-hosted Stateless Genome HTTP API (`POST /v1/offtargets`)
 * 3. Pure-TypeScript multi-contig FASTA / construct fallback
 */
export async function queryWholeGenomeOffTargets(
  request: WholeGenomeQueryRequest,
): Promise<WholeGenomeOffTargetReport[]> {
  const casEnzyme =
    request.casEnzyme ?? request.guides[0]?.casEnzyme ?? "SpCas9";
  const maxMismatches = request.maxMismatches ?? 4;
  const includeNag = request.includeNag ?? true;
  const allowBulge = request.allowBulge ?? false;
  const maxHits = request.maxHits ?? 200;

  if (request.genomeId === "local" && request.construct) {
    return screenConstructOffTargets(request.construct, request.guides, {
      casEnzyme,
      maxMismatches,
      includeNag,
      allowBulge,
      maxHits,
    });
  }

  // 1. Custom FASTA provided directly in memory -> instant client-side screening
  if (request.fastaText && request.fastaText.trim().length > 0) {
    return screenOffTargetsInFasta(request.fastaText, request.guides, {
      casEnzyme,
      genomeId: request.genomeId,
      maxMismatches,
      includeNag,
      allowBulge,
      maxHits,
      gtfText: request.gtfText,
    });
  }

  // 2. Native Tauri desktop `.pvgenome` command bridge
  const tauriInvoke =
    request.tauriInvoke !== undefined
      ? request.tauriInvoke
      : getGlobalTauriInvoke();
  if (tauriInvoke && request.genomeId !== "local") {
    try {
      const tauriReports = await tauriInvoke<WholeGenomeOffTargetReport[]>(
        "crispr_search_offtargets",
        {
          request: {
            genomeId: request.genomeId,
            spacers: request.guides.map((g) => g.spacer),
            casEnzyme,
            maxMismatches,
            includeNag,
            allowBulge,
            maxHits,
          },
        },
      );
      if (Array.isArray(tauriReports)) {
        return normalizeReports(tauriReports, request.guides, "tauri");
      }
    } catch {
      // Fall through to HTTP Genome API if Tauri index isn't installed for this genomeId
    }
  }

  // 3. Stateless Genome HTTP API (`@pstash/genome-api`)
  const fetchFn =
    request.fetchImpl ??
    (typeof fetch !== "undefined" ? fetch : undefined);
  if (request.apiBaseUrl && fetchFn && request.genomeId !== "local") {
    const base = request.apiBaseUrl.replace(/\/+$/, "");
    const res = await fetchFn(`${base}/v1/offtargets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        genomeId: request.genomeId,
        guides: request.guides,
        casEnzyme,
        maxMismatches,
        includeNag,
        allowBulge,
        maxHits,
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw new Error(
        `Genome API request failed (${res.status}): ${errText || res.statusText}`,
      );
    }
    const payload = (await res.json()) as {
      reports?: WholeGenomeOffTargetReport[];
    };
    if (!Array.isArray(payload.reports)) {
      throw new Error("Invalid Genome API response: missing reports array");
    }
    return normalizeReports(payload.reports, request.guides, "genome_api");
  }

  // 4. Construct-local fallback if provided
  if (request.construct) {
    return screenConstructOffTargets(request.construct, request.guides, {
      casEnzyme,
      maxMismatches,
      includeNag,
      allowBulge,
      maxHits,
    });
  }

  throw new Error(
    `No off-target backend available for genome "${request.genomeId}". Install a .pvgenome index, configure a Genome API endpoint, or upload a FASTA file.`,
  );
}

/**
 * List installed/available reference genomes from Tauri `.pvgenome` store and/or Genome HTTP API.
 */
export async function listAvailableGenomes(options: {
  tauriInvoke?: TauriInvokeBridge | null;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
} = {}): Promise<GenomeDescriptor[]> {
  const results: GenomeDescriptor[] = [];
  const tauriInvoke =
    options.tauriInvoke !== undefined
      ? options.tauriInvoke
      : getGlobalTauriInvoke();

  if (tauriInvoke) {
    try {
      const list = await tauriInvoke<
        Array<{
          id: string;
          enzyme?: string;
          numChroms?: number;
          numSites?: number;
          path?: string;
        }>
      >("crispr_list_genomes");
      if (Array.isArray(list)) {
        for (const item of list) {
          results.push({
            id: item.id,
            name: item.id,
            enzyme: item.enzyme,
            numChroms: item.numChroms,
            numSites: item.numSites,
            path: item.path,
            source: "tauri",
          });
        }
      }
    } catch {
      // Ignore if Tauri command not available
    }
  }

  const fetchFn =
    options.fetchImpl ?? (typeof fetch !== "undefined" ? fetch : undefined);
  if (options.apiBaseUrl && fetchFn) {
    try {
      const base = options.apiBaseUrl.replace(/\/+$/, "");
      const res = await fetchFn(`${base}/v1/genomes`);
      if (res.ok) {
        const data = (await res.json()) as {
          genomes?: Array<{
            id: string;
            name?: string;
            enzyme?: string;
            numChroms?: number;
            numSites?: number;
            path?: string;
          }>;
        };
        if (Array.isArray(data.genomes)) {
          for (const g of data.genomes) {
            if (!results.some((r) => r.id === g.id)) {
              results.push({
                id: g.id,
                name: g.name ?? g.id,
                enzyme: g.enzyme,
                numChroms: g.numChroms,
                numSites: g.numSites,
                path: g.path,
                source: "genome_api",
              });
            }
          }
        }
      }
    } catch {
      // Genome API server not running
    }
  }

  return results;
}
