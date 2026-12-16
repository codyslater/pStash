/**
 * Viral Vector Packaging QC (`auditViralVector`) for AAV & Lentivirus Constructs.
 *
 * - AAV: detects 5'-ITR and 3'-ITR features or canonical AAV2 ITR motifs, measures exact
 *   ITR-to-ITR payload vs. 4.7 kb hard packaging cap (green <4.5 kb, amber 4.5-4.75 kb, red >4.75 kb),
 *   and flags ITR integrity warnings.
 * - Lentivirus: detects 5'-LTR and 3'-LTR boundaries, checks proviral length against the
 *   9.5 kb titer drop-off cliff, and scans sense-strand internal polyA (`AATAAA`) signals that
 *   prematurely truncate viral RNA during packaging.
 */

import type { Construct, Feature } from "../types/index";
import { reverseComplement } from "../sequence/iupac";

export type ViralVectorKind = "aav" | "lentivirus" | "none";

export interface ViralQcFinding {
  id: string;
  severity: "error" | "warning" | "info";
  title: string;
  message: string;
  range?: { start: number; end: number };
}

export interface ViralVectorQcReport {
  vectorKind: ViralVectorKind;
  payloadLengthBp: number;
  maxRecommendedBp: number;
  utilizationPercent: number;
  status: "pass" | "warning" | "over_limit" | "not_applicable";
  findings: ViralQcFinding[];
}

const AAV2_ITR_CORE = "CTGCGCGCTCGCTCGCTCACTGAGGCCG";

function isBacterialBackboneFeature(f: Feature): boolean {
  if (f.type === "rep_origin" || f.type === "oriT" || f.type === "resistance") return true;
  const label = `${f.name} ${f.notes ?? ""}`;
  return /\b(ampr|kanr|cmr|specr|tetr|bla|neo|ori|cole1|puc|pbr322|f1[\s_-]*ori|m13|rop|bom)\b/i.test(
    label,
  );
}

interface CircularArcChoice {
  payloadBp: number;
  wrapped: boolean;
  start: number;
  end: number;
  innerStart: number;
  innerEnd: number;
}

/**
 * Resolve the true viral cargo arc (including both flanking repeats) between two sorted
 * ITR or LTR features on a linear or circular plasmid.
 * On circular plasmids, detects which arc holds the bacterial backbone (ori/resistance)
 * and selects the OPPOSITE cargo arc instead of blindly taking the shorter arc.
 */
function resolveViralCargoArc(
  construct: Construct,
  first: Feature,
  last: Feature,
  seqLen: number,
  fivePrimePattern: RegExp,
  threePrimePattern: RegExp,
): CircularArcChoice {
  const aStart = first.segments[0]?.start ?? 0;
  const aEnd = first.segments[first.segments.length - 1]?.end ?? aStart;
  const bStart = last.segments[0]?.start ?? 0;
  const bEnd = last.segments[last.segments.length - 1]?.end ?? seqLen;

  const directSpan = Math.max(0, bEnd - aStart);
  if (construct.topology !== "circular") {
    return {
      payloadBp: directSpan,
      wrapped: false,
      start: aStart,
      end: bEnd,
      innerStart: aEnd,
      innerEnd: bStart,
    };
  }

  // Wrap-around arc: from bStart -> seqLen -> 0 -> aEnd (includes both repeats + wrap interior)
  const wrapSpan = Math.max(0, seqLen - bStart + aEnd);

  let backboneInDirect = 0;
  let backboneInWrap = 0;
  for (const f of construct.features) {
    if (f === first || f === last || !isBacterialBackboneFeature(f)) continue;
    const seg = f.segments[0];
    if (!seg) continue;
    const mid =
      seg.start <= seg.end
        ? (seg.start + seg.end) / 2
        : ((seg.start + ((seqLen - seg.start + seg.end) / 2)) % seqLen);
    if (mid >= aEnd && mid < bStart) {
      backboneInDirect++;
    } else if (mid >= bEnd || mid < aStart) {
      backboneInWrap++;
    }
  }

  let useWrap = false;
  if (backboneInWrap > backboneInDirect) {
    useWrap = false; // Backbone is in wrap arc -> cargo is direct arc
  } else if (backboneInDirect > backboneInWrap) {
    useWrap = true; // Backbone is in direct arc -> cargo is wrap arc
  } else {
    // No backbone markers: follow 5' -> 3' repeat orientation if labeled, else default to forward direct arc
    const firstIs3 = threePrimePattern.test(first.name) && !fivePrimePattern.test(first.name);
    const lastIs5 = fivePrimePattern.test(last.name) && !threePrimePattern.test(last.name);
    useWrap = firstIs3 && lastIs5;
  }

  if (useWrap) {
    return {
      payloadBp: wrapSpan,
      wrapped: true,
      start: bStart,
      end: aEnd,
      innerStart: bEnd,
      innerEnd: aStart,
    };
  }
  return {
    payloadBp: directSpan,
    wrapped: false,
    start: aStart,
    end: bEnd,
    innerStart: aEnd,
    innerEnd: bStart,
  };
}

