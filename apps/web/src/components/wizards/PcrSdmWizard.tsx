import React, { useMemo, useState } from "react";
import {
  designMutagenesis,
  designPcrPrimers,
  simulatePcr,
  type Construct,
  type MutagenesisResult,
  type PcrSimulationResult,
  type PolymeraseId,
  type PrimerPairResult,
  type TargetOrganism,
} from "@crackgene/bio-core";
import {
  ArrowRight,
  CheckCircle2,
  Dna,
  FileText,
  FlaskConical,
  Sparkles,
  Thermometer,
} from "lucide-react";
import type { WizardPanelProps } from "./types";
import {
  CliFooterBar,
  ErrorBanner,
  ExportActionButtons,
  ORGANISM_OPTIONS,
  POLYMERASE_OPTIONS,
  PrimerTable,
  WarningsBanner,
  cleanDnaInput,
  formatBp,
  getFeatureSpan,
  getWizardTheme,
  safeFileSlug,
} from "./shared";

const AA_THREE: Record<string, string> = {
  A: "Ala", R: "Arg", N: "Asn", D: "Asp", C: "Cys",
  E: "Glu", Q: "Gln", G: "Gly", H: "His", I: "Ile",
  L: "Leu", K: "Lys", M: "Met", F: "Phe", P: "Pro",
  S: "Ser", T: "Thr", W: "Trp", Y: "Tyr", V: "Val",
  "*": "Stop",
};

function findBestCdsFeature(construct: Construct | undefined) {
  if (!construct) return undefined;
  return (
    construct.features.find((f) => /gfp/i.test(f.name)) ??
    construct.features.find((f) => f.type === "reporter" || f.type === "CDS")
  );
}

