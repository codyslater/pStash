import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Crosshair,
  Save,
} from "lucide-react";
import {
  designCrisprGuides,
  type CasEnzymeType,
  type CrisprGuide,
} from "@crackgene/bio-core";
import { CAS_ENZYMES } from "@crackgene/bio-data";
import type { InspectorPanelProps } from "./types";
import { copyToClipboard, getPanelPalette } from "./panelTheme";

const CAS_LIST: CasEnzymeType[] = [
  "SpCas9",
  "SaCas9",
  "Cas12a",
  "SpRY",
  "xCas9",
];

type CloningVectorChoice = "pX330_BbsI" | "lentiCRISPRv2_BsmBI" | "none";

export const CrisprPanel: React.FC<InspectorPanelProps> = ({
  construct,
  selection,
  theme,
  onSelectRange,
  onUpdateConstruct,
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
  const [savedNotice, setSavedNotice] = useState(false);

  const casSpec = CAS_ENZYMES[casEnzyme];

  const crisprResult = useMemo(() => {
    const opts: Parameters<typeof designCrisprGuides>[1] = {
      casEnzyme,
      minGcPercent: minGc,
      maxGcPercent: maxGc,
      excludePolyT,
      includeBaseEditing,
      cloningVector,
      maxGuides: 30,
    };

    if (targetMode === "selection" && selection && selection.end !== selection.start) {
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
          opts.targetFeatureName = defaultCds.name;
        }
      }
    } else if (targetMode.startsWith("feature:")) {
      opts.targetFeatureName = targetMode.slice("feature:".length);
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

  const handleSaveTopGuides = () => {
    onUpdateConstruct({
      ...construct,
      crisprGuides: crisprResult.guides.slice(0, 12),
      metadata: { ...construct.metadata, updatedAt: new Date().toISOString() },
    });
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const scoreColor = (score: number) => {
    if (score >= 65) return "bg-emerald-400";
    if (score >= 45) return "bg-amber-400";
    return "bg-rose-400";
  };

  const scoreTextColor = (score: number) => {
    if (score >= 65) return p.isDark ? "text-emerald-300" : "text-emerald-700";
    if (score >= 45) return p.isDark ? "text-amber-300" : "text-amber-700";
    return p.isDark ? "text-rose-300" : "text-rose-700";
  };

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {/* Header & Designer Controls */}
      <div className={`border-b ${p.border} px-3 py-2.5 space-y-2`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Crosshair className="h-3.5 w-3.5 text-teal-400" />
            <span className="text-xs font-semibold tracking-tight">
              CRISPR gRNA Designer
            </span>
          </div>
          {crisprResult.guides.length > 0 && (
            <button
              type="button"
              onClick={handleSaveTopGuides}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium ${p.buttonSecondary}`}
              title="Attach top guides to construct map"
            >
              {savedNotice ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Save className="h-3 w-3" />
              )}
              {savedNotice ? "Saved" : "Pin to Map"}
            </button>
          )}
        </div>

        {/* Cas Enzyme Selector Pills */}
        <div className="flex flex-wrap gap-1">
          {CAS_LIST.map((cas) => (
            <button
              key={cas}
              type="button"
              onClick={() => setCasEnzyme(cas)}
              className={`rounded-md px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                casEnzyme === cas ? p.chipActive : p.chipInactive
              }`}
            >
              {cas}
            </button>
          ))}
        </div>

        <div className={`flex items-center justify-between text-[10px] font-mono ${p.textMuted}`}>
          <span>
            PAM: <strong className={p.textPrimary}>{casSpec.pam}</strong> (
            {casSpec.pamSide === "3_prime" ? "3'" : "5'"})
          </span>
          <span>Spacer: {casSpec.spacerLength} nt</span>
        </div>

        {/* Target & Cloning Vector Dropdowns */}
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className={`mb-0.5 block text-[10px] ${p.textMuted}`}>
              Target Region
            </label>
            <select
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
                <option key={f.id} value={`feature:${f.name}`}>
                  {f.name} ({f.type})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={`mb-0.5 block text-[10px] ${p.textMuted}`}>
              Cloning Vector
            </label>
            <select
              value={cloningVector}
              onChange={(e) =>
                setCloningVector(e.target.value as CloningVectorChoice)
              }
              className={`w-full rounded-md px-2 py-1 text-[11px] ${p.input}`}
            >
              <option value="pX330_BbsI">pX330 (BbsI)</option>
              <option value="lentiCRISPRv2_BsmBI">lentiCRISPRv2 (BsmBI)</option>
              <option value="none">None (Spacer Only)</option>
            </select>
          </div>
        </div>

        {/* GC & Poly-T Filters */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-[10.5px] ${p.border} ${p.surface}`}
        >
          <div className="flex items-center gap-1 font-mono tabular-nums">
            <span className={p.textMuted}>GC%</span>
            <input
              type="number"
              min={0}
              max={maxGc}
              value={minGc}
              onChange={(e) => setMinGc(Number(e.target.value))}
              className={`w-11 rounded px-1 py-0.5 text-center text-[10.5px] ${p.input}`}
            />
            <span className={p.textMuted}>–</span>
            <input
              type="number"
              min={minGc}
              max={100}
              value={maxGc}
              onChange={(e) => setMaxGc(Number(e.target.value))}
              className={`w-11 rounded px-1 py-0.5 text-center text-[10.5px] ${p.input}`}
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

        <div className={`flex items-center justify-between text-[10px] font-mono tabular-nums ${p.textMuted}`}>
          <span>
            {crisprResult.guides.length} ranked / {crisprResult.totalCandidatesScanned} scanned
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
                : "border-amber-200 bg-amber-50 text-amber-800"
            }`}
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{w}</span>
          </div>
        ))}

        {crisprResult.guides.map((guide, idx) => {
          const isCopied = copiedGuideId === guide.id;
          const offTargetClean = guide.specificityScore >= 99;
          const beHits = guide.baseEditingHits ?? [];

          return (
            <div
              key={guide.id}
              onClick={() => onSelectRange(guide.start, guide.end)}
              className={`cursor-pointer rounded-lg border p-2.5 space-y-2 transition-colors ${p.border} ${p.surfaceElevated} ${p.surfaceHover}`}
            >
              {/* Top Row: Rank, Spacer + PAM, Strand */}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] font-bold tabular-nums ${p.badgeNeutral}`}
                    >
                      #{idx + 1}
                    </span>
                    {guide.strand === 1 ? (
                      <ArrowRight className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <ArrowLeft className="h-3 w-3 text-amber-400" />
                    )}
                    <span className={`font-mono text-[10px] tabular-nums ${p.textMuted}`}>
                      Cut {guide.cutPosition + 1} bp
                    </span>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-1 font-mono text-[11px] tracking-wide">
                    {casSpec.pamSide === "5_prime" && (
                      <span
                        className={`rounded px-1 py-0.5 text-[10px] font-bold ${
                          p.isDark
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {guide.pam}
                      </span>
                    )}
                    <span className="font-semibold break-all">{guide.spacer}</span>
                    {casSpec.pamSide === "3_prime" && (
                      <span
                        className={`rounded px-1 py-0.5 text-[10px] font-bold ${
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
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[10px] font-medium ${p.buttonSecondary}`}
                  title="Copy annealed duplex cloning oligos"
                >
                  {isCopied ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {isCopied ? "Copied" : "Copy Oligos"}
                </button>
              </div>

              {/* Doench RS2 On-Target Score Bar */}
              <div className="space-y-1">
                <div className="flex items-center justify-between font-mono text-[10px] tabular-nums">
                  <span className={p.textMuted}>Doench RS2 On-Target</span>
                  <span className={`font-bold ${scoreTextColor(guide.onTargetScore)}`}>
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
                    style={{ width: `${Math.min(100, Math.max(4, guide.onTargetScore))}%` }}
                  />
                </div>
              </div>

              {/* Badges: Off-target, GC%, Poly-T */}
              <div className="flex flex-wrap items-center gap-1 font-mono text-[10px] tabular-nums">
                <span
                  className={`rounded px-1.5 py-0.5 ${
                    offTargetClean
                      ? p.isDark
                        ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                        : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                      : p.isDark
                        ? "bg-amber-500/20 text-amber-300 border border-amber-500/35"
                        : "bg-amber-50 text-amber-700 border border-amber-200"
                  }`}
                >
                  Off-target: {offTargetClean ? "Unique (100)" : `Spec ${guide.specificityScore.toFixed(0)}`}
                </span>
                <span className={`rounded px-1.5 py-0.5 ${p.badgeNeutral}`}>
                  GC {guide.gcPercent.toFixed(0)}%
                </span>
                {guide.hasPolyT && (
                  <span
                    className={`rounded px-1.5 py-0.5 ${
                      p.isDark
                        ? "bg-rose-500/20 text-rose-300"
                        : "bg-rose-50 text-rose-700"
                    }`}
                  >
                    Poly-T
                  </span>
                )}
              </div>

              {/* CBE / ABE Base Editing Window Highlights */}
              {includeBaseEditing && beHits.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {beHits.slice(0, 5).map((hit, hi) => (
                    <span
                      key={hi}
                      className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] tabular-nums ${
                        hit.editor === "CBE"
                          ? p.isDark
                            ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                            : "bg-cyan-50 text-cyan-700 border border-cyan-200"
                          : p.isDark
                            ? "bg-purple-500/15 text-purple-300 border border-purple-500/30"
                            : "bg-purple-50 text-purple-700 border border-purple-200"
                      }`}
                    >
                      {hit.editor} pos{hit.spacerPosition} ({hit.refBase}→{hit.editedBase}
                      {hit.aaChange ? ` ${hit.aaChange}` : ""})
                    </span>
                  ))}
                </div>
              )}

              {/* Compact Cloning Oligo Preview */}
              {guide.cloningOligos && (
                <div
                  className={`rounded border px-2 py-1 font-mono text-[9.5px] leading-relaxed ${p.borderSubtle} ${p.surface}`}
                >
                  <div className="truncate">
                    <span className={p.textMuted}>Top: </span>
                    <span className="text-indigo-400">
                      {guide.cloningOligos.forward.slice(0, 4)}
                    </span>
                    <span>{guide.cloningOligos.forward.slice(4)}</span>
                  </div>
                  <div className="truncate">
                    <span className={p.textMuted}>Bot: </span>
                    <span className="text-teal-400">
                      {guide.cloningOligos.reverse.slice(0, 4)}
                    </span>
                    <span>{guide.cloningOligos.reverse.slice(4)}</span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
