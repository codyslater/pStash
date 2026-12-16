import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  PROTEASE_CATALOG,
  analyzeProtein,
  computeChargeTitrationCurve,
  computeHydropathyProfile,
  digestProteinWithProteases,
  predictSecondaryStructure,
  sliceCircular,
  translateDna,
  translateFeature,
  translateSixFrames,
  type Feature,
  type ProteaseId,
} from "@pstash/bio-core";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Image as ImageIcon,
  Scissors,
} from "lucide-react";
import { ProteinCanvas, type ProteinCanvasHandle } from "../../canvas";
import type { InspectorPanelProps } from "./types";
import {
  copyToClipboard,
  downloadDataUrl,
  downloadTextFile,
  getFeatureSpan,
  getPanelPalette,
  isDnaConstruct,
} from "./panelTheme";

const ALL_PROTEASE_IDS: ProteaseId[] = [
  "TEV",
  "HRV_3C",
  "Thrombin",
  "Factor_Xa",
  "Enterokinase",
  "Trypsin",
  "Chymotrypsin",
  "Lys_C",
  "Asp_N",
];

const SDS_LADDER_KDA = [250, 150, 100, 75, 50, 37, 25, 20, 15, 10];

function sdsMigrationFraction(kda: number): number {
  const minKda = 8;
  const maxKda = 260;
  const clamped = Math.max(minKda, Math.min(maxKda, kda));
  const frac =
    (Math.log10(maxKda) - Math.log10(clamped)) /
    (Math.log10(maxKda) - Math.log10(minKda));
  return Math.max(0.05, Math.min(0.95, frac));
}

function findLongestOrf(seq: string): {
  aa: string;
  frame: number;
} {
  const six = translateSixFrames(seq, { includeStopSymbol: true });
  let bestAa = "";
  let bestFrame = 1;
  for (const fr of six.frames) {
    const chunks = fr.protein.split("*");
    for (const chunk of chunks) {
      const mIdx = chunk.indexOf("M");
      const candidate = mIdx >= 0 ? chunk.slice(mIdx) : chunk;
      if (candidate.length > bestAa.length) {
        bestAa = candidate;
        bestFrame = fr.frame;
      }
    }
  }
  return { aa: bestAa, frame: bestFrame };
}

