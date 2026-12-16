import React, { useEffect, useMemo, useState } from "react";
import {
  calculatePairTa,
  simulateSeamlessHomology,
  type CloningPart,
  type CloningResult,
  type Construct,
  type PolymeraseId,
  type SeamlessHomologyMethod,
} from "@pstash/bio-core";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  FileText,
  FlipHorizontal2,
  Layers,
  Plus,
  Sparkles,
  Thermometer,
  Trash2,
} from "lucide-react";
import type { WizardPanelProps } from "./types";
import {
  CliFooterBar,
  ErrorBanner,
  ExportActionButtons,
  NonDnaExcludedNote,
  POLYMERASE_OPTIONS,
  PrimerTable,
  WarningsBanner,
  cleanDnaInput,
  filterDnaConstructs,
  formatBp,
  formatCliPartSpec,
  getFeatureSpan,
  getWizardTheme,
  isDnaConstruct,
  resolvePartDraft,
  safeFileSlug,
  type PartDraft,
} from "./shared";
import { MetricHelpPopover, SCIENTIFIC_HELP } from "../panels/MetricHelpPopover";

const SEAMLESS_METHODS: Array<{
  id: SeamlessHomologyMethod;
  label: string;
  overlapLength: number;
  targetOverlapTm: number;
  autoOverlap: boolean;
  suffix: string;
}> = [
  { id: "gibson", label: "Gibson", overlapLength: 25, targetOverlapTm: 54, autoOverlap: true, suffix: "Gibson" },
  { id: "nebuilder_hifi", label: "NEBuilder HiFi", overlapLength: 20, targetOverlapTm: 52, autoOverlap: true, suffix: "HiFi" },
  { id: "in_fusion", label: "Takara In-Fusion (15 bp)", overlapLength: 15, targetOverlapTm: 50, autoOverlap: false, suffix: "InFusion" },
  { id: "cpec", label: "CPEC (62°C)", overlapLength: 22, targetOverlapTm: 62, autoOverlap: true, suffix: "CPEC" },
  { id: "slic", label: "SLIC", overlapLength: 20, targetOverlapTm: 52, autoOverlap: true, suffix: "SLIC" },
];

function makeInitialGibsonParts(
  constructs: Construct[],
  activeConstruct: Construct | null,
): PartDraft[] {
  const first = activeConstruct ?? constructs[0];
  const second = constructs.find((c) => c.id !== first?.id) ?? first;

  if (!first) {
    return [
      {
        uid: "gibson-1",
        sourceType: "custom",
        constructId: "",
        featureId: "",
        customName: "Backbone_Frag",
        customSequence:
          "ATGCGATCGATCGATCGATCGGCTAGCTAGCTAGCTAGCGATCGTACGTACGTACGATCGATCGATCG",
        reverseComplement: false,
      },
      {
        uid: "gibson-2",
        sourceType: "custom",
        constructId: "",
        featureId: "",
        customName: "Insert_Frag",
        customSequence:
          "GCTAGCTACGTACGTAGCTAGCTAGCATGCATGCATGCATGCTAGCTAGCATGCATGCATGCGTACGT",
        reverseComplement: false,
      },
    ];
  }

  // Prefer slicing a coding/reporter feature on the second construct if available so starter assembly is immediately realistic
  const secondCds = second?.features.find(
    (f) => f.type === "reporter" || f.type === "CDS",
  );

  return [
    {
      uid: "gibson-1",
      sourceType: "construct",
      constructId: first.id,
      featureId: "",
      customName: "",
      customSequence: "",
      reverseComplement: false,
    },
    {
      uid: "gibson-2",
      sourceType: "construct",
      constructId: second?.id ?? first.id,
      featureId: secondCds?.id ?? "",
      customName: "",
      customSequence: "",
      reverseComplement: false,
    },
  ];
}

