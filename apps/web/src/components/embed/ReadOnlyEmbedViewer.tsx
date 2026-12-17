import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildPStashDeepLink,
  exportCircularMapSvg,
  exportLinearMapSvg,
  findRestrictionSites,
  gcContent,
  translateFeature,
  type Construct,
  type Feature,
  type Primer,
} from "@pstash/bio-core";
import {
  ArrowUpRight,
  Check,
  Copy,
  Dna,
  Download,
  ExternalLink,
  Eye,
  Minus,
  Plus,
  RotateCcw,
  Search,
} from "lucide-react";
import {
  CircularMapCanvas,
  LinearMapCanvas,
  type CircularMapCanvasHandle,
  type LinearMapCanvasHandle,
  type SequenceSelection,
} from "../../canvas";
import {
  copyToClipboard,
  downloadTextFile,
  extractFeatureExonDna,
  getFeatureSpan,
  resolveFeatureColor,
} from "../panels/panelTheme";

export interface ReadOnlyEmbedViewerProps {
  construct: Construct;
  onOpenInWorkbench?: (construct: Construct) => void;
  className?: string;
}

type EmbedMapMode = "circular" | "linear";
type SidebarTab = "features" | "primers";

const CODING_FEATURE_TYPES = new Set<Feature["type"]>([
  "CDS",
  "gene",
  "reporter",
  "tag",
  "signal_peptide",
  "linker",
  "exon",
]);

function sanitizeDownloadName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "construct";
}

function getSequenceUnit(moleculeType: Construct["moleculeType"]): "bp" | "nt" | "aa" {
  if (moleculeType === "protein") return "aa";
  if (moleculeType === "RNA" || moleculeType === "ssDNA") return "nt";
  return "bp";
}

function formatLength(length: number, unit: "bp" | "nt" | "aa"): string {
  const rounded = Math.round(length);
  return `${rounded >= 1000 ? rounded.toLocaleString("en-US") : rounded} ${unit}`;
}

function formatStrandLabel(strand: Feature["strand"]): string {
  if (strand === 1) return "+";
  if (strand === -1) return "−";
  return "•";
}

function truncatePreview(seq: string, maxChars = 240): string {
  if (seq.length <= maxChars) return seq;
  return `${seq.slice(0, maxChars)}…`;
}

