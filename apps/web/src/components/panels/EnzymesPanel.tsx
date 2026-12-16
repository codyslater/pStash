import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Eye,
  EyeOff,
  FlaskConical,
  Scissors,
  Search,
  X,
} from "lucide-react";
import {
  checkDoubleDigestCompatibility,
  findRestrictionSites,
  type CutSite,
  type MethylationState,
} from "@crackgene/bio-core";
import {
  ENZYME_SETS,
  REBASE_ENZYME_MAP,
  type RestrictionEnzyme,
} from "@crackgene/bio-data";
import type { InspectorPanelProps } from "./types";
import { getPanelPalette } from "./panelTheme";

export interface EnzymesPanelProps extends InspectorPanelProps {
  onSimulateDigestInGel?: (enzymes: string[]) => void;
}

type PresetSetId =
  | "common"
  | "unique"
  | "golden_gate"
  | "six_cutters"
  | "eight_cutters"
  | `custom:${string}`;

interface EnzymeGroupSummary {
  name: string;
  def?: RestrictionEnzyme;
  sites: CutSite[];
  activeCuts: number;
  blockedCuts: number;
  warnings: Set<"dam" | "dcm" | "cpg">;
}

export const EnzymesPanel: React.FC<EnzymesPanelProps> = ({
  construct,
  theme,
  activeEnzymes,
  customEnzymeSets,
  onSelectRange,
  onUpdateConstruct,
  onSelectEnzymes,
  onSimulateDigestInGel,
}) => {
  const p = getPanelPalette(theme);
  const [activeSet, setActiveSet] = useState<PresetSetId>("unique");
  const [query, setQuery] = useState("");
  const [onlyCutters, setOnlyCutters] = useState(true);

  const methylation: MethylationState = construct.metadata.methylation ?? {
    dam: true,
    dcm: true,
    cpg: false,
  };

  // Resolve enzyme list for the selected set tab
  const candidateEnzymeNames = useMemo<string[] | undefined>(() => {
    if (activeSet === "common") return ENZYME_SETS.common;
    if (activeSet === "unique") return undefined; // scan all REBASE, filter to 1 active cut
    if (activeSet === "golden_gate") return ENZYME_SETS.golden_gate;
    if (activeSet === "six_cutters") return ENZYME_SETS.six_cutters;
    if (activeSet === "eight_cutters") return ENZYME_SETS.eight_cutters;
    if (activeSet.startsWith("custom:")) {
      const id = activeSet.slice("custom:".length);
      const found = customEnzymeSets?.find((s) => s.id === id);
      return found?.enzymes ?? [];
    }
    return ENZYME_SETS.common;
  }, [activeSet, customEnzymeSets]);

  // Scan construct live whenever sequence, topology, methylation, or set changes
  const cutSites = useMemo(() => {
    return findRestrictionSites(construct, {
      enzymeNames: candidateEnzymeNames,
      includeBlocked: true,
      includeNicking: true,
      methylationOverride: methylation,
    });
  }, [construct, candidateEnzymeNames, methylation]);

  const enzymeSummaries = useMemo<EnzymeGroupSummary[]>(() => {
    const byName = new Map<string, EnzymeGroupSummary>();

    // Seed candidate enzymes so 0-cutters can be shown when `onlyCutters === false`
    if (candidateEnzymeNames) {
      for (const name of candidateEnzymeNames) {
        const def = REBASE_ENZYME_MAP[name];
        const key = def?.name ?? name;
        if (!byName.has(key)) {
          byName.set(key, {
            name: key,
            def,
            sites: [],
            activeCuts: 0,
            blockedCuts: 0,
            warnings: new Set(),
          });
        }
      }
    }

    for (const site of cutSites) {
      let entry = byName.get(site.enzymeName);
      if (!entry) {
        entry = {
          name: site.enzymeName,
          def: REBASE_ENZYME_MAP[site.enzymeName],
          sites: [],
          activeCuts: 0,
          blockedCuts: 0,
          warnings: new Set(),
        };
        byName.set(site.enzymeName, entry);
      }
      entry.sites.push(site);
      if (site.methylationBlocked) {
        entry.blockedCuts += 1;
      } else {
        entry.activeCuts += 1;
      }
      for (const w of site.methylationWarnings) {
        entry.warnings.add(w);
      }
    }

    let list = Array.from(byName.values());

    if (activeSet === "unique") {
      list = list.filter((e) => e.activeCuts === 1);
    } else if (onlyCutters) {
      list = list.filter((e) => e.sites.length > 0);
    }

    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          (e.def?.recognitionSeq.toLowerCase().includes(q) ?? false)
      );
    }

    list.sort((a, b) => {
      // Unique cutters first, then ascending cut count, then alphabetical
      const aRank = a.activeCuts === 1 ? 0 : a.activeCuts > 1 ? 1 : 2;
      const bRank = b.activeCuts === 1 ? 0 : b.activeCuts > 1 ? 1 : 2;
      if (aRank !== bRank) return aRank - bRank;
      if (a.activeCuts !== b.activeCuts) return a.activeCuts - b.activeCuts;
      return a.name.localeCompare(b.name);
    });

    return list;
  }, [cutSites, candidateEnzymeNames, activeSet, onlyCutters, query]);

  const activeSetLookup = useMemo(() => new Set(activeEnzymes), [activeEnzymes]);

  const toggleEnzyme = (name: string) => {
    if (activeSetLookup.has(name)) {
      onSelectEnzymes(activeEnzymes.filter((e) => e !== name));
    } else {
      onSelectEnzymes([...activeEnzymes, name]);
    }
  };

  const toggleMethylation = (key: keyof MethylationState) => {
    const next: MethylationState = {
      ...methylation,
      [key]: !methylation[key],
    };
    onUpdateConstruct({
      ...construct,
      metadata: {
        ...construct.metadata,
        methylation: next,
        updatedAt: new Date().toISOString(),
      },
    });
  };

  const handleSelectVisibleOnMap = () => {
    const visibleCutters = enzymeSummaries
      .filter((e) => e.activeCuts > 0)
      .slice(0, 18)
      .map((e) => e.name);
    onSelectEnzymes(visibleCutters);
  };

  const handleSimulateInGel = () => {
    const enzymesForGel =
      activeEnzymes.length > 0
        ? activeEnzymes.slice(0, 4)
        : enzymeSummaries
            .filter((e) => e.activeCuts >= 1 && e.activeCuts <= 4)
            .slice(0, 2)
            .map((e) => e.name);
    onSimulateDigestInGel?.(enzymesForGel);
  };

  const blockedTotal = useMemo(
    () => enzymeSummaries.reduce((acc, e) => acc + e.blockedCuts, 0),
    [enzymeSummaries]
  );

  // Double-Digest NEB Buffer, Temp, Heat-Inactivation & Star-Activity Check when >=2 enzymes active
  const digestCompat = useMemo(() => {
    if (activeEnzymes.length < 2) return null;
    return checkDoubleDigestCompatibility(activeEnzymes.slice(0, 6));
  }, [activeEnzymes]);

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {/* Header & Controls */}
      <div className={`border-b ${p.border} px-3 py-2.5 space-y-2`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Scissors className="h-3.5 w-3.5 text-cyan-400" />
            <span className="text-xs font-semibold tracking-tight">
              Restriction Enzymes
            </span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] font-mono tabular-nums ${p.badgeNeutral}`}
            >
              {enzymeSummaries.length}
            </span>
          </div>
          {onSimulateDigestInGel && (
            <button
              type="button"
              onClick={handleSimulateInGel}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${p.buttonPrimary}`}
              title="Open Agarose Gel Simulator with active enzymes"
            >
              <FlaskConical className="h-3 w-3" />
              Simulate Digest
            </button>
          )}
        </div>

        {/* Preset & Custom Enzyme Set Tabs */}
        <div className="flex flex-wrap gap-1">
          {(
            [
              ["unique", "Unique Cutters"],
              ["common", "Common"],
              ["golden_gate", "Golden Gate"],
              ["six_cutters", "6-Cutters"],
              ["eight_cutters", "8-Cutters"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveSet(id)}
              className={`rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors ${
                activeSet === id ? p.chipActive : p.chipInactive
              }`}
            >
              {label}
            </button>
          ))}
          {(customEnzymeSets ?? []).map((cs) => {
            const tabId: PresetSetId = `custom:${cs.id}`;
            return (
              <button
                key={cs.id}
                type="button"
                onClick={() => setActiveSet(tabId)}
                className={`rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors ${
                  activeSet === tabId ? p.chipActive : p.chipInactive
                }`}
                title={`Custom set (${cs.enzymes.length} enzymes)`}
              >
                {cs.name}
              </button>
            );
          })}
        </div>

        {/* Dam / Dcm / CpG Methylation Checkboxes */}
        <div
          className={`flex items-center justify-between rounded-md border px-2.5 py-1.5 ${p.border} ${p.surface}`}
        >
          <span className={`text-[10px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
            Methylation
          </span>
          <div className="flex items-center gap-3">
            {(
              [
                ["dam", "Dam", "GATC (E. coli)"],
                ["dcm", "Dcm", "CCWGG (E. coli)"],
                ["cpg", "CpG", "CG (Mammalian)"],
              ] as const
            ).map(([key, label, hint]) => (
              <label
                key={key}
                title={hint}
                className="flex cursor-pointer items-center gap-1 text-[11px] font-medium select-none"
              >
                <input
                  type="checkbox"
                  checked={methylation[key]}
                  onChange={() => toggleMethylation(key)}
                  className="h-3.5 w-3.5 rounded border-slate-500 accent-indigo-500"
                />
                <span className={methylation[key] ? p.textPrimary : p.textMuted}>
                  {label}
                </span>
              </label>
            ))}
          </div>
        </div>

        {/* Double-Digest Buffer Compatibility, Temp & Star-Activity Check */}
        {digestCompat && (
          <div
            className={`rounded-lg border px-2.5 py-2 text-[10.5px] space-y-1.5 ${
              digestCompat.sequentialRequired
                ? p.isDark
                  ? "border-rose-500/35 bg-rose-500/10"
                  : "border-rose-200 bg-rose-50"
                : digestCompat.tempMismatch || digestCompat.starActivityWarnings.length > 0
                  ? p.isDark
                    ? "border-amber-500/35 bg-amber-500/10"
                    : "border-amber-200 bg-amber-50"
                  : p.isDark
                    ? "border-emerald-500/30 bg-emerald-500/10"
                    : "border-emerald-200 bg-emerald-50"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="font-semibold flex items-center gap-1">
                {digestCompat.sequentialRequired ? (
                  <AlertTriangle className="h-3 w-3 text-rose-400 shrink-0" />
                ) : digestCompat.tempMismatch ? (
                  <AlertTriangle className="h-3 w-3 text-amber-400 shrink-0" />
                ) : (
                  <Check className="h-3 w-3 text-emerald-400 shrink-0" />
                )}
                <span>
                  {digestCompat.sequentialRequired
                    ? "Sequential Digest Needed"
                    : `${digestCompat.recommendedBuffer ?? "rCutSmart"} · ${
                        digestCompat.incubationTempsC.length > 1
                          ? digestCompat.incubationTempsC.map((t) => `${t}°C`).join(" → ")
                          : `${digestCompat.incubationTempC ?? 37}°C`
                      } · Compatible`}
                </span>
              </span>
              <span
                className={`rounded px-1.5 py-0.2 font-mono text-[9.5px] ${
                  digestCompat.heatInactivation.allHeatInactivatable
                    ? p.isDark
                      ? "bg-white/[0.08] text-slate-300"
                      : "bg-white text-slate-700 border border-slate-200"
                    : p.isDark
                      ? "bg-amber-500/20 text-amber-300"
                      : "bg-amber-100 text-amber-800"
                }`}
              >
                {digestCompat.heatInactivation.allHeatInactivatable &&
                digestCompat.heatInactivation.maxTempC
                  ? `Heat-inact ${digestCompat.heatInactivation.maxTempC}°C`
                  : `Column cleanup (${digestCompat.heatInactivation.nonInactivatable.slice(0, 2).join(", ")})`}
              </span>
            </div>

            {digestCompat.warnings.length > 0 && (
              <div className={`text-[10px] leading-snug ${p.textSecondary}`}>
                {digestCompat.warnings[0]}
              </div>
            )}

            {digestCompat.starActivityWarnings.length > 0 && (
              <div className="flex items-start gap-1 text-[10px] text-amber-400 leading-snug">
                <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                <span>
                  Star Activity Caution: {digestCompat.starActivityWarnings[0]}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Search + Map visibility controls */}
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search
              className={`pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 ${p.textMuted}`}
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search enzyme or motif (e.g. GAATTC)..."
              className={`w-full rounded-md py-1 pl-8 pr-6 text-xs ${p.input}`}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className={`absolute right-2 top-1/2 -translate-y-1/2 ${p.textMuted}`}
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          {activeSet !== "unique" && (
            <button
              type="button"
              onClick={() => setOnlyCutters((v) => !v)}
              className={`rounded-md px-2 py-1 text-[10px] font-medium ${
                onlyCutters ? p.chipActive : p.chipInactive
              }`}
              title="Toggle showing 0-cutters"
            >
              {onlyCutters ? "Cutters" : "All"}
            </button>
          )}
        </div>

        {/* Active Map Overlay Summary Bar */}
        <div className="flex items-center justify-between text-[10px]">
          <span className={p.textMuted}>
            On map:{" "}
            <span className={`font-mono font-semibold ${p.textPrimary}`}>
              {activeEnzymes.length}
            </span>
            {blockedTotal > 0 && (
              <span className="ml-2 inline-flex items-center gap-0.5 text-rose-400">
                <AlertTriangle className="h-3 w-3" />
                {blockedTotal} blocked*
              </span>
            )}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleSelectVisibleOnMap}
              className="text-indigo-400 hover:underline"
            >
              Show set
            </button>
            {activeEnzymes.length > 0 && (
              <button
                type="button"
                onClick={() => onSelectEnzymes([])}
                className={`${p.textMuted} hover:text-rose-400`}
              >
                Clear
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Enzyme List */}
      <div className={`flex-1 overflow-y-auto divide-y ${p.divider}`}>
        {enzymeSummaries.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className={`text-xs font-medium ${p.textSecondary}`}>
              No matching restriction sites
            </p>
            <p className={`mt-1 text-[11px] ${p.textMuted}`}>
              Try another enzyme set or toggle off &ldquo;Cutters&rdquo; to see non-cutters.
            </p>
          </div>
        ) : (
          enzymeSummaries.map((enz) => {
            const isOnMap = activeSetLookup.has(enz.name);
            const hasBlocked = enz.blockedCuts > 0;
            const hasWarning = enz.warnings.size > 0;
            const overhangLabel =
              enz.def?.enzymeClass === "Nicking"
                ? "Nick"
                : enz.def?.overhangType === "5_prime"
                  ? "5'"
                  : enz.def?.overhangType === "3_prime"
                    ? "3'"
                    : enz.def?.overhangType === "blunt"
                      ? "Blunt"
                      : "";

            return (
              <div
                key={enz.name}
                className={`px-3 py-2 transition-colors ${
                  isOnMap
                    ? p.isDark
                      ? "bg-indigo-500/[0.08]"
                      : "bg-indigo-50/70"
                    : p.surfaceHover
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => toggleEnzyme(enz.name)}
                    className="flex min-w-0 items-center gap-2 text-left"
                    title={
                      isOnMap
                        ? "Hide enzyme from Circular/Linear Map & Sequence"
                        : "Show enzyme on Circular/Linear Map & Sequence"
                    }
                  >
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                        isOnMap
                          ? "border-indigo-500 bg-indigo-500 text-white"
                          : p.isDark
                            ? "border-white/20 text-transparent"
                            : "border-slate-300 text-transparent"
                      }`}
                    >
                      <Check className="h-3 w-3" />
                    </span>

                    <span className="truncate text-xs font-semibold">
                      {enz.name}
                      {hasBlocked && (
                        <span
                          className="ml-0.5 text-rose-400"
                          title={`Cleavage blocked by ${Array.from(enz.warnings).join("/").toUpperCase()} methylation`}
                        >
                          *
                        </span>
                      )}
                    </span>

                    {enz.def?.recognitionSeq && (
                      <span
                        className={`font-mono text-[10px] tracking-wide ${p.textMuted}`}
                      >
                        {enz.def.recognitionSeq}
                      </span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {enz.def?.buffer && (
                      <span
                        title={`NEB Buffer: ${enz.def.buffer} (${enz.def.incubationTempC}°C)`}
                        className={`hidden sm:inline rounded px-1 py-0.5 text-[9px] font-mono ${p.badgeNeutral}`}
                      >
                        {enz.def.buffer}
                      </span>
                    )}
                    {overhangLabel && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9px] font-mono ${p.badgeNeutral}`}
                      >
                        {overhangLabel}
                      </span>
                    )}
                    <span
                      className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] tabular-nums font-medium ${
                        enz.activeCuts === 1
                          ? p.isDark
                            ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                            : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : enz.activeCuts > 1
                            ? p.badgeNeutral
                            : p.isDark
                              ? "bg-rose-500/15 text-rose-300 border border-rose-500/30"
                              : "bg-rose-50 text-rose-700 border border-rose-200"
                      }`}
                    >
                      {enz.activeCuts}×
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleEnzyme(enz.name)}
                      className={`rounded p-0.5 ${p.buttonGhost}`}
                      title={isOnMap ? "Visible on map" : "Hidden on map"}
                    >
                      {isOnMap ? (
                        <Eye className="h-3.5 w-3.5 text-indigo-400" />
                      ) : (
                        <EyeOff className="h-3.5 w-3.5 opacity-50" />
                      )}
                    </button>
                  </div>
                </div>

                {/* Cut positions + Methylation warnings */}
                {(enz.sites.length > 0 || hasWarning) && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1 pl-6">
                    {enz.sites.slice(0, 8).map((site, idx) => (
                      <button
                        key={`${site.enzymeName}-${site.topCut}-${idx}`}
                        type="button"
                        onClick={() =>
                          onSelectRange(site.recognitionStart, site.recognitionEnd)
                        }
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums transition-colors ${
                          site.methylationBlocked
                            ? p.isDark
                              ? "bg-rose-500/15 text-rose-300 border border-rose-500/30 line-through"
                              : "bg-rose-50 text-rose-700 border border-rose-200 line-through"
                            : site.methylationWarnings.length > 0
                              ? p.isDark
                                ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                                : "bg-amber-50 text-amber-700 border border-amber-200"
                              : p.chipInactive
                        }`}
                        title={
                          site.methylationBlocked
                            ? `Blocked by ${site.methylationWarnings.join(", ").toUpperCase()} methylation at ${site.topCut + 1} bp`
                            : site.methylationWarnings.length > 0
                              ? `Impaired by ${site.methylationWarnings.join(", ").toUpperCase()} methylation at ${site.topCut + 1} bp`
                              : `Jump to cut at ${site.topCut + 1} bp`
                        }
                      >
                        {site.topCut + 1}
                        {site.methylationBlocked ? "*" : ""}
                      </button>
                    ))}
                    {enz.sites.length > 8 && (
                      <span className={`font-mono text-[10px] ${p.textMuted}`}>
                        +{enz.sites.length - 8} more
                      </span>
                    )}
                    {hasWarning && (
                      <span
                        className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-medium ${
                          hasBlocked
                            ? p.isDark
                              ? "bg-rose-500/15 text-rose-300"
                              : "bg-rose-50 text-rose-700"
                            : p.isDark
                              ? "bg-amber-500/15 text-amber-300"
                              : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        <AlertTriangle className="h-2.5 w-2.5" />
                        {Array.from(enz.warnings)
                          .map((w) => w.toUpperCase())
                          .join("/")}
                        {hasBlocked ? " blocked" : " impaired"}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
