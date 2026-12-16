import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Crosshair,
  Pin,
  Plus,
  Save,
} from "lucide-react";
import {
  designCrisprGuides,
  type CasEnzymeType,
  type CrisprGuide,
  type Primer,
} from "@crackgene/bio-core";
import { CAS_ENZYMES } from "@crackgene/bio-data";
import type { InspectorPanelProps } from "./types";
import {
  copyToClipboard,
  getFeatureSpan,
  getPanelPalette,
  isDnaConstruct,
} from "./panelTheme";
import {
  MetricHelpPopover,
  NonDnaGuard,
  SCIENTIFIC_HELP,
} from "./MetricHelpPopover";

const CAS_LIST: CasEnzymeType[] = [
  "SpCas9",
  "SaCas9",
  "Cas12a",
  "SpRY",
  "xCas9",
];

type CloningVectorChoice =
  | "cas12a_default"
  | "pX330_BbsI"
  | "lentiCRISPRv2_BsmBI"
  | "none";

function splitOligoHighlight(
  oligo: string,
  spacerLength: number,
  isReverse: boolean
): { prefix: string; core: string; suffix: string } {
  const extra = Math.max(0, oligo.length - spacerLength);
  if (extra === 0) {
    return { prefix: "", core: oligo, suffix: "" };
  }
  if (!isReverse) {
    // Forward oligo: `${fwdPrefix}${hasU6G ? "G" : ""}${spacer}`
    return {
      prefix: oligo.slice(0, extra),
      core: oligo.slice(extra),
      suffix: "",
    };
  }
  // Reverse oligo: `${revPrefix}${rcSpacer}${hasU6TrailingC ? "C" : ""}`
  // Standard 5' overhang is 4 nt; if extra === 5 and trailing base is "C", highlight both 5' overhang & 3' C.
  const hasTrailingC = extra > 4 && oligo.endsWith("C");
  const prefixLen = hasTrailingC ? extra - 1 : extra;
  return {
    prefix: oligo.slice(0, prefixLen),
    core: oligo.slice(prefixLen, prefixLen + spacerLength),
    suffix: hasTrailingC ? oligo.slice(prefixLen + spacerLength) : "",
  };
}

