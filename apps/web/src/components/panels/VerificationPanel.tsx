import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileUp,
  Link2,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  alignPairwise,
  detectMixedPeaks,
  parseFasta,
  parseFastq,
  parseTrace,
  reverseComplement,
  verifySangerTraces,
  verifyWholePlasmid,
  type Ab1TraceData,
  type AlignmentResult,
  type AlignmentVariant,
  type BaseChannel,
  type Construct,
  type MixedPeakSummary,
  type NanoporeReadInput,
  type SangerVerificationReport,
  type WholePlasmidVerificationReport,
} from "@crackgene/bio-core";
import {
  ChromatogramCanvas,
  type ChromatogramCanvasHandle,
} from "../../canvas";
import type { InspectorPanelProps } from "./types";
import { getFeatureSpan, getPanelPalette } from "./panelTheme";

type ActiveReport =
  | { kind: "sanger"; report: SangerVerificationReport }
  | { kind: "whole_plasmid"; report: WholePlasmidVerificationReport };

const CHANNELS: BaseChannel[] = ["A", "C", "G", "T"];

/**
 * Synthesize a realistic 4-dye ABIF chromatogram trace directly from the active construct
 * with a targeted missense mutation (eGFP Y66H TAC->CAC when eGFP/GFP is present, or
 * first Tyr codon in a CDS, or a single substitution) so users can test Sanger verification
 * and ChromatogramCanvas immediately.
 */
