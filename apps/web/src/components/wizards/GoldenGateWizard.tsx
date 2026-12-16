import React, { useMemo, useState } from "react";
import {
  cloneGoldenGate,
  domesticateSequence,
  findRestrictionSites,
  scoreGoldenGateOverhangs,
  selectOptimalOverhangs,
  type CloningPart,
  type Construct,
  type ExtendedDomesticationResult,
  type ExtendedGoldenGateEnzyme,
  type ExtendedGoldenGateFidelityReport,
  type GoldenGateCloningResult,
  type TargetOrganism,
} from "@crackgene/bio-core";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  FlipHorizontal2,
  Grid3X3,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import type { WizardPanelProps } from "./types";
import {
  CliFooterBar,
  ErrorBanner,
  ExportActionButtons,
  ORGANISM_OPTIONS,
  PrimerTable,
  VerifiedBadge,
  WarningsBanner,
  cleanDnaInput,
  formatBp,
  getFeatureSpan,
  getWizardTheme,
  resolvePartDraft,
  safeFileSlug,
  type PartDraft,
} from "./shared";

const GG_ENZYMES: Array<{
  id: ExtendedGoldenGateEnzyme;
  motif: string;
  overhangLen: number;
  temp: string;
}> = [
  { id: "BsaI", motif: "GGTCTC", overhangLen: 4, temp: "37°C" },
  { id: "BsmBI", motif: "CGTCTC", overhangLen: 4, temp: "42°C" },
  { id: "BbsI", motif: "GAAGAC", overhangLen: 4, temp: "37°C" },
  { id: "Esp3I", motif: "CGTCTC", overhangLen: 4, temp: "37°C" },
  { id: "SapI", motif: "GCTCTTC", overhangLen: 3, temp: "37°C" },
  { id: "PaqCI", motif: "CACCTGC", overhangLen: 4, temp: "37°C" },
];

const AA_THREE: Record<string, string> = {
  A: "Ala", R: "Arg", N: "Asn", D: "Asp", C: "Cys",
  E: "Glu", Q: "Gln", G: "Gly", H: "His", I: "Ile",
  L: "Leu", K: "Lys", M: "Met", F: "Phe", P: "Pro",
  S: "Ser", T: "Thr", W: "Trp", Y: "Tyr", V: "Val",
  "*": "Stop",
};

function makeDefaultBackbone(
  constructs: Construct[],
  activeConstruct: Construct | null,
): PartDraft {
  const chosen = activeConstruct ?? constructs[0];
  if (!chosen) {
    return {
      uid: "gg-backbone",
      sourceType: "custom",
      constructId: "",
      featureId: "",
      customName: "Backbone",
      customSequence:
        "ATGCGATCGATCGATCGATCGGCTAGCTAGCTAGCTAGCGATCGTACGTACGTACGATCGATCGATCG",
      reverseComplement: false,
    };
  }
  return {
    uid: "gg-backbone",
    sourceType: "construct",
    constructId: chosen.id,
    featureId: "",
    customName: "",
    customSequence: "",
    reverseComplement: false,
  };
}

function makeDefaultInserts(
  constructs: Construct[],
  activeConstruct: Construct | null,
): PartDraft[] {
  const backbone = activeConstruct ?? constructs[0];
  const insertConstruct =
    constructs.find((c) => c.id !== backbone?.id) ?? backbone;

  if (!insertConstruct) {
    return [
      {
        uid: "gg-ins-1",
        sourceType: "custom",
        constructId: "",
        featureId: "",
        customName: "Insert_1",
        customSequence:
          "ATGGTCTCGCTAGCTAGCGATCGATCGATCGTACGTACGTAGCTAGCATGCATGCATGCATGCATGCT",
        reverseComplement: false,
      },
    ];
  }

  const codingFeat = insertConstruct.features.find(
    (f) => f.type === "reporter" || f.type === "CDS",
  );
  const promoterFeat = insertConstruct.features.find(
    (f) => f.type === "promoter",
  );

  const list: PartDraft[] = [];
  if (promoterFeat) {
    list.push({
      uid: "gg-ins-1",
      sourceType: "construct",
      constructId: insertConstruct.id,
      featureId: promoterFeat.id,
      customName: "",
      customSequence: "",
      reverseComplement: false,
    });
  }
  list.push({
    uid: promoterFeat ? "gg-ins-2" : "gg-ins-1",
    sourceType: "construct",
    constructId: insertConstruct.id,
    featureId: codingFeat?.id ?? "",
    customName: "",
    customSequence: "",
    reverseComplement: false,
  });
  return list;
}

