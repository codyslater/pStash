import React, { useMemo, useState } from "react";
import {
  cloneRestrictionLigation,
  findRestrictionSites,
  simulateDigest,
  type CloningResult,
  type Construct,
  type CutSite,
  type DigestFragment,
  type OverhangInfo,
} from "@crackgene/bio-core";
import { REBASE_ENZYMES } from "@crackgene/bio-data";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Link2,
  Scissors,
  Search,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import type { WizardPanelProps } from "./types";
import {
  CliFooterBar,
  ErrorBanner,
  ExportActionButtons,
  WarningsBanner,
  formatBp,
  getWizardTheme,
  safeFileSlug,
} from "./shared";

const COMMON_TYPE_II_ENZYMES = REBASE_ENZYMES.filter(
  (e) => e.enzymeClass === "TypeII" && e.isCommon,
);

function formatOverhangChip(end: OverhangInfo, side: "left" | "right"): string {
  if (end.type === "blunt" || !end.sequence) {
    return end.enzymeName ? `BLUNT (${end.enzymeName})` : "BLUNT";
  }
  const prime = end.type === "5_prime" ? "5'" : "3'";
  const seq =
    side === "left" ? `${prime}-${end.sequence}` : `${end.sequence}-${prime}`;
  return end.enzymeName ? `${seq} · ${end.enzymeName}` : seq;
}

function getFragmentFeatureLabels(
  construct: Construct,
  frag: DigestFragment,
): string[] {
  const len = construct.sequence.length;
  const names: string[] = [];
  for (const f of construct.features) {
    for (const seg of f.segments) {
      const mid =
        seg.start <= seg.end
          ? Math.floor((seg.start + seg.end) / 2)
          : Math.floor((seg.start + seg.end + len) / 2) % len;
      const inside = frag.wrapsOrigin
        ? mid >= frag.start || mid < frag.end
        : frag.start === frag.end
          ? true
          : mid >= frag.start && mid < frag.end;
      if (inside) {
        names.push(f.name);
        break;
      }
    }
  }
  return names;
}

function pickInitialEnzymes(
  vector: Construct | undefined,
  insert: Construct | undefined,
): string[] {
  if (!vector || !insert) return ["EcoRI", "BamHI"];
  const commonNames = COMMON_TYPE_II_ENZYMES.map((e) => e.name);
  const vSites = findRestrictionSites(vector, {
    enzymeNames: commonNames,
    includeBlocked: false,
    includeNicking: false,
  });
  const iSites = findRestrictionSites(insert, {
    enzymeNames: commonNames,
    includeBlocked: false,
    includeNicking: false,
  });

  const vCounts = new Map<string, number>();
  const iCounts = new Map<string, number>();
  for (const s of vSites) vCounts.set(s.enzymeName, (vCounts.get(s.enzymeName) ?? 0) + 1);
  for (const s of iSites) iCounts.set(s.enzymeName, (iCounts.get(s.enzymeName) ?? 0) + 1);

  const uniqueBoth = commonNames.filter(
    (n) => vCounts.get(n) === 1 && iCounts.get(n) === 1,
  );
  if (uniqueBoth.length >= 2) return uniqueBoth.slice(0, 2);

  const shared = commonNames.filter(
    (n) => (vCounts.get(n) ?? 0) >= 1 && (iCounts.get(n) ?? 0) >= 1,
  );
  if (shared.length >= 2) return shared.slice(0, 2);
  if (shared.length === 1) return [shared[0]];

  const vUnique = commonNames.filter((n) => vCounts.get(n) === 1);
  if (vUnique.length >= 2) return vUnique.slice(0, 2);
  return ["EcoRI", "BamHI"];
}

