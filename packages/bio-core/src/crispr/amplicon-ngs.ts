/**
 * Amplicon NGS CRISPR Editing Quantifier (CRISPResso2-style, pure TypeScript).
 *
 * Streams `.fastq` (or FASTA) amplicon reads against a reference amplicon, guide spacer,
 * and optional HDR template to quantify:
 * - % Unmodified (WT), % NHEJ (Substitutions / Insertions / Deletions), % HDR
 * - Per-position base-editing frequency table (A/C/G/T % across the 20-nt spacer window)
 * - Ranked top alleles for publication figures & ELN export
 */

import { alignPairwise } from "../alignment/pairwise";
import { parseFastq } from "../parsers/fastq";
import { reverseComplement } from "../sequence/iupac";

export interface AmpliconNgsOptions {
  referenceAmplicon: string;
  guideSpacer: string;
  hdrAmplicon?: string;
  /** Quantification window half-width around cut site (default: 10 bp). */
  quantWindowRadius?: number;
  maxReads?: number;
}

export interface SpacerPositionBaseFreq {
  position1Based: number;
  refBase: string;
  A: number;
  C: number;
  G: number;
  T: number;
  del: number;
}

export interface TopAlleleEntry {
  sequence: string;
  classification: "unmodified" | "hdr" | "nhej_sub" | "nhej_indel";
  readCount: number;
  percent: number;
}

export interface AmpliconNgsResult {
  totalReads: number;
  alignedReads: number;
  unmodifiedPct: number;
  nhejPct: number;
  hdrPct: number;
  frameshiftPct: number;
  cutSiteIndex: number;
  spacerBaseFrequencies: SpacerPositionBaseFreq[];
  topAlleles: TopAlleleEntry[];
}

/**
 * Quantify CRISPR editing outcomes from FASTQ text or pre-parsed read strings.
 */
