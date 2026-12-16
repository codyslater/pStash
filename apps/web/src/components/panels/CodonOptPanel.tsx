import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  CopyPlus,
  Cpu,
  Dna,
  Download,
  Play,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import {
  optimizeCodons,
  reverseComplement,
  type CloningHistoryNode,
  type CodonOptimizeResult,
  type Construct,
  type Feature,
  type TargetOrganism,
} from "@pstash/bio-core";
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

const ORGANISMS: Array<{ id: TargetOrganism; label: string; tax: string }> = [
  { id: "ecoli", label: "E. coli", tax: "K-12" },
  { id: "human", label: "Human", tax: "H. sapiens" },
  { id: "mouse", label: "Mouse", tax: "M. musculus" },
  { id: "yeast", label: "Yeast", tax: "S. cerevisiae" },
  { id: "cho", label: "CHO", tax: "C. griseus" },
  { id: "insect", label: "Insect", tax: "Sf9 / D. mel" },
];

const FORBIDDEN_ENZYME_PRESETS = [
  "BsaI",
  "BsmBI",
  "BbsI",
  "EcoRI",
  "BamHI",
  "HindIII",
  "XhoI",
  "NotI",
  "SapI",
];

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function extractFeatureDna(
  construct: Construct,
  start: number,
  end: number,
  wrapsOrigin: boolean
): string {
  const full = construct.sequence.toUpperCase();
  if (wrapsOrigin) {
    return full.slice(start) + full.slice(0, end);
  }
  return full.slice(start, end);
}

function extractForwardFlanks(
  construct: Construct,
  start: number,
  end: number,
  cdsLength: number,
  flankLen = 18
): { leftFlank: string; rightFlank: string } {
  const full = construct.sequence.toUpperCase();
  const n = full.length;
  const maxFlank = Math.min(flankLen, Math.max(0, n - cdsLength));
  if (maxFlank === 0 || n === 0) {
    return { leftFlank: "", rightFlank: "" };
  }
  if (construct.topology === "circular") {
    let leftFlank = "";
    let rightFlank = "";
    for (let k = maxFlank; k >= 1; k--) {
      leftFlank += full[mod(start - k, n)];
    }
    for (let k = 0; k < maxFlank; k++) {
      rightFlank += full[mod(end + k, n)];
    }
    return { leftFlank, rightFlank };
  }
  return {
    leftFlank: full.slice(Math.max(0, start - maxFlank), start),
    rightFlank: full.slice(end, Math.min(n, end + maxFlank)),
  };
}

function spliceStrandAwareCds(
  construct: Construct,
  optimizedCodingSeq: string,
  start: number,
  end: number,
  wrapsOrigin: boolean,
  strand: 1 | -1 | 0,
  organism: TargetOrganism,
  codonsChanged: number,
  targetName: string
): Construct {
  const forwardReplacement =
    strand === -1
      ? reverseComplement(optimizedCodingSeq, false)
      : optimizedCodingSeq;
  const full = construct.sequence.toUpperCase();
  let newSeq: string;
  if (wrapsOrigin) {
    const tailLen = full.length - start;
    newSeq =
      forwardReplacement.slice(tailLen) +
      full.slice(end, start) +
      forwardReplacement.slice(0, tailLen);
  } else {
    newSeq = full.slice(0, start) + forwardReplacement + full.slice(end);
  }

  const now = new Date().toISOString();
  const historyNode: CloningHistoryNode = {
    id: `hist-codon-opt-${organism}-${Date.now()}`,
    timestamp: now,
    operation: "codon_optimization",
    summary: `Codon-optimized ${targetName} [${start + 1}..${end}] for ${organism} (${codonsChanged} synonymous codons changed)`,
    parentIds: [construct.id],
    parentNames: [construct.name],
    parameters: { organism, cdsStart: start, cdsEnd: end, strand, codonsChanged },
  };

  return {
    ...construct,
    sequence: newSeq,
    history: [...construct.history, historyNode],
    metadata: {
      ...construct.metadata,
      updatedAt: now,
    },
  };
}