export const RestrictionLigationWizard: React.FC<WizardPanelProps> = ({
  constructs,
  activeConstruct,
  theme,
  onClose,
  onConstructCreated,
  onCopyCli,
}) => {
  const t = getWizardTheme(theme);

  const defaultVector = activeConstruct ?? constructs[0];
  const defaultInsert =
    constructs.find((c) => c.id !== defaultVector?.id) ?? defaultVector;

  const [vectorId, setVectorId] = useState<string>(defaultVector?.id ?? "");
  const [insertId, setInsertId] = useState<string>(defaultInsert?.id ?? "");
  const [selectedEnzymes, setSelectedEnzymes] = useState<string[]>(() =>
    pickInitialEnzymes(defaultVector, defaultInsert),
  );
  const [enzymeQuery, setEnzymeQuery] = useState("");
  const [onlySharedEnzymes, setOnlySharedEnzymes] = useState(true);
  const [vectorFragIdx, setVectorFragIdx] = useState<number | undefined>(undefined);
  const [insertFragIdx, setInsertFragIdx] = useState<number | undefined>(undefined);
  const [dephosphorylateVector, setDephosphorylateVector] = useState(false);
  const [orientation, setOrientation] = useState<"auto" | "forward" | "reverse">("auto");
  const [productName, setProductName] = useState(() => {
    const v = defaultVector?.name ?? "Vector";
    const ins = defaultInsert?.name ?? "Insert";
    return `${v}_${ins}_Ligated`;
  });

  const vectorConstruct = useMemo(
    () => constructs.find((c) => c.id === vectorId) ?? constructs[0],
    [constructs, vectorId],
  );
  const insertConstruct = useMemo(
    () => constructs.find((c) => c.id === insertId) ?? constructs[0],
    [constructs, insertId],
  );

  // Scan all common Type II enzymes on Vector & Insert (including methylation-blocked sites)
  const enzymeCatalogStats = useMemo(() => {
    const commonNames = COMMON_TYPE_II_ENZYMES.map((e) => e.name);
    const vSites: CutSite[] = vectorConstruct
      ? findRestrictionSites(vectorConstruct, {
          enzymeNames: commonNames,
          includeBlocked: true,
          includeNicking: false,
        })
      : [];
    const iSites: CutSite[] = insertConstruct
      ? findRestrictionSites(insertConstruct, {
          enzymeNames: commonNames,
          includeBlocked: true,
          includeNicking: false,
        })
      : [];

    const map = new Map<
      string,
      {
        vectorCuts: number;
        insertCuts: number;
        vectorBlocked: number;
        insertBlocked: number;
        methylationWarnings: string[];
      }
    >();

    for (const enz of COMMON_TYPE_II_ENZYMES) {
      map.set(enz.name, {
        vectorCuts: 0,
        insertCuts: 0,
        vectorBlocked: 0,
        insertBlocked: 0,
        methylationWarnings: [],
      });
    }

    for (const s of vSites) {
      const rec = map.get(s.enzymeName);
      if (!rec) continue;
      if (s.methylationBlocked) rec.vectorBlocked++;
      else rec.vectorCuts++;
      for (const m of s.methylationWarnings) {
        if (!rec.methylationWarnings.includes(m)) rec.methylationWarnings.push(m);
      }
    }

    for (const s of iSites) {
      const rec = map.get(s.enzymeName);
      if (!rec) continue;
      if (s.methylationBlocked) rec.insertBlocked++;
      else rec.insertCuts++;
      for (const m of s.methylationWarnings) {
        if (!rec.methylationWarnings.includes(m)) rec.methylationWarnings.push(m);
      }
    }

    return map;
  }, [vectorConstruct, insertConstruct]);

  const filteredEnzymes = useMemo(() => {
    const q = enzymeQuery.trim().toLowerCase();
    return COMMON_TYPE_II_ENZYMES.filter((enz) => {
      if (q && !enz.name.toLowerCase().includes(q) && !enz.recognitionSeq.toLowerCase().includes(q)) {
        return false;
      }
      if (onlySharedEnzymes && !selectedEnzymes.includes(enz.name)) {
        const stats = enzymeCatalogStats.get(enz.name);
        if (!stats || stats.vectorCuts === 0 || stats.insertCuts === 0) return false;
      }
      return true;
    }).sort((a, b) => {
      const aSel = selectedEnzymes.includes(a.name) ? 0 : 1;
      const bSel = selectedEnzymes.includes(b.name) ? 0 : 1;
      if (aSel !== bSel) return aSel - bSel;
      const sa = enzymeCatalogStats.get(a.name);
      const sb = enzymeCatalogStats.get(b.name);
      const aUnique = sa && sa.vectorCuts === 1 && sa.insertCuts === 1 ? 0 : 1;
      const bUnique = sb && sb.vectorCuts === 1 && sb.insertCuts === 1 ? 0 : 1;
      if (aUnique !== bUnique) return aUnique - bUnique;
      return a.name.localeCompare(b.name);
    });
  }, [enzymeQuery, onlySharedEnzymes, selectedEnzymes, enzymeCatalogStats]);

  const toggleEnzyme = (name: string) => {
    setVectorFragIdx(undefined);
    setInsertFragIdx(undefined);
    setSelectedEnzymes((prev) => {
      if (prev.includes(name)) {
        return prev.filter((e) => e !== name);
      }
      if (prev.length >= 2) {
        return [prev[1], name];
      }
      return [...prev, name];
    });
  };

  // Virtual digests for visual fragment selection
  const vectorFragments = useMemo<DigestFragment[]>(() => {
    if (!vectorConstruct || selectedEnzymes.length === 0) return [];
    try {
      return simulateDigest(vectorConstruct, selectedEnzymes);
    } catch {
      return [];
    }
  }, [vectorConstruct, selectedEnzymes]);

  const insertFragments = useMemo<DigestFragment[]>(() => {
    if (!insertConstruct || selectedEnzymes.length === 0) return [];
    try {
      return simulateDigest(insertConstruct, selectedEnzymes);
    } catch {
      return [];
    }
  }, [insertConstruct, selectedEnzymes]);

  // Live Ligation Simulation
  const simulation = useMemo<{
    result: CloningResult | null;
    error: string | null;
  }>(() => {
    if (!vectorConstruct || !insertConstruct) {
      return { result: null, error: "Select both a vector backbone and an insert construct." };
    }
    if (selectedEnzymes.length === 0) {
      return { result: null, error: "Select 1 or 2 restriction enzymes to digest vector and insert." };
    }

    const safeVectorIdx =
      vectorFragIdx !== undefined && vectorFragIdx < vectorFragments.length
        ? vectorFragIdx
        : undefined;
    const safeInsertIdx =
      insertFragIdx !== undefined && insertFragIdx < insertFragments.length
        ? insertFragIdx
        : undefined;

    try {
      const res = cloneRestrictionLigation({
        vector: vectorConstruct,
        inserts: [{ construct: insertConstruct, label: insertConstruct.name }],
        vectorEnzymes: selectedEnzymes,
        insertEnzymes: selectedEnzymes,
        vectorFragmentIndex: safeVectorIdx,
        insertFragmentIndices: safeInsertIdx !== undefined ? [safeInsertIdx] : undefined,
        dephosphorylateVector,
        forceOrientation: orientation,
        productName: productName.trim() || "Ligated_Construct",
      });
      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    vectorConstruct,
    insertConstruct,
    selectedEnzymes,
    vectorFragIdx,
    insertFragIdx,
    vectorFragments.length,
    insertFragments.length,
    dephosphorylateVector,
    orientation,
    productName,
  ]);

  const isDirectional =
    selectedEnzymes.length === 2 &&
    !(simulation.result?.warnings.some((w) => /non-directional/i.test(w)) ?? false);

  const hasSelfLigationRisk =
    simulation.result?.warnings.some((w) => /self-ligat|self-compatible/i.test(w)) ??
    selectedEnzymes.length === 1;

  const cliCommand = useMemo(() => {
    const vSlug = safeFileSlug(vectorConstruct?.name ?? "vector");
    const iSlug = safeFileSlug(insertConstruct?.name ?? "insert");
    const enzFlag = selectedEnzymes.join(",") || "EcoRI,BamHI";
    const depFlag = dephosphorylateVector ? " --dephosphorylate" : "";
    const orientFlag = orientation !== "auto" ? ` --orientation ${orientation}` : "";
    return `crackgene clone ligate --vector ${vSlug}.cgene --insert ${iSlug}.cgene --enzymes ${enzFlag}${depFlag}${orientFlag} --output ${safeFileSlug(productName || "Ligated_Construct")}.cgene --sync`;
  }, [
    vectorConstruct,
    insertConstruct,
    selectedEnzymes,
    dephosphorylateVector,
    orientation,
    productName,
  ]);

  const handleLigate = () => {
    if (!simulation.result) return;
    onConstructCreated(simulation.result.construct, simulation.result.primers);
    onClose();
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
        {/* Construct Pickers & Ligation Settings */}
        <div className={`rounded-xl border ${t.surface} p-4 space-y-3.5`}>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div className="space-y-1.5">
              <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                Vector Backbone
              </label>
              <select
                value={vectorConstruct?.id ?? ""}
                onChange={(e) => {
                  setVectorId(e.target.value);
                  setVectorFragIdx(undefined);
                }}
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
                Insert Donor Construct
              </label>
              <select
                value={insertConstruct?.id ?? ""}
                onChange={(e) => {
                  setInsertId(e.target.value);
                  setInsertFragIdx(undefined);
                }}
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
                Product Name
              </label>
              <input
                type="text"
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                placeholder="pVector_Insert"
                className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-3">
              <label className={`inline-flex items-center gap-2 text-xs cursor-pointer ${t.textSecondary}`}>
                <input
                  type="checkbox"
                  checked={dephosphorylateVector}
                  onChange={(e) => setDephosphorylateVector(e.target.checked)}
                  className="rounded accent-indigo-500"
                />
                Dephosphorylate Vector (rSAP / CIP)
              </label>

              <div className="flex items-center gap-1">
                <span className={`text-[11px] mr-1 ${t.textMuted}`}>Orientation:</span>
                {(["auto", "forward", "reverse"] as const).map((o) => (
                  <button
                    key={o}
                    type="button"
                    onClick={() => setOrientation(o)}
                    className={`rounded-md border px-2 py-0.5 text-[11px] capitalize cursor-pointer ${
                      orientation === o ? t.pillActive : t.pillIdle
                    }`}
                  >
                    {o}
                  </button>
                ))}
              </div>
            </div>

            {/* Directional / Self-Ligation Status Pill */}
            <div className="flex items-center gap-2">
              {isDirectional ? (
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                    t.isDark
                      ? "bg-emerald-500/15 border-emerald-400/35 text-emerald-300"
                      : "bg-emerald-50 border-emerald-200 text-emerald-700"
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  Directional Double Digest
                </span>
              ) : (
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                    t.isDark
                      ? "bg-amber-500/15 border-amber-400/35 text-amber-300"
                      : "bg-amber-50 border-amber-200 text-amber-800"
                  }`}
                >
                  <AlertTriangle className="w-3 h-3" />
                  {hasSelfLigationRisk
                    ? dephosphorylateVector
                      ? "Non-Directional (rSAP Enabled)"
                      : "Self-Ligation Risk (Single/Compatible Ends)"
                    : "Single Enzyme Digest"}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Enzyme Picker (1 or 2 enzymes) with Cut Counts & Methylation Warnings */}
        <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Scissors className="w-4 h-4 text-indigo-400" />
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Select 1 or 2 Restriction Enzymes ({selectedEnzymes.length}/2)
              </h3>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className={`w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 ${t.textMuted}`} />
                <input
                  type="text"
                  value={enzymeQuery}
                  onChange={(e) => setEnzymeQuery(e.target.value)}
                  placeholder="Filter EcoRI, BamHI, GAATTC..."
                  className={`pl-8 pr-2.5 py-1 rounded-lg border text-xs w-52 outline-none ${t.input}`}
                />
              </div>

              <button
                type="button"
                onClick={() => setOnlySharedEnzymes((prev) => !prev)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                  onlySharedEnzymes ? t.pillActive : t.pillIdle
                }`}
              >
                {onlySharedEnzymes ? "Showing Shared Cutters" : "Show All Common"}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2 max-h-44 overflow-y-auto pr-1">
            {filteredEnzymes.map((enz) => {
              const selected = selectedEnzymes.includes(enz.name);
              const stats = enzymeCatalogStats.get(enz.name);
              const vCuts = stats?.vectorCuts ?? 0;
              const iCuts = stats?.insertCuts ?? 0;
              const hasMeth =
                (stats?.methylationWarnings.length ?? 0) > 0 ||
                (stats?.vectorBlocked ?? 0) > 0 ||
                (stats?.insertBlocked ?? 0) > 0;

              return (
                <button
                  key={enz.name}
                  type="button"
                  onClick={() => toggleEnzyme(enz.name)}
                  className={`rounded-lg border px-2.5 py-2 text-left transition-all cursor-pointer ${
                    selected ? t.pillActive : t.pillIdle
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-semibold truncate">{enz.name}</span>
                    {hasMeth && (
                      <span
                        title={`Methylation sensitivity: ${stats?.methylationWarnings.join(", ") || "Dam/Dcm/CpG"}`}
                        className="inline-flex items-center gap-0.5 rounded px-1 py-0.2 bg-rose-500/20 text-rose-400 text-[9px] font-mono uppercase"
                      >
                        <ShieldAlert className="w-2.5 h-2.5" />
                        {stats?.methylationWarnings[0] ?? "Meth"}
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[10px] opacity-75 truncate">
                    {enz.recognitionSeq} ({enz.overhangType === "blunt" ? "blunt" : enz.overhangType === "5_prime" ? "5'" : "3'"})
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 font-mono text-[10px]">
                    <span
                      className={
                        vCuts === 1
                          ? "text-emerald-400 font-semibold"
                          : vCuts > 1
                            ? "text-amber-400"
                            : "opacity-50"
                      }
                    >
                      V:{vCuts}×
                    </span>
                    <span className="opacity-40">·</span>
                    <span
                      className={
                        iCuts === 1
                          ? "text-emerald-400 font-semibold"
                          : iCuts > 1
                            ? "text-amber-400"
                            : "opacity-50"
                      }
                    >
                      I:{iCuts}×
                    </span>
                  </div>
                </button>
              );
            })}
            {filteredEnzymes.length === 0 && (
              <div className={`col-span-full py-4 text-center text-xs ${t.textMuted}`}>
                No enzymes match. Toggle &ldquo;Show All Common&rdquo; to browse all Type II enzymes.
              </div>
            )}
          </div>
        </div>

        {/* Visual Digest Fragment Pickers with Sticky-End Overhang Chips */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Vector Fragments */}
          <div className={`rounded-xl border ${t.surface} p-4 space-y-2.5`}>
            <div className="flex items-center justify-between">
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Vector Fragments ({vectorFragments.length})
              </h3>
              <span className={`text-[11px] ${t.textMuted}`}>
                {vectorFragIdx === undefined ? "Auto-selected backbone" : `Fragment #${vectorFragIdx + 1} selected`}
              </span>
            </div>

            <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
              {vectorFragments.map((frag) => {
                const isSelected = vectorFragIdx === frag.index;
                const feats = vectorConstruct
                  ? getFragmentFeatureLabels(vectorConstruct, frag)
                  : [];
                return (
                  <button
                    key={frag.index}
                    type="button"
                    onClick={() =>
                      setVectorFragIdx((prev) =>
                        prev === frag.index ? undefined : frag.index,
                      )
                    }
                    className={`w-full rounded-lg border p-2.5 text-left transition-all cursor-pointer ${
                      isSelected ? t.pillActive : t.surfaceElevated
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold">
                        Frag #{frag.index + 1} · {formatBp(frag.length)}
                      </span>
                      <span className={`font-mono text-[10px] ${t.textMuted}`}>
                        {frag.start + 1}..{frag.end}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          t.isDark
                            ? "bg-cyan-500/15 text-cyan-300"
                            : "bg-cyan-50 text-cyan-800 border border-cyan-200"
                        }`}
                      >
                        {formatOverhangChip(frag.leftEnd, "left")}
                      </span>
                      <span className={t.textMuted}>═══</span>
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          t.isDark
                            ? "bg-teal-500/15 text-teal-300"
                            : "bg-teal-50 text-teal-800 border border-teal-200"
                        }`}
                      >
                        {formatOverhangChip(frag.rightEnd, "right")}
                      </span>
                    </div>
                    {feats.length > 0 && (
                      <div className={`mt-1.5 text-[10px] truncate ${t.textMuted}`}>
                        Features: {feats.slice(0, 5).join(", ")}
                        {feats.length > 5 ? ` +${feats.length - 5}` : ""}
                      </div>
                    )}
                  </button>
                );
              })}
              {vectorFragments.length === 0 && (
                <div className={`py-5 text-center text-xs ${t.textMuted}`}>
                  No digest fragments on vector for selected enzyme(s).
                </div>
              )}
            </div>
          </div>

          {/* Insert Fragments */}
          <div className={`rounded-xl border ${t.surface} p-4 space-y-2.5`}>
            <div className="flex items-center justify-between">
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Insert Fragments ({insertFragments.length})
              </h3>
              <span className={`text-[11px] ${t.textMuted}`}>
                {insertFragIdx === undefined ? "Auto-selected insert" : `Fragment #${insertFragIdx + 1} selected`}
              </span>
            </div>

            <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
              {insertFragments.map((frag) => {
                const isSelected = insertFragIdx === frag.index;
                const feats = insertConstruct
                  ? getFragmentFeatureLabels(insertConstruct, frag)
                  : [];
                return (
                  <button
                    key={frag.index}
                    type="button"
                    onClick={() =>
                      setInsertFragIdx((prev) =>
                        prev === frag.index ? undefined : frag.index,
                      )
                    }
                    className={`w-full rounded-lg border p-2.5 text-left transition-all cursor-pointer ${
                      isSelected ? t.pillActive : t.surfaceElevated
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold">
                        Frag #{frag.index + 1} · {formatBp(frag.length)}
                      </span>
                      <span className={`font-mono text-[10px] ${t.textMuted}`}>
                        {frag.start + 1}..{frag.end}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          t.isDark
                            ? "bg-teal-500/15 text-teal-300"
                            : "bg-teal-50 text-teal-800 border border-teal-200"
                        }`}
                      >
                        {formatOverhangChip(frag.leftEnd, "left")}
                      </span>
                      <span className={t.textMuted}>═══</span>
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          t.isDark
                            ? "bg-cyan-500/15 text-cyan-300"
                            : "bg-cyan-50 text-cyan-800 border border-cyan-200"
                        }`}
                      >
                        {formatOverhangChip(frag.rightEnd, "right")}
                      </span>
                    </div>
                    {feats.length > 0 && (
                      <div className={`mt-1.5 text-[10px] truncate ${t.textMuted}`}>
                        Features: {feats.slice(0, 5).join(", ")}
                        {feats.length > 5 ? ` +${feats.length - 5}` : ""}
                      </div>
                    )}
                  </button>
                );
              })}
              {insertFragments.length === 0 && (
                <div className={`py-5 text-center text-xs ${t.textMuted}`}>
                  No digest fragments on insert for selected enzyme(s).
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

        {/* Ligated Junction & Reading Frame Continuity Preview */}
        {simulation.result && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Link2 className="w-4 h-4 text-emerald-400" />
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  Ligated Junctions &amp; Reading Frame Check
                </h3>
              </div>
              <div className="flex items-center gap-3 font-mono tabular-nums text-xs">
                <span className={t.textSecondary}>
                  Product:{" "}
                  <strong className={t.textPrimary}>
                    {formatBp(simulation.result.construct.sequence.length)}
                  </strong>
                </span>
                <span className={t.textMuted}>·</span>
                <span className={t.textSecondary}>
                  Features:{" "}
                  <strong className={t.textPrimary}>
                    {simulation.result.construct.features.length}
                  </strong>
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {simulation.result.junctions.map((junc) => (
                <div
                  key={junc.index}
                  className={`rounded-lg border ${t.surfaceElevated} p-3 space-y-1.5`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 font-medium truncate">
                      <span className={t.textPrimary}>{junc.leftPartName}</span>
                      <ArrowRight className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                      <span className={t.textPrimary}>{junc.rightPartName}</span>
                    </div>

                    {junc.inFrame !== undefined ? (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          junc.inFrame
                            ? t.isDark
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-emerald-100 text-emerald-800"
                            : t.isDark
                              ? "bg-rose-500/15 text-rose-300"
                              : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        {junc.inFrame ? "CDS In-Frame" : "Frameshift Risk"}
                      </span>
                    ) : (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          t.isDark
                            ? "bg-white/8 text-slate-300"
                            : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        Non-Coding Scar
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                    <span
                      className={`rounded px-2 py-0.5 ${
                        t.isDark
                          ? "bg-[#0B0D12] text-cyan-300"
                          : "bg-slate-100 text-cyan-800"
                      }`}
                    >
                      {junc.junctionSequence
                        ? `5'-${junc.junctionSequence} ↔ ${junc.junctionSequence}-5'`
                        : "BLUNT ↔ BLUNT"}
                    </span>
                    <span className={t.textMuted}>@ {junc.position + 1} bp</span>
                  </div>
                </div>
              ))}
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
            <ExportActionButtons
              protocolMarkdown={simulation.result?.protocolMarkdown}
              baseName={productName || "Ligated_Construct"}
              theme={theme}
            />
            <button
              type="button"
              onClick={handleLigate}
              disabled={!simulation.result}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Ligate &amp; Open Construct
            </button>
          </>
        }
      />
    </div>
  );
};