function buildDemoSangerTrace(construct: Construct): Ab1TraceData {
  const seq = construct.sequence.toUpperCase().replace(/[^ACGT]/g, "A");
  const len = seq.length;

  // Prefer exact eGFP / GFP feature for authentic Y66H chromophore mutation (T65-Y66-G67: ACCTACGGC -> ACCCACGGC)
  const gfpFeature =
    construct.features.find(
      (f) =>
        (f.type === "reporter" || f.type === "CDS") &&
        /^e?gfp$/i.test(f.name.trim()) &&
        f.strand === 1
    ) ??
    construct.features.find(
      (f) =>
        (f.type === "reporter" || f.type === "CDS") &&
        /gfp/i.test(f.name) &&
        f.strand === 1
    );
  const anyForwardCds = construct.features.find(
    (f) => (f.type === "CDS" || f.type === "reporter") && f.strand === 1
  );
  const targetFeature = gfpFeature ?? anyForwardCds;

  let mutPos = Math.min(Math.max(0, Math.floor(len / 3)), Math.max(0, len - 1));
  let mutBase: BaseChannel = seq[mutPos] === "C" ? "T" : "C";
  let windowStart = Math.max(0, mutPos - 180);

  if (targetFeature) {
    const span = getFeatureSpan(targetFeature, len);
    const cdsSeq = seq.slice(span.start, span.end);
    // Prefer exact GFP chromophore residue 66 (0-indexed codon 65 = offset 195: CTG ACC TAC GGC)
    // before falling back to motif search (since eGFP also contains ACC TAC GGC at Tyr40)
    const canonicalY66Offset = 65 * 3;
    const chromophoreMotifIdx = cdsSeq.indexOf("CTGACCTACGGC");
    const y66Offset =
      canonicalY66Offset + 3 <= cdsSeq.length &&
      (cdsSeq.slice(canonicalY66Offset, canonicalY66Offset + 3) === "TAC" ||
        cdsSeq.slice(canonicalY66Offset, canonicalY66Offset + 3) === "TAT")
        ? canonicalY66Offset
        : chromophoreMotifIdx >= 0 && chromophoreMotifIdx % 3 === 0
          ? chromophoreMotifIdx + 6
          : canonicalY66Offset;
    if (
      y66Offset + 3 <= cdsSeq.length &&
      (cdsSeq.slice(y66Offset, y66Offset + 3) === "TAC" ||
        cdsSeq.slice(y66Offset, y66Offset + 3) === "TAT")
    ) {
      mutPos = span.start + y66Offset;
      mutBase = "C";
      windowStart = Math.max(0, mutPos - 150);
    } else {
      // Search for any Tyr codon (TAC/TAT) inside the CDS for a clean Y->H missense demo
      let foundOffset = -1;
      for (let i = 9; i + 3 <= Math.min(cdsSeq.length, 450); i += 3) {
        const codon = cdsSeq.slice(i, i + 3);
        if (codon === "TAC" || codon === "TAT") {
          foundOffset = i;
          break;
        }
      }
      if (foundOffset >= 0) {
        mutPos = span.start + foundOffset;
        mutBase = "C";
        windowStart = Math.max(0, mutPos - 140);
      } else {
        mutPos = span.start + Math.min(30, Math.max(3, cdsSeq.length - 4));
        mutBase = seq[mutPos] === "A" ? "G" : "A";
        windowStart = Math.max(0, mutPos - 120);
      }
    }
  }

  const coreLen = Math.min(520, len);
  const effectiveStart = Math.max(0, Math.min(len - coreLen, windowStart));
  const rawCore = seq.slice(effectiveStart, effectiveStart + coreLen).split("");
  const localMutIdx = mutPos - effectiveStart;
  if (localMutIdx >= 0 && localMutIdx < rawCore.length) {
    rawCore[localMutIdx] = mutBase;
  }

  // Add realistic low-quality 5' primer bleed (18 bp) and 3' decay (16 bp) for Mott trimming
  const leadJunk = "ATGCNTAGCTAGCTGATC";
  const tailJunk = "GCTAGCNATGCGATCG";
  const fullSeq = leadJunk + rawCore.join("") + tailJunk;
  const nBases = fullSeq.length;

  const qualities: number[] = [];
  const peakLocations: number[] = [];
  const spacing = 12;
  const totalSamples = nBases * spacing + 24;
  const traces: Record<BaseChannel, number[]> = {
    A: new Array<number>(totalSamples).fill(18),
    C: new Array<number>(totalSamples).fill(18),
    G: new Array<number>(totalSamples).fill(18),
    T: new Array<number>(totalSamples).fill(18),
  };

  for (let i = 0; i < nBases; i++) {
    const center = 12 + i * spacing;
    peakLocations.push(center);

    const isLead = i < leadJunk.length;
    const isTail = i >= nBases - tailJunk.length;
    const q = isLead || isTail ? 6 + (i % 5) : 44 + ((i * 7) % 12);
    qualities.push(q);

    const base = (fullSeq[i] as BaseChannel) in traces ? (fullSeq[i] as BaseChannel) : "A";
    const amp = isLead || isTail ? 420 : 1480 + ((i * 83) % 340);
    const sigma = isLead || isTail ? 3.4 : 2.35;

    for (let s = Math.max(0, center - 10); s <= Math.min(totalSamples - 1, center + 10); s++) {
      const dx = s - center;
      const g = Math.exp(-(dx * dx) / (2 * sigma * sigma));
      traces[base][s] = Math.round(traces[base][s] + amp * g);
      // Small realistic baseline noise on non-called channels
      for (const ch of CHANNELS) {
        if (ch !== base) {
          traces[ch][s] = Math.round(traces[ch][s] + (isLead || isTail ? 110 : 28) * g);
        }
      }
    }
  }

  return {
    fileName: `${construct.name}_Sanger_Y66H_demo.ab1`,
    sampleName: `${construct.name}_Sanger_Y66H`,
    sequence: fullSeq,
    qualities,
    peakLocations,
    traces,
    channelOrder: ["G", "A", "T", "C"],
    trimStart: leadJunk.length,
    trimEnd: nBases - tailJunk.length,
    meanQuality: 48.2,
  };
}

/**
 * Synthesize a realistic Plasmidsaurus rotated/reverse-complemented whole-plasmid consensus read.
 */
function buildDemoNanoporeConsensus(construct: Construct): NanoporeReadInput[] {
  const seq = construct.sequence.toUpperCase();
  const rot = Math.floor(seq.length * 0.37);
  const rotated =
    construct.topology === "circular"
      ? seq.slice(rot) + seq.slice(0, rot)
      : seq;
  const oriented = construct.topology === "circular" ? reverseComplement(rotated, false) : rotated;
  return [
    {
      id: `${construct.name}_Plasmidsaurus_ONT_consensus`,
      sequence: oriented,
    },
  ];
}