function buildReverseTranslatedConstruct(
  sourceProtein: Construct,
  opt: CodonOptimizeResult,
  organism: TargetOrganism
): Construct {
  const now = new Date().toISOString();
  const orgLabel = ORGANISMS.find((o) => o.id === organism)?.label ?? organism;
  const newName = `${sourceProtein.name}_${organism}_opt`;

  return {
    schemaVersion: "1.0.0",
    id: `construct-revtrans-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: newName,
    description: `Reverse-translated & codon-optimized from protein "${sourceProtein.name}" for ${orgLabel} (CAI ${opt.optimizedCai.toFixed(2)}, GC ${opt.optimizedGcPercent.toFixed(1)}%)`,
    topology: "linear",
    moleculeType: "dsDNA",
    sequence: opt.optimizedSequence,
    features: [
      {
        id: `feat-cds-${Date.now()}`,
        name: sourceProtein.name,
        type: "CDS",
        segments: [{ start: 0, end: opt.optimizedSequence.length }],
        strand: 1,
        color: "#6366F1",
        notes: `Reverse-translated for ${orgLabel}; CAI ${opt.optimizedCai.toFixed(2)}, GC ${opt.optimizedGcPercent.toFixed(1)}%`,
      },
    ],
    primers: [],
    history: [
      {
        id: `hist-revtrans-${organism}-${Date.now()}`,
        timestamp: now,
        operation: "codon_optimization",
        summary: `Reverse-translated & codon-optimized ${sourceProtein.name} (${opt.proteinSequence.length} aa -> ${opt.optimizedSequence.length} bp) for ${orgLabel}`,
        parentIds: [sourceProtein.id],
        parentNames: [sourceProtein.name],
        parameters: {
          organism,
          mode: "reverse_translate",
          optimizedCai: opt.optimizedCai,
          optimizedGcPercent: opt.optimizedGcPercent,
        },
      },
    ],
    alignments: [],
    metadata: {
      createdAt: now,
      updatedAt: now,
      sourceFormat: "pstash",
      methylation: { dam: true, dcm: true, cpg: false },
      tags: ["codon-optimized", "reverse-translated", organism],
    },
  };
}

function mapCdsOffsetToConstructRange(
  offsetInCds: number,
  spanLen: number,
  cdsStart: number,
  cdsLength: number,
  strand: 1 | -1 | 0,
  seqLen: number
): { start: number; end: number } {
  if (seqLen === 0) return { start: 0, end: 0 };
  const fwdOffset =
    strand === -1
      ? Math.max(0, cdsLength - offsetInCds - spanLen)
      : offsetInCds;
  const start = mod(cdsStart + fwdOffset, seqLen);
  const end = Math.min(seqLen, start + spanLen);
  return { start, end: Math.max(start + 1, end) };
}

export const CodonOptPanel: React.FC<InspectorPanelProps> = ({
  construct,
  selection,
  theme,
  onSelectRange,
  onUpdateConstruct,
  onCreateConstruct,
  onCopyCli,
}) => {
  const p = getPanelPalette(theme);
  const seqLen = construct.sequence.length;
  const isProtein = construct.moleculeType === "protein";

  const cdsFeatures = useMemo<Feature[]>(() => {
    return construct.features.filter(
      (f) =>
        (f.type === "CDS" || f.type === "reporter" || f.type === "gene") &&
        f.segments.length > 0
    );
  }, [construct.features]);

  const [selectedTarget, setSelectedTarget] = useState<string>(() =>
    cdsFeatures[0] ? `feat:${cdsFeatures[0].id}` : "selection"
  );
  const [organism, setOrganism] = useState<TargetOrganism>("ecoli");
  const [avoidEnzymes, setAvoidEnzymes] = useState<string[]>([
    "BsaI",
    "BsmBI",
    "BbsI",
    "EcoRI",
    "BamHI",
  ]);
  const [result, setResult] = useState<{
    opt: CodonOptimizeResult;
    updatedConstruct: Construct;
    targetName: string;
    start: number;
    end: number;
    cdsLength: number;
    strand: 1 | -1 | 0;
    isProteinMode: boolean;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedCli, setCopiedCli] = useState(false);
  const [appliedNotice, setAppliedNotice] = useState(false);
  const [savedNewNotice, setSavedNewNotice] = useState(false);

  // P1: Only reset full panel state on construct.id switch (NOT on feature edits/undo)
  useEffect(() => {
    setSelectedTarget(
      cdsFeatures[0] ? `feat:${cdsFeatures[0].id}` : "selection"
    );
    setResult(null);
    setErrorMsg(null);
    setAppliedNotice(false);
    setSavedNewNotice(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [construct.id]);

  // Separately repair selectedTarget ONLY if the chosen feature ID was deleted
  useEffect(() => {
    if (selectedTarget.startsWith("feat:")) {
      const id = selectedTarget.slice("feat:".length);
      if (!cdsFeatures.some((f) => f.id === id)) {
        setSelectedTarget(
          cdsFeatures[0] ? `feat:${cdsFeatures[0].id}` : "selection"
        );
      }
    }
  }, [cdsFeatures, selectedTarget]);

  // Resolve current active target feature or selection (NEVER fall back to cdsFeatures[0] when "selection" is chosen)
  const resolvedTarget = useMemo(() => {
    if (isProtein) return null;
    if (selectedTarget === "selection") {
      if (selection && selection.end !== selection.start) {
        const wraps = selection.start > selection.end;
        const length = wraps
          ? seqLen - selection.start + selection.end
          : selection.end - selection.start;
        return {
          name: `Selection ${selection.start + 1}..${selection.end}`,
          start: selection.start,
          end: selection.end,
          length,
          wrapsOrigin: wraps,
          strand: 1 as const,
        };
      }
      return null;
    }
    if (selectedTarget.startsWith("feat:")) {
      const id = selectedTarget.slice("feat:".length);
      const feat = cdsFeatures.find((f) => f.id === id);
      if (feat) {
        const span = getFeatureSpan(feat, seqLen);
        return {
          name: feat.name,
          start: span.start,
          end: span.end,
          length: span.length,
          wrapsOrigin: span.wrapsOrigin,
          strand: feat.strand,
        };
      }
    }
    return null;
  }, [isProtein, selectedTarget, cdsFeatures, selection, seqLen]);

  const cliCommand = useMemo(() => {
    const fileSlug = `${construct.name.replace(/[^a-zA-Z0-9_-]/g, "_")}.pstash`;
    const avoidFlag =
      avoidEnzymes.length > 0 ? ` --avoid ${avoidEnzymes.join(",")}` : "";
    const rangeFlag =
      !isProtein && resolvedTarget
        ? ` --cds-start ${resolvedTarget.start + 1} --cds-end ${resolvedTarget.end}`
        : "";
    return `pstash codon-opt ${fileSlug} --organism ${organism}${avoidFlag}${rangeFlag}`;
  }, [construct.name, organism, avoidEnzymes, isProtein, resolvedTarget]);

  // Compute synonymous codon diffs with exact construct coordinates for click-to-jump
  const codonDiffs = useMemo(() => {
    if (!result || result.isProteinMode) return [];
    const orig = result.opt.originalSequence;
    const optSeq = result.opt.optimizedSequence;
    const prot = result.opt.proteinSequence;
    const totalCodons = Math.floor(Math.min(orig.length, optSeq.length) / 3);
    const diffs: Array<{
      pos: number;
      aa: string;
      from: string;
      to: string;
      constructStart: number;
      constructEnd: number;
    }> = [];
    for (let i = 0; i < totalCodons; i++) {
      const c1 = orig.slice(i * 3, i * 3 + 3);
      const c2 = optSeq.slice(i * 3, i * 3 + 3);
      if (c1 !== c2) {
        const range = mapCdsOffsetToConstructRange(
          i * 3,
          3,
          result.start,
          result.cdsLength,
          result.strand,
          seqLen
        );
        diffs.push({
          pos: i + 1,
          aa: prot[i] ?? "?",
          from: c1,
          to: c2,
          constructStart: range.start,
          constructEnd: range.end,
        });
      }
    }
    return diffs;
  }, [result, seqLen]);

  if (!isDnaConstruct(construct) && !isProtein) {
    return (
      <NonDnaGuard
        construct={construct}
        panelName="Codon Optimization"
        theme={theme}
      />
    );
  }

  const toggleEnzyme = (enz: string) => {
    setAvoidEnzymes((prev) =>
      prev.includes(enz) ? prev.filter((e) => e !== enz) : [...prev, enz]
    );
    setResult(null);
    setAppliedNotice(false);
    setSavedNewNotice(false);
  };

  const handleRunOptimization = () => {
    setErrorMsg(null);
    setAppliedNotice(false);
    setSavedNewNotice(false);

    if (isProtein) {
      const cleanProtein = construct.sequence.replace(/\s+/g, "").toUpperCase();
      if (cleanProtein.length < 3) {
        setErrorMsg(
          "Protein sequence must be at least 3 amino acids to reverse-translate."
        );
        return;
      }
      try {
        const opt = optimizeCodons(
          cleanProtein,
          { organism, avoidEnzymes },
          { inputType: "protein" }
        );
        const newConstruct = buildReverseTranslatedConstruct(
          construct,
          opt,
          organism
        );
        setResult({
          opt,
          updatedConstruct: newConstruct,
          targetName: construct.name,
          start: 0,
          end: opt.optimizedSequence.length,
          cdsLength: opt.optimizedSequence.length,
          strand: 1,
          isProteinMode: true,
        });
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : "Protein reverse-translation failed."
        );
      }
      return;
    }

    if (!resolvedTarget || resolvedTarget.length < 9) {
      setErrorMsg(
        selectedTarget === "selection"
          ? "No active sequence selection (>= 9 bp). Drag-select a coding region on the map/sequence or pick a CDS feature."
          : "Select a CDS feature or a coding sequence range (>= 9 bp) to optimize."
      );
      return;
    }

    try {
      let opt: CodonOptimizeResult;
      let updatedConstruct: Construct;

      if (resolvedTarget.strand === -1) {
        // Include reverse-complemented right/left flanking context so boundary restriction sites are avoided
        const rawFwd = extractFeatureDna(
          construct,
          resolvedTarget.start,
          resolvedTarget.end,
          resolvedTarget.wrapsOrigin
        );
        const codingStrand = reverseComplement(rawFwd, false);
        const { leftFlank: fwdLeft, rightFlank: fwdRight } =
          extractForwardFlanks(
            construct,
            resolvedTarget.start,
            resolvedTarget.end,
            resolvedTarget.length,
            18
          );
        const rcLeftFlank = reverseComplement(fwdRight, false);
        const rcRightFlank = reverseComplement(fwdLeft, false);

        const syntheticContext: Construct = {
          ...construct,
          topology: "linear",
          sequence: rcLeftFlank + codingStrand + rcRightFlank,
        };
        opt = optimizeCodons(syntheticContext, {
          organism,
          avoidEnzymes,
          cdsStart: rcLeftFlank.length,
          cdsEnd: rcLeftFlank.length + codingStrand.length,
        });
        updatedConstruct = spliceStrandAwareCds(
          construct,
          opt.optimizedSequence,
          resolvedTarget.start,
          resolvedTarget.end,
          resolvedTarget.wrapsOrigin,
          -1,
          organism,
          opt.codonsChanged,
          resolvedTarget.name
        );
      } else {
        opt = optimizeCodons(construct, {
          organism,
          avoidEnzymes,
          cdsStart: resolvedTarget.start,
          cdsEnd: resolvedTarget.end,
        });
        updatedConstruct =
          opt.updatedConstruct ??
          spliceStrandAwareCds(
            construct,
            opt.optimizedSequence,
            resolvedTarget.start,
            resolvedTarget.end,
            resolvedTarget.wrapsOrigin,
            1,
            organism,
            opt.codonsChanged,
            resolvedTarget.name
          );
      }

      setResult({
        opt,
        updatedConstruct,
        targetName: resolvedTarget.name,
        start: resolvedTarget.start,
        end: resolvedTarget.end,
        cdsLength: resolvedTarget.length,
        strand: resolvedTarget.strand,
        isProteinMode: false,
      });
      onSelectRange(resolvedTarget.start, resolvedTarget.end);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Codon optimization failed."
      );
    }
  };

  const handleCopyCli = async () => {
    await copyToClipboard(cliCommand);
    onCopyCli?.(cliCommand);
    setCopiedCli(true);
    setTimeout(() => setCopiedCli(false), 1600);
  };

  const handleApply = () => {
    if (!result || result.isProteinMode || appliedNotice) return;
    onUpdateConstruct(
      result.updatedConstruct,
      `Codon-optimized ${result.targetName} for ${organism}`
    );
    setAppliedNotice(true);
  };

  const handleSaveAsNewConstruct = () => {
    if (!result) return;
    const now = new Date().toISOString();
    const newConstruct: Construct = result.isProteinMode
      ? result.updatedConstruct
      : {
          ...result.updatedConstruct,
          id: `construct-codon-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: `${construct.name}_${organism}_opt`,
          metadata: {
            ...result.updatedConstruct.metadata,
            createdAt: now,
            updatedAt: now,
            tags: Array.from(
              new Set([
                ...(result.updatedConstruct.metadata.tags ?? []),
                "codon-optimized",
                organism,
              ])
            ),
          },
        };

    if (onCreateConstruct) {
      onCreateConstruct(newConstruct);
    } else {
      const safeName = newConstruct.name.replace(/[^a-zA-Z0-9_-]/g, "_");
      downloadTextFile(
        JSON.stringify(newConstruct, null, 2),
        `${safeName}.pstash.json`,
        "application/json;charset=utf-8"
      );
    }
    setSavedNewNotice(true);
  };

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {/* Header & Configuration */}
      <div className={`border-b ${p.border} px-3 py-2.5 space-y-2.5`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Cpu
              className={`h-3.5 w-3.5 shrink-0 ${
                p.isDark ? "text-indigo-400" : "text-indigo-700"
              }`}
            />
            <span className="truncate text-xs font-semibold tracking-tight">
              Codon Optimization
            </span>
            <MetricHelpPopover
              title="CAI Score & Synthesis Smoothing"
              body={SCIENTIFIC_HELP.cai}
              theme={theme}
            />
          </div>
          <button
            type="button"
            onClick={handleCopyCli}
            className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
            title={cliCommand}
          >
            {copiedCli ? (
              <Check
                className={`h-3 w-3 ${
                  p.isDark ? "text-emerald-400" : "text-emerald-700"
                }`}
              />
            ) : (
              <Terminal className="h-3 w-3" />
            )}
            {copiedCli ? "Copied CLI" : "Copy CLI"}
          </button>
        </div>

        {/* Protein Mode Banner vs CDS Feature Selector */}
        {isProtein ? (
          <div
            className={`rounded-lg border px-2.5 py-2 text-[11px] leading-snug ${
              p.isDark
                ? "border-indigo-400/35 bg-indigo-500/15 text-indigo-200"
                : "border-indigo-300 bg-indigo-50 text-indigo-900"
            }`}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <Dna className="h-3.5 w-3.5 shrink-0" />
              Protein Reverse-Translation Mode
            </div>
            <p className="mt-0.5 opacity-90">
              Back-translate <strong>{construct.name}</strong> (
              {seqLen.toLocaleString()} aa) into a codon-optimized dsDNA
              construct ({(seqLen * 3).toLocaleString()} bp).
            </p>
          </div>
        ) : (
          <div>
            <label
              htmlFor="codon-target-cds"
              className={`mb-1 block text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}
            >
              Target CDS
            </label>
            <select
              id="codon-target-cds"
              value={selectedTarget}
              onChange={(e) => {
                setSelectedTarget(e.target.value);
                setResult(null);
                setAppliedNotice(false);
                setSavedNewNotice(false);
              }}
              className={`w-full rounded-md px-2 py-1.5 text-xs ${p.input}`}
            >
              {cdsFeatures.map((f) => {
                const span = getFeatureSpan(f, seqLen);
                return (
                  <option key={f.id} value={`feat:${f.id}`}>
                    {f.name} ({span.start + 1}..{span.end} ·{" "}
                    {Math.floor(span.length / 3)} aa
                    {f.strand === -1 ? " · rev" : ""})
                  </option>
                );
              })}
              <option value="selection">
                {selection
                  ? `Current Selection (${selection.start + 1}..${selection.end})`
                  : "Current Selection (none active)"}
              </option>
            </select>
          </div>
        )}

        {/* Host Organism Grid */}
        <div>
          <span
            className={`mb-1 block text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}
          >
            Host Expression Organism
          </span>
          <div className="grid grid-cols-3 gap-1">
            {ORGANISMS.map((org) => (
              <button
                key={org.id}
                type="button"
                onClick={() => {
                  setOrganism(org.id);
                  setResult(null);
                  setAppliedNotice(false);
                  setSavedNewNotice(false);
                }}
                className={`rounded-md px-2 py-1 text-left transition-colors ${
                  organism === org.id ? p.chipActive : p.chipInactive
                }`}
              >
                <div className="text-[11px] font-semibold leading-tight">
                  {org.label}
                </div>
                <div className="text-[11px] opacity-75">{org.tax}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Forbidden Restriction Enzymes */}
        <div>
          <span
            className={`mb-1 block text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}
          >
            Eliminate Forbidden Restriction Sites
          </span>
          <div className="flex flex-wrap gap-1">
            {FORBIDDEN_ENZYME_PRESETS.map((enz) => {
              const active = avoidEnzymes.includes(enz);
              return (
                <button
                  key={enz}
                  type="button"
                  onClick={() => toggleEnzyme(enz)}
                  className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-medium transition-colors ${
                    active ? p.chipActive : p.chipInactive
                  }`}
                >
                  {active ? "✓ " : ""}
                  {enz}
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={handleRunOptimization}
          className={`flex w-full items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-semibold ${p.buttonPrimary}`}
        >
          <Play className="h-3.5 w-3.5" />
          {isProtein
            ? "Reverse-Translate & Optimize"
            : "Optimize Codons"}
        </button>
      </div>

      {/* Results Panel */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {errorMsg && (
          <div
            className={`rounded-md border px-2.5 py-2 text-xs ${
              p.isDark
                ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                : "border-rose-200 bg-rose-50 text-rose-700"
            }`}
          >
            {errorMsg}
          </div>
        )}

        {result ? (
          <>
            {/* Verification Badges */}
            <div className="flex flex-wrap gap-1.5">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                  result.opt.proteinIdentityVerified
                    ? p.isDark
                      ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/35"
                      : "bg-emerald-50 text-emerald-800 border border-emerald-200"
                    : p.isDark
                      ? "bg-rose-500/20 text-rose-300 border border-rose-500/35"
                      : "bg-rose-50 text-rose-800 border border-rose-200"
                }`}
              >
                {result.opt.proteinIdentityVerified ? (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    100% Protein Identity Verified
                  </>
                ) : (
                  <>
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Protein Mismatch!
                  </>
                )}
              </span>

              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                  result.opt.remainingForbiddenSites.length === 0
                    ? p.isDark
                      ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                      : "bg-emerald-50 text-emerald-800 border border-emerald-200"
                    : p.isDark
                      ? "bg-amber-500/20 text-amber-300 border border-amber-500/35"
                      : "bg-amber-50 text-amber-800 border border-amber-200"
                }`}
              >
                {result.opt.remainingForbiddenSites.length === 0 ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5" />
                )}
                {result.opt.remainingForbiddenSites.length} Forbidden Sites
              </span>
            </div>

            {/* Exact Remaining Forbidden Sites List */}
            {result.opt.remainingForbiddenSites.length > 0 && (
              <div
                className={`rounded-lg border px-2.5 py-2 space-y-1.5 ${
                  p.isDark
                    ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                    : "border-amber-300 bg-amber-50 text-amber-900"
                }`}
              >
                <div className="text-[11px] font-semibold">
                  Remaining Forbidden Sites
                </div>
                <div className="flex flex-wrap gap-1">
                  {result.opt.remainingForbiddenSites.map((site, idx) => {
                    const siteRange = !result.isProteinMode
                      ? mapCdsOffsetToConstructRange(
                          site.position,
                          6,
                          result.start,
                          result.cdsLength,
                          result.strand,
                          seqLen
                        )
                      : null;
                    return siteRange ? (
                      <button
                        key={`${site.motif}-${site.position}-${idx}`}
                        type="button"
                        onClick={() =>
                          onSelectRange(siteRange.start, siteRange.end)
                        }
                        title={`Jump to ${site.motif} at construct bp ${siteRange.start + 1}`}
                        className={`cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                          p.isDark
                            ? "bg-amber-500/25 text-amber-200 hover:bg-amber-500/40"
                            : "bg-amber-100 text-amber-900 hover:bg-amber-200"
                        }`}
                      >
                        {site.motif} @ CDS bp {site.position + 1}
                      </button>
                    ) : (
                      <span
                        key={`${site.motif}-${site.position}-${idx}`}
                        className={`rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                          p.isDark
                            ? "bg-amber-500/25 text-amber-200"
                            : "bg-amber-100 text-amber-900"
                        }`}
                      >
                        {site.motif} @ bp {site.position + 1}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {/* CAI & GC Before -> After Metric Cards */}
            <div className="grid grid-cols-2 gap-2">
              <div
                className={`rounded-lg border p-2.5 ${p.border} ${p.surface}`}
              >
                <div
                  className={`text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}
                >
                  CAI Score
                </div>
                <div className="mt-1 flex items-baseline gap-1 font-mono text-sm font-bold tabular-nums">
                  {!result.isProteinMode && (
                    <>
                      <span className={p.textMuted}>
                        {result.opt.originalCai.toFixed(2)}
                      </span>
                      <ArrowRight
                        className={`h-3 w-3 ${
                          p.isDark ? "text-indigo-400" : "text-indigo-700"
                        }`}
                      />
                    </>
                  )}
                  <span
                    className={
                      p.isDark ? "text-emerald-400" : "text-emerald-700"
                    }
                  >
                    {result.opt.optimizedCai.toFixed(2)}
                  </span>
                </div>
                <div
                  className={`mt-0.5 font-mono text-[11px] tabular-nums ${
                    p.isDark ? "text-emerald-400" : "text-emerald-700"
                  }`}
                >
                  {result.isProteinMode
                    ? `${result.opt.optimizedSequence.length} bp dsDNA`
                    : `${result.opt.optimizedCai - result.opt.originalCai >= 0 ? "+" : ""}${(result.opt.optimizedCai - result.opt.originalCai).toFixed(2)} delta`}
                </div>
              </div>

              <div
                className={`rounded-lg border p-2.5 ${p.border} ${p.surface}`}
              >
                <div
                  className={`text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}
                >
                  GC Content
                </div>
                <div className="mt-1 flex items-baseline gap-1 font-mono text-sm font-bold tabular-nums">
                  {!result.isProteinMode && (
                    <>
                      <span className={p.textMuted}>
                        {result.opt.originalGcPercent.toFixed(1)}%
                      </span>
                      <ArrowRight
                        className={`h-3 w-3 ${
                          p.isDark ? "text-indigo-400" : "text-indigo-700"
                        }`}
                      />
                    </>
                  )}
                  <span>{result.opt.optimizedGcPercent.toFixed(1)}%</span>
                </div>
                <div
                  className={`mt-0.5 font-mono text-[11px] tabular-nums ${p.textMuted}`}
                >
                  {result.opt.proteinSequence.length} aa preserved
                </div>
              </div>
            </div>

            {/* Clickable Synonymous Codon Diff Summary (DNA Mode) */}
            {!result.isProteinMode && (
              <div className={`rounded-lg border ${p.border} overflow-hidden`}>
                <div
                  className={`flex items-center justify-between border-b px-2.5 py-1.5 ${p.border} ${p.surface}`}
                >
                  <span className="text-[11px] font-semibold">
                    Synonymous Codon Diff
                  </span>
                  <span
                    className={`font-mono text-[11px] tabular-nums ${p.textMuted}`}
                  >
                    {result.opt.codonsChanged} /{" "}
                    {Math.floor(result.opt.originalSequence.length / 3)} codons
                  </span>
                </div>
                <div className="max-h-36 overflow-y-auto p-2 flex flex-wrap gap-1">
                  {codonDiffs.slice(0, 32).map((d) => (
                    <button
                      key={d.pos}
                      type="button"
                      onClick={() =>
                        onSelectRange(d.constructStart, d.constructEnd)
                      }
                      title={`Jump to codon ${d.aa}${d.pos} at bp ${d.constructStart + 1}..${d.constructEnd}`}
                      className={`cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums transition-opacity hover:opacity-80 ${p.badgeNeutral}`}
                    >
                      {d.aa}
                      {d.pos}:{" "}
                      <span className="line-through opacity-65">{d.from}</span>→
                      <span
                        className={
                          p.isDark
                            ? "font-semibold text-emerald-400"
                            : "font-semibold text-emerald-700"
                        }
                      >
                        {d.to}
                      </span>
                    </button>
                  ))}
                  {codonDiffs.length > 32 && (
                    <span
                      className={`px-1 py-0.5 font-mono text-[11px] ${p.textMuted}`}
                    >
                      +{codonDiffs.length - 32} more codons
                    </span>
                  )}
                </div>
              </div>
            )}

            {result.opt.warnings.length > 0 && (
              <div
                className={`rounded-md border px-2.5 py-2 text-[11px] space-y-1 ${
                  p.isDark
                    ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                    : "border-amber-300 bg-amber-50 text-amber-800"
                }`}
              >
                {result.opt.warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </div>
            )}

            {/* CLI Command Preview */}
            <div
              className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 font-mono text-[11px] ${p.border} ${p.surface}`}
            >
              <code className="truncate">{cliCommand}</code>
              <button
                type="button"
                aria-label="Copy CLI command"
                onClick={handleCopyCli}
                className={`shrink-0 rounded p-1 ${p.buttonGhost}`}
                title="Copy CLI command"
              >
                {copiedCli ? (
                  <Check
                    className={`h-3 w-3 ${
                      p.isDark ? "text-emerald-400" : "text-emerald-700"
                    }`}
                  />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
              </button>
            </div>

            {/* Action Buttons */}
            {result.isProteinMode ? (
              <button
                type="button"
                onClick={handleSaveAsNewConstruct}
                className={`flex w-full items-center justify-center gap-1.5 rounded-md py-2 text-xs font-semibold ${
                  savedNewNotice ? p.buttonSecondary : p.buttonPrimary
                }`}
              >
                {onCreateConstruct ? (
                  <CopyPlus className="h-3.5 w-3.5" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                {savedNewNotice
                  ? onCreateConstruct
                    ? `Created ${result.updatedConstruct.name}`
                    : "Downloaded .pstash.json"
                  : onCreateConstruct
                    ? "Create New dsDNA Construct"
                    : "Download dsDNA Construct (.pstash.json)"}
              </button>
            ) : (
              <div className="space-y-1.5">
                <button
                  type="button"
                  disabled={appliedNotice}
                  onClick={handleApply}
                  className={`flex w-full items-center justify-center gap-1.5 rounded-md py-2 text-xs font-semibold disabled:opacity-60 disabled:cursor-not-allowed ${
                    appliedNotice ? p.buttonSecondary : p.buttonPrimary
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {appliedNotice
                    ? `Applied Optimized ${result.targetName}`
                    : `Apply Optimized CDS to ${construct.name}`}
                </button>
                <button
                  type="button"
                  onClick={handleSaveAsNewConstruct}
                  className={`flex w-full items-center justify-center gap-1.5 rounded-md py-1.5 text-[11px] font-medium ${p.buttonSecondary}`}
                >
                  {onCreateConstruct ? (
                    <CopyPlus className="h-3.5 w-3.5" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  {savedNewNotice
                    ? onCreateConstruct
                      ? `Saved as ${construct.name}_${organism}_opt`
                      : "Downloaded .pstash.json"
                    : "Save as New Construct"}
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="py-8 text-center space-y-1">
            <p className={`text-xs font-medium ${p.textSecondary}`}>
              {isProtein
                ? "Protein Reverse-Translation & Codon Optimization"
                : "Host-Specific Codon Optimization"}
            </p>
            <p className={`text-[11px] ${p.textMuted}`}>
              Maximizes CAI while eliminating Type IIS &amp; cloning sites and
              guaranteeing 100% protein translation identity.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
