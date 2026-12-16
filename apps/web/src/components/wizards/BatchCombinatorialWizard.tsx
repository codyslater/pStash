import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  calculateTm,
  gcContent,
  runCombinatorialBatch,
  type BatchAssemblyResult,
  type BatchSlot,
  type CloningPart,
  type Construct,
  type GoldenGateEnzyme,
  type PolymeraseId,
  type Primer,
  type PrimerOrderEntry,
} from "@pstash/bio-core";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Grid,
  Layers,
  Pin,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { MetricHelpPopover, SCIENTIFIC_HELP } from "../panels/MetricHelpPopover";
import { copyToClipboard } from "../panels/panelTheme";
import type { WizardPanelProps } from "./types";
import {
  CliFooterBar,
  ErrorBanner,
  NonDnaExcludedNote,
  WarningsBanner,
  cleanDnaInput,
  createCustomDnaConstruct,
  filterDnaConstructs,
  formatCliPartSpec,
  getFeatureSpan,
  getWizardTheme,
  isDnaConstruct,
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

function getOrderedPresetsForSlot(slotName: string): typeof PRESET_PARTS {
  const lower = slotName.toLowerCase();
  const preferred: "promoter" | "tag" | "terminator" | null =
    /tag|link|flag|his|fusion/.test(lower)
      ? "tag"
      : /term|stop|poly/.test(lower)
        ? "terminator"
        : /prom|reg|rbs/.test(lower)
          ? "promoter"
          : null;

  if (!preferred) return PRESET_PARTS;
  return [
    ...PRESET_PARTS.filter((p) => p.category === preferred),
    ...PRESET_PARTS.filter((p) => p.category !== preferred),
  ];
}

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

function makeInitialSlots(dnaConstructs: Construct[]): BatchSlotDraft[] {
  // Slot 1: Promoters (3 Anderson promoters)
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

  // Slot 2: Genes / Reporters from DNA vault (or fallback synthetic CDSs)
  const slot2Parts: BatchSlotPartDraft[] = [];
  for (const c of dnaConstructs) {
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
  defaultPolymerase = "q5",
  theme,
  onClose,
  onConstructCreated,
  onBatchCreated,
  onCopyCli,
}) => {
  const t = getWizardTheme(theme);
  const polymerase: PolymeraseId = defaultPolymerase ?? "q5";

  const { dnaConstructs, excludedCount } = useMemo(
    () => filterDnaConstructs(constructs),
    [constructs],
  );
  const activeDnaConstruct = useMemo(
    () => (activeConstruct && isDnaConstruct(activeConstruct) ? activeConstruct : null),
    [activeConstruct],
  );

  const defaultBackbone = activeDnaConstruct ?? dnaConstructs[0];
  const [method, setMethod] = useState<"golden_gate" | "gibson">("golden_gate");
  const [ggEnzyme, setGgEnzyme] = useState<GoldenGateEnzyme>("BsaI");
  const [overlapLength, setOverlapLength] = useState<number>(24);
  const [backboneId, setBackboneId] = useState<string>(defaultBackbone?.id ?? "");
  const [namePrefix, setNamePrefix] = useState<string>(
    defaultBackbone?.name ?? "Lib",
  );
  const [slots, setSlots] = useState<BatchSlotDraft[]>(() =>
    makeInitialSlots(dnaConstructs),
  );
  const [activePlate, setActivePlate] = useState<number>(1);
  // Separate pinnedWell (click) from hoveredWell (hover/focus) so hovering never clobbers the clicked well
  const [pinnedWell, setPinnedWell] = useState<string | null>(null);
  const [hoveredWell, setHoveredWell] = useState<string | null>(null);
  const [copiedWellSeq, setCopiedWellSeq] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const [addingToSlotUid, setAddingToSlotUid] = useState<string | null>(null);
  const [newPartSource, setNewPartSource] = useState<"vault" | "custom">(
    dnaConstructs.length > 0 ? "vault" : "custom",
  );
  const [newPartConstructId, setNewPartConstructId] = useState<string>(
    dnaConstructs[0]?.id ?? "",
  );
  const [newPartFeatureId, setNewPartFeatureId] = useState<string>("");
  const [newPartLabel, setNewPartLabel] = useState<string>("");
  const [newPartSeq, setNewPartSeq] = useState<string>("");
  const [newPartError, setNewPartError] = useState<string | null>(null);
  const [showAllWarnings, setShowAllWarnings] = useState(false);

  // Cleanup clipboard feedback timer on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Sync backboneId & newPartConstructId whenever dnaConstructs changes
  useEffect(() => {
    if (dnaConstructs.length === 0) {
      setBackboneId("");
      setNewPartConstructId("");
      setNewPartFeatureId("");
      setNewPartSource("custom");
      return;
    }
    if (!dnaConstructs.some((c) => c.id === backboneId)) {
      setBackboneId(dnaConstructs[0].id);
    }
    if (!dnaConstructs.some((c) => c.id === newPartConstructId)) {
      setNewPartConstructId(dnaConstructs[0].id);
      setNewPartFeatureId("");
    }
  }, [dnaConstructs, backboneId, newPartConstructId]);

  const backboneConstruct = useMemo(() => {
    const found = dnaConstructs.find((c) => c.id === backboneId) ?? dnaConstructs[0];
    if (found) return found;
    return createCustomDnaConstruct(
      "batch-bb-fallback",
      "Backbone",
      "ATGCGATCGATCGATCGATCGGCTAGCTAGCTAGCTAGCGATCGTACGTACGTACGATCGATCGATCG",
    );
  }, [dnaConstructs, backboneId]);

  const totalCombinationsPlanned = useMemo(
    () => slots.reduce((acc, s) => acc * Math.max(0, s.parts.length), 1),
    [slots],
  );

  // Convert draft slots -> CloningPart BatchSlot[] (DNA-only constructs)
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
          const c = dnaConstructs.find((item) => item.id === p.constructId);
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
  }, [slots, dnaConstructs]);

  // Run live batch combinatorial simulation (guarded at <= 192 combinations for smooth interactive perf)
  const simulation = useMemo<{
    result: BatchAssemblyResult | null;
    error: string | null;
  }>(() => {
    if (resolvedSlots.length < 2) {
      return {
        result: null,
        error: "Define at least 2 assembly slots for combinatorial cloning.",
      };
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
        thermo: { polymerase },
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
    polymerase,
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

  // Fallback to first well on current plate (not deduplicatedPrimers[0] from Plate 1!)
  const activeWellEntry = useMemo(() => {
    if (hoveredWell && wellMap.has(hoveredWell)) return wellMap.get(hoveredWell)!;
    if (pinnedWell && wellMap.has(pinnedWell)) return wellMap.get(pinnedWell)!;
    return Array.from(wellMap.values())[0] ?? null;
  }, [hoveredWell, pinnedWell, wellMap]);

  const isHoverPreview = Boolean(
    hoveredWell && wellMap.has(hoveredWell) && hoveredWell !== pinnedWell,
  );
  const isPinnedActive = Boolean(
    !isHoverPreview && pinnedWell && activeWellEntry?.wellPosition === pinnedWell,
  );

  // Compute full oligo Tm & GC% for the inspected well
  const inspectedWellMetrics = useMemo(() => {
    if (!activeWellEntry) return null;
    const seq = activeWellEntry.sequence;
    const tmVal =
      activeWellEntry.tm !== undefined
        ? activeWellEntry.tm
        : calculateTm(seq, { polymerase }).tm;
    const gcVal =
      activeWellEntry.gcPercent !== undefined
        ? activeWellEntry.gcPercent
        : gcContent(seq);
    return {
      tm: Number.isFinite(tmVal) ? tmVal : null,
      gc: Number.isFinite(gcVal) ? gcVal : null,
    };
  }, [activeWellEntry, polymerase]);

  const handleCopyWellSequence = () => {
    if (!activeWellEntry) return;
    void copyToClipboard(activeWellEntry.sequence);
    setCopiedWellSeq(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedWellSeq(false), 1600);
  };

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

  const openAddPart = (slotUid: string) => {
    setAddingToSlotUid(slotUid);
    setNewPartError(null);
    if (dnaConstructs.length === 0) {
      setNewPartSource("custom");
    } else if (!newPartConstructId) {
      setNewPartConstructId(dnaConstructs[0].id);
    }
  };

  const commitAddPart = (slotUid: string) => {
    if (newPartSource === "custom") {
      const clean = cleanDnaInput(newPartSeq);
      if (clean.length < 15) {
        setNewPartError(
          `Custom DNA must be at least 15 bp of valid A/C/G/T bases (currently ${clean.length} bp).`,
        );
        return;
      }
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
      const c = dnaConstructs.find((item) => item.id === newPartConstructId);
      if (!c) {
        setNewPartError("Select a valid DNA construct from the vault or switch to Custom DNA.");
        return;
      }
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
    setNewPartError(null);
    setAddingToSlotUid(null);
    setNewPartLabel("");
    setNewPartSeq("");
  };

  // Exact CLI command matching packages/cli/src/commands/clone.ts
  const cliCommand = useMemo(() => {
    const bbSpec = formatCliPartSpec({
      construct: backboneConstruct,
      label: backboneConstruct.name,
    });
    const slotFlags = resolvedSlots
      .map((s) => {
        const partsCsv = s.parts.map(formatCliPartSpec).join(",") || "part1.pstash.json";
        return `--slot "${safeFileSlug(s.slotName)}=${partsCsv}"`;
      })
      .join(" ");
    const methodDetail =
      method === "golden_gate"
        ? `-e ${ggEnzyme}`
        : `--overlap ${overlapLength}`;
    const prefix = safeFileSlug(namePrefix || backboneConstruct.name || "library");
    return `pstash clone batch ${bbSpec} --method ${method} ${slotFlags} ${methodDetail} --organism ecoli --prefix ${prefix} -o ./${prefix}_library --primers-csv ${prefix}_96well.csv`;
  }, [backboneConstruct, resolvedSlots, method, ggEnzyme, overlapLength, namePrefix]);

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
        strand: /(_R$|Rev|_rev\b)/i.test(entry.name) ? -1 : 1,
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

  const allWarnings = simulation.result?.warnings ?? [];
  const visibleWarnings = showAllWarnings ? allWarnings : allWarnings.slice(0, 6);
  const hiddenWarningCount = Math.max(0, allWarnings.length - 6);

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
        {/* Top Row: Assembly Method, Backbone & KPI Savings Strip */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <div className={`xl:col-span-7 rounded-xl border ${t.surface} p-4 space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers
                  className={`w-4 h-4 ${t.isDark ? "text-indigo-300" : "text-indigo-700"}`}
                />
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

            <NonDnaExcludedNote excludedCount={excludedCount} theme={theme} />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                  Destination Backbone
                </label>
                {dnaConstructs.length > 0 ? (
                  <select
                    aria-label="Destination backbone construct"
                    value={backboneConstruct.id}
                    onChange={(e) => setBackboneId(e.target.value)}
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                  >
                    {dnaConstructs.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.sequence.length.toLocaleString()} bp)
                      </option>
                    ))}
                  </select>
                ) : (
                  <div
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${t.surfaceSubtle} ${t.textMuted}`}
                  >
                    Fallback synthetic backbone ({backboneConstruct.sequence.length} bp)
                  </div>
                )}
              </div>

              {method === "golden_gate" ? (
                <div className="space-y-1">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Type IIS Enzyme
                  </label>
                  <select
                    aria-label="Type IIS Golden Gate enzyme"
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
                    <span
                      className={`font-mono text-xs font-medium ${
                        t.isDark ? "text-indigo-300" : "text-indigo-700"
                      }`}
                    >
                      {overlapLength} bp
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Gibson overlap length in base pairs"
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
                  aria-label="Library name prefix"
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
              <div className={`text-[11px] uppercase tracking-wider ${t.textMuted}`}>
                Library Size
              </div>
              <div className={`font-mono tabular-nums text-lg font-bold ${t.textPrimary}`}>
                {simulation.result?.totalCombinations ?? totalCombinationsPlanned}
              </div>
              <div className={`text-[11px] font-mono ${t.textMuted}`}>
                {slots.map((s) => s.parts.length).join(" × ")} constructs
              </div>
            </div>

            <div className={`rounded-lg border ${t.surfaceSubtle} p-2.5`}>
              <div className={`text-[11px] uppercase tracking-wider ${t.textMuted}`}>
                Primer Savings
              </div>
              <div
                className={`font-mono tabular-nums text-base font-bold ${
                  t.isDark ? "text-emerald-300" : "text-emerald-700"
                }`}
              >
                {simulation.result ? `${naivePrimerCount} → ${dedupedCount}` : "—"}
              </div>
              <div
                className={`text-[11px] font-mono ${
                  t.isDark ? "text-emerald-300/90" : "text-emerald-700"
                }`}
              >
                {simulation.result ? `${savedPct}% de-duplicated` : "Waiting..."}
              </div>
            </div>

            <div className={`rounded-lg border ${t.surfaceSubtle} p-2.5`}>
              <div className={`flex items-center gap-1 text-[11px] uppercase tracking-wider ${t.textMuted}`}>
                <span>{method === "golden_gate" ? "Mean Fidelity" : "96-Well Plates"}</span>
                {method === "golden_gate" && (
                  <MetricHelpPopover
                    title="Ligation Fidelity"
                    body={SCIENTIFIC_HELP.potapov(ggEnzyme)}
                    theme={theme}
                  />
                )}
              </div>
              <div className={`font-mono tabular-nums text-lg font-bold ${t.textPrimary}`}>
                {method === "golden_gate" && simulation.result?.meanFidelity !== undefined
                  ? `${(simulation.result.meanFidelity * 100).toFixed(1)}%`
                  : `${totalPlates}`}
              </div>
              <div className={`text-[11px] font-mono ${t.textMuted}`}>
                {method === "golden_gate" ? `Golden Gate (${ggEnzyme})` : `${dedupedCount} wells`}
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
            {slots.map((slot, sIdx) => {
              const slotPresets = getOrderedPresetsForSlot(slot.slotName);
              return (
                <div
                  key={slot.uid}
                  className={`rounded-xl border ${t.surfaceElevated} p-3 flex flex-col gap-2.5`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-1 min-w-0">
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-bold ${
                          t.isDark
                            ? "bg-indigo-500/20 text-indigo-300"
                            : "bg-indigo-100 text-indigo-800"
                        }`}
                      >
                        S{sIdx + 1}
                      </span>
                      <input
                        type="text"
                        aria-label={`Slot ${sIdx + 1} name`}
                        value={slot.slotName}
                        onChange={(e) => renameSlot(slot.uid, e.target.value)}
                        className={`w-full bg-transparent text-xs font-semibold outline-none border-b border-transparent focus:border-indigo-400 ${t.textPrimary}`}
                      />
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove slot ${slot.slotName}`}
                      onClick={() => removeSlot(slot.uid)}
                      disabled={slots.length <= 2}
                      className={`p-1 rounded cursor-pointer disabled:opacity-30 ${
                        t.isDark ? "hover:text-rose-300" : "hover:text-rose-700"
                      } ${t.buttonGhost}`}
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
                          aria-label={`Remove ${part.label} from ${slot.slotName}`}
                          onClick={() => removePartFromSlot(slot.uid, part.uid)}
                          className={`opacity-70 hover:opacity-100 cursor-pointer ${
                            t.isDark ? "hover:text-rose-300" : "hover:text-rose-700"
                          }`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>

                  {/* Add Part Popover / Quick Presets */}
                  {addingToSlotUid === slot.uid ? (
                    <div className={`rounded-lg border p-2.5 space-y-2 ${t.surfaceSubtle}`}>
                      <div className="flex items-center justify-between text-[11px]">
                        <div className="flex gap-1">
                          <button
                            type="button"
                            disabled={dnaConstructs.length === 0}
                            onClick={() => {
                              setNewPartSource("vault");
                              setNewPartError(null);
                              if (!newPartConstructId && dnaConstructs[0]) {
                                setNewPartConstructId(dnaConstructs[0].id);
                              }
                            }}
                            className={`px-2 py-0.5 rounded border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                              newPartSource === "vault" ? t.pillActive : t.pillIdle
                            }`}
                          >
                            Vault
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setNewPartSource("custom");
                              setNewPartError(null);
                            }}
                            className={`px-2 py-0.5 rounded border cursor-pointer ${
                              newPartSource === "custom" ? t.pillActive : t.pillIdle
                            }`}
                          >
                            Custom DNA
                          </button>
                        </div>
                        <button
                          type="button"
                          aria-label="Close add part form"
                          onClick={() => {
                            setAddingToSlotUid(null);
                            setNewPartError(null);
                          }}
                          className={`cursor-pointer ${t.textMuted}`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {newPartSource === "vault" && dnaConstructs.length > 0 ? (
                        <>
                          <select
                            aria-label="Select vault DNA construct"
                            value={newPartConstructId}
                            onChange={(e) => {
                              setNewPartConstructId(e.target.value);
                              setNewPartFeatureId("");
                              setNewPartError(null);
                            }}
                            className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${t.select}`}
                          >
                            {dnaConstructs.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                          <select
                            aria-label="Select construct feature"
                            value={newPartFeatureId}
                            onChange={(e) => setNewPartFeatureId(e.target.value)}
                            className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${t.select}`}
                          >
                            <option value="">Entire construct</option>
                            {(
                              dnaConstructs.find((c) => c.id === newPartConstructId)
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
                            aria-label="Custom part label"
                            value={newPartLabel}
                            onChange={(e) => setNewPartLabel(e.target.value)}
                            placeholder="Part label"
                            className={`w-full rounded border px-2 py-1 text-[11px] outline-none ${t.input}`}
                          />
                          <textarea
                            rows={2}
                            aria-label="Custom part DNA sequence"
                            value={newPartSeq}
                            onChange={(e) => {
                              setNewPartSeq(e.target.value);
                              if (newPartError) setNewPartError(null);
                            }}
                            placeholder="5'->3' DNA (>= 15 bp)"
                            className={`w-full rounded border px-2 py-1 font-mono text-[11px] outline-none ${t.input}`}
                          />
                        </>
                      )}

                      {newPartError && (
                        <div
                          role="alert"
                          className={`flex items-start gap-1.5 rounded border px-2 py-1 text-[11px] ${
                            t.isDark
                              ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
                              : "border-rose-300 bg-rose-50 text-rose-800"
                          }`}
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{newPartError}</span>
                        </div>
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
                    <div className={`mt-auto space-y-1.5 pt-2 border-t ${t.border}`}>
                      <button
                        type="button"
                        onClick={() => openAddPart(slot.uid)}
                        className={`w-full inline-flex items-center justify-center gap-1 rounded-md border py-1 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
                      >
                        <Plus className="w-3 h-3" />
                        Add Part
                      </button>
                      <div className="flex flex-wrap gap-1">
                        {slotPresets.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => addPresetToSlot(slot.uid, preset)}
                            className={`rounded px-1.5 py-0.5 text-[11px] font-mono cursor-pointer transition-colors ${
                              t.isDark
                                ? "bg-white/[0.04] hover:bg-indigo-500/20 text-slate-300 hover:text-indigo-200"
                                : "bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-800"
                            }`}
                            title={`Quick-add ${preset.label} (${preset.category})`}
                          >
                            +{preset.label.split("_")[0]}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Errors / Warnings */}
        <ErrorBanner error={simulation.error} theme={theme} />
        {simulation.result && allWarnings.length > 0 && (
          <div className="space-y-1.5">
            <WarningsBanner warnings={visibleWarnings} theme={theme} />
            {hiddenWarningCount > 0 && (
              <div className="flex items-center justify-between px-1">
                <span className={`text-[11px] ${t.textMuted}`}>
                  {showAllWarnings
                    ? `Showing all ${allWarnings.length} warnings.`
                    : `+${hiddenWarningCount} more warning${hiddenWarningCount === 1 ? "" : "s"} hidden (${allWarnings.length} total).`}
                </span>
                <button
                  type="button"
                  onClick={() => setShowAllWarnings((prev) => !prev)}
                  className={`text-[11px] font-medium underline cursor-pointer ${
                    t.isDark
                      ? "text-amber-300 hover:text-amber-200"
                      : "text-amber-800 hover:text-amber-950"
                  }`}
                >
                  {showAllWarnings
                    ? "Show fewer warnings"
                    : `Show all ${allWarnings.length} warnings`}
                </button>
              </div>
            )}
          </div>
        )}

        {/* 96-Well IDT Plate Grid Preview (A1..H12) */}
        {simulation.result && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className={`xl:col-span-8 rounded-xl border ${t.surface} p-4 space-y-3`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Grid
                    className={`w-4 h-4 ${t.isDark ? "text-teal-300" : "text-teal-700"}`}
                  />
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
                          onClick={() => {
                            setActivePlate(pNum);
                            setPinnedWell(null);
                            setHoveredWell(null);
                          }}
                          className={`rounded px-2 py-0.5 font-mono text-[11px] border cursor-pointer ${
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
                  className="inline-grid gap-1.5 min-w-[560px] w-full"
                  style={{ gridTemplateColumns: "24px repeat(12, minmax(36px, 1fr))" }}
                >
                  <div />
                  {PLATE_COLS.map((col) => (
                    <div
                      key={`col-${col}`}
                      className={`text-center font-mono text-[11px] font-semibold ${t.textMuted}`}
                    >
                      {col}
                    </div>
                  ))}

                  {PLATE_ROWS.map((row) => (
                    <React.Fragment key={`row-${row}`}>
                      <div
                        className={`flex items-center justify-center font-mono text-[11px] font-semibold ${t.textMuted}`}
                      >
                        {row}
                      </div>
                      {PLATE_COLS.map((col) => {
                        const coord = `${row}${col}`;
                        const entry = wellMap.get(coord);
                        const isPinned = pinnedWell === coord;
                        const isHovered = hoveredWell === coord;
                        const isInspected = activeWellEntry?.wellPosition === coord;
                        const isFwd = entry ? !/(_R$|Rev|_rev\b)/i.test(entry.name) : false;

                        return (
                          <button
                            key={coord}
                            type="button"
                            onClick={() => {
                              if (!entry) return;
                              setPinnedWell((prev) => (prev === coord ? null : coord));
                            }}
                            onMouseEnter={() => entry && setHoveredWell(coord)}
                            onMouseLeave={() =>
                              setHoveredWell((prev) => (prev === coord ? null : prev))
                            }
                            onFocus={() => entry && setHoveredWell(coord)}
                            onBlur={() =>
                              setHoveredWell((prev) => (prev === coord ? null : prev))
                            }
                            disabled={!entry}
                            aria-label={
                              entry
                                ? `Well ${coord}: ${entry.name} (${entry.length} nt)${
                                    isPinned ? ", pinned" : ""
                                  }`
                                : `Well ${coord}: empty`
                            }
                            aria-pressed={entry ? isPinned : undefined}
                            title={
                              entry
                                ? `${coord}: ${entry.name} (${entry.length} nt) — click to ${
                                    isPinned ? "unpin" : "pin"
                                  }`
                                : `${coord}: empty`
                            }
                            className={`h-7 rounded-full font-mono text-[11px] font-semibold transition-all flex items-center justify-center ${
                              entry
                                ? isPinned
                                  ? "bg-indigo-600 text-white ring-2 ring-indigo-300 scale-105 cursor-pointer"
                                  : isHovered || isInspected
                                    ? isFwd
                                      ? t.isDark
                                        ? "bg-teal-500/50 border border-teal-300 text-white ring-2 ring-sky-400 scale-105 cursor-pointer"
                                        : "bg-teal-200 border border-teal-500 text-teal-950 ring-2 ring-sky-500 scale-105 cursor-pointer"
                                      : t.isDark
                                        ? "bg-indigo-500/50 border border-indigo-300 text-white ring-2 ring-sky-400 scale-105 cursor-pointer"
                                        : "bg-indigo-200 border border-indigo-500 text-indigo-950 ring-2 ring-sky-500 scale-105 cursor-pointer"
                                    : isFwd
                                      ? t.isDark
                                        ? "bg-teal-500/35 border border-teal-400/50 text-teal-100 hover:bg-teal-500/50 cursor-pointer"
                                        : "bg-teal-100 border border-teal-300 text-teal-900 hover:bg-teal-200 cursor-pointer"
                                      : t.isDark
                                        ? "bg-indigo-500/30 border border-indigo-400/45 text-indigo-100 hover:bg-indigo-500/45 cursor-pointer"
                                        : "bg-indigo-100 border border-indigo-300 text-indigo-900 hover:bg-indigo-200 cursor-pointer"
                                : t.isDark
                                  ? `bg-white/[0.03] border ${t.border} text-slate-500 cursor-default`
                                  : `bg-slate-100/70 border ${t.border} text-slate-400 cursor-default`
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
              <div className="flex items-center justify-between gap-2">
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  Well Inspector
                </h3>
                {isPinnedActive && (
                  <button
                    type="button"
                    onClick={() => setPinnedWell(null)}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium cursor-pointer ${
                      t.isDark
                        ? "bg-indigo-500/20 text-indigo-200 hover:bg-indigo-500/30"
                        : "bg-indigo-100 text-indigo-800 hover:bg-indigo-200"
                    }`}
                    title="Click to unpin well"
                  >
                    <Pin className="w-3 h-3" />
                    Pinned
                  </button>
                )}
                {isHoverPreview && (
                  <span className={`text-[11px] font-medium ${t.textMuted}`}>
                    Hover preview
                  </span>
                )}
              </div>

              {activeWellEntry ? (
                <div className={`rounded-lg border ${t.surfaceElevated} p-3 space-y-2`}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-md bg-indigo-600 px-2 py-0.5 font-mono text-xs font-bold text-white">
                        {activeWellEntry.wellPosition ?? "A1"}
                      </span>
                      {totalPlates > 1 && (
                        <span className={`font-mono text-[11px] ${t.textMuted}`}>
                          P{activeWellEntry.plateNumber ?? clampedPlate}
                        </span>
                      )}
                    </div>
                    <span className={`font-mono text-[11px] ${t.textMuted}`}>
                      {activeWellEntry.length} nt · {activeWellEntry.scale} ·{" "}
                      {activeWellEntry.purification}
                    </span>
                  </div>

                  <div className={`text-xs font-semibold break-all ${t.textPrimary}`}>
                    {activeWellEntry.name}
                  </div>

                  {/* Primer Tm & GC% + Copy button */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-mono tabular-nums text-[11px]">
                      <span
                        className={`rounded border px-1.5 py-0.5 ${
                          t.isDark
                            ? "bg-emerald-500/15 border-emerald-400/30 text-emerald-300"
                            : "bg-emerald-50 border-emerald-300 text-emerald-800"
                        }`}
                      >
                        Tm{" "}
                        {inspectedWellMetrics?.tm !== null &&
                        inspectedWellMetrics?.tm !== undefined
                          ? `${inspectedWellMetrics.tm.toFixed(1)}°C`
                          : "—"}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 ${t.surfaceSubtle} ${t.textSecondary}`}
                      >
                        GC{" "}
                        {inspectedWellMetrics?.gc !== null &&
                        inspectedWellMetrics?.gc !== undefined
                          ? `${inspectedWellMetrics.gc.toFixed(0)}%`
                          : "—"}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={handleCopyWellSequence}
                      aria-label={`Copy sequence for ${activeWellEntry.name}`}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${t.buttonSecondary}`}
                    >
                      {copiedWellSeq ? (
                        <>
                          <Check
                            className={`w-3 h-3 ${
                              t.isDark ? "text-emerald-300" : "text-emerald-700"
                            }`}
                          />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          Copy Seq
                        </>
                      )}
                    </button>
                  </div>

                  <div
                    className={`rounded px-2 py-1.5 font-mono text-[11px] break-all select-all ${
                      t.isDark
                        ? "bg-[#0B0D12] text-cyan-300"
                        : "bg-slate-100 text-cyan-900"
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
                      <span className={`font-mono tabular-nums text-[11px] shrink-0 ml-2 ${t.textMuted}`}>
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