/**
 * Audit a plasmid construct for AAV or Lentivirus viral packaging constraints.
 */
export function auditViralVector(construct: Construct): ViralVectorQcReport {
  if (construct.moleculeType === "protein") {
    return {
      vectorKind: "none",
      payloadLengthBp: 0,
      maxRecommendedBp: 0,
      utilizationPercent: 0,
      status: "not_applicable",
      findings: [],
    };
  }

  const seq = construct.sequence.toUpperCase().replace(/U/g, "T");
  const findings: ViralQcFinding[] = [];

  // 1. Detect AAV ITRs via features or canonical AAV2 ITR core motif
  const itrFeats = construct.features.filter((f) =>
    /\bitr\b|aav.*itr/i.test(f.name) || /\bitr\b/i.test(f.notes ?? ""),
  );
  const itrCoreRc = reverseComplement(AAV2_ITR_CORE);
  const hasItrMotif = seq.includes(AAV2_ITR_CORE) || seq.includes(itrCoreRc);

  if (itrFeats.length >= 2) {
    const sorted = [...itrFeats].sort(
      (a, b) => (a.segments[0]?.start ?? 0) - (b.segments[0]?.start ?? 0),
    );
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const arc = resolveViralCargoArc(
      construct,
      first,
      last,
      seq.length,
      /5['′\s_-]*itr/i,
      /3['′\s_-]*itr/i,
    );
    const payloadBp = arc.payloadBp;
    const maxBp = 4700;
    const util = Math.round((payloadBp / maxBp) * 1000) / 10;

    let status: ViralVectorQcReport["status"] = "pass";
    if (payloadBp > 4750) {
      status = "over_limit";
      findings.push({
        id: "viral-aav-cap",
        severity: "error",
        title: `AAV genome exceeds 4.7 kb hard cap (${(payloadBp / 1000).toFixed(2)} kb)`,
        message: `ITR-to-ITR payload is ${payloadBp.toLocaleString()} bp (${util}% of 4.7 kb limit). Packaging efficiency drops precipitously and truncated genomes accumulate.`,
        range: { start: arc.start, end: Math.min(seq.length, arc.end) },
      });
    } else if (payloadBp > 4500) {
      status = "warning";
      findings.push({
        id: "viral-aav-near",
        severity: "warning",
        title: `AAV payload approaching 4.7 kb limit (${(payloadBp / 1000).toFixed(2)} kb)`,
        message: `ITR-to-ITR payload is ${payloadBp.toLocaleString()} bp (${util}% of 4.7 kb). Consider shortening promoter/WPRE/polyA for higher titer.`,
        range: { start: arc.start, end: Math.min(seq.length, arc.end) },
      });
    } else {
      findings.push({
        id: "viral-aav-ok",
        severity: "info",
        title: `AAV payload within optimal packaging range (${(payloadBp / 1000).toFixed(2)} kb)`,
        message: `ITR-to-ITR genome is ${payloadBp.toLocaleString()} bp (${util}% of 4.7 kb limit).`,
      });
    }

    return {
      vectorKind: "aav",
      payloadLengthBp: payloadBp,
      maxRecommendedBp: maxBp,
      utilizationPercent: util,
      status,
      findings,
    };
  }

  // Guard single-ITR constructs so they never return a bogus ~145 bp "pass"
  if (itrFeats.length === 1 || hasItrMotif) {
    const firstStart = itrFeats[0]?.segments[0]?.start ?? 0;
    const firstEnd = itrFeats[0]?.segments[0]?.end ?? Math.min(seq.length, firstStart + 145);
    findings.push({
      id: "viral-aav-single-itr",
      severity: "warning",
      title: "Only one AAV ITR detected — cannot verify ITR-to-ITR genome length",
      message:
        "Functional AAV packaging requires both a 5′-ITR and 3′-ITR flanking the transgene cassette. Annotate or restore the missing ITR before packaging.",
      range: { start: firstStart, end: firstEnd },
    });
    return {
      vectorKind: "aav",
      payloadLengthBp: 0,
      maxRecommendedBp: 4700,
      utilizationPercent: 0,
      status: "warning",
      findings,
    };
  }

  // 2. Detect Lentivirus LTRs
  const ltrFeats = construct.features.filter(
    (f) => f.type === "LTR" || /\bltr\b/i.test(f.name),
  );
  if (ltrFeats.length >= 2) {
    const sorted = [...ltrFeats].sort(
      (a, b) => (a.segments[0]?.start ?? 0) - (b.segments[0]?.start ?? 0),
    );
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const arc = resolveViralCargoArc(
      construct,
      first,
      last,
      seq.length,
      /5['′\s_-]*ltr/i,
      /3['′\s_-]*ltr/i,
    );
    const payloadBp = arc.payloadBp;
    const maxBp = 9500;
    const util = Math.round((payloadBp / maxBp) * 1000) / 10;

    let status: ViralVectorQcReport["status"] = "pass";
    if (payloadBp > 9500) {
      status = "over_limit";
      findings.push({
        id: "viral-lenti-cap",
        severity: "error",
        title: `Lentiviral provirus exceeds 9.5 kb titer cliff (${(payloadBp / 1000).toFixed(2)} kb)`,
        message: `5′-LTR to 3′-LTR span is ${payloadBp.toLocaleString()} bp (${util}%). Expect severe viral titer reduction (>10×).`,
        range: { start: arc.start, end: arc.end },
      });
    } else if (payloadBp > 8000) {
      status = "warning";
      findings.push({
        id: "viral-lenti-near",
        severity: "warning",
        title: `Large lentiviral payload (${(payloadBp / 1000).toFixed(2)} kb)`,
        message: `5′-LTR to 3′-LTR span is ${payloadBp.toLocaleString()} bp; titers decline smoothly above 8 kb.`,
        range: { start: arc.start, end: arc.end },
      });
    }

    // Extract internal proviral sequence (excluding 50 bp margins adjacent to LTRs), circular-wrap aware
    let innerSlice = "";
    let mapOffsetToConstruct: (offset: number) => number = (o) => o;
    if (arc.wrapped) {
      const rawInner = seq.slice(arc.innerStart) + seq.slice(0, arc.innerEnd);
      if (rawInner.length > 100) {
        innerSlice = rawInner.slice(50, rawInner.length - 50);
        mapOffsetToConstruct = (o) => (arc.innerStart + 50 + o) % seq.length;
      }
    } else {
      const innerStart = arc.innerStart + 50;
      const innerEnd = Math.max(innerStart, arc.innerEnd - 50);
      if (innerEnd > innerStart) {
        innerSlice = seq.slice(innerStart, innerEnd);
        mapOffsetToConstruct = (o) => innerStart + o;
      }
    }

    // Scan internal sense-strand canonical polyA signals (AATAAA & ATTAAA) on +1 or -1 proviral strand
    const proviralStrand: 1 | -1 =
      first.strand === -1 && last.strand === -1 ? -1 : 1;
    if (innerSlice.length >= 6) {
      const patterns: Array<{ hexamer: string; label: string }> =
        proviralStrand === 1
          ? [
              { hexamer: "AATAAA", label: "AATAAA" },
              { hexamer: "ATTAAA", label: "ATTAAA" },
            ]
          : [
              { hexamer: "TTTATT", label: "AATAAA (-1 strand)" },
              { hexamer: "TTTAAT", label: "ATTAAA (-1 strand)" },
            ];

      for (const { hexamer, label } of patterns) {
        const polyIdx = innerSlice.indexOf(hexamer);
        if (polyIdx !== -1) {
          if (status === "pass") status = "warning";
          const absPos = mapOffsetToConstruct(polyIdx);
          findings.push({
            id: `viral-lenti-polya-${absPos}`,
            severity: "warning",
            title: `Internal sense-strand polyA (${label}) at bp ${absPos + 1}`,
            message:
              "Internal AATAAA/ATTAAA signal between 5′-LTR and 3′-LTR prematurely terminates viral genomic RNA transcription, drastically lowering lentiviral titer.",
            range: { start: absPos, end: Math.min(seq.length, absPos + 6) },
          });
          break;
        }
      }
    }

    return {
      vectorKind: "lentivirus",
      payloadLengthBp: payloadBp,
      maxRecommendedBp: maxBp,
      utilizationPercent: util,
      status,
      findings,
    };
  }

  return {
    vectorKind: "none",
    payloadLengthBp: 0,
    maxRecommendedBp: 0,
    utilizationPercent: 0,
    status: "not_applicable",
    findings: [],
  };
}