export function quantifyAmpliconNgs(
  fastqTextOrReads: string | ReadonlyArray<string>,
  options: AmpliconNgsOptions,
): AmpliconNgsResult {
  const ref = options.referenceAmplicon.toUpperCase().replace(/[^ACGT]/g, "");
  const spacer = options.guideSpacer.toUpperCase().replace(/U/g, "T").replace(/[^ACGT]/g, "");
  const hdr = options.hdrAmplicon?.toUpperCase().replace(/[^ACGT]/g, "");
  const radius = options.quantWindowRadius ?? 10;
  const maxReads = options.maxReads ?? 2000;

  let reads: string[];
  if (typeof fastqTextOrReads === "string") {
    const trimmed = fastqTextOrReads.trim();
    if (trimmed.startsWith("@")) {
      reads = parseFastq(trimmed)
        .slice(0, maxReads)
        .map((r) => r.sequence.toUpperCase());
    } else {
      reads = trimmed
        .split(/\r?\n/)
        .map((l) => l.trim().toUpperCase())
        .filter((l) => l.length >= 20 && !l.startsWith(">"))
        .slice(0, maxReads);
    }
  } else {
    reads = fastqTextOrReads.slice(0, maxReads).map((r) => r.toUpperCase());
  }

  let spacerStart = ref.indexOf(spacer);
  let spacerStrand: 1 | -1 = 1;
  if (spacerStart === -1) {
    spacerStart = ref.indexOf(reverseComplement(spacer));
    spacerStrand = -1;
  }
  const cutSiteIndex =
    spacerStart !== -1
      ? spacerStrand === 1
        ? spacerStart + Math.max(1, spacer.length - 3)
        : spacerStart + 3
      : Math.floor(ref.length / 2);

  const winStart = Math.max(0, cutSiteIndex - radius);
  const winEnd = Math.min(ref.length, cutSiteIndex + radius);
  const refWindow = ref.slice(winStart, winEnd);
  const hdrWindow = hdr && hdr.length >= winEnd ? hdr.slice(winStart, winEnd) : null;

  // Base-editing counts across spacer positions
  const posCounts = Array.from({ length: spacer.length }, () => ({
    A: 0,
    C: 0,
    G: 0,
    T: 0,
    del: 0,
    total: 0,
  }));

  let aligned = 0;
  let unmodified = 0;
  let hdrCount = 0;
  let nhejCount = 0;
  let frameshiftCount = 0;
  const alleleCounts = new Map<string, { count: number; cls: TopAlleleEntry["classification"] }>();

  for (const read of reads) {
    if (read.length < 20) continue;
    const aln = alignPairwise(ref, read, {
      mode: "semi_global",
      autoOrient: true,
      circularReference: false,
      bandWidth: 40,
    });
    if (aln.identityPercent < 65) continue;
    aligned++;

    // Extract aligned read slice overlapping quantification window & spacer positions
    let refCursor = aln.refStart;
    let winReadChars = "";
    let insInWin = 0;
    let delInWin = 0;
    let subInWin = 0;

    for (let k = 0; k < aln.alignedRef.length; k++) {
      const rCh = aln.alignedRef[k];
      const qCh = aln.alignedRead[k];

      if (rCh !== "-") {
        // Record spacer base-editing frequency
        if (spacerStart !== -1 && refCursor >= spacerStart && refCursor < spacerStart + spacer.length) {
          const spIdx =
            spacerStrand === 1
              ? refCursor - spacerStart
              : spacer.length - 1 - (refCursor - spacerStart);
          const mappedBase =
            qCh === "-"
              ? "-"
              : spacerStrand === 1
                ? qCh
                : reverseComplement(qCh);
          const bucket = posCounts[spIdx];
          if (bucket) {
            bucket.total++;
            if (mappedBase === "A") bucket.A++;
            else if (mappedBase === "C") bucket.C++;
            else if (mappedBase === "G") bucket.G++;
            else if (mappedBase === "T") bucket.T++;
            else bucket.del++;
          }
        }

        if (refCursor >= winStart && refCursor < winEnd) {
          winReadChars += qCh;
          if (qCh === "-") delInWin++;
          else if (qCh !== rCh) subInWin++;
        }
        refCursor++;
      } else if (refCursor >= winStart && refCursor <= winEnd) {
        winReadChars += qCh;
        insInWin++;
      }
    }

    const cleanAllele = winReadChars.replace(/-/g, "");
    let cls: TopAlleleEntry["classification"];
    if (hdrWindow && cleanAllele === hdrWindow && hdrWindow !== refWindow) {
      cls = "hdr";
      hdrCount++;
    } else if (insInWin === 0 && delInWin === 0 && subInWin === 0) {
      cls = "unmodified";
      unmodified++;
    } else if (insInWin > 0 || delInWin > 0) {
      cls = "nhej_indel";
      nhejCount++;
      if (Math.abs(insInWin - delInWin) % 3 !== 0) frameshiftCount++;
    } else {
      cls = "nhej_sub";
      nhejCount++;
    }

    const prev = alleleCounts.get(winReadChars);
    if (prev) prev.count++;
    else alleleCounts.set(winReadChars, { count: 1, cls });
  }

  const denom = Math.max(1, aligned);
  const pct = (c: number) => Math.round((c / denom) * 1000) / 10;

  const spacerBaseFrequencies: SpacerPositionBaseFreq[] = posCounts.map((b, i) => {
    const t = Math.max(1, b.total);
    return {
      position1Based: i + 1,
      refBase: spacer[i] ?? "N",
      A: Math.round((b.A / t) * 1000) / 10,
      C: Math.round((b.C / t) * 1000) / 10,
      G: Math.round((b.G / t) * 1000) / 10,
      T: Math.round((b.T / t) * 1000) / 10,
      del: Math.round((b.del / t) * 1000) / 10,
    };
  });

  const topAlleles: TopAlleleEntry[] = [...alleleCounts.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 15)
    .map(([sequence, info]) => ({
      sequence,
      classification: info.cls,
      readCount: info.count,
      percent: pct(info.count),
    }));

  return {
    totalReads: reads.length,
    alignedReads: aligned,
    unmodifiedPct: pct(unmodified),
    nhejPct: pct(nhejCount),
    hdrPct: pct(hdrCount),
    frameshiftPct: pct(frameshiftCount),
    cutSiteIndex,
    spacerBaseFrequencies,
    topAlleles,
  };
}
