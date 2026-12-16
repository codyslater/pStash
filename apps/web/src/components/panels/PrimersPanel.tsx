import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Plus,
  Snowflake,
  Sparkles,
  Thermometer,
  Trash2,
  X,
} from "lucide-react";
import {
  analyzeHeteroDimer,
  analyzeSecondaryStructure,
  calculatePairTa,
  calculateTm,
  cleanPastedDna,
  designPcrPrimers,
  exportPrimerOrder,
  reverseComplement,
  scanPrimerBindings,
  type PolymeraseId,
  type Primer,
  type PrimerBindingHit,
  type PrimerOrderEntry,
  type PrimerOrderFormat,
  type PrimerPairResult,
  type SecondaryStructureResult,
} from "@crackgene/bio-core";
import type { InspectorPanelProps } from "./types";
import {
  copyToClipboard,
  downloadTextFile,
  getFeatureSpan,
  getPanelPalette,
  isDnaConstruct,
} from "./panelTheme";
import {
  MetricHelpPopover,
  NonDnaGuard,
  SCIENTIFIC_HELP,
} from "./MetricHelpPopover";

const POLYMERASES: Array<{ id: PolymeraseId; label: string }> = [
  { id: "q5", label: "NEB Q5" },
  { id: "phusion", label: "Phusion" },
  { id: "taq", label: "Taq" },
  { id: "basic", label: "Basic" },
];

const EXPORT_FORMATS: Array<{ id: PrimerOrderFormat; label: string; ext: string }> = [
  { id: "idt_bulk_csv", label: "IDT Bulk CSV", ext: "csv" },
  { id: "idt_bulk_tsv", label: "IDT Bulk TSV", ext: "tsv" },
  { id: "idt_plate", label: "IDT 96-Well Plate CSV", ext: "csv" },
  { id: "twist_csv", label: "Twist Bioscience CSV", ext: "csv" },
  { id: "genscript_csv", label: "GenScript CSV", ext: "csv" },
];

function severityBadgeClass(
  severity: SecondaryStructureResult["severity"],
  isDark: boolean
): string {
  if (severity === "critical") {
    return isDark
      ? "bg-rose-500/20 text-rose-300 border border-rose-500/35"
      : "bg-rose-50 text-rose-800 border border-rose-300";
  }
  if (severity === "warning") {
    return isDark
      ? "bg-amber-500/20 text-amber-300 border border-amber-500/35"
      : "bg-amber-50 text-amber-900 border border-amber-300";
  }
  return isDark
    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/25"
    : "bg-emerald-50 text-emerald-800 border border-emerald-300";
}

function getAnnealingSeq(primer: Primer): string {
  const tail = primer.tailLength ?? 0;
  if (tail > 0 && tail < primer.sequence.length) {
    return primer.sequence.slice(tail);
  }
  return primer.sequence;
}

