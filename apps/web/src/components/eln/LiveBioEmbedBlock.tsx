/**
 * LiveBioEmbedBlock — Pure React (zero dangerouslySetInnerHTML / innerHTML)
 * renderer for inline bio-embed tokens inside Split Notebook Markdown notes:
 * - `![[map:ConstructName]]`
 * - `![[verify:ConstructName]]`
 * - `![[gel:ConstructName:EcoRI,HindIII]]` / `|bench=...` / `|asset=...`
 * - `![[oligos:ConstructName]]`
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Dna,
  ExternalLink,
  FlaskConical,
  ImagePlus,
  Play,
  ShieldAlert,
  ShieldCheck,
  Thermometer,
} from "lucide-react";
import {
  type AlignmentVariant,
  type Construct,
  type DigestFragment,
  type Primer,
  type VerificationReport,
  calculateTm,
  findRestrictionSites,
  gcContent,
  normalizeOligoSequence,
  reverseComplement,
  simulateAgaroseGel,
  simulateDigest,
} from "@pstash/bio-core";
import {
  AgaroseGelCanvas,
  CircularMapCanvas,
  LinearMapCanvas,
  type FontPreset,
} from "../../canvas";
import { VerificationStatusIcon } from "../common";
import { getRailTheme } from "../vault/themeClasses";
import { formatBpLength, resolveVerificationStatus } from "../vault/types";
import type { InspectorTab } from "../panels/types";
import {
  findConstructForRef,
  isSafeRasterImageDataUrl,
  type BioEmbedSpec,
} from "./eln-utils";

export interface LiveBioEmbedBlockProps {
  spec: Exclude<BioEmbedSpec, { kind: "reaction" }>;
  constructs: Construct[];
  oligos: Primer[];
  activeEnzymes?: string[];
  verificationReports?: Record<string, VerificationReport>;
  theme: "dark" | "light";
  fontPreset?: FontPreset;
  colorBlindSafe?: boolean;
  onSelectConstruct?: (constructId: string) => void;
  onOpenConstructInStudio?: (constructId: string, inspectorTab?: InspectorTab) => void;
  onAttachBenchGel?: (rawEmbedToken: string, file: File) => Promise<void> | void;
  onCopyText?: (text: string, label?: string) => void;
  loadBenchGelAsset?: (assetPath: string) => Promise<string | null>;
}

function formatBandBp(bp: number): string {
  if (bp >= 1000) {
    return `${(bp / 1000).toFixed(bp >= 10_000 ? 1 : 2)} kb`;
  }
  return `${Math.round(bp)} bp`;
}

export const LiveBioEmbedBlock: React.FC<LiveBioEmbedBlockProps> = ({
  spec,
  constructs,
  oligos,
  activeEnzymes = ["EcoRI", "BamHI", "HindIII", "NotI", "XhoI", "BsaI"],
  verificationReports,
  theme,
  fontPreset,
  colorBlindSafe,
  onSelectConstruct,
  onOpenConstructInStudio,
  onAttachBenchGel,
  onCopyText,
  loadBenchGelAsset,
}) => {
  const t = getRailTheme(theme);
  const construct = useMemo(
    () => findConstructForRef(constructs, spec.constructName),
    [constructs, spec.constructName],
  );

  const [copiedOligos, setCopiedOligos] = useState(false);
  const [gelRunTrigger, setGelRunTrigger] = useState(0);
  const [isDroppingGel, setIsDroppingGel] = useState(false);
  const [attachingGel, setAttachingGel] = useState(false);
  const [gelError, setGelError] = useState<string | null>(null);
  const [benchImageUrl, setBenchImageUrl] = useState<string | null>(() =>
    spec.kind === "gel" && spec.benchAsset && isSafeRasterImageDataUrl(spec.benchAsset)
      ? spec.benchAsset
      : null,
  );
  const gelFileInputRef = useRef<HTMLInputElement | null>(null);

  const benchAssetRef = spec.kind === "gel" ? spec.benchAsset : undefined;
  useEffect(() => {
    if (!benchAssetRef) {
      setBenchImageUrl(null);
      return;
    }
    if (isSafeRasterImageDataUrl(benchAssetRef)) {
      setBenchImageUrl(benchAssetRef);
      return;
    }
    let cancelled = false;
    if (loadBenchGelAsset) {
      void loadBenchGelAsset(benchAssetRef)
        .then((resolved) => {
          if (!cancelled) {
            setBenchImageUrl(
              resolved && isSafeRasterImageDataUrl(resolved) ? resolved : null,
            );
          }
        })
        .catch(() => {
          if (!cancelled) setBenchImageUrl(null);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [benchAssetRef, loadBenchGelAsset]);

  // Cut sites for embedded map
  const mapCutSites = useMemo(() => {
    if (spec.kind !== "map" || !construct || construct.moleculeType === "protein") {
      return [];
    }
    try {
      return findRestrictionSites(construct, {
        enzymeNames: activeEnzymes.length > 0 ? activeEnzymes : undefined,
        uniqueOnly: true,
        includeBlocked: true,
      });
    } catch {
      return [];
    }
  }, [spec.kind, construct, activeEnzymes]);

  // Gel simulation for `gel` embed
  const gelData = useMemo(() => {
    if (spec.kind !== "gel" || !construct || construct.moleculeType === "protein") {
      return null;
    }
    const enzymes =
      spec.enzymes.length > 0 ? spec.enzymes : ["EcoRI", "HindIII"];
    try {
      const digestFragments = simulateDigest(construct, enzymes);
      const fragmentsByLane: Record<string, DigestFragment[]> = {
        "embed-digest": digestFragments,
      };
      const simulation = simulateAgaroseGel(
        [
          {
            id: "embed-uncut",
            label: "Uncut",
            kind: "undigested",
            construct,
          },
          {
            id: "embed-digest",
            label: enzymes.join("+"),
            kind: "digest",
            construct,
            enzymes,
            fragments: digestFragments,
          },
        ],
        { agarosePercent: 1.0, includeLadder: true },
      );
      return { enzymes, digestFragments, fragmentsByLane, simulation };
    } catch {
      return null;
    }
  }, [spec, construct]);

  // Bound + matching oligos for `oligos` embed
  const constructOligos = useMemo(() => {
    if (spec.kind !== "oligos" || !construct) return [];
    const seen = new Set<string>();
    const list: Primer[] = [];

    const addIfUnique = (p: Primer) => {
      const key = `${p.name.trim().toLowerCase()}|${p.sequence.toUpperCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (p.tm !== undefined && p.gcPercent !== undefined) {
        list.push(p);
        return;
      }
      const clean = normalizeOligoSequence(p.sequence).replace(/[^ACGTU]/g, "");
      if (clean.length >= 2) {
        const tm = calculateTm(clean, { polymerase: "q5" });
        list.push({
          ...p,
          tm: Number(tm.tm.toFixed(1)),
          gcPercent: Number(tm.gcPercent.toFixed(1)),
        });
      } else {
        list.push(p);
      }
    };

    for (const p of construct.primers) addIfUnique(p);

    const upperSeq = construct.sequence.toUpperCase();
    const searchSpace =
      construct.topology === "circular" && upperSeq.length > 0
        ? upperSeq + upperSeq.slice(0, Math.min(80, upperSeq.length))
        : upperSeq;
    const targetNameLower = construct.name.toLowerCase();

    for (const o of oligos) {
      const clean = normalizeOligoSequence(o.sequence).replace(/[^ACGTU]/g, "");
      const anchor = clean.length >= 16 ? clean.slice(-16) : clean;
      const anchorRc = anchor.length >= 14 ? reverseComplement(anchor) : "";
      const notesMatch = Boolean(o.notes?.toLowerCase().includes(targetNameLower));
      const seqMatch =
        anchor.length >= 14 &&
        (searchSpace.includes(anchor) || searchSpace.includes(anchorRc));
      if (notesMatch || seqMatch) {
        addIfUnique(o);
      }
    }

    return list;
  }, [spec.kind, construct, oligos]);

  if (!construct) {
    return (
      <div
        className={`my-2.5 rounded-lg border border-dashed px-3 py-2.5 text-xs ${
          t.isDark
            ? "border-amber-400/35 bg-amber-500/10 text-amber-200"
            : "border-amber-300 bg-amber-50 text-amber-900"
        }`}
      >
        <div className="flex items-center gap-2 font-medium">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>
            Embed <code className="font-mono">{spec.raw}</code>: construct &ldquo;
            {spec.constructName}&rdquo; not found in current vault.
          </span>
        </div>
      </div>
    );
  }

  const cardShell = `my-3 overflow-hidden rounded-xl border transition-colors ${
    t.isDark
      ? "border-white/12 bg-[#12151E]/90"
      : "border-slate-200 bg-white shadow-2xs"
  }`;

  const headerShell = `flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 ${
    t.isDark ? "border-white/10 bg-[#0E1118]/80" : "border-slate-200 bg-slate-50/90"
  }`;

  // --------------------------------------------------------------------------
  // 1. Live Construct Map Embed (`![[map:ConstructName]]`)
  // --------------------------------------------------------------------------
  if (spec.kind === "map") {
    const status = resolveVerificationStatus(construct);
    const gc =
      construct.moleculeType === "protein" ? null : gcContent(construct.sequence);
    const report = verificationReports?.[construct.id] ?? null;

    return (
      <div className={cardShell} data-bio-embed="map">
        <div className={headerShell}>
          <div className="flex min-w-0 items-center gap-2">
            <Dna
              className={`h-3.5 w-3.5 shrink-0 ${
                t.isDark ? "text-cyan-300" : "text-indigo-600"
              }`}
            />
            <button
              type="button"
              onClick={() => onSelectConstruct?.(construct.id)}
              className={`truncate text-xs font-semibold hover:underline cursor-pointer ${t.textPrimary}`}
            >
              {construct.name}
            </button>
            <span className={`font-mono text-[11px] tabular-nums ${t.textMuted}`}>
              {formatBpLength(construct)} · {construct.topology}
              {gc !== null ? ` · ${gc.toFixed(1)}% GC` : ""}
            </span>
            <VerificationStatusIcon status={status} isDark={t.isDark} size="xs" />
          </div>

          <div className="flex items-center gap-1.5">
            {onSelectConstruct && (
              <button
                type="button"
                onClick={() => onSelectConstruct(construct.id)}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
              >
                Focus
              </button>
            )}
            {onOpenConstructInStudio && (
              <button
                type="button"
                onClick={() => onOpenConstructInStudio(construct.id)}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${t.buttonPrimary}`}
              >
                <ExternalLink className="h-3 w-3" />
                Open in Studio
              </button>
            )}
          </div>
        </div>

        {construct.moleculeType !== "protein" && construct.sequence.length > 0 && (
          <div
            onClick={() => onSelectConstruct?.(construct.id)}
            className="cursor-pointer"
          >
            {construct.topology === "circular" ? (
              <CircularMapCanvas
                construct={construct}
                cutSites={mapCutSites}
                verification={report}
                theme={theme}
                fontPreset={fontPreset}
                colorBlindSafe={colorBlindSafe}
                showEnzymes
                uniqueCuttersOnly
                showPrimers
                showLabels
                showVerificationRing={Boolean(report)}
                showZoomControls={false}
                className="h-[225px] w-full"
              />
            ) : (
              <LinearMapCanvas
                construct={construct}
                cutSites={mapCutSites}
                theme={theme}
                fontPreset={fontPreset}
                colorBlindSafe={colorBlindSafe}
                showEnzymes
                uniqueCuttersOnly
                showPrimers
                className="h-[175px] w-full"
              />
            )}
          </div>
        )}

        {construct.features.length > 0 && (
          <div
            className={`flex flex-wrap items-center gap-1 border-t px-3 py-2 ${t.borderSubtle}`}
          >
            {construct.features.slice(0, 8).map((feat) => (
              <span
                key={feat.id}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] ${
                  t.isDark
                    ? "bg-white/[0.05] text-slate-200"
                    : "bg-slate-100 text-slate-700"
                }`}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: feat.color || "#6366F1" }}
                />
                <span className="truncate max-w-[120px]">{feat.name}</span>
              </span>
            ))}
            {construct.features.length > 8 && (
              <span className={`font-mono text-[10.5px] ${t.textMuted}`}>
                +{construct.features.length - 8} more
              </span>
            )}
          </div>
        )}
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // 2. Live Verification QC Embed (`![[verify:ConstructName]]`)
  // --------------------------------------------------------------------------
  if (spec.kind === "verify") {
    const report = verificationReports?.[construct.id] ?? null;
    const status = report ? report.status : resolveVerificationStatus(construct);

    const dedupVariants = new Map<string, AlignmentVariant>();
    const variants: AlignmentVariant[] = report
      ? report.variants
      : (() => {
          for (const a of construct.alignments) {
            for (const v of a.variants) {
              const key = `${v.refPos}:${v.refEnd}:${v.type}:${v.refBase}:${v.readBase}`;
              if (!dedupVariants.has(key)) dedupVariants.set(key, v);
            }
          }
          return Array.from(dedupVariants.values());
        })();

    const readCount = report
      ? report.alignments.length
      : construct.alignments.length;
    const coveragePercent = report
      ? report.coveragePercent
      : construct.alignments.length > 0 && construct.sequence.length > 0
        ? Math.min(
            100,
            (construct.alignments.reduce((acc, a) => acc + a.alignedLength, 0) /
              construct.sequence.length) *
              100,
          )
        : 0;

    const isVerified = status === "verified";
    const isMismatches = status === "mismatches";

    return (
      <div className={cardShell} data-bio-embed="verify">
        <div className={headerShell}>
          <div className="flex items-center gap-2 min-w-0">
            {isVerified ? (
              <CheckCircle2
                className={`h-3.5 w-3.5 shrink-0 ${
                  t.isDark ? "text-emerald-400" : "text-emerald-700"
                }`}
              />
            ) : isMismatches ? (
              <ShieldAlert
                className={`h-3.5 w-3.5 shrink-0 ${
                  t.isDark ? "text-rose-400" : "text-rose-700"
                }`}
              />
            ) : (
              <ShieldCheck
                className={`h-3.5 w-3.5 shrink-0 ${
                  t.isDark ? "text-amber-400" : "text-amber-700"
                }`}
              />
            )}
            <button
              type="button"
              onClick={() => onSelectConstruct?.(construct.id)}
              className={`truncate text-xs font-semibold hover:underline cursor-pointer ${t.textPrimary}`}
            >
              Verification QC · {construct.name}
            </button>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                isVerified
                  ? t.isDark
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-emerald-100 text-emerald-800"
                  : isMismatches
                    ? t.isDark
                      ? "bg-rose-500/20 text-rose-300"
                      : "bg-rose-100 text-rose-800"
                    : t.isDark
                      ? "bg-amber-500/20 text-amber-300"
                      : "bg-amber-100 text-amber-800"
              }`}
            >
              {isVerified
                ? "VERIFIED"
                : isMismatches
                  ? "MISMATCHES"
                  : status === "insufficient_coverage"
                    ? "LOW COVERAGE"
                    : "UNVERIFIED"}
            </span>
          </div>

          {onOpenConstructInStudio && (
            <button
              type="button"
              onClick={() => onOpenConstructInStudio(construct.id, "verify")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
            >
              <ExternalLink className="h-3 w-3" />
              Open Verify
            </button>
          )}
        </div>

        <div className="space-y-2 px-3 py-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
            <span className={t.textSecondary}>
              {readCount} aligned read{readCount === 1 ? "" : "s"} ·{" "}
              {variants.length} variant{variants.length === 1 ? "" : "s"}
            </span>
            <span className={`font-semibold ${t.textPrimary}`}>
              {coveragePercent.toFixed(1)}% coverage
            </span>
          </div>

          <div
            className={`h-1.5 w-full overflow-hidden rounded-full ${
              t.isDark ? "bg-white/10" : "bg-slate-200"
            }`}
          >
            <div
              className={`h-full rounded-full ${
                isVerified
                  ? "bg-emerald-500"
                  : isMismatches
                    ? "bg-rose-500"
                    : "bg-amber-500"
              }`}
              style={{ width: `${Math.min(100, Math.max(2, coveragePercent))}%` }}
            />
          </div>

          {report?.summary && (
            <p className={`text-[11px] ${t.textMuted}`}>{report.summary}</p>
          )}

          {variants.length > 0 && (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {variants.slice(0, 6).map((v) => (
                <span
                  key={v.id}
                  className={`rounded border px-1.5 py-0.5 font-mono text-[10.5px] ${
                    v.impact === "missense" ||
                    v.impact === "nonsense" ||
                    v.impact === "frameshift"
                      ? t.isDark
                        ? "border-rose-500/35 bg-rose-500/15 text-rose-200"
                        : "border-rose-200 bg-rose-50 text-rose-800"
                      : t.isDark
                        ? "border-white/10 bg-white/[0.05] text-slate-300"
                        : "border-slate-200 bg-slate-100 text-slate-700"
                  }`}
                >
                  bp {v.refPos + 1} {v.refBase || "—"}→{v.readBase || "—"}
                  {v.aaChange ? ` (${v.aaChange})` : ""}
                </span>
              ))}
              {variants.length > 6 && (
                <span className={`px-1 text-[10.5px] ${t.textMuted}`}>
                  +{variants.length - 6} more
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // 3. Virtual Digest Gel + Side-by-Side Bench Gel Photo (`![[gel:...]]`)
  // --------------------------------------------------------------------------
  if (spec.kind === "gel") {
    const handleGelFile = async (file: File) => {
      if (!onAttachBenchGel) return;
      setGelError(null);
      setAttachingGel(true);
      try {
        await onAttachBenchGel(spec.raw, file);
      } catch (err) {
        setGelError(err instanceof Error ? err.message : String(err));
      } finally {
        setAttachingGel(false);
      }
    };

    const hasBenchPhoto = Boolean(spec.benchAsset);

    return (
      <div
        className={`${cardShell} ${
          isDroppingGel ? "ring-2 ring-cyan-400/70" : ""
        }`}
        data-bio-embed="gel"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setIsDroppingGel(true);
          }
        }}
        onDragLeave={() => setIsDroppingGel(false)}
        onDrop={(e) => {
          if (e.dataTransfer.files?.length) {
            e.preventDefault();
            e.stopPropagation();
            setIsDroppingGel(false);
            void handleGelFile(e.dataTransfer.files[0]);
          }
        }}
      >
        <div className={headerShell}>
          <div className="flex min-w-0 items-center gap-2">
            <FlaskConical
              className={`h-3.5 w-3.5 shrink-0 ${
                t.isDark ? "text-cyan-300" : "text-cyan-700"
              }`}
            />
            <button
              type="button"
              onClick={() => onSelectConstruct?.(construct.id)}
              className={`truncate text-xs font-semibold hover:underline cursor-pointer ${t.textPrimary}`}
            >
              Digest Gel · {construct.name}
            </button>
            {gelData && (
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] ${
                  t.isDark
                    ? "bg-cyan-500/15 text-cyan-200"
                    : "bg-cyan-50 text-cyan-800 border border-cyan-200"
                }`}
              >
                {gelData.enzymes.join(" + ")}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <input
              ref={gelFileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void handleGelFile(file);
              }}
            />
            {gelData && (
              <button
                type="button"
                onClick={() => setGelRunTrigger((n) => n + 1)}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
              >
                <Play className="h-3 w-3" />
                Run
              </button>
            )}
            {onAttachBenchGel && (
              <button
                type="button"
                disabled={attachingGel}
                onClick={() => gelFileInputRef.current?.click()}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer disabled:opacity-50 ${t.buttonSecondary}`}
                title="Attach bench gel .png / .jpg / .webp photo side-by-side"
              >
                <ImagePlus className="h-3 w-3" />
                {attachingGel
                  ? "Saving..."
                  : hasBenchPhoto
                    ? "Replace Gel Photo"
                    : "Attach Bench Gel"}
              </button>
            )}
            {onOpenConstructInStudio && (
              <button
                type="button"
                onClick={() => onOpenConstructInStudio(construct.id, "gel")}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
              >
                <ExternalLink className="h-3 w-3" />
                Gel Tab
              </button>
            )}
          </div>
        </div>

        {gelError && (
          <div
            className={`border-b px-3 py-1.5 text-[11px] ${
              t.isDark
                ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                : "border-rose-200 bg-rose-50 text-rose-700"
            }`}
          >
            {gelError}
          </div>
        )}

        {gelData ? (
          <div className="p-2.5 space-y-2">
            <div
              className={
                hasBenchPhoto ? "grid grid-cols-1 sm:grid-cols-2 gap-2.5" : ""
              }
            >
              <div className="overflow-hidden rounded-lg border border-white/10">
                <AgaroseGelCanvas
                  simulation={gelData.simulation}
                  fragmentsByLane={gelData.fragmentsByLane}
                  theme={theme}
                  fontPreset={fontPreset}
                  colorBlindSafe={colorBlindSafe}
                  runTrigger={gelRunTrigger}
                  className="h-[210px] w-full"
                />
              </div>

              {hasBenchPhoto && (
                <div
                  className={`flex flex-col overflow-hidden rounded-lg border ${t.border}`}
                >
                  <div
                    className={`flex items-center justify-between border-b px-2 py-1 text-[10.5px] font-medium ${t.borderSubtle} ${t.textMuted}`}
                  >
                    <span>Wet-Lab Bench Gel Photo</span>
                    <span className="truncate max-w-[160px] font-mono">
                      {spec.benchAsset?.startsWith("data:")
                        ? "Embedded PNG/JPG"
                        : spec.benchAsset}
                    </span>
                  </div>
                  <div className="flex h-[182px] items-center justify-center bg-black/90 p-1">
                    {benchImageUrl && isSafeRasterImageDataUrl(benchImageUrl) ? (
                      <img
                        src={benchImageUrl}
                        alt={`Bench gel for ${construct.name}`}
                        className="max-h-full max-w-full object-contain"
                      />
                    ) : (
                      <span className="text-[11px] text-slate-400">
                        {spec.benchAsset}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className={`font-medium ${t.textMuted}`}>Expected bands:</span>
              {gelData.digestFragments
                .slice()
                .sort((a, b) => b.length - a.length)
                .map((frag) => (
                  <span
                    key={`${frag.index}-${frag.start}-${frag.end}`}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums ${
                      t.isDark
                        ? "bg-white/[0.06] text-slate-200"
                        : "bg-slate-100 text-slate-800"
                    }`}
                  >
                    {formatBandBp(frag.length)} ({frag.length.toLocaleString()} bp)
                  </span>
                ))}
            </div>
          </div>
        ) : (
          <div className={`px-3 py-3 text-xs ${t.textMuted}`}>
            Digest gel unavailable for {construct.moleculeType} construct.
          </div>
        )}
      </div>
    );
  }

  // --------------------------------------------------------------------------
  // 4. Oligo Order Table Embed (`![[oligos:ConstructName]]`)
  // --------------------------------------------------------------------------
  const handleCopyTsv = () => {
    const header = "Name\tStrand\tSequence (5'->3')\tLength\tTm (C)\tGC%";
    const rows = constructOligos.map((p) =>
      [
        p.name,
        p.strand === 1 ? "F" : "R",
        p.sequence.toUpperCase(),
        `${p.sequence.length} nt`,
        p.tm !== undefined ? p.tm.toFixed(1) : "",
        p.gcPercent !== undefined ? p.gcPercent.toFixed(1) : "",
      ].join("\t"),
    );
    const tsv = [header, ...rows].join("\n");
    if (onCopyText) {
      onCopyText(tsv, `${construct.name} Oligos (TSV)`);
    } else if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(tsv);
    }
    setCopiedOligos(true);
    setTimeout(() => setCopiedOligos(false), 1600);
  };

  return (
    <div className={cardShell} data-bio-embed="oligos">
      <div className={headerShell}>
        <div className="flex min-w-0 items-center gap-2">
          <Thermometer
            className={`h-3.5 w-3.5 shrink-0 ${
              t.isDark ? "text-teal-300" : "text-teal-700"
            }`}
          />
          <button
            type="button"
            onClick={() => onSelectConstruct?.(construct.id)}
            className={`truncate text-xs font-semibold hover:underline cursor-pointer ${t.textPrimary}`}
          >
            Oligos · {construct.name} ({constructOligos.length})
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {constructOligos.length > 0 && (
            <button
              type="button"
              onClick={handleCopyTsv}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
            >
              {copiedOligos ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {copiedOligos ? "Copied TSV" : "Copy TSV"}
            </button>
          )}
          {onOpenConstructInStudio && (
            <button
              type="button"
              onClick={() => onOpenConstructInStudio(construct.id, "primers")}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
            >
              <ExternalLink className="h-3 w-3" />
              Primers
            </button>
          )}
        </div>
      </div>

      {constructOligos.length === 0 ? (
        <div className={`px-3 py-3 text-[11px] ${t.textMuted}`}>
          No bound primers or matching library oligos found for{" "}
          <strong>{construct.name}</strong>.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[11px]">
            <thead>
              <tr
                className={`border-b text-[10.5px] uppercase tracking-wider ${
                  t.isDark
                    ? "border-white/10 bg-white/[0.03] text-slate-400"
                    : "border-slate-200 bg-slate-50 text-slate-600"
                }`}
              >
                <th className="px-3 py-1.5">Primer</th>
                <th className="px-2 py-1.5">5&prime;→3&prime; Sequence</th>
                <th className="px-2 py-1.5 text-right">Len</th>
                <th className="px-2 py-1.5 text-right">Tm</th>
                <th className="px-3 py-1.5 text-right">GC%</th>
              </tr>
            </thead>
            <tbody className={`divide-y ${t.divider}`}>
              {constructOligos.map((primer) => (
                <tr key={primer.id}>
                  <td className={`px-3 py-1.5 font-medium whitespace-nowrap ${t.textPrimary}`}>
                    <span
                      className={`mr-1.5 inline-block rounded px-1 font-mono text-[10px] font-bold ${
                        primer.strand === 1
                          ? t.isDark
                            ? "bg-teal-500/20 text-teal-300"
                            : "bg-teal-100 text-teal-800"
                          : t.isDark
                            ? "bg-indigo-500/20 text-indigo-300"
                            : "bg-indigo-100 text-indigo-800"
                      }`}
                    >
                      {primer.strand === 1 ? "F" : "R"}
                    </span>
                    {primer.name}
                  </td>
                  <td className="px-2 py-1.5 font-mono text-[10.5px] select-all break-all">
                    {primer.sequence.toUpperCase()}
                  </td>
                  <td className={`px-2 py-1.5 text-right font-mono tabular-nums ${t.textMuted}`}>
                    {primer.sequence.length} nt
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums font-medium">
                    {primer.tm !== undefined ? `${primer.tm.toFixed(1)}°C` : "—"}
                  </td>
                  <td className={`px-3 py-1.5 text-right font-mono tabular-nums ${t.textMuted}`}>
                    {primer.gcPercent !== undefined ? `${primer.gcPercent.toFixed(0)}%` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
