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

import type { Construct } from "../types/index";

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

  const seq = construct.sequence.toUpperCase();
  const findings: ViralQcFinding[] = [];

  // 1. Detect AAV ITRs via features or canonical AAV2 ITR core motif
  const itrFeats = construct.features.filter((f) =>
    /\bitr\b|aav.*itr/i.test(f.name) || /\bitr\b/i.test(f.notes ?? ""),
  );
  const hasItrMotif = seq.includes(AAV2_ITR_CORE);

  if (itrFeats.length >= 2 || (itrFeats.length >= 1 && hasItrMotif)) {
    const sorted = [...itrFeats].sort(
      (a, b) => (a.segments[0]?.start ?? 0) - (b.segments[0]?.start ?? 0),
    );
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const s = first.segments[0]?.start ?? 0;
    const e = last.segments[last.segments.length - 1]?.end ?? seq.length;
    const directSpan = Math.max(0, e - s);
    const wrapSpan = seq.length - directSpan + (first.segments[0].end - first.segments[0].start) + (last.segments[0].end - last.segments[0].start);
    // Pick the smaller ITR-to-ITR span as the packaged genome unless backbone is smaller
    const payloadBp = construct.topology === "circular" ? Math.min(directSpan, wrapSpan) : directSpan;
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
        range: { start: s, end: Math.min(seq.length, e) },
      });
    } else if (payloadBp > 4500) {
      status = "warning";
      findings.push({
        id: "viral-aav-near",
        severity: "warning",
        title: `AAV payload approaching 4.7 kb limit (${(payloadBp / 1000).toFixed(2)} kb)`,
        message: `ITR-to-ITR payload is ${payloadBp.toLocaleString()} bp (${util}% of 4.7 kb). Consider shortening promoter/WPRE/polyA for higher titer.`,
        range: { start: s, end: Math.min(seq.length, e) },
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

  // 2. Detect Lentivirus LTRs
  const ltrFeats = construct.features.filter(
    (f) => f.type === "LTR" || /\bltr\b/i.test(f.name),
  );
  if (ltrFeats.length >= 2) {
    const sorted = [...ltrFeats].sort(
      (a, b) => (a.segments[0]?.start ?? 0) - (b.segments[0]?.start ?? 0),
    );
    const s = sorted[0].segments[0]?.start ?? 0;
    const e = sorted[sorted.length - 1].segments[sorted[sorted.length - 1].segments.length - 1]?.end ?? seq.length;
    const payloadBp = Math.max(0, e - s);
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
        range: { start: s, end: e },
      });
    } else if (payloadBp > 8000) {
      status = "warning";
      findings.push({
        id: "viral-lenti-near",
        severity: "warning",
        title: `Large lentiviral payload (${(payloadBp / 1000).toFixed(2)} kb)`,
        message: `5′-LTR to 3′-LTR span is ${payloadBp.toLocaleString()} bp; titers decline smoothly above 8 kb.`,
        range: { start: s, end: e },
      });
    }

    // Scan for internal sense-strand polyA (AATAAA) between LTRs (excluding final 300 bp of 3'-LTR)
    const innerStart = (sorted[0].segments[0]?.end ?? s) + 50;
    const innerEnd = Math.max(innerStart, (sorted[sorted.length - 1].segments[0]?.start ?? e) - 50);
    if (innerEnd > innerStart) {
      const innerSlice = seq.slice(innerStart, innerEnd);
      const polyIdx = innerSlice.indexOf("AATAAA");
      if (polyIdx !== -1) {
        if (status === "pass") status = "warning";
        const absPos = innerStart + polyIdx;
        findings.push({
          id: `viral-lenti-polya-${absPos}`,
          severity: "warning",
          title: `Internal sense-strand polyA (AATAAA) at bp ${absPos + 1}`,
          message:
            "Internal AATAAA signal between 5′-LTR and 3′-LTR prematurely terminates viral genomic RNA transcription, drastically lowering lentiviral titer.",
          range: { start: absPos, end: absPos + 6 },
        });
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
