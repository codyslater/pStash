import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Copy,
  Crosshair,
  FlaskConical,
  Pencil,
  Plus,
  Radio,
  RotateCw,
  Scissors,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import {
  type Construct,
  type FeatureType,
  calculateTm,
  checkEditCdsImpact,
  cleanPastedDna,
  gcContent,
  reverseComplement,
  sliceCircular,
  translateDna,
} from "@crackgene/bio-core";
import { useWorkbenchStore } from "../../store/workbench-store";

export interface SelectionHudProps {
  construct: Construct | null;
}

const FEATURE_COLOR_BY_TYPE: Partial<Record<FeatureType, string>> = {
  CDS: "#6366F1",
  promoter: "#F59E0B",
  terminator: "#F43F5E",
  tag: "#14B8A6",
  reporter: "#06B6D4",
  resistance: "#10B981",
  rep_origin: "#A855F7",
  misc_feature: "#64748B",
};

const POLYMERASE_LABEL: Record<string, string> = {
  q5: "Q5",
  phusion: "Phusion",
  taq: "Taq",
  basic: "Basic",
};

export const SelectionHud: React.FC<SelectionHudProps> = ({ construct }) => {
  const selection = useWorkbenchStore((s) => s.selection);
  const hoverBp = useWorkbenchStore((s) => s.hoverBp);
  const theme = useWorkbenchStore((s) => s.theme);
  const defaultPolymerase = useWorkbenchStore((s) => s.defaultPolymerase);
  const wsBridgeStatus = useWorkbenchStore((s) => s.wsBridgeStatus);

  const setSelection = useWorkbenchStore((s) => s.setSelection);
  const updateConstruct = useWorkbenchStore((s) => s.updateConstruct);
  const addPrimerToActive = useWorkbenchStore((s) => s.addPrimerToActive);
  const setRightInspectorTab = useWorkbenchStore((s) => s.setRightInspectorTab);
  const openWizard = useWorkbenchStore((s) => s.openWizard);
  const setTerminalOpen = useWorkbenchStore((s) => s.setTerminalOpen);
  const copyToClipboard = useWorkbenchStore((s) => s.copyToClipboard);
  const addToast = useWorkbenchStore((s) => s.addToast);
  const rotateActiveOrigin = useWorkbenchStore((s) => s.rotateActiveOrigin);
  const editActiveSequence = useWorkbenchStore((s) => s.editActiveSequence);

  const [addingFeature, setAddingFeature] = useState(false);
  const [featureName, setFeatureName] = useState("");
  const [featureType, setFeatureType] = useState<FeatureType>("misc_feature");

  // Inline Base Edit popover state
  const [editingBases, setEditingBases] = useState(false);
  const [editMode, setEditMode] = useState<"replace" | "insert" | "delete">("replace");
  const [editSeqInput, setEditSeqInput] = useState("");

  const isDark = theme === "dark";

  const metrics = useMemo(() => {
    if (!construct || !selection) return null;
    const seqLen = construct.sequence.length;
    if (seqLen === 0) return null;

    const wraps = selection.wrapsOrigin ?? selection.start > selection.end;
    const selectedSeq = wraps
      ? sliceCircular(construct.sequence, selection.start, selection.end)
      : construct.sequence.slice(selection.start, selection.end);

    if (!selectedSeq) return null;

    const bpLen = selectedSeq.length;
    const gc = gcContent(selectedSeq);
    const tmResult =
      bpLen <= 200
        ? calculateTm(selectedSeq, { polymerase: defaultPolymerase })
        : null;
    const aa = translateDna(selectedSeq, { frame: 0 });
    const aaCount = Math.floor(bpLen / 3);

    return {
      selectedSeq,
      bpLen,
      displayStart: selection.start + 1,
      displayEnd: selection.end === 0 ? seqLen : selection.end,
      gc,
      tm: tmResult ? tmResult.tm : null,
      aa,
      aaCount,
    };
  }, [construct, selection, defaultPolymerase]);

  const overallGc = useMemo(() => {
    if (!construct || construct.sequence.length === 0) return 0;
    return gcContent(construct.sequence);
  }, [construct]);

  const cleanedEdit = useMemo(() => cleanPastedDna(editSeqInput, true), [editSeqInput]);

  const editImpact = useMemo(() => {
    if (!editingBases || !construct || !selection) return null;
    const wraps = selection.wrapsOrigin ?? selection.start > selection.end;
    if (wraps) return null;
    const start = selection.start;
    const end = editMode === "insert" ? selection.start : selection.end;
    const rep = editMode === "delete" ? "" : cleanedEdit.sequence;
    return checkEditCdsImpact(construct, start, end, rep);
  }, [editingBases, construct, selection, editMode, cleanedEdit.sequence]);

  const openEditBases = () => {
    if (!metrics) return;
    setAddingFeature(false);
    setEditMode("replace");
    setEditSeqInput(metrics.bpLen <= 120 ? metrics.selectedSeq : "");
    setEditingBases((v) => !v);
  };

  const handleConfirmBaseEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!construct || !selection) return;
    const wraps = selection.wrapsOrigin ?? selection.start > selection.end;
    if (wraps) {
      addToast({
        kind: "warning",
        title: "Origin-wrapping selection cannot be edited directly",
        description: "Rotate origin first or select a contiguous range.",
      });
      return;
    }
    if (editMode !== "delete" && cleanedEdit.sequence.length === 0) return;
    editActiveSequence(editMode, selection.start, selection.end, editSeqInput);
    setEditingBases(false);
    setEditSeqInput("");
  };

  const handleQuickAddPrimer = () => {
    if (!construct || !selection || !metrics) return;
    if (metrics.bpLen > 120) {
      addToast({
        kind: "warning",
        title: "Selection is longer than 120 bp",
        description: "Select 15–60 bp for a direct primer, or click Design Primers.",
      });
      return;
    }
    const name = `${construct.name}_P${construct.primers.length + 1}`;
    addPrimerToActive({
      id: `primer-${Date.now()}`,
      name,
      sequence: metrics.selectedSeq,
      start: selection.start,
      end: selection.end,
      strand: 1,
      tm: metrics.tm ? Number(metrics.tm.toFixed(1)) : undefined,
      gcPercent: Number(metrics.gc.toFixed(1)),
      color: "#14B8A6",
    });
    addToast({
      kind: "success",
      title: `Added primer ${name}`,
      description: `${metrics.bpLen} nt · ${POLYMERASE_LABEL[defaultPolymerase]} Tm ${metrics.tm?.toFixed(1) ?? "—"}°C`,
    });
  };

  const handleConfirmAddFeature = (e: React.FormEvent) => {
    e.preventDefault();
    if (!construct || !selection || !featureName.trim()) return;
    const wraps = selection.wrapsOrigin ?? selection.start > selection.end;
    const segments = wraps
      ? [
          { start: selection.start, end: construct.sequence.length },
          { start: 0, end: selection.end },
        ]
      : [{ start: selection.start, end: selection.end }];

    const newFeat = {
      id: `feat-${Date.now()}`,
      name: featureName.trim(),
      type: featureType,
      segments,
      strand: 1 as const,
      color: FEATURE_COLOR_BY_TYPE[featureType] ?? "#6366F1",
    };

    updateConstruct(
      { ...construct, features: [...construct.features, newFeat] },
      `Add feature ${newFeat.name}`,
    );
    setFeatureName("");
    setAddingFeature(false);
    addToast({
      kind: "success",
      title: `Annotated ${newFeat.name}`,
      description: `${metrics?.displayStart.toLocaleString()}..${metrics?.displayEnd.toLocaleString()}`,
    });
  };

  // Active Selection HUD
  if (construct && selection && metrics) {
    const wraps = selection.wrapsOrigin ?? selection.start > selection.end;
    const hasDanger = editImpact?.severity === "danger";
    const hasWarning = editImpact?.severity === "warning";

    return (
      <footer
        className={`relative h-10 shrink-0 px-3 border-t flex items-center justify-between gap-2 text-xs backdrop-blur-md cg-hud-rise transition-colors ${
          isDark
            ? "bg-[#12151E]/95 border-indigo-500/30 text-slate-100"
            : "bg-indigo-50/95 border-indigo-200 text-slate-900"
        }`}
      >
        {/* Inline Base Edit + Live CDS Frameshift Warning Popover */}
        {editingBases && (
          <form
            onSubmit={handleConfirmBaseEdit}
            className={`absolute bottom-11 right-3 z-30 w-[340px] max-w-[92vw] space-y-2 p-3 rounded-xl border shadow-2xl cg-modal-in ${
              isDark
                ? "bg-[#1A1E2B] border-white/15 text-slate-100"
                : "bg-white border-slate-300 text-slate-900"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Pencil className="w-3.5 h-3.5 text-cyan-400" />
                <span className="text-xs font-semibold">Edit Sequence Bases</span>
                <span className="font-mono text-[10px] text-slate-400">
                  {metrics.displayStart}..{metrics.displayEnd}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setEditingBases(false)}
                className="p-0.5 text-slate-400 hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Mode Pills */}
            <div className="grid grid-cols-3 gap-1 text-[11px]">
              {(
                [
                  ["replace", "Replace"],
                  ["insert", "Insert Before"],
                  ["delete", "Delete"],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setEditMode(m)}
                  className={`py-1 rounded-md font-medium transition-colors cursor-pointer ${
                    editMode === m
                      ? m === "delete"
                        ? "bg-rose-500/20 text-rose-300 border border-rose-500/40"
                        : "bg-indigo-500 text-white"
                      : isDark
                        ? "bg-white/[0.06] text-slate-300 hover:bg-white/10"
                        : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {editMode !== "delete" && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-slate-400">
                  <span>DNA Sequence (FASTA / GenBank / 5'-3' auto-cleaned)</span>
                  <span className="font-mono tabular-nums text-cyan-400">
                    {cleanedEdit.sequence.length} bp
                  </span>
                </div>
                <textarea
                  rows={2}
                  autoFocus
                  value={editSeqInput}
                  onChange={(e) => setEditSeqInput(e.target.value)}
                  placeholder="Paste or type ACGT bases..."
                  spellCheck={false}
                  className={`w-full rounded-md border px-2 py-1.5 font-mono text-xs outline-none ${
                    isDark
                      ? "bg-[#0B0D12] border-white/10 text-slate-100 focus:border-cyan-400"
                      : "bg-slate-50 border-slate-300 text-slate-900 focus:border-indigo-500"
                  }`}
                />
                {cleanedEdit.strippedCount > 0 && (
                  <div className="text-[10px] text-cyan-400">
                    Cleaned {cleanedEdit.strippedCount} non-DNA char(s)
                    {cleanedEdit.hadFastaHeader ? " (FASTA header stripped)" : ""}
                    {cleanedEdit.convertedRnaU ? " · U→T" : ""}
                  </div>
                )}
              </div>
            )}

            {/* Live CDS Frame-Safety Banner */}
            {wraps ? (
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
                Origin-wrapping range selected — rotate origin first to edit across bp 1.
              </div>
            ) : editImpact ? (
              <div
                className={`rounded-lg border px-2.5 py-2 text-[11px] space-y-1 ${
                  hasDanger
                    ? isDark
                      ? "border-rose-500/45 bg-rose-500/15 text-rose-200"
                      : "border-rose-300 bg-rose-50 text-rose-800"
                    : hasWarning
                      ? isDark
                        ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
                        : "border-amber-300 bg-amber-50 text-amber-800"
                      : isDark
                        ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-300"
                        : "border-emerald-200 bg-emerald-50 text-emerald-800"
                }`}
              >
                {editImpact.affectedFeatures.length === 0 ? (
                  <div className="flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Frame-safe edit (0 CDS disrupted)</span>
                  </div>
                ) : (
                  editImpact.affectedFeatures.map((af) => (
                    <div key={af.featureId} className="flex items-start gap-1.5">
                      {af.frameshift || af.introducesPrematureStop ? (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
                      ) : af.impact === "in_frame_indel" || af.impact === "missense" ? (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-400" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-400" />
                      )}
                      <div className="leading-snug">
                        <span className="font-bold uppercase tracking-wide mr-1">
                          {af.frameshift
                            ? "FRAMESHIFT"
                            : af.introducesPrematureStop
                              ? "PREMATURE STOP"
                              : af.impact === "in_frame_indel"
                                ? "IN-FRAME INDEL"
                                : af.impact === "missense"
                                  ? "MISSENSE"
                                  : "FRAME-SAFE"}
                        </span>
                        <span>in {af.featureName}: {af.summary}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => setEditingBases(false)}
                className={`h-7 px-2.5 rounded-md text-[11px] font-medium cursor-pointer ${
                  isDark
                    ? "bg-white/[0.06] text-slate-300 hover:bg-white/10"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={wraps || (editMode !== "delete" && cleanedEdit.sequence.length === 0)}
                className={`cg-press h-7 px-3 rounded-md text-[11px] font-semibold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  hasDanger
                    ? "bg-rose-600 hover:bg-rose-500"
                    : "bg-indigo-500 hover:bg-indigo-400"
                }`}
              >
                {hasDanger
                  ? "Apply Anyway"
                  : editMode === "delete"
                    ? `Delete ${metrics.bpLen} bp`
                    : "Apply Edit"}
              </button>
            </div>
          </form>
        )}

        {/* Inline Quick-Add Feature Popover */}
        {addingFeature && (
          <form
            onSubmit={handleConfirmAddFeature}
            className={`absolute bottom-11 left-3 z-30 flex items-center gap-1.5 p-2 rounded-xl border shadow-xl cg-modal-in ${
              isDark
                ? "bg-[#1A1E2B] border-white/15 text-slate-100"
                : "bg-white border-slate-300 text-slate-900"
            }`}
          >
            <input
              type="text"
              autoFocus
              value={featureName}
              onChange={(e) => setFeatureName(e.target.value)}
              placeholder="Feature name (e.g. Linker)"
              className={`h-7 px-2 rounded-md border text-xs outline-none w-44 ${
                isDark
                  ? "bg-[#0B0D12] border-white/10 text-slate-100 focus:border-indigo-400"
                  : "bg-slate-50 border-slate-300 text-slate-900 focus:border-indigo-500"
              }`}
            />
            <select
              value={featureType}
              onChange={(e) => setFeatureType(e.target.value as FeatureType)}
              className={`h-7 px-1.5 rounded-md border text-xs outline-none ${
                isDark
                  ? "bg-[#0B0D12] border-white/10 text-slate-200"
                  : "bg-slate-50 border-slate-300 text-slate-800"
              }`}
            >
              <option value="misc_feature">misc_feature</option>
              <option value="CDS">CDS</option>
              <option value="promoter">promoter</option>
              <option value="terminator">terminator</option>
              <option value="tag">tag</option>
              <option value="reporter">reporter</option>
              <option value="resistance">resistance</option>
              <option value="rep_origin">rep_origin</option>
            </select>
            <button
              type="submit"
              className="h-7 px-2.5 rounded-md bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-medium flex items-center gap-1 cursor-pointer"
            >
              <Check className="w-3 h-3" />
              Add
            </button>
            <button
              type="button"
              onClick={() => setAddingFeature(false)}
              className="p-1 text-slate-400 hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </form>
        )}

        {/* Left: ApE-Style Real-Time Selection Telemetry */}
        <div className="flex items-center gap-1.5 shrink-0 cg-mono-num">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-semibold shrink-0 ${
              isDark
                ? "bg-indigo-500/20 text-indigo-300"
                : "bg-indigo-600/12 text-indigo-700"
            }`}
          >
            {metrics.bpLen.toLocaleString()} bp
          </span>
          <span className={isDark ? "text-slate-300" : "text-slate-700"}>
            ({metrics.displayStart.toLocaleString()}..
            {metrics.displayEnd.toLocaleString()})
          </span>
          <span className={isDark ? "text-slate-500" : "text-slate-400"}>·</span>
          <span className="shrink-0">
            <span className={isDark ? "text-slate-400" : "text-slate-500"}>GC </span>
            <span
              className={`font-semibold ${
                isDark ? "text-cyan-400" : "text-cyan-700"
              }`}
            >
              {metrics.gc.toFixed(1)}%
            </span>
          </span>
          {metrics.tm !== null && (
            <>
              <span className={isDark ? "text-slate-500" : "text-slate-400"}>·</span>
              <span className="shrink-0">
                <span className={isDark ? "text-slate-400" : "text-slate-500"}>
                  {POLYMERASE_LABEL[defaultPolymerase]} Tm{" "}
                </span>
                <span
                  className={`font-semibold ${
                    isDark ? "text-emerald-400" : "text-emerald-700"
                  }`}
                >
                  {metrics.tm.toFixed(1)}°C
                </span>
              </span>
            </>
          )}
          {metrics.aaCount > 0 && (
            <>
              <span className={`hidden md:inline ${isDark ? "text-slate-500" : "text-slate-400"}`}>·</span>
              <span
                title={metrics.aa}
                className={`shrink-0 hidden md:inline ${
                  isDark ? "text-slate-300" : "text-slate-700"
                }`}
              >
                {metrics.aaCount} aa{" "}
                <span className={`hidden 2xl:inline ${isDark ? "text-slate-500" : "text-slate-500"}`}>(Frame +1)</span>
              </span>
            </>
          )}
        </div>

        {/* Right: 1-Click Action Chips */}
        <div className="flex items-center gap-1 min-w-0">
          <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => copyToClipboard(metrics.selectedSeq, `${metrics.bpLen} bp DNA`)}
            className={`h-6 px-2 rounded-md text-[11px] font-medium flex items-center gap-1 shrink-0 transition-colors cursor-pointer ${
              isDark
                ? "bg-white/[0.07] hover:bg-white/[0.13] text-slate-200"
                : "bg-white hover:bg-slate-100 text-slate-800 border border-slate-200"
            }`}
          >
            <Copy className="w-3 h-3" />
            Copy
          </button>

          <button
            type="button"
            onClick={() =>
              copyToClipboard(
                reverseComplement(metrics.selectedSeq),
                `${metrics.bpLen} bp RevComp`,
              )
            }
            title="Copy Reverse Complement (Cmd+Shift+C)"
            className={`h-6 px-2 rounded-md text-[11px] font-medium flex items-center gap-1 shrink-0 transition-colors cursor-pointer ${
              isDark
                ? "bg-white/[0.07] hover:bg-white/[0.13] text-slate-200"
                : "bg-white hover:bg-slate-100 text-slate-800 border border-slate-200"
            }`}
          >
            <ArrowLeftRight className="w-3 h-3" />
            RevComp
          </button>

          <button
            type="button"
            onClick={() =>
              copyToClipboard(metrics.aa, `${metrics.aaCount} aa translation`)
            }
            className={`hidden 2xl:flex h-6 px-2 rounded-md text-[11px] font-medium items-center gap-1 shrink-0 transition-colors cursor-pointer ${
              isDark
                ? "bg-white/[0.07] hover:bg-white/[0.13] text-slate-200"
                : "bg-white hover:bg-slate-100 text-slate-800 border border-slate-200"
            }`}
          >
            <Sparkles className="w-3 h-3 text-amber-400" />
            Translate
          </button>

          <button
            type="button"
            onClick={handleQuickAddPrimer}
            className={`hidden 2xl:flex h-6 px-2 rounded-md text-[11px] font-medium items-center gap-1 shrink-0 transition-colors cursor-pointer ${
              isDark
                ? "bg-teal-500/15 hover:bg-teal-500/25 text-teal-300 border border-teal-500/25"
                : "bg-teal-50 hover:bg-teal-100 text-teal-700 border border-teal-200"
            }`}
          >
            <Plus className="w-3 h-3" />
            Primer
          </button>

          <button
            type="button"
            onClick={openEditBases}
            title="Edit selected bases with live CDS frameshift & stop-codon check"
            className={`cg-press h-6 px-2 rounded-md text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer ${
              editingBases
                ? "bg-cyan-500 text-white"
                : isDark
                  ? "bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/25"
                  : "bg-cyan-50 hover:bg-cyan-100 text-cyan-700 border border-cyan-200"
            }`}
          >
            <Pencil className="w-3 h-3" />
            Edit
          </button>

          {construct.topology === "circular" && (
            <button
              type="button"
              onClick={() => rotateActiveOrigin(selection.start)}
              aria-label="Set Origin"
              title={`Set plasmid origin (bp 1) to bp ${metrics.displayStart}`}
              className={`cg-press h-6 px-2 rounded-md text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer ${
                isDark
                  ? "bg-white/[0.07] hover:bg-white/[0.13] text-slate-200"
                  : "bg-white hover:bg-slate-100 text-slate-800 border border-slate-200"
              }`}
            >
              <RotateCw className="w-3 h-3 text-cyan-400" />
              Origin
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setEditingBases(false);
              setAddingFeature((v) => !v);
            }}
            className={`cg-press h-6 px-2 rounded-md text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer ${
              isDark
                ? "bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/25"
                : "bg-indigo-100/70 hover:bg-indigo-100 text-indigo-700 border border-indigo-200"
            }`}
          >
            <BookmarkPlus className="w-3 h-3" />
            Feature
          </button>

          <button
            type="button"
            onClick={() => openWizard("pcr_sdm")}
            title="Site-Directed Mutagenesis (SDM)"
            className={`hidden sm:flex h-6 px-2 rounded-md text-[11px] font-medium items-center gap-1 shrink-0 transition-colors cursor-pointer ${
              isDark
                ? "bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/25"
                : "bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200"
            }`}
          >
            <FlaskConical className="w-3 h-3" />
            SDM
          </button>

          <button
            type="button"
            onClick={() => setRightInspectorTab("primers")}
            title="Design Primers"
            className={`hidden 2xl:flex h-6 px-2 rounded-md text-[11px] font-medium items-center gap-1 shrink-0 transition-colors cursor-pointer ${
              isDark
                ? "bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/25"
                : "bg-cyan-50 hover:bg-cyan-100 text-cyan-700 border border-cyan-200"
            }`}
          >
            <Scissors className="w-3 h-3" />
            Design Primers
          </button>

          <button
            type="button"
            onClick={() => setRightInspectorTab("crispr")}
            title="CRISPR gRNA Designer"
            className={`hidden 2xl:flex h-6 px-2 rounded-md text-[11px] font-medium items-center gap-1 shrink-0 transition-colors cursor-pointer ${
              isDark
                ? "bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/25"
                : "bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200"
            }`}
          >
            <Crosshair className="w-3 h-3" />
            CRISPR
          </button>
          </div>

          <button
            type="button"
            onClick={() => setSelection(null)}
            title="Clear Selection (Esc)"
            className={`p-1 rounded shrink-0 ml-0.5 ${
              isDark
                ? "hover:bg-white/10 text-slate-400 hover:text-slate-200"
                : "hover:bg-slate-200/80 text-slate-500 hover:text-slate-800"
            }`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </footer>
    );
  }

  // Idle Subtle Status Bar
  return (
    <footer
      className={`h-7 shrink-0 px-3 border-t flex items-center justify-between gap-3 text-[11px] select-none transition-colors ${
        isDark
          ? "bg-[#10131C] border-white/[0.07] text-slate-400"
          : "bg-[#F8FAFC] border-slate-200 text-slate-500"
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0 cg-mono-num">
        {construct ? (
          <>
            <span
              className={`font-sans font-medium truncate ${
                isDark ? "text-slate-200" : "text-slate-800"
              }`}
            >
              {construct.name}
            </span>
            <span className="opacity-40">·</span>
            <span>{construct.sequence.length.toLocaleString()} bp</span>
            <span className="opacity-40">·</span>
            <span className="capitalize">{construct.topology}</span>
            <span className="opacity-40 hidden sm:inline">·</span>
            <span className="hidden sm:inline">GC {overallGc.toFixed(1)}%</span>
            <span className="opacity-40 hidden md:inline">·</span>
            <span className="hidden md:inline">
              {construct.features.length} features · {construct.primers.length}{" "}
              primers
            </span>
            {(construct.metadata.methylation.dam ||
              construct.metadata.methylation.dcm ||
              construct.metadata.methylation.cpg) && (
              <span className="hidden lg:inline-flex items-center gap-1 text-[10px] text-amber-400/90">
                {[
                  construct.metadata.methylation.dam ? "Dam+" : null,
                  construct.metadata.methylation.dcm ? "Dcm+" : null,
                  construct.metadata.methylation.cpg ? "CpG+" : null,
                ]
                  .filter(Boolean)
                  .join(" ")}
              </span>
            )}
          </>
        ) : (
          <span>Ready — Drag plasmid files to open</span>
        )}
      </div>

      <div className="flex items-center gap-3 shrink-0 cg-mono-num">
        {hoverBp !== null && (
          <span className="text-cyan-400">
            bp {(hoverBp + 1).toLocaleString()}
          </span>
        )}

        <button
          type="button"
          onClick={() => setTerminalOpen(true)}
          className="inline-flex items-center gap-1 hover:text-cyan-400 transition-colors cursor-pointer"
        >
          <Terminal className="w-3 h-3" />
          <span className="font-sans">Bio Console</span>
          <kbd className="text-[10px] opacity-60">⌃`</kbd>
        </button>

        <span
          className={`inline-flex items-center gap-1 font-sans ${
            wsBridgeStatus === "connected" ? "text-emerald-400" : "opacity-60"
          }`}
        >
          <Radio className="w-3 h-3" />
          <span>{wsBridgeStatus === "connected" ? "CLI Live" : "Local"}</span>
        </span>
      </div>
    </footer>
  );
};