function impactBadge(impact: AlignmentVariant["impact"], isDark: boolean): {
  label: string;
  className: string;
} {
  switch (impact) {
    case "missense":
      return {
        label: "Missense",
        className: isDark
          ? "bg-rose-500/20 text-rose-300 border border-rose-500/35"
          : "bg-rose-50 text-rose-700 border border-rose-200",
      };
    case "nonsense":
      return {
        label: "Nonsense",
        className: isDark
          ? "bg-rose-600/30 text-rose-200 border border-rose-500/50"
          : "bg-rose-100 text-rose-800 border border-rose-300",
      };
    case "frameshift":
      return {
        label: "Frameshift",
        className: isDark
          ? "bg-rose-600/30 text-rose-200 border border-rose-500/50"
          : "bg-rose-100 text-rose-800 border border-rose-300",
      };
    case "in_frame_indel":
      return {
        label: "In-frame Indel",
        className: isDark
          ? "bg-amber-500/20 text-amber-300 border border-amber-500/35"
          : "bg-amber-50 text-amber-700 border border-amber-200",
      };
    case "silent":
      return {
        label: "Silent",
        className: isDark
          ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/35"
          : "bg-cyan-50 text-cyan-700 border border-cyan-200",
      };
    default:
      return {
        label: "Non-coding",
        className: isDark
          ? "bg-white/[0.08] text-slate-300 border border-white/15"
          : "bg-slate-100 text-slate-700 border border-slate-200",
      };
  }
}