export const PcrSdmWizard: React.FC<WizardPanelProps> = ({
  constructs,
  activeConstruct,
  theme,
  onClose,
  onConstructCreated,
  onCopyCli,
}) => {
  const t = getWizardTheme(theme);

  const initialTemplate = useMemo(() => {
    if (activeConstruct) return activeConstruct;
    return (
      constructs.find((c) => c.features.some((f) => /gfp/i.test(f.name))) ??
      constructs[0]
    );
  }, [activeConstruct, constructs]);

  const [wizardMode, setWizardMode] = useState<"pcr" | "sdm">("pcr");
  const [templateId, setTemplateId] = useState<string>(initialTemplate?.id ?? "");
  const [polymerase, setPolymerase] = useState<PolymeraseId>("q5");

  const template = useMemo(
    () => constructs.find((c) => c.id === templateId) ?? constructs[0],
    [constructs, templateId],
  );

  // ---------------- PCR STATE ----------------
  const [pcrInputMode, setPcrInputMode] = useState<"auto" | "custom">("auto");
  const initialPcrFeat = findBestCdsFeature(initialTemplate);
  const initialPcrSpan =
    initialTemplate && initialPcrFeat
      ? getFeatureSpan(initialPcrFeat, initialTemplate.sequence.length)
      : { start: 0, end: Math.min(800, initialTemplate?.sequence.length ?? 800) };

  const [pcrFeatureId, setPcrFeatureId] = useState<string>(initialPcrFeat?.id ?? "");
  const [targetStart1, setTargetStart1] = useState<number>(initialPcrSpan.start + 1);
  const [targetEnd1, setTargetEnd1] = useState<number>(initialPcrSpan.end);
  const [forwardTail, setForwardTail] = useState("");
  const [reverseTail, setReverseTail] = useState("");
  const [selectedPairIdx, setSelectedPairIdx] = useState(0);
  const [customFwd, setCustomFwd] = useState("");
  const [customRev, setCustomRev] = useState("");
  const [pcrProductName, setPcrProductName] = useState(
    `${initialTemplate?.name ?? "Template"}_amplicon`,
  );

  // ---------------- SDM STATE ----------------
  const codingFeatures = useMemo(
    () =>
      (template?.features ?? []).filter(
        (f) => f.type === "CDS" || f.type === "reporter" || f.type === "resistance",
      ),
    [template],
  );

  const [sdmMode, setSdmMode] = useState<
    "codon_change" | "substitution" | "insertion" | "deletion"
  >("codon_change");
  const [sdmFeatureName, setSdmFeatureName] = useState<string>(
    () => findBestCdsFeature(initialTemplate)?.name ?? "",
  );
  const [aaMutation, setAaMutation] = useState<string>(() => {
    const feat = findBestCdsFeature(initialTemplate);
    return feat && /gfp/i.test(feat.name) ? "Y66H" : "2A";
  });
  const [sdmPosition1, setSdmPosition1] = useState<number>(100);
  const [sdmLength, setSdmLength] = useState<number>(3);
  const [sdmNewSequence, setSdmNewSequence] = useState<string>("GGTACC");
  const [sdmStrategy, setSdmStrategy] = useState<
    "q5_back_to_back" | "quikchange_overlapping"
  >("q5_back_to_back");
  const [sdmOrganism, setSdmOrganism] = useState<TargetOrganism>("ecoli");
  const [sdmProductName, setSdmProductName] = useState<string>(
    `${initialTemplate?.name ?? "Template"}_mutant`,
  );
  const [showProtocol, setShowProtocol] = useState(false);

  const handleTemplateChange = (nextId: string) => {
    setTemplateId(nextId);
    const nextTpl = constructs.find((c) => c.id === nextId);
    if (!nextTpl) return;
    const feat = findBestCdsFeature(nextTpl);
    if (feat) {
      const span = getFeatureSpan(feat, nextTpl.sequence.length);
      setPcrFeatureId(feat.id);
      setTargetStart1(span.start + 1);
      setTargetEnd1(span.end);
      setSdmFeatureName(feat.name);
      setAaMutation(/gfp/i.test(feat.name) ? "Y66H" : "2A");
    } else {
      setPcrFeatureId("");
      setTargetStart1(1);
      setTargetEnd1(Math.min(800, nextTpl.sequence.length));
      setSdmFeatureName("");
    }
    setSelectedPairIdx(0);
    setPcrProductName(`${nextTpl.name}_amplicon`);
    setSdmProductName(`${nextTpl.name}_mutant`);
  };

  const handlePcrFeatureSelect = (featId: string) => {
    setPcrFeatureId(featId);
    setSelectedPairIdx(0);
    if (!template || !featId) return;
    const feat = template.features.find((f) => f.id === featId);
    if (feat) {
      const span = getFeatureSpan(feat, template.sequence.length);
      setTargetStart1(span.start + 1);
      setTargetEnd1(span.end);
      setPcrProductName(`${feat.name}_amplicon`);
    }
  };

  // ---------------- LIVE PCR CANDIDATES & SIMULATION ----------------
  const pcrCandidatePairs = useMemo<{
    pairs: PrimerPairResult[];
    error: string | null;
  }>(() => {
    if (wizardMode !== "pcr" || pcrInputMode !== "auto" || !template) {
      return { pairs: [], error: null };
    }
    const start0 = Math.max(0, Math.min(template.sequence.length - 1, targetStart1 - 1));
    const end0 = Math.max(start0 + 30, Math.min(template.sequence.length, targetEnd1));
    if (end0 - start0 < 30) {
      return {
        pairs: [],
        error: "Target PCR region must be at least 30 bp long.",
      };
    }
    try {
      const pairs = designPcrPrimers(template, start0, end0, {
        forwardTail: cleanDnaInput(forwardTail) || undefined,
        reverseTail: cleanDnaInput(reverseTail) || undefined,
        thermo: { polymerase },
        maxPairs: 4,
      });
      if (pairs.length === 0) {
        return {
          pairs: [],
          error: "No valid primer pairs found for the selected region and polymerase.",
        };
      }
      return { pairs, error: null };
    } catch (err) {
      return {
        pairs: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    wizardMode,
    pcrInputMode,
    template,
    targetStart1,
    targetEnd1,
    forwardTail,
    reverseTail,
    polymerase,
  ]);

  const pcrSimulation = useMemo<{
    result: PcrSimulationResult | null;
    error: string | null;
  }>(() => {
    if (wizardMode !== "pcr" || !template) return { result: null, error: null };

    if (pcrInputMode === "auto") {
      if (pcrCandidatePairs.error) {
        return { result: null, error: pcrCandidatePairs.error };
      }
      const pair =
        pcrCandidatePairs.pairs[selectedPairIdx] ?? pcrCandidatePairs.pairs[0];
      if (!pair) return { result: null, error: "No candidate primer pair available." };

      try {
        const res = simulatePcr(template, pair.forward.sequence, pair.reverse.sequence, {
          forwardPrimerName: pair.forward.name,
          reversePrimerName: pair.reverse.name,
          thermo: { polymerase },
          productName: pcrProductName.trim() || `${template.name}_amplicon`,
        });
        return { result: res, error: null };
      } catch (err) {
        return {
          result: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    const fwd = cleanDnaInput(customFwd);
    const rev = cleanDnaInput(customRev);
    if (fwd.length < 12 || rev.length < 12) {
      return {
        result: null,
        error: "Enter both forward and reverse primers (each at least 12 nt of A/C/G/T).",
      };
    }

    try {
      const res = simulatePcr(template, fwd, rev, {
        thermo: { polymerase },
        productName: pcrProductName.trim() || `${template.name}_amplicon`,
      });
      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    wizardMode,
    template,
    pcrInputMode,
    pcrCandidatePairs,
    selectedPairIdx,
    polymerase,
    pcrProductName,
    customFwd,
    customRev,
  ]);

  // ---------------- LIVE SDM SIMULATION ----------------
  const sdmSimulation = useMemo<{
    result: MutagenesisResult | null;
    error: string | null;
  }>(() => {
    if (wizardMode !== "sdm" || !template) return { result: null, error: null };

    try {
      const activeFeatureName =
        sdmFeatureName || codingFeatures[0]?.name || undefined;
      const effectiveName =
        sdmProductName.trim() ||
        (sdmMode === "codon_change" && aaMutation.trim()
          ? `${template.name}_${aaMutation.trim().toUpperCase()}`
          : `${template.name}_mutant`);

      const res = designMutagenesis({
        template,
        mode: sdmMode,
        cdsFeatureName: sdmMode === "codon_change" ? activeFeatureName : undefined,
        aaMutation: sdmMode === "codon_change" ? aaMutation.trim() : undefined,
        position: sdmMode !== "codon_change" ? Math.max(0, sdmPosition1 - 1) : undefined,
        length:
          sdmMode === "substitution" || sdmMode === "deletion"
            ? Math.max(1, sdmLength)
            : undefined,
        newSequence:
          sdmMode === "substitution" || sdmMode === "insertion"
            ? cleanDnaInput(sdmNewSequence)
            : undefined,
        strategy: sdmStrategy,
        organism: sdmOrganism,
        thermo: { polymerase },
        productName: effectiveName,
      });
      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    wizardMode,
    template,
    sdmMode,
    sdmFeatureName,
    codingFeatures,
    aaMutation,
    sdmPosition1,
    sdmLength,
    sdmNewSequence,
    sdmStrategy,
    sdmOrganism,
    polymerase,
    sdmProductName,
  ]);

  const activeResult = wizardMode === "pcr" ? pcrSimulation.result : sdmSimulation.result;
  const activeError = wizardMode === "pcr" ? pcrSimulation.error : sdmSimulation.error;

  const cliCommand = useMemo(() => {
    const tplSlug = safeFileSlug(template?.name ?? "template");
    if (wizardMode === "pcr") {
      if (pcrInputMode === "custom") {
        return `crackgene clone pcr --template ${tplSlug}.cgene --fwd ${cleanDnaInput(customFwd) || "FWD_SEQ"} --rev ${cleanDnaInput(customRev) || "REV_SEQ"} --polymerase ${polymerase} --output ${safeFileSlug(pcrProductName || "amplicon")}.cgene --sync`;
      }
      const tailFlags = `${cleanDnaInput(forwardTail) ? ` --fwd-tail ${cleanDnaInput(forwardTail)}` : ""}${cleanDnaInput(reverseTail) ? ` --rev-tail ${cleanDnaInput(reverseTail)}` : ""}`;
      return `crackgene clone pcr --template ${tplSlug}.cgene --start ${targetStart1} --end ${targetEnd1}${tailFlags} --polymerase ${polymerase} --output ${safeFileSlug(pcrProductName || "amplicon")}.cgene --sync`;
    }

    const stratFlag = sdmStrategy === "q5_back_to_back" ? "q5" : "quikchange";
    if (sdmMode === "codon_change") {
      return `crackgene clone sdm --template ${tplSlug}.cgene --feature ${safeFileSlug(sdmFeatureName || codingFeatures[0]?.name || "CDS")} --mutation ${aaMutation.trim().toUpperCase() || "Y66H"} --strategy ${stratFlag} --organism ${sdmOrganism} --polymerase ${polymerase} --output ${safeFileSlug(sdmProductName || `${tplSlug}_mutant`)}.cgene --sync`;
    }
    return `crackgene clone sdm --template ${tplSlug}.cgene --mode ${sdmMode} --pos ${sdmPosition1}${sdmMode !== "insertion" ? ` --len ${sdmLength}` : ""}${sdmMode !== "deletion" ? ` --seq ${cleanDnaInput(sdmNewSequence) || "ACGT"}` : ""} --strategy ${stratFlag} --polymerase ${polymerase} --output ${safeFileSlug(sdmProductName || `${tplSlug}_mutant`)}.cgene --sync`;
  }, [
    template,
    wizardMode,
    pcrInputMode,
    customFwd,
    customRev,
    polymerase,
    pcrProductName,
    forwardTail,
    reverseTail,
    targetStart1,
    targetEnd1,
    sdmStrategy,
    sdmMode,
    sdmFeatureName,
    codingFeatures,
    aaMutation,
    sdmOrganism,
    sdmProductName,
    sdmPosition1,
    sdmLength,
    sdmNewSequence,
  ]);

  const handleCreate = () => {
    if (!activeResult) return;
    onConstructCreated(activeResult.construct, activeResult.primers);
    onClose();
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
        {/* Top Mode Switcher + Template & Polymerase */}
        <div className={`rounded-xl border ${t.surface} p-4 space-y-3.5`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Segmented Mode Control */}
            <div
              className={`inline-flex rounded-lg border p-1 ${
                t.isDark
                  ? "bg-[#0B0D12] border-white/10"
                  : "bg-slate-100 border-slate-200"
              }`}
            >
              <button
                type="button"
                onClick={() => setWizardMode("pcr")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                  wizardMode === "pcr"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : t.textMuted
                }`}
              >
                <FlaskConical className="w-3.5 h-3.5" />
                PCR Amplification
              </button>
              <button
                type="button"
                onClick={() => setWizardMode("sdm")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                  wizardMode === "sdm"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : t.textMuted
                }`}
              >
                <Dna className="w-3.5 h-3.5" />
                Site-Directed Mutagenesis (SDM)
              </button>
            </div>

            {/* Polymerase Selector */}
            <div className="flex flex-wrap items-center gap-1.5">
              {POLYMERASE_OPTIONS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPolymerase(p.id)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    polymerase === p.id ? t.pillActive : t.pillIdle
                  }`}
                >
                  {p.shortLabel}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                Template Construct
              </label>
              <select
                value={template?.id ?? ""}
                onChange={(e) => handleTemplateChange(e.target.value)}
                className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
              >
                {constructs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.sequence.length.toLocaleString()} bp, {c.topology})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                Output Construct Name
              </label>
              <input
                type="text"
                value={wizardMode === "pcr" ? pcrProductName : sdmProductName}
                onChange={(e) =>
                  wizardMode === "pcr"
                    ? setPcrProductName(e.target.value)
                    : setSdmProductName(e.target.value)
                }
                className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
              />
            </div>
          </div>
        </div>

        {/* ==================== PCR MODE ==================== */}
        {wizardMode === "pcr" && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-4`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Target Region or Custom Primers
              </h3>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPcrInputMode("auto")}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                    pcrInputMode === "auto" ? t.pillActive : t.pillIdle
                  }`}
                >
                  Auto-Design Primers
                </button>
                <button
                  type="button"
                  onClick={() => setPcrInputMode("custom")}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                    pcrInputMode === "custom" ? t.pillActive : t.pillIdle
                  }`}
                >
                  Simulate Custom Primers
                </button>
              </div>
            </div>

            {pcrInputMode === "auto" ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                  <div className="md:col-span-4 space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      Target Feature Preset
                    </label>
                    <select
                      value={pcrFeatureId}
                      onChange={(e) => handlePcrFeatureSelect(e.target.value)}
                      className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                    >
                      <option value="">Custom bp range</option>
                      {(template?.features ?? []).map((f) => {
                        const span = getFeatureSpan(f, template?.sequence.length ?? 0);
                        return (
                          <option key={f.id} value={f.id}>
                            {f.name} ({f.type}, {span.start + 1}..{span.end})
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div className="md:col-span-2 space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      Start (1-idx)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={template?.sequence.length ?? 100000}
                      value={targetStart1}
                      onChange={(e) => {
                        setPcrFeatureId("");
                        setTargetStart1(Number(e.target.value));
                      }}
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none ${t.input}`}
                    />
                  </div>

                  <div className="md:col-span-2 space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      End (1-idx)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={template?.sequence.length ?? 100000}
                      value={targetEnd1}
                      onChange={(e) => {
                        setPcrFeatureId("");
                        setTargetEnd1(Number(e.target.value));
                      }}
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none ${t.input}`}
                    />
                  </div>

                  <div className="md:col-span-2 space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      5&apos; Fwd Tail (opt.)
                    </label>
                    <input
                      type="text"
                      value={forwardTail}
                      onChange={(e) => setForwardTail(e.target.value)}
                      placeholder="e.g. GAATTC"
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs uppercase outline-none ${t.input}`}
                    />
                  </div>

                  <div className="md:col-span-2 space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      5&apos; Rev Tail (opt.)
                    </label>
                    <input
                      type="text"
                      value={reverseTail}
                      onChange={(e) => setReverseTail(e.target.value)}
                      placeholder="e.g. GGATCC"
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs uppercase outline-none ${t.input}`}
                    />
                  </div>
                </div>

                {/* Candidate Primer Pairs */}
                {pcrCandidatePairs.pairs.length > 0 && (
                  <div className="space-y-1.5">
                    <div className={`text-[11px] font-medium ${t.textMuted}`}>
                      Ranked Candidate Primer Pairs ({pcrCandidatePairs.pairs.length})
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                      {pcrCandidatePairs.pairs.map((pair, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setSelectedPairIdx(idx)}
                          className={`rounded-lg border p-2.5 text-left transition-all cursor-pointer ${
                            selectedPairIdx === idx ? t.pillActive : t.surfaceElevated
                          }`}
                        >
                          <div className="flex items-center justify-between text-xs font-semibold">
                            <span>Pair #{idx + 1}</span>
                            <span className="font-mono text-[11px] text-emerald-400">
                              Score {Math.round(pair.score)}
                            </span>
                          </div>
                          <div className={`mt-1 font-mono text-[10px] ${t.textSecondary}`}>
                            Ta {pair.recommendedTa.toFixed(1)}°C · {formatBp(pair.ampliconLength)}
                          </div>
                          <div className={`font-mono text-[10px] ${t.textMuted}`}>
                            F {pair.forward.annealingTm.tm.toFixed(1)}°C / R{" "}
                            {pair.reverse.annealingTm.tm.toFixed(1)}°C
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Forward Primer (5&apos; → 3&apos;)
                  </label>
                  <input
                    type="text"
                    value={customFwd}
                    onChange={(e) => setCustomFwd(e.target.value)}
                    placeholder="e.g. ATGGTGAGCAAGGGCGAGGAG"
                    className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs uppercase outline-none ${t.input}`}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Reverse Primer (5&apos; → 3&apos;)
                  </label>
                  <input
                    type="text"
                    value={customRev}
                    onChange={(e) => setCustomRev(e.target.value)}
                    placeholder="e.g. TTACTTGTACAGCTCGTCCATGCC"
                    className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs uppercase outline-none ${t.input}`}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================== SDM MODE ==================== */}
        {wizardMode === "sdm" && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-4`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "codon_change", label: "Codon-Aware AA" },
                    { id: "substitution", label: "Substitution" },
                    { id: "insertion", label: "Insertion" },
                    { id: "deletion", label: "Deletion" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSdmMode(m.id)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium cursor-pointer ${
                      sdmMode === m.id ? t.pillActive : t.pillIdle
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {/* Q5 Back-to-Back vs QuikChange Strategy */}
              <div className="flex items-center gap-1.5">
                <span className={`text-[11px] ${t.textMuted}`}>Strategy:</span>
                <button
                  type="button"
                  onClick={() => setSdmStrategy("q5_back_to_back")}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                    sdmStrategy === "q5_back_to_back" ? t.pillActive : t.pillIdle
                  }`}
                >
                  Q5 Back-to-Back (KLD)
                </button>
                <button
                  type="button"
                  onClick={() => setSdmStrategy("quikchange_overlapping")}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                    sdmStrategy === "quikchange_overlapping" ? t.pillActive : t.pillIdle
                  }`}
                >
                  QuikChange Overlapping
                </button>
              </div>
            </div>

            {sdmMode === "codon_change" ? (
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-4 space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Target CDS / Reporter Feature
                  </label>
                  <select
                    value={sdmFeatureName || codingFeatures[0]?.name || ""}
                    onChange={(e) => setSdmFeatureName(e.target.value)}
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                  >
                    {codingFeatures.map((f) => (
                      <option key={f.id} value={f.name}>
                        {f.name} ({f.type})
                      </option>
                    ))}
                    {codingFeatures.length === 0 && (
                      <option value="">No CDS features on template</option>
                    )}
                  </select>
                </div>

                <div className="md:col-span-4 space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Amino Acid Mutation (e.g. Y66H, S65T, Q88*)
                  </label>
                  <input
                    type="text"
                    value={aaMutation}
                    onChange={(e) => setAaMutation(e.target.value.toUpperCase())}
                    placeholder="Y66H"
                    className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs font-bold tracking-wider uppercase outline-none ${t.input}`}
                  />
                </div>

                <div className="md:col-span-4 space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Codon Optimization Host
                  </label>
                  <select
                    value={sdmOrganism}
                    onChange={(e) => setSdmOrganism(e.target.value as TargetOrganism)}
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                  >
                    {ORGANISM_OPTIONS.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Edit Start Position (1-indexed bp)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={template?.sequence.length ?? 100000}
                    value={sdmPosition1}
                    onChange={(e) => setSdmPosition1(Number(e.target.value))}
                    className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none ${t.input}`}
                  />
                </div>

                {sdmMode !== "insertion" && (
                  <div className="space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      Length to {sdmMode === "deletion" ? "Delete" : "Replace"} (bp)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={sdmLength}
                      onChange={(e) => setSdmLength(Number(e.target.value))}
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none ${t.input}`}
                    />
                  </div>
                )}

                {sdmMode !== "deletion" && (
                  <div className="space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      {sdmMode === "insertion" ? "Inserted DNA (5'→3')" : "Replacement DNA (5'→3')"}
                    </label>
                    <input
                      type="text"
                      value={sdmNewSequence}
                      onChange={(e) => setSdmNewSequence(e.target.value)}
                      placeholder="ACGT..."
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs uppercase outline-none ${t.input}`}
                    />
                  </div>
                )}
              </div>
            )}

            {/* Live Codon-Aware AA Mutation Card */}
            {sdmMode === "codon_change" && sdmSimulation.result?.codonChange && (
              <div
                className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                  t.isDark
                    ? "bg-indigo-500/10 border-indigo-400/35"
                    : "bg-indigo-50/80 border-indigo-200"
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="rounded-lg bg-indigo-600/20 px-2.5 py-1.5 font-mono text-sm font-bold text-indigo-300">
                    <span className={t.isDark ? "text-indigo-200" : "text-indigo-800"}>
                      {sdmSimulation.result.codonChange.notation}
                    </span>
                  </div>
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 font-mono text-sm font-semibold">
                      <span className={t.isDark ? "text-rose-300" : "text-rose-700"}>
                        {sdmSimulation.result.codonChange.refCodon} (
                        {AA_THREE[sdmSimulation.result.codonChange.refAa] ??
                          sdmSimulation.result.codonChange.refAa}
                        )
                      </span>
                      <ArrowRight className="w-4 h-4 text-indigo-400" />
                      <span className={t.isDark ? "text-emerald-300" : "text-emerald-700"}>
                        {sdmSimulation.result.codonChange.altCodon} (
                        {AA_THREE[sdmSimulation.result.codonChange.altAa] ??
                          sdmSimulation.result.codonChange.altAa}
                        )
                      </span>
                    </div>
                    <div className={`text-[11px] ${t.textMuted}`}>
                      Feature{" "}
                      <strong className={t.textPrimary}>
                        {sdmSimulation.result.codonChange.featureName}
                      </strong>{" "}
                      · Residue #{sdmSimulation.result.codonChange.residueNumber} · Minimal-mismatch
                      host-optimal codon selected
                    </div>
                  </div>
                </div>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    t.isDark
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  Codon Verified
                </span>
              </div>
            )}
          </div>
        )}

        {/* Errors / Warnings */}
        <ErrorBanner error={activeError} theme={theme} />
        {activeResult && <WarningsBanner warnings={activeResult.warnings} theme={theme} />}

        {/* Live Simulation Readout Strip */}
        {activeResult && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className={`rounded-xl border ${t.surface} px-3.5 py-2.5`}>
              <div className={`text-[10px] uppercase tracking-wider ${t.textMuted}`}>
                {wizardMode === "pcr" ? "Amplicon Size" : "Mutant Size"}
              </div>
              <div className={`font-mono tabular-nums text-base font-bold ${t.textPrimary}`}>
                {formatBp(activeResult.construct.sequence.length)}
              </div>
            </div>

            <div className={`rounded-xl border ${t.surface} px-3.5 py-2.5`}>
              <div className={`text-[10px] uppercase tracking-wider flex items-center gap-1 ${t.textMuted}`}>
                <Thermometer className="w-3 h-3 text-emerald-400" />
                Recommended Ta
              </div>
              <div className="font-mono tabular-nums text-base font-bold text-emerald-400">
                {activeResult.recommendedTa.toFixed(1)}°C
              </div>
            </div>

            <div className={`rounded-xl border ${t.surface} px-3.5 py-2.5`}>
              <div className={`text-[10px] uppercase tracking-wider ${t.textMuted}`}>
                Fwd / Rev Anneal Tm
              </div>
              <div className={`font-mono tabular-nums text-sm font-semibold ${t.textPrimary}`}>
                {activeResult.forwardTm.toFixed(1)}°C / {activeResult.reverseTm.toFixed(1)}°C
              </div>
            </div>

            <div className={`rounded-xl border ${t.surface} px-3.5 py-2.5`}>
              <div className={`text-[10px] uppercase tracking-wider ${t.textMuted}`}>
                Polymerase / Mode
              </div>
              <div className={`font-mono text-xs font-semibold truncate mt-0.5 ${t.textPrimary}`}>
                {POLYMERASE_OPTIONS.find((p) => p.id === polymerase)?.shortLabel} ·{" "}
                {wizardMode === "pcr"
                  ? "Linear PCR"
                  : sdmStrategy === "q5_back_to_back"
                    ? "Q5 KLD"
                    : "QuikChange"}
              </div>
            </div>
          </div>
        )}

        {/* Primer Pair Table */}
        {activeResult && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                {wizardMode === "pcr" ? "PCR Primer Pair" : "Mutagenic Primer Pair"} (
                {activeResult.primers.length})
              </h3>
              <button
                type="button"
                onClick={() => setShowProtocol((prev) => !prev)}
                className={`inline-flex items-center gap-1 text-xs font-medium cursor-pointer ${
                  t.isDark
                    ? "text-indigo-300 hover:text-indigo-200"
                    : "text-indigo-600 hover:text-indigo-700"
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                {showProtocol
                  ? "Hide Bench Protocol"
                  : wizardMode === "sdm"
                    ? "Preview KLD / SDM Protocol"
                    : "Preview PCR Protocol"}
              </button>
            </div>
            <PrimerTable
              primers={activeResult.primers}
              polymerase={polymerase}
              theme={theme}
            />
          </div>
        )}

        {/* Expandable Inline Bench / KLD Protocol Preview */}
        {activeResult && showProtocol && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-2`}>
            <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
              {wizardMode === "sdm" ? "KLD / Mutagenesis Bench Protocol" : "PCR Thermocycling Protocol"}
            </h4>
            <pre
              className={`rounded-lg border p-3 text-[11px] font-mono whitespace-pre-wrap overflow-x-auto max-h-60 overflow-y-auto ${t.surfaceSubtle} ${t.textSecondary}`}
            >
              {activeResult.protocolMarkdown}
            </pre>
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
              primerOrders={activeResult?.primerOrders}
              protocolMarkdown={activeResult?.protocolMarkdown}
              baseName={
                (wizardMode === "pcr" ? pcrProductName : sdmProductName) ||
                "PCR_SDM_Product"
              }
              theme={theme}
            />
            <button
              type="button"
              onClick={handleCreate}
              disabled={!activeResult}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {wizardMode === "pcr"
                ? "Create Amplicon Construct"
                : "Create Mutant Construct"}
            </button>
          </>
        }
      />
    </div>
  );
};