export const ReadOnlyEmbedViewer: React.FC<ReadOnlyEmbedViewerProps> = ({
  construct,
  onOpenInWorkbench,
  className = "",
}) => {
  const defaultMapMode: EmbedMapMode =
    construct.topology === "linear" || construct.moleculeType === "protein"
      ? "linear"
      : "circular";

  const [mapMode, setMapMode] = useState<EmbedMapMode>(defaultMapMode);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("features");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const [selectedPrimerId, setSelectedPrimerId] = useState<string | null>(null);
  const [selection, setSelection] = useState<SequenceSelection | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<"full" | "feature-dna" | "feature-aa" | "primer" | null>(null);

  const circularRef = useRef<CircularMapCanvasHandle>(null);
  const linearRef = useRef<LinearMapCanvasHandle>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setMapMode(defaultMapMode);
    setSelectedFeatureId(null);
    setSelectedPrimerId(null);
    setSelection(null);
    setSearchQuery("");
  }, [construct.id, defaultMapMode]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const isNucleicAcid = construct.moleculeType !== "protein";
  const isDna = construct.moleculeType === "dsDNA" || construct.moleculeType === "ssDNA";
  const unit = getSequenceUnit(construct.moleculeType);
  const seqLen = construct.sequence.length;
  const gc = useMemo(
    () => (isNucleicAcid && seqLen > 0 ? gcContent(construct.sequence) : null),
    [construct.sequence, isNucleicAcid, seqLen],
  );

  const cutSites = useMemo(() => {
    if (!isDna || seqLen === 0) return [];
    const unique = findRestrictionSites(construct, {
      uniqueOnly: true,
      includeBlocked: false,
      includeNicking: false,
    });
    const sixPlus = unique.filter((s) => s.recognitionSeq.length >= 6);
    const pool = sixPlus.length > 0 ? sixPlus : unique;
    if (pool.length <= 16) return pool;
    const step = pool.length / 16;
    const picked = [];
    for (let i = 0; i < 16; i++) {
      picked.push(pool[Math.floor(i * step)]);
    }
    return picked;
  }, [construct, isDna, seqLen]);

  const deepLinkHref = useMemo(
    () => buildPStashDeepLink({ construct: construct.name, view: "split" }),
    [construct.name],
  );

  const selectedFeature = useMemo(
    () => construct.features.find((f) => f.id === selectedFeatureId) ?? null,
    [construct.features, selectedFeatureId],
  );

  const selectedPrimer = useMemo(
    () => construct.primers.find((p) => p.id === selectedPrimerId) ?? null,
    [construct.primers, selectedPrimerId],
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredFeatures = useMemo(() => {
    if (!normalizedQuery) return construct.features;
    return construct.features.filter((f) => {
      const label = (f.label ?? f.name).toLowerCase();
      return (
        label.includes(normalizedQuery) ||
        f.type.toLowerCase().includes(normalizedQuery) ||
        (f.notes?.toLowerCase().includes(normalizedQuery) ?? false)
      );
    });
  }, [construct.features, normalizedQuery]);

  const filteredPrimers = useMemo(() => {
    if (!normalizedQuery) return construct.primers;
    return construct.primers.filter(
      (p) =>
        p.name.toLowerCase().includes(normalizedQuery) ||
        p.sequence.toLowerCase().includes(normalizedQuery),
    );
  }, [construct.primers, normalizedQuery]);

  const markCopied = useCallback((target: "full" | "feature-dna" | "feature-aa" | "primer") => {
    setCopiedTarget(target);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedTarget(null);
    }, 1800);
  }, []);

  const handleCopySequence = useCallback(
    async (text: string, target: "full" | "feature-dna" | "feature-aa" | "primer") => {
      if (!text) return;
      const ok = await copyToClipboard(text);
      if (ok) markCopied(target);
    },
    [markCopied],
  );

  const handleSelectFeature = useCallback(
    (feature: Feature) => {
      setSidebarTab("features");
      setSelectedFeatureId(feature.id);
      setSelectedPrimerId(null);
      if (seqLen > 0 && feature.segments.length > 0) {
        const span = getFeatureSpan(feature, seqLen);
        setSelection({
          start: span.start,
          end: span.end,
          ...(span.wrapsOrigin ? { wrapsOrigin: true } : {}),
        });
        if (mapMode === "linear" && !span.wrapsOrigin && span.length > 0) {
          linearRef.current?.focusRange(span.start, span.end);
        }
      }
    },
    [mapMode, seqLen],
  );

  const handleSelectPrimer = useCallback(
    (primer: Primer) => {
      setSidebarTab("primers");
      setSelectedPrimerId(primer.id);
      setSelectedFeatureId(null);
      if (
        seqLen > 0 &&
        typeof primer.start === "number" &&
        typeof primer.end === "number"
      ) {
        const wrapsOrigin = construct.topology === "circular" && primer.start > primer.end;
        setSelection({
          start: primer.start,
          end: primer.end,
          ...(wrapsOrigin ? { wrapsOrigin: true } : {}),
        });
        if (mapMode === "linear" && !wrapsOrigin && primer.end > primer.start) {
          linearRef.current?.focusRange(primer.start, primer.end);
        }
      }
    },
    [construct.topology, mapMode, seqLen],
  );

  const handleDownloadSvg = useCallback(() => {
    const svg =
      mapMode === "circular"
        ? exportCircularMapSvg(construct, {
            theme: "dark",
            showEnzymes: isDna,
          })
        : exportLinearMapSvg(construct, {
            theme: "dark",
            showEnzymes: isDna,
          });
    downloadTextFile(
      svg,
      `${sanitizeDownloadName(construct.name)}.svg`,
      "image/svg+xml;charset=utf-8",
    );
  }, [construct, isDna, mapMode]);

  const selectedFeatureSeq = useMemo(() => {
    if (!selectedFeature || seqLen === 0) return "";
    return extractFeatureExonDna(
      construct.sequence,
      selectedFeature,
      construct.topology,
      construct.moleculeType,
    );
  }, [construct.moleculeType, construct.sequence, construct.topology, selectedFeature, seqLen]);

  const selectedFeatureProtein = useMemo(() => {
    if (!selectedFeature || !isNucleicAcid || selectedFeatureSeq.length < 3) {
      return "";
    }
    if (!CODING_FEATURE_TYPES.has(selectedFeature.type)) {
      return "";
    }
    return translateFeature(construct, selectedFeature, {
      stopAtFirstStop: false,
      includeStopSymbol: true,
    });
  }, [construct, isNucleicAcid, selectedFeature, selectedFeatureSeq.length]);

  const selectionLength = useMemo(() => {
    if (!selection || seqLen === 0) return 0;
    if (selection.wrapsOrigin || selection.start > selection.end) {
      return Math.max(0, seqLen - selection.start + selection.end);
    }
    return Math.max(0, selection.end - selection.start);
  }, [selection, seqLen]);

  const focusBtnClass =
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/80 focus-visible:ring-offset-1 focus-visible:ring-offset-[#0B0D12]";

  return (
    <section
      aria-label={`Read-only construct viewer: ${construct.name}`}
      className={`flex flex-col w-full h-full min-h-[540px] bg-[#0B0D12] text-slate-100 border border-white/10 rounded-xl overflow-hidden shadow-2xl ${className}`}
    >
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-[#12151E] border-b border-white/10">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-400/30 text-indigo-300 shrink-0">
            <Dna className="w-4 h-4" aria-hidden="true" />
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1
                title={construct.name}
                className="text-sm font-semibold text-slate-100 truncate max-w-[320px]"
              >
                {construct.name}
              </h1>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-white/[0.06] border border-white/10 text-slate-300">
                <Eye className="w-3 h-3 text-cyan-400" aria-hidden="true" />
                Read-only
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[11px] text-slate-400 font-mono">
              <span className="capitalize">{construct.topology}</span>
              <span aria-hidden="true">·</span>
              <span>{formatLength(seqLen, unit)}</span>
              {gc !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{gc.toFixed(1)}% GC</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>
                {construct.features.length} feature{construct.features.length === 1 ? "" : "s"}
              </span>
              {construct.primers.length > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {construct.primers.length} primer{construct.primers.length === 1 ? "" : "s"}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Header Actions */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Map Mode Switcher */}
          <div
            role="group"
            aria-label="Map projection mode"
            className="inline-flex items-center p-0.5 rounded-lg bg-[#0B0D12] border border-white/10"
          >
            <button
              type="button"
              aria-pressed={mapMode === "circular"}
              onClick={() => setMapMode("circular")}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${focusBtnClass} ${
                mapMode === "circular"
                  ? "bg-indigo-600 text-white shadow-xs"
                  : "text-slate-400 hover:text-slate-200 hover:bg-white/[0.05]"
              }`}
            >
              Circular
            </button>
            <button
              type="button"
              aria-pressed={mapMode === "linear"}
              onClick={() => setMapMode("linear")}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${focusBtnClass} ${
                mapMode === "linear"
                  ? "bg-indigo-600 text-white shadow-xs"
                  : "text-slate-400 hover:text-slate-200 hover:bg-white/[0.05]"
              }`}
            >
              Linear
            </button>
          </div>

          <button
            type="button"
            disabled={seqLen === 0}
            onClick={() => void handleCopySequence(construct.sequence, "full")}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#1A1E2B] hover:bg-[#23283A] text-slate-200 border border-white/10 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${focusBtnClass}`}
          >
            {copiedTarget === "full" ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                <span>Copy Sequence</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDownloadSvg}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#1A1E2B] hover:bg-[#23283A] text-slate-200 border border-white/10 transition-colors cursor-pointer ${focusBtnClass}`}
          >
            <Download className="w-3.5 h-3.5 text-cyan-400" aria-hidden="true" />
            <span>Download .svg</span>
          </button>

          {onOpenInWorkbench && (
            <button
              type="button"
              onClick={() => onOpenInWorkbench(construct)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 border border-emerald-400/35 transition-colors cursor-pointer ${focusBtnClass}`}
            >
              <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Import Copy into Workbench</span>
            </button>
          )}

          <a
            href={deepLinkHref}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white border border-indigo-400/40 shadow-sm shadow-indigo-950/50 transition-colors ${focusBtnClass}`}
          >
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Open in pStash Desktop</span>
          </a>
        </div>
      </header>

      {/* Main Content: Interactive Map + Features/Primers Sidebar */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
        {/* Map Pane */}
        <div className="relative flex-1 min-h-[340px] min-w-0 bg-[#0B0D12]">
          {mapMode === "circular" ? (
            <CircularMapCanvas
              ref={circularRef}
              construct={construct}
              cutSites={cutSites}
              selection={selection}
              selectedFeatureId={selectedFeatureId}
              theme="dark"
              showEnzymes={isDna}
              uniqueCuttersOnly
              showPrimers
              showGcRing={isNucleicAcid}
              showLabels
              showZoomControls
              className="w-full h-full"
              onSelectionChange={setSelection}
              onFeatureClick={handleSelectFeature}
              onPrimerClick={handleSelectPrimer}
            />
          ) : (
            <div className="relative w-full h-full">
              <LinearMapCanvas
                ref={linearRef}
                construct={construct}
                cutSites={cutSites}
                selection={selection}
                selectedFeatureId={selectedFeatureId}
                theme="dark"
                showEnzymes={isDna}
                uniqueCuttersOnly
                showPrimers
                className="w-full h-full"
                onSelectionChange={setSelection}
                onFeatureClick={handleSelectFeature}
                onPrimerClick={handleSelectPrimer}
              />
              <div className="pointer-events-auto absolute right-3 bottom-3 flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Zoom in linear map"
                  onClick={() => linearRef.current?.zoomIn()}
                  className={`p-1.5 rounded-md bg-[#12151E]/90 hover:bg-[#1A1E2B] text-slate-300 border border-white/10 backdrop-blur-sm cursor-pointer ${focusBtnClass}`}
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Zoom out linear map"
                  onClick={() => linearRef.current?.zoomOut()}
                  className={`p-1.5 rounded-md bg-[#12151E]/90 hover:bg-[#1A1E2B] text-slate-300 border border-white/10 backdrop-blur-sm cursor-pointer ${focusBtnClass}`}
                >
                  <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Reset linear map zoom"
                  onClick={() => linearRef.current?.resetView()}
                  className={`p-1.5 rounded-md bg-[#12151E]/90 hover:bg-[#1A1E2B] text-slate-300 border border-white/10 backdrop-blur-sm cursor-pointer ${focusBtnClass}`}
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {selection && selectionLength > 0 && (
            <div className="absolute left-3 bottom-3 inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-[#12151E]/90 border border-white/10 text-[11px] font-mono text-slate-200 backdrop-blur-sm">
              <span>
                Range: {selection.start + 1}..{selection.end} ({formatLength(selectionLength, unit)})
              </span>
              <button
                type="button"
                aria-label="Clear sequence selection"
                onClick={() => {
                  setSelection(null);
                  setSelectedFeatureId(null);
                  setSelectedPrimerId(null);
                }}
                className={`text-slate-400 hover:text-slate-100 px-1 rounded cursor-pointer ${focusBtnClass}`}
              >
                ×
              </button>
            </div>
          )}
        </div>

        {/* Features & Primers Sidebar */}
        <aside
          aria-label="Annotated features and primers"
          className="w-full lg:w-[340px] xl:w-[380px] shrink-0 flex flex-col bg-[#12151E] border-t lg:border-t-0 lg:border-l border-white/10 min-h-0"
        >
          {/* Sidebar Tabs */}
          <div className="flex items-center gap-1 p-2 border-b border-white/[0.06]">
            <button
              type="button"
              aria-pressed={sidebarTab === "features"}
              onClick={() => setSidebarTab("features")}
              className={`flex-1 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${focusBtnClass} ${
                sidebarTab === "features"
                  ? "bg-indigo-500/20 text-indigo-200 border border-indigo-400/40"
                  : "text-slate-400 hover:text-slate-200 hover:bg-white/[0.05] border border-transparent"
              }`}
            >
              Features ({construct.features.length})
            </button>
            <button
              type="button"
              aria-pressed={sidebarTab === "primers"}
              onClick={() => setSidebarTab("primers")}
              className={`flex-1 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${focusBtnClass} ${
                sidebarTab === "primers"
                  ? "bg-indigo-500/20 text-indigo-200 border border-indigo-400/40"
                  : "text-slate-400 hover:text-slate-200 hover:bg-white/[0.05] border border-transparent"
              }`}
            >
              Primers ({construct.primers.length})
            </button>
          </div>

          {/* Filter Input */}
          <div className="px-3 py-2 border-b border-white/[0.06]">
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  sidebarTab === "features" ? "Filter features by name or type…" : "Filter primers…"
                }
                aria-label={
                  sidebarTab === "features" ? "Filter features" : "Filter primers"
                }
                className="w-full pl-8 pr-2.5 py-1.5 rounded-md text-xs bg-[#0B0D12] border border-white/10 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-400/70 focus:ring-1 focus:ring-indigo-400/40"
              />
            </div>
          </div>

          {/* Clickable List */}
          <div className="flex-1 min-h-[140px] overflow-y-auto divide-y divide-white/[0.05]">
            {sidebarTab === "features" ? (
              filteredFeatures.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-slate-400">
                  {construct.features.length === 0
                    ? "No annotated features in this construct."
                    : "No features match the current filter."}
                </div>
              ) : (
                filteredFeatures.map((feature) => {
                  const span = getFeatureSpan(feature, seqLen);
                  const color = resolveFeatureColor(feature);
                  const isSelected = selectedFeatureId === feature.id;
                  const label = feature.label ?? feature.name;

                  return (
                    <button
                      key={feature.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => handleSelectFeature(feature)}
                      className={`w-full text-left px-3 py-2 flex items-start gap-2.5 transition-colors cursor-pointer ${focusBtnClass} ${
                        isSelected
                          ? "bg-indigo-500/15"
                          : "hover:bg-white/[0.04]"
                      }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-xs mt-1 shrink-0"
                        style={{ backgroundColor: color }}
                        aria-hidden="true"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-slate-100 truncate">
                            {label}
                          </span>
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-300 shrink-0">
                            {feature.type}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-[11px] font-mono text-slate-400">
                          <span>{formatStrandLabel(feature.strand)}</span>
                          {feature.segments.length > 0 ? (
                            <>
                              <span>
                                {span.start + 1}..{span.end}
                              </span>
                              <span>({formatLength(span.length, unit)})</span>
                              {span.wrapsOrigin && (
                                <span className="text-amber-300">origin</span>
                              )}
                            </>
                          ) : (
                            <span>No coordinates</span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )
            ) : filteredPrimers.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-400">
                {construct.primers.length === 0
                  ? "No primers attached to this construct."
                  : "No primers match the current filter."}
              </div>
            ) : (
              filteredPrimers.map((primer) => {
                const isSelected = selectedPrimerId === primer.id;
                const hasBounds =
                  typeof primer.start === "number" && typeof primer.end === "number";
                return (
                  <button
                    key={primer.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => handleSelectPrimer(primer)}
                    className={`w-full text-left px-3 py-2 flex items-start gap-2.5 transition-colors cursor-pointer ${focusBtnClass} ${
                      isSelected ? "bg-indigo-500/15" : "hover:bg-white/[0.04]"
                    }`}
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full mt-1 shrink-0 bg-teal-400"
                      aria-hidden="true"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-100 truncate">
                          {primer.name}
                        </span>
                        <span className="text-[10px] font-mono text-teal-300 shrink-0">
                          {primer.sequence.length} nt
                          {typeof primer.tm === "number" ? ` · ${primer.tm.toFixed(1)}°C` : ""}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] font-mono text-slate-400">
                        <span>{primer.strand === -1 ? "3'←5' (−)" : "5'→3' (+)"}</span>
                        {hasBounds && (
                          <span>
                            {primer.start + 1}..{primer.end}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* DNA / Protein Preview Inspector */}
          <div className="border-t border-white/10 bg-[#0B0D12]/80 p-3 space-y-2.5 max-h-[260px] overflow-y-auto">
            {selectedFeature ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-xs font-semibold text-slate-100 truncate">
                      {selectedFeature.label ?? selectedFeature.name}
                    </h2>
                    <p className="text-[11px] text-slate-400 font-mono">
                      {selectedFeature.type} · strand {formatStrandLabel(selectedFeature.strand)} ·{" "}
                      {formatLength(selectedFeatureSeq.length, unit)}
                    </p>
                  </div>
                  {selectedFeatureSeq && (
                    <button
                      type="button"
                      onClick={() => void handleCopySequence(selectedFeatureSeq, "feature-dna")}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-[#1A1E2B] hover:bg-[#23283A] text-slate-200 border border-white/10 shrink-0 cursor-pointer ${focusBtnClass}`}
                    >
                      {copiedTarget === "feature-dna" ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3 text-slate-400" aria-hidden="true" />
                          <span>Copy {unit.toUpperCase()}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                {selectedFeature.notes && (
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    {selectedFeature.notes}
                  </p>
                )}

                {selectedFeatureSeq && (
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                      {isNucleicAcid ? "Nucleotide Sequence" : "Amino Acid Sequence"}
                    </div>
                    <pre className="p-2 rounded-md bg-[#12151E] border border-white/[0.07] text-[11px] font-mono text-cyan-200 break-all whitespace-pre-wrap select-all">
                      {truncatePreview(selectedFeatureSeq)}
                    </pre>
                  </div>
                )}

                {selectedFeatureProtein && (
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-[10px] uppercase tracking-wider text-slate-400">
                        Translated Protein ({selectedFeatureProtein.length} aa)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopySequence(selectedFeatureProtein, "feature-aa")
                        }
                        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-[#1A1E2B] hover:bg-[#23283A] text-slate-200 border border-white/10 cursor-pointer ${focusBtnClass}`}
                      >
                        {copiedTarget === "feature-aa" ? (
                          <>
                            <Check className="w-2.5 h-2.5 text-emerald-400" aria-hidden="true" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-2.5 h-2.5 text-slate-400" aria-hidden="true" />
                            <span>Copy AA</span>
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="p-2 rounded-md bg-[#12151E] border border-white/[0.07] text-[11px] font-mono text-indigo-200 break-all whitespace-pre-wrap select-all">
                      {truncatePreview(selectedFeatureProtein, 180)}
                    </pre>
                  </div>
                )}
              </>
            ) : selectedPrimer ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-xs font-semibold text-slate-100 truncate">
                      {selectedPrimer.name}
                    </h2>
                    <p className="text-[11px] text-slate-400 font-mono">
                      {selectedPrimer.sequence.length} nt ·{" "}
                      {gcContent(selectedPrimer.sequence).toFixed(1)}% GC
                      {typeof selectedPrimer.start === "number" &&
                      typeof selectedPrimer.end === "number"
                        ? ` · ${selectedPrimer.start + 1}..${selectedPrimer.end}`
                        : ""}
                      {typeof selectedPrimer.tm === "number"
                        ? ` · Tm ${selectedPrimer.tm.toFixed(1)}°C`
                        : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopySequence(selectedPrimer.sequence, "primer")}
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-[#1A1E2B] hover:bg-[#23283A] text-slate-200 border border-white/10 shrink-0 cursor-pointer ${focusBtnClass}`}
                  >
                    {copiedTarget === "primer" ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3 text-slate-400" aria-hidden="true" />
                        <span>Copy Oligo</span>
                      </>
                    )}
                  </button>
                </div>

                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                    5&apos; → 3&apos; Oligo Sequence
                  </div>
                  <pre className="p-2 rounded-md bg-[#12151E] border border-white/[0.07] text-[11px] font-mono text-teal-200 break-all whitespace-pre-wrap select-all">
                    {selectedPrimer.sequence}
                  </pre>
                </div>
              </>
            ) : (
              <div className="space-y-1.5">
                <div className="text-[11px] text-slate-400">
                  Select any feature or primer on the map or list to inspect its DNA and translated protein preview.
                </div>
                {seqLen > 0 && (
                  <pre className="p-2 rounded-md bg-[#12151E] border border-white/[0.07] text-[11px] font-mono text-slate-300 break-all whitespace-pre-wrap">
                    {truncatePreview(construct.sequence, 140)}
                  </pre>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
};
