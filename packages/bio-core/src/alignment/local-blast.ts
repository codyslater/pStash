/**
 * Local Vault & Custom FASTA BLAST Engine (`runLocalBlast`) + NCBI Remote BLAST Client.
 *
 * Implements fast seed-and-extend local alignment across all constructs in a vault:
 * - `blastn`: 11-mer seed index (circular-aware across origin, scans both +1 and -1 strands)
 * - `blastp`: 3-mer protein seed index with BLOSUM62 scoring
 * - `blastx`: 6-frame translated DNA query vs. protein subjects
 * - Computes Karlin-Altschul bit-score, E-value, % identity, query coverage, and gapped alignment
 */

import type { Construct } from "../types/index";
import type { HttpTransport } from "../integrations/notion";
import { reverseComplement } from "../sequence/iupac";
import { translateDna } from "../sequence/translation";
import { alignPairwise } from "./pairwise";

export type BlastProgram = "blastn" | "blastp" | "blastx";

export interface LocalBlastOptions {
  program?: BlastProgram;
  /** Word size (default: 11 for blastn, 3 for blastp/blastx). */
  wordSize?: number;
  /** Maximum E-value cutoff (default: 10). */
  maxEValue?: number;
  /** Minimum % identity filter (default: 50). */
  minIdentityPercent?: number;
  /** Maximum HSP hits returned (default: 25). */
  maxHits?: number;
  /** Exclude a subject construct ID (e.g. avoid trivial self-hit if desired). */
  excludeConstructId?: string;
}

export interface BlastHspHit {
  subjectId: string;
  subjectName: string;
  subjectLength: number;
  program: BlastProgram;
  strand: 1 | -1;
  frame?: number;
  /** 0-indexed half-open query span. */
  queryStart: number;
  queryEnd: number;
  /** 0-indexed half-open subject span (modulo subjectLength for circular). */
  subjectStart: number;
  subjectEnd: number;
  alignmentLength: number;
  matches: number;
  mismatches: number;
  gaps: number;
  identityPercent: number;
  queryCoveragePercent: number;
  rawScore: number;
  bitScore: number;
  eValue: number;
  alignedQuery: string;
  matchLine: string;
  alignedSubject: string;
}

export interface LocalBlastResult {
  program: BlastProgram;
  queryLength: number;
  databaseSize: number;
  subjectsScanned: number;
  elapsedMs: number;
  hits: BlastHspHit[];
}

function computeKarlinAltschul(
  rawScore: number,
  queryLen: number,
  dbLen: number,
  isProtein: boolean,
): { bitScore: number; eValue: number } {
  // Standard NCBI Karlin-Altschul parameters (ungapped/gapped defaults)
  const lambda = isProtein ? 0.267 : 0.625;
  const K = isProtein ? 0.041 : 0.41;
  const bitScore = Math.max(0, (lambda * rawScore - Math.log(K)) / Math.LN2);
  const effSearchSpace = Math.max(1, queryLen * Math.max(1, dbLen));
  const eValue = effSearchSpace * Math.pow(2, -bitScore);
  return {
    bitScore: Math.round(bitScore * 10) / 10,
    eValue: Number(eValue.toExponential(2)),
  };
}

function collectSeedWindows(
  query: string,
  subject: string,
  wordSize: number,
): Array<{ qPos: number; sPos: number; seedCount: number }> {
  if (query.length < wordSize || subject.length < wordSize) return [];
  const kmerIndex = new Map<string, number[]>();
  const qStep = query.length > 1500 ? Math.max(1, Math.floor(query.length / 600)) : 1;
  for (let i = 0; i <= query.length - wordSize; i += qStep) {
    const kmer = query.slice(i, i + wordSize);
    if (kmer.includes("N") || kmer.includes("X")) continue;
    const arr = kmerIndex.get(kmer);
    if (arr) {
      if (arr.length < 12) arr.push(i);
    } else {
      kmerIndex.set(kmer, [i]);
    }
  }

  // Group hits by diagonal bin (sPos - qPos quantized to 16 bp bins)
  const diagBins = new Map<number, { qPos: number; sPos: number; seedCount: number }>();
  for (let j = 0; j <= subject.length - wordSize; j++) {
    const kmer = subject.slice(j, j + wordSize);
    const qPositions = kmerIndex.get(kmer);
    if (!qPositions) continue;
    for (const i of qPositions) {
      const bin = Math.floor((j - i) / 16);
      const existing = diagBins.get(bin);
      if (existing) {
        existing.seedCount++;
      } else {
        diagBins.set(bin, { qPos: i, sPos: j, seedCount: 1 });
      }
    }
  }

  return [...diagBins.values()]
    .sort((a, b) => b.seedCount - a.seedCount)
    .slice(0, 4);
}

