import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookPlus,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileUp,
  GitMerge,
  Link2,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useWorkbenchStore } from "../../store/workbench-store";
import {
  alignPairwise,
  detectMixedPeaks,
  parseFasta,
  parseFastq,
  parseTrace,
  reverseComplement,
  trimByMottQuality,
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
  type VerificationReport,
  type WholePlasmidVerificationReport,
} from "@pstash/bio-core";
import {
  ChromatogramCanvas,
  type ChromatogramCanvasHandle,
  type ChromatogramCanvasProps,
} from "../../canvas";
import type { VerificationPanelProps } from "./types";
import { ContigAssemblyView } from "./ContigAssemblyView";
import { getFeatureSpan, getPanelPalette, isDnaConstruct } from "./panelTheme";
import {
  MetricHelpPopover,
  NonDnaGuard,
  SCIENTIFIC_HELP,
} from "./MetricHelpPopover";

type ActiveReport =
  | { kind: "sanger"; report: SangerVerificationReport }
  | { kind: "whole_plasmid"; report: WholePlasmidVerificationReport };

const CHANNELS: BaseChannel[] = ["A", "C", "G", "T"];

const COMPLEMENT_ALIGNED: Readonly<Record<string, string>> = {
  A: "T",
  T: "A",
  C: "G",
  G: "C",
  R: "Y",
  Y: "R",
  S: "S",
  W: "W",
  K: "M",
  M: "K",
  B: "V",
  V: "B",
  D: "H",
  H: "D",
  N: "N",
  "-": "-",
};

function reverseComplementAligned(seq: string): string {
  let out = "";
  for (let i = seq.length - 1; i >= 0; i--) {
    const ch = seq[i].toUpperCase();
    out += COMPLEMENT_ALIGNED[ch] ?? ch;
  }
  return out;
}

function isWholePlasmidReport(
  report: VerificationReport
): report is WholePlasmidVerificationReport {
  return "verificationMode" in report && "meanDepth" in report;
}

function toActiveReport(
  report: VerificationReport | null | undefined
): ActiveReport | null {
  if (!report) return null;
  if (isWholePlasmidReport(report)) {
    return { kind: "whole_plasmid", report };
  }
  return { kind: "sanger", report: report as SangerVerificationReport };
}

function hasGfpConstruct(construct: Construct): boolean {
  return (
    /(gfp|egfp)/i.test(construct.name) ||
    construct.features.some(
      (f) =>
        (f.type === "reporter" || f.type === "CDS") && /(gfp|egfp)/i.test(f.name)
    )
  );
}

function resolveMottTrimBounds(trace: Ab1TraceData): {
  trimStart: number;
  trimEnd: number;
} {
  const seqLen = trace.sequence.length;
  if (trace.qualities.length > 0) {
    const mott = trimByMottQuality(trace.qualities, 0.05);
    if (mott.trimmedLength >= 15) {
      return {
        trimStart: Math.min(mott.trimStart, seqLen),
        trimEnd: Math.min(mott.trimEnd, seqLen),
      };
    }
  }
  const start = Math.max(0, Math.min(seqLen, trace.trimStart));
  const end =
    trace.trimEnd > start
      ? Math.max(start, Math.min(seqLen, trace.trimEnd))
      : seqLen;
  return { trimStart: start, trimEnd: end };
}

/**
 * Synthesize a realistic 4-dye ABIF chromatogram trace directly from the active construct
 * with a targeted missense mutation (eGFP Y66H TAC->CAC when eGFP/GFP is present, or
 * first Tyr codon in a CDS, or a single substitution) so users can test Sanger verification
 * and ChromatogramCanvas immediately.
 */
function buildDemoSangerTrace(construct: Construct): Ab1TraceData {
  const seq = construct.sequence.toUpperCase().replace(/[^ACGT]/g, "A");
  const len = seq.length;
  const isGfp = hasGfpConstruct(construct);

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

    const base =
      (fullSeq[i] as BaseChannel) in traces
        ? (fullSeq[i] as BaseChannel)
        : "A";
    const amp = isLead || isTail ? 420 : 1480 + ((i * 83) % 340);
    const sigma = isLead || isTail ? 3.4 : 2.35;

    for (
      let s = Math.max(0, center - 10);
      s <= Math.min(totalSamples - 1, center + 10);
      s++
    ) {
      const dx = s - center;
      const g = Math.exp(-(dx * dx) / (2 * sigma * sigma));
      traces[base][s] = Math.round(traces[base][s] + amp * g);
      for (const ch of CHANNELS) {
        if (ch !== base) {
          traces[ch][s] = Math.round(
            traces[ch][s] + (isLead || isTail ? 110 : 28) * g
          );
        }
      }
    }
  }

  const tag = isGfp ? "Y66H" : "SNP";
  return {
    fileName: `${construct.name}_Sanger_${tag}_demo.ab1`,
    sampleName: `${construct.name}_Sanger_${tag}`,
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
  const oriented =
    construct.topology === "circular"
      ? reverseComplement(rotated, false)
      : rotated;
  return [
    {
      id: `${construct.name}_Plasmidsaurus_ONT_consensus`,
      sequence: oriented,
    },
  ];
}

