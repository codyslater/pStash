import React, { useMemo, useState } from "react";
import {
  runCombinatorialBatch,
  type BatchAssemblyResult,
  type BatchSlot,
  type CloningPart,
  type Construct,
  type GoldenGateEnzyme,
  type Primer,
  type PrimerOrderEntry,
} from "@crackgene/bio-core";
import {
  Download,
  Grid,
  Layers,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { WizardPanelProps } from "./types";
import {
  CliFooterBar,
  ErrorBanner,
  WarningsBanner,
  cleanDnaInput,
  createCustomDnaConstruct,
  getFeatureSpan,
  getWizardTheme,
  safeFileSlug,
  triggerTextDownload,
} from "./shared";

const BATCH_GG_ENZYMES: GoldenGateEnzyme[] = ["BsaI", "BsmBI", "BbsI", "SapI", "PaqCI"];
const PLATE_ROWS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
const PLATE_COLS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

const PRESET_PARTS: Array<{
  category: "promoter" | "tag" | "terminator";
  label: string;
  sequence: string;
}> = [
  {
    category: "promoter",
    label: "J23100_Prom",
    sequence: "TTGACGGCTAGCTCAGTCCTAGGTACAGTGCTAGCAAAGAGGAGAAATACTAG",
  },
  {
    category: "promoter",
    label: "J23106_Prom",
    sequence: "TTTACGGCTAGCTCAGTCCTAGGTATAGTGCTAGCAAAGAGGAGAAATACTAG",
  },
  {
    category: "promoter",
    label: "J23119_Prom",
    sequence: "TTGACAGCTAGCTCAGTCCTAGGTATAATGCTAGCAAAGAGGAGAAATACTAG",
  },
  {
    category: "promoter",
    label: "T7_Lac_Prom",
    sequence: "TAATACGACTCACTATAGGGGAATTGTGAGCGGATAACAATTCCCCTCTAGAAATAATTTTGTTTAACTTTAAGAAGGAGATATACC",
  },
  {
    category: "tag",
    label: "6xHis_Linker",
    sequence: "GGAGGAAGCGGCAGCCATCATCATCATCATCACAGCAGCGGCCTGGTGCCGCGCGGCAGC",
  },
  {
    category: "tag",
    label: "3xFLAG_Tag",
    sequence: "GGAGGAATGGACTACAAAGACCATGACGGTGATTATAAAGATCATGACATCGATTACAAGGATGACGATGACAAG",
  },
  {
    category: "terminator",
    label: "B0015_Term",
    sequence: "CCAGGCATCAAATAAAACGAAAGGCTCAGTCGAAAGACTGGGCCTTTCGTTTTATCTGTTGTTTGTCGGTGAACGCTCTCTACTAGAGTCACACTGGCTCACCTTCGGGTGGGCCTTTCTGCGTTTATA",
  },
];

interface BatchSlotPartDraft {
  uid: string;
  label: string;
  sourceType: "construct" | "custom";
  constructId?: string;
  featureId?: string;
  customSequence?: string;
}

interface BatchSlotDraft {
  uid: string;
  slotName: string;
  parts: BatchSlotPartDraft[];
}

function makeInitialSlots(constructs: Construct[]): BatchSlotDraft[] {
  // Slot 1: Promoters (2 Anderson promoters)
  const slot1Parts: BatchSlotPartDraft[] = [
    {
      uid: "p-j23100",
      label: PRESET_PARTS[0].label,
      sourceType: "custom",
      customSequence: PRESET_PARTS[0].sequence,
    },
    {
      uid: "p-j23106",
      label: PRESET_PARTS[1].label,
      sourceType: "custom",
      customSequence: PRESET_PARTS[1].sequence,
    },
    {
      uid: "p-j23119",
      label: PRESET_PARTS[2].label,
      sourceType: "custom",
      customSequence: PRESET_PARTS[2].sequence,
    },
  ];

  // Slot 2: Genes / Reporters from vault (or fallback synthetic CDSs)
  const slot2Parts: BatchSlotPartDraft[] = [];
  for (const c of constructs) {
    for (const f of c.features) {
      if (f.type === "reporter" || f.type === "CDS" || f.type === "resistance") {
        const span = getFeatureSpan(f, c.sequence.length);
        if (span.length >= 150 && slot2Parts.length < 3) {
          slot2Parts.push({
            uid: `feat-${c.id}-${f.id}`,
            label: f.name,
            sourceType: "construct",
            constructId: c.id,
            featureId: f.id,
          });
        }
      }
    }
  }
  if (slot2Parts.length < 2) {
    slot2Parts.push(
      {
        uid: "gene-fallback-1",
        label: "Reporter_A",
        sourceType: "custom",
        customSequence:
          "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACGGCGACGTAAACGGCCACAAGTTCAGCGTGTCCGGCGAGGGCGAGGGCGATGCCACCTACGGCAAGCTGACCCTGAAGTTCATCTGCACCACCGGCAAGCTGCCCGTGCCCTGGCCCACCCTCGTGACCACCCTGACCTACGGCGTGCAGTGCTTCAGCCGCTACCCCGACCACATGAAGCAGCACGACTTCTTCAAGTCCGCCATGCCCGAAGGCTACGTCCAGGAGCGCACCATCTTCTTCAAGGACGACGGCAACTACAAGACCCGCGCCGAGGTGAAGTTCGAGGGCGACACCCTGGTGAACCGCATCGAGCTGAAGGGCATCGACTTCAAGGAGGACGGCAACATCCTGGGGCACAAGCTGGAGTACAACTACAACAGCCACAACGTCTATATCATGGCCGACAAGCAGAAGAACGGCATCAAGGTGAACTTCAAGATCCGCCACAACATCGAGGACGGCAGCGTGCAGCTCGCCGACCACTACCAGCAGAACACCCCCATCGGCGACGGCCCCGTGCTGCTGCCCGACAACCACTACCTGAGCACCCAGTCCGCCCTGAGCAAAGACCCCAACGAGAAGCGCGATCACATGGTCCTGCTGGAGTTCGTGACCGCCGCCGGGATCACTCTCGGCATGGACGAGCTGTACAAGTAA",
      },
      {
        uid: "gene-fallback-2",
        label: "Reporter_B",
        sourceType: "custom",
        customSequence:
          "ATGGTGAGCAAGGGCGAGGAGGATAACATGGCCATCATCAAGGAGTTCATGCGCTTCAAGGTGCACATGGAGGGCTCCGTGAACGGCCACGAGTTCGAGATCGAGGGCGAGGGCGAGGGCCGCCCCTACGAGGGCACCCAGACCGCCAAGCTGAAGGTGACCAAGGGTGGCCCCCTGCCCTTCGCCTGGGACATCCTGTCCCCTCAGTTCATGTACGGCTCCAAGGCCTACGTGAAGCACCCCGCCGACATCCCCGACTACTTGAAGCTGTCCTTCCCCGAGGGCTTCAAGTGGGAGCGCGTGATGAACTTCGAGGACGGCGGCGTGGTGACCGTGACCCAGGACTCCTCCCTGCAGGACGGCGAGTTCATCTACAAGGTGAAGCTGCGCGGCACCAACTTCCCCTCCGACGGCCCCGTAATGCAGAAGAAGACCATGGGCTGGGAGGCCTCCTCCGAGCGGATGTACCCCGAGGACGGCGCCCTGAAGGGCGAGATCAAGCAGAGGCTGAAGCTGAAGGACGGCGGCCACTACGACGCTGAGGTCAAGACCACCTACAAGGCCAAGAAGCCCGTGCAGCTGCCCGGCGCCTACAACGTCAACATCAAGTTGGACATCACCTCCCACAACGAGGACTACACCATCGTGGAACAGTACGAACGCGCCGAGGGCCGCCACTCCACCGGCGGCATGGACGAGCTGTACAAGTAA",
      },
    );
  }

  // Slot 3: Tags / Terminators (2 options -> 3 × 2 × 2 = 12 constructs out of the box!)
  const slot3Parts: BatchSlotPartDraft[] = [
    {
      uid: "tag-his",
      label: PRESET_PARTS[4].label,
      sourceType: "custom",
      customSequence: PRESET_PARTS[4].sequence,
    },
    {
      uid: "tag-flag",
      label: PRESET_PARTS[5].label,
      sourceType: "custom",
      customSequence: PRESET_PARTS[5].sequence,
    },
  ];

  return [
    { uid: "slot-1", slotName: "Promoters", parts: slot1Parts },
    { uid: "slot-2", slotName: "Genes", parts: slot2Parts },
    { uid: "slot-3", slotName: "Tags", parts: slot3Parts },
  ];
}

export const BatchCombinatorialWizard: React.FC<WizardPanelProps> = ({
  constructs,
  activeConstruct,
  theme,
  onClose,
  onConstructCreated,
  onBatchCreated,
  onCopyCli,
}) => {
  const t = getWizardTheme(theme);

  const defaultBackbone = activeConstruct ?? constructs[0];
  const [method, setMethod] = useState<"golden_gate" | "gibson">("golden_gate");
  const [ggEnzyme, setGgEnzyme] = useState<GoldenGateEnzyme>("BsaI");
  const [overlapLength, setOverlapLength] = useState<number>(24);
  const [backboneId, setBackboneId] = useState<string>(defaultBackbone?.id ?? "");
  const [namePrefix, setNamePrefix] = useState<string>(
    defaultBackbone?.name ?? "Lib",
  );
  const [slots, setSlots] = useState<BatchSlotDraft[]>(() =>
    makeInitialSlots(constructs),
  );
  const [activePlate, setActivePlate] = useState<number>(1);
  const [selectedWell, setSelectedWell] = useState<string | null>(null);
  const [addingToSlotUid, setAddingToSlotUid] = useState<string | null>(null);
  const [newPartSource, setNewPartSource] = useState<"vault" | "custom">("vault");
  const [newPartConstructId, setNewPartConstructId] = useState<string>(
    constructs[0]?.id ?? "",
  );
  const [newPartFeatureId, setNewPartFeatureId] = useState<string>("");
  const [newPartLabel, setNewPartLabel] = useState<string>("");
  const [newPartSeq, setNewPartSeq] = useState<string>("");

  const backboneConstruct = useMemo(() => {
    const found = constructs.find((c) => c.id === backboneId) ?? constructs[0];
    if (found) return found;
    return createCustomDnaConstruct(
      "batch-bb-fallback",
      "Backbone",
      "ATGCGATCGATCGATCGATCGGCTAGCTAGCTAGCTAGCGATCGTACGTACGTACGATCGATCGATCG",
    );
  }, [constructs, backboneId]);

  const totalCombinationsPlanned = useMemo(
    () => slots.reduce((acc, s) => acc * Math.max(0, s.parts.length), 1),
    [slots],
  );

  // Convert draft slots -> CloningPart BatchSlot[]
  const resolvedSlots = useMemo<BatchSlot[]>(() => {
    return slots.map((slot) => {
      const resolvedParts: CloningPart[] = [];
      for (const p of slot.parts) {
        if (p.sourceType === "custom" && p.customSequence) {
          const clean = cleanDnaInput(p.customSequence);
          if (clean.length >= 15) {
            resolvedParts.push({
              construct: createCustomDnaConstruct(`batch-part-${p.uid}`, p.label, clean),
              label: p.label,
            });
          }
        } else if (p.sourceType === "construct" && p.constructId) {
          const c = constructs.find((item) => item.id === p.constructId);
          if (c) {
            if (p.featureId) {
              const feat = c.features.find((f) => f.id === p.featureId);
              if (feat && feat.segments.length > 0) {
                const span = getFeatureSpan(feat, c.sequence.length);
                resolvedParts.push({
                  construct: c,
                  start: span.start,
                  end: span.end,
                  label: p.label || feat.name,
                });
                continue;
              }
            }
            resolvedParts.push({ construct: c, label: p.label || c.name });
          }
        }
      }
      return { slotName: slot.slotName, parts: resolvedParts };
    });
  }, [slots, constructs]);

  // Run live batch combinatorial simulation (guarded at <= 192 combinations for smooth interactive perf)
  const simulation = useMemo<{
    result: BatchAssemblyResult | null;
    error: string | null;
  }>(() => {
    if (resolvedSlots.length < 2) {
      return { result: null, error: "Define at least 2 assembly slots for combinatorial cloning." };
    }
    for (const s of resolvedSlots) {
      if (s.parts.length === 0) {
        return {
          result: null,
          error: `Slot "${s.slotName}" has no valid parts. Add at least 1 part.`,
        };
      }
    }
    if (totalCombinationsPlanned > 192) {
      return {
        result: null,
        error: `Combinatorial matrix has ${totalCombinationsPlanned} constructs (live browser preview limit: 192). Use the CLI command below for massive libraries or reduce parts per slot.`,
      };
    }

    try {
      const res = runCombinatorialBatch({
        method,
        backbone: { construct: backboneConstruct, label: backboneConstruct.name },
        slots: resolvedSlots,
        goldenGateEnzyme: method === "golden_gate" ? ggEnzyme : undefined,
        overlapLength: method === "gibson" ? overlapLength : undefined,
        namePrefix: namePrefix.trim() || backboneConstruct.name,
      });
      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    resolvedSlots,
    totalCombinationsPlanned,
    method,
    backboneConstruct,
    ggEnzyme,
    overlapLength,
    namePrefix,
  ]);

  const naivePrimerCount = useMemo(() => {
    if (!simulation.result) return 0;
    return simulation.result.totalCombinations * (resolvedSlots.length + 1) * 2;
  }, [simulation.result, resolvedSlots.length]);

  const dedupedCount = simulation.result?.deduplicatedPrimers.length ?? 0;
  const savedPct =
    naivePrimerCount > 0
      ? Math.max(0, Math.round(((naivePrimerCount - dedupedCount) / naivePrimerCount) * 100))
      : 0;

  // Map 96-well plate entries for current plate
  const totalPlates = Math.max(1, Math.ceil(dedupedCount / 96));
  const clampedPlate = Math.min(activePlate, totalPlates);

  const wellMap = useMemo(() => {
    const map = new Map<string, PrimerOrderEntry>();
    if (!simulation.result) return map;
    for (const entry of simulation.result.deduplicatedPrimers) {
      if ((entry.plateNumber ?? 1) === clampedPlate && entry.wellPosition) {
        map.set(entry.wellPosition, entry);
      }
    }
    return map;
  }, [simulation.result, clampedPlate]);

  const activeWellEntry = useMemo(() => {
    if (selectedWell && wellMap.has(selectedWell)) return wellMap.get(selectedWell)!;
    return simulation.result?.deduplicatedPrimers[0] ?? null;
  }, [selectedWell, wellMap, simulation.result]);

  const addSlot = () => {
    if (slots.length >= 4) return;
    const preset = PRESET_PARTS[6];
    setSlots((prev) => [
      ...prev,
      {
        uid: `slot-${Date.now()}`,
        slotName: `Slot_${prev.length + 1}`,
        parts: [
          {
            uid: `p-${Date.now()}`,
            label: preset.label,
            sourceType: "custom",
            customSequence: preset.sequence,
          },
        ],
      },
    ]);
  };

  const removeSlot = (uid: string) => {
    if (slots.length <= 2) return;
    setSlots((prev) => prev.filter((s) => s.uid !== uid));
  };

  const renameSlot = (uid: string, name: string) => {
    setSlots((prev) =>
      prev.map((s) => (s.uid === uid ? { ...s, slotName: name } : s)),
    );
  };

  const removePartFromSlot = (slotUid: string, partUid: string) => {
    setSlots((prev) =>
      prev.map((s) =>
        s.uid === slotUid
          ? { ...s, parts: s.parts.filter((p) => p.uid !== partUid) }
          : s,
      ),
    );
  };

  const addPresetToSlot = (
    slotUid: string,
    preset: (typeof PRESET_PARTS)[number],
  ) => {
    setSlots((prev) =>
      prev.map((s) =>
        s.uid === slotUid
          ? {
              ...s,
              parts: [
                ...s.parts,
                {
                  uid: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                  label: preset.label,
                  sourceType: "custom",
                  customSequence: preset.sequence,
                },
              ],
            }
          : s,
      ),
    );
  };

  const commitAddPart = (slotUid: string) => {
    if (newPartSource === "custom") {
      const clean = cleanDnaInput(newPartSeq);
      if (clean.length < 15) return;
      const label = newPartLabel.trim() || `Part_${Date.now().toString().slice(-3)}`;
      setSlots((prev) =>
        prev.map((s) =>
          s.uid === slotUid
            ? {
                ...s,
                parts: [
                  ...s.parts,
                  {
                    uid: `cust-${Date.now()}`,
                    label,
                    sourceType: "custom",
                    customSequence: clean,
                  },
                ],
              }
            : s,
        ),
      );
    } else {
      const c = constructs.find((item) => item.id === newPartConstructId);
      if (!c) return;
      const feat = c.features.find((f) => f.id === newPartFeatureId);
      const label = newPartLabel.trim() || feat?.name || c.name;
      setSlots((prev) =>
        prev.map((s) =>
          s.uid === slotUid
            ? {
                ...s,
                parts: [
                  ...s.parts,
                  {
                    uid: `vault-${Date.now()}`,
                    label,
                    sourceType: "construct",
                    constructId: c.id,
                    featureId: feat?.id,
                  },
                ],
              }
            : s,
        ),
      );
    }
    setAddingToSlotUid(null);
    setNewPartLabel("");
    setNewPartSeq("");
  };

  const cliCommand = useMemo(() => {
    const bbSlug = safeFileSlug(backboneConstruct.name);
    const slotFlags = slots
      .map(
        (s) =>
          `--slot "${safeFileSlug(s.slotName)}=${s.parts.map((p) => safeFileSlug(p.label)).join(",")}"`,
      )
      .join(" ");
    const methodFlag =
      method === "golden_gate"
        ? `--method golden_gate --enzyme ${ggEnzyme}`
        : `--method gibson --overlap ${overlapLength}`;
    return `crackgene clone batch ${methodFlag} --backbone ${bbSlug}.cgene ${slotFlags} --plate-csv ${safeFileSlug(namePrefix || "library")}_96well.csv --sync`;
  }, [backboneConstruct.name, slots, method, ggEnzyme, overlapLength, namePrefix]);

  const handleDownloadPlateCsv = () => {
    if (!simulation.result) return;
    triggerTextDownload(
      `${safeFileSlug(namePrefix || "batch_library")}_idt_96well_plate.csv`,
      simulation.result.plateMapCsv,
      "text/csv;charset=utf-8",
    );
  };

  const handleGenerateAll = () => {
    if (!simulation.result) return;
    const dedupedAsPrimers: Primer[] = simulation.result.deduplicatedPrimers.map(
      (entry, idx) => ({
        id: `batch-primer-${idx + 1}`,
        name: entry.name,
        sequence: entry.sequence,
        start: 0,
        end: entry.length,
        strand: 1,
        tm: entry.tm,
        gcPercent: entry.gcPercent,
        notes: `${entry.wellPosition ? `[${entry.wellPosition}] ` : ""}${entry.notes ?? ""}`,
      }),
    );

    if (onBatchCreated) {
      onBatchCreated(simulation.result.constructs, dedupedAsPrimers);
    } else {
      simulation.result.constructs.forEach((c) => onConstructCreated(c, c.primers));
    }
    onClose();
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
        {/* Top Row: Assembly Method, Backbone & KPI Savings Strip */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <div className={`xl:col-span-7 rounded-xl border ${t.surface} p-4 space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-indigo-400" />
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  Combinatorial Library Setup
                </h3>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setMethod("golden_gate")}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium cursor-pointer ${
                    method === "golden_gate" ? t.pillActive : t.pillIdle
                  }`}
                >
                  Golden Gate
                </button>
                <button
                  type="button"
                  onClick={() => setMethod("gibson")}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium cursor-pointer ${
                    method === "gibson" ? t.pillActive : t.pillIdle
                  }`}
                >
                  Gibson / HiFi
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                  Destination Backbone
                </label>
                <select
                  value={backboneConstruct.id}
                  onChange={(e) => setBackboneId(e.target.value)}
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                >
                  {constructs.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.sequence.length.toLocaleString()} bp)
                    </option>
                  ))}
                </select>
              </div>

              {method === "golden_gate" ? (
                <div className="space-y-1">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Type IIS Enzyme
                  </label>
                  <select
                    value={ggEnzyme}
                    onChange={(e) => setGgEnzyme(e.target.value as GoldenGateEnzyme)}
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                  >
                    {BATCH_GG_ENZYMES.map((e) => (
                      <option key={e} value={e}>
                        {e}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="flex justify-between">
                    <label className={`text-[11px] font-medium ${t.textMuted}`}>
                      Overlap Length
                    </label>
                    <span className="font-mono text-xs text-indigo-400">
                      {overlapLength} bp
                    </span>
                  </div>
                  <input
                    type="range"
                    min={15}
                    max={40}
                    value={overlapLength}
                    onChange={(e) => setOverlapLength(Number(e.target.value))}
                    className="w-full accent-indigo-500 cursor-pointer"
                  />
                </div>
              )}

              <div className="space-y-1">
                <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                  Library Name Prefix
                </label>
                <input
                  type="text"
                  value={namePrefix}
                  onChange={(e) => setNamePrefix(e.target.value)}
                  placeholder="pLib"
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
                />
              </div>
            </div>
          </div>

          {/* KPI Savings Summary */}
          <div className={`xl:col-span-5 rounded-xl border ${t.surface} p-4 grid grid-cols-3 gap-2.5 items-center`}>
            <div className={`rounded-lg border ${t.surfaceSubtle} p-2.5`}>
              <div className={`text-[10px] uppercase tracking-wider ${t.textMuted}`}>
                Library Size
              </div>
              <div className={`font-mono tabular-nums text-lg font-bold ${t.textPrimary}`}>
                {simulation.result?.totalCombinations ?? totalCombinationsPlanned}
              </div>
              <div className={`text-[10px] font-mono ${t.textMuted}`}>
                {slots.map((s) => s.parts.length).join(" × ")} constructs
              </div>
            </div>

            <div className={`rounded-lg border ${t.surfaceSubtle} p-2.5`}>
              <div className={`text-[10px] uppercase tracking-wider ${t.textMuted}`}>
                Primer Savings
              </div>
              <div className="font-mono tabular-nums text-base font-bold text-emerald-400">
                {simulation.result ? `${naivePrimerCount} → ${dedupedCount}` : "—"}
              </div>
              <div className="text-[10px] font-mono text-emerald-400/90">
                {simulation.result ? `${savedPct}% de-duplicated` : "Waiting..."}
              </div>
            </div>

            <div className={`rounded-lg border ${t.surfaceSubtle} p-2.5`}>
              <div className={`text-[10px] uppercase tracking-wider ${t.textMuted}`}>
                {method === "golden_gate" ? "Mean Fidelity" : "96-Well Plates"}
              </div>
              <div className={`font-mono tabular-nums text-lg font-bold ${t.textPrimary}`}>
                {method === "golden_gate" && simulation.result?.meanFidelity !== undefined
                  ? `${(simulation.result.meanFidelity * 100).toFixed(1)}%`
                  : `${totalPlates}`}
              </div>
              <div className={`text-[10px] font-mono ${t.textMuted}`}>
                {method === "golden_gate" ? `Potapov (${ggEnzyme})` : `${dedupedCount} wells`}
              </div>
            </div>
          </div>
        </div>

        {/* Assembly Slots (2-4 Slots) */}
        <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
          <div className="flex items-center justify-between">
            <div>
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Combinatorial Assembly Slots ({slots.length}/4)
              </h3>
              <p className={`text-[11px] ${t.textMuted}`}>
                Cartesian product: Backbone × {slots.map((s) => s.slotName).join(" × ")}
              </p>
            </div>
            <button
              type="button"
              onClick={addSlot}
              disabled={slots.length >= 4}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-40 ${t.buttonSecondary}`}
            >
              <Plus className="w-3.5 h-3.5" />
              Add Slot
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {slots.map((slot, sIdx) => (
              <div
                key={slot.uid}
                className={`rounded-xl border ${t.surfaceElevated} p-3 flex flex-col gap-2.5`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 flex-1 min-w-0">
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        t.isDark
                          ? "bg-indigo-500/20 text-indigo-300"
                          : "bg-indigo-100 text-indigo-700"
                      }`}
                    >
                      S{sIdx + 1}
                    </span>
                    <input
                      type="text"
                      value={slot.slotName}
                      onChange={(e) => renameSlot(slot.uid, e.target.value)}
                      className={`w-full bg-transparent text-xs font-semibold outline-none border-b border-transparent focus:border-indigo-400 ${t.textPrimary}`}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => removeSlot(slot.uid)}
                    disabled={slots.length <= 2}
                    className={`p-1 rounded cursor-pointer disabled:opacity-30 hover:text-rose-400 ${t.buttonGhost}`}
                    title="Remove slot"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Part Pills */}
                <div className="flex flex-wrap gap-1.5 min-h-[44px] content-start">
                  {slot.parts.map((part) => (
                    <span
                      key={part.uid}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium ${
                        t.isDark
                          ? "bg-white/[0.05] border-white/12 text-slate-200"
                          : "bg-slate-100 border-slate-200 text-slate-800"
                      }`}
                    >
                      <span className="truncate max-w-[130px]">{part.label}</span>
                      <button
                        type="button"
                        onClick={() => removePartFromSlot(slot.uid, part.uid)}
                        className="opacity-60 hover:opacity-100 hover:text-rose-400 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>

                {/* Add Part Popover / Quick Presets */}
                {addingToSlotUid === slot.uid ? (
                  <div className={`rounded-lg border p-2.5 space-y-2 ${t.surfaceSubtle}`}>
                    <div className="flex items-center justify-between text-[10px]">
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => setNewPartSource("vault")}
                          className={`px-2 py-0.5 rounded border cursor-pointer ${
                            newPartSource === "vault" ? t.pillActive : t.pillIdle
                          }`}
                        >
                          Vault
                        </button>
                        <button
                          type="button"
                          onClick={() => setNewPartSource("custom")}
                          className={`px-2 py-0.5 rounded border cursor-pointer ${
                            newPartSource === "custom" ? t.pillActive : t.pillIdle
                          }`}
                        >
                          Custom DNA
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setAddingToSlotUid(null)}
                        className={`cursor-pointer ${t.textMuted}`}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {newPartSource === "vault" ? (
                      <>
                        <select
                          value={newPartConstructId}
                          onChange={(e) => {
                            setNewPartConstructId(e.target.value);
                            setNewPartFeatureId("");
                          }}
                          className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${t.select}`}
                        >
                          {constructs.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                        <select
                          value={newPartFeatureId}
                          onChange={(e) => setNewPartFeatureId(e.target.value)}
                          className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${t.select}`}
                        >
                          <option value="">Entire construct</option>
                          {(
                            constructs.find((c) => c.id === newPartConstructId)
                              ?.features ?? []
                          ).map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name} ({f.type})
                            </option>
                          ))}
                        </select>
                      </>
                    ) : (
                      <>
                        <input
                          type="text"
                          value={newPartLabel}
                          onChange={(e) => setNewPartLabel(e.target.value)}
                          placeholder="Part label"
                          className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${t.input}`}
                        />
                        <textarea
                          rows={2}
                          value={newPartSeq}
                          onChange={(e) => setNewPartSeq(e.target.value)}
                          placeholder="5'->3' DNA (>= 15 bp)"
                          className={`w-full rounded border px-2 py-1 font-mono text-[10px] outline-none ${t.input}`}
                        />
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => commitAddPart(slot.uid)}
                      className="w-full rounded-md bg-indigo-600 hover:bg-indigo-500 py-1 text-[11px] font-semibold text-white cursor-pointer"
                    >
                      Add to {slot.slotName}
                    </button>
                  </div>
                ) : (
                  <div className="mt-auto space-y-1.5 pt-1 border-t border-white/8">
                    <button
                      type="button"
                      onClick={() => setAddingToSlotUid(slot.uid)}
                      className={`w-full inline-flex items-center justify-center gap-1 rounded-md border py-1 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
                    >
                      <Plus className="w-3 h-3" />
                      Add Part
                    </button>
                    <div className="flex flex-wrap gap-1">
                      {PRESET_PARTS.slice(0, 4).map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => addPresetToSlot(slot.uid, preset)}
                          className={`rounded px-1.5 py-0.5 text-[9px] font-mono cursor-pointer transition-colors ${
                            t.isDark
                              ? "bg-white/[0.04] hover:bg-indigo-500/20 text-slate-400 hover:text-indigo-200"
                              : "bg-slate-100 hover:bg-indigo-50 text-slate-500 hover:text-indigo-700"
                          }`}
                          title={`Quick-add ${preset.label}`}
                        >
                          +{preset.label.split("_")[0]}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Errors / Warnings */}
        <ErrorBanner error={simulation.error} theme={theme} />
        {simulation.result && (
          <WarningsBanner warnings={simulation.result.warnings.slice(0, 6)} theme={theme} />
        )}

        {/* 96-Well IDT Plate Grid Preview (A1..H12) */}
        {simulation.result && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className={`xl:col-span-8 rounded-xl border ${t.surface} p-4 space-y-3`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Grid className="w-4 h-4 text-teal-400" />
                  <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                    96-Well Primer Order Plate Preview (A1–H12)
                  </h3>
                </div>
                <div className="flex items-center gap-2">
                  {totalPlates > 1 && (
                    <div className="flex items-center gap-1">
                      {Array.from({ length: totalPlates }, (_, i) => i + 1).map((pNum) => (
                        <button
                          key={pNum}
                          type="button"
                          onClick={() => setActivePlate(pNum)}
                          className={`rounded px-2 py-0.5 font-mono text-[10px] border cursor-pointer ${
                            clampedPlate === pNum ? t.pillActive : t.pillIdle
                          }`}
                        >
                          Plate {pNum}
                        </button>
                      ))}
                    </div>
                  )}
                  <span className={`font-mono text-[11px] ${t.textMuted}`}>
                    {wellMap.size} / 96 wells filled
                  </span>
                </div>
              </div>

              {/* 8 x 12 Well Plate Grid */}
              <div className="overflow-x-auto">
                <div
                  className="inline-grid gap-1.5 min-w-[520px] w-full"
                  style={{ gridTemplateColumns: "22px repeat(12, minmax(32px, 1fr))" }}
                >
                  <div />
                  {PLATE_COLS.map((col) => (
                    <div
                      key={`col-${col}`}
                      className={`text-center font-mono text-[10px] font-semibold ${t.textMuted}`}
                    >
                      {col}
                    </div>
                  ))}

                  {PLATE_ROWS.map((row) => (
                    <React.Fragment key={`row-${row}`}>
                      <div
                        className={`flex items-center justify-center font-mono text-[10px] font-semibold ${t.textMuted}`}
                      >
                        {row}
                      </div>
                      {PLATE_COLS.map((col) => {
                        const coord = `${row}${col}`;
                        const entry = wellMap.get(coord);
                        const isSelected = activeWellEntry?.wellPosition === coord;
                        const isFwd = entry ? /_F$|Fwd/i.test(entry.name) : false;

                        return (
                          <button
                            key={coord}
                            type="button"
                            onClick={() => entry && setSelectedWell(coord)}
                            onMouseEnter={() => entry && setSelectedWell(coord)}
                            disabled={!entry}
                            title={entry ? `${coord}: ${entry.name} (${entry.length} nt)` : `${coord}: empty`}
                            className={`h-7 rounded-full font-mono text-[9px] font-semibold transition-all flex items-center justify-center ${
                              entry
                                ? isSelected
                                  ? "bg-indigo-500 text-white ring-2 ring-indigo-300 scale-105 cursor-pointer"
                                  : isFwd
                                    ? t.isDark
                                      ? "bg-teal-500/35 border border-teal-400/50 text-teal-100 hover:bg-teal-500/50 cursor-pointer"
                                      : "bg-teal-100 border border-teal-300 text-teal-900 hover:bg-teal-200 cursor-pointer"
                                    : t.isDark
                                      ? "bg-indigo-500/30 border border-indigo-400/45 text-indigo-100 hover:bg-indigo-500/45 cursor-pointer"
                                      : "bg-indigo-100 border border-indigo-300 text-indigo-900 hover:bg-indigo-200 cursor-pointer"
                                : t.isDark
                                  ? "bg-white/[0.03] border border-white/8 text-slate-600 cursor-default"
                                  : "bg-slate-100/70 border border-slate-200 text-slate-300 cursor-default"
                            }`}
                          >
                            {entry ? coord : "·"}
                          </button>
                        );
                      })}
                    </React.Fragment>
                  ))}
                </div>
              </div>
            </div>

            {/* Right: Selected Well Inspector & Generated Construct List */}
            <div className={`xl:col-span-4 rounded-xl border ${t.surface} p-4 flex flex-col gap-3`}>
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Well Inspector
              </h3>

              {activeWellEntry ? (
                <div className={`rounded-lg border ${t.surfaceElevated} p-3 space-y-2`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-md bg-indigo-600 px-2 py-0.5 font-mono text-xs font-bold text-white">
                      {activeWellEntry.wellPosition ?? "A1"}
                    </span>
                    <span className={`font-mono text-[11px] ${t.textMuted}`}>
                      {activeWellEntry.length} nt · {activeWellEntry.scale} ·{" "}
                      {activeWellEntry.purification}
                    </span>
                  </div>
                  <div className={`text-xs font-semibold break-all ${t.textPrimary}`}>
                    {activeWellEntry.name}
                  </div>
                  <div
                    className={`rounded px-2 py-1.5 font-mono text-[10px] break-all select-all ${
                      t.isDark
                        ? "bg-[#0B0D12] text-cyan-300"
                        : "bg-slate-100 text-cyan-800"
                    }`}
                  >
                    5&apos;-{activeWellEntry.sequence}-3&apos;
                  </div>
                  {activeWellEntry.notes && (
                    <div className={`text-[11px] ${t.textSecondary}`}>
                      {activeWellEntry.notes}
                    </div>
                  )}
                </div>
              ) : (
                <div className={`text-xs ${t.textMuted}`}>
                  Hover or click a filled well to inspect oligo details.
                </div>
              )}

              {/* Library Preview List */}
              <div className="space-y-1.5 flex-1 min-h-0">
                <div className={`text-[11px] font-medium ${t.textMuted}`}>
                  Assembled Constructs ({simulation.result.constructs.length})
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                  {simulation.result.constructs.map((c, idx) => (
                    <div
                      key={c.id}
                      className={`rounded-md border px-2.5 py-1 flex items-center justify-between text-[11px] ${t.surfaceSubtle}`}
                    >
                      <span className={`truncate font-medium ${t.textPrimary}`}>
                        {idx + 1}. {c.name}
                      </span>
                      <span className={`font-mono tabular-nums text-[10px] shrink-0 ml-2 ${t.textMuted}`}>
                        {c.sequence.length.toLocaleString()} bp
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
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
            <button
              type="button"
              onClick={handleDownloadPlateCsv}
              disabled={!simulation.result}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${t.buttonSecondary}`}
            >
              <Download className="w-3.5 h-3.5" />
              Download 96-Well IDT Plate CSV
            </button>
            <button
              type="button"
              onClick={handleGenerateAll}
              disabled={!simulation.result}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Generate All {simulation.result?.totalCombinations ?? 0} Constructs into Vault
            </button>
          </>
        }
      />
    </div>
  );
};