export const GibsonWizard: React.FC<WizardPanelProps> = ({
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
  const activeDnaConstruct = useMemo(
    () => (activeConstruct && isDnaConstruct(activeConstruct) ? activeConstruct : null),
    [activeConstruct],
  );

  const [parts, setParts] = useState<PartDraft[]>(() =>
    makeInitialGibsonParts(dnaConstructs, activeDnaConstruct),
  );
  const [method, setMethod] = useState<SeamlessHomologyMethod>("gibson");
  const [autoOverlap, setAutoOverlap] = useState(true);
  const [overlapLength, setOverlapLength] = useState(25);
  const [targetOverlapTm, setTargetOverlapTm] = useState(54);
  const [polymerase, setPolymerase] = useState<PolymeraseId>(defaultPolymerase ?? "q5");
  const [topology, setTopology] = useState<"circular" | "linear">("circular");
  const [productName, setProductName] = useState(() => {
    const base = activeDnaConstruct?.name ?? dnaConstructs[0]?.name ?? "Assembly";
    return `${base}_Gibson`;
  });
  const [showProtocol, setShowProtocol] = useState(false);

  // Sync defaultPolymerase prop if caller updates it
  useEffect(() => {
    if (defaultPolymerase) {
      setPolymerase(defaultPolymerase);
    }
  }, [defaultPolymerase]);

  // Reconcile deleted or non-DNA constructIds across parts when vault changes
  useEffect(() => {
    const byId = new Map(dnaConstructs.map((c) => [c.id, c]));
    setParts((prev) => {
      let changed = false;
      const next = prev.map((part) => {
        if (part.sourceType !== "construct") return part;
        const matched = byId.get(part.constructId);
        if (matched) {
          if (part.featureId && !matched.features.some((f) => f.id === part.featureId)) {
            changed = true;
            return { ...part, featureId: "" };
          }
          return part;
        }
        changed = true;
        const fallbackId = dnaConstructs[0]?.id ?? "";
        return { ...part, constructId: fallbackId, featureId: "" };
      });
      return changed ? next : prev;
    });
  }, [dnaConstructs]);

  const addPart = () => {
    const fallbackConstruct = dnaConstructs[parts.length % Math.max(1, dnaConstructs.length)];
    setParts((prev) => [
      ...prev,
      {
        uid: `gibson-${Date.now()}-${prev.length + 1}`,
        sourceType: fallbackConstruct ? "construct" : "custom",
        constructId: fallbackConstruct?.id ?? "",
        featureId: "",
        customName: `Part_${prev.length + 1}`,
        customSequence: "",
        reverseComplement: false,
      },
    ]);
  };

  const removePart = (uid: string) => {
    setParts((prev) => (prev.length > 2 ? prev.filter((p) => p.uid !== uid) : prev));
  };

  const movePart = (index: number, delta: -1 | 1) => {
    setParts((prev) => {
      const nextIdx = index + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  };

  const updatePart = (uid: string, patch: Partial<PartDraft>) => {
    setParts((prev) => prev.map((p) => (p.uid === uid ? { ...p, ...patch } : p)));
  };

  const resolvedParts = useMemo(() => {
    const valid: CloningPart[] = [];
    const errors: string[] = [];
    parts.forEach((draft, idx) => {
      const resolved = resolvePartDraft(draft, dnaConstructs, `Part_${idx + 1}`);
      if (!resolved) {
        errors.push(
          draft.sourceType === "custom"
            ? `Fragment #${idx + 1}: enter at least 15 bp of valid DNA (A/C/G/T).`
            : `Fragment #${idx + 1}: select a valid DNA construct.`,
        );
      } else {
        valid.push(resolved);
      }
    });
    return { valid, errors };
  }, [parts, dnaConstructs]);

  const handleSelectMethod = (nextMethod: SeamlessHomologyMethod) => {
    setMethod(nextMethod);
    const preset = SEAMLESS_METHODS.find((m) => m.id === nextMethod);
    if (preset) {
      setAutoOverlap(preset.autoOverlap);
      setOverlapLength(preset.overlapLength);
      setTargetOverlapTm(preset.targetOverlapTm);
    }
  };

  const simulation = useMemo<{
    result: CloningResult | null;
    error: string | null;
  }>(() => {
    if (resolvedParts.errors.length > 0) {
      return { result: null, error: resolvedParts.errors[0] };
    }
    if (resolvedParts.valid.length < 2) {
      return { result: null, error: "Gibson / HiFi assembly requires at least 2 fragments." };
    }
    try {
      const res = simulateSeamlessHomology({
        method,
        parts: resolvedParts.valid,
        overlapLength: autoOverlap ? undefined : overlapLength,
        targetOverlapTm,
        outputTopology: topology,
        thermo: { polymerase },
        productName: productName.trim() || "Gibson_Assembly",
      });
      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    method,
    resolvedParts,
    autoOverlap,
    overlapLength,
    targetOverlapTm,
    topology,
    polymerase,
    productName,
  ]);

  const fragmentTaSummaries = useMemo(() => {
    if (!simulation.result) return [];
    const primers = simulation.result.primers;
    const summaries: Array<{
      index: number;
      label: string;
      recommendedTa: number;
      fwdTm: number;
      revTm: number;
    }> = [];
    for (let i = 0; i + 1 < primers.length; i += 2) {
      const fwd = primers[i];
      const rev = primers[i + 1];
      const fwdAnneal = fwd.sequence.slice(Math.max(0, fwd.tailLength ?? 0));
      const revAnneal = rev.sequence.slice(Math.max(0, rev.tailLength ?? 0));
      const pairTa = calculatePairTa(
        fwdAnneal || fwd.sequence,
        revAnneal || rev.sequence,
        { polymerase },
      );
      const partIdx = i / 2;
      const label =
        resolvedParts.valid[partIdx]?.label ??
        fwd.name.replace(/_Gib_F$/, "") ??
        `Part_${partIdx + 1}`;
      summaries.push({
        index: partIdx,
        label,
        recommendedTa: pairTa.recommendedTa,
        fwdTm: pairTa.forwardTm.tm,
        revTm: pairTa.reverseTm.tm,
      });
    }
    return summaries;
  }, [simulation.result, polymerase, resolvedParts.valid]);

  const cliCommand = useMemo(() => {
    const partSpecs = resolvedParts.valid.map(formatCliPartSpec).join(" ");
    const ovFlag = autoOverlap
      ? `--target-tm ${targetOverlapTm}`
      : `--overlap ${overlapLength}`;
    const linFlag = topology === "linear" ? " --linear" : "";
    const safeName = safeFileSlug(productName || "Gibson_Assembly");
    return `pstash clone gibson ${partSpecs || "part1.pstash.json part2.pstash.json"} ${ovFlag}${linFlag} --polymerase ${polymerase} --name ${safeName} -o ${safeName}.pstash.json`;
  }, [
    resolvedParts.valid,
    autoOverlap,
    overlapLength,
    targetOverlapTm,
    polymerase,
    topology,
    productName,
  ]);

  const handleAssemble = () => {
    if (!simulation.result) return;
    onConstructCreated(simulation.result.construct, simulation.result.primers);
    onClose();
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
        <NonDnaExcludedNote excludedCount={excludedCount} theme={theme} />

        {/* Top Row: Parameters & Product Summary */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className={`lg:col-span-8 rounded-xl border ${t.surface} p-4 space-y-3.5`}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className={`w-4 h-4 ${t.isDark ? "text-indigo-400" : "text-indigo-600"}`} />
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  Assembly Parameters
                </h3>
              </div>
              <div className="flex items-center gap-1.5">
                {(["circular", "linear"] as const).map((top) => (
                  <button
                    key={top}
                    type="button"
                    onClick={() => setTopology(top)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-medium capitalize transition-colors cursor-pointer ${
                      topology === top ? t.pillActive : t.pillIdle
                    }`}
                  >
                    {top}
                  </button>
                ))}
              </div>
            </div>

            {/* Seamless Homology Method Selector */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`text-[11px] font-medium mr-1 ${t.textMuted}`}>
                Method:
              </span>
              {SEAMLESS_METHODS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => handleSelectMethod(m.id)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    method === m.id ? t.pillActive : t.pillIdle
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {/* Product Name */}
              <div className="space-y-1.5">
                <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                  Product Name
                </label>
                <input
                  type="text"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder="pAssembly_Gibson"
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none transition-all ${t.input}`}
                />
              </div>

              {/* Overlap Length Slider */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className={`text-[11px] font-medium ${t.textMuted}`}>
                    Overlap Length
                  </label>
                  <div className="flex items-center gap-2">
                    <label className={`inline-flex items-center gap-1 text-[11px] ${t.textSecondary} cursor-pointer`}>
                      <input
                        type="checkbox"
                        checked={autoOverlap}
                        onChange={(e) => setAutoOverlap(e.target.checked)}
                        className="rounded accent-indigo-500"
                      />
                      Auto
                    </label>
                    <span
                      className={`font-mono tabular-nums text-xs font-semibold ${
                        t.isDark ? "text-indigo-300" : "text-indigo-700"
                      }`}
                    >
                      {autoOverlap ? "Auto" : `${overlapLength} bp`}
                    </span>
                  </div>
                </div>
                <input
                  type="range"
                  min={15}
                  max={40}
                  step={1}
                  disabled={autoOverlap}
                  value={overlapLength}
                  onChange={(e) => setOverlapLength(Number(e.target.value))}
                  className="w-full accent-indigo-500 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                />
                <div className={`flex justify-between font-mono text-[11px] ${t.textMuted}`}>
                  <span>15 bp</span>
                  <span>25 bp</span>
                  <span>40 bp</span>
                </div>
              </div>

              {/* Target Overlap Tm Slider */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className={`text-[11px] font-medium ${t.textMuted}`}>
                    Target Overlap Tm
                  </label>
                  <span
                    className={`font-mono tabular-nums text-xs font-semibold ${
                      autoOverlap
                        ? t.isDark
                          ? "text-cyan-300"
                          : "text-cyan-700"
                        : t.textMuted
                    }`}
                  >
                    {autoOverlap ? `${targetOverlapTm}°C` : "Fixed bp"}
                  </span>
                </div>
                <input
                  type="range"
                  min={48}
                  max={66}
                  step={1}
                  disabled={!autoOverlap}
                  value={targetOverlapTm}
                  onChange={(e) => setTargetOverlapTm(Number(e.target.value))}
                  className="w-full accent-cyan-500 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                />
                {autoOverlap ? (
                  <div className={`flex justify-between font-mono text-[11px] ${t.textMuted}`}>
                    <span>48°C</span>
                    <span>56°C</span>
                    <span>66°C</span>
                  </div>
                ) : (
                  <p className={`text-[11px] leading-snug ${t.textMuted}`}>
                    Enable Auto overlap length to tune by target Tm
                  </p>
                )}
              </div>
            </div>

            {/* Polymerase Selector */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <span className={`text-[11px] font-medium mr-1 ${t.textMuted}`}>
                Polymerase:
              </span>
              {POLYMERASE_OPTIONS.map((poly) => (
                <button
                  key={poly.id}
                  type="button"
                  onClick={() => setPolymerase(poly.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    polymerase === poly.id ? t.pillActive : t.pillIdle
                  }`}
                >
                  <span>{poly.shortLabel}</span>
                  <span className="text-[11px] opacity-80 font-mono">{poly.note}</span>
                </button>
              ))}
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
                    t.isDark
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  Seamless Ready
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
                  Primers / Junctions
                </div>
                <div className={`font-mono tabular-nums text-base font-semibold ${t.textPrimary}`}>
                  {simulation.result
                    ? `${simulation.result.primers.length} / ${simulation.result.junctions.length}`
                    : "—"}
                </div>
              </div>
            </div>

            <div className={`text-[11px] ${t.textMuted} flex items-center justify-between`}>
              <span>
                Parts: <strong className={`font-mono ${t.textPrimary}`}>{parts.length}</strong>
              </span>
              <span>
                Features:{" "}
                <strong className={`font-mono ${t.textPrimary}`}>
                  {simulation.result?.construct.features.length ?? 0}
                </strong>
              </span>
            </div>
          </div>
        </div>

        {/* Ordered Fragments Builder */}
        <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
          <div className="flex items-center justify-between">
            <div>
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Ordered Fragments ({parts.length})
              </h3>
              <p className={`text-[11px] ${t.textMuted}`}>
                Pick whole constructs, individual annotated features, or custom DNA sequences (2–12 parts).
              </p>
            </div>
            <button
              type="button"
              onClick={addPart}
              disabled={parts.length >= 12}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${t.buttonSecondary}`}
            >
              <Plus className="w-3.5 h-3.5" />
              Add Fragment
            </button>
          </div>

          <div className="space-y-2">
            {parts.map((part, idx) => {
              const selectedConstruct = dnaConstructs.find((c) => c.id === part.constructId);
              const selectedFeat = selectedConstruct?.features.find(
                (f) => f.id === part.featureId,
              );
              const partLen =
                part.sourceType === "custom"
                  ? cleanDnaInput(part.customSequence).length
                  : selectedConstruct
                    ? selectedFeat
                      ? getFeatureSpan(selectedFeat, selectedConstruct.sequence.length).length
                      : selectedConstruct.sequence.length
                    : 0;

              return (
                <div
                  key={part.uid}
                  className={`rounded-lg border ${t.surfaceElevated} p-3 flex flex-col gap-2`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center justify-center w-6 h-6 rounded-md font-mono text-[11px] font-bold ${
                        idx === 0
                          ? t.isDark
                            ? "bg-indigo-500/20 text-indigo-300"
                            : "bg-indigo-100 text-indigo-800"
                          : t.isDark
                            ? "bg-teal-500/20 text-teal-300"
                            : "bg-teal-100 text-teal-800"
                      }`}
                    >
                      {idx + 1}
                    </span>

                    <div className={`flex items-center rounded-md border ${t.border} overflow-hidden text-[11px] shrink-0`}>
                      <button
                        type="button"
                        onClick={() =>
                          setParts((prev) =>
                            prev.map((p) =>
                              p.uid === part.uid
                                ? {
                                    ...p,
                                    sourceType: "construct",
                                    constructId: p.constructId || dnaConstructs[0]?.id || "",
                                  }
                                : p,
                            ),
                          )
                        }
                        className={`px-2 py-1 cursor-pointer transition-colors ${
                          part.sourceType === "construct"
                            ? t.isDark
                              ? "bg-indigo-500/25 text-indigo-200 font-medium"
                              : "bg-indigo-100 text-indigo-800 font-medium"
                            : t.textMuted
                        }`}
                      >
                        Vault
                      </button>
                      <button
                        type="button"
                        onClick={() => updatePart(part.uid, { sourceType: "custom" })}
                        className={`px-2 py-1 cursor-pointer transition-colors ${
                          part.sourceType === "custom"
                            ? t.isDark
                              ? "bg-indigo-500/25 text-indigo-200 font-medium"
                              : "bg-indigo-100 text-indigo-800 font-medium"
                            : t.textMuted
                        }`}
                      >
                        Custom DNA
                      </button>
                    </div>

                    {part.sourceType === "construct" ? (
                      <>
                        <select
                          value={part.constructId}
                          onChange={(e) =>
                            updatePart(part.uid, {
                              constructId: e.target.value,
                              featureId: "",
                            })
                          }
                          className={`flex-1 min-w-[160px] rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                        >
                          {dnaConstructs.length === 0 && (
                            <option value="">No DNA constructs in vault</option>
                          )}
                          {dnaConstructs.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} ({c.sequence.length.toLocaleString()} bp)
                            </option>
                          ))}
                        </select>

                        <select
                          value={part.featureId}
                          onChange={(e) =>
                            updatePart(part.uid, { featureId: e.target.value })
                          }
                          className={`flex-1 min-w-[160px] rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                        >
                          <option value="">Entire construct</option>
                          {(selectedConstruct?.features ?? []).map((f) => {
                            const span = getFeatureSpan(
                              f,
                              selectedConstruct?.sequence.length ?? 0,
                            );
                            return (
                              <option key={f.id} value={f.id}>
                                Feature: {f.name} ({f.type}, {span.length} bp)
                              </option>
                            );
                          })}
                        </select>
                      </>
                    ) : (
                      <input
                        type="text"
                        value={part.customName}
                        onChange={(e) =>
                          updatePart(part.uid, { customName: e.target.value })
                        }
                        placeholder={`Part_${idx + 1}`}
                        className={`w-44 rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
                      />
                    )}

                    <span className={`font-mono tabular-nums text-[11px] px-2 py-0.5 rounded ${t.isDark ? "bg-white/5 text-slate-300" : "bg-slate-100 text-slate-700"}`}>
                      {formatBp(partLen)}
                    </span>

                    <button
                      type="button"
                      onClick={() =>
                        updatePart(part.uid, {
                          reverseComplement: !part.reverseComplement,
                        })
                      }
                      title="Reverse-complement orientation"
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-mono transition-colors cursor-pointer ${
                        part.reverseComplement ? t.pillActive : t.pillIdle
                      }`}
                    >
                      <FlipHorizontal2 className="w-3 h-3" />
                      {part.reverseComplement ? "RC (-)" : "Fwd (+)"}
                    </button>

                    <div className="flex items-center gap-0.5 ml-auto">
                      <button
                        type="button"
                        onClick={() => movePart(idx, -1)}
                        disabled={idx === 0}
                        className={`p-1 rounded transition-colors cursor-pointer disabled:opacity-30 ${t.buttonGhost}`}
                        title="Move up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => movePart(idx, 1)}
                        disabled={idx === parts.length - 1}
                        className={`p-1 rounded transition-colors cursor-pointer disabled:opacity-30 ${t.buttonGhost}`}
                        title="Move down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removePart(part.uid)}
                        disabled={parts.length <= 2}
                        className={`p-1 rounded transition-colors cursor-pointer disabled:opacity-30 ${
                          t.isDark ? "hover:text-rose-400" : "hover:text-rose-600"
                        } ${t.buttonGhost}`}
                        title="Remove fragment"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {part.sourceType === "custom" && (
                    <textarea
                      rows={2}
                      value={part.customSequence}
                      onChange={(e) =>
                        updatePart(part.uid, { customSequence: e.target.value })
                      }
                      placeholder="Paste 5' -> 3' DNA sequence (>= 15 bp)..."
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-[11px] outline-none ${t.input}`}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Error / Warnings */}
        <ErrorBanner error={simulation.error} theme={theme} />
        {simulation.result && (
          <WarningsBanner warnings={simulation.result.warnings} theme={theme} />
        )}

        {/* Seamless Junction Preview */}
        {simulation.result && simulation.result.junctions.length > 0 && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
            <div className="flex items-center justify-between">
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Seamless Junction Overlaps ({simulation.result.junctions.length})
              </h3>
              <span className={`text-[11px] font-mono ${t.textMuted}`}>
                5&apos;→3&apos; homology regions
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {simulation.result.junctions.map((junc) => (
                <div
                  key={junc.index}
                  className={`rounded-lg border ${t.surfaceElevated} p-3 space-y-1.5`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 font-medium truncate">
                      <span className={t.textPrimary}>{junc.leftPartName}</span>
                      <ArrowRight className={`w-3.5 h-3.5 shrink-0 ${t.isDark ? "text-indigo-400" : "text-indigo-600"}`} />
                      <span className={t.textPrimary}>{junc.rightPartName}</span>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 font-mono tabular-nums text-[11px] font-semibold ${
                        (junc.metricValue ?? 0) >= 48 && (junc.metricValue ?? 0) <= 68
                          ? t.isDark
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-emerald-100 text-emerald-800"
                          : t.isDark
                            ? "bg-amber-500/15 text-amber-300"
                            : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {junc.junctionSequence.length} bp · {junc.metricValue?.toFixed(1) ?? "—"}°C
                    </span>
                  </div>
                  <div
                    className={`rounded px-2 py-1 font-mono text-[11px] break-all select-all ${
                      t.isDark
                        ? "bg-[#0B0D12] text-cyan-300"
                        : "bg-slate-100 text-cyan-800"
                    }`}
                  >
                    5&apos;-{junc.junctionSequence}-3&apos;
                  </div>
                  <div className={`text-[11px] font-mono ${t.textMuted}`}>
                    Junction @ {junc.position + 1} bp
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Per-Fragment Recommended Ta & Tailed PCR Primers Table */}
        {simulation.result && (
          <div className="space-y-3">
            {fragmentTaSummaries.length > 0 && (
              <div className={`rounded-xl border ${t.surface} p-3.5 space-y-2`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Thermometer
                      className={`w-3.5 h-3.5 ${t.isDark ? "text-emerald-400" : "text-emerald-700"}`}
                    />
                    <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                      Per-Fragment Recommended PCR Ta ({POLYMERASE_OPTIONS.find((p) => p.id === polymerase)?.shortLabel ?? polymerase})
                    </h4>
                    <MetricHelpPopover
                      title="Primer Tm & Annealing Temp"
                      body={SCIENTIFIC_HELP.owczarzy}
                      theme={theme}
                    />
                  </div>
                  <span className={`text-[11px] ${t.textMuted}`}>
                    Computed on 3&apos; annealing core
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {fragmentTaSummaries.map((frag) => (
                    <div
                      key={frag.index}
                      className={`rounded-lg border ${t.surfaceElevated} px-3 py-2 flex items-center justify-between gap-2`}
                    >
                      <div className="min-w-0">
                        <div className={`text-xs font-medium truncate ${t.textPrimary}`}>
                          #{frag.index + 1} {frag.label}
                        </div>
                        <div className={`font-mono tabular-nums text-[11px] ${t.textMuted}`}>
                          F {frag.fwdTm.toFixed(1)}°C / R {frag.revTm.toFixed(1)}°C
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-md px-2 py-0.5 font-mono tabular-nums text-xs font-bold ${
                          t.isDark
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-emerald-50 text-emerald-800 border border-emerald-200"
                        }`}
                      >
                        Ta {frag.recommendedTa.toFixed(1)}°C
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                    Generated Tailed PCR Primers ({simulation.result.primers.length})
                  </h3>
                  <span className={`text-[11px] ${t.textMuted}`}>
                    (<span className={t.isDark ? "text-cyan-300" : "text-cyan-700 font-medium"}>Cyan</span> = 5&apos; Gibson overlap tail)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowProtocol((prev) => !prev)}
                  className={`inline-flex items-center gap-1 text-xs font-medium cursor-pointer ${
                    t.isDark
                      ? "text-indigo-300 hover:text-indigo-200"
                      : "text-indigo-700 hover:text-indigo-800"
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  {showProtocol ? "Hide Bench Protocol" : "Preview Bench Protocol"}
                </button>
              </div>
              <PrimerTable
                primers={simulation.result.primers}
                polymerase={polymerase}
                theme={theme}
              />
            </div>

            {showProtocol && (
              <div className={`rounded-xl border ${t.surface} p-4 space-y-2`}>
                <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  {SEAMLESS_METHODS.find((m) => m.id === method)?.label ?? "Gibson"} Bench Protocol
                </h4>
                <pre
                  className={`rounded-lg border p-3 text-[11px] font-mono whitespace-pre-wrap overflow-x-auto max-h-60 overflow-y-auto ${t.surfaceSubtle} ${t.textSecondary}`}
                >
                  {simulation.result.protocolMarkdown}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Pinned CLI & Action Footer */}
      <CliFooterBar
        command={cliCommand}
        theme={theme}
        onCopyCli={onCopyCli}
        actions={
          <>
            <ExportActionButtons
              primerOrders={simulation.result?.primerOrders}
              protocolMarkdown={simulation.result?.protocolMarkdown}
              baseName={productName || "Gibson_Assembly"}
              theme={theme}
            />
            <button
              type="button"
              onClick={handleAssemble}
              disabled={!simulation.result}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Assemble &amp; Open Construct
            </button>
          </>
        }
      />
    </div>
  );
};