function impactBadge(
  impact: AlignmentVariant["impact"],
  isDark: boolean
): {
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
          : "bg-amber-50 text-amber-800 border border-amber-200",
      };
    case "silent":
      return {
        label: "Silent",
        className: isDark
          ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/35"
          : "bg-cyan-50 text-cyan-800 border border-cyan-200",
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

export const VerificationPanel: React.FC<
  VerificationPanelProps & {
    onLogToTodaysNote?: (sectionMarkdown: string, linkedConstructName?: string) => void;
  }
> = ({
  construct,
  theme,
  colorBlindSafe,
  storedVerificationReport,
  storedTraces,
  pendingContigTraces = [],
  verifySubMode,
  onVerifySubModeChange,
  onClearPendingContigTraces,
  onCreateConstruct,
  onExportConstruct,
  onSelectRange,
  onUpdateConstruct,
  onLogToTodaysNote,
}) => {
  const p = getPanelPalette(theme);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chromRef = useRef<ChromatogramCanvasHandle | null>(null);
  const pendingScrollReadPosRef = useRef<number | null>(null);

  const [subMode, setSubMode] = useState<"verify" | "contig">(
    verifySubMode ?? (!construct ? "contig" : "verify"),
  );
  useEffect(() => {
    if (verifySubMode) {
      setSubMode(verifySubMode);
    }
  }, [verifySubMode]);
  useEffect(() => {
    if (!construct && subMode !== "contig") {
      setSubMode("contig");
    }
  }, [construct, subMode]);

  const setActiveSubMode = (next: "verify" | "contig") => {
    setSubMode(next);
    onVerifySubModeChange?.(next);
  };

  const constructId = construct?.id ?? "__none__";
  const prevConstructIdRef = useRef<string>(constructId);
  const prevStoredReportRef = useRef<VerificationReport | null | undefined>(
    storedVerificationReport
  );
  const prevStoredTracesRef = useRef<Ab1TraceData[] | undefined>(storedTraces);

  const [isDragging, setIsDragging] = useState(false);
  const [traces, setTraces] = useState<Ab1TraceData[]>(() => {
    const matches =
      Boolean(construct) &&
      (!storedVerificationReport ||
        storedVerificationReport.constructId === constructId);
    return storedTraces && storedTraces.length > 0 && matches
      ? [...storedTraces]
      : [];
  });
  const [selectedTraceIdx, setSelectedTraceIdx] = useState(0);
  const [activeReport, setActiveReport] = useState<ActiveReport | null>(() =>
    construct &&
    storedVerificationReport &&
    storedVerificationReport.constructId === construct.id
      ? toActiveReport(storedVerificationReport)
      : null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [attachedNotice, setAttachedNotice] = useState(false);
  const [loggedNotice, setLoggedNotice] = useState(false);
  const [showQualityBars, setShowQualityBars] = useState(true);

  // Sync / hydrate from storedVerificationReport & storedTraces (e.g. window drag-drop)
  // and cleanly reset session on construct.id switch.
  useEffect(() => {
    const constructChanged = prevConstructIdRef.current !== constructId;
    const reportChanged =
      prevStoredReportRef.current !== storedVerificationReport;
    const tracesChanged = prevStoredTracesRef.current !== storedTraces;

    const reportMatchesConstruct =
      Boolean(construct) &&
      !!storedVerificationReport &&
      storedVerificationReport.constructId === constructId;
    const nextStoredTraces =
      construct &&
      storedTraces &&
      storedTraces.length > 0 &&
      (!storedVerificationReport || reportMatchesConstruct)
        ? [...storedTraces]
        : [];

    if (constructChanged) {
      pendingScrollReadPosRef.current = null;
      setTraces(nextStoredTraces);
      setSelectedTraceIdx(0);
      setActiveReport(
        reportMatchesConstruct && storedVerificationReport
          ? toActiveReport(storedVerificationReport)
          : null
      );
      setErrorMsg(null);
      setAttachedNotice(false);
      setLoggedNotice(false);
    } else {
      if (tracesChanged && nextStoredTraces.length > 0) {
        pendingScrollReadPosRef.current = null;
        setTraces(nextStoredTraces);
        setSelectedTraceIdx(0);
        setErrorMsg(null);
        setAttachedNotice(false);
      }
      if (reportChanged && reportMatchesConstruct && storedVerificationReport) {
        setActiveReport(toActiveReport(storedVerificationReport));
        if (
          isWholePlasmidReport(storedVerificationReport) &&
          nextStoredTraces.length === 0
        ) {
          setTraces([]);
        }
        setErrorMsg(null);
        setAttachedNotice(false);
      }
    }

    prevConstructIdRef.current = constructId;
    prevStoredReportRef.current = storedVerificationReport;
    prevStoredTracesRef.current = storedTraces;
  }, [construct, constructId, storedVerificationReport, storedTraces]);

  const activeTrace = traces[selectedTraceIdx] ?? null;
  const isGfpConstruct = useMemo(
    () => (construct ? hasGfpConstruct(construct) : false),
    [construct],
  );

  // Execute deferred chromatogram scroll after switching trace tabs in multi-trace jump
  useEffect(() => {
    const targetReadPos = pendingScrollReadPosRef.current;
    if (targetReadPos === null || !activeTrace) return;
    pendingScrollReadPosRef.current = null;
    const raf = window.requestAnimationFrame(() => {
      chromRef.current?.scrollToBase(targetReadPos);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [selectedTraceIdx, activeTrace]);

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

  // Align ONLY the Mott-trimmed slice so low-quality 5'/3' junk never creates fake mismatches,
  // offset read coordinates by trimStart, handle strand === -1 orientation for ChromatogramCanvas,
  // and build exact rawReadPos -> reference coordinate lookup for click-to-jump.
  const { activeTraceAlignment, activeDisplayTrace, readPosToRefPos } = useMemo<{
    activeTraceAlignment: AlignmentResult | null;
    activeDisplayTrace: Ab1TraceData | null;
    readPosToRefPos: Map<number, number>;
  }>(() => {
    const coordMap = new Map<number, number>();
    if (
      !activeTrace ||
      !construct ||
      construct.sequence.length === 0 ||
      !isDnaConstruct(construct)
    ) {
      return {
        activeTraceAlignment: null,
        activeDisplayTrace: activeTrace,
        readPosToRefPos: coordMap,
      };
    }
    try {
      const { trimStart, trimEnd } = resolveMottTrimBounds(activeTrace);
      const syncedTrace: Ab1TraceData = {
        ...activeTrace,
        trimStart,
        trimEnd,
      };
      const trimmedSeq = activeTrace.sequence.slice(trimStart, trimEnd);
      if (trimmedSeq.length < 10) {
        return {
          activeTraceAlignment: null,
          activeDisplayTrace: syncedTrace,
          readPosToRefPos: coordMap,
        };
      }

      const circular = construct.topology === "circular";
      const refLen = construct.sequence.length;
      const aln = alignPairwise(construct.sequence, trimmedSeq, {
        mode: "semi_global",
        autoOrient: true,
        circularReference: circular,
        readName: activeTrace.sampleName || activeTrace.fileName,
      });

      // Build exact raw trace readPos -> construct 0-based refPos map
      let refCursor = aln.refStart;
      let orientedReadCursor = aln.readStart;
      for (let i = 0; i < aln.alignedRead.length; i++) {
        const rb = aln.alignedRead[i];
        const rf = aln.alignedRef[i];
        if (rb !== "-") {
          const rawReadPos =
            aln.strand === 1
              ? trimStart + orientedReadCursor
              : trimEnd - 1 - orientedReadCursor;
          const mappedRef =
            refLen > 0
              ? circular
                ? ((refCursor % refLen) + refLen) % refLen
                : Math.max(0, Math.min(refLen - 1, refCursor))
              : 0;
          coordMap.set(rawReadPos, mappedRef);
          orientedReadCursor++;
        }
        if (rf !== "-") {
          refCursor =
            circular && refLen > 0 ? (refCursor + 1) % refLen : refCursor + 1;
        }
      }

      // Normalize alignment into raw trace 5'->3' coordinates for ChromatogramCanvas
      let canvasAlignment: AlignmentResult;
      if (aln.strand === 1) {
        canvasAlignment = {
          ...aln,
          readStart: trimStart + aln.readStart,
          readEnd: trimStart + aln.readEnd,
        };
      } else {
        const trimmedLen = trimmedSeq.length;
        canvasAlignment = {
          ...aln,
          readStart: trimStart + (trimmedLen - aln.readEnd),
          readEnd: trimStart + (trimmedLen - aln.readStart),
          alignedRef: reverseComplementAligned(aln.alignedRef),
          alignedRead: reverseComplementAligned(aln.alignedRead),
          matchLine: aln.matchLine.split("").reverse().join(""),
        };
      }

      return {
        activeTraceAlignment: canvasAlignment,
        activeDisplayTrace: syncedTrace,
        readPosToRefPos: coordMap,
      };
    } catch {
      return {
        activeTraceAlignment: null,
        activeDisplayTrace: activeTrace,
        readPosToRefPos: coordMap,
      };
    }
  }, [activeTrace, construct]);

  // Pass ONLY the active trace's variants to ChromatogramCanvas
  const activeTraceVariants = useMemo<AlignmentVariant[]>(() => {
    if (activeReport?.kind === "sanger") {
      return activeReport.report.alignments[selectedTraceIdx]?.variants ?? [];
    }
    return [];
  }, [activeReport, selectedTraceIdx]);

  // Aggregated variants from saved construct.alignments when no active session report
  const savedAlignmentsSummary = useMemo(() => {
    if (!construct) return null;
    const alns = construct.alignments;
    if (alns.length === 0) return null;
    const dedup = new Map<string, AlignmentVariant>();
    for (const a of alns) {
      for (const v of a.variants) {
        const key = `${v.refPos}:${v.refEnd}:${v.type}:${v.refBase}:${v.readBase}`;
        if (!dedup.has(key)) dedup.set(key, v);
      }
    }
    const variants = Array.from(dedup.values()).sort(
      (a, b) => a.refPos - b.refPos || a.id.localeCompare(b.id)
    );
    const passedCount = alns.filter((a) => a.passed).length;
    const invStatus = construct.metadata.inventory?.sequenceVerified;
    const status =
      invStatus ??
      (variants.length > 0
        ? "mismatches"
        : passedCount > 0
          ? "verified"
          : "unverified");
    return {
      alignments: alns,
      variants,
      passedCount,
      status,
    };
  }, [construct]);

  const effectiveSubMode: "verify" | "contig" = !construct ? "contig" : subMode;

  const renderModeSwitcher = () => (
    <div
      className={`grid grid-cols-2 gap-1 border-b ${p.border} ${p.surface} p-1.5`}
      role="tablist"
      aria-label="Verification workspace mode"
    >
      <button
        type="button"
        role="tab"
        aria-selected={effectiveSubMode === "verify"}
        disabled={!construct}
        onClick={() => setActiveSubMode("verify")}
        title={!construct ? "Open a plasmid to verify against a reference" : undefined}
        className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
          effectiveSubMode === "verify" ? p.chipActive : p.chipInactive
        }`}
      >
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
        <span>Verify</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={effectiveSubMode === "contig"}
        onClick={() => setActiveSubMode("contig")}
        className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
          effectiveSubMode === "contig" ? p.chipActive : p.chipInactive
        }`}
      >
        <GitMerge className="h-3.5 w-3.5 shrink-0" />
        <span>Make Contig</span>
      </button>
    </div>
  );

  if (effectiveSubMode === "contig") {
    return (
      <div className={`flex h-full flex-col ${p.root}`}>
        {renderModeSwitcher()}
        <div className="min-h-0 flex-1 overflow-hidden">
          <ContigAssemblyView
            construct={construct}
            theme={theme}
            colorBlindSafe={colorBlindSafe}
            pendingContigTraces={pendingContigTraces}
            loadedVerifyTraces={traces}
            onSelectRange={onSelectRange}
            onCreateConstruct={onCreateConstruct}
            onClearPendingContigTraces={onClearPendingContigTraces}
            onExportConstruct={onExportConstruct}
          />
        </div>
      </div>
    );
  }

  if (!construct || !isDnaConstruct(construct)) {
    return (
      <div className={`flex h-full flex-col ${p.root}`}>
        {renderModeSwitcher()}
        <div className="min-h-0 flex-1 overflow-hidden">
          {construct ? (
            <NonDnaGuard
              construct={construct}
              panelName="Verification"
              theme={theme}
            />
          ) : null}
        </div>
      </div>
    );
  }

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

    onUpdateConstruct(
      {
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
      },
      `Attached ${report.alignments.length} sequencing alignment(s)`
    );
    setAttachedNotice(true);
  };

  const handleClearAttached = () => {
    onUpdateConstruct(
      {
        ...construct,
        alignments: [],
        metadata: {
          ...construct.metadata,
          updatedAt: new Date().toISOString(),
          inventory: {
            ...construct.metadata.inventory,
            sequenceVerified: "unverified",
          },
        },
      },
      "Cleared attached sequencing alignments"
    );
  };

  const handleJumpReadPos = (readPos: number) => {
    chromRef.current?.scrollToBase(readPos);
    const mappedRef = readPosToRefPos.get(readPos);
    if (mappedRef !== undefined && mappedRef >= 0) {
      onSelectRange(
        mappedRef,
        Math.min(construct.sequence.length, mappedRef + 1)
      );
    }
  };

  const handleJumpVariant = (variant: AlignmentVariant) => {
    const start = Math.max(0, variant.refPos);
    const wraps = construct.topology === "circular" && variant.refPos > variant.refEnd;
    const end = wraps
      ? Math.max(0, variant.refEnd)
      : Math.min(construct.sequence.length, Math.max(start + 1, variant.refEnd));
    onSelectRange(start, end);

    if (activeReport?.kind === "sanger" && traces.length > 0) {
      const alns = activeReport.report.alignments;
      let ownerIdx = alns.findIndex((a) =>
        a.variants.some((v) => v.id === variant.id)
      );
      if (ownerIdx < 0) {
        ownerIdx = alns.findIndex((a) =>
          a.variants.some(
            (v) =>
              v.refPos === variant.refPos &&
              v.refBase === variant.refBase &&
              v.readBase === variant.readBase
          )
        );
      }

      if (
        ownerIdx >= 0 &&
        ownerIdx < traces.length &&
        ownerIdx !== selectedTraceIdx
      ) {
        const ownedVariant =
          alns[ownerIdx].variants.find((v) => v.id === variant.id) ??
          alns[ownerIdx].variants.find(
            (v) =>
              v.refPos === variant.refPos &&
              v.refBase === variant.refBase &&
              v.readBase === variant.readBase
          ) ??
          variant;
        pendingScrollReadPosRef.current = ownedVariant.readPos;
        setSelectedTraceIdx(ownerIdx);
        return;
      }
    }

    if (chromRef.current && variant.readPos >= 0) {
      chromRef.current.scrollToBase(variant.readPos);
    }
  };

  const report = activeReport?.report ?? null;
  const existingAlignmentsCount = construct.alignments.length;

  const handleLogVerificationToNote = () => {
    const activeAlignments = report?.alignments ?? savedAlignmentsSummary?.alignments ?? [];
    const activeVariants = report?.variants ?? savedAlignmentsSummary?.variants ?? [];
    const statusLabel =
      (report?.status ?? savedAlignmentsSummary?.status) === "verified"
        ? "VERIFIED"
        : (report?.status ?? savedAlignmentsSummary?.status) === "mismatches"
          ? "MISMATCHES"
          : "LOW COVERAGE";
    const covPct = report
      ? report.coveragePercent
      : construct.sequence.length > 0 && activeAlignments.length > 0
        ? Math.min(
            100,
            (activeAlignments.reduce((acc, a) => acc + a.alignedLength, 0) /
              construct.sequence.length) *
              100,
          )
        : 0;
    const meanId =
      activeAlignments.length > 0
        ? activeAlignments.reduce((acc, a) => acc + a.identityPercent, 0) /
          activeAlignments.length
        : 0;

    const lines: string[] = [
      `### Sequence Verification — [[@${construct.name}]] (${statusLabel})`,
      "",
      `- **Construct:** [[@${construct.name}]] (${construct.sequence.length.toLocaleString()} bp, ${construct.topology})`,
      `- **Coverage:** ${covPct.toFixed(1)}% · **Mean Identity:** ${meanId.toFixed(1)}% · **Reads:** ${activeAlignments.length} · **Variants:** ${activeVariants.length}`,
    ];
    if (report?.summary) {
      lines.push(`- **Summary:** ${report.summary}`);
    }
    if (activeVariants.length > 0) {
      lines.push("- **Variant Calls:**");
      for (const v of activeVariants.slice(0, 10)) {
        const loc = v.featureName ? ` in ${v.featureName}` : "";
        const aa = v.aaChange ? ` (${v.aaChange})` : "";
        lines.push(
          `  - Pos ${v.refPos + 1} bp: \`${v.refBase || "—"} → ${v.readBase || "—"}\` · ${v.impact}${aa}${loc}`,
        );
      }
      if (activeVariants.length > 10) {
        lines.push(`  - …and ${activeVariants.length - 10} more variant(s)`);
      }
    }
    lines.push("", `![[verify:${construct.name}]]`);

    const md = lines.join("\n");
    if (onLogToTodaysNote) {
      onLogToTodaysNote(md, construct.name);
    } else {
      useWorkbenchStore.getState().appendToTodaysNote(md, construct.name);
    }
    setLoggedNotice(true);
    setTimeout(() => setLoggedNotice(false), 1800);
  };

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {renderModeSwitcher()}
      {/* Header */}
      <div className={`border-b ${p.border} px-3 py-2.5 space-y-2`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <ShieldCheck
              className={`h-3.5 w-3.5 shrink-0 ${
                p.isDark ? "text-emerald-400" : "text-emerald-700"
              }`}
            />
            <span className="truncate text-xs font-semibold tracking-tight">
              Sequence Verification
            </span>
            <MetricHelpPopover
              title="Mott Trimming, Q20/Q30 & Mixed Peaks"
              body={SCIENTIFIC_HELP.sanger}
              theme={theme}
            />
          </div>
          {existingAlignmentsCount > 0 && (
            <span
              className={`shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[11px] ${
                construct.metadata.inventory?.sequenceVerified === "verified"
                  ? p.isDark
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-emerald-50 text-emerald-800 border border-emerald-200"
                  : construct.metadata.inventory?.sequenceVerified ===
                      "mismatches"
                    ? p.isDark
                      ? "bg-rose-500/20 text-rose-300"
                      : "bg-rose-50 text-rose-800 border border-rose-200"
                    : p.badgeNeutral
              }`}
            >
              {existingAlignmentsCount} attached
            </span>
          )}
        </div>

        {/* Keyboard-accessible Dropzone */}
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
        <button
          type="button"
          aria-label="Upload Sanger (.ab1, .scf, .ztr) or Nanopore (.fastq, .fasta) sequencing files"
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
          className={`w-full cursor-pointer rounded-lg border border-dashed px-3 py-3 text-center transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${
            isDragging
              ? "border-indigo-400 bg-indigo-500/10"
              : p.isDark
                ? "border-white/15 bg-[#12151E] hover:border-indigo-400/50 hover:bg-white/[0.03]"
                : "border-slate-300 bg-slate-50 hover:border-indigo-400 hover:bg-indigo-50/40"
          }`}
        >
          <FileUp className={`mx-auto h-4 w-4 ${p.textMuted}`} />
          <p className="mt-1 text-[11px] font-medium">
            Drop Sanger (.ab1, .scf, .ztr) or Nanopore (.fastq, .fasta)
          </p>
          <p className={`text-[11px] ${p.textMuted}`}>
            Mott quality-trimming · circular auto-orientation · CDS impact
          </p>
        </button>

        {/* Immediate Demo Buttons */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={handleLoadDemoSanger}
            className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium ${p.buttonSecondary}`}
          >
            <Play
              className={`h-3 w-3 shrink-0 ${
                p.isDark ? "text-amber-400" : "text-amber-700"
              }`}
            />
            <span className="truncate">
              {isGfpConstruct ? "Demo Sanger (w/ Y66H)" : "Demo Sanger (w/ SNP)"}
            </span>
          </button>
          <button
            type="button"
            onClick={handleLoadDemoNanopore}
            className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium ${p.buttonSecondary}`}
          >
            <Play
              className={`h-3 w-3 shrink-0 ${
                p.isDark ? "text-emerald-400" : "text-emerald-700"
              }`}
            />
            <span className="truncate">Demo Plasmidsaurus ONT</span>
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
                    <CheckCircle2
                      className={`h-4 w-4 ${
                        p.isDark ? "text-emerald-400" : "text-emerald-700"
                      }`}
                    />
                  ) : report.status === "mismatches" ? (
                    <ShieldAlert
                      className={`h-4 w-4 ${
                        p.isDark ? "text-rose-400" : "text-rose-700"
                      }`}
                    />
                  ) : (
                    <AlertTriangle
                      className={`h-4 w-4 ${
                        p.isDark ? "text-amber-400" : "text-amber-700"
                      }`}
                    />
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

              {/* Whole-Plasmid Nanopore Depth & Mode Readout */}
              {activeReport?.kind === "whole_plasmid" && (
                <div
                  className={`grid grid-cols-3 gap-1.5 rounded-md border px-2 py-1.5 font-mono text-[11px] tabular-nums ${p.border} ${p.surface}`}
                >
                  <div>
                    <div className={`text-[11px] ${p.textMuted}`}>Mode</div>
                    <div className="font-semibold">
                      {activeReport.report.verificationMode === "read_pile"
                        ? "Read Pile"
                        : "Consensus"}
                    </div>
                  </div>
                  <div>
                    <div className={`text-[11px] ${p.textMuted}`}>Mean Depth</div>
                    <div className="font-semibold">
                      {activeReport.report.meanDepth.toFixed(1)}×
                    </div>
                  </div>
                  <div>
                    <div className={`text-[11px] ${p.textMuted}`}>
                      Median Depth
                    </div>
                    <div className="font-semibold">
                      {activeReport.report.medianDepth.toFixed(1)}×
                    </div>
                  </div>
                </div>
              )}

              {/* Coverage Bar */}
              <div
                className={`h-1.5 w-full overflow-hidden rounded-full ${
                  p.isDark ? "bg-white/10" : "bg-slate-200"
                }`}
              >
                <div
                  className={`h-full rounded-full transition-all ${
                    report.status === "verified"
                      ? "bg-emerald-500"
                      : report.status === "mismatches"
                        ? "bg-rose-500"
                        : "bg-amber-500"
                  }`}
                  style={{ width: `${Math.min(100, report.coveragePercent)}%` }}
                />
              </div>

              {/* Attach to Construct & Log to Today's Note Buttons */}
              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                <span className={`font-mono text-[11px] ${p.textMuted}`}>
                  {report.alignments.length} read
                  {report.alignments.length === 1 ? "" : "s"} ·{" "}
                  {report.variants.length} variant
                  {report.variants.length === 1 ? "" : "s"}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleLogVerificationToNote}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer ${p.buttonSecondary}`}
                    title="Log verification coverage, identity, variants & live QC embed to Today's Note"
                  >
                    {loggedNotice ? (
                      <Check
                        className={`h-3 w-3 ${
                          p.isDark ? "text-emerald-400" : "text-emerald-700"
                        }`}
                      />
                    ) : (
                      <BookPlus className="h-3 w-3" />
                    )}
                    {loggedNotice ? "Logged" : "Log to Today's Note"}
                  </button>
                  <button
                    type="button"
                    onClick={handleAttachToConstruct}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer ${
                      attachedNotice ? p.buttonSecondary : p.buttonPrimary
                    }`}
                  >
                    <Link2 className="h-3 w-3" />
                    {attachedNotice
                      ? "Attached to Map Ring"
                      : "Attach Verification"}
                  </button>
                </div>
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
                <span
                  className={`font-mono text-[11px] tabular-nums ${p.textMuted}`}
                >
                  {report.variants.length} call
                  {report.variants.length === 1 ? "" : "s"}
                </span>
              </div>

              {report.variants.length === 0 ? (
                <div
                  className={`px-3 py-4 text-center text-[11px] font-medium ${
                    p.isDark ? "text-emerald-400" : "text-emerald-700"
                  }`}
                >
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
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                            {v.aaChange && (
                              <span
                                className={`font-mono text-xs font-bold ${
                                  p.isDark ? "text-rose-400" : "text-rose-700"
                                }`}
                              >
                                {v.aaChange}
                              </span>
                            )}
                            {v.featureName && (
                              <span
                                className={`truncate text-[11px] ${p.textMuted}`}
                              >
                                in {v.featureName}
                              </span>
                            )}
                          </div>
                          <div
                            className={`mt-0.5 flex items-center gap-2 font-mono text-[11px] tabular-nums ${p.textMuted}`}
                          >
                            <span>Pos {v.refPos + 1} bp</span>
                            <span className={p.textPrimary}>
                              {v.refBase || "—"} → {v.readBase || "—"}
                            </span>
                            {v.quality !== undefined && (
                              <span>Q{v.quality}</span>
                            )}
                          </div>
                        </div>
                        <ChevronRight
                          className={`h-3.5 w-3.5 shrink-0 ${p.textMuted}`}
                        />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Heterozygous / Mixed-Peak & Indel-Onset Alert Banner */}
            {activeTrace &&
              activeMixedPeaks &&
              activeMixedPeaks.peaks.length > 0 && (
                <div
                  className={`rounded-lg border px-2.5 py-2 space-y-1.5 ${
                    p.isDark
                      ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                      : "border-amber-300 bg-amber-50 text-amber-900"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
                      <AlertTriangle
                        className={`h-3.5 w-3.5 shrink-0 ${
                          p.isDark ? "text-amber-400" : "text-amber-700"
                        }`}
                      />
                      Heterozygous / Mixed Peaks ({activeMixedPeaks.peaks.length})
                    </span>
                    <span className="font-mono text-[11px] tabular-nums opacity-85">
                      {(activeMixedPeaks.mixedPeakRate * 100).toFixed(1)}% bases
                    </span>
                  </div>

                  {activeMixedPeaks.indelOnsetPosition !== null && (
                    <button
                      type="button"
                      onClick={() =>
                        handleJumpReadPos(activeMixedPeaks.indelOnsetPosition!)
                      }
                      className={`w-full rounded-md border px-2 py-1 text-left text-[11px] font-medium cursor-pointer ${
                        p.isDark
                          ? "border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
                          : "border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100"
                      }`}
                    >
                      ⚠ Possible CRISPR indel / mixed-clone onset at base{" "}
                      <strong>{activeMixedPeaks.indelOnsetPosition + 1}</strong>{" "}
                      — click to inspect
                    </button>
                  )}

                  <div className="flex flex-wrap gap-1">
                    {activeMixedPeaks.peaks.slice(0, 10).map((mp) => (
                      <button
                        key={`mp-${mp.readPos}`}
                        type="button"
                        onClick={() => handleJumpReadPos(mp.readPos)}
                        className={`rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums cursor-pointer ${
                          p.isDark
                            ? "bg-amber-500/20 text-amber-200 hover:bg-amber-500/35"
                            : "bg-amber-100 text-amber-900 hover:bg-amber-200"
                        }`}
                        title={`Jump to mixed peak at read base ${mp.readPos + 1}`}
                      >
                        bp {mp.readPos + 1} · {mp.primaryBase}/{mp.secondaryBase}{" "}
                        ({mp.iupacCode} {Math.round(mp.secondaryRatio * 100)}%)
                      </button>
                    ))}
                    {activeMixedPeaks.peaks.length > 10 && (
                      <span className="px-1 py-0.5 font-mono text-[11px] opacity-80">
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
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[11px] font-semibold">
                      Chromatogram
                    </span>
                    {traces.length > 1 && (
                      <select
                        aria-label="Select Sanger trace"
                        value={selectedTraceIdx}
                        onChange={(e) =>
                          setSelectedTraceIdx(Number(e.target.value))
                        }
                        className={`max-w-[140px] rounded px-1.5 py-0.5 text-[11px] ${p.input}`}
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
                      aria-label="Previous mismatch"
                      onClick={() => {
                        const hit = chromRef.current?.jumpToPrevMismatch();
                        if (hit) {
                          const wraps = construct.topology === "circular" && hit.refPos > hit.refEnd;
                          onSelectRange(
                            hit.refPos,
                            wraps
                              ? Math.max(0, hit.refEnd)
                              : Math.min(construct.sequence.length, Math.max(hit.refPos + 1, hit.refEnd))
                          );
                        }
                      }}
                      className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium ${p.buttonSecondary}`}
                      title="Previous mismatch"
                    >
                      <ChevronLeft className="h-3 w-3" />
                      Prev
                    </button>
                    <button
                      type="button"
                      aria-label="Next mismatch"
                      onClick={() => {
                        const hit = chromRef.current?.jumpToNextMismatch();
                        if (hit) {
                          const wraps = construct.topology === "circular" && hit.refPos > hit.refEnd;
                          onSelectRange(
                            hit.refPos,
                            wraps
                              ? Math.max(0, hit.refEnd)
                              : Math.min(construct.sequence.length, Math.max(hit.refPos + 1, hit.refEnd))
                          );
                        }
                      }}
                      className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium ${p.buttonPrimary}`}
                      title="Jump to next mismatch"
                    >
                      Next
                      <ChevronRight className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label="Zoom in"
                      onClick={() => chromRef.current?.zoomIn()}
                      className={`rounded p-1 ${p.buttonGhost}`}
                      title="Zoom in"
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Zoom out"
                      onClick={() => chromRef.current?.zoomOut()}
                      className={`rounded p-1 ${p.buttonGhost}`}
                      title="Zoom out"
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Reset chromatogram view"
                      onClick={() => chromRef.current?.resetView()}
                      className={`rounded p-1 ${p.buttonGhost}`}
                      title="Reset view"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Toggle Phred quality bars"
                      aria-pressed={showQualityBars}
                      onClick={() => setShowQualityBars((v) => !v)}
                      className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${
                        showQualityBars ? p.chipActive : p.chipInactive
                      }`}
                      title="Toggle Phred quality bars"
                    >
                      Q
                    </button>
                  </div>
                </div>

                <div className="h-[230px] w-full">
                  <ChromatogramCanvas
                    ref={chromRef}
                    trace={activeDisplayTrace ?? activeTrace}
                    alignment={activeTraceAlignment}
                    variants={activeTraceVariants}
                    mixedPeaks={activeMixedPeaks?.peaks}
                    referenceSequence={construct.sequence}
                    isPreOriented
                    alignedOffset={0}
                    theme={theme}
                    showQualityBars={showQualityBars}
                    showTrimRegions
                    showReferenceRow
                    className="h-full w-full"
                    {...({
                      showOverlayControls: false,
                      colorBlindSafe,
                    } as unknown as Partial<ChromatogramCanvasProps>)}
                    onBaseClick={(baseIdx, refPos) => {
                      const targetRef =
                        refPos !== undefined && refPos >= 0
                          ? refPos
                          : readPosToRefPos.get(baseIdx);
                      if (targetRef !== undefined && targetRef >= 0) {
                        onSelectRange(
                          targetRef,
                          Math.min(construct.sequence.length, targetRef + 1)
                        );
                      }
                    }}
                    onVariantSelect={(v) => handleJumpVariant(v)}
                  />
                </div>
              </div>
            )}
          </>
        ) : savedAlignmentsSummary ? (
          /* P1 Saved Verification Summary directly from construct.alignments */
          <div className="space-y-3">
            <div
              className={`rounded-lg border p-2.5 space-y-2 ${
                savedAlignmentsSummary.status === "verified"
                  ? p.isDark
                    ? "border-emerald-500/35 bg-emerald-500/10"
                    : "border-emerald-200 bg-emerald-50"
                  : savedAlignmentsSummary.status === "mismatches"
                    ? p.isDark
                      ? "border-rose-500/35 bg-rose-500/10"
                      : "border-rose-200 bg-rose-50"
                    : `${p.border} ${p.surface}`
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {savedAlignmentsSummary.status === "verified" ? (
                    <CheckCircle2
                      className={`h-4 w-4 ${
                        p.isDark ? "text-emerald-400" : "text-emerald-700"
                      }`}
                    />
                  ) : savedAlignmentsSummary.status === "mismatches" ? (
                    <ShieldAlert
                      className={`h-4 w-4 ${
                        p.isDark ? "text-rose-400" : "text-rose-700"
                      }`}
                    />
                  ) : (
                    <AlertTriangle
                      className={`h-4 w-4 ${
                        p.isDark ? "text-amber-400" : "text-amber-700"
                      }`}
                    />
                  )}
                  <span
                    className={`text-xs font-bold tracking-wider uppercase ${
                      savedAlignmentsSummary.status === "verified"
                        ? p.isDark
                          ? "text-emerald-300"
                          : "text-emerald-800"
                        : savedAlignmentsSummary.status === "mismatches"
                          ? p.isDark
                            ? "text-rose-300"
                            : "text-rose-800"
                          : p.textPrimary
                    }`}
                  >
                    Saved Verification:{" "}
                    {savedAlignmentsSummary.status === "verified"
                      ? "Verified"
                      : savedAlignmentsSummary.status === "mismatches"
                        ? "Mismatches"
                        : "Attached"}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleLogVerificationToNote}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${p.buttonSecondary}`}
                    title="Log verification verdict & live QC embed to Today's Note"
                  >
                    {loggedNotice ? (
                      <Check
                        className={`h-3 w-3 ${
                          p.isDark ? "text-emerald-400" : "text-emerald-700"
                        }`}
                      />
                    ) : (
                      <BookPlus className="h-3 w-3" />
                    )}
                    {loggedNotice ? "Logged" : "Log to Today's Note"}
                  </button>
                  <button
                    type="button"
                    onClick={handleClearAttached}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${p.buttonSecondary}`}
                    title="Remove all attached alignments from construct"
                  >
                    <Trash2 className="h-3 w-3" />
                    Clear attached
                  </button>
                </div>
              </div>
              <p className={`text-[11px] ${p.textSecondary}`}>
                {savedAlignmentsSummary.alignments.length} attached read
                {savedAlignmentsSummary.alignments.length === 1 ? "" : "s"} (
                {savedAlignmentsSummary.passedCount} passed) ·{" "}
                {savedAlignmentsSummary.variants.length} variant
                {savedAlignmentsSummary.variants.length === 1 ? "" : "s"}. Drop
                raw .ab1 traces to re-inspect electropherograms.
              </p>
            </div>

            {/* Per-Read Coverage & Identity List */}
            <div className={`rounded-lg border ${p.border} overflow-hidden`}>
              <div
                className={`flex items-center justify-between border-b px-2.5 py-1.5 ${p.border} ${p.surface}`}
              >
                <span className="text-[11px] font-semibold">
                  Attached Sequencing Reads
                </span>
                <span
                  className={`font-mono text-[11px] tabular-nums ${p.textMuted}`}
                >
                  {savedAlignmentsSummary.alignments.length}
                </span>
              </div>
              <div className={`divide-y ${p.divider}`}>
                {savedAlignmentsSummary.alignments.map((aln, idx) => (
                  <button
                    key={`${aln.id}-${idx}`}
                    type="button"
                    onClick={() => {
                      const wraps =
                        aln.wrapsOrigin ??
                        (construct.topology === "circular" && aln.refStart > aln.refEnd);
                      onSelectRange(
                        Math.max(0, aln.refStart),
                        wraps
                          ? Math.max(0, aln.refEnd)
                          : Math.min(
                              construct.sequence.length,
                              Math.max(aln.refStart + 1, aln.refEnd)
                            )
                      );
                    }}
                    className={`flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors ${p.surfaceHover}`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[11px] font-semibold">
                          {aln.readName}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[11px] uppercase ${p.badgeNeutral}`}
                        >
                          {aln.readFormat}
                        </span>
                      </div>
                      <div
                        className={`mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums ${p.textMuted}`}
                      >
                        <span>
                          {aln.refStart + 1}..{aln.refEnd} bp (
                          {aln.strand === 1 ? "+" : "−"})
                        </span>
                        <span>{aln.identityPercent.toFixed(1)}% id</span>
                        <span>{aln.alignedLength} bp</span>
                        {aln.meanQuality !== undefined && (
                          <span>Q{aln.meanQuality.toFixed(0)}</span>
                        )}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                        aln.passed
                          ? p.isDark
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-emerald-50 text-emerald-800 border border-emerald-200"
                          : p.isDark
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-rose-50 text-rose-800 border border-rose-200"
                      }`}
                    >
                      {aln.passed
                        ? "Pass"
                        : aln.variants.length > 0
                          ? `${aln.variants.length} diff`
                          : "Mixed Peaks"}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Saved Variant Impact List */}
            {savedAlignmentsSummary.variants.length > 0 && (
              <div className={`rounded-lg border ${p.border} overflow-hidden`}>
                <div
                  className={`flex items-center justify-between border-b px-2.5 py-1.5 ${p.border} ${p.surface}`}
                >
                  <span className="text-[11px] font-semibold">
                    Saved Variant Calls
                  </span>
                  <span
                    className={`font-mono text-[11px] tabular-nums ${p.textMuted}`}
                  >
                    {savedAlignmentsSummary.variants.length}
                  </span>
                </div>
                <div className={`divide-y ${p.divider}`}>
                  {savedAlignmentsSummary.variants.map((v, idx) => {
                    const badge = impactBadge(v.impact, p.isDark);
                    return (
                      <button
                        key={`${v.id}-${idx}`}
                        type="button"
                        onClick={() => {
                          const wraps =
                            construct.topology === "circular" && v.refPos > v.refEnd;
                          onSelectRange(
                            Math.max(0, v.refPos),
                            wraps
                              ? Math.max(0, v.refEnd)
                              : Math.min(
                                  construct.sequence.length,
                                  Math.max(v.refPos + 1, v.refEnd)
                                )
                          );
                        }}
                        className={`flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors ${p.surfaceHover}`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                            {v.aaChange && (
                              <span
                                className={`font-mono text-xs font-bold ${
                                  p.isDark ? "text-rose-400" : "text-rose-700"
                                }`}
                              >
                                {v.aaChange}
                              </span>
                            )}
                            {v.featureName && (
                              <span
                                className={`truncate text-[11px] ${p.textMuted}`}
                              >
                                in {v.featureName}
                              </span>
                            )}
                          </div>
                          <div
                            className={`mt-0.5 flex items-center gap-2 font-mono text-[11px] tabular-nums ${p.textMuted}`}
                          >
                            <span>Pos {v.refPos + 1} bp</span>
                            <span className={p.textPrimary}>
                              {v.refBase || "—"} → {v.readBase || "—"}
                            </span>
                            {v.quality !== undefined && (
                              <span>Q{v.quality}</span>
                            )}
                          </div>
                        </div>
                        <ChevronRight
                          className={`h-3.5 w-3.5 shrink-0 ${p.textMuted}`}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="py-6 text-center space-y-1">
            <p className={`text-xs font-medium ${p.textSecondary}`}>
              Ready to verify {construct.name}
            </p>
            <p className={`text-[11px] ${p.textMuted}`}>
              Upload Sanger chromatograms or Plasmidsaurus Nanopore reads, or
              click a demo button above.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