export const GoldenGateWizard: React.FC<WizardPanelProps> = ({
  constructs,
  activeConstruct,
  theme,
  onClose,
  onConstructCreated,
  onCopyCli,
}) => {
  const t = getWizardTheme(theme);

  const [enzyme, setEnzyme] = useState<ExtendedGoldenGateEnzyme>("BsaI");
  const [organism, setOrganism] = useState<TargetOrganism>("ecoli");
  const [backbone, setBackbone] = useState<PartDraft>(() =>
    makeDefaultBackbone(constructs, activeConstruct),
  );
  const [inserts, setInserts] = useState<PartDraft[]>(() =>
    makeDefaultInserts(constructs, activeConstruct),
  );
  const [overhangs, setOverhangs] = useState<string[]>(() =>
    selectOptimalOverhangs(1 + makeDefaultInserts(constructs, activeConstruct).length, "BsaI"),
  );
  const [domesticationApplied, setDomesticationApplied] = useState(false);
  const [hoveredCell, setHoveredCell] = useState<{ r: number; c: number } | null>(null);
  const [productName, setProductName] = useState(() => {
    const base = activeConstruct?.name ?? constructs[0]?.name ?? "Construct";
    return `${base}_GoldenGate`;
  });

  const enzymeMeta = useMemo(
    () => GG_ENZYMES.find((e) => e.id === enzyme) ?? GG_ENZYMES[0],
    [enzyme],
  );
  const requiredOverhangCount = 1 + inserts.length;

  // Keep overhangs length synced with requiredOverhangCount and enzyme overhang length
  const normalizedOverhangs = useMemo(() => {
    const expectedLen = enzymeMeta.overhangLen;
    if (
      overhangs.length === requiredOverhangCount &&
      overhangs.every((oh) => oh.length === expectedLen)
    ) {
      return overhangs;
    }
    const optimal = selectOptimalOverhangs(requiredOverhangCount, enzyme);
    return optimal.map((fallback, i) => {
      const existing = overhangs[i];
      if (existing && existing.length === expectedLen) return existing;
      return fallback;
    });
  }, [overhangs, requiredOverhangCount, enzyme, enzymeMeta.overhangLen]);

  const handleEnzymeChange = (nextEnzyme: ExtendedGoldenGateEnzyme) => {
    setEnzyme(nextEnzyme);
    setDomesticationApplied(false);
    setOverhangs(selectOptimalOverhangs(requiredOverhangCount, nextEnzyme));
  };

  const handleOptimizeOverhangs = () => {
    setOverhangs(selectOptimalOverhangs(requiredOverhangCount, enzyme));
  };

  const handleOverhangInput = (idx: number, raw: string) => {
    const clean = raw.toUpperCase().replace(/[^ACGT]/g, "").slice(0, enzymeMeta.overhangLen);
    setOverhangs(() => {
      const next = [...normalizedOverhangs];
      next[idx] = clean;
      return next;
    });
  };

  const applySubstitution = (idx: number, suggested: string) => {
    setOverhangs(() => {
      const next = [...normalizedOverhangs];
      next[idx] = suggested;
      return next;
    });
  };

  const addInsert = () => {
    const fallbackConstruct = constructs[inserts.length % Math.max(1, constructs.length)];
    const nextInserts: PartDraft[] = [
      ...inserts,
      {
        uid: `gg-ins-${Date.now()}-${inserts.length + 1}`,
        sourceType: fallbackConstruct ? "construct" : "custom",
        constructId: fallbackConstruct?.id ?? "",
        featureId: "",
        customName: `Insert_${inserts.length + 1}`,
        customSequence: "",
        reverseComplement: false,
      },
    ];
    setInserts(nextInserts);
    setOverhangs(selectOptimalOverhangs(1 + nextInserts.length, enzyme));
  };

  const removeInsert = (uid: string) => {
    if (inserts.length <= 1) return;
    const nextInserts = inserts.filter((ins) => ins.uid !== uid);
    setInserts(nextInserts);
    setOverhangs(selectOptimalOverhangs(1 + nextInserts.length, enzyme));
  };

  const moveInsert = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= inserts.length) return;
    setInserts((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const updateInsert = (uid: string, patch: Partial<PartDraft>) => {
    setInserts((prev) => prev.map((ins) => (ins.uid === uid ? { ...ins, ...patch } : ins)));
    setDomesticationApplied(false);
  };

  // Resolve backbone & inserts
  const resolved = useMemo(() => {
    const bb = resolvePartDraft(backbone, constructs, "Backbone");
    const insList: CloningPart[] = [];
    const errors: string[] = [];
    if (!bb) errors.push("Backbone requires a valid construct or >= 15 bp DNA sequence.");
    inserts.forEach((draft, i) => {
      const p = resolvePartDraft(draft, constructs, `Insert_${i + 1}`);
      if (!p) {
        errors.push(`Insert #${i + 1} requires a valid construct or >= 15 bp DNA sequence.`);
      } else {
        insList.push(p);
      }
    });
    return { backbone: bb, inserts: insList, errors };
  }, [backbone, inserts, constructs]);

  // Live Potapov Fidelity & N×N Heatmap
  const allOverhangsComplete = normalizedOverhangs.every(
    (oh) => oh.length === enzymeMeta.overhangLen,
  );

  const fidelityReport = useMemo<ExtendedGoldenGateFidelityReport | null>(() => {
    if (!allOverhangsComplete) return null;
    try {
      return scoreGoldenGateOverhangs(enzyme, normalizedOverhangs);
    } catch {
      return null;
    }
  }, [enzyme, normalizedOverhangs, allOverhangsComplete]);

  // Live Internal Site Detection & Domestication Preview across Backbone + Inserts
  const domesticationPreview = useMemo(() => {
    const entries: Array<{
      partLabel: string;
      role: "Backbone" | "Insert";
      siteCount: number;
      result: ExtendedDomesticationResult;
      motifSamples: Array<{ before: string; after: string; position: number }>;
    }> = [];

    const candidates: Array<{ part: CloningPart; role: "Backbone" | "Insert" }> = [];
    if (resolved.backbone) {
      candidates.push({ part: resolved.backbone, role: "Backbone" });
    }
    resolved.inserts.forEach((ins) => {
      candidates.push({ part: ins, role: "Insert" });
    });

    for (const { part, role } of candidates) {
      // Slice sequence if a feature slice is selected so we only flag sites inside the selected part
      let targetConstruct = part.construct;
      if (part.start !== undefined && part.end !== undefined) {
        const subSeq =
          part.end >= part.start
            ? part.construct.sequence.slice(part.start, part.end)
            : part.construct.sequence.slice(part.start) +
              part.construct.sequence.slice(0, part.end);
        const remappedFeatures = part.construct.features
          .filter((f) =>
            f.segments.some(
              (s) => s.start >= part.start! && s.end <= part.end!,
            ),
          )
          .map((f) => ({
            ...f,
            segments: f.segments.map((s) => ({
              start: Math.max(0, s.start - part.start!),
              end: Math.min(subSeq.length, s.end - part.start!),
            })),
          }));
        targetConstruct = {
          ...part.construct,
          name: part.label ?? part.construct.name,
          topology: "linear",
          sequence: subSeq,
          features: remappedFeatures,
        };
      }

      const sites = findRestrictionSites(targetConstruct, {
        enzymeNames: [enzyme],
        includeBlocked: true,
        includeNicking: false,
      });

      if (sites.length > 0) {
        try {
          const domRes = domesticateSequence(targetConstruct, { enzyme, organism });
          const motifSamples = sites.map((s) => {
            const before = targetConstruct.sequence.slice(
              s.recognitionStart,
              s.recognitionEnd,
            );
            const after = domRes.domesticatedConstruct.sequence.slice(
              s.recognitionStart,
              s.recognitionEnd,
            );
            return { before, after, position: s.recognitionStart };
          });
          entries.push({
            partLabel: part.label ?? part.construct.name,
            role,
            siteCount: sites.length,
            result: domRes,
            motifSamples,
          });
        } catch {
          // Ignore edge cases
        }
      }
    }

    const totalSites = entries.reduce((sum, e) => sum + e.siteCount, 0);
    const allProteinPreserved = entries.every((e) => e.result.proteinIdentityVerified);
    return { entries, totalSites, allProteinPreserved };
  }, [resolved.backbone, resolved.inserts, enzyme, organism]);

  // Live Golden Gate Assembly Simulation
  const simulation = useMemo<{
    result: GoldenGateCloningResult | null;
    error: string | null;
  }>(() => {
    if (resolved.errors.length > 0) {
      return { result: null, error: resolved.errors[0] };
    }
    if (!resolved.backbone || resolved.inserts.length === 0) {
      return { result: null, error: "Select a backbone and at least one insert." };
    }
    if (!allOverhangsComplete) {
      return {
        result: null,
        error: `Each overhang must be exactly ${enzymeMeta.overhangLen} bases (A/C/G/T).`,
      };
    }

    try {
      const res = cloneGoldenGate({
        backbone: resolved.backbone,
        inserts: resolved.inserts,
        enzyme,
        overhangs: normalizedOverhangs,
        autoDomesticate: domesticationApplied,
        organism,
        productName: productName.trim() || "GoldenGate_Assembly",
      });
      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    resolved,
    allOverhangsComplete,
    enzymeMeta.overhangLen,
    enzyme,
    normalizedOverhangs,
    domesticationApplied,
    organism,
    productName,
  ]);

  const cliCommand = useMemo(() => {
    const bbSlug = safeFileSlug(
      resolved.backbone?.label ?? resolved.backbone?.construct.name ?? "backbone",
    );
    const insSlugs = resolved.inserts
      .map((i) => safeFileSlug(i.label ?? i.construct.name))
      .join(",");
    const domFlag = domesticationApplied
      ? ` --domesticate --organism ${organism}`
      : "";
    return `crackgene clone goldengate --enzyme ${enzyme} --backbone ${bbSlug}.cgene --inserts ${insSlugs || "insert1.cgene"} --overhangs ${normalizedOverhangs.join(",")}${domFlag} --output ${safeFileSlug(productName || "GoldenGate_Assembly")}.cgene --sync`;
  }, [
    resolved.backbone,
    resolved.inserts,
    enzyme,
    normalizedOverhangs,
    domesticationApplied,
    organism,
    productName,
  ]);

  const fidelityPct = fidelityReport ? fidelityReport.overallFidelity * 100 : null;
  const fidelityTier =
    fidelityPct === null
      ? "neutral"
      : fidelityPct >= 95
        ? "high"
        : fidelityPct >= 85
          ? "mid"
          : "low";

  const handleAssemble = () => {
    if (!simulation.result) return;
    onConstructCreated(simulation.result.construct, simulation.result.primers);
    onClose();
  };

  // Compute cell fill style for the N×N Potapov heatmap
  const getHeatmapCellStyle = (
    r: number,
    c: number,
    val: number,
    ohRow: string,
  ): { bg: string; text: string; ring: string } => {
    const isDiag = r === c;
    if (isDiag) {
      const perFid = fidelityReport?.perOverhangFidelity[ohRow] ?? 1;
      if (perFid >= 0.95) {
        return {
          bg: t.isDark ? "rgba(16, 185, 129, 0.42)" : "rgba(16, 185, 129, 0.28)",
          text: t.isDark ? "#A7F3D0" : "#065F46",
          ring: "ring-1 ring-emerald-400/40",
        };
      }
      if (perFid >= 0.85) {
        return {
          bg: t.isDark ? "rgba(245, 158, 11, 0.36)" : "rgba(245, 158, 11, 0.24)",
          text: t.isDark ? "#FDE68A" : "#92400E",
          ring: "ring-1 ring-amber-400/40",
        };
      }
      return {
        bg: t.isDark ? "rgba(244, 63, 94, 0.42)" : "rgba(244, 63, 94, 0.26)",
        text: t.isDark ? "#FECDD3" : "#9F1239",
        ring: "ring-1 ring-rose-400/50",
      };
    }

    // Off-diagonal cross-ligation
    if (val <= 0.1) {
      return {
        bg: t.isDark ? "rgba(255, 255, 255, 0.03)" : "rgba(15, 23, 42, 0.03)",
        text: t.isDark ? "#64748B" : "#94A3B8",
        ring: "",
      };
    }
    if (val < 6) {
      const alpha = Math.min(0.35, 0.12 + (val / 6) * 0.2);
      return {
        bg: `rgba(245, 158, 11, ${alpha.toFixed(2)})`,
        text: t.isDark ? "#FDE68A" : "#B45309",
        ring: "",
      };
    }
    if (val < 20) {
      const alpha = Math.min(0.55, 0.28 + ((val - 6) / 14) * 0.25);
      return {
        bg: `rgba(245, 158, 11, ${alpha.toFixed(2)})`,
        text: t.isDark ? "#FEF3C7" : "#92400E",
        ring: "ring-1 ring-amber-400/40",
      };
    }
    const alpha = Math.min(0.75, 0.4 + Math.min(1, val / 80) * 0.35);
    return {
      bg: `rgba(244, 63, 94, ${alpha.toFixed(2)})`,
      text: t.isDark ? "#FFE4E6" : "#881337",
      ring: "ring-1 ring-rose-400/60",
    };
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
        {/* Top Bar: Type IIS Enzyme Picker & Product Name */}
        <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Type IIS Enzyme Selection
              </h3>
              <p className={`text-[11px] ${t.textMuted}`}>
                Empirically scored with Potapov / Pryor T4 DNA ligase fidelity matrices.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                placeholder="GoldenGate_Product"
                className={`w-52 rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
              />
              <select
                value={organism}
                onChange={(e) => setOrganism(e.target.value as TargetOrganism)}
                title="Host organism for silent domestication codon usage"
                className={`rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
              >
                {ORGANISM_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    Host: {o.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {GG_ENZYMES.map((e) => {
              const active = enzyme === e.id;
              return (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => handleEnzymeChange(e.id)}
                  className={`rounded-lg border px-3 py-2 text-left transition-all cursor-pointer ${
                    active ? t.pillActive : t.pillIdle
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">{e.id}</span>
                    <span className="font-mono text-[10px] opacity-75">{e.overhangLen}bp</span>
                  </div>
                  <div className="font-mono text-[10px] opacity-75 mt-0.5">
                    {e.motif} · {e.temp}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Main 2-Column Workspace: Left = Parts & Overhangs, Right = Potapov Heatmap & Domestication */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          {/* Left Column (7 cols): Backbone + Ordered Inserts + Overhang Chips */}
          <div className="xl:col-span-7 space-y-4">
            {/* Backbone + Inserts */}
            <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
              <div className="flex items-center justify-between">
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  Backbone &amp; Ordered Inserts ({1 + inserts.length} Parts)
                </h3>
                <button
                  type="button"
                  onClick={addInsert}
                  disabled={inserts.length >= 16}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${t.buttonSecondary}`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Insert
                </button>
              </div>

              {/* Backbone Card */}
              <div className={`rounded-lg border ${t.surfaceElevated} p-3 space-y-2`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${
                      t.isDark
                        ? "bg-purple-500/20 text-purple-300"
                        : "bg-purple-100 text-purple-800"
                    }`}
                  >
                    Backbone
                  </span>
                  {constructs.length > 0 ? (
                    <>
                      <select
                        value={backbone.constructId}
                        onChange={(e) => {
                          setBackbone((prev) => ({
                            ...prev,
                            sourceType: "construct",
                            constructId: e.target.value,
                            featureId: "",
                          }));
                          setDomesticationApplied(false);
                        }}
                        className={`flex-1 min-w-[150px] rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                      >
                        {constructs.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.sequence.length.toLocaleString()} bp)
                          </option>
                        ))}
                      </select>
                      <select
                        value={backbone.featureId}
                        onChange={(e) => {
                          setBackbone((prev) => ({ ...prev, featureId: e.target.value }));
                          setDomesticationApplied(false);
                        }}
                        className={`flex-1 min-w-[130px] rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                      >
                        <option value="">Entire plasmid</option>
                        {(
                          constructs.find((c) => c.id === backbone.constructId)?.features ?? []
                        ).map((f) => (
                          <option key={f.id} value={f.id}>
                            Feature: {f.name} ({f.type})
                          </option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <input
                      type="text"
                      value={backbone.customName}
                      onChange={(e) =>
                        setBackbone((prev) => ({ ...prev, customName: e.target.value }))
                      }
                      className={`flex-1 rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
                    />
                  )}
                </div>
              </div>

              {/* Ordered Insert Cards */}
              <div className="space-y-2">
                {inserts.map((ins, idx) => {
                  const selC = constructs.find((c) => c.id === ins.constructId);
                  const selF = selC?.features.find((f) => f.id === ins.featureId);
                  const insLen =
                    ins.sourceType === "custom"
                      ? cleanDnaInput(ins.customSequence).length
                      : selC
                        ? selF
                          ? getFeatureSpan(selF, selC.sequence.length).length
                          : selC.sequence.length
                        : 0;

                  return (
                    <div
                      key={ins.uid}
                      className={`rounded-lg border ${t.surfaceElevated} p-2.5 space-y-2`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-md px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            t.isDark
                              ? "bg-teal-500/20 text-teal-300"
                              : "bg-teal-100 text-teal-800"
                          }`}
                        >
                          Ins {idx + 1}
                        </span>

                        <div className="flex items-center rounded-md border overflow-hidden text-[10px]">
                          <button
                            type="button"
                            onClick={() => updateInsert(ins.uid, { sourceType: "construct" })}
                            className={`px-2 py-1 cursor-pointer ${
                              ins.sourceType === "construct"
                                ? t.isDark
                                  ? "bg-indigo-500/25 text-indigo-200"
                                  : "bg-indigo-100 text-indigo-800"
                                : t.textMuted
                            }`}
                          >
                            Vault
                          </button>
                          <button
                            type="button"
                            onClick={() => updateInsert(ins.uid, { sourceType: "custom" })}
                            className={`px-2 py-1 cursor-pointer ${
                              ins.sourceType === "custom"
                                ? t.isDark
                                  ? "bg-indigo-500/25 text-indigo-200"
                                  : "bg-indigo-100 text-indigo-800"
                                : t.textMuted
                            }`}
                          >
                            DNA
                          </button>
                        </div>

                        {ins.sourceType === "construct" ? (
                          <>
                            <select
                              value={ins.constructId}
                              onChange={(e) =>
                                updateInsert(ins.uid, {
                                  constructId: e.target.value,
                                  featureId: "",
                                })
                              }
                              className={`flex-1 min-w-[130px] rounded-lg border px-2 py-1 text-xs outline-none ${t.select}`}
                            >
                              {constructs.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                            <select
                              value={ins.featureId}
                              onChange={(e) =>
                                updateInsert(ins.uid, { featureId: e.target.value })
                              }
                              className={`flex-1 min-w-[130px] rounded-lg border px-2 py-1 text-xs outline-none ${t.select}`}
                            >
                              <option value="">Entire construct</option>
                              {(selC?.features ?? []).map((f) => {
                                const span = getFeatureSpan(f, selC?.sequence.length ?? 0);
                                return (
                                  <option key={f.id} value={f.id}>
                                    {f.name} ({span.length} bp)
                                  </option>
                                );
                              })}
                            </select>
                          </>
                        ) : (
                          <input
                            type="text"
                            value={ins.customName}
                            onChange={(e) =>
                              updateInsert(ins.uid, { customName: e.target.value })
                            }
                            placeholder={`Insert_${idx + 1}`}
                            className={`flex-1 min-w-[110px] rounded-lg border px-2 py-1 text-xs outline-none ${t.input}`}
                          />
                        )}

                        <span className={`font-mono tabular-nums text-[10px] ${t.textMuted}`}>
                          {formatBp(insLen)}
                        </span>

                        <button
                          type="button"
                          onClick={() =>
                            updateInsert(ins.uid, {
                              reverseComplement: !ins.reverseComplement,
                            })
                          }
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-mono cursor-pointer ${
                            ins.reverseComplement ? t.pillActive : t.pillIdle
                          }`}
                          title="Flip strand"
                        >
                          <FlipHorizontal2 className="w-3 h-3 inline mr-0.5" />
                          {ins.reverseComplement ? "RC" : "+"}
                        </button>

                        <div className="flex items-center gap-0.5 ml-auto">
                          <button
                            type="button"
                            onClick={() => moveInsert(idx, -1)}
                            disabled={idx === 0}
                            className={`p-1 rounded cursor-pointer disabled:opacity-30 ${t.buttonGhost}`}
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveInsert(idx, 1)}
                            disabled={idx === inserts.length - 1}
                            className={`p-1 rounded cursor-pointer disabled:opacity-30 ${t.buttonGhost}`}
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeInsert(ins.uid)}
                            disabled={inserts.length <= 1}
                            className={`p-1 rounded cursor-pointer disabled:opacity-30 hover:text-rose-400 ${t.buttonGhost}`}
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {ins.sourceType === "custom" && (
                        <textarea
                          rows={2}
                          value={ins.customSequence}
                          onChange={(e) =>
                            updateInsert(ins.uid, { customSequence: e.target.value })
                          }
                          placeholder="Paste 5' -> 3' insert DNA sequence..."
                          className={`w-full rounded-lg border px-2 py-1 font-mono text-[11px] outline-none ${t.input}`}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Editable Overhang Chips */}
            <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                    Junction Overhangs ({normalizedOverhangs.length} × {enzymeMeta.overhangLen} bp)
                  </h3>
                  <p className={`text-[11px] ${t.textMuted}`}>
                    Edit any sticky overhang inline to test cross-talk, or optimize in 1 click.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleOptimizeOverhangs}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors cursor-pointer"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  Optimize Overhangs
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {normalizedOverhangs.map((oh, idx) => {
                  const perFid = fidelityReport?.perOverhangFidelity[oh];
                  const isComplete = oh.length === enzymeMeta.overhangLen;
                  const chipTone = !isComplete
                    ? t.isDark
                      ? "border-rose-500/60 bg-rose-500/10"
                      : "border-rose-300 bg-rose-50"
                    : perFid !== undefined && perFid < 0.9
                      ? t.isDark
                        ? "border-amber-400/60 bg-amber-500/10"
                        : "border-amber-300 bg-amber-50"
                      : t.isDark
                        ? "border-emerald-400/35 bg-emerald-500/10"
                        : "border-emerald-200 bg-emerald-50/70";

                  const leftLabel =
                    idx === 0
                      ? "BB"
                      : `Ins${idx}`;
                  const rightLabel =
                    idx === normalizedOverhangs.length - 1
                      ? "BB"
                      : `Ins${idx + 1}`;

                  return (
                    <div
                      key={idx}
                      className={`rounded-lg border px-2.5 py-1.5 flex flex-col gap-1 ${chipTone}`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                        <span className={t.textMuted}>
                          {leftLabel}→{rightLabel}
                        </span>
                        {perFid !== undefined && (
                          <span
                            className={`tabular-nums font-semibold ${
                              perFid >= 0.95
                                ? t.isDark
                                  ? "text-emerald-300"
                                  : "text-emerald-700"
                                : perFid >= 0.85
                                  ? t.isDark
                                    ? "text-amber-300"
                                    : "text-amber-700"
                                  : t.isDark
                                    ? "text-rose-300"
                                    : "text-rose-700"
                            }`}
                          >
                            {(perFid * 100).toFixed(0)}%
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <span className={`font-mono text-[10px] ${t.textMuted}`}>5&apos;-</span>
                        <input
                          type="text"
                          value={oh}
                          maxLength={enzymeMeta.overhangLen}
                          onChange={(e) => handleOverhangInput(idx, e.target.value)}
                          className={`w-14 rounded px-1.5 py-0.5 text-center font-mono text-xs font-bold tracking-widest uppercase outline-none ${
                            t.isDark
                              ? "bg-[#0B0D12] text-slate-100 border border-white/15 focus:border-emerald-400"
                              : "bg-white text-slate-900 border border-slate-300 focus:border-emerald-500"
                          }`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Recommended Substitutions from Potapov */}
              {fidelityReport && fidelityReport.recommendedSubstitutions.length > 0 && (
                <div
                  className={`rounded-lg border px-3 py-2 space-y-1.5 ${
                    t.isDark
                      ? "bg-amber-500/10 border-amber-500/30"
                      : "bg-amber-50 border-amber-200"
                  }`}
                >
                  <div className="text-[11px] font-semibold text-amber-400">
                    Recommended High-Fidelity Replacements
                  </div>
                  <div className="space-y-1">
                    {fidelityReport.recommendedSubstitutions.map((sub) => (
                      <div
                        key={sub.index}
                        className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                      >
                        <span className={t.textSecondary}>
                          OH #{sub.index + 1}{" "}
                          <code className="font-mono font-bold text-rose-400">
                            {sub.currentOverhang}
                          </code>{" "}
                          →{" "}
                          <code className="font-mono font-bold text-emerald-400">
                            {sub.suggestedOverhang}
                          </code>{" "}
                          ({sub.reason})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            applySubstitution(sub.index, sub.suggestedOverhang)
                          }
                          className="rounded-md bg-emerald-600 hover:bg-emerald-500 px-2 py-0.5 text-[10px] font-semibold text-white cursor-pointer"
                        >
                          Apply ({(sub.expectedOverallFidelity * 100).toFixed(1)}%)
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* 1-Click Automatic Domestication Panel */}
            <div
              className={`rounded-xl border p-4 space-y-3 ${
                domesticationPreview.totalSites === 0
                  ? t.surface
                  : domesticationApplied
                    ? t.isDark
                      ? "bg-emerald-950/25 border-emerald-500/35"
                      : "bg-emerald-50/70 border-emerald-200"
                    : t.isDark
                      ? "bg-amber-950/25 border-amber-500/35"
                      : "bg-amber-50/80 border-amber-200"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {domesticationPreview.totalSites === 0 || domesticationApplied ? (
                    <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                  )}
                  <div>
                    <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textPrimary}`}>
                      Automatic Silent Domestication ({enzyme})
                    </h3>
                    <p className={`text-[11px] ${t.textMuted}`}>
                      {domesticationPreview.totalSites === 0
                        ? `Zero internal ${enzyme} (${enzymeMeta.motif}) sites detected in backbone or inserts.`
                        : domesticationApplied
                          ? `Applied silent codon mutations — ${domesticationPreview.totalSites} internal ${enzyme} site(s) eliminated.`
                          : `${domesticationPreview.totalSites} internal ${enzyme} site(s) detected! Apply 1-click silent domestication before assembly.`}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {domesticationPreview.totalSites > 0 &&
                    domesticationPreview.allProteinPreserved && (
                      <VerifiedBadge
                        label="100% Protein Identity Verified"
                        theme={theme}
                      />
                    )}
                  {domesticationPreview.totalSites > 0 && (
                    <button
                      type="button"
                      onClick={() => setDomesticationApplied((prev) => !prev)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                        domesticationApplied
                          ? t.buttonSecondary + " border"
                          : "bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-xs"
                      }`}
                    >
                      {domesticationApplied ? (
                        <>
                          <RotateCcw className="w-3.5 h-3.5" />
                          Undo Domestication
                        </>
                      ) : (
                        <>
                          <Wand2 className="w-3.5 h-3.5" />
                          Apply 1-Click Domestication
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>

              {domesticationPreview.entries.length > 0 && (
                <div className="space-y-2">
                  {domesticationPreview.entries.map((entry, idx) => (
                    <div
                      key={idx}
                      className={`rounded-lg border ${t.surfaceElevated} p-3 space-y-2`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <span className={`font-semibold ${t.textPrimary}`}>
                            {entry.partLabel}
                          </span>
                          <span className={`text-[10px] uppercase font-mono px-1.5 py-0.5 rounded ${t.isDark ? "bg-white/8 text-slate-300" : "bg-slate-100 text-slate-600"}`}>
                            {entry.role}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-emerald-400">
                          {entry.result.sitesRemoved} site(s) removed · 0 AA changes
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {entry.result.mutations.map((mut, mIdx) => {
                          const sample = entry.motifSamples[mIdx];
                          const aaLabel = mut.aminoAcid
                            ? `${AA_THREE[mut.aminoAcid] ?? mut.aminoAcid} (${mut.aminoAcid})`
                            : "Non-coding";
                          return (
                            <div
                              key={mIdx}
                              className={`rounded-md border px-2.5 py-1.5 text-[11px] font-mono flex flex-col gap-0.5 ${t.surfaceSubtle}`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className={t.textMuted}>
                                  pos {mut.position + 1} · {mut.cdsName ?? "Intergenic"}
                                </span>
                                <span className={t.isDark ? "text-emerald-300" : "text-emerald-700"}>
                                  {mut.refBase}→{mut.altBase}
                                </span>
                              </div>
                              {sample && (
                                <div className="flex items-center gap-1.5">
                                  <span className="text-rose-400 line-through">
                                    {sample.before}
                                  </span>
                                  <span className={t.textMuted}>→</span>
                                  <span className="text-emerald-400 font-semibold">
                                    {sample.after}
                                  </span>
                                </div>
                              )}
                              {mut.refCodon && mut.altCodon && (
                                <div className={`text-[10px] ${t.textSecondary}`}>
                                  Codon {mut.refCodon} → {mut.altCodon} · {aaLabel} (Silent)
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right Column (5 cols): Live Potapov Fidelity Score & Interactive N×N Heatmap */}
          <div className="xl:col-span-5 space-y-4">
            <div className={`rounded-xl border ${t.surface} p-4 space-y-4`}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Grid3X3 className="w-4 h-4 text-emerald-400" />
                  <div>
                    <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                      Potapov Fidelity Matrix
                    </h3>
                    <p className={`text-[11px] ${t.textMuted}`}>
                      N×N overhang cross-reactivity ({enzyme})
                    </p>
                  </div>
                </div>

                {/* Big Fidelity Score Pill */}
                <div
                  className={`rounded-xl border px-3 py-1.5 text-right ${
                    fidelityTier === "high"
                      ? t.isDark
                        ? "bg-emerald-500/15 border-emerald-400/35 text-emerald-300"
                        : "bg-emerald-50 border-emerald-200 text-emerald-800"
                      : fidelityTier === "mid"
                        ? t.isDark
                          ? "bg-amber-500/15 border-amber-400/35 text-amber-300"
                          : "bg-amber-50 border-amber-200 text-amber-800"
                        : fidelityTier === "low"
                          ? t.isDark
                            ? "bg-rose-500/15 border-rose-400/35 text-rose-300"
                            : "bg-rose-50 border-rose-200 text-rose-800"
                          : `${t.surfaceSubtle} ${t.textMuted}`
                  }`}
                >
                  <div className="text-[9px] uppercase tracking-wider font-semibold opacity-80">
                    Assembly Fidelity
                  </div>
                  <div className="font-mono tabular-nums text-xl font-bold leading-tight">
                    {fidelityPct !== null ? `${fidelityPct.toFixed(1)}%` : "—"}
                  </div>
                </div>
              </div>

              {/* Interactive N×N Heatmap Grid */}
              {fidelityReport && fidelityReport.heatmapMatrix.length > 0 ? (
                <div className="space-y-2.5">
                  <div className="overflow-x-auto pb-1">
                    <div
                      className="inline-grid gap-1 min-w-full"
                      style={{
                        gridTemplateColumns: `56px repeat(${fidelityReport.overhangs.length}, minmax(42px, 1fr))`,
                      }}
                    >
                      {/* Top-left corner */}
                      <div className={`text-[9px] font-mono flex items-end justify-end pr-1 pb-1 ${t.textMuted}`}>
                        5&apos; OH
                      </div>

                      {/* Column headers */}
                      {fidelityReport.overhangs.map((oh, cIdx) => (
                        <div
                          key={`col-${cIdx}`}
                          className={`text-center font-mono text-[10px] font-semibold pb-1 ${t.textSecondary}`}
                        >
                          {oh}
                        </div>
                      ))}

                      {/* Matrix rows */}
                      {fidelityReport.heatmapMatrix.map((row, rIdx) => (
                        <React.Fragment key={`row-${rIdx}`}>
                          <div
                            className={`flex items-center justify-end pr-1.5 font-mono text-[10px] font-semibold ${t.textSecondary}`}
                          >
                            {fidelityReport.overhangs[rIdx]}
                          </div>
                          {row.map((val, cIdx) => {
                            const style = getHeatmapCellStyle(
                              rIdx,
                              cIdx,
                              val,
                              fidelityReport.overhangs[rIdx],
                            );
                            const isHovered =
                              hoveredCell?.r === rIdx && hoveredCell?.c === cIdx;
                            return (
                              <button
                                key={`cell-${rIdx}-${cIdx}`}
                                type="button"
                                onMouseEnter={() => setHoveredCell({ r: rIdx, c: cIdx })}
                                onMouseLeave={() => setHoveredCell(null)}
                                style={{
                                  backgroundColor: style.bg,
                                  color: style.text,
                                }}
                                className={`h-9 rounded-md font-mono tabular-nums text-[10px] font-semibold transition-transform cursor-default ${
                                  style.ring
                                } ${isHovered ? "scale-105 ring-2 ring-indigo-400" : ""}`}
                                title={`${fidelityReport.overhangs[rIdx]} × ${fidelityReport.overhangs[cIdx]}: ${val.toFixed(1)}`}
                              >
                                {rIdx === cIdx
                                  ? Math.round(val)
                                  : val >= 0.5
                                    ? val.toFixed(val >= 10 ? 0 : 1)
                                    : "·"}
                              </button>
                            );
                          })}
                        </React.Fragment>
                      ))}
                    </div>
                  </div>

                  {/* Heatmap Legend & Hover Readout */}
                  <div
                    className={`rounded-lg border px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 ${t.surfaceSubtle}`}
                  >
                    {hoveredCell && fidelityReport.heatmapMatrix[hoveredCell.r] ? (
                      <div className="font-mono flex items-center gap-2 flex-wrap">
                        <span className={t.textPrimary}>
                          {fidelityReport.overhangs[hoveredCell.r]} ×{" "}
                          {fidelityReport.overhangs[hoveredCell.c]}
                        </span>
                        <span className={t.textMuted}>·</span>
                        <span
                          className={
                            hoveredCell.r === hoveredCell.c
                              ? "text-emerald-400 font-semibold"
                              : (fidelityReport.heatmapMatrix[hoveredCell.r][hoveredCell.c] ?? 0) > 6
                                ? "text-rose-400 font-semibold"
                                : t.textSecondary
                          }
                        >
                          {hoveredCell.r === hoveredCell.c ? "Cognate" : "Off-target"} score:{" "}
                          {(
                            fidelityReport.heatmapMatrix[hoveredCell.r][hoveredCell.c] ?? 0
                          ).toFixed(1)}
                        </span>
                      </div>
                    ) : (
                      <div className={`flex items-center gap-3 text-[10px] ${t.textMuted}`}>
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500/60" />
                          Cognate
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2.5 h-2.5 rounded-xs bg-amber-500/60" />
                          Mild cross-talk
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2.5 h-2.5 rounded-xs bg-rose-500/70" />
                          High risk
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Top Cross-Talk Warnings */}
                  {fidelityReport.crossTalkPairs.filter((p) => !p.isCognate && p.ligationScore >= 4)
                    .length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-rose-400">
                        Cross-Talk Risks
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {fidelityReport.crossTalkPairs
                          .filter((p) => !p.isCognate && p.ligationScore >= 4)
                          .slice(0, 6)
                          .map((p, idx) => (
                            <span
                              key={idx}
                              className={`rounded-md border px-2 py-0.5 font-mono text-[10px] ${
                                t.isDark
                                  ? "bg-rose-500/15 border-rose-500/35 text-rose-200"
                                  : "bg-rose-50 border-rose-200 text-rose-800"
                              }`}
                            >
                              {p.overhangA}↔{p.overhangB} ({p.ligationScore.toFixed(1)})
                            </span>
                          ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className={`py-8 text-center text-xs ${t.textMuted}`}>
                  Enter complete {enzymeMeta.overhangLen}-bp overhangs to compute the Potapov matrix.
                </div>
              )}

              {/* Assembled Product Metrics */}
              {simulation.result && (
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-white/10">
                  <div className={`rounded-lg border ${t.surfaceSubtle} px-2.5 py-2`}>
                    <div className={`text-[10px] ${t.textMuted}`}>Product</div>
                    <div className={`font-mono tabular-nums text-xs font-semibold ${t.textPrimary}`}>
                      {formatBp(simulation.result.construct.sequence.length)}
                    </div>
                  </div>
                  <div className={`rounded-lg border ${t.surfaceSubtle} px-2.5 py-2`}>
                    <div className={`text-[10px] ${t.textMuted}`}>Primers</div>
                    <div className={`font-mono tabular-nums text-xs font-semibold ${t.textPrimary}`}>
                      {simulation.result.primers.length} oligos
                    </div>
                  </div>
                  <div className={`rounded-lg border ${t.surfaceSubtle} px-2.5 py-2`}>
                    <div className={`text-[10px] ${t.textMuted}`}>Features</div>
                    <div className={`font-mono tabular-nums text-xs font-semibold ${t.textPrimary}`}>
                      {simulation.result.construct.features.length}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Errors / Warnings */}
        <ErrorBanner error={simulation.error} theme={theme} />
        {simulation.result && (
          <WarningsBanner warnings={simulation.result.warnings} theme={theme} />
        )}

        {/* Generated Type IIS Primers */}
        {simulation.result && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  Generated Type IIS PCR Primers ({simulation.result.primers.length})
                </h3>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    t.isDark
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  Clamp + {enzyme} + Overhang
                </span>
              </div>
            </div>
            <PrimerTable
              primers={simulation.result.primers}
              polymerase="q5"
              theme={theme}
            />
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
              baseName={productName || "GoldenGate_Assembly"}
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