export const VerificationPanel: React.FC<InspectorPanelProps> = ({
  construct,
  theme,
  onSelectRange,
  onUpdateConstruct,
}) => {
  const p = getPanelPalette(theme);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chromRef = useRef<ChromatogramCanvasHandle | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [traces, setTraces] = useState<Ab1TraceData[]>([]);
  const [selectedTraceIdx, setSelectedTraceIdx] = useState(0);
  const [activeReport, setActiveReport] = useState<ActiveReport | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [attachedNotice, setAttachedNotice] = useState(false);
  const [showQualityBars, setShowQualityBars] = useState(true);

  useEffect(() => {
    setTraces([]);
    setSelectedTraceIdx(0);
    setActiveReport(null);
    setErrorMsg(null);
    setAttachedNotice(false);
  }, [construct.id]);

  const activeTrace = traces[selectedTraceIdx] ?? null;

  // Mixed-Peak / Heterozygous trace detection for active Sanger trace
  const activeMixedPeaks = useMemo<MixedPeakSummary | null>(() => {
    if (!activeTrace) return null;
    if (
      activeReport?.kind === "sanger" &&
      activeReport.report.mixedPeaksByTrace &&
      activeReport.report.mixedPeaksByTrace[selectedTraceIdx]
    ) {
      return activeReport.report.mixedPeaksByTrace[selectedTraceIdx].summary;
    }
    try {
      return detectMixedPeaks(activeTrace);
    } catch {
      return null;
    }
  }, [activeTrace, activeReport, selectedTraceIdx]);

  // Pairwise alignment for ChromatogramCanvas reference comparison row
  const activeTraceAlignment = useMemo<AlignmentResult | null>(() => {
    if (!activeTrace || construct.sequence.length === 0) return null;
    try {
      return alignPairwise(construct.sequence, activeTrace.sequence, {
        mode: "semi_global",
        autoOrient: true,
        circularReference: construct.topology === "circular",
        readName: activeTrace.sampleName || activeTrace.fileName,
      });
    } catch {
      return null;
    }
  }, [activeTrace, construct.sequence, construct.topology]);

  const handleFiles = async (fileList: FileList | File[]) => {
    setErrorMsg(null);
    setAttachedNotice(false);
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const loadedTraces: Ab1TraceData[] = [];
    const loadedReads: NanoporeReadInput[] = [];

    try {
      for (const file of files) {
        const lower = file.name.toLowerCase();
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);

        if (
          lower.endsWith(".ab1") ||
          lower.endsWith(".abi") ||
          lower.endsWith(".fsa") ||
          lower.endsWith(".scf") ||
          lower.endsWith(".ztr")
        ) {
          loadedTraces.push(parseTrace(bytes, file.name));
        } else if (
          lower.endsWith(".fastq") ||
          lower.endsWith(".fq") ||
          lower.endsWith(".fastq.gz") ||
          lower.endsWith(".fq.gz")
        ) {
          const fastqReads = parseFastq(bytes);
          for (const r of fastqReads) {
            loadedReads.push({
              id: r.id,
              sequence: r.sequence,
              qualities: r.qualities,
            });
          }
        } else if (
          lower.endsWith(".fasta") ||
          lower.endsWith(".fa") ||
          lower.endsWith(".fna") ||
          lower.endsWith(".fas")
        ) {
          const fastaConstructs = parseFasta(bytes, file.name);
          for (const c of fastaConstructs) {
            loadedReads.push({ id: c.name, sequence: c.sequence });
          }
        } else {
          // Try trace auto-detect first, then FASTA/FASTQ
          try {
            loadedTraces.push(parseTrace(bytes, file.name));
          } catch {
            const fastaConstructs = parseFasta(bytes, file.name);
            for (const c of fastaConstructs) {
              loadedReads.push({ id: c.name, sequence: c.sequence });
            }
          }
        }
      }

      if (loadedTraces.length > 0) {
        const nextTraces = [...loadedTraces];
        setTraces(nextTraces);
        setSelectedTraceIdx(0);
        const report = verifySangerTraces(construct, nextTraces);
        setActiveReport({ kind: "sanger", report });
      } else if (loadedReads.length > 0) {
        setTraces([]);
        const report = verifyWholePlasmid(construct, loadedReads);
        setActiveReport({ kind: "whole_plasmid", report });
      } else {
        setErrorMsg("No readable Sanger traces or FASTQ/FASTA reads found.");
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to parse sequencing file."
      );
    }
  };

  const handleLoadDemoSanger = () => {
    setErrorMsg(null);
    setAttachedNotice(false);
    const demoTrace = buildDemoSangerTrace(construct);
    setTraces([demoTrace]);
    setSelectedTraceIdx(0);
    const report = verifySangerTraces(construct, [demoTrace]);
    setActiveReport({ kind: "sanger", report });
  };

  const handleLoadDemoNanopore = () => {
    setErrorMsg(null);
    setAttachedNotice(false);
    setTraces([]);
    const demoReads = buildDemoNanoporeConsensus(construct);
    const report = verifyWholePlasmid(construct, demoReads);
    setActiveReport({ kind: "whole_plasmid", report });
  };

  const handleAttachToConstruct = () => {
    if (!activeReport) return;
    const { report } = activeReport;
    const status =
      report.status === "verified"
        ? "verified"
        : report.status === "mismatches"
          ? "mismatches"
          : "unverified";

    onUpdateConstruct({
      ...construct,
      alignments: report.alignments,
      metadata: {
        ...construct.metadata,
        updatedAt: new Date().toISOString(),
        inventory: {
          ...construct.metadata.inventory,
          sequenceVerified: status,
        },
      },
    });
    setAttachedNotice(true);
  };

  const handleJumpVariant = (variant: AlignmentVariant) => {
    const start = Math.max(0, variant.refPos);
    const end = Math.min(
      construct.sequence.length,
      Math.max(start + 1, variant.refEnd)
    );
    onSelectRange(start, end);
    if (chromRef.current && variant.readPos >= 0) {
      chromRef.current.scrollToBase(variant.readPos);
    }
  };

  const report = activeReport?.report ?? null;
  const existingAlignmentsCount = construct.alignments.length;

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {/* Header */}
      <div className={`border-b ${p.border} px-3 py-2.5 space-y-2`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            <span className="text-xs font-semibold tracking-tight">
              Sequence Verification
            </span>
          </div>
          {existingAlignmentsCount > 0 && (
            <span
              className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                construct.metadata.inventory?.sequenceVerified === "verified"
                  ? p.isDark
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-emerald-50 text-emerald-700"
                  : construct.metadata.inventory?.sequenceVerified === "mismatches"
                    ? p.isDark
                      ? "bg-rose-500/20 text-rose-300"
                      : "bg-rose-50 text-rose-700"
                    : p.badgeNeutral
              }`}
            >
              {existingAlignmentsCount} attached
            </span>
          )}
        </div>

        {/* Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer.files?.length) {
              void handleFiles(e.dataTransfer.files);
            }
          }}
          onClick={() => fileInputRef.current?.click()}
          className={`cursor-pointer rounded-lg border border-dashed px-3 py-3 text-center transition-colors ${
            isDragging
              ? "border-indigo-400 bg-indigo-500/10"
              : p.isDark
                ? "border-white/15 bg-[#12151E] hover:border-indigo-400/50 hover:bg-white/[0.03]"
                : "border-slate-300 bg-slate-50 hover:border-indigo-400 hover:bg-indigo-50/40"
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".ab1,.abi,.fsa,.scf,.ztr,.fastq,.fq,.fastq.gz,.fq.gz,.fasta,.fa,.fna"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) {
                void handleFiles(e.target.files);
                e.target.value = "";
              }
            }}
          />
          <FileUp className={`mx-auto h-4 w-4 ${p.textMuted}`} />
          <p className="mt-1 text-[11px] font-medium">
            Drop Sanger (.ab1, .scf, .ztr) or Nanopore (.fastq, .fasta)
          </p>
          <p className={`text-[10px] ${p.textMuted}`}>
            Mott quality-trimming · circular auto-orientation · CDS impact calling
          </p>
        </div>

        {/* Immediate Demo Buttons */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={handleLoadDemoSanger}
            className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[10.5px] font-medium ${p.buttonSecondary}`}
          >
            <Play className="h-3 w-3 text-amber-400" />
            Demo Sanger (w/ Y66H)
          </button>
          <button
            type="button"
            onClick={handleLoadDemoNanopore}
            className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[10.5px] font-medium ${p.buttonSecondary}`}
          >
            <Play className="h-3 w-3 text-emerald-400" />
            Demo Plasmidsaurus ONT
          </button>
        </div>
      </div>

      {/* Results Area */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {errorMsg && (
          <div
            className={`rounded-md border px-2.5 py-2 text-xs ${
              p.isDark
                ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                : "border-rose-200 bg-rose-50 text-rose-700"
            }`}
          >
            {errorMsg}
          </div>
        )}

        {report ? (
          <>
            {/* Prominent Pass / Fail Verdict Banner */}
            <div
              className={`rounded-lg border p-2.5 space-y-2 ${
                report.status === "verified"
                  ? p.isDark
                    ? "border-emerald-500/35 bg-emerald-500/10"
                    : "border-emerald-200 bg-emerald-50"
                  : report.status === "mismatches"
                    ? p.isDark
                      ? "border-rose-500/35 bg-rose-500/10"
                      : "border-rose-200 bg-rose-50"
                    : p.isDark
                      ? "border-amber-500/35 bg-amber-500/10"
                      : "border-amber-200 bg-amber-50"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {report.status === "verified" ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  ) : report.status === "mismatches" ? (
                    <ShieldAlert className="h-4 w-4 text-rose-400" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-amber-400" />
                  )}
                  <span
                    className={`text-xs font-bold tracking-wider uppercase ${
                      report.status === "verified"
                        ? p.isDark
                          ? "text-emerald-300"
                          : "text-emerald-800"
                        : report.status === "mismatches"
                          ? p.isDark
                            ? "text-rose-300"
                            : "text-rose-800"
                          : p.isDark
                            ? "text-amber-300"
                            : "text-amber-800"
                    }`}
                  >
                    {report.status === "verified"
                      ? "VERIFIED"
                      : report.status === "mismatches"
                        ? "MISMATCHES"
                        : "LOW COVERAGE"}
                  </span>
                </div>
                <span className="font-mono text-xs font-semibold tabular-nums">
                  {report.coveragePercent.toFixed(1)}% cov
                </span>
              </div>

              <p className={`text-[11px] leading-snug ${p.textSecondary}`}>
                {report.summary}
              </p>

              {/* Coverage Bar */}
              <div
                className={`h-1.5 w-full overflow-hidden rounded-full ${
                  p.isDark ? "bg-white/10" : "bg-slate-200"
                }`}
              >
                <div
                  className={`h-full rounded-full transition-all ${
                    report.status === "verified"
                      ? "bg-emerald-400"
                      : report.status === "mismatches"
                        ? "bg-rose-400"
                        : "bg-amber-400"
                  }`}
                  style={{ width: `${Math.min(100, report.coveragePercent)}%` }}
                />
              </div>

              {/* Attach to Construct Button */}
              <div className="flex items-center justify-between pt-0.5">
                <span className={`font-mono text-[10px] ${p.textMuted}`}>
                  {report.alignments.length} read
                  {report.alignments.length === 1 ? "" : "s"} ·{" "}
                  {report.variants.length} variant
                  {report.variants.length === 1 ? "" : "s"}
                </span>
                <button
                  type="button"
                  onClick={handleAttachToConstruct}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium ${
                    attachedNotice ? p.buttonSecondary : p.buttonPrimary
                  }`}
                >
                  <Link2 className="h-3 w-3" />
                  {attachedNotice
                    ? "Attached to Map Ring"
                    : "Attach Verification to Construct"}
                </button>
              </div>
            </div>

            {/* Interactive Variant Impact Table */}
            <div className={`rounded-lg border ${p.border} overflow-hidden`}>
              <div
                className={`flex items-center justify-between border-b px-2.5 py-1.5 ${p.border} ${p.surface}`}
              >
                <span className="text-[11px] font-semibold">
                  Variant Impact Table
                </span>
                <span className={`font-mono text-[10px] tabular-nums ${p.textMuted}`}>
                  {report.variants.length} call{report.variants.length === 1 ? "" : "s"}
                </span>
              </div>

              {report.variants.length === 0 ? (
                <div className="px-3 py-4 text-center text-[11px] text-emerald-400">
                  0 mismatches detected across covered sequence.
                </div>
              ) : (
                <div className={`divide-y ${p.divider}`}>
                  {report.variants.map((v) => {
                    const badge = impactBadge(v.impact, p.isDark);
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => handleJumpVariant(v)}
                        className={`flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors ${p.surfaceHover}`}
                        title="Jump to exact bp on map, sequence & chromatogram"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                            {v.aaChange && (
                              <span className="font-mono text-xs font-bold text-rose-400">
                                {v.aaChange}
                              </span>
                            )}
                            {v.featureName && (
                              <span className={`truncate text-[10.5px] ${p.textMuted}`}>
                                in {v.featureName}
                              </span>
                            )}
                          </div>
                          <div
                            className={`mt-0.5 flex items-center gap-2 font-mono text-[10px] tabular-nums ${p.textMuted}`}
                          >
                            <span>Pos {v.refPos + 1} bp</span>
                            <span className={p.textPrimary}>
                              {v.refBase || "—"} → {v.readBase || "—"}
                            </span>
                            {v.quality !== undefined && <span>Q{v.quality}</span>}
                          </div>
                        </div>
                        <ChevronRight className={`h-3.5 w-3.5 shrink-0 ${p.textMuted}`} />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Heterozygous / Mixed-Peak & Indel-Onset Alert Banner */}
            {activeTrace && activeMixedPeaks && activeMixedPeaks.peaks.length > 0 && (
              <div
                className={`rounded-lg border px-2.5 py-2 space-y-1.5 ${
                  p.isDark
                    ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                    : "border-amber-200 bg-amber-50 text-amber-900"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                    Heterozygous / Mixed Peaks ({activeMixedPeaks.peaks.length})
                  </span>
                  <span className="font-mono text-[10px] tabular-nums opacity-80">
                    {(activeMixedPeaks.mixedPeakRate * 100).toFixed(1)}% bases
                  </span>
                </div>

                {activeMixedPeaks.indelOnsetPosition !== null && (
                  <button
                    type="button"
                    onClick={() =>
                      chromRef.current?.scrollToBase(activeMixedPeaks.indelOnsetPosition!)
                    }
                    className={`w-full rounded-md border px-2 py-1 text-left text-[10.5px] font-medium cursor-pointer ${
                      p.isDark
                        ? "border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                        : "border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100"
                    }`}
                  >
                    ⚠ Possible CRISPR indel / mixed-clone onset at base{" "}
                    <strong>{activeMixedPeaks.indelOnsetPosition + 1}</strong> — click to inspect
                  </button>
                )}

                <div className="flex flex-wrap gap-1">
                  {activeMixedPeaks.peaks.slice(0, 10).map((mp) => (
                    <button
                      key={`mp-${mp.readPos}`}
                      type="button"
                      onClick={() => chromRef.current?.scrollToBase(mp.readPos)}
                      className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums cursor-pointer ${
                        p.isDark
                          ? "bg-amber-500/20 text-amber-200 hover:bg-amber-500/35"
                          : "bg-amber-100 text-amber-900 hover:bg-amber-200"
                      }`}
                      title={`Jump to mixed peak at read base ${mp.readPos + 1}`}
                    >
                      bp {mp.readPos + 1} · {mp.primaryBase}/{mp.secondaryBase} ({mp.iupacCode}{" "}
                      {Math.round(mp.secondaryRatio * 100)}%)
                    </button>
                  ))}
                  {activeMixedPeaks.peaks.length > 10 && (
                    <span className="px-1 py-0.5 font-mono text-[9.5px] opacity-75">
                      +{activeMixedPeaks.peaks.length - 10} more
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Embedded ChromatogramCanvas for Sanger Traces */}
            {activeTrace && (
              <div className={`rounded-lg border ${p.border} overflow-hidden`}>
                <div
                  className={`flex flex-wrap items-center justify-between gap-1.5 border-b px-2.5 py-1.5 ${p.border} ${p.surface}`}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-semibold">
                      Chromatogram
                    </span>
                    {traces.length > 1 && (
                      <select
                        value={selectedTraceIdx}
                        onChange={(e) =>
                          setSelectedTraceIdx(Number(e.target.value))
                        }
                        className={`rounded px-1.5 py-0.5 text-[10px] ${p.input}`}
                      >
                        {traces.map((t, i) => (
                          <option key={i} value={i}>
                            {t.sampleName || t.fileName}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {/* Jump-to-Mismatch & Zoom Controls */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        const hit = chromRef.current?.jumpToPrevMismatch();
                        if (hit) onSelectRange(hit.refPos, Math.max(hit.refPos + 1, hit.refEnd));
                      }}
                      className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium ${p.buttonSecondary}`}
                      title="Previous mismatch"
                    >
                      <ChevronLeft className="h-3 w-3" />
                      Prev
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const hit = chromRef.current?.jumpToNextMismatch();
                        if (hit) onSelectRange(hit.refPos, Math.max(hit.refPos + 1, hit.refEnd));
                      }}
                      className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium ${p.buttonPrimary}`}
                      title="Jump to next mismatch"
                    >
                      Mismatch
                      <ChevronRight className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => chromRef.current?.zoomIn()}
                      className={`rounded p-1 ${p.buttonGhost}`}
                      title="Zoom in"
                    >
                      <ZoomIn className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => chromRef.current?.zoomOut()}
                      className={`rounded p-1 ${p.buttonGhost}`}
                      title="Zoom out"
                    >
                      <ZoomOut className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => chromRef.current?.resetView()}
                      className={`rounded p-1 ${p.buttonGhost}`}
                      title="Reset view"
                    >
                      <RotateCcw className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowQualityBars((v) => !v)}
                      className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] ${
                        showQualityBars ? p.chipActive : p.chipInactive
                      }`}
                    >
                      Q
                    </button>
                  </div>
                </div>

                <div className="h-[230px] w-full">
                  <ChromatogramCanvas
                    ref={chromRef}
                    trace={activeTrace}
                    alignment={activeTraceAlignment}
                    variants={report.variants}
                    mixedPeaks={activeMixedPeaks?.peaks}
                    referenceSequence={construct.sequence}
                    theme={theme}
                    showQualityBars={showQualityBars}
                    showTrimRegions
                    showReferenceRow
                    className="h-full w-full"
                    onBaseClick={(_baseIdx, refPos) => {
                      if (refPos !== undefined && refPos >= 0) {
                        onSelectRange(refPos, Math.min(construct.sequence.length, refPos + 1));
                      }
                    }}
                    onVariantSelect={(v) => handleJumpVariant(v)}
                  />
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="py-6 text-center space-y-1">
            <p className={`text-xs font-medium ${p.textSecondary}`}>
              Ready to verify {construct.name}
            </p>
            <p className={`text-[11px] ${p.textMuted}`}>
              Upload Sanger chromatograms or Plasmidsaurus Nanopore reads, or click a
              demo button above.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
