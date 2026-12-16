import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Camera,
  Dna,
  Download,
  Eye,
  FileUp,
  Filter,
  GitMerge,
  Maximize2,
  Plus,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { Construct, CutSite, Feature, Primer } from "@crackgene/bio-core";
import {
  CircularMapCanvas,
  type CircularMapCanvasHandle,
  LinearMapCanvas,
  type LinearMapCanvasHandle,
  SequenceCanvas,
  type SequenceCanvasHandle,
  type TranslationTrackMode,
} from "../../canvas";
import { useWorkbenchStore } from "../../store/workbench-store";

export interface SplitWorkbenchProps {
  construct: Construct | null;
  cutSites: CutSite[];
}

const TRANSLATION_MODES: Array<{ id: TranslationTrackMode; label: string }> = [
  { id: "none", label: "AA Off" },
  { id: "cds", label: "CDS AA" },
  { id: "frames_forward", label: "3-Frame" },
  { id: "frames_6", label: "6-Frame" },
];

export const SplitWorkbench: React.FC<SplitWorkbenchProps> = ({
  construct,
  cutSites,
}) => {
  const viewMode = useWorkbenchStore((s) => s.viewMode);
  const mapMode = useWorkbenchStore((s) => s.mapMode);
  const theme = useWorkbenchStore((s) => s.theme);
  const selection = useWorkbenchStore((s) => s.selection);
  const selectedFeatureId = useWorkbenchStore((s) => s.selectedFeatureId);
  const sequenceTracks = useWorkbenchStore((s) => s.sequenceTracks);
  const pendingScrollBp = useWorkbenchStore((s) => s.pendingScrollBp);
  const verificationReports = useWorkbenchStore((s) => s.verificationReports);
  const publicationMode = useWorkbenchStore((s) => s.publicationMode);
  const lastSyncPulseAt = useWorkbenchStore((s) => s.lastSyncPulseAt);

  const setSelection = useWorkbenchStore((s) => s.setSelection);
  const setSelectedFeatureId = useWorkbenchStore((s) => s.setSelectedFeatureId);
  const setHoverBp = useWorkbenchStore((s) => s.setHoverBp);
  const clearPendingScrollBp = useWorkbenchStore((s) => s.clearPendingScrollBp);
  const updateSequenceTracks = useWorkbenchStore((s) => s.updateSequenceTracks);
  const togglePublicationMode = useWorkbenchStore((s) => s.togglePublicationMode);
  const exportConstruct = useWorkbenchStore((s) => s.exportConstruct);
  const createNewConstruct = useWorkbenchStore((s) => s.createNewConstruct);
  const setMigrationWizardOpen = useWorkbenchStore((s) => s.setMigrationWizardOpen);
  const openWizard = useWorkbenchStore((s) => s.openWizard);
  const addToast = useWorkbenchStore((s) => s.addToast);

  const containerRef = useRef<HTMLDivElement>(null);
  const circularRef = useRef<CircularMapCanvasHandle>(null);
  const linearRef = useRef<LinearMapCanvasHandle>(null);
  const sequenceRef = useRef<SequenceCanvasHandle>(null);

  const [splitRatio, setSplitRatio] = useState(0.46);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [showGcRing, setShowGcRing] = useState(false);
  const [showLabels, setShowLabels] = useState(true);
  const [uniqueCuttersOnly, setUniqueCuttersOnly] = useState(false);

  const isDark = theme === "dark";
  const verificationReport = construct
    ? (verificationReports[construct.id] ?? null)
    : null;

  // Respond to external jump-to-bp requests (features, variants, CommandPalette, Bio REPL)
  useEffect(() => {
    if (pendingScrollBp === null || !construct) return;
    sequenceRef.current?.scrollToPosition(pendingScrollBp, "smooth");
    if (mapMode === "linear" || construct.topology === "linear") {
      const span = Math.min(800, Math.max(200, Math.floor(construct.sequence.length * 0.25)));
      const start = Math.max(0, pendingScrollBp - Math.floor(span / 4));
      const end = Math.min(construct.sequence.length, start + span);
      linearRef.current?.focusRange(start, end);
    }
    clearPendingScrollBp();
  }, [pendingScrollBp, construct, mapMode, clearPendingScrollBp]);

  // Split divider pointer dragging
  const handleDividerPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDraggingSplit(true);
      const container = containerRef.current;
      if (!container) return;

      const onMove = (ev: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0) return;
        const ratio = (ev.clientX - rect.left) / rect.width;
        setSplitRatio(Math.min(0.75, Math.max(0.25, ratio)));
      };

      const onUp = () => {
        setDraggingSplit(false);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [],
  );

  const handleFeatureClick = useCallback(
    (feature: Feature) => {
      const firstSeg = feature.segments[0];
      const lastSeg = feature.segments[feature.segments.length - 1];
      if (!firstSeg || !lastSeg) return;
      setSelectedFeatureId(feature.id);
      const wrapsOrigin = feature.segments.length > 1 && lastSeg.end < firstSeg.start;
      setSelection({
        start: firstSeg.start,
        end: lastSeg.end,
        wrapsOrigin,
      });
      sequenceRef.current?.scrollToPosition(firstSeg.start, "smooth");
    },
    [setSelection, setSelectedFeatureId],
  );

  const handleCutSiteClick = useCallback(
    (site: CutSite) => {
      setSelectedFeatureId(null);
      setSelection({
        start: site.recognitionStart,
        end: site.recognitionEnd,
        wrapsOrigin: site.recognitionStart > site.recognitionEnd,
      });
      sequenceRef.current?.scrollToPosition(site.topCut, "smooth");
    },
    [setSelection, setSelectedFeatureId],
  );

  const handlePrimerClick = useCallback(
    (primer: Primer) => {
      setSelectedFeatureId(null);
      setSelection({
        start: primer.start,
        end: primer.end,
        wrapsOrigin: primer.start > primer.end,
      });
      sequenceRef.current?.scrollToPosition(primer.start, "smooth");
    },
    [setSelection, setSelectedFeatureId],
  );

  const handleExportPng = useCallback(() => {
    const dataUrl = circularRef.current?.exportPng();
    if (!dataUrl || !construct) {
      addToast({ kind: "warning", title: "Switch to Circular Map to snapshot PNG" });
      return;
    }
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = `${construct.name.replace(/[^a-zA-Z0-9._-]+/g, "_")}.png`;
    a.click();
    addToast({ kind: "success", title: `Saved ${construct.name}.png` });
  }, [construct, addToast]);

  const cycleTranslationMode = useCallback(() => {
    const idx = TRANSLATION_MODES.findIndex(
      (m) => m.id === sequenceTracks.translation,
    );
    const next = TRANSLATION_MODES[(idx + 1) % TRANSLATION_MODES.length];
    updateSequenceTracks({ translation: next.id });
  }, [sequenceTracks.translation, updateSequenceTracks]);

  if (!construct) {
    return (
      <div
        className={`flex-1 flex flex-col items-center justify-center p-8 text-center ${
          isDark ? "bg-[#0B0D12] text-slate-300" : "bg-white text-slate-700"
        }`}
      >
        <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-500/20 to-cyan-500/20 border border-indigo-500/30 flex items-center justify-center mb-4">
          <Dna className="w-6 h-6 text-cyan-400" />
        </div>
        <h2 className="text-base font-semibold">No Construct Open</h2>
        <p className="text-xs text-slate-400 mt-1 max-w-sm">
          Open a plasmid from the Vault sidebar, drag & drop any{" "}
          <code className="font-mono">.dna</code>,{" "}
          <code className="font-mono">.gb</code>,{" "}
          <code className="font-mono">.ape</code>, or{" "}
          <code className="font-mono">.ab1</code> file, or start a cloning wizard.
        </p>
        <div className="mt-5 flex items-center gap-2">
          <button
            type="button"
            onClick={() => createNewConstruct()}
            className="h-8 px-3 rounded-lg text-xs font-medium bg-indigo-500 hover:bg-indigo-400 text-white flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            New Construct
          </button>
          <button
            type="button"
            onClick={() => openWizard("golden_gate")}
            className={`h-8 px-3 rounded-lg text-xs font-medium border flex items-center gap-1.5 cursor-pointer ${
              isDark
                ? "bg-[#1A1E2B] border-white/10 text-slate-200 hover:bg-white/10"
                : "bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100"
            }`}
          >
            <GitMerge className="w-3.5 h-3.5 text-cyan-400" />
            Cloning Wizard
          </button>
          <button
            type="button"
            onClick={() => setMigrationWizardOpen(true)}
            className={`h-8 px-3 rounded-lg text-xs font-medium border flex items-center gap-1.5 cursor-pointer ${
              isDark
                ? "bg-[#1A1E2B] border-white/10 text-slate-200 hover:bg-white/10"
                : "bg-slate-50 border-slate-200 text-slate-800 hover:bg-slate-100"
            }`}
          >
            <FileUp className="w-3.5 h-3.5 text-emerald-400" />
            Migrate Library
          </button>
        </div>
      </div>
    );
  }

  const effectiveMapMode =
    construct.topology === "linear" ? "linear" : mapMode;
  const showMap = viewMode === "map" || viewMode === "split";
  const showSeq = viewMode === "sequence" || viewMode === "split";
  const currentTranslationLabel =
    TRANSLATION_MODES.find((m) => m.id === sequenceTracks.translation)?.label ??
    "CDS AA";

  return (
    <div
      ref={containerRef}
      className={`flex-1 min-h-0 min-w-0 flex relative overflow-hidden ${
        draggingSplit ? "select-none cursor-col-resize" : ""
      } ${isDark ? "bg-[#0B0D12]" : "bg-white"}`}
    >
      {/* Map Pane */}
      {showMap && (
        <div
          style={
            viewMode === "split"
              ? { width: `${splitRatio * 100}%` }
              : { width: "100%" }
          }
          className="h-full min-w-0 relative flex flex-col overflow-hidden"
        >
          {/* Floating Map Controls */}
          <div
            className={`absolute top-2.5 left-2.5 z-10 flex items-center gap-1 px-1.5 py-1 rounded-lg border backdrop-blur-md text-[11px] ${
              isDark
                ? "bg-[#12151E]/85 border-white/[0.09] text-slate-300"
                : "bg-white/90 border-slate-200/90 text-slate-700 shadow-xs"
            }`}
          >
            <button
              type="button"
              onClick={() =>
                effectiveMapMode === "circular"
                  ? circularRef.current?.zoomIn()
                  : linearRef.current?.zoomIn()
              }
              title="Zoom In"
              className={`p-1 rounded transition-colors ${
                isDark ? "hover:bg-white/10" : "hover:bg-slate-100"
              }`}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                effectiveMapMode === "circular"
                  ? circularRef.current?.zoomOut()
                  : linearRef.current?.zoomOut()
              }
              title="Zoom Out"
              className={`p-1 rounded transition-colors ${
                isDark ? "hover:bg-white/10" : "hover:bg-slate-100"
              }`}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                effectiveMapMode === "circular"
                  ? circularRef.current?.resetView()
                  : linearRef.current?.resetView()
              }
              title="Reset Zoom"
              className={`p-1 rounded transition-colors ${
                isDark ? "hover:bg-white/10" : "hover:bg-slate-100"
              }`}
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>

            <span
              className={`w-px h-3.5 mx-0.5 ${
                isDark ? "bg-white/10" : "bg-slate-200"
              }`}
            />

            <button
              type="button"
              onClick={() => setUniqueCuttersOnly((v) => !v)}
              title="Show Unique Cutters Only"
              className={`px-1.5 py-0.5 rounded flex items-center gap-1 font-medium transition-colors ${
                uniqueCuttersOnly
                  ? "bg-cyan-500/20 text-cyan-300"
                  : isDark
                    ? "hover:bg-white/10 text-slate-400"
                    : "hover:bg-slate-100 text-slate-500"
              }`}
            >
              <Filter className="w-3 h-3" />
              <span>1×</span>
            </button>

            {effectiveMapMode === "circular" && (
              <>
                <button
                  type="button"
                  onClick={() => setShowGcRing((v) => !v)}
                  title="Toggle GC% Sparkline Ring"
                  className={`px-1.5 py-0.5 rounded flex items-center gap-1 font-medium transition-colors ${
                    showGcRing
                      ? "bg-emerald-500/20 text-emerald-300"
                      : isDark
                        ? "hover:bg-white/10 text-slate-400"
                        : "hover:bg-slate-100 text-slate-500"
                  }`}
                >
                  <Sparkles className="w-3 h-3" />
                  <span>GC</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowLabels((v) => !v)}
                  title="Toggle Callout Labels"
                  className={`p-1 rounded transition-colors ${
                    showLabels
                      ? isDark
                        ? "text-slate-200 hover:bg-white/10"
                        : "text-slate-800 hover:bg-slate-100"
                      : "text-slate-500 opacity-50 hover:opacity-100"
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleExportPng}
                  title="Save Map PNG Snapshot"
                  className={`cg-press p-1 rounded ${
                    isDark ? "hover:bg-white/10" : "hover:bg-slate-100"
                  }`}
                >
                  <Camera className="w-3.5 h-3.5" />
                </button>
              </>
            )}

            <span
              className={`w-px h-3.5 mx-0.5 ${
                isDark ? "bg-white/10" : "bg-slate-200"
              }`}
            />

            <button
              type="button"
              onClick={togglePublicationMode}
              title="Toggle Clean Publication Mode (Print-white vector layout, ≤10 unique cutters)"
              className={`cg-press px-1.5 py-0.5 rounded flex items-center gap-1 font-medium cursor-pointer ${
                publicationMode
                  ? "bg-indigo-500 text-white shadow-xs"
                  : isDark
                    ? "hover:bg-white/10 text-slate-300"
                    : "hover:bg-slate-100 text-slate-600"
              }`}
            >
              <BookOpen className="w-3 h-3" />
              <span>Pub</span>
            </button>

            {publicationMode && (
              <>
                <button
                  type="button"
                  onClick={() => exportConstruct(construct, "svg")}
                  title="Export Publication SVG"
                  className="cg-press px-1.5 py-0.5 rounded flex items-center gap-1 font-medium bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 hover:bg-emerald-500/30 cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>Export SVG</span>
                </button>
                {effectiveMapMode === "circular" && (
                  <button
                    type="button"
                    onClick={handleExportPng}
                    title="Export 2× Retina PNG"
                    className="cg-press px-1.5 py-0.5 rounded flex items-center gap-1 font-medium bg-cyan-500/20 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/30 cursor-pointer"
                  >
                    <Camera className="w-3 h-3" />
                    <span>2× PNG</span>
                  </button>
                )}
              </>
            )}
          </div>

          <div className="flex-1 min-h-0 w-full">
            {effectiveMapMode === "circular" ? (
              <CircularMapCanvas
                ref={circularRef}
                construct={construct}
                cutSites={cutSites}
                verification={verificationReport}
                crisprGuides={construct.crisprGuides}
                selection={selection}
                selectedFeatureId={selectedFeatureId}
                theme={theme}
                showEnzymes
                uniqueCuttersOnly={uniqueCuttersOnly}
                showPrimers
                showCrispr={Boolean(construct.crisprGuides?.length)}
                showGcRing={showGcRing}
                showVerificationRing={
                  Boolean(verificationReport) || construct.alignments.length > 0
                }
                showLabels={showLabels}
                syncPulseAt={lastSyncPulseAt}
                publicationMode={publicationMode}
                className="w-full h-full"
                onSelectionChange={setSelection}
                onFeatureClick={handleFeatureClick}
                onCutSiteClick={handleCutSiteClick}
                onPrimerClick={handlePrimerClick}
              />
            ) : (
              <LinearMapCanvas
                ref={linearRef}
                construct={construct}
                cutSites={cutSites}
                selection={selection}
                selectedFeatureId={selectedFeatureId}
                theme={theme}
                showEnzymes
                uniqueCuttersOnly={uniqueCuttersOnly}
                showPrimers
                publicationMode={publicationMode}
                className="w-full h-full"
                onSelectionChange={setSelection}
                onFeatureClick={handleFeatureClick}
                onCutSiteClick={handleCutSiteClick}
                onPrimerClick={handlePrimerClick}
              />
            )}
          </div>
        </div>
      )}

      {/* Draggable Split Divider */}
      {viewMode === "split" && (
        <div
          role="separator"
          aria-orientation="vertical"
          onPointerDown={handleDividerPointerDown}
          onDoubleClick={() => setSplitRatio(0.46)}
          title="Drag to resize · Double-click to reset"
          className={`w-1.5 shrink-0 cursor-col-resize relative group transition-colors ${
            draggingSplit
              ? "bg-indigo-500/60"
              : isDark
                ? "bg-white/[0.04] hover:bg-indigo-500/40"
                : "bg-slate-200/80 hover:bg-indigo-500/40"
          }`}
        >
          <div
            className={`absolute inset-y-0 left-1/2 -translate-x-1/2 w-px ${
              isDark ? "bg-white/[0.08]" : "bg-slate-300"
            }`}
          />
        </div>
      )}

      {/* Sequence Pane */}
      {showSeq && (
        <div
          style={
            viewMode === "split"
              ? { width: `${(1 - splitRatio) * 100}%` }
              : { width: "100%" }
          }
          className="h-full min-w-0 flex flex-col overflow-hidden"
        >
          {/* Compact Sequence Track Toggle Bar */}
          <div
            className={`h-8 shrink-0 px-2.5 flex items-center justify-between gap-2 border-b text-[11px] overflow-x-auto no-scrollbar ${
              isDark
                ? "bg-[#10131C]/80 border-white/[0.07] text-slate-400"
                : "bg-slate-50/90 border-slate-200 text-slate-600"
            }`}
          >
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={cycleTranslationMode}
                title="Cycle Amino Acid Translation Track"
                className={`px-2 py-0.5 rounded font-medium transition-colors ${
                  sequenceTracks.translation !== "none"
                    ? "bg-indigo-500/20 text-indigo-300"
                    : isDark
                      ? "hover:bg-white/[0.06] text-slate-400"
                      : "hover:bg-slate-200/70 text-slate-500"
                }`}
              >
                {currentTranslationLabel}
              </button>

              {sequenceTracks.translation !== "none" && (
                <button
                  type="button"
                  onClick={() =>
                    updateSequenceTracks({
                      aminoAcidFormat:
                        sequenceTracks.aminoAcidFormat === "1-letter"
                          ? "3-letter"
                          : "1-letter",
                    })
                  }
                  title="Toggle 1-letter / 3-letter Amino Acid Codes"
                  className={`px-1.5 py-0.5 rounded font-mono text-[10px] transition-colors ${
                    isDark
                      ? "bg-white/[0.06] text-slate-300 hover:bg-white/10"
                      : "bg-slate-200/80 text-slate-700 hover:bg-slate-300/70"
                  }`}
                >
                  {sequenceTracks.aminoAcidFormat === "1-letter" ? "M" : "Met"}
                </button>
              )}

              {(
                [
                  ["complement", "Comp"],
                  ["features", "Features"],
                  ["enzymes", "Cut Sites"],
                  ["primers", "Primers"],
                  ["alignments", "Reads"],
                ] as const
              ).map(([key, label]) => {
                const active = sequenceTracks[key];
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => updateSequenceTracks({ [key]: !active })}
                    className={`px-1.5 py-0.5 rounded font-medium transition-colors ${
                      active
                        ? isDark
                          ? "bg-white/[0.09] text-slate-100"
                          : "bg-white text-slate-900 shadow-2xs border border-slate-200"
                        : isDark
                          ? "text-slate-500 hover:text-slate-300"
                          : "text-slate-400 hover:text-slate-700"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <span className="cg-mono-num text-[10px] text-slate-500 shrink-0 hidden sm:inline">
              {construct.sequence.length.toLocaleString()} bp
            </span>
          </div>

          <div className="flex-1 min-h-0 w-full">
            <SequenceCanvas
              ref={sequenceRef}
              construct={construct}
              cutSites={cutSites}
              alignments={construct.alignments}
              selection={selection}
              selectedFeatureId={selectedFeatureId}
              theme={theme}
              tracks={{
                ...sequenceTracks,
                uniqueCuttersOnly:
                  sequenceTracks.uniqueCuttersOnly || uniqueCuttersOnly,
              }}
              className="w-full h-full"
              onSelectionChange={setSelection}
              onFeatureClick={handleFeatureClick}
              onCutSiteClick={handleCutSiteClick}
              onPrimerClick={handlePrimerClick}
              onHoverPositionChange={setHoverBp}
            />
          </div>
        </div>
      )}
    </div>
  );
};
