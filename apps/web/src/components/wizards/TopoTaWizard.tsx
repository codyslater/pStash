import React, { useEffect, useMemo, useState } from "react";
import {
  simulateTopoTaCloning,
  type PolymeraseId,
  type Primer,
  type PrimerOrderEntry,
  type TopoTaMode,
  type TopoTaResult,
} from "@pstash/bio-core";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Compass,
  Copy,
  FileText,
  FlipHorizontal2,
  FlaskConical,
  Sparkles,
} from "lucide-react";
import { copyToClipboard } from "../panels/panelTheme";
import type { WizardPanelProps } from "./types";
import {
  CliFooterBar,
  ErrorBanner,
  ExportActionButtons,
  NonDnaExcludedNote,
  POLYMERASE_OPTIONS,
  WarningsBanner,
  cleanDnaInput,
  createCustomDnaConstruct,
  filterDnaConstructs,
  formatBp,
  getFeatureSpan,
  getWizardTheme,
  isDnaConstruct,
  safeFileSlug,
} from "./shared";

const TOPO_MODES: Array<{
  id: TopoTaMode;
  label: string;
  subtitle: string;
}> = [
  { id: "topo_ta", label: "TOPO TA", subtitle: "3'-A overhang + Topo I" },
  { id: "zero_blunt", label: "Zero Blunt", subtitle: "Blunt-end PCR + Topo I" },
  { id: "directional_topo", label: "Directional TOPO", subtitle: "5'-CACC → GTGG (Fwd)" },
  { id: "ta_ligation", label: "TA Ligation", subtitle: "T-vector + T4 Ligase" },
];

function primerOrderToPrimer(entry: PrimerOrderEntry, idx: number, isDirectional: boolean): Primer {
  const isRev = entry.name.endsWith("_R");
  return {
    id: `topo-primer-${Date.now()}-${idx}`,
    name: entry.name,
    sequence: entry.sequence,
    start: 0,
    end: 0,
    strand: isRev ? -1 : 1,
    tailLength: !isRev && isDirectional && entry.sequence.startsWith("CACC") ? 4 : 0,
    tm: entry.tm,
    tmFull: entry.tm,
    gcPercent: entry.gcPercent,
    color: "#14B8A6",
    notes: entry.notes,
  };
}