export const ProteinPanel: React.FC<InspectorPanelProps> = ({
  construct,
  selection,
  theme,
  colorBlindSafe,
  onSelectRange,
}) => {
  const p = getPanelPalette(theme);
  const canvasRef = useRef<ProteinCanvasHandle | null>(null);

  const isProteinConstruct = construct.moleculeType === "protein";
  const isDna = isDnaConstruct(construct);

  const codingFeatures = useMemo(() => {
    if (!isDna) return [] as Array<{ feature: Feature; aa: string }>;
    const priorityTypes = new Set(["CDS", "reporter", "gene", "tag"]);
    const candidates = construct.features.filter((f) => priorityTypes.has(f.type));
    const sorted = [...candidates].sort((a, b) => {
      const aPri = a.type === "CDS" || a.type === "reporter" ? 0 : 1;
      const bPri = b.type === "CDS" || b.type === "reporter" ? 0 : 1;
      return aPri - bPri;
    });
    return sorted
      .map((feature) => ({
        feature,
        aa: translateFeature(construct, feature, {
          stopAtFirstStop: true,
          includeStopSymbol: false,
        }).replace(/[^ACDEFGHIKLMNPQRSTVWY]/gi, ""),
      }))
      .filter((item) => item.aa.length >= 3);
  }, [construct, isDna]);

  const [sourceKey, setSourceKey] = useState<string>("auto");
  const [kdWindow, setKdWindow] = useState<number>(9);
  const [selectedProteases, setSelectedProteases] = useState<ProteaseId[]>([
    "TEV",
    "HRV_3C",
    "Thrombin",
    "Trypsin",
  ]);
  const [copiedAa, setCopiedAa] = useState(false);

  useEffect(() => {
    setSourceKey("auto");
    setCopiedAa(false);
  }, [construct.id]);

  const resolvedSource = useMemo<{
    label: string;
    aaSeq: string;
    feature?: Feature;
  }>(() => {
    if (isProteinConstruct) {
      return {
        label: construct.name,
        aaSeq: construct.sequence.toUpperCase().replace(/[^ACDEFGHIKLMNPQRSTVWY]/g, ""),
      };
    }
    if (!isDna) {
      return { label: construct.name, aaSeq: "" };
    }

    if (sourceKey === "selection" && selection && Math.abs(selection.end - selection.start) >= 9) {
      const dna = sliceCircular(
        construct.sequence,
        selection.start,
        selection.end,
        construct.topology,
      );
      const aa = translateDna(dna, { stopAtFirstStop: false, includeStopSymbol: false }).replace(
        /[^ACDEFGHIKLMNPQRSTVWY]/gi,
        "",
      );
      return {
        label: `Selection (${selection.start + 1}..${selection.end})`,
        aaSeq: aa,
      };
    }

    if (sourceKey.startsWith("feat:")) {
      const fid = sourceKey.slice(5);
      const match = codingFeatures.find((c) => c.feature.id === fid);
      if (match) {
        return {
          label: `${match.feature.name} (${match.feature.type})`,
          aaSeq: match.aa,
          feature: match.feature,
        };
      }
    }

    if (sourceKey === "longest_orf") {
      const orf = findLongestOrf(construct.sequence);
      return {
        label: `Longest 6-Frame ORF (Frame ${orf.frame > 0 ? `+${orf.frame}` : orf.frame})`,
        aaSeq: orf.aa,
      };
    }

    // Auto: prefer first CDS/reporter feature, else selection, else longest 6-frame ORF
    if (codingFeatures.length > 0) {
      const first = codingFeatures[0];
      return {
        label: `${first.feature.name} (${first.feature.type})`,
        aaSeq: first.aa,
        feature: first.feature,
      };
    }
    if (selection && Math.abs(selection.end - selection.start) >= 9) {
      const dna = sliceCircular(
        construct.sequence,
        selection.start,
        selection.end,
        construct.topology,
      );
      return {
        label: `Selection (${selection.start + 1}..${selection.end})`,
        aaSeq: translateDna(dna, { stopAtFirstStop: false, includeStopSymbol: false }).replace(
          /[^ACDEFGHIKLMNPQRSTVWY]/gi,
          "",
        ),
      };
    }
    const orf = findLongestOrf(construct.sequence);
    return {
      label: `Longest 6-Frame ORF (Frame ${orf.frame > 0 ? `+${orf.frame}` : orf.frame})`,
      aaSeq: orf.aa,
    };
  }, [isProteinConstruct, isDna, construct, sourceKey, selection, codingFeatures]);

  const aaSeq = resolvedSource.aaSeq;

  const analysis = useMemo(() => analyzeProtein(aaSeq), [aaSeq]);
  const hydropathy = useMemo(
    () => computeHydropathyProfile(aaSeq, kdWindow),
    [aaSeq, kdWindow],
  );
  const secondary = useMemo(() => predictSecondaryStructure(aaSeq), [aaSeq]);
  const titration = useMemo(() => computeChargeTitrationCurve(aaSeq), [aaSeq]);
  const digest = useMemo(
    () => digestProteinWithProteases(aaSeq, selectedProteases),
    [aaSeq, selectedProteases],
  );

  const toggleProtease = (pid: ProteaseId) => {
    setSelectedProteases((prev) =>
      prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid],
    );
  };

  const handleCopyAa = async () => {
    if (!aaSeq) return;
    await copyToClipboard(aaSeq);
    setCopiedAa(true);
    setTimeout(() => setCopiedAa(false), 1500);
  };

  const handleExportFasta = () => {
    if (!aaSeq) return;
    const header = `>${resolvedSource.label.replace(/\s+/g, "_")} | ${aaSeq.length} aa | MW=${analysis.molecularWeightKda.toFixed(2)} kDa | pI=${analysis.isoelectricPoint.toFixed(2)}`;
    const wrapped = aaSeq.match(/.{1,60}/g)?.join("\n") ?? aaSeq;
    const slug = construct.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    downloadTextFile(`${header}\n${wrapped}\n`, `${slug}_protein.fasta`, "text/plain;charset=utf-8");
  };

  const handleExportPng = () => {
    const dataUrl = canvasRef.current?.exportPng();
    if (!dataUrl) return;
    const slug = construct.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    downloadDataUrl(dataUrl, `${slug}_protein_tracks.png`);
  };

  const handleCanvasResidueClick = (aaIndex: number) => {
    if (!resolvedSource.feature) return;
    const span = getFeatureSpan(resolvedSource.feature, construct.sequence.length);
    if (resolvedSource.feature.strand === -1) {
      const ntEnd = Math.max(0, span.end - aaIndex * 3);
      const ntStart = Math.max(0, ntEnd - 3);
      onSelectRange(ntStart, ntEnd);
    } else {
      const ntStart = (span.start + aaIndex * 3) % Math.max(1, construct.sequence.length);
      const ntEnd = Math.min(construct.sequence.length, ntStart + 3);
      onSelectRange(ntStart, ntEnd);
    }
  };

  const phQuickPoints = useMemo(() => {
    const byPh = new Map(titration.map((pt) => [pt.ph, pt.netCharge]));
    return [4.0, 7.0, 7.5, 9.0].map((ph) => ({
      ph,
      charge: byPh.get(ph) ?? 0,
    }));
  }, [titration]);

  const titrationSvgPath = useMemo(() => {
    if (titration.length === 0) return { path: "", zeroY: 28, minC: -1, maxC: 1 };
    const charges = titration.map((pt) => pt.netCharge);
    const maxAbs = Math.max(5, ...charges.map((c) => Math.abs(c)));
    const w = 260;
    const h = 56;
    const padX = 8;
    const padY = 6;
    const plotW = w - padX * 2;
    const plotH = h - padY * 2;
    const toX = (ph: number) => padX + ((ph - 2) / 10) * plotW;
    const toY = (c: number) => padY + ((maxAbs - c) / (2 * maxAbs)) * plotH;
    const path = titration
      .map((pt, i) => `${i === 0 ? "M" : "L"}${toX(pt.ph).toFixed(1)},${toY(pt.netCharge).toFixed(1)}`)
      .join(" ");
    return { path, zeroY: toY(0), minC: -maxAbs, maxC: maxAbs };
  }, [titration]);

  if (!isProteinConstruct && !isDna) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-center">
        <div className={`rounded-xl border p-4 text-xs ${p.border} ${p.surface}`}>
          <AlertTriangle className="mx-auto mb-2 h-5 w-5 text-amber-400" />
          <p className="font-semibold">Protein Studio requires a Protein or DNA construct</p>
          <p className={`mt-1 text-[11px] ${p.textMuted}`}>
            Switch to a protein sequence or a dsDNA construct containing coding regions.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {/* Header */}
      <div className={`border-b ${p.border} px-3 py-2.5 space-y-2`}>
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <Activity
              className={`h-3.5 w-3.5 shrink-0 ${p.isDark ? "text-rose-400" : "text-rose-600"}`}
            />
            <span className="truncate text-xs font-semibold tracking-tight">
              Protein Studio
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={!aaSeq}
              onClick={handleCopyAa}
              className={`cg-press inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium disabled:opacity-40 cursor-pointer ${p.buttonSecondary}`}
              title="Copy amino acid sequence"
            >
              {copiedAa ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
              AA
            </button>
            <button
              type="button"
              disabled={!aaSeq}
              onClick={handleExportFasta}
              className={`cg-press inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium disabled:opacity-40 cursor-pointer ${p.buttonSecondary}`}
              title="Export protein FASTA"
            >
              <Download className="h-3 w-3" />
              FASTA
            </button>
            <button
              type="button"
              disabled={!aaSeq}
              onClick={handleExportPng}
              className={`cg-press inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium disabled:opacity-40 cursor-pointer ${p.buttonSecondary}`}
              title="Export biophysical track PNG"
            >
              <ImageIcon className="h-3 w-3" />
              PNG
            </button>
          </div>
        </div>

        {/* Target CDS / Protein Selector */}
        {isDna ? (
          <div className="space-y-1">
            <label
              htmlFor="protein-studio-source"
              className={`block text-[11px] ${p.textMuted}`}
            >
              Translated CDS / Region
            </label>
            <select
              id="protein-studio-source"
              value={sourceKey}
              onChange={(e) => setSourceKey(e.target.value)}
              className={`w-full rounded-md px-2 py-1 text-[11px] ${p.input}`}
            >
              <option value="auto">
                Auto ({codingFeatures[0] ? `${codingFeatures[0].feature.name} · ${codingFeatures[0].aa.length} aa` : "Longest 6-frame ORF"})
              </option>
              {codingFeatures.map(({ feature, aa }) => (
                <option key={feature.id} value={`feat:${feature.id}`}>
                  {feature.name} ({feature.type} · {aa.length} aa)
                </option>
              ))}
              {selection && Math.abs(selection.end - selection.start) >= 9 && (
                <option value="selection">
                  Current Selection ({selection.start + 1}..{selection.end})
                </option>
              )}
              <option value="longest_orf">Longest 6-Frame ORF</option>
            </select>
          </div>
        ) : (
          <div className={`text-[11px] truncate ${p.textMuted}`}>
            Direct protein construct:{" "}
            <strong className={p.textPrimary}>{construct.name}</strong> ({aaSeq.length} aa)
          </div>
        )}
      </div>

      {/* Main Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {aaSeq.length === 0 ? (
          <div className={`rounded-xl border p-4 text-center space-y-1.5 ${p.border} ${p.surface}`}>
            <AlertTriangle className="mx-auto h-5 w-5 text-amber-400" />
            <p className="text-xs font-semibold">No Translatable Sequence Found</p>
            <p className={`text-[11px] leading-relaxed ${p.textMuted}`}>
              Annotate a CDS feature or highlight a DNA range (&ge;9 bp) on the map to analyze its encoded protein.
            </p>
          </div>
        ) : (
          <>
            {/* Status Badges */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  analysis.isStable
                    ? p.isDark
                      ? "bg-emerald-500/15 border-emerald-400/35 text-emerald-300"
                      : "bg-emerald-50 border-emerald-300 text-emerald-800"
                    : p.isDark
                      ? "bg-amber-500/15 border-amber-400/35 text-amber-300"
                      : "bg-amber-50 border-amber-300 text-amber-900"
                }`}
              >
                <CheckCircle2 className="h-3 w-3" />
                {analysis.isStable ? "Stable" : "Unstable"} (II {analysis.instabilityIndex.toFixed(1)})
              </span>
              {hydropathy.transmembraneHelices.length > 0 && (
                <span
                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                    p.isDark
                      ? "bg-amber-500/15 border-amber-400/35 text-amber-200"
                      : "bg-amber-50 border-amber-300 text-amber-900"
                  }`}
                >
                  {hydropathy.transmembraneHelices.length} TM Helix
                  {hydropathy.transmembraneHelices.length > 1 ? "es" : ""}
                </span>
              )}
              {hydropathy.hasSignalPeptideHeuristic && (
                <span
                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                    p.isDark
                      ? "bg-cyan-500/15 border-cyan-400/35 text-cyan-200"
                      : "bg-cyan-50 border-cyan-300 text-cyan-800"
                  }`}
                >
                  Signal Peptide
                </span>
              )}
            </div>

            {/* Biophysical Summary Grid */}
            <div className="grid grid-cols-2 gap-1.5">
              <div className={`rounded-lg border px-2.5 py-1.5 ${p.border} ${p.surface}`}>
                <div className={`text-[10.5px] uppercase tracking-wider ${p.textMuted}`}>
                  MW / Length
                </div>
                <div className="font-mono text-xs font-semibold tabular-nums">
                  {analysis.molecularWeightKda.toFixed(2)} kDa
                </div>
                <div className={`font-mono text-[10.5px] tabular-nums ${p.textMuted}`}>
                  {analysis.length} aa · {analysis.molecularWeightDa.toLocaleString()} Da
                </div>
              </div>

              <div className={`rounded-lg border px-2.5 py-1.5 ${p.border} ${p.surface}`}>
                <div className={`text-[10.5px] uppercase tracking-wider ${p.textMuted}`}>
                  pI / Charge (7.4)
                </div>
                <div className="font-mono text-xs font-semibold tabular-nums">
                  pI {analysis.isoelectricPoint.toFixed(2)}
                </div>
                <div className={`font-mono text-[10.5px] tabular-nums ${p.textMuted}`}>
                  Net {analysis.chargeAtPh74 >= 0 ? "+" : ""}
                  {analysis.chargeAtPh74.toFixed(2)}
                </div>
              </div>

              <div className={`rounded-lg border px-2.5 py-1.5 ${p.border} ${p.surface}`}>
                <div className={`text-[10.5px] uppercase tracking-wider ${p.textMuted}`}>
                  Extinction ε280
                </div>
                <div className="font-mono text-xs font-semibold tabular-nums">
                  {analysis.extinctionCoeffReduced.toLocaleString()} M⁻¹cm⁻¹
                </div>
                <div className={`font-mono text-[10.5px] tabular-nums ${p.textMuted}`}>
                  Abs 0.1%: {analysis.abs01PercentReduced.toFixed(2)} (ox{" "}
                  {analysis.extinctionCoeffOxidized.toLocaleString()})
                </div>
              </div>

              <div className={`rounded-lg border px-2.5 py-1.5 ${p.border} ${p.surface}`}>
                <div className={`text-[10.5px] uppercase tracking-wider ${p.textMuted}`}>
                  GRAVY / Aliphatic
                </div>
                <div className="font-mono text-xs font-semibold tabular-nums">
                  {analysis.gravy >= 0 ? "+" : ""}
                  {analysis.gravy.toFixed(3)}
                </div>
                <div className={`font-mono text-[10.5px] tabular-nums ${p.textMuted}`}>
                  Aliphatic {analysis.aliphaticIndex.toFixed(1)} · Aro{" "}
                  {(analysis.aromaticity * 100).toFixed(1)}%
                </div>
              </div>
            </div>

            {/* Retina ProteinCanvas */}
            <div className={`rounded-lg border overflow-hidden ${p.border} ${p.surface}`}>
              <div className={`flex items-center justify-between border-b px-2.5 py-1.5 ${p.border}`}>
                <span className={`text-[11px] font-semibold ${p.textSecondary}`}>
                  Biophysical Tracks
                </span>
                <div className="flex items-center gap-1">
                  <span className={`text-[10.5px] ${p.textMuted}`}>Window:</span>
                  {[7, 9, 15, 19].map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setKdWindow(w)}
                      className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] cursor-pointer ${
                        kdWindow === w ? p.chipActive : p.chipInactive
                      }`}
                    >
                      {w}
                    </button>
                  ))}
                </div>
              </div>

              <ProteinCanvas
                ref={canvasRef}
                sequence={aaSeq}
                hydropathy={hydropathy}
                secondaryStructure={secondary}
                proteaseCuts={digest.cuts}
                theme={theme}
                colorBlindSafe={colorBlindSafe}
                height={224}
                onResidueClick={handleCanvasResidueClick}
              />

              <div className={`flex items-center justify-between border-t px-2.5 py-1 text-[10.5px] font-mono tabular-nums ${p.border} ${p.textMuted}`}>
                <span>α-Helix {(secondary.helixFraction * 100).toFixed(0)}%</span>
                <span>β-Sheet {(secondary.sheetFraction * 100).toFixed(0)}%</span>
                <span>Coil {(secondary.coilFraction * 100).toFixed(0)}%</span>
              </div>
            </div>

            {/* pH 2–12 Charge Titration Summary */}
            <div className={`rounded-lg border p-2.5 space-y-2 ${p.border} ${p.surface}`}>
              <div className="flex items-center justify-between">
                <span className={`text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
                  pH 2–12 Charge Titration
                </span>
                <span className={`font-mono text-[11px] ${p.textPrimary}`}>
                  pI = {analysis.isoelectricPoint.toFixed(2)}
                </span>
              </div>
              <svg
                viewBox="0 0 260 56"
                className={`w-full h-14 rounded border ${p.border} ${
                  p.isDark ? "bg-[#0B0D12]" : "bg-white"
                }`}
                aria-label="pH 2 to 12 net charge titration curve"
              >
                <line
                  x1="8"
                  y1={titrationSvgPath.zeroY}
                  x2="252"
                  y2={titrationSvgPath.zeroY}
                  stroke={p.isDark ? "rgba(148,163,184,0.3)" : "rgba(100,116,139,0.35)"}
                  strokeDasharray="3 3"
                  strokeWidth="1"
                />
                {titrationSvgPath.path && (
                  <path
                    d={titrationSvgPath.path}
                    fill="none"
                    stroke={p.isDark ? "#22D3EE" : "#4F46E5"}
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                )}
              </svg>
              <div className="grid grid-cols-4 gap-1 font-mono text-[10.5px] tabular-nums">
                {phQuickPoints.map((pt) => (
                  <div
                    key={pt.ph}
                    className={`rounded border px-1.5 py-1 text-center ${p.border} ${p.surfaceElevated}`}
                  >
                    <div className={p.textMuted}>pH {pt.ph}</div>
                    <div className="font-semibold">
                      {pt.charge >= 0 ? "+" : ""}
                      {pt.charge.toFixed(1)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Interactive Protease Digest & Virtual SDS-PAGE */}
            <div className={`rounded-lg border p-2.5 space-y-2.5 ${p.border} ${p.surface}`}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <Scissors
                    className={`h-3.5 w-3.5 ${p.isDark ? "text-emerald-400" : "text-emerald-700"}`}
                  />
                  <span className={`text-[11px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
                    Protease Digest &amp; SDS-PAGE
                  </span>
                </div>
                <span className={`font-mono text-[11px] ${p.textMuted}`}>
                  {digest.cuts.length} cut{digest.cuts.length === 1 ? "" : "s"}
                </span>
              </div>

              <div className="flex flex-wrap gap-1">
                {ALL_PROTEASE_IDS.map((pid) => {
                  const spec = PROTEASE_CATALOG[pid];
                  const active = selectedProteases.includes(pid);
                  return (
                    <button
                      key={pid}
                      type="button"
                      onClick={() => toggleProtease(pid)}
                      title={`${spec.name} (${spec.recognition})`}
                      className={`rounded px-1.5 py-0.5 text-[11px] font-medium cursor-pointer transition-colors ${
                        active ? p.chipActive : p.chipInactive
                      }`}
                    >
                      {pid.replace("_", " ")}
                    </button>
                  );
                })}
              </div>

              {/* Virtual SDS-PAGE kDa Strip */}
              <div
                className={`rounded-md border p-2 ${p.border} ${
                  p.isDark ? "bg-[#080A0F]" : "bg-slate-50"
                }`}
              >
                <div className="mb-1 flex items-center justify-between font-mono text-[10px] text-slate-400">
                  <span>Ladder (kDa)</span>
                  <span>Uncut</span>
                  <span>Digest ({digest.fragments.length})</span>
                </div>
                <div className="relative h-32 grid grid-cols-3 gap-2">
                  {/* Ladder lane */}
                  <div className="relative border-r border-white/10 pr-1">
                    {SDS_LADDER_KDA.map((kda) => {
                      const topPct = sdsMigrationFraction(kda) * 100;
                      return (
                        <div
                          key={kda}
                          style={{ top: `${topPct}%` }}
                          className="absolute left-0 right-1 -translate-y-1/2 flex items-center justify-between"
                        >
                          <span className={`font-mono text-[9px] tabular-nums ${p.textMuted}`}>
                            {kda}
                          </span>
                          <span
                            className={`h-[2px] w-7 rounded-full ${
                              p.isDark ? "bg-slate-400/75" : "bg-slate-600/80"
                            }`}
                          />
                        </div>
                      );
                    })}
                  </div>

                  {/* Uncut lane */}
                  <div className="relative border-r border-white/10">
                    <div
                      style={{
                        top: `${sdsMigrationFraction(analysis.molecularWeightKda) * 100}%`,
                      }}
                      title={`Uncut: ${analysis.molecularWeightKda.toFixed(2)} kDa`}
                      className={`absolute left-2 right-2 h-1 -translate-y-1/2 rounded-full ${
                        p.isDark
                          ? "bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.6)]"
                          : "bg-indigo-700"
                      }`}
                    />
                  </div>

                  {/* Digested fragments lane */}
                  <div className="relative">
                    {digest.fragments.slice(0, 24).map((frag, idx) => (
                      <div
                        key={`${frag.start}-${frag.end}-${idx}`}
                        style={{
                          top: `${sdsMigrationFraction(frag.molecularWeightKda) * 100}%`,
                        }}
                        title={`${frag.start + 1}..${frag.end} (${frag.length} aa · ${frag.molecularWeightKda.toFixed(2)} kDa)`}
                        className={`absolute left-2 right-2 h-[3px] -translate-y-1/2 rounded-full ${
                          p.isDark
                            ? "bg-emerald-400 shadow-[0_0_5px_rgba(52,211,153,0.55)]"
                            : "bg-emerald-700"
                        }`}
                      />
                    ))}
                  </div>
                </div>
              </div>

              {/* Cleavage Fragments Table */}
              <div className={`rounded border overflow-hidden ${p.border}`}>
                <table className="w-full text-left border-collapse font-mono text-[10.5px] tabular-nums">
                  <thead>
                    <tr className={`border-b ${p.border} ${p.surfaceElevated} ${p.textMuted}`}>
                      <th className="py-1 px-2">#</th>
                      <th className="py-1 px-2">Range</th>
                      <th className="py-1 px-2 text-right">Len</th>
                      <th className="py-1 px-2 text-right">MW</th>
                    </tr>
                  </thead>
                  <tbody className={`divide-y ${p.divider}`}>
                    {digest.fragments.slice(0, 18).map((frag, idx) => (
                      <tr key={`${frag.start}-${idx}`}>
                        <td className="py-1 px-2">{idx + 1}</td>
                        <td className="py-1 px-2">
                          {frag.start + 1}..{frag.end}
                        </td>
                        <td className="py-1 px-2 text-right">{frag.length} aa</td>
                        <td className="py-1 px-2 text-right font-semibold">
                          {frag.molecularWeightKda.toFixed(2)} kDa
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {digest.fragments.length > 18 && (
                  <div className={`px-2 py-1 text-[10.5px] ${p.textMuted}`}>
                    Showing 18 of {digest.fragments.length} cleavage fragments
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
