import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  FileUp,
  GitMerge,
  Layers,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  assembleSangerContig,
  complement,
  contigToConstruct,
  detectMixedPeaks,
  parseTrace,
  reverseComplement,
  serializeConstruct,
  type Ab1TraceData,
  type AlignmentResult,
  type AlignmentVariant,
  type AssembledContig,
  type BaseChannel,
  type Construct,
  type ContigAssemblyMode,
  type ContigConflict,
  type ContigReadPlacement,
  type SangerContigReport,
  type VariantCall,
} from "@pstash/bio-core";
import {
  ChromatogramCanvas,
  type ChromatogramCanvasHandle,
  type ChromatogramMixedPeak,
} from "../../canvas";
import { copyToClipboard, downloadTextFile, getPanelPalette, isDnaConstruct } from "./panelTheme";

const CHANNELS: BaseChannel[] = ["A", "C", "G", "T"];

const CHANNEL_COMPLEMENT: Record<BaseChannel, BaseChannel> = {
  A: "T",
  T: "A",
  C: "G",
  G: "C",
};

const COMPLEMENT_IUPAC: Readonly<Record<string, string>> = {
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

const DEMO_FALLBACK_CIRCULAR_SEQ =
  "GTGCACCTGACTCCTGAGGAGAAGTCTGCCGTTACTGCCCTGTGGGGCAAGGTGAACGTGGATGAAGTTGGTGGTGAGGCCCTGGGCAG" +
  "GCTGCTGGTGGTCTACCCTTGGACCCAGAGGTTCTTTGAGTCCTTTGGGGATCTGTCCACTCCTGATGCTGTTATGGGCAACCCTAAG" +
  "GTGAAGGCTCATGGCAAGAAAGTGCTCGGTGCCTTTAGTGATGGCCTGGCTCACCTGGACAACCTCAAGGGCACCTTTGCCACACTGA" +
  "GTGAGCTGCACTGTGACAAGCTGCACGTGGATCCTGAGAACTTCAGGCTCCTGGGCAACGTGCTGGTCTGTGTGCTGGCCCATCACTT" +
  "TGGCAAAGAATTCACCCCACCAGTGCAGGCTGCCTATCAGAAAGTGGTGGCTGGTGTGGCTAATGCCCTGGCCCACAAGTATCACTAA" +
  "GGTACCTAGGCCTGATCAAGAGCTCGAATTCCAGTGTGCTGGAATTCGCCCTT";

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function synthesizeAb1FromCircularSegment(opts: {
  fileName: string;
  sampleName: string;
  segmentSeq: string;
  strand: 1 | -1;
  snpLocalIdx?: number;
  snpAltBase?: BaseChannel;
}): Ab1TraceData {
  const { fileName, sampleName, segmentSeq, strand, snpLocalIdx, snpAltBase } = opts;
  const fwdCore = segmentSeq.toUpperCase().replace(/[^ACGT]/g, "A").split("");
  if (
    snpLocalIdx !== undefined &&
    snpAltBase &&
    snpLocalIdx >= 0 &&
    snpLocalIdx < fwdCore.length
  ) {
    fwdCore[snpLocalIdx] = snpAltBase;
  }

  const orientedCore =
    strand === -1 ? reverseComplement(fwdCore.join(""), false) : fwdCore.join("");

  // Short low-Q 5' and 3' ends for realistic Mott trimming
  const lead = "ATGCNTAGCTGA";
  const tail = "GCTAGCNATCGA";
  const fullSeq = lead + orientedCore + tail;
  const nBases = fullSeq.length;

  const spacing = fullSeq.length > 1000 ? 8 : 10;
  const totalSamples = nBases * spacing + 20;
  const traces: Record<BaseChannel, number[]> = {
    A: new Array<number>(totalSamples).fill(15),
    C: new Array<number>(totalSamples).fill(15),
    G: new Array<number>(totalSamples).fill(15),
    T: new Array<number>(totalSamples).fill(15),
  };
  const peakLocations: number[] = [];
  const qualities: number[] = [];
  const sigma = spacing >= 10 ? 2.1 : 1.7;

  for (let i = 0; i < nBases; i++) {
    const center = 10 + i * spacing;
    peakLocations.push(center);
    const isTrimZone = i < lead.length || i >= nBases - tail.length;
    const q = isTrimZone ? 7 + (i % 5) : 45 + ((i * 7) % 10);
    qualities.push(q);

    const base: BaseChannel =
      fullSeq[i] === "A" || fullSeq[i] === "C" || fullSeq[i] === "G" || fullSeq[i] === "T"
        ? (fullSeq[i] as BaseChannel)
        : "A";
    const amp = isTrimZone ? 380 : 1450 + ((i * 67) % 320);

    for (
      let s = Math.max(0, center - 8);
      s <= Math.min(totalSamples - 1, center + 8);
      s++
    ) {
      const dx = s - center;
      const g = Math.exp(-(dx * dx) / (2 * sigma * sigma));
      traces[base][s] = Math.round(traces[base][s] + amp * g);
      for (const ch of CHANNELS) {
        if (ch !== base) {
          traces[ch][s] = Math.round(
            traces[ch][s] + (isTrimZone ? 90 : 24) * g,
          );
        }
      }
    }
  }

  return {
    fileName,
    sampleName,
    sequence: fullSeq,
    qualities,
    peakLocations,
    traces,
    channelOrder: ["G", "A", "T", "C"],
    trimStart: lead.length,
    trimEnd: nBases - tail.length,
    meanQuality: 47.4,
  };
}

function buildDemoCircularContigTraces(
  construct: Construct | null,
): Ab1TraceData[] {
  const sourceSeq =
    construct && isDnaConstruct(construct) && construct.sequence.length >= 160
      ? construct.sequence.toUpperCase().replace(/[^ACGT]/g, "A")
      : DEMO_FALLBACK_CIRCULAR_SEQ;
  const L = sourceSeq.length;
  const circ = sourceSeq + sourceSeq;

  // 4 overlapping reads covering 100% of the circle including across bp 1 origin
  const q1 = Math.floor(L * 0.72);
  const q2 = Math.floor(L * 0.94);
  const q3 = Math.floor(L * 0.24);
  const q4 = Math.floor(L * 0.48);

  const overlap = Math.max(45, Math.min(110, Math.floor(L * 0.14)));
  const seg1Len = Math.min(L - 10, Math.ceil(L * 0.36) + overlap);
  const seg2Len = Math.min(L - 10, Math.ceil(L * 0.36) + overlap);
  const seg3Len = Math.min(L - 10, Math.ceil(L * 0.34) + overlap);
  const seg4Len = Math.min(L - 10, Math.ceil(L * 0.34) + overlap);

  // Place 1 high-Q strand disagreement / SNP right near origin (bp ~18 on plasmid)
  const mutContigPos = Math.min(L - 1, Math.max(8, Math.min(22, Math.floor(L * 0.05))));
  const origBase = sourceSeq[mutContigPos];
  const altBase: BaseChannel =
    origBase === "A" ? "G" : origBase === "G" ? "A" : origBase === "C" ? "T" : "C";

  // Read 2 spans from q2 across origin into mutContigPos -> local offset inside seg2
  const seg2MutOffset = mod(mutContigPos - q2, L);
  const slug = (construct?.name || "DemoPlasmid").replace(/[^a-zA-Z0-9_-]/g, "_");

  return [
    synthesizeAb1FromCircularSegment({
      fileName: `${slug}_Ori_Fwd_01.ab1`,
      sampleName: `${slug}_Ori_Fwd_01`,
      segmentSeq: circ.slice(q1, q1 + seg1Len),
      strand: 1,
    }),
    synthesizeAb1FromCircularSegment({
      fileName: `${slug}_Ori_Rev_02.ab1`,
      sampleName: `${slug}_Ori_Rev_02`,
      segmentSeq: circ.slice(q2, q2 + seg2Len),
      strand: -1,
      snpLocalIdx: seg2MutOffset < seg2Len ? seg2MutOffset : undefined,
      snpAltBase: altBase,
    }),
    synthesizeAb1FromCircularSegment({
      fileName: `${slug}_Mid_Fwd_03.ab1`,
      sampleName: `${slug}_Mid_Fwd_03`,
      segmentSeq: circ.slice(q3, q3 + seg3Len),
      strand: 1,
    }),
    synthesizeAb1FromCircularSegment({
      fileName: `${slug}_Tail_Rev_04.ab1`,
      sampleName: `${slug}_Tail_Rev_04`,
      segmentSeq: circ.slice(q4, q4 + seg4Len),
      strand: -1,
    }),
  ];
}

interface OrientedTrackData {
  placement: ContigReadPlacement;
  displayTrace: Ab1TraceData;
  alignment: AlignmentResult;
  variants: AlignmentVariant[];
  mixedPeaks: ChromatogramMixedPeak[];
  displayReadPosAtContigPos: (contigPos: number) => number | null;
}

function orientTraceForContigTrack(
  rawTrace: Ab1TraceData,
  placement: ContigReadPlacement,
  contig: AssembledContig,
): OrientedTrackData {
  const n = rawTrace.sequence.length;
  const maxSample = Math.max(
    1,
    ...CHANNELS.map((c) => (rawTrace.traces[c]?.length ?? 1) - 1),
  );

  let displayTrace: Ab1TraceData;
  if (placement.strand === 1) {
    displayTrace = rawTrace;
  } else {
    const compSeq = rawTrace.sequence
      .split("")
      .reverse()
      .map((ch) => COMPLEMENT_IUPAC[ch.toUpperCase()] ?? complement(ch))
      .join("");
    const revQuals = [...rawTrace.qualities].reverse();
    const revPeaks = rawTrace.peakLocations
      .map((pk) => Math.max(0, maxSample - pk))
      .reverse();
    const flippedTraces: Record<BaseChannel, number[]> = {
      A: [],
      C: [],
      G: [],
      T: [],
    };
    for (const ch of CHANNELS) {
      const targetCh = CHANNEL_COMPLEMENT[ch];
      flippedTraces[targetCh] = [...(rawTrace.traces[ch] ?? [])].reverse();
    }
    const newTrimStart = Math.max(0, n - placement.trimEnd);
    const newTrimEnd = Math.max(newTrimStart, n - placement.trimStart);
    displayTrace = {
      ...rawTrace,
      sequence: compSeq,
      qualities: revQuals,
      peakLocations: revPeaks,
      traces: flippedTraces,
      trimStart: newTrimStart,
      trimEnd: newTrimEnd,
    };
  }

  const displayReadPosAtContigPos = (contigPos: number): number | null => {
    const rawPos = placement.rawReadPosByContigPos[contigPos];
    if (rawPos === undefined || rawPos < 0 || rawPos >= n) return null;
    return placement.strand === 1 ? rawPos : n - 1 - rawPos;
  };

  // Build contig-ordered AlignmentResult mapped onto displayTrace 5'->3' coordinates
  const contigLen = contig.sequence.length;
  const coveredContigPositions: number[] = [];
  if (contigLen > 0) {
    const spanLen = placement.wrapsOrigin
      ? contigLen - placement.contigStart + placement.contigEnd
      : Math.max(0, placement.contigEnd - placement.contigStart);
    for (let step = 0; step < spanLen; step++) {
      const pos = (placement.contigStart + step) % contigLen;
      if (displayReadPosAtContigPos(pos) !== null) {
        coveredContigPositions.push(pos);
      }
    }
  }

  let firstDispIdx = 0;
  let lastDispIdx = Math.max(0, displayTrace.sequence.length);
  const alignedRefChars: string[] = [];
  const alignedReadChars: string[] = [];
  const matchChars: string[] = [];
  const trackVariants: AlignmentVariant[] = [];

  if (coveredContigPositions.length > 0) {
    firstDispIdx = displayReadPosAtContigPos(coveredContigPositions[0]) ?? 0;
    const lastPos = coveredContigPositions[coveredContigPositions.length - 1];
    lastDispIdx = Math.min(
      displayTrace.sequence.length,
      (displayReadPosAtContigPos(lastPos) ?? firstDispIdx) + 1,
    );
    let prevDisp = firstDispIdx - 1;
    for (const cPos of coveredContigPositions) {
      const dispIdx = displayReadPosAtContigPos(cPos)!;
      // Include any local read insertions between covered contig positions
      for (let gapIdx = prevDisp + 1; gapIdx < dispIdx; gapIdx++) {
        const rb = displayTrace.sequence[gapIdx]?.toUpperCase() || "N";
        alignedRefChars.push("-");
        alignedReadChars.push(rb);
        matchChars.push(" ");
      }
      const refB = contig.sequence[cPos]?.toUpperCase() || "N";
      const readB = displayTrace.sequence[dispIdx]?.toUpperCase() || "N";
      alignedRefChars.push(refB);
      alignedReadChars.push(readB);
      matchChars.push(refB === readB ? "|" : ".");
      if (refB !== readB) {
        trackVariants.push({
          id: `${placement.readName}-c-${cPos}`,
          refPos: cPos,
          refEnd: cPos + 1,
          readPos: dispIdx,
          refBase: refB,
          readBase: readB,
          type: "substitution",
          impact: "non_coding",
          quality: displayTrace.qualities[dispIdx],
        });
      }
      prevDisp = dispIdx;
    }
  }

  let mixedPeaks: ChromatogramMixedPeak[] = [];
  try {
    const mp = detectMixedPeaks(displayTrace);
    mixedPeaks = mp.peaks.map((p) => ({
      readPos: p.readPos,
      sampleIndex: p.sampleIndex,
      primaryBase: p.primaryBase,
      secondaryBase: p.secondaryBase,
      iupacCode: p.iupacCode,
      secondaryRatio: p.secondaryRatio,
    }));
  } catch {
    mixedPeaks = [];
  }

  const alignment: AlignmentResult = {
    readName: placement.readName,
    strand: 1,
    refStart: placement.contigStart,
    refEnd: placement.contigEnd,
    wrapsOrigin: placement.wrapsOrigin,
    readStart: firstDispIdx,
    readEnd: Math.max(firstDispIdx, lastDispIdx),
    alignedRef: alignedRefChars.join(""),
    alignedRead: alignedReadChars.join(""),
    matchLine: matchChars.join(""),
    score: Math.round(placement.identityToConsensus * 10),
    identityPercent: placement.identityToConsensus,
    matches: matchChars.filter((c) => c === "|").length,
    mismatches: trackVariants.length,
    insertions: 0,
    deletions: 0,
    variants: trackVariants,
  };

  return {
    placement,
    displayTrace,
    alignment,
    variants: trackVariants,
    mixedPeaks,
    displayReadPosAtContigPos,
  };
}

export interface ContigAssemblyViewProps {
  construct: Construct | null;
  theme: "dark" | "light";
  colorBlindSafe?: boolean;
  /** Traces staged in store when user dropped .ab1 files with no active plasmid. */
  pendingContigTraces?: Ab1TraceData[];
  /** Traces already loaded inside Verify sub-mode for quick transfer. */
  loadedVerifyTraces?: Ab1TraceData[];
  onSelectRange: (start: number, end: number) => void;
  onCreateConstruct?: (construct: Construct) => void;
  onClearPendingContigTraces?: () => void;
  onExportConstruct?: (construct: Construct, format: "gb" | "fasta") => void;
}

export const ContigAssemblyView: React.FC<ContigAssemblyViewProps> = ({
  construct,
  theme,
  colorBlindSafe = false,
  pendingContigTraces = [],
  loadedVerifyTraces = [],
  onSelectRange,
  onCreateConstruct,
  onClearPendingContigTraces,
  onExportConstruct,
}) => {
  const p = getPanelPalette(theme);
  const hasDnaReference = Boolean(construct && isDnaConstruct(construct));

  const [assemblyMode, setAssemblyMode] = useState<ContigAssemblyMode>("auto");
  const [compareToActive, setCompareToActive] = useState<boolean>(hasDnaReference);
  const [mottCutoff, setMottCutoff] = useState<number>(0.05);
  const [minOverlap, setMinOverlap] = useState<number>(20);
  const [traces, setTraces] = useState<Ab1TraceData[]>(() =>
    pendingContigTraces.length > 0 ? [...pendingContigTraces] : [],
  );
  const [isDragging, setIsDragging] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedContigPos, setSelectedContigPos] = useState<number | null>(null);
  const [createdNotice, setCreatedNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chromRefs = useRef<Map<number, ChromatogramCanvasHandle>>(new Map());
  const prevPendingLenRef = useRef<number>(pendingContigTraces.length);

  // Sync default compare checkbox if construct switches from null -> DNA or DNA -> protein
  useEffect(() => {
    setCompareToActive(hasDnaReference);
  }, [construct?.id, hasDnaReference]);

  // Auto-pick up newly staged pendingContigTraces from global drag-and-drop
  useEffect(() => {
    if (
      pendingContigTraces.length > 0 &&
      (traces.length === 0 || pendingContigTraces.length !== prevPendingLenRef.current)
    ) {
      setTraces((prev) => {
        const map = new Map<string, Ab1TraceData>();
        for (const t of prev) map.set((t.fileName || t.sampleName || "").toLowerCase(), t);
        for (const t of pendingContigTraces) map.set((t.fileName || t.sampleName || "").toLowerCase(), t);
        return Array.from(map.values());
      });
    }
    prevPendingLenRef.current = pendingContigTraces.length;
  }, [pendingContigTraces, traces.length]);

  const handleLoadFiles = async (fileList: FileList | File[]) => {
    setErrorMsg(null);
    setCreatedNotice(null);
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const parsed: Ab1TraceData[] = [];
    try {
      for (const file of files) {
        const buf = await file.arrayBuffer();
        const t = parseTrace(new Uint8Array(buf), file.name);
        parsed.push(t);
      }
      setTraces((prev) => {
        const map = new Map<string, Ab1TraceData>();
        for (const item of prev) map.set((item.fileName || item.sampleName || "").toLowerCase(), item);
        for (const item of parsed) map.set((item.fileName || item.sampleName || "").toLowerCase(), item);
        return Array.from(map.values());
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunDemoCircularContig = () => {
    setErrorMsg(null);
    setCreatedNotice(null);
    const demoTraces = buildDemoCircularContigTraces(construct);
    setTraces(demoTraces);
    if (hasDnaReference) {
      setCompareToActive(true);
    }
  };

  const handleUseVerifyTraces = () => {
    if (loadedVerifyTraces.length === 0) return;
    setErrorMsg(null);
    setCreatedNotice(null);
    setTraces((prev) => {
      const map = new Map<string, Ab1TraceData>();
      for (const t of prev) map.set((t.fileName || t.sampleName || "").toLowerCase(), t);
      for (const t of loadedVerifyTraces) map.set((t.fileName || t.sampleName || "").toLowerCase(), t);
      return Array.from(map.values());
    });
  };

  const contigEval = useMemo<{ report: SangerContigReport | null; error: string | null }>(() => {
    if (traces.length === 0) return { report: null, error: null };
    try {
      const effectiveMode: ContigAssemblyMode =
        assemblyMode === "reference_guided" && !hasDnaReference ? "de_novo" : assemblyMode;
      const refForAssembly =
        effectiveMode === "reference_guided" || (compareToActive && hasDnaReference)
          ? construct ?? undefined
          : undefined;
      const report = assembleSangerContig(traces, {
        mode: effectiveMode,
        reference: refForAssembly,
        errorProbCutoff: Math.max(0.0001, Math.min(0.5, mottCutoff)),
        retrimWithMott: true,
        minOverlap: Math.max(8, Math.round(minOverlap)),
        contigName: construct ? `${construct.name}_contig` : "Sanger_Contig",
      });
      return { report, error: null };
    } catch (err) {
      return {
        report: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [traces, assemblyMode, compareToActive, hasDnaReference, construct, mottCutoff, minOverlap]);

  const contigReport = contigEval.report;
  const primaryContig = contigReport?.primaryContig ?? null;
  const refComparison = contigReport?.referenceComparison ?? null;

  const orientedTracks = useMemo<OrientedTrackData[]>(() => {
    if (!primaryContig) return [];
    return primaryContig.reads
      .map((placement) => {
        const raw = traces[placement.traceIndex];
        if (!raw) return null;
        return orientTraceForContigTrack(raw, placement, primaryContig);
      })
      .filter((x): x is OrientedTrackData => x !== null);
  }, [primaryContig, traces]);

  // Select first conflict or variant automatically when assembly succeeds
  useEffect(() => {
    if (!primaryContig) {
      setSelectedContigPos(null);
      return;
    }
    const firstConflict = primaryContig.conflicts[0]?.contigPos;
    const firstVariant = refComparison?.variants[0]?.refPos;
    const target = firstConflict ?? firstVariant ?? 0;
    setSelectedContigPos((prev) =>
      prev !== null && prev < primaryContig.sequence.length ? prev : target,
    );
  }, [primaryContig?.id]);

  // Synchronously jump ALL covering ChromatogramCanvas tracks + active construct selection to a contig coordinate!
  const focusContigPosition = useCallback(
    (contigPos: number, refPosOpt?: number) => {
      if (!primaryContig || primaryContig.sequence.length === 0) return;
      const cLen = primaryContig.sequence.length;
      const clampedContig = ((Math.floor(contigPos) % cLen) + cLen) % cLen;
      setSelectedContigPos(clampedContig);

      // Select locus on active construct when reference comparison is active
      if (hasDnaReference && construct) {
        const targetRef =
          refPosOpt !== undefined
            ? refPosOpt
            : clampedContig < construct.sequence.length
              ? clampedContig
              : undefined;
        if (targetRef !== undefined && targetRef >= 0 && targetRef < construct.sequence.length) {
          onSelectRange(targetRef, Math.min(construct.sequence.length, targetRef + 1));
        }
      }

      // Scroll every covering chromatogram track right to that base
      window.requestAnimationFrame(() => {
        for (const trk of orientedTracks) {
          const dispIdx = trk.displayReadPosAtContigPos(clampedContig);
          if (dispIdx !== null) {
            chromRefs.current.get(trk.placement.traceIndex)?.scrollToBase(dispIdx);
          }
        }
      });
    },
    [primaryContig, hasDnaReference, construct, onSelectRange, orientedTracks],
  );

  const handleOpenAsConstruct = () => {
    if (!primaryContig || !onCreateConstruct) return;
    const built = contigToConstruct(primaryContig, {
      name: primaryContig.name,
      transferFeaturesFrom: hasDnaReference && construct ? construct : undefined,
      reference: hasDnaReference && construct ? construct : undefined,
    });
    onCreateConstruct(built);
    onClearPendingContigTraces?.();
    setCreatedNotice(`Opened "${built.name}" (${built.sequence.length.toLocaleString()} bp)`);
  };

  const handleExportContig = (format: "gb" | "fasta") => {
    if (!primaryContig) return;
    const built = contigToConstruct(primaryContig, {
      name: primaryContig.name,
      transferFeaturesFrom: hasDnaReference && construct ? construct : undefined,
      reference: hasDnaReference && construct ? construct : undefined,
    });
    if (onExportConstruct) {
      onExportConstruct(built, format);
      return;
    }
    const payload = serializeConstruct(built, format === "gb" ? "genbank" : "fasta");
    const safeName = built.name.replace(/[^a-zA-Z0-9._-]+/g, "_") || "contig";
    downloadTextFile(
      typeof payload === "string" ? payload : new TextDecoder().decode(payload),
      `${safeName}.${format === "gb" ? "gb" : "fasta"}`,
    );
  };

  // Consensus ±12 bp context strip around focused locus
  const consensusWindow = useMemo(() => {
    if (!primaryContig || selectedContigPos === null || primaryContig.sequence.length === 0) {
      return null;
    }
    const seq = primaryContig.sequence;
    const L = seq.length;
    const radius = 12;
    const bases: Array<{ pos: number; base: string; isCenter: boolean; depth: number; q: number }> = [];
    for (let d = -radius; d <= radius; d++) {
      const pos =
        primaryContig.topology === "circular"
          ? mod(selectedContigPos + d, L)
          : selectedContigPos + d;
      if (pos < 0 || pos >= L) continue;
      bases.push({
        pos,
        base: seq[pos] ?? "N",
        isCenter: d === 0,
        depth: primaryContig.depthByBase[pos] ?? 0,
        q: primaryContig.consensusQualities[pos] ?? 0,
      });
    }
    return bases;
  }, [primaryContig, selectedContigPos]);

  const conflictPosSet = useMemo(() => {
    const s = new Set<number>();
    if (primaryContig) {
      for (const c of primaryContig.conflicts) s.add(c.contigPos);
    }
    return s;
  }, [primaryContig]);

  const verdictBadge = useMemo(() => {
    if (!refComparison) return null;
    if (refComparison.status === "verified") {
      return {
        label: "VERIFIED",
        cls: p.isDark
          ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-300"
          : "border-emerald-300 bg-emerald-50 text-emerald-900",
      };
    }
    if (refComparison.status === "mismatches") {
      return {
        label: "MISMATCHES",
        cls: p.isDark
          ? "border-rose-500/35 bg-rose-500/12 text-rose-300"
          : "border-rose-300 bg-rose-50 text-rose-900",
      };
    }
    return {
      label: "LOW COVERAGE",
      cls: p.isDark
        ? "border-amber-500/35 bg-amber-500/12 text-amber-300"
        : "border-amber-300 bg-amber-50 text-amber-900",
    };
  }, [refComparison, p.isDark]);

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {/* Controls & Dropzone */}
      <div className={`border-b ${p.border} px-3 py-2.5 space-y-2`}>
        {/* Mode Pills */}
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="inline-flex rounded-md border p-0.5 text-[11px] font-medium gap-0.5 border-white/10">
            {(
              [
                { id: "auto", label: "Auto" },
                { id: "reference_guided", label: "Reference-Guided" },
                { id: "de_novo", label: "De Novo" },
              ] as const
            ).map((opt) => {
              const disabled = opt.id === "reference_guided" && !hasDnaReference;
              const active = assemblyMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  title={disabled ? "Open a DNA plasmid to enable Reference-Guided mode" : undefined}
                  onClick={() => setAssemblyMode(opt.id)}
                  className={`rounded px-2 py-0.5 text-[11px] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    active ? p.chipActive : p.chipInactive
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleRunDemoCircularContig}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer ${p.buttonSecondary}`}
            title="Synthesize 4 overlapping +1/-1 Sanger .ab1 reads spanning origin bp 1 with 1 conflict"
          >
            <Sparkles className="h-3 w-3 text-cyan-400" />
            Demo Circular Contig
          </button>
        </div>

        {/* Comparison & Parameters Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <label
            className={`inline-flex items-center gap-1.5 ${
              hasDnaReference ? "cursor-pointer" : "opacity-50 cursor-not-allowed"
            }`}
          >
            <input
              type="checkbox"
              checked={compareToActive && hasDnaReference}
              disabled={!hasDnaReference}
              onChange={(e) => setCompareToActive(e.target.checked)}
              className="rounded border-slate-500"
            />
            <span>Compare to Active Plasmid</span>
          </label>

          <div className="flex items-center gap-2 font-mono">
            <label className="inline-flex items-center gap-1">
              <span className={p.textMuted}>Mott p</span>
              <input
                type="number"
                step={0.01}
                min={0.001}
                max={0.5}
                value={mottCutoff}
                onChange={(e) => setMottCutoff(Number(e.target.value) || 0.05)}
                className={`w-14 rounded px-1.5 py-0.5 text-[11px] ${p.input}`}
                aria-label="Mott error cutoff"
              />
            </label>
            <label className="inline-flex items-center gap-1">
              <span className={p.textMuted}>Min overlap</span>
              <input
                type="number"
                step={5}
                min={8}
                max={200}
                value={minOverlap}
                onChange={(e) => setMinOverlap(Number(e.target.value) || 20)}
                className={`w-14 rounded px-1.5 py-0.5 text-[11px] ${p.input}`}
                aria-label="Min overlap bp"
              />
            </label>
          </div>
        </div>

        {/* Dropzone */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".ab1,.abi,.fsa,.scf,.ztr"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              void handleLoadFiles(e.target.files);
              e.target.value = "";
            }
          }}
        />
        <div
          role="button"
          tabIndex={0}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (e.dataTransfer.files?.length) {
              void handleLoadFiles(e.dataTransfer.files);
            }
          }}
          className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2 transition-colors ${
            isDragging
              ? "border-cyan-400 bg-cyan-500/10"
              : `${p.border} ${p.surface} ${p.surfaceHover}`
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <FileUp className={`h-4 w-4 shrink-0 ${p.textMuted}`} />
            <div className="min-w-0">
              <div className="truncate text-[11px] font-medium">
                Drop 1..N Sanger traces (.ab1, .abi, .fsa, .scf, .ztr)
              </div>
              <div className={`text-[10.5px] ${p.textMuted}`}>
                {traces.length > 0
                  ? `${traces.length} trace${traces.length === 1 ? "" : "s"} queued`
                  : "Supports Fwd/Rev OLC de novo closure & reference-guided assembly"}
              </div>
            </div>
          </div>
          {traces.length > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setTraces([]);
                onClearPendingContigTraces?.();
                setErrorMsg(null);
                setCreatedNotice(null);
              }}
              title="Clear contig traces"
              className={`shrink-0 rounded p-1 cursor-pointer ${p.buttonGhost}`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {loadedVerifyTraces.length > 0 && (
          <button
            type="button"
            onClick={handleUseVerifyTraces}
            className={`w-full inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer ${p.buttonSecondary}`}
          >
            <Layers className="h-3.5 w-3.5" />
            Use loaded verify traces ({loadedVerifyTraces.length})
          </button>
        )}
      </div>

      {/* Main Results & Stacked Chromatograms */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {(errorMsg || contigEval.error) && (
          <div
            role="alert"
            className={`rounded-md border px-2.5 py-2 text-[11px] ${
              p.isDark
                ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                : "border-rose-200 bg-rose-50 text-rose-800"
            }`}
          >
            {errorMsg || contigEval.error}
          </div>
        )}

        {createdNotice && (
          <div
            className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] ${
              p.isDark
                ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                : "border-emerald-300 bg-emerald-50 text-emerald-900"
            }`}
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{createdNotice}</span>
          </div>
        )}

        {contigReport && primaryContig ? (
          <>
            {/* Contig Metrics Card */}
            <div className={`rounded-lg border ${p.border} ${p.surface} p-2.5 space-y-2`}>
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <GitMerge className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                  <span className="truncate text-xs font-semibold">
                    {primaryContig.name}
                  </span>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[10.5px] font-semibold ${
                    primaryContig.isCircularClosed
                      ? p.isDark
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-emerald-100 text-emerald-800"
                      : primaryContig.topology === "circular"
                        ? p.isDark
                          ? "bg-cyan-500/20 text-cyan-300"
                          : "bg-cyan-100 text-cyan-800"
                        : p.badgeNeutral
                  }`}
                >
                  {primaryContig.isCircularClosed
                    ? `Circular · Closed (${primaryContig.circularOverlapBp} bp)`
                    : primaryContig.topology === "circular"
                      ? "Circular"
                      : "Linear"}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono tabular-nums">
                <div className={`rounded border ${p.border} px-2 py-1`}>
                  <div className={`text-[10px] font-sans ${p.textMuted}`}>Length</div>
                  <div className="font-semibold">
                    {primaryContig.sequence.length.toLocaleString()} bp
                  </div>
                </div>
                <div className={`rounded border ${p.border} px-2 py-1`}>
                  <div className={`text-[10px] font-sans ${p.textMuted}`}>Reads</div>
                  <div className="font-semibold">
                    {contigReport.placedTraces}/{contigReport.totalTraces} placed
                  </div>
                </div>
                <div className={`rounded border ${p.border} px-2 py-1`}>
                  <div className={`text-[10px] font-sans ${p.textMuted}`}>Mean Depth</div>
                  <div className="font-semibold">{primaryContig.meanDepth.toFixed(1)}×</div>
                </div>
                <div className={`rounded border ${p.border} px-2 py-1`}>
                  <div className={`text-[10px] font-sans ${p.textMuted}`}>Mean Q</div>
                  <div className="font-semibold">Q{primaryContig.meanQuality.toFixed(0)}</div>
                </div>
                <div className={`rounded border ${p.border} px-2 py-1`}>
                  <div className={`text-[10px] font-sans ${p.textMuted}`}>Gaps</div>
                  <div className="font-semibold">{primaryContig.gaps.length}</div>
                </div>
                <div className={`rounded border ${p.border} px-2 py-1`}>
                  <div className={`text-[10px] font-sans ${p.textMuted}`}>Conflicts</div>
                  <div
                    className={`font-semibold ${
                      primaryContig.conflicts.length > 0 ? "text-amber-400" : ""
                    }`}
                  >
                    {primaryContig.conflicts.length}
                  </div>
                </div>
              </div>

              {contigReport.unplacedTraces.length > 0 && (
                <div
                  className={`rounded border px-2 py-1.5 text-[10.5px] space-y-0.5 ${
                    p.isDark
                      ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                      : "border-amber-300 bg-amber-50 text-amber-900"
                  }`}
                >
                  <div className="font-semibold">
                    Unplaced Traces ({contigReport.unplacedTraces.length}):
                  </div>
                  {contigReport.unplacedTraces.map((u) => (
                    <div key={`${u.fileName}-${u.traceIndex}`} className="truncate font-mono">
                      {u.readName}: {u.reason}
                    </div>
                  ))}
                </div>
              )}

              {/* Actions: Open Contig as Construct & Export */}
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {onCreateConstruct && (
                  <button
                    type="button"
                    onClick={handleOpenAsConstruct}
                    className={`flex-1 inline-flex items-center justify-center gap-1 rounded-md px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer ${p.buttonPrimary}`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Open Contig as Construct
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleExportContig("gb")}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium cursor-pointer ${p.buttonSecondary}`}
                  title="Export assembled contig as GenBank (.gb)"
                >
                  <Download className="h-3 w-3" />
                  .gb
                </button>
                <button
                  type="button"
                  onClick={() => handleExportContig("fasta")}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium cursor-pointer ${p.buttonSecondary}`}
                  title="Export assembled contig as FASTA (.fasta)"
                >
                  <Download className="h-3 w-3" />
                  .fasta
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void copyToClipboard(primaryContig.sequence)
                  }
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium cursor-pointer ${p.buttonSecondary}`}
                  title="Copy consensus DNA sequence"
                >
                  <Copy className="h-3 w-3" />
                </button>
              </div>
            </div>

            {/* Reference Comparison Verdict Banner */}
            {refComparison && verdictBadge && (
              <div className={`rounded-lg border p-2.5 space-y-1.5 ${verdictBadge.cls}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    {refComparison.passed ? (
                      <ShieldCheck className="h-4 w-4 shrink-0" />
                    ) : (
                      <ShieldAlert className="h-4 w-4 shrink-0" />
                    )}
                    <span className="text-xs font-bold">{verdictBadge.label}</span>
                  </div>
                  <span className="font-mono text-[11px] font-semibold tabular-nums">
                    {refComparison.coveragePercent.toFixed(1)}% cov
                  </span>
                </div>
                <p className="text-[11px] leading-snug opacity-90">
                  {refComparison.summary}
                </p>
              </div>
            )}

            {/* Interactive Contig Coverage Ribbon */}
            <div className={`rounded-lg border ${p.border} ${p.surface} p-2.5 space-y-2`}>
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold">Coverage &amp; Read Tiling</span>
                <span className={`font-mono ${p.textMuted}`}>
                  {primaryContig.coveredPercent.toFixed(1)}% covered · click bar to inspect
                </span>
              </div>

              {/* Coverage Bar + Tiling Tracks (click anywhere to jump all chromatograms!) */}
              <div
                role="slider"
                aria-label="Contig coordinate navigator"
                aria-valuemin={1}
                aria-valuemax={Math.max(1, primaryContig.sequence.length)}
                aria-valuenow={(selectedContigPos ?? 0) + 1}
                tabIndex={0}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const frac = Math.max(
                    0,
                    Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)),
                  );
                  const pos = Math.min(
                    primaryContig.sequence.length - 1,
                    Math.floor(frac * primaryContig.sequence.length),
                  );
                  focusContigPosition(pos);
                }}
                className="relative space-y-1 cursor-pointer select-none py-1"
              >
                {/* Depth heatmap strip */}
                <div className="relative h-3 w-full overflow-hidden rounded bg-slate-800/40">
                  {(() => {
                    const L = Math.max(1, primaryContig.sequence.length);
                    const bins = Math.min(120, L);
                    return Array.from({ length: bins }, (_, b) => {
                      const s = Math.floor((b / bins) * L);
                      const e = Math.max(s + 1, Math.floor(((b + 1) / bins) * L));
                      let maxD = 0;
                      let hasConf = false;
                      for (let k = s; k < e; k++) {
                        if (primaryContig.depthByBase[k] > maxD) maxD = primaryContig.depthByBase[k];
                        if (conflictPosSet.has(k)) hasConf = true;
                      }
                      const fill = hasConf
                        ? "#F59E0B"
                        : maxD === 0
                          ? "rgba(244,63,94,0.45)"
                          : maxD >= 2
                            ? "#10B981"
                            : "#38BDF8";
                      return (
                        <div
                          key={b}
                          style={{
                            position: "absolute",
                            left: `${(b / bins) * 100}%`,
                            width: `${100 / bins + 0.3}%`,
                            top: 0,
                            bottom: 0,
                            backgroundColor: fill,
                          }}
                        />
                      );
                    });
                  })()}
                </div>

                {/* Per-read Fwd (+1) / Rev (-1) tiling bars */}
                <div className="space-y-0.5">
                  {primaryContig.reads.map((r) => {
                    const L = Math.max(1, primaryContig.sequence.length);
                    const segs: Array<[number, number]> = r.wrapsOrigin
                      ? [
                          [r.contigStart, L],
                          [0, r.contigEnd],
                        ]
                      : [[r.contigStart, r.contigEnd]];
                    const barColor = r.strand === 1 ? "bg-indigo-500/80" : "bg-teal-500/80";
                    return (
                      <div
                        key={`${r.readName}-${r.traceIndex}`}
                        className="relative h-2 w-full rounded bg-slate-500/15"
                        title={`${r.readName} (${r.strand === 1 ? "Fwd +1" : "Rev −1"}, ${r.identityToConsensus.toFixed(1)}% id)`}
                      >
                        {segs.map(([s, e], si) => (
                          <div
                            key={si}
                            className={`absolute top-0 bottom-0 rounded ${barColor}`}
                            style={{
                              left: `${(s / L) * 100}%`,
                              width: `${Math.max(1.5, ((e - s) / L) * 100)}%`,
                            }}
                          />
                        ))}
                      </div>
                    );
                  })}
                </div>

                {/* Playhead vertical cursor */}
                {selectedContigPos !== null && primaryContig.sequence.length > 0 && (
                  <div
                    className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-amber-400"
                    style={{
                      left: `${(selectedContigPos / primaryContig.sequence.length) * 100}%`,
                    }}
                  />
                )}
              </div>
            </div>

            {/* Conflict & Reference Variant Navigator */}
            {(primaryContig.conflicts.length > 0 || (refComparison?.variants.length ?? 0) > 0) && (
              <div className={`rounded-lg border ${p.border} overflow-hidden`}>
                <div
                  className={`flex items-center justify-between border-b px-2.5 py-1.5 ${p.border} ${p.surface}`}
                >
                  <span className="text-[11px] font-semibold">
                    Conflicts &amp; Reference Variants
                  </span>
                  <span className={`font-mono text-[11px] ${p.textMuted}`}>
                    {primaryContig.conflicts.length + (refComparison?.variants.length ?? 0)}
                  </span>
                </div>
                <div className={`divide-y ${p.divider} max-h-44 overflow-y-auto`}>
                  {primaryContig.conflicts.map((conf: ContigConflict) => (
                    <button
                      key={conf.id}
                      type="button"
                      onClick={() => focusContigPosition(conf.contigPos, conf.refPos)}
                      className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] cursor-pointer ${p.surfaceHover}`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-amber-500/20 text-amber-400">
                            CONFLICT
                          </span>
                          <span className="font-mono font-semibold">
                            Contig bp {conf.contigPos + 1} ({conf.consensusBase})
                          </span>
                        </div>
                        <div className={`truncate font-mono text-[10.5px] ${p.textMuted}`}>
                          {conf.observations
                            .map((o) => `${o.base}@Q${o.quality}${o.strand === 1 ? "+" : "−"}`)
                            .join(" vs ")}
                        </div>
                      </div>
                      <ChevronRight className={`h-3.5 w-3.5 shrink-0 ${p.textMuted}`} />
                    </button>
                  ))}

                  {refComparison?.variants.map((v: VariantCall) => (
                    <button
                      key={`refvar-${v.id}`}
                      type="button"
                      onClick={() => focusContigPosition(v.refPos, v.refPos)}
                      className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11px] cursor-pointer ${p.surfaceHover}`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-rose-500/20 text-rose-400">
                            {v.impact.toUpperCase()}
                          </span>
                          <span className="font-mono font-semibold">
                            Ref bp {v.refPos + 1}: {v.refBase || "—"} → {v.readBase || "—"}
                          </span>
                          {v.aaChange && (
                            <span className="font-mono text-rose-400 font-bold">
                              {v.aaChange}
                            </span>
                          )}
                        </div>
                      </div>
                      <ChevronRight className={`h-3.5 w-3.5 shrink-0 ${p.textMuted}`} />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Consensus Summary Strip + Stacked Vertically Aligned Chromatograms */}
            <div className="space-y-2">
              {consensusWindow && selectedContigPos !== null && (
                <div className={`rounded-lg border ${p.border} ${p.surface} px-2.5 py-2 space-y-1`}>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold">
                      Consensus Summary @ bp {selectedContigPos + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => focusContigPosition(selectedContigPos)}
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] cursor-pointer ${p.buttonSecondary}`}
                      title="Re-center all tracks on current locus"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Sync Tracks
                    </button>
                  </div>
                  <div className="flex items-center justify-center gap-0.5 overflow-x-auto font-mono text-[11px] py-0.5">
                    {consensusWindow.map((cell) => (
                      <button
                        key={cell.pos}
                        type="button"
                        onClick={() => focusContigPosition(cell.pos)}
                        className={`px-1 rounded cursor-pointer ${
                          cell.isCenter
                            ? "bg-amber-500 text-slate-950 font-bold"
                            : conflictPosSet.has(cell.pos)
                              ? "bg-rose-500/20 text-rose-300 font-semibold"
                              : p.textSecondary
                        }`}
                        title={`bp ${cell.pos + 1} · Depth ${cell.depth}× · Q${cell.q}`}
                      >
                        {cell.base}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {orientedTracks.map((trk) => (
                <div
                  key={`${trk.placement.readName}-${trk.placement.traceIndex}`}
                  className={`rounded-lg border ${p.border} overflow-hidden`}
                >
                  <div
                    className={`flex items-center justify-between gap-2 border-b px-2.5 py-1 ${p.border} ${p.surface} text-[11px]`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          trk.placement.strand === 1
                            ? "bg-indigo-500/20 text-indigo-300"
                            : "bg-teal-500/20 text-teal-300"
                        }`}
                      >
                        {trk.placement.strand === 1 ? "Fwd (+1)" : "Rev (−1 auto-flipped)"}
                      </span>
                      <span className="truncate font-semibold">
                        {trk.placement.readName}
                      </span>
                    </div>
                    <span className={`shrink-0 font-mono text-[10.5px] ${p.textMuted}`}>
                      bp {trk.placement.contigStart + 1}..{trk.placement.contigEnd} ·{" "}
                      {trk.placement.identityToConsensus.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-[190px] w-full">
                    <ChromatogramCanvas
                      ref={(inst) => {
                        if (inst) {
                          chromRefs.current.set(trk.placement.traceIndex, inst);
                        } else {
                          chromRefs.current.delete(trk.placement.traceIndex);
                        }
                      }}
                      trace={trk.displayTrace}
                      alignment={trk.alignment}
                      variants={trk.variants}
                      mixedPeaks={trk.mixedPeaks}
                      referenceSequence={primaryContig.sequence}
                      isPreOriented
                      alignedOffset={0}
                      theme={theme}
                      colorBlindSafe={colorBlindSafe}
                      showQualityBars
                      showTrimRegions
                      showReferenceRow
                      showOverlayControls={false}
                      className="h-full w-full"
                      onBaseClick={(_baseIdx, refPos) => {
                        if (refPos !== undefined && refPos >= 0) {
                          focusContigPosition(refPos);
                        }
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="py-6 text-center space-y-2">
            <p className={`text-xs font-medium ${p.textSecondary}`}>
              Assemble Sanger <code className="font-mono">.ab1</code> Reads into a Contig
            </p>
            <p className={`text-[11px] ${p.textMuted}`}>
              Drop forward &amp; reverse trace files above or click{" "}
              <strong>Demo Circular Contig</strong> to test circular origin closure and stacked
              auto-flipped chromatograms.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