export const TopoTaWizard: React.FC<WizardPanelProps> = ({
  constructs,
  activeConstruct,
  defaultPolymerase,
  theme,
  onClose,
  onConstructCreated,
  onCopyCli,
}) => {
  const t = getWizardTheme(theme);
  const { dnaConstructs, excludedCount } = useMemo(
    () => filterDnaConstructs(constructs),
    [constructs],
  );
  const activeDna = useMemo(
    () => (activeConstruct && isDnaConstruct(activeConstruct) ? activeConstruct : null),
    [activeConstruct],
  );

  const [mode, setMode] = useState<TopoTaMode>("topo_ta");
  const [orientation, setOrientation] = useState<"forward" | "reverse">("forward");
  const [polymerase, setPolymerase] = useState<PolymeraseId>(defaultPolymerase ?? "taq");
  const [productName, setProductName] = useState("");
  const [showProtocol, setShowProtocol] = useState(false);
  const [copiedPrimerName, setCopiedPrimerName] = useState<string | null>(null);

  // Insert source
  const [insertSource, setInsertSource] = useState<"construct" | "custom">("construct");
  const [insertConstructId, setInsertConstructId] = useState<string>(
    () => activeDna?.id ?? dnaConstructs[0]?.id ?? "",
  );
  const [insertFeatureId, setInsertFeatureId] = useState<string>(() => {
    const c = activeDna ?? dnaConstructs[0];
    const cds = c?.features.find((f) => f.type === "reporter" || f.type === "CDS");
    return cds?.id ?? "";
  });
  const [customInsertName, setCustomInsertName] = useState("PCR_Amplicon");
  const [customInsertSeq, setCustomInsertSeq] = useState("");

  // Vector source (prefer pUC19 or second construct)
  const [vectorConstructId, setVectorConstructId] = useState<string>(() => {
    const puc = dnaConstructs.find((c) => c.name.toLowerCase().includes("puc19"));
    return puc?.id ?? dnaConstructs.find((c) => c.id !== activeDna?.id)?.id ?? dnaConstructs[0]?.id ?? "";
  });

  const selectedVector = dnaConstructs.find((c) => c.id === vectorConstructId);
  const defaultMcsSite = useMemo(() => {
    if (!selectedVector) return 0;
    const mcs = selectedVector.features.find((f) => f.type === "MCS");
    if (mcs?.segments[0]) {
      return Math.floor((mcs.segments[0].start + mcs.segments[0].end) / 2);
    }
    return 0;
  }, [selectedVector]);

  const [insertionSiteInput, setInsertionSiteInput] = useState<string>("");

  useEffect(() => {
    if (defaultPolymerase) {
      setPolymerase(defaultPolymerase);
    }
  }, [defaultPolymerase]);

  useEffect(() => {
    if (mode === "directional_topo" && orientation !== "forward") {
      setOrientation("forward");
    }
  }, [mode, orientation]);

  const resolvedInsert = useMemo(() => {
    if (insertSource === "custom") {
      const cleaned = cleanDnaInput(customInsertSeq);
      if (cleaned.length < 6) return null;
      return {
        construct: createCustomDnaConstruct(
          "topo-custom-insert",
          customInsertName.trim() || "PCR_Amplicon",
          cleaned,
        ),
        start: 0,
        end: cleaned.length,
      };
    }
    const c = dnaConstructs.find((x) => x.id === insertConstructId);
    if (!c) return null;
    const feat = c.features.find((f) => f.id === insertFeatureId);
    if (feat && feat.segments.length > 0) {
      const span = getFeatureSpan(feat, c.sequence.length);
      return { construct: c, start: span.start, end: span.end };
    }
    return { construct: c, start: 0, end: c.sequence.length };
  }, [
    insertSource,
    customInsertSeq,
    customInsertName,
    dnaConstructs,
    insertConstructId,
    insertFeatureId,
  ]);

  const parsedInsertionSite = useMemo(() => {
    if (!insertionSiteInput.trim()) return undefined;
    const n = Number(insertionSiteInput);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n) - 1) : undefined;
  }, [insertionSiteInput]);

  const simulation = useMemo<{
    result: TopoTaResult | null;
    error: string | null;
  }>(() => {
    if (!resolvedInsert) {
      return { result: null, error: "Select or paste a valid insert sequence (>= 6 bp)." };
    }
    if (!selectedVector) {
      return { result: null, error: "Select a recipient TOPO / T-vector from the Vault." };
    }
    try {
      const res = simulateTopoTaCloning({
        mode,
        insert: resolvedInsert.construct,
        insertStart: resolvedInsert.start,
        insertEnd: resolvedInsert.end,
        vector: selectedVector,
        insertionSite: parsedInsertionSite,
        orientation,
        outputName: productName.trim() || undefined,
        thermo: { polymerase },
      });
      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    resolvedInsert,
    selectedVector,
    mode,
    parsedInsertionSite,
    orientation,
    productName,
    polymerase,
  ]);

  const cliCommand = useMemo(() => {
    const ins = safeFileSlug(resolvedInsert?.construct.name || "insert");
    const vec = safeFileSlug(selectedVector?.name || "vector");
    const out = safeFileSlug(simulation.result?.construct.name || productName || `${vec}-${ins}`);
    return `pstash clone topo --mode ${mode} --insert ${ins}.pstash.json --vector ${vec}.pstash.json --orientation ${orientation} -o ${out}.pstash.json`;
  }, [resolvedInsert, selectedVector, simulation.result, productName, mode, orientation]);

  const handleCopyPrimer = (entry: PrimerOrderEntry) => {
    void copyToClipboard(entry.sequence);
    setCopiedPrimerName(entry.name);
    setTimeout(() => setCopiedPrimerName((prev) => (prev === entry.name ? null : prev)), 1500);
  };

  const handleCreateConstruct = () => {
    if (!simulation.result) return;
    const isDir = mode === "directional_topo";
    const primersToSave: Primer[] = [
      ...simulation.result.primers,
      ...simulation.result.primerOrders.map((po, idx) => primerOrderToPrimer(po, idx, isDir)),
    ];
    onConstructCreated(simulation.result.construct, primersToSave);
    onClose();
  };

  const selectedInsertConstruct = dnaConstructs.find((c) => c.id === insertConstructId);

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
        <NonDnaExcludedNote excludedCount={excludedCount} theme={theme} />

        {/* Top Row: Mode, Orientation & Product Summary */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className={`lg:col-span-8 rounded-xl border ${t.surface} p-4 space-y-3.5`}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Compass
                  className={`w-4 h-4 ${t.isDark ? "text-teal-400" : "text-teal-700"}`}
                />
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  TOPO / TA Cloning Mode
                </h3>
              </div>

              {/* Forward / Reverse Orientation Toggle */}
              <div className="flex items-center gap-1.5">
                <span className={`text-[11px] font-medium ${t.textMuted}`}>Orientation:</span>
                {(["forward", "reverse"] as const).map((dir) => {
                  const disabled = mode === "directional_topo" && dir === "reverse";
                  return (
                    <button
                      key={dir}
                      type="button"
                      disabled={disabled}
                      onClick={() => setOrientation(dir)}
                      title={
                        disabled
                          ? "Directional TOPO enforces 5'-CACC → Forward orientation"
                          : `Simulate ${dir} insert orientation`
                      }
                      className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium capitalize transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                        orientation === dir ? t.pillActive : t.pillIdle
                      }`}
                    >
                      <FlipHorizontal2 className="w-3 h-3" />
                      {dir === "forward" ? "Forward (+)" : "Reverse (-)"}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4 Mode Selector Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {TOPO_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMode(m.id)}
                  className={`rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer ${
                    mode === m.id ? t.pillActive : t.pillIdle
                  }`}
                >
                  <div className="text-xs font-semibold">{m.label}</div>
                  <div className="text-[10.5px] opacity-80 leading-tight mt-0.5">{m.subtitle}</div>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                  Product Name (optional)
                </label>
                <input
                  type="text"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder="pCR-TOPO_Insert"
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
                />
              </div>

              <div className="space-y-1.5">
                <span className={`block text-[11px] font-medium ${t.textMuted}`}>
                  PCR Polymerase
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {POLYMERASE_OPTIONS.map((poly) => (
                    <button
                      key={poly.id}
                      type="button"
                      onClick={() => setPolymerase(poly.id)}
                      className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        polymerase === poly.id ? t.pillActive : t.pillIdle
                      }`}
                    >
                      {poly.shortLabel}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Live Summary Card */}
          <div className={`lg:col-span-4 rounded-xl border ${t.surface} p-4 flex flex-col justify-between gap-3`}>
            <div className="flex items-center justify-between">
              <span className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Simulated Product
              </span>
              {simulation.result && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    t.isDark ? "bg-emerald-500/15 text-emerald-300" : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  {simulation.result.orientation === "forward" ? "Fwd (+)" : "Rev (-)"}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className={`rounded-lg border ${t.surfaceSubtle} px-3 py-2`}>
                <div className={`text-[11px] uppercase tracking-wider ${t.textMuted}`}>
                  Final Size
                </div>
                <div className={`font-mono tabular-nums text-base font-semibold ${t.textPrimary}`}>
                  {simulation.result
                    ? formatBp(simulation.result.construct.sequence.length)
                    : "—"}
                </div>
              </div>
              <div className={`rounded-lg border ${t.surfaceSubtle} px-3 py-2`}>
                <div className={`text-[11px] uppercase tracking-wider ${t.textMuted}`}>
                  Diagnostic Cuts
                </div>
                <div className={`font-mono tabular-nums text-base font-semibold ${t.textPrimary}`}>
                  {simulation.result ? simulation.result.diagnosticEnzymes.length : "—"}
                </div>
              </div>
            </div>

            {simulation.result && (
              <div className={`text-[11px] font-mono flex items-center justify-between ${t.textMuted}`}>
                <span>Left: {simulation.result.junctions[0]?.junctionSequence ?? "—"}</span>
                <span>Right: {simulation.result.junctions[1]?.junctionSequence ?? "—"}</span>
              </div>
            )}
          </div>
        </div>

        {/* Insert & Vector Configuration */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Insert */}
          <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
            <div className="flex items-center justify-between">
              <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                1. PCR Insert
              </h4>
              <div className={`flex rounded-md border ${t.border} overflow-hidden text-[11px]`}>
                <button
                  type="button"
                  onClick={() => setInsertSource("construct")}
                  className={`px-2 py-1 cursor-pointer ${
                    insertSource === "construct" ? t.pillActive : t.textMuted
                  }`}
                >
                  Vault
                </button>
                <button
                  type="button"
                  onClick={() => setInsertSource("custom")}
                  className={`px-2 py-1 cursor-pointer ${
                    insertSource === "custom" ? t.pillActive : t.textMuted
                  }`}
                >
                  Custom DNA
                </button>
              </div>
            </div>

            {insertSource === "construct" ? (
              <div className="space-y-2">
                <select
                  value={insertConstructId}
                  onChange={(e) => {
                    setInsertConstructId(e.target.value);
                    setInsertFeatureId("");
                  }}
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                >
                  {dnaConstructs.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.sequence.length.toLocaleString()} bp)
                    </option>
                  ))}
                </select>
                <select
                  value={insertFeatureId}
                  onChange={(e) => setInsertFeatureId(e.target.value)}
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                >
                  <option value="">Entire construct</option>
                  {(selectedInsertConstruct?.features ?? []).map((f) => {
                    const span = getFeatureSpan(
                      f,
                      selectedInsertConstruct?.sequence.length ?? 0,
                    );
                    return (
                      <option key={f.id} value={f.id}>
                        Feature: {f.name} ({f.type}, {span.length} bp)
                      </option>
                    );
                  })}
                </select>
              </div>
            ) : (
              <div className="space-y-2">
                <input
                  type="text"
                  value={customInsertName}
                  onChange={(e) => setCustomInsertName(e.target.value)}
                  placeholder="PCR_Amplicon"
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
                />
                <textarea
                  rows={3}
                  value={customInsertSeq}
                  onChange={(e) => setCustomInsertSeq(e.target.value)}
                  placeholder="Paste 5' -> 3' PCR insert DNA (>= 6 bp)..."
                  className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-[11px] outline-none ${t.input}`}
                />
              </div>
            )}
          </div>

          {/* Vector */}
          <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
            <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
              2. Recipient Vector &amp; Insertion Site
            </h4>

            <div className="space-y-2">
              <select
                value={vectorConstructId}
                onChange={(e) => setVectorConstructId(e.target.value)}
                className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
              >
                {dnaConstructs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.sequence.length.toLocaleString()} bp)
                  </option>
                ))}
              </select>

              <div className="space-y-1">
                <label className={`block text-[11px] ${t.textMuted}`}>
                  Insertion Coordinate (1-indexed bp, blank = MCS midpoint @ {defaultMcsSite + 1} bp)
                </label>
                <input
                  type="number"
                  min={1}
                  max={selectedVector?.sequence.length ?? 100000}
                  value={insertionSiteInput}
                  onChange={(e) => setInsertionSiteInput(e.target.value)}
                  placeholder={`Auto (${defaultMcsSite + 1} bp)`}
                  className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none ${t.input}`}
                />
              </div>
            </div>
          </div>
        </div>

        <ErrorBanner error={simulation.error} theme={theme} />
        {simulation.result && (
          <WarningsBanner warnings={simulation.result.warnings} theme={theme} />
        )}

        {/* Diagnostic Orientation Digest Comparison Table */}
        {simulation.result && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FlaskConical
                  className={`w-4 h-4 ${t.isDark ? "text-cyan-400" : "text-cyan-700"}`}
                />
                <div>
                  <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                    Diagnostic Orientation Digest Comparison
                  </h3>
                  <p className={`text-[11px] ${t.textMuted}`}>
                    Ranked single enzymes whose restriction gel bands distinguish Forward (+) vs Reverse (-) colonies by &ge;100 bp.
                  </p>
                </div>
              </div>
              <span className={`font-mono text-[11px] ${t.textMuted}`}>
                Selected: <strong>{simulation.result.orientation.toUpperCase()}</strong>
              </span>
            </div>

            {simulation.result.diagnosticEnzymes.length === 0 ? (
              <div
                className={`rounded-lg border ${t.border} ${t.surfaceSubtle} px-4 py-4 text-xs ${t.textMuted}`}
              >
                No single common enzyme produces an asymmetric (&ge;100 bp shift) band pattern between Forward and Reverse orientations for this insert/vector pair. Use colony PCR across a vector-insert junction instead.
              </div>
            ) : (
              <div className={`rounded-lg border ${t.border} overflow-hidden`}>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className={`border-b text-[11px] font-semibold uppercase tracking-wider ${t.tableHeader}`}>
                        <th className="py-2 px-3">Enzyme</th>
                        <th className="py-2 px-3">
                          Forward (+) Bands (bp)
                          {simulation.result.orientation === "forward" && " ★"}
                        </th>
                        <th className="py-2 px-3">
                          Reverse (-) Bands (bp)
                          {simulation.result.orientation === "reverse" && " ★"}
                        </th>
                        <th className="py-2 px-3 text-right">Max Shift (Δ bp)</th>
                      </tr>
                    </thead>
                    <tbody className={`divide-y ${t.isDark ? "divide-white/6" : "divide-slate-200/80"}`}>
                      {simulation.result.diagnosticEnzymes.map((enz) => (
                        <tr key={enz.enzymeName} className={`${t.tableRowHover} text-xs`}>
                          <td className="py-2 px-3 font-mono font-semibold">{enz.enzymeName}</td>
                          <td
                            className={`py-2 px-3 font-mono text-[11px] tabular-nums ${
                              simulation.result?.orientation === "forward"
                                ? t.isDark
                                  ? "text-emerald-300 font-semibold"
                                  : "text-emerald-700 font-semibold"
                                : t.textSecondary
                            }`}
                          >
                            {enz.forwardBandsBp.map((b) => b.toLocaleString()).join(" + ")}
                          </td>
                          <td
                            className={`py-2 px-3 font-mono text-[11px] tabular-nums ${
                              simulation.result?.orientation === "reverse"
                                ? t.isDark
                                  ? "text-emerald-300 font-semibold"
                                  : "text-emerald-700 font-semibold"
                                : t.textSecondary
                            }`}
                          >
                            {enz.reverseBandsBp.map((b) => b.toLocaleString()).join(" + ")}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[11px] ${
                                t.isDark
                                  ? "bg-cyan-500/15 text-cyan-300"
                                  : "bg-cyan-50 text-cyan-800 border border-cyan-200"
                              }`}
                            >
                              Δ {enz.discriminationBp.toLocaleString()} bp
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Primer Orders */}
        {simulation.result && simulation.result.primerOrders.length > 0 && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-2.5`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  PCR Primers ({simulation.result.primerOrders.length})
                </h3>
                {mode === "directional_topo" && (
                  <p className={`text-[11px] ${t.textMuted}`}>
                    Forward primer includes 5&apos;-<span className={t.isDark ? "text-cyan-300 font-semibold" : "text-cyan-700 font-semibold"}>CACC</span> directional overhang.
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowProtocol((v) => !v)}
                className={`inline-flex items-center gap-1 text-xs font-medium cursor-pointer ${
                  t.isDark ? "text-indigo-300 hover:text-indigo-200" : "text-indigo-700 hover:text-indigo-800"
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                {showProtocol ? "Hide Bench Protocol" : "Preview Bench Protocol"}
              </button>
            </div>

            <div className={`rounded-lg border ${t.border} overflow-hidden`}>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className={`border-b text-[11px] font-semibold uppercase tracking-wider ${t.tableHeader}`}>
                      <th className="py-2 px-3">Primer</th>
                      <th className="py-2 px-3">Sequence (5&apos; → 3&apos;)</th>
                      <th className="py-2 px-2.5 text-right">Len</th>
                      <th className="py-2 px-2.5 text-right">Tm</th>
                      <th className="py-2 px-2.5 text-right">GC%</th>
                      <th className="py-2 px-2 text-right">
                        <span className="sr-only">Copy</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className={`divide-y ${t.isDark ? "divide-white/6" : "divide-slate-200/80"}`}>
                    {simulation.result.primerOrders.map((po) => {
                      const hasCacc =
                        mode === "directional_topo" &&
                        !po.name.endsWith("_R") &&
                        po.sequence.startsWith("CACC");
                      const tail = hasCacc ? "CACC" : "";
                      const core = hasCacc ? po.sequence.slice(4) : po.sequence;
                      return (
                        <tr key={po.name} className={`${t.tableRowHover} text-xs`}>
                          <td className="py-2 px-3 font-medium whitespace-nowrap">{po.name}</td>
                          <td className="py-2 px-3 font-mono text-[11px] max-w-[360px] break-all select-all">
                            {tail && (
                              <span className={t.isDark ? "text-cyan-300 font-semibold" : "text-cyan-700 font-semibold"}>
                                {tail}
                              </span>
                            )}
                            <span className={t.textPrimary}>{core}</span>
                          </td>
                          <td className={`py-2 px-2.5 text-right font-mono tabular-nums ${t.textSecondary}`}>
                            {po.length} nt
                          </td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums">
                            {po.tm !== undefined ? `${po.tm.toFixed(1)}°C` : "—"}
                          </td>
                          <td className={`py-2 px-2.5 text-right font-mono tabular-nums ${t.textSecondary}`}>
                            {po.gcPercent !== undefined ? `${po.gcPercent.toFixed(0)}%` : "—"}
                          </td>
                          <td className="py-2 px-2 text-right">
                            <button
                              type="button"
                              onClick={() => handleCopyPrimer(po)}
                              aria-label={`Copy ${po.name}`}
                              className={`inline-flex items-center justify-center rounded-md border p-1 cursor-pointer ${t.buttonSecondary}`}
                            >
                              {copiedPrimerName === po.name ? (
                                <Check className="h-3.5 w-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {showProtocol && simulation.result && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-2`}>
            <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
              TOPO / TA Bench Protocol
            </h4>
            <pre
              className={`rounded-lg border p-3 text-[11px] font-mono whitespace-pre-wrap overflow-x-auto max-h-60 overflow-y-auto ${t.surfaceSubtle} ${t.textSecondary}`}
            >
              {simulation.result.protocolMarkdown}
            </pre>
          </div>
        )}
      </div>

      {/* Pinned Footer */}
      <CliFooterBar
        command={cliCommand}
        theme={theme}
        onCopyCli={onCopyCli}
        actions={
          <>
            <ExportActionButtons
              primerOrders={simulation.result?.primerOrders}
              protocolMarkdown={simulation.result?.protocolMarkdown}
              baseName={simulation.result?.construct.name || productName || "TOPO_Clone"}
              theme={theme}
            />
            <button
              type="button"
              onClick={handleCreateConstruct}
              disabled={!simulation.result}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Create Construct
            </button>
          </>
        }
      />
    </div>
  );
};