export const PrimersPanel: React.FC<InspectorPanelProps> = ({
  construct,
  oligos = [],
  selection,
  theme,
  defaultPolymerase,
  onSelectRange,
  onUpdateConstruct,
  onAddPrimer,
}) => {
  const p = getPanelPalette(theme);
  const isDna = isDnaConstruct(construct);

  const [polymerase, setPolymerase] = useState<PolymeraseId>(
    defaultPolymerase ?? "q5"
  );
  const [exportFormat, setExportFormat] =
    useState<PrimerOrderFormat>("idt_bulk_csv");
  const [showAddForm, setShowAddForm] = useState(false);
  const [showFreezer, setShowFreezer] = useState(true);
  const [showAllFreezerHits, setShowAllFreezerHits] = useState(false);
  const [showAllFreezerAmplicons, setShowAllFreezerAmplicons] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const [pairFwdId, setPairFwdId] = useState<string>("");
  const [pairRevId, setPairRevId] = useState<string>("");
  const [designedPairs, setDesignedPairs] = useState<PrimerPairResult[] | null>(
    null
  );
  const [designError, setDesignError] = useState<string | null>(null);
  const [pasteHint, setPasteHint] = useState<string | null>(null);
  const [manualError, setManualError] = useState<string | null>(null);

  // Sync polymerase when defaultPolymerase changes in settings
  useEffect(() => {
    if (defaultPolymerase) {
      setPolymerase(defaultPolymerase);
    }
  }, [defaultPolymerase]);

  // Reset all transient state on construct switch
  useEffect(() => {
    setDesignedPairs(null);
    setDesignError(null);
    setShowAddForm(false);
    setPairFwdId("");
    setPairRevId("");
    setExpandedId(null);
    setPasteHint(null);
    setManualError(null);
    setShowAllFreezerHits(false);
    setShowAllFreezerAmplicons(false);
  }, [construct.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Manual primer form state
  const [newName, setNewName] = useState("");
  const [newSeq, setNewSeq] = useState("");
  const [newStrand, setNewStrand] = useState<1 | -1>(1);
  const [newTailLen, setNewTailLen] = useState("0");

  // Compute live thermodynamics & secondary structures for all construct primers
  const analyzedPrimers = useMemo(() => {
    if (!isDna) return [];
    return construct.primers.map((primer) => {
      const annealSeq = getAnnealingSeq(primer);
      const tmAnneal = calculateTm(annealSeq, { polymerase });
      const tmFull =
        primer.tailLength && primer.tailLength > 0
          ? calculateTm(primer.sequence, { polymerase })
          : tmAnneal;
      const secondary = analyzeSecondaryStructure(primer.sequence, {
        polymerase,
      });
      return {
        primer,
        annealSeq,
        tmAnneal,
        tmFull,
        secondary,
      };
    });
  }, [construct.primers, polymerase, isDna]);

  // Auto-resolve pair for live Ta + Hetero-Dimer calculation.
  // Search ALL construct.primers by ID so picking an opposite-strand primer never snaps back!
  const fwdPrimers = useMemo(
    () => construct.primers.filter((pr) => pr.strand === 1),
    [construct.primers]
  );
  const revPrimers = useMemo(
    () => construct.primers.filter((pr) => pr.strand === -1),
    [construct.primers]
  );

  const selectedFwd = useMemo(
    () =>
      construct.primers.find((pr) => pr.id === pairFwdId) ??
      fwdPrimers[0] ??
      construct.primers[0] ??
      null,
    [construct.primers, pairFwdId, fwdPrimers]
  );

  const selectedRev = useMemo(
    () =>
      construct.primers.find((pr) => pr.id === pairRevId) ??
      revPrimers.find((pr) => pr.id !== selectedFwd?.id) ??
      construct.primers.find((pr) => pr.id !== selectedFwd?.id) ??
      null,
    [construct.primers, pairRevId, revPrimers, selectedFwd]
  );

  const pairAnalysis = useMemo(() => {
    if (!isDna || !selectedFwd || !selectedRev) return null;
    const ta = calculatePairTa(
      getAnnealingSeq(selectedFwd),
      getAnnealingSeq(selectedRev),
      polymerase
    );
    const heteroDimer = analyzeHeteroDimer(
      selectedFwd.sequence,
      selectedRev.sequence,
      { polymerase }
    );
    const isSelfPair = selectedFwd.id === selectedRev.id;
    const isSameStrand = !isSelfPair && selectedFwd.strand === selectedRev.strand;
    return { ta, heteroDimer, isSelfPair, isSameStrand };
  }, [selectedFwd, selectedRev, polymerase, isDna]);

  // Check My Freezer: scan workspace oligos against active construct (0-2 mismatches + 5' tail support + PCR amplicons)
  const freezerScan = useMemo(() => {
    if (!isDna || !oligos || oligos.length === 0 || construct.sequence.length < 12) {
      return { hits: [], amplicons: [] };
    }
    return scanPrimerBindings(construct, oligos, {
      maxMismatches: 2,
      polymerase,
    });
  }, [construct, oligos, polymerase, isDna]);

  const attachedSeqSet = useMemo(
    () => new Set(construct.primers.map((pr) => pr.sequence.toUpperCase())),
    [construct.primers]
  );

  const cleanedNewSeq = useMemo(() => cleanPastedDna(newSeq, true), [newSeq]);

  // Compute live Tm on the ANNEALING region (`slice(tailLen)`), plus Full Tm when a 5' tail is specified
  const manualTmPreview = useMemo(() => {
    if (!isDna) return null;
    const fullSeq = cleanedNewSeq.sequence;
    if (fullSeq.length < 6) return null;
    const parsedTail = Math.max(0, parseInt(newTailLen, 10) || 0);
    const clampedTail = Math.min(Math.max(0, fullSeq.length - 6), parsedTail);
    const annealSeq = fullSeq.slice(clampedTail);
    if (annealSeq.length < 6) return null;
    const annealTm = calculateTm(annealSeq, { polymerase });
    const fullTm =
      clampedTail > 0 ? calculateTm(fullSeq, { polymerase }) : annealTm;
    return {
      fullLength: fullSeq.length,
      tailLength: clampedTail,
      annealLength: annealSeq.length,
      annealTm,
      fullTm,
    };
  }, [cleanedNewSeq.sequence, newTailLen, polymerase, isDna]);

  if (!isDna) {
    return (
      <NonDnaGuard construct={construct} panelName="Primers" theme={theme} />
    );
  }

  const handleAttachFreezerHit = (hit: PrimerBindingHit) => {
    const clean = hit.sequence.toUpperCase();
    if (attachedSeqSet.has(clean)) return;
    const tmRes = calculateTm(clean, { polymerase });
    const attached: Primer = {
      id: `primer-freezer-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      oligoId: hit.oligoId,
      name: hit.oligoName,
      sequence: clean,
      start: hit.start,
      end: hit.end,
      strand: hit.strand,
      tailLength: hit.tailLength > 0 ? hit.tailLength : undefined,
      tm: Number(hit.annealingTm.toFixed(1)),
      tmFull: Number(tmRes.tm.toFixed(1)),
      gcPercent: Number(tmRes.gcPercent.toFixed(1)),
      notes:
        hit.notes ??
        (hit.mismatches > 0
          ? `Freezer match (${hit.mismatches} mm)`
          : "From lab oligo freezer"),
      color: "#14B8A6",
    };
    onAddPrimer(attached);
    onSelectRange(hit.start, hit.end);
  };

  const handleDesignForSelection = () => {
    setDesignError(null);
    const seqLen = construct.sequence.length;
    if (seqLen < 40) {
      setDesignError(
        "Construct sequence is too short (<40 bp) to design PCR primers."
      );
      return;
    }

    let targetStart: number;
    let targetEnd: number;

    if (selection && selection.end !== selection.start) {
      targetStart = selection.start;
      targetEnd = selection.end;
    } else {
      const cds = construct.features.find(
        (f) => f.type === "CDS" || f.type === "reporter"
      );
      if (cds) {
        const span = getFeatureSpan(cds, seqLen);
        targetStart = span.start;
        targetEnd = span.end;
      } else {
        targetStart = Math.floor(seqLen * 0.15);
        targetEnd = Math.min(
          seqLen,
          targetStart + Math.min(800, Math.floor(seqLen * 0.5))
        );
      }
    }

    try {
      const pairs = designPcrPrimers(construct, targetStart, targetEnd, {
        thermo: { polymerase },
        maxPairs: 4,
      });
      if (pairs.length === 0) {
        setDesignError(
          "No candidate primer pairs satisfied Tm/length criteria for this region."
        );
        setDesignedPairs(null);
      } else {
        setDesignedPairs(pairs);
      }
    } catch (err) {
      setDesignError(
        err instanceof Error ? err.message : "Failed to design PCR primers."
      );
      setDesignedPairs(null);
    }
  };

  // Batch-add both designed primers in ONE onUpdateConstruct call (single undo step!)
  const handleAcceptDesignedPair = (pair: PrimerPairResult) => {
    const ts = Date.now();
    const fwd: Primer = {
      id: `primer-fwd-${ts}`,
      name: pair.forward.name,
      sequence: pair.forward.sequence,
      start: pair.forward.start,
      end: pair.forward.end,
      strand: 1,
      tailLength: pair.forward.tailSequence.length || undefined,
      tm: pair.forward.annealingTm.tm,
      tmFull: pair.forward.fullTm.tm,
      gcPercent: pair.forward.annealingTm.gcPercent,
      notes: `PCR Forward (Ta ${pair.recommendedTa.toFixed(1)}°C, ${pair.ampliconLength} bp amplicon)`,
    };
    const rev: Primer = {
      id: `primer-rev-${ts + 1}`,
      name: pair.reverse.name,
      sequence: pair.reverse.sequence,
      start: pair.reverse.start,
      end: pair.reverse.end,
      strand: -1,
      tailLength: pair.reverse.tailSequence.length || undefined,
      tm: pair.reverse.annealingTm.tm,
      tmFull: pair.reverse.fullTm.tm,
      gcPercent: pair.reverse.annealingTm.gcPercent,
      notes: `PCR Reverse (Ta ${pair.recommendedTa.toFixed(1)}°C, ${pair.ampliconLength} bp amplicon)`,
    };
    onUpdateConstruct(
      {
        ...construct,
        primers: [...construct.primers, fwd, rev],
        metadata: {
          ...construct.metadata,
          updatedAt: new Date().toISOString(),
        },
      },
      `Add primer pair (${fwd.name} / ${rev.name})`
    );
    setPairFwdId(fwd.id);
    setPairRevId(rev.id);
    setDesignedPairs(null);
    onSelectRange(fwd.start, rev.end);
  };

  const openManualAdd = () => {
    setShowAddForm(true);
    setManualError(null);
    setNewName(`Primer_${construct.primers.length + 1}`);
    const seqLen = construct.sequence.length;
    if (selection && selection.start !== selection.end && seqLen > 0) {
      let region = "";
      if (selection.end > selection.start) {
        const len = Math.min(30, selection.end - selection.start);
        region = construct.sequence.slice(selection.start, selection.start + len);
      } else if (construct.topology === "circular") {
        // Handle circular origin-wrapping selections cleanly
        const wrapped =
          construct.sequence.slice(selection.start) +
          construct.sequence.slice(0, selection.end);
        region = wrapped.slice(0, Math.min(30, wrapped.length));
      }
      setNewSeq(
        region
          ? newStrand === 1
            ? region
            : reverseComplement(region, false)
          : ""
      );
    } else {
      setNewSeq("");
    }
  };

  const handleSaveManualPrimer = (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);
    const cleaned = cleanPastedDna(newSeq, true);
    const cleanSeq = cleaned.sequence;
    const resolvedName = newName.trim() || cleaned.extractedName || "";
    if (!resolvedName) {
      setManualError("Enter a primer name.");
      return;
    }
    if (cleanSeq.length < 6) {
      setManualError(
        `Primer sequence must contain at least 6 DNA bases (currently ${cleanSeq.length} nt).`
      );
      return;
    }

    const parsedTail = Math.max(0, parseInt(newTailLen, 10) || 0);
    if (parsedTail > cleanSeq.length - 6) {
      setManualError(
        `5' tail (${parsedTail} nt) leaves fewer than 6 annealing bases.`
      );
      return;
    }
    const tailLen = parsedTail;
    const anneal = cleanSeq.slice(tailLen);
    const searchTarget =
      newStrand === 1 ? anneal : reverseComplement(anneal, false);

    // Circular-aware binding search (handles sites straddling bp 1 origin!)
    const upperSeq = construct.sequence.toUpperCase();
    const seqLen = upperSeq.length;
    const searchHaystack =
      construct.topology === "circular" && seqLen > 0 && anneal.length > 1
        ? upperSeq + upperSeq.slice(0, Math.min(seqLen, anneal.length - 1))
        : upperSeq;
    const foundIdx = searchHaystack.indexOf(searchTarget);

    let start: number;
    let end: number;
    if (foundIdx >= 0 && seqLen > 0) {
      start = foundIdx % seqLen;
      const rawEnd = start + anneal.length;
      end =
        construct.topology === "circular" && rawEnd > seqLen
          ? rawEnd % seqLen
          : Math.min(seqLen, rawEnd);
    } else {
      start = selection ? selection.start : 0;
      const rawEnd = start + anneal.length;
      end =
        construct.topology === "circular" && seqLen > 0 && rawEnd > seqLen
          ? rawEnd % seqLen
          : Math.min(seqLen, rawEnd);
    }

    const tmRes = calculateTm(anneal, { polymerase });
    const fullTmRes =
      tailLen > 0 ? calculateTm(cleanSeq, { polymerase }) : tmRes;

    const primer: Primer = {
      id: `primer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: resolvedName,
      sequence: cleanSeq,
      start,
      end,
      strand: newStrand,
      tailLength: tailLen > 0 ? tailLen : undefined,
      tm: tmRes.tm,
      tmFull: fullTmRes.tm,
      gcPercent: tmRes.gcPercent,
    };

    onAddPrimer(primer);
    onSelectRange(start, end);
    setShowAddForm(false);
    setNewName("");
    setNewSeq("");
    setNewTailLen("0");
    setPasteHint(null);
    setManualError(null);
  };

  const handleDeletePrimer = (primerId: string) => {
    const target = construct.primers.find((pr) => pr.id === primerId);
    onUpdateConstruct(
      {
        ...construct,
        primers: construct.primers.filter((pr) => pr.id !== primerId),
        metadata: {
          ...construct.metadata,
          updatedAt: new Date().toISOString(),
        },
      },
      `Remove primer ${target?.name ?? ""}`.trim()
    );
  };

  const handleExportOrders = () => {
    if (construct.primers.length === 0) return;
    const entries: PrimerOrderEntry[] = analyzedPrimers.map(
      ({ primer, tmAnneal }) => ({
        name: primer.name,
        sequence: primer.sequence,
        length: primer.sequence.length,
        scale: primer.sequence.length > 60 ? "100nm" : "25nm",
        purification: primer.sequence.length > 60 ? "PAGE" : "STD",
        tm: tmAnneal.tm,
        gcPercent: tmAnneal.gcPercent,
        notes: primer.notes,
      })
    );
    const content = exportPrimerOrder(entries, exportFormat);
    const fmt = EXPORT_FORMATS.find((f) => f.id === exportFormat);
    const safeName = construct.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    downloadTextFile(
      content,
      `${safeName}_primers_${exportFormat}.${fmt?.ext ?? "csv"}`,
      fmt?.ext === "tsv" ? "text/tab-separated-values" : "text/csv"
    );
  };

  const handleCopySeq = async (id: string, seq: string) => {
    await copyToClipboard(seq);
    setCopiedId(id);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(
      () => setCopiedId((prev) => (prev === id ? null : prev)),
      1500
    );
  };

  const visibleFreezerAmplicons = showAllFreezerAmplicons
    ? freezerScan.amplicons
    : freezerScan.amplicons.slice(0, 4);
  const visibleFreezerHits = showAllFreezerHits
    ? freezerScan.hits
    : freezerScan.hits.slice(0, 8);

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {/* Header & Polymerase Selector */}
      <div className={`border-b ${p.border} px-3 py-2.5 space-y-2`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Thermometer
              className={`h-3.5 w-3.5 shrink-0 ${
                p.isDark ? "text-teal-300" : "text-teal-700"
              }`}
            />
            <span className="truncate text-xs font-semibold tracking-tight">
              Primers
            </span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[11px] font-mono tabular-nums ${p.badgeNeutral}`}
            >
              {construct.primers.length}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleDesignForSelection}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer ${p.buttonPrimary}`}
              title={
                selection
                  ? `Design PCR primers for ${selection.start + 1}..${selection.end}`
                  : "Design PCR primers for primary CDS / region"
              }
            >
              <Sparkles className="h-3 w-3" />
              Design
            </button>
            <button
              type="button"
              onClick={openManualAdd}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium cursor-pointer ${p.buttonSecondary}`}
            >
              <Plus className="h-3 w-3" />
              Add
            </button>
          </div>
        </div>

        {/* Stacked Polymerase Segmented Selector (crisp zero-wrap fit at 300–344px) */}
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}
            >
              Polymerase &amp; Salt Model
              <MetricHelpPopover
                title="Owczarzy Tm, Ta & Secondary Structure"
                body={SCIENTIFIC_HELP.owczarzy}
                theme={theme}
              />
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1">
            {POLYMERASES.map((pol) => (
              <button
                key={pol.id}
                type="button"
                onClick={() => setPolymerase(pol.id)}
                className={`rounded-md px-1.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  polymerase === pol.id ? p.chipActive : p.chipInactive
                }`}
              >
                {pol.label}
              </button>
            ))}
          </div>
        </div>

        {/* Export IDT / Twist CSV Row */}
        {construct.primers.length > 0 && (
          <div className="flex items-center gap-1.5">
            <select
              value={exportFormat}
              aria-label="Primer export format"
              onChange={(e) =>
                setExportFormat(e.target.value as PrimerOrderFormat)
              }
              className={`min-w-0 flex-1 rounded-md px-2 py-1 text-[11px] ${p.input}`}
            >
              {EXPORT_FORMATS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleExportOrders}
              className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium cursor-pointer ${p.buttonSecondary}`}
            >
              <Download className="h-3 w-3" />
              Export CSV
            </button>
          </div>
        )}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto">
        {/* Design Error */}
        {designError && (
          <div
            role="alert"
            className={`mx-3 mt-2.5 flex items-start justify-between gap-2 rounded-md border px-2.5 py-2 text-[11px] ${
              p.isDark
                ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
                : "border-rose-300 bg-rose-50 text-rose-800"
            }`}
          >
            <span>{designError}</span>
            <button
              type="button"
              aria-label="Dismiss design error"
              onClick={() => setDesignError(null)}
              className="cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Designed PCR Primer Candidates */}
        {designedPairs && designedPairs.length > 0 && (
          <div className={`border-b ${p.border} ${p.surface} p-3 space-y-2`}>
            <div className="flex items-center justify-between">
              <span
                className={`text-[11px] font-semibold uppercase tracking-wider ${
                  p.isDark ? "text-indigo-300" : "text-indigo-700"
                }`}
              >
                Designed Primer Pairs ({designedPairs.length})
              </span>
              <button
                type="button"
                aria-label="Close designed pairs"
                onClick={() => setDesignedPairs(null)}
                className={`rounded p-0.5 cursor-pointer ${p.buttonGhost}`}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {designedPairs.map((pair, idx) => (
              <div
                key={idx}
                className={`rounded-lg border p-2.5 space-y-1.5 ${p.border} ${p.surfaceElevated}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold">Pair #{idx + 1}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                        p.isDark
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-emerald-50 text-emerald-800"
                      }`}
                    >
                      Ta {pair.recommendedTa.toFixed(1)}°C
                    </span>
                    <span
                      className={`font-mono text-[11px] tabular-nums ${p.textMuted}`}
                    >
                      {pair.ampliconLength.toLocaleString()} bp
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleAcceptDesignedPair(pair)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${p.buttonPrimary}`}
                  >
                    + Add Pair
                  </button>
                </div>

                <div className="space-y-1 font-mono text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`truncate ${
                        p.isDark ? "text-emerald-300" : "text-emerald-800"
                      }`}
                    >
                      F: {pair.forward.sequence}
                    </span>
                    <span className={`shrink-0 tabular-nums ${p.textMuted}`}>
                      {pair.forward.annealingTm.tm.toFixed(1)}°C ·{" "}
                      {pair.forward.annealingTm.gcPercent.toFixed(0)}%
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`truncate ${
                        p.isDark ? "text-amber-300" : "text-amber-800"
                      }`}
                    >
                      R: {pair.reverse.sequence}
                    </span>
                    <span className={`shrink-0 tabular-nums ${p.textMuted}`}>
                      {pair.reverse.annealingTm.tm.toFixed(1)}°C ·{" "}
                      {pair.reverse.annealingTm.gcPercent.toFixed(0)}%
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono tabular-nums ${severityBadgeClass(
                      pair.heteroDimer.severity,
                      p.isDark
                    )}`}
                  >
                    Dimer ΔG {pair.heteroDimer.deltaG.toFixed(1)} kcal/mol
                  </span>
                  <span className={`font-mono tabular-nums ${p.textMuted}`}>
                    Score {pair.score.toFixed(0)}/100
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Inline Manual Add Primer Form */}
        {showAddForm && (
          <form
            onSubmit={handleSaveManualPrimer}
            className={`border-b ${p.border} ${p.surface} p-3 space-y-2`}
          >
            <div className="flex items-center justify-between">
              <span
                className={`text-[11px] font-semibold uppercase tracking-wider ${
                  p.isDark ? "text-teal-300" : "text-teal-700"
                }`}
              >
                Add Primer
              </span>
              <button
                type="button"
                aria-label="Close add primer form"
                onClick={() => setShowAddForm(false)}
                className={`rounded p-0.5 cursor-pointer ${p.buttonGhost}`}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {manualError && (
              <div
                role="alert"
                className={`rounded-md border px-2 py-1.5 text-[11px] ${
                  p.isDark
                    ? "border-rose-500/35 bg-rose-500/12 text-rose-200"
                    : "border-rose-300 bg-rose-50 text-rose-800"
                }`}
              >
                {manualError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div className="col-span-2">
                <label className={`mb-0.5 block text-[11px] ${p.textMuted}`}>
                  Name
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. eGFP_Fwd"
                  className={`w-full rounded-md px-2 py-1 text-xs ${p.input}`}
                />
              </div>
              <div className="col-span-2">
                <label className={`mb-0.5 block text-[11px] ${p.textMuted}`}>
                  Sequence (5&apos; → 3&apos;, FASTA/numbered auto-cleaned)
                </label>
                <textarea
                  rows={2}
                  required
                  value={newSeq}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewSeq(val);
                    setManualError(null);
                    const res = cleanPastedDna(val, true);
                    if (
                      res.hadFastaHeader &&
                      res.extractedName &&
                      (!newName.trim() || /^Primer_\d+$/.test(newName.trim()))
                    ) {
                      setNewName(res.extractedName);
                    }
                    if (res.strippedCount > 0 || res.hadFastaHeader) {
                      setPasteHint(
                        res.hadFastaHeader
                          ? `Cleaned FASTA header${
                              res.extractedName ? ` (${res.extractedName})` : ""
                            } & formatting`
                          : `Cleaned ${res.strippedCount} non-DNA char(s)`
                      );
                    } else {
                      setPasteHint(null);
                    }
                  }}
                  placeholder="ATGGTGAGCAAGGGCGAGGAG or >eGFP_F"
                  className={`w-full rounded-md px-2 py-1 font-mono text-xs ${p.input}`}
                />
                {pasteHint && (
                  <p
                    className={`mt-0.5 text-[11px] ${
                      p.isDark ? "text-cyan-300" : "text-cyan-700"
                    }`}
                  >
                    {pasteHint}
                  </p>
                )}
              </div>
              <div>
                <label className={`mb-0.5 block text-[11px] ${p.textMuted}`}>
                  Strand
                </label>
                <div className="grid grid-cols-2 gap-1">
                  {([1, -1] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setNewStrand(st)}
                      className={`rounded-md py-1 text-[11px] font-mono cursor-pointer ${
                        newStrand === st ? p.chipActive : p.chipInactive
                      }`}
                    >
                      {st === 1 ? "Fwd (+1)" : "Rev (-1)"}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className={`mb-0.5 block text-[11px] ${p.textMuted}`}>
                  5&apos; Tail (bp)
                </label>
                <input
                  type="number"
                  min={0}
                  value={newTailLen}
                  onChange={(e) => {
                    setNewTailLen(e.target.value);
                    setManualError(null);
                  }}
                  className={`w-full rounded-md px-2 py-1 font-mono text-xs tabular-nums ${p.input}`}
                />
              </div>
            </div>

            {manualTmPreview && (
              <div
                className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-2 py-1 font-mono text-[11px] tabular-nums ${p.border} ${p.surfaceElevated}`}
              >
                <span>{manualTmPreview.fullLength} nt</span>
                <span
                  className={
                    p.isDark ? "text-teal-300 font-medium" : "text-teal-800 font-medium"
                  }
                >
                  Anneal Tm {manualTmPreview.annealTm.tm.toFixed(1)}°C
                </span>
                {manualTmPreview.tailLength > 0 && (
                  <span className={p.textMuted}>
                    Full {manualTmPreview.fullTm.tm.toFixed(1)}°C
                  </span>
                )}
                <span>GC {manualTmPreview.annealTm.gcPercent.toFixed(1)}%</span>
              </div>
            )}

            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className={`rounded-md px-2.5 py-1 text-[11px] cursor-pointer ${p.buttonSecondary}`}
              >
                Cancel
              </button>
              <button
                type="submit"
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium cursor-pointer ${p.buttonPrimary}`}
              >
                Add Primer
              </button>
            </div>
          </form>
        )}

        {/* Pair Ta & Hetero-Dimer Inspector */}
        {pairAnalysis && selectedFwd && selectedRev && (
          <div
            className={`border-b ${p.border} ${p.surface} px-3 py-2.5 space-y-2`}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}
              >
                Pair Ta &amp; Hetero-Dimer
              </span>
              <span
                className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                  p.isDark
                    ? "bg-teal-500/20 text-teal-200 border border-teal-500/35"
                    : "bg-teal-50 text-teal-800 border border-teal-300"
                }`}
              >
                Ta {pairAnalysis.ta.recommendedTa.toFixed(1)}°C
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <select
                aria-label="First primer in pair"
                value={selectedFwd.id}
                onChange={(e) => setPairFwdId(e.target.value)}
                className={`rounded-md px-2 py-1 text-[11px] ${p.input}`}
              >
                {construct.primers.map((pr) => (
                  <option
                    key={pr.id}
                    value={pr.id}
                    disabled={
                      construct.primers.length > 1 && pr.id === selectedRev.id
                    }
                  >
                    {pr.strand === 1 ? "→ " : "← "}
                    {pr.name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Second primer in pair"
                value={selectedRev.id}
                onChange={(e) => setPairRevId(e.target.value)}
                className={`rounded-md px-2 py-1 text-[11px] ${p.input}`}
              >
                {construct.primers.map((pr) => (
                  <option
                    key={pr.id}
                    value={pr.id}
                    disabled={
                      construct.primers.length > 1 && pr.id === selectedFwd.id
                    }
                  >
                    {pr.strand === 1 ? "→ " : "← "}
                    {pr.name}
                  </option>
                ))}
              </select>
            </div>

            {(pairAnalysis.isSelfPair || pairAnalysis.isSameStrand) && (
              <p
                className={`flex items-center gap-1 text-[11px] font-medium ${
                  p.isDark ? "text-amber-300" : "text-amber-900"
                }`}
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {pairAnalysis.isSelfPair
                  ? "Same primer selected in both slots."
                  : `Both primers bind the ${
                      selectedFwd.strand === 1 ? "forward (+1)" : "reverse (-1)"
                    } strand — PCR requires opposing strands.`}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono tabular-nums">
              <span className={`rounded px-1.5 py-0.5 ${p.badgeNeutral}`}>
                ΔTm {pairAnalysis.ta.tmDiff.toFixed(1)}°C
              </span>
              <span
                className={`rounded px-1.5 py-0.5 ${severityBadgeClass(
                  pairAnalysis.heteroDimer.severity,
                  p.isDark
                )}`}
              >
                Dimer ΔG {pairAnalysis.heteroDimer.deltaG.toFixed(1)} kcal/mol
                {pairAnalysis.heteroDimer.involves3PrimeEnd ? " (3'!)" : ""}
              </span>
            </div>
            {pairAnalysis.ta.warnings.length > 0 && (
              <p
                className={`flex items-center gap-1 text-[11px] ${
                  p.isDark ? "text-amber-300" : "text-amber-900"
                }`}
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {pairAnalysis.ta.warnings[0]}
              </p>
            )}
          </div>
        )}

        {/* Check My Freezer — Workspace Oligo Binding Scan & Predicted PCR Amplicons */}
        {oligos.length > 0 && (
          <div className={`border-b ${p.border} ${p.surface}`}>
            <button
              type="button"
              onClick={() => setShowFreezer((v) => !v)}
              className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors cursor-pointer ${p.surfaceHover}`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <Snowflake
                  className={`h-3.5 w-3.5 shrink-0 ${
                    p.isDark ? "text-cyan-300" : "text-cyan-700"
                  }`}
                />
                <span className="text-[11px] font-semibold tracking-tight">
                  Check My Freezer
                </span>
                <span
                  className={`rounded-full px-1.5 py-0.5 font-mono text-[11px] leading-none tabular-nums ${
                    freezerScan.hits.length > 0
                      ? p.isDark
                        ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/35"
                        : "bg-cyan-50 text-cyan-800 border border-cyan-300"
                      : p.badgeNeutral
                  }`}
                >
                  {freezerScan.hits.length} hit
                  {freezerScan.hits.length === 1 ? "" : "s"}
                </span>
              </div>
              {showFreezer ? (
                <ChevronUp className={`h-3.5 w-3.5 shrink-0 ${p.textMuted}`} />
              ) : (
                <ChevronDown className={`h-3.5 w-3.5 shrink-0 ${p.textMuted}`} />
              )}
            </button>

            {showFreezer && (
              <div className="px-3 pb-2.5 space-y-2">
                {freezerScan.hits.length === 0 ? (
                  <p className={`text-[11px] ${p.textMuted}`}>
                    None of your {oligos.length} freezer oligos bind{" "}
                    {construct.name} (≤2 mismatches).
                  </p>
                ) : (
                  <>
                    {/* Predicted PCR Amplicons from existing freezer pairs */}
                    {freezerScan.amplicons.length > 0 && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span
                            className={`text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}
                          >
                            Predicted PCR Products ({freezerScan.amplicons.length})
                          </span>
                          {freezerScan.amplicons.length > 4 && (
                            <button
                              type="button"
                              onClick={() =>
                                setShowAllFreezerAmplicons((v) => !v)
                              }
                              className={`text-[11px] cursor-pointer hover:underline ${
                                p.isDark ? "text-indigo-300" : "text-indigo-700"
                              }`}
                            >
                              {showAllFreezerAmplicons
                                ? "Show fewer"
                                : `Show all (${freezerScan.amplicons.length})`}
                            </button>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {visibleFreezerAmplicons.map((amp, idx) => (
                            <button
                              key={`${amp.fwd.oligoId}-${amp.rev.oligoId}-${idx}`}
                              type="button"
                              onClick={() =>
                                onSelectRange(amp.fwd.start, amp.rev.end)
                              }
                              className={`cg-press inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[11px] tabular-nums cursor-pointer ${
                                p.isDark
                                  ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20"
                                  : "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                              }`}
                              title="Click to highlight predicted PCR amplicon on map"
                            >
                              <span>
                                {amp.fwd.oligoName} + {amp.rev.oligoName}
                              </span>
                              <span>→</span>
                              <strong>
                                {amp.ampliconLength.toLocaleString()} bp
                              </strong>
                              <span className="opacity-85">
                                · Ta {amp.taC.toFixed(1)}°C
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Matching Freezer Oligo Rows */}
                    <div className="space-y-1">
                      {visibleFreezerHits.map((hit, idx) => {
                        const alreadyAttached = attachedSeqSet.has(
                          hit.sequence.toUpperCase()
                        );
                        return (
                          <div
                            key={`${hit.oligoId}-${hit.start}-${idx}`}
                            role="button"
                            tabIndex={0}
                            onClick={() => onSelectRange(hit.start, hit.end)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                onSelectRange(hit.start, hit.end);
                              }
                            }}
                            className={`flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 cursor-pointer transition-colors ${p.border} ${p.surfaceElevated} ${p.surfaceHover}`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                {hit.strand === 1 ? (
                                  <ArrowRight
                                    className={`h-3 w-3 shrink-0 ${
                                      p.isDark
                                        ? "text-emerald-300"
                                        : "text-emerald-700"
                                    }`}
                                  />
                                ) : (
                                  <ArrowLeft
                                    className={`h-3 w-3 shrink-0 ${
                                      p.isDark
                                        ? "text-amber-300"
                                        : "text-amber-700"
                                    }`}
                                  />
                                )}
                                <span className="truncate text-[11px] font-semibold">
                                  {hit.oligoName}
                                </span>
                                <span
                                  className={`shrink-0 rounded px-1 py-0.5 font-mono text-[11px] leading-none tabular-nums ${
                                    hit.mismatches === 0
                                      ? p.isDark
                                        ? "bg-emerald-500/20 text-emerald-200"
                                        : "bg-emerald-50 text-emerald-800"
                                      : p.isDark
                                        ? "bg-amber-500/20 text-amber-200"
                                        : "bg-amber-50 text-amber-900"
                                  }`}
                                >
                                  {hit.mismatches} mm
                                </span>
                              </div>
                              <div
                                className={`mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums ${p.textMuted}`}
                              >
                                <span>
                                  {hit.start + 1}..{hit.end}
                                </span>
                                <span
                                  className={
                                    p.isDark ? "text-teal-300" : "text-teal-800"
                                  }
                                >
                                  Tm {hit.annealingTm.toFixed(1)}°C
                                </span>
                                {hit.tailLength > 0 && (
                                  <span
                                    className={
                                      p.isDark
                                        ? "text-indigo-300"
                                        : "text-indigo-700"
                                    }
                                  >
                                    +{hit.tailLength} nt tail
                                  </span>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={alreadyAttached}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleAttachFreezerHit(hit);
                              }}
                              className={`cg-press shrink-0 rounded px-2 py-0.5 text-[11px] font-medium ${
                                alreadyAttached
                                  ? `${p.badgeNeutral} opacity-60 cursor-default`
                                  : `${p.buttonPrimary} cursor-pointer`
                              }`}
                            >
                              {alreadyAttached ? "Attached" : "+ Attach"}
                            </button>
                          </div>
                        );
                      })}

                      {freezerScan.hits.length > 8 && (
                        <button
                          type="button"
                          onClick={() => setShowAllFreezerHits((v) => !v)}
                          className={`w-full rounded-md border py-1 text-[11px] font-medium cursor-pointer ${p.buttonSecondary}`}
                        >
                          {showAllFreezerHits
                            ? "Show fewer hits"
                            : `Show all ${freezerScan.hits.length} freezer hits (+${
                                freezerScan.hits.length - 8
                              } more)`}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* Primer List */}
        {analyzedPrimers.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className={`text-xs font-medium ${p.textSecondary}`}>
              No primers attached to this construct
            </p>
            <p className={`mt-1 text-[11px] ${p.textMuted}`}>
              Select a region and click &ldquo;Design&rdquo; for automatic
              SantaLucia/Owczarzy PCR primer design.
            </p>
          </div>
        ) : (
          <div className={`divide-y ${p.divider}`}>
            {analyzedPrimers.map(({ primer, tmAnneal, tmFull, secondary }) => {
              const isExpanded = expandedId === primer.id;
              const hasTail = (primer.tailLength ?? 0) > 0;

              return (
                <div
                  key={primer.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectRange(primer.start, primer.end)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectRange(primer.start, primer.end);
                    }
                  }}
                  className={`cursor-pointer px-3 py-2.5 transition-colors ${p.surfaceHover}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {primer.strand === 1 ? (
                          <ArrowRight
                            className={`h-3.5 w-3.5 shrink-0 ${
                              p.isDark ? "text-emerald-300" : "text-emerald-700"
                            }`}
                          />
                        ) : (
                          <ArrowLeft
                            className={`h-3.5 w-3.5 shrink-0 ${
                              p.isDark ? "text-amber-300" : "text-amber-700"
                            }`}
                          />
                        )}
                        <span className="truncate text-xs font-semibold">
                          {primer.name}
                        </span>
                        <span
                          className={`font-mono text-[11px] tabular-nums ${p.textMuted}`}
                        >
                          {primer.sequence.length} nt
                        </span>
                      </div>

                      <div
                        className={`mt-1 truncate font-mono text-[11px] tracking-wide ${p.textSecondary}`}
                      >
                        {hasTail ? (
                          <>
                            <span
                              className={
                                p.isDark
                                  ? "text-indigo-300 font-semibold"
                                  : "text-indigo-700 font-semibold"
                              }
                            >
                              {primer.sequence.slice(0, primer.tailLength)}
                            </span>
                            <span>
                              {primer.sequence.slice(primer.tailLength)}
                            </span>
                          </>
                        ) : (
                          primer.sequence
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={`Copy ${primer.name} sequence`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCopySeq(primer.id, primer.sequence);
                        }}
                        className={`rounded p-1 cursor-pointer ${p.buttonGhost}`}
                        title="Copy 5'->3' sequence"
                      >
                        {copiedId === primer.id ? (
                          <Check
                            className={`h-3.5 w-3.5 ${
                              p.isDark ? "text-emerald-300" : "text-emerald-700"
                            }`}
                          />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={`Toggle secondary structure for ${primer.name}`}
                        aria-expanded={isExpanded}
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedId(isExpanded ? null : primer.id);
                        }}
                        className={`rounded p-1 cursor-pointer ${p.buttonGhost}`}
                        title="Secondary structure details"
                      >
                        {isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove primer ${primer.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeletePrimer(primer.id);
                        }}
                        className={`rounded p-1 transition-colors cursor-pointer ${
                          p.isDark
                            ? "text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                            : "text-slate-600 hover:bg-rose-50 hover:text-rose-700"
                        }`}
                        title="Remove primer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Thermo & Secondary Structure Pills */}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1 font-mono text-[11px] tabular-nums">
                    <span
                      className={`rounded px-1.5 py-0.5 font-semibold ${
                        p.isDark
                          ? "bg-indigo-500/20 text-indigo-200"
                          : "bg-indigo-50 text-indigo-800"
                      }`}
                    >
                      Tm {tmAnneal.tm.toFixed(1)}°C
                      {hasTail ? ` (${tmFull.tm.toFixed(1)}°C full)` : ""}
                    </span>
                    <span className={`rounded px-1.5 py-0.5 ${p.badgeNeutral}`}>
                      GC {tmAnneal.gcPercent.toFixed(0)}%
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 ${severityBadgeClass(
                        secondary.hairpin.severity,
                        p.isDark
                      )}`}
                      title={`Hairpin Tm ${secondary.hairpin.tm.toFixed(1)}°C`}
                    >
                      HP {secondary.hairpin.deltaG.toFixed(1)}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 ${severityBadgeClass(
                        secondary.selfDimer.severity,
                        p.isDark
                      )}`}
                      title={
                        secondary.selfDimer.involves3PrimeEnd
                          ? "Self-dimer involves 3' end!"
                          : "Self-dimer ΔG (kcal/mol)"
                      }
                    >
                      SD {secondary.selfDimer.deltaG.toFixed(1)}
                      {secondary.selfDimer.involves3PrimeEnd ? " 3'!" : ""}
                    </span>
                    <span className={`ml-auto ${p.textMuted}`}>
                      {primer.start + 1}..{primer.end}
                    </span>
                  </div>

                  {/* Expandable ASCII Structure Diagram */}
                  {isExpanded && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className={`mt-2 rounded-md border p-2 font-mono text-[11px] space-y-1.5 ${p.border} ${p.surface}`}
                    >
                      <div className="flex flex-wrap justify-between gap-2 text-[11px]">
                        <span className={p.textMuted}>
                          MW {(tmFull.molecularWeightDa / 1000).toFixed(2)} kDa
                        </span>
                        <span className={p.textMuted}>
                          GC Clamp: {tmAnneal.hasGcClamp ? "Yes" : "No"}
                        </span>
                        <span className={p.textMuted}>
                          ΔG {tmAnneal.deltaG.toFixed(1)} kcal/mol
                        </span>
                      </div>
                      {secondary.hairpin.alignmentDiagram && (
                        <div>
                          <div
                            className={`text-[11px] uppercase ${p.textMuted}`}
                          >
                            Hairpin (ΔG {secondary.hairpin.deltaG.toFixed(1)}{" "}
                            kcal/mol, Tm {secondary.hairpin.tm.toFixed(1)}°C)
                          </div>
                          <pre className="mt-0.5 overflow-x-auto whitespace-pre text-[11px] leading-tight">
                            {secondary.hairpin.alignmentDiagram}
                          </pre>
                        </div>
                      )}
                      {secondary.selfDimer.alignmentDiagram && (
                        <div>
                          <div
                            className={`text-[11px] uppercase ${p.textMuted}`}
                          >
                            Self-Dimer (ΔG{" "}
                            {secondary.selfDimer.deltaG.toFixed(1)} kcal/mol)
                          </div>
                          <pre className="mt-0.5 overflow-x-auto whitespace-pre text-[11px] leading-tight">
                            {secondary.selfDimer.alignmentDiagram}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