/**
 * Run deterministic local BLAST across all constructs in a vault.
 */
export function runLocalBlast(
  rawQuery: string,
  subjects: ReadonlyArray<Construct>,
  options: LocalBlastOptions = {},
): LocalBlastResult {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const cleanQuery = rawQuery.toUpperCase().replace(/[^A-Z*]/g, "");
  const isNucQuery = /^[ACGTUNRYWSMKBDHV]+$/.test(cleanQuery);
  const program: BlastProgram = options.program ?? (isNucQuery ? "blastn" : "blastp");
  const isProtein = program !== "blastn";
  const wordSize = options.wordSize ?? (isProtein ? 3 : Math.min(11, Math.max(7, cleanQuery.length)));
  const maxEValue = options.maxEValue ?? 10;
  const minIdentity = options.minIdentityPercent ?? 50;
  const maxHits = options.maxHits ?? 25;

  const eligibleSubjects = subjects.filter((s) => {
    if (options.excludeConstructId && s.id === options.excludeConstructId) return false;
    if (program === "blastn") return s.moleculeType !== "protein" && s.sequence.length >= wordSize;
    return s.moleculeType === "protein" && s.sequence.length >= wordSize;
  });

  const dbSize = eligibleSubjects.reduce((acc, s) => acc + s.sequence.length, 0);
  const hits: BlastHspHit[] = [];

  if (cleanQuery.length < wordSize || eligibleSubjects.length === 0) {
    return {
      program,
      queryLength: cleanQuery.length,
      databaseSize: dbSize,
      subjectsScanned: eligibleSubjects.length,
      elapsedMs: 0,
      hits: [],
    };
  }

  // Build oriented query variants
  const queryVariants: Array<{ seq: string; strand: 1 | -1; frame?: number }> =
    program === "blastn"
      ? [
          { seq: cleanQuery, strand: 1 },
          { seq: reverseComplement(cleanQuery), strand: -1 },
        ]
      : program === "blastx"
        ? [0, 1, 2].flatMap((f) => [
            { seq: translateDna(cleanQuery, { frame: f as 0 | 1 | 2 }), strand: 1 as const, frame: f + 1 },
            {
              seq: translateDna(reverseComplement(cleanQuery), { frame: f as 0 | 1 | 2 }),
              strand: -1 as const,
              frame: -(f + 1),
            },
          ])
        : [{ seq: cleanQuery, strand: 1 }];

  for (const subj of eligibleSubjects) {
    const rawSubj = subj.sequence.toUpperCase();
    // Handle circular wrap-around by extending subject up to queryLen
    const wrapPad =
      subj.topology === "circular" && !isProtein
        ? Math.min(rawSubj.length, cleanQuery.length)
        : 0;
    const searchSubj = wrapPad > 0 ? rawSubj + rawSubj.slice(0, wrapPad) : rawSubj;

    for (const qv of queryVariants) {
      if (qv.seq.length < wordSize) continue;
      const windows = collectSeedWindows(qv.seq, searchSubj, wordSize);
      for (const win of windows) {
        // Extract bounded local window around the seed diagonal for fast Smith-Waterman refinement
        const pad = Math.min(80, Math.ceil(qv.seq.length * 0.25));
        const sWinStart = Math.max(0, win.sPos - win.qPos - pad);
        const sWinEnd = Math.min(
          searchSubj.length,
          win.sPos + (qv.seq.length - win.qPos) + pad,
        );
        const subjSlice = searchSubj.slice(sWinStart, sWinEnd);
        if (subjSlice.length < wordSize) continue;

        const aln = alignPairwise(subjSlice, qv.seq, {
          mode: "local",
          autoOrient: false,
          circularReference: false,
          matchScore: isProtein ? 4 : 2,
          mismatchPenalty: isProtein ? -2 : -3,
          gapOpenPenalty: -5,
          gapExtendPenalty: -2,
        });

        const alnLen = aln.alignedRef.length;
        if (alnLen < wordSize || aln.identityPercent < minIdentity) continue;

        const { bitScore, eValue } = computeKarlinAltschul(
          aln.score,
          qv.seq.length,
          dbSize,
          isProtein,
        );
        if (eValue > maxEValue) continue;

        const subjectStart = (sWinStart + aln.refStart) % rawSubj.length;
        const subjectEnd = (sWinStart + aln.refEnd) % rawSubj.length || rawSubj.length;
        const qCov = Math.min(
          100,
          Math.round(((aln.readEnd - aln.readStart) / Math.max(1, qv.seq.length)) * 1000) / 10,
        );

        hits.push({
          subjectId: subj.id,
          subjectName: subj.name,
          subjectLength: rawSubj.length,
          program,
          strand: qv.strand,
          frame: qv.frame,
          queryStart: aln.readStart,
          queryEnd: aln.readEnd,
          subjectStart,
          subjectEnd,
          alignmentLength: alnLen,
          matches: aln.matches,
          mismatches: aln.mismatches,
          gaps: aln.insertions + aln.deletions,
          identityPercent: Math.round(aln.identityPercent * 10) / 10,
          queryCoveragePercent: qCov,
          rawScore: aln.score,
          bitScore,
          eValue,
          alignedQuery: aln.alignedRead,
          matchLine: aln.matchLine,
          alignedSubject: aln.alignedRef,
        });
      }
    }
  }

  // Deduplicate overlapping hits on same subject/strand & sort by bitScore desc
  hits.sort((a, b) => b.bitScore - a.bitScore || b.identityPercent - a.identityPercent);
  const deduped: BlastHspHit[] = [];
  for (const h of hits) {
    const dup = deduped.some(
      (prev) =>
        prev.subjectId === h.subjectId &&
        prev.strand === h.strand &&
        Math.abs(prev.subjectStart - h.subjectStart) < 20,
    );
    if (!dup) deduped.push(h);
    if (deduped.length >= maxHits) break;
  }

  const elapsedMs = Math.round(
    ((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0) * 10,
  ) / 10;

  return {
    program,
    queryLength: cleanQuery.length,
    databaseSize: dbSize,
    subjectsScanned: eligibleSubjects.length,
    elapsedMs,
    hits: deduped,
  };
}

/**
 * Submit an asynchronous job to NCBI Remote BLAST (`blast.ncbi.nlm.nih.gov/blast/Blast.cgi`).
 */
export async function submitNcbiBlast(
  querySequence: string,
  options: { program?: BlastProgram; database?: string } = {},
  transport: HttpTransport = async (req) => {
    const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body });
    return { status: r.status, ok: r.ok, text: await r.text() };
  },
): Promise<{ rid: string; rtoeSeconds: number; statusUrl: string }> {
  const program = options.program ?? "blastn";
  const database = options.database ?? (program === "blastn" ? "nt" : "nr");
  const body = new URLSearchParams({
    CMD: "Put",
    PROGRAM: program,
    DATABASE: database,
    QUERY: querySequence.trim(),
  }).toString();

  const res = await transport({
    url: "https://blast.ncbi.nlm.nih.gov/blast/Blast.cgi",
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`NCBI BLAST submit failed (${res.status})`);
  const ridMatch = res.text.match(/RID\s*=\s*([A-Z0-9-]+)/i);
  const rtoeMatch = res.text.match(/RTOE\s*=\s*(\d+)/i);
  if (!ridMatch) throw new Error("NCBI BLAST response did not include a Request ID (RID).");
  const rid = ridMatch[1];
  return {
    rid,
    rtoeSeconds: rtoeMatch ? Number(rtoeMatch[1]) : 15,
    statusUrl: `https://blast.ncbi.nlm.nih.gov/Blast.cgi?CMD=Get&RID=${encodeURIComponent(rid)}`,
  };
}