export const CrisprPanel: React.FC<InspectorPanelProps> = ({
  construct,
  selection,
  theme,
  onSelectRange,
  onUpdateConstruct,
  onAddPrimer,
}) => {
  const p = getPanelPalette(theme);

  const [casEnzyme, setCasEnzyme] = useState<CasEnzymeType>("SpCas9");
  const [targetMode, setTargetMode] = useState<string>("auto");
  const [minGc, setMinGc] = useState(25);
  const [maxGc, setMaxGc] = useState(75);
  const [excludePolyT, setExcludePolyT] = useState(true);
  const [includeBaseEditing, setIncludeBaseEditing] = useState(true);
  const [cloningVector, setCloningVector] =
    useState<CloningVectorChoice>("pX330_BbsI");
  const [copiedGuideId, setCopiedGuideId] = useState<string | null>(null);
  const [addedOligoGuideId, setAddedOligoGuideId] = useState<string | null>(
    null
  );
  const [savedNotice, setSavedNotice] = useState(false);

  // P0: Reset target mode & ephemeral notices on construct switch
  useEffect(() => {
    setTargetMode("auto");
    setSavedNotice(false);
    setCopiedGuideId(null);
    setAddedOligoGuideId(null);
  }, [construct.id]);

  const casSpec = CAS_ENZYMES[casEnzyme];
  const gcBoundsInvalid = minGc > maxGc;

  const handleSelectCas = (cas: CasEnzymeType) => {
    setCasEnzyme(cas);
    if (cas === "Cas12a" && cloningVector !== "none") {
      setCloningVector("cas12a_default");
    } else if (cas !== "Cas12a" && cloningVector === "cas12a_default") {
      setCloningVector("pX330_BbsI");
    }
  };

  const crisprResult = useMemo(() => {
    if (!isDnaConstruct(construct)) {
      return {
        constructId: construct.id,
        casEnzyme,
        targetStart: 0,
        targetEnd: 0,
        totalCandidatesScanned: 0,
        guides: [] as CrisprGuide[],
        warnings: [] as string[],
      };
    }

    const clampedMin = Math.max(0, Math.min(100, Math.min(minGc, maxGc)));
    const clampedMax = Math.max(0, Math.min(100, Math.max(minGc, maxGc)));

    const opts: Parameters<typeof designCrisprGuides>[1] = {
      casEnzyme,
      minGcPercent: clampedMin,
      maxGcPercent: clampedMax,
      excludePolyT,
      includeBaseEditing,
      cloningVector:
        cloningVector === "cas12a_default" ? undefined : cloningVector,
      maxGuides: 30,
    };

    const seqLen = construct.sequence.length;

    if (
      targetMode === "selection" &&
      selection &&
      selection.end !== selection.start
    ) {
      opts.targetStart = selection.start;
      opts.targetEnd = selection.end;
    } else if (targetMode === "auto") {
      if (selection && Math.abs(selection.end - selection.start) >= 24) {
        opts.targetStart = selection.start;
        opts.targetEnd = selection.end;
      } else {
        const defaultCds = construct.features.find(
          (f) => f.type === "CDS" || f.type === "reporter"
        );
        if (defaultCds) {
          const span = getFeatureSpan(defaultCds, seqLen);
          opts.targetStart = span.start;
          opts.targetEnd = span.end;
        }
      }
    } else if (targetMode.startsWith("featureId:")) {
      const featId = targetMode.slice("featureId:".length);
      const feat = construct.features.find((f) => f.id === featId);
      if (feat) {
        const span = getFeatureSpan(feat, seqLen);
        opts.targetStart = span.start;
        opts.targetEnd = span.end;
      }
    }
    // targetMode === "full" scans entire construct

    return designCrisprGuides(construct, opts);
  }, [
    construct,
    casEnzyme,
    targetMode,
    selection,
    minGc,
    maxGc,
    excludePolyT,
    includeBaseEditing,
    cloningVector,
  ]);

  const pinnedGuideIds = useMemo(
    () => new Set((construct.crisprGuides ?? []).map((g) => g.id)),
    [construct.crisprGuides]
  );

  if (!isDnaConstruct(construct)) {
    return (
      <NonDnaGuard
        construct={construct}
        panelName="CRISPR Guide Design"
        theme={theme}
      />
    );
  }

  const handleCopyOligos = async (guide: CrisprGuide) => {
    const text = guide.cloningOligos
      ? `${guide.id}_F (${guide.cloningOligos.vector}):\t${guide.cloningOligos.forward}\n${guide.id}_R (${guide.cloningOligos.vector}):\t${guide.cloningOligos.reverse}`
      : `${guide.spacer} (PAM: ${guide.pam})`;
    await copyToClipboard(text);
    setCopiedGuideId(guide.id);
    setTimeout(
      () => setCopiedGuideId((prev) => (prev === guide.id ? null : prev)),
      1600
    );
  };

  const handleAddGuideToOligos = (guide: CrisprGuide, rankIdx: number) => {
    const baseName = `${guide.casEnzyme}_g${rankIdx + 1}_bp${guide.cutPosition + 1}`;
    if (guide.cloningOligos) {
      const fwdTailLen = Math.max(
        0,
        guide.cloningOligos.forward.length - guide.spacer.length
      );
      const revParts = splitOligoHighlight(
        guide.cloningOligos.reverse,
        guide.spacer.length,
        true
      );
      const fwdPrimer: Primer = {
        id: `oligo-${guide.id}-fwd-${Date.now()}`,
        name: `${baseName}_F`,
        sequence: guide.cloningOligos.forward,
        start: guide.start,
        end: guide.end,
        strand: guide.strand,
        tailLength: fwdTailLen,
        gcPercent: guide.gcPercent,
        color: "#14B8A6",
        notes: `${guide.casEnzyme} guide top oligo (${guide.cloningOligos.vector}; PAM ${guide.pam}; RS2 ${guide.onTargetScore.toFixed(1)})`,
      };
      const revPrimer: Primer = {
        id: `oligo-${guide.id}-rev-${Date.now() + 1}`,
        name: `${baseName}_R`,
        sequence: guide.cloningOligos.reverse,
        start: guide.start,
        end: guide.end,
        strand: guide.strand === 1 ? -1 : 1,
        tailLength: revParts.prefix.length,
        gcPercent: guide.gcPercent,
        color: "#0D9488",
        notes: `${guide.casEnzyme} guide bottom oligo (${guide.cloningOligos.vector}; PAM ${guide.pam}; RS2 ${guide.onTargetScore.toFixed(1)})`,
      };
      onAddPrimer(fwdPrimer);
      onAddPrimer(revPrimer);
    } else {
      const spacerPrimer: Primer = {
        id: `oligo-${guide.id}-${Date.now()}`,
        name: baseName,
        sequence: guide.spacer,
        start: guide.start,
        end: guide.end,
        strand: guide.strand,
        gcPercent: guide.gcPercent,
        color: "#14B8A6",
        notes: `${guide.casEnzyme} protospacer (PAM ${guide.pam}; RS2 ${guide.onTargetScore.toFixed(1)})`,
      };
      onAddPrimer(spacerPrimer);
    }

    setAddedOligoGuideId(guide.id);
    setTimeout(
      () => setAddedOligoGuideId((prev) => (prev === guide.id ? null : prev)),
      1600
    );
  };

  const handleTogglePinGuide = (guide: CrisprGuide) => {
    const existing = construct.crisprGuides ?? [];
    const alreadyPinned = existing.some((g) => g.id === guide.id);
    const nextGuides = alreadyPinned
      ? existing.filter((g) => g.id !== guide.id)
      : [...existing, guide];
    onUpdateConstruct(
      {
        ...construct,
        crisprGuides: nextGuides,
        metadata: { ...construct.metadata, updatedAt: new Date().toISOString() },
      },
      alreadyPinned
        ? `Unpinned ${guide.casEnzyme} guide at bp ${guide.cutPosition + 1}`
        : `Pinned ${guide.casEnzyme} guide at bp ${guide.cutPosition + 1}`
    );
  };

  const handleSaveTopGuides = () => {
    onUpdateConstruct(
      {
        ...construct,
        crisprGuides: crisprResult.guides.slice(0, 12),
        metadata: { ...construct.metadata, updatedAt: new Date().toISOString() },
      },
      `Pinned top ${Math.min(12, crisprResult.guides.length)} ${casEnzyme} guides`
    );
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const scoreColor = (score: number) => {
    if (score >= 65) return "bg-emerald-500";
    if (score >= 45) return "bg-amber-500";
    return "bg-rose-500";
  };

  const scoreTextColor = (score: number) => {
    if (score >= 65) return p.isDark ? "text-emerald-300" : "text-emerald-700";
    if (score >= 45) return p.isDark ? "text-amber-300" : "text-amber-800";
    return p.isDark ? "text-rose-300" : "text-rose-700";
  };

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {/* Header & Designer Controls */}
      <div className={`border-b ${p.border} px-3 py-2.5 space-y-2`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Crosshair
              className={`h-3.5 w-3.5 shrink-0 ${
                p.isDark ? "text-teal-400" : "text-teal-700"
              }`}
            />
            <span className="truncate text-xs font-semibold tracking-tight">
              CRISPR gRNA Designer
            </span>
            <MetricHelpPopover
              title="Doench RS2 & Construct-Local Specificity"
              body={SCIENTIFIC_HELP.crispr}
              theme={theme}
            />
          </div>
          {crisprResult.guides.length > 0 && (
            <button
              type="button"
              onClick={handleSaveTopGuides}
              className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
              title="Attach top guides to construct map"
            >
              {savedNotice ? (
                <Check
                  className={`h-3 w-3 ${
                    p.isDark ? "text-emerald-400" : "text-emerald-700"
                  }`}
                />
              ) : (
                <Save className="h-3 w-3" />
              )}
              {savedNotice ? "Saved" : "Pin Top"}
            </button>
          )}
        </div>

        {/* Cas Enzyme Selector Pills */}
        <div className="flex flex-wrap gap-1">
          {CAS_LIST.map((cas) => (
            <button
              key={cas}
              type="button"
              onClick={() => handleSelectCas(cas)}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors ${
                casEnzyme === cas ? p.chipActive : p.chipInactive
              }`}
            >
              {cas}
            </button>
          ))}
        </div>

        <div
          className={`flex items-center justify-between text-[11px] font-mono ${p.textMuted}`}
        >
          <span>
            PAM: <strong className={p.textPrimary}>{casSpec.pam}</strong> (
            {casSpec.pamSide === "3_prime" ? "3'" : "5'"})
          </span>
          <span>Spacer: {casSpec.spacerLength} nt</span>
        </div>

        {/* Target & Cloning Vector Dropdowns */}
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label
              htmlFor="crispr-target-region"
              className={`mb-0.5 block text-[11px] ${p.textMuted}`}
            >
              Target Region
            </label>
            <select
              id="crispr-target-region"
              value={targetMode}
              onChange={(e) => setTargetMode(e.target.value)}
              className={`w-full rounded-md px-2 py-1 text-[11px] ${p.input}`}
            >
              <option value="auto">
                Auto ({selection ? "Selection" : "Primary CDS / Full"})
              </option>
              {selection && (
                <option value="selection">
                  Selection ({selection.start + 1}..{selection.end})
                </option>
              )}
              <option value="full">Full Construct</option>
              {construct.features.map((f) => (
                <option key={f.id} value={`featureId:${f.id}`}>
                  {f.name} ({f.type})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="crispr-cloning-vector"
              className={`mb-0.5 block text-[11px] ${p.textMuted}`}
            >
              Cloning Vector
            </label>
            <select
              id="crispr-cloning-vector"
              value={cloningVector}
              onChange={(e) =>
                setCloningVector(e.target.value as CloningVectorChoice)
              }
              className={`w-full rounded-md px-2 py-1 text-[11px] ${p.input}`}
            >
              {casEnzyme === "Cas12a" && (
                <option value="cas12a_default">
                  Cas12a Default (pY010 BsmBI)
                </option>
              )}
              <option value="pX330_BbsI">pX330 (BbsI)</option>
              <option value="lentiCRISPRv2_BsmBI">lentiCRISPRv2 (BsmBI)</option>
              <option value="none">None (Spacer Only)</option>
            </select>
          </div>
        </div>

        {/* GC & Poly-T Filters */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-[11px] ${p.border} ${p.surface}`}
        >
          <div className="flex items-center gap-1 font-mono tabular-nums">
            <span className={p.textMuted}>GC%</span>
            <input
              type="number"
              aria-label="Minimum GC percentage"
              min={0}
              max={100}
              value={minGc}
              onChange={(e) => {
                const raw = Number(e.target.value);
                if (!Number.isNaN(raw)) {
                  setMinGc(Math.max(0, Math.min(100, raw)));
                }
              }}
              onBlur={() => {
                if (minGc > maxGc) setMaxGc(minGc);
              }}
              className={`w-11 rounded px-1 py-0.5 text-center text-[11px] ${p.input}`}
            />
            <span className={p.textMuted}>–</span>
            <input
              type="number"
              aria-label="Maximum GC percentage"
              min={0}
              max={100}
              value={maxGc}
              onChange={(e) => {
                const raw = Number(e.target.value);
                if (!Number.isNaN(raw)) {
                  setMaxGc(Math.max(0, Math.min(100, raw)));
                }
              }}
              onBlur={() => {
                if (maxGc < minGc) setMinGc(maxGc);
              }}
              className={`w-11 rounded px-1 py-0.5 text-center text-[11px] ${p.input}`}
            />
          </div>

          <label className="flex cursor-pointer items-center gap-1 select-none">
            <input
              type="checkbox"
              checked={excludePolyT}
              onChange={(e) => setExcludePolyT(e.target.checked)}
              className="h-3.5 w-3.5 accent-indigo-500"
            />
            <span>No TTTT</span>
          </label>

          <label className="flex cursor-pointer items-center gap-1 select-none">
            <input
              type="checkbox"
              checked={includeBaseEditing}
              onChange={(e) => setIncludeBaseEditing(e.target.checked)}
              className="h-3.5 w-3.5 accent-indigo-500"
            />
            <span>CBE/ABE</span>
          </label>
        </div>

        {gcBoundsInvalid && (
          <div
            className={`flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-[11px] ${
              p.isDark
                ? "border-amber-500/35 bg-amber-500/10 text-amber-300"
                : "border-amber-300 bg-amber-50 text-amber-800"
            }`}
          >
            <span>
              Min GC% ({minGc}%) exceeds Max GC% ({maxGc}%) — using swapped
              range.
            </span>
            <button
              type="button"
              onClick={() => {
                const lo = Math.min(minGc, maxGc);
                const hi = Math.max(minGc, maxGc);
                setMinGc(lo);
                setMaxGc(hi);
              }}
              className="shrink-0 underline font-semibold"
            >
              Swap
            </button>
          </div>
        )}

        <div
          className={`flex items-center justify-between text-[11px] font-mono tabular-nums ${p.textMuted}`}
        >
          <span>
            {crisprResult.guides.length} ranked /{" "}
            {crisprResult.totalCandidatesScanned} scanned
          </span>
          <span>
            Target {crisprResult.targetStart + 1}..{crisprResult.targetEnd} bp
          </span>
        </div>
      </div>

      {/* Guide Cards */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {crisprResult.warnings.map((w, i) => (
          <div
            key={i}
            className={`flex items-start gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] ${
              p.isDark
                ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                : "border-amber-300 bg-amber-50 text-amber-800"
            }`}
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{w}</span>
          </div>
        ))}

        {crisprResult.guides.map((guide, idx) => {
          const isCopied = copiedGuideId === guide.id;
          const isAddedOligo = addedOligoGuideId === guide.id;
          const isPinned = pinnedGuideIds.has(guide.id);
          const offTargetClean = guide.specificityScore >= 99;
          const beHits = guide.baseEditingHits ?? [];
          const fwdParts = guide.cloningOligos
            ? splitOligoHighlight(
                guide.cloningOligos.forward,
                guide.spacer.length,
                false
              )
            : null;
          const revParts = guide.cloningOligos
            ? splitOligoHighlight(
                guide.cloningOligos.reverse,
                guide.spacer.length,
                true
              )
            : null;

          return (
            <div
              key={guide.id}
              role="button"
              tabIndex={0}
              aria-label={`Guide #${idx + 1}, cut at ${guide.cutPosition + 1} bp, Doench RS2 ${guide.onTargetScore.toFixed(1)}`}
              onClick={() => onSelectRange(guide.start, guide.end)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectRange(guide.start, guide.end);
                }
              }}
              className={`cursor-pointer rounded-lg border p-2.5 space-y-2 transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500/50 ${p.border} ${p.surfaceElevated} ${p.surfaceHover}`}
            >
              {/* Top Row: Rank, Spacer + PAM, Strand */}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${p.badgeNeutral}`}
                    >
                      #{idx + 1}
                    </span>
                    {guide.strand === 1 ? (
                      <ArrowRight
                        className={`h-3 w-3 ${
                          p.isDark ? "text-emerald-400" : "text-emerald-700"
                        }`}
                      />
                    ) : (
                      <ArrowLeft
                        className={`h-3 w-3 ${
                          p.isDark ? "text-amber-400" : "text-amber-700"
                        }`}
                      />
                    )}
                    <span
                      className={`font-mono text-[11px] tabular-nums ${p.textMuted}`}
                    >
                      Cut {guide.cutPosition + 1} bp
                    </span>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-1 font-mono text-[11px] tracking-wide">
                    {casSpec.pamSide === "5_prime" && (
                      <span
                        className={`rounded px-1 py-0.5 text-[11px] font-bold ${
                          p.isDark
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {guide.pam}
                      </span>
                    )}
                    <span className="font-semibold break-all">
                      {guide.spacer}
                    </span>
                    {casSpec.pamSide === "3_prime" && (
                      <span
                        className={`rounded px-1 py-0.5 text-[11px] font-bold ${
                          p.isDark
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {guide.pam}
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleCopyOligos(guide);
                  }}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${p.buttonSecondary}`}
                  title="Copy annealed duplex cloning oligos"
                >
                  {isCopied ? (
                    <Check
                      className={`h-3 w-3 ${
                        p.isDark ? "text-emerald-400" : "text-emerald-700"
                      }`}
                    />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {isCopied ? "Copied" : "Copy"}
                </button>
              </div>

              {/* Doench RS2 On-Target Score Bar */}
              <div className="space-y-1">
                <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                  <span className={p.textMuted}>Doench RS2 On-Target</span>
                  <span
                    className={`font-bold ${scoreTextColor(guide.onTargetScore)}`}
                  >
                    {guide.onTargetScore.toFixed(1)} / 100
                  </span>
                </div>
                <div
                  className={`h-1.5 w-full overflow-hidden rounded-full ${
                    p.isDark ? "bg-white/10" : "bg-slate-200"
                  }`}
                >
                  <div
                    className={`h-full rounded-full ${scoreColor(guide.onTargetScore)}`}
                    style={{
                      width: `${Math.min(100, Math.max(4, guide.onTargetScore))}%`,
                    }}
                  />
                </div>
              </div>

              {/* Badges: Local Spec, GC%, Self-Comp, Poly-T */}
              <div className="flex flex-wrap items-center gap-1 font-mono text-[11px] tabular-nums">
                <span
                  className={`rounded px-1.5 py-0.5 ${
                    offTargetClean
                      ? p.isDark
                        ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                        : "bg-emerald-50 text-emerald-800 border border-emerald-200"
                      : p.isDark
                        ? "bg-amber-500/20 text-amber-300 border border-amber-500/35"
                        : "bg-amber-50 text-amber-800 border border-amber-200"
                  }`}
                  title="Construct-local specificity only (<=3 mismatches within this sequence); validate genome-wide before cellular editing."
                >
                  Local Spec:{" "}
                  {offTargetClean
                    ? "Unique (100)"
                    : guide.specificityScore.toFixed(0)}
                </span>
                <span className={`rounded px-1.5 py-0.5 ${p.badgeNeutral}`}>
                  GC {guide.gcPercent.toFixed(0)}%
                </span>
                {guide.selfComplementarityScore !== undefined && (
                  <span
                    className={`rounded px-1.5 py-0.5 ${
                      guide.selfComplementarityScore >= 36
                        ? p.isDark
                          ? "bg-amber-500/20 text-amber-300 border border-amber-500/35"
                          : "bg-amber-50 text-amber-800 border border-amber-200"
                        : p.badgeNeutral
                    }`}
                    title="Spacer hairpin / self-complementarity score (lower is better; >=36 indicates elevated secondary structure risk)"
                  >
                    Self-comp {guide.selfComplementarityScore.toFixed(0)}
                  </span>
                )}
                {guide.hasPolyT && (
                  <span
                    className={`rounded px-1.5 py-0.5 ${
                      p.isDark
                        ? "bg-rose-500/20 text-rose-300"
                        : "bg-rose-50 text-rose-800 border border-rose-200"
                    }`}
                  >
                    Poly-T
                  </span>
                )}
              </div>

              {/* Guide Notes */}
              {guide.notes && (
                <p
                  className={`text-[11px] leading-snug ${
                    p.isDark ? "text-amber-300/90" : "text-amber-800"
                  }`}
                >
                  {guide.notes}
                </p>
              )}

              {/* Interactive CBE / ABE Base Editing Window Pills */}
              {includeBaseEditing && beHits.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {beHits.slice(0, 5).map((hit, hi) => (
                    <button
                      key={hi}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectRange(
                          hit.constructPosition,
                          Math.min(
                            construct.sequence.length,
                            hit.constructPosition + 1
                          )
                        );
                      }}
                      title={`Jump to editable base at construct position ${hit.constructPosition + 1} bp`}
                      className={`cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums transition-opacity hover:opacity-85 ${
                        hit.editor === "CBE"
                          ? p.isDark
                            ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                            : "bg-cyan-50 text-cyan-800 border border-cyan-200"
                          : p.isDark
                            ? "bg-purple-500/15 text-purple-300 border border-purple-500/30"
                            : "bg-purple-50 text-purple-800 border border-purple-200"
                      }`}
                    >
                      {hit.editor} pos{hit.spacerPosition} ({hit.refBase}→
                      {hit.editedBase}
                      {hit.aaChange ? ` ${hit.aaChange}` : ""})
                    </button>
                  ))}
                </div>
              )}

              {/* Compact Cloning Oligo Preview with exact adapter & U6 G/C highlighting */}
              {guide.cloningOligos && fwdParts && revParts && (
                <div
                  className={`rounded border px-2 py-1 font-mono text-[11px] leading-relaxed ${p.borderSubtle} ${p.surface}`}
                >
                  <div className="truncate" title={guide.cloningOligos.forward}>
                    <span className={p.textMuted}>Top: </span>
                    {fwdParts.prefix && (
                      <span
                        className={
                          p.isDark
                            ? "font-semibold text-indigo-300"
                            : "font-semibold text-indigo-700"
                        }
                      >
                        {fwdParts.prefix}
                      </span>
                    )}
                    <span>{fwdParts.core}</span>
                  </div>
                  <div className="truncate" title={guide.cloningOligos.reverse}>
                    <span className={p.textMuted}>Bot: </span>
                    {revParts.prefix && (
                      <span
                        className={
                          p.isDark
                            ? "font-semibold text-teal-300"
                            : "font-semibold text-teal-700"
                        }
                      >
                        {revParts.prefix}
                      </span>
                    )}
                    <span>{revParts.core}</span>
                    {revParts.suffix && (
                      <span
                        className={
                          p.isDark
                            ? "font-semibold text-teal-300"
                            : "font-semibold text-teal-700"
                        }
                      >
                        {revParts.suffix}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Per-Guide Action Bar */}
              <div className="flex items-center justify-end gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleAddGuideToOligos(guide, idx);
                  }}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${p.buttonSecondary}`}
                  title="Add guide cloning oligos to construct primer/oligo list"
                >
                  {isAddedOligo ? (
                    <Check
                      className={`h-3 w-3 ${
                        p.isDark ? "text-emerald-400" : "text-emerald-700"
                      }`}
                    />
                  ) : (
                    <Plus className="h-3 w-3" />
                  )}
                  {isAddedOligo ? "Added" : "Add to Oligos"}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleTogglePinGuide(guide);
                  }}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    isPinned ? p.chipActive : p.buttonSecondary
                  }`}
                  title={
                    isPinned
                      ? "Unpin guide from construct map"
                      : "Pin this guide to construct map"
                  }
                >
                  <Pin className="h-3 w-3" />
                  {isPinned ? "Pinned" : "Pin"}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
