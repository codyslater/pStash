import React, { useEffect, useMemo, useState } from "react";
import {
  checkDoubleDigestCompatibility,
  cloneRestrictionLigation,
  findRestrictionSites,
  reverseComplement,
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
  Beaker,
  CheckCircle2,
  FileText,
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
  NonDnaExcludedNote,
  WarningsBanner,
  filterDnaConstructs,
  formatBp,
  getWizardTheme,
  isDnaConstruct,
  safeFileSlug,
} from "./shared";
import { MetricHelpPopover, SCIENTIFIC_HELP } from "../panels/MetricHelpPopover";

const COMMON_TYPE_II_ENZYMES = REBASE_ENZYMES.filter(
  (e) => e.enzymeClass === "TypeII" && e.isCommon,
);

function formatOverhangChip(end: OverhangInfo): string {
  if (end.type === "blunt" || !end.sequence) {
    return end.enzymeName ? `BLUNT (${end.enzymeName})` : "BLUNT";
  }
  const seqStr =
    end.type === "5_prime"
      ? `5'-${end.sequence}-3' (5' ovh)`
      : `5'-${end.sequence}-3' (3' ovh)`;
  return end.enzymeName ? `${seqStr} · ${end.enzymeName}` : seqStr;
}

function formatJunctionOverhang(
  junctionSequence: string,
  metricLabel?: string,
): { polarityLabel: string; strandNotation: string; mateNote?: string } {
  const seq = junctionSequence.trim().toUpperCase();
  if (metricLabel === "blunt" || !seq) {
    return {
      polarityLabel: "Blunt",
      strandNotation: seq ? `BLUNT ↔ BLUNT · 5'-${seq}-3'` : "BLUNT ↔ BLUNT",
    };
  }

  const rc = reverseComplement(seq, false);
  const comp3to5 = rc.split("").reverse().join("");
  const is3Prime = metricLabel === "sticky_3_prime";
  const polarityLabel = is3Prime ? "3' sticky" : "5' sticky";

  if (is3Prime) {
    return {
      polarityLabel,
      strandNotation: `5'-${seq}-3' ↔ 3'-${comp3to5}-5'`,
      mateNote: rc !== seq ? `mate 5'-${rc}-3'` : undefined,
    };
  }

  return {
    polarityLabel,
    strandNotation: `5'-${seq}-3' ↔ 3'-${comp3to5}-5'`,
    mateNote: rc !== seq ? `mate 5'-${rc}-3'` : undefined,
  };
}

function fragmentContainsFeature(
  construct: Construct,
  frag: DigestFragment,
  featureName: string,
): boolean {
  const lower = featureName.trim().toLowerCase();
  const len = construct.sequence.length;
  for (const f of construct.features) {
    if (f.name.toLowerCase() !== lower && f.label?.toLowerCase() !== lower) continue;
    for (const seg of f.segments) {
      const mid =
        seg.start <= seg.end
          ? Math.floor((seg.start + seg.end) / 2)
          : Math.floor((seg.start + seg.end + len) / 2) % len;
      if (frag.wrapsOrigin) {
        if (mid >= frag.start || mid < frag.end) return true;
      } else if (frag.start === frag.end) {
        return true;
      } else if (mid >= frag.start && mid < frag.end) {
        return true;
      }
    }
  }
  return false;
}

function pickAutoBackboneIndex(
  vector: Construct | undefined,
  fragments: DigestFragment[],
): number | undefined {
  if (!vector || fragments.length === 0) return undefined;
  let best = fragments[0];
  let bestScore = -1;
  for (const frag of fragments) {
    let score = frag.length;
    for (const feat of vector.features) {
      if (feat.type === "rep_origin" || feat.type === "resistance") {
        if (fragmentContainsFeature(vector, frag, feat.name)) {
          score += 50_000;
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = frag;
    }
  }
  return best.index;
}

function pickAutoInsertIndex(
  insertConstruct: Construct | undefined,
  fragments: DigestFragment[],
  expectedEnzymes: string[],
): number | undefined {
  if (!insertConstruct || fragments.length === 0) return undefined;
  const enzSet = new Set(expectedEnzymes.map((e) => e.toLowerCase()));
  let best = fragments[0];
  let bestScore = -1;
  for (const frag of fragments) {
    let score = frag.length;
    const leftMatches = frag.leftEnzyme && enzSet.has(frag.leftEnzyme.toLowerCase());
    const rightMatches = frag.rightEnzyme && enzSet.has(frag.rightEnzyme.toLowerCase());
    if (leftMatches && rightMatches) score += 100_000;
    else if (leftMatches || rightMatches) score += 20_000;

    let hasCoding = false;
    let hasOri = false;
    for (const feat of insertConstruct.features) {
      if (!fragmentContainsFeature(insertConstruct, frag, feat.name)) continue;
      if (feat.type === "CDS" || feat.type === "reporter" || feat.type === "gene") {
        hasCoding = true;
      }
      if (feat.type === "rep_origin") {
        hasOri = true;
      }
    }
    if (hasCoding && !hasOri) score += 40_000;
    if (score > bestScore) {
      bestScore = score;
      best = frag;
    }
  }
  return best.index;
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

  const { dnaConstructs, excludedCount } = useMemo(
    () => filterDnaConstructs(constructs),
    [constructs],
  );
  const activeDnaConstruct = useMemo(
    () => (activeConstruct && isDnaConstruct(activeConstruct) ? activeConstruct : null),
    [activeConstruct],
  );

  const defaultVector = activeDnaConstruct ?? dnaConstructs[0];
  const defaultInsert =
    dnaConstructs.find((c) => c.id !== defaultVector?.id) ?? defaultVector;

  const [vectorId, setVectorId] = useState<string>(defaultVector?.id ?? "");
  const [insertId, setInsertId] = useState<string>(defaultInsert?.id ?? "");
  const [selectedEnzymes, setSelectedEnzymes] = useState<string[]>(() =>
    pickInitialEnzymes(defaultVector, defaultInsert),
  );
  const [useIndependentInsertEnzymes, setUseIndependentInsertEnzymes] = useState(false);
  const [insertEnzymes, setInsertEnzymes] = useState<string[]>(() =>
    pickInitialEnzymes(defaultVector, defaultInsert),
  );
  const [activeEnzymeTarget, setActiveEnzymeTarget] = useState<"vector" | "insert">("vector");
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
  const [showProtocol, setShowProtocol] = useState(false);

  // Reconcile vectorId / insertId if constructs are deleted or non-DNA
  useEffect(() => {
    if (dnaConstructs.length === 0) return;
    if (!dnaConstructs.some((c) => c.id === vectorId)) {
      const nextVec = dnaConstructs[0];
      setVectorId(nextVec.id);
      setVectorFragIdx(undefined);
    }
    if (!dnaConstructs.some((c) => c.id === insertId)) {
      const nextIns = dnaConstructs.find((c) => c.id !== vectorId) ?? dnaConstructs[0];
      setInsertId(nextIns.id);
      setInsertFragIdx(undefined);
    }
  }, [dnaConstructs, vectorId, insertId]);

  const vectorConstruct = useMemo(
    () => dnaConstructs.find((c) => c.id === vectorId) ?? dnaConstructs[0],
    [dnaConstructs, vectorId],
  );
  const insertConstruct = useMemo(
    () => dnaConstructs.find((c) => c.id === insertId) ?? dnaConstructs[0],
    [dnaConstructs, insertId],
  );

  const effectiveInsertEnzymes = useIndependentInsertEnzymes
    ? insertEnzymes
    : selectedEnzymes;

  const handleVectorChange = (nextVectorId: string) => {
    setVectorId(nextVectorId);
    setVectorFragIdx(undefined);
    setInsertFragIdx(undefined);
    const nextVec = dnaConstructs.find((c) => c.id === nextVectorId);
    const nextEnz = pickInitialEnzymes(nextVec, insertConstruct);
    setSelectedEnzymes(nextEnz);
    setInsertEnzymes(nextEnz);
    setProductName(
      `${nextVec?.name ?? "Vector"}_${insertConstruct?.name ?? "Insert"}_Ligated`,
    );
  };

  const handleInsertChange = (nextInsertId: string) => {
    setInsertId(nextInsertId);
    setVectorFragIdx(undefined);
    setInsertFragIdx(undefined);
    const nextIns = dnaConstructs.find((c) => c.id === nextInsertId);
    const nextEnz = pickInitialEnzymes(vectorConstruct, nextIns);
    setSelectedEnzymes(nextEnz);
    setInsertEnzymes(nextEnz);
    setProductName(
      `${vectorConstruct?.name ?? "Vector"}_${nextIns?.name ?? "Insert"}_Ligated`,
    );
  };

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

  const activeSelectionList =
    useIndependentInsertEnzymes && activeEnzymeTarget === "insert"
      ? insertEnzymes
      : selectedEnzymes;

  const filteredEnzymes = useMemo(() => {
    const q = enzymeQuery.trim().toLowerCase();
    return COMMON_TYPE_II_ENZYMES.filter((enz) => {
      if (
        q &&
        !enz.name.toLowerCase().includes(q) &&
        !enz.recognitionSeq.toLowerCase().includes(q)
      ) {
        return false;
      }
      const isSelected =
        selectedEnzymes.includes(enz.name) ||
        (useIndependentInsertEnzymes && insertEnzymes.includes(enz.name));
      if (onlySharedEnzymes && !isSelected) {
        const stats = enzymeCatalogStats.get(enz.name);
        if (!stats) return false;
        const vTotal = stats.vectorCuts + stats.vectorBlocked;
        const iTotal = stats.insertCuts + stats.insertBlocked;
        if (useIndependentInsertEnzymes) {
          // When picking independent compatible-end enzymes, show enzymes cutting the active target
          return activeEnzymeTarget === "vector" ? vTotal > 0 : iTotal > 0;
        }
        // Shared Cutters includes methylation-blocked cutters so users see blocked sites with `*`
        if (vTotal === 0 || iTotal === 0) return false;
      }
      return true;
    }).sort((a, b) => {
      const aSel = activeSelectionList.includes(a.name) ? 0 : 1;
      const bSel = activeSelectionList.includes(b.name) ? 0 : 1;
      if (aSel !== bSel) return aSel - bSel;
      const sa = enzymeCatalogStats.get(a.name);
      const sb = enzymeCatalogStats.get(b.name);
      const aUnique = sa && sa.vectorCuts === 1 && sa.insertCuts === 1 ? 0 : 1;
      const bUnique = sb && sb.vectorCuts === 1 && sb.insertCuts === 1 ? 0 : 1;
      if (aUnique !== bUnique) return aUnique - bUnique;
      return a.name.localeCompare(b.name);
    });
  }, [
    enzymeQuery,
    onlySharedEnzymes,
    selectedEnzymes,
    insertEnzymes,
    useIndependentInsertEnzymes,
    activeEnzymeTarget,
    activeSelectionList,
    enzymeCatalogStats,
  ]);

  const toggleEnzyme = (name: string) => {
    if (useIndependentInsertEnzymes && activeEnzymeTarget === "insert") {
      setInsertFragIdx(undefined);
      setInsertEnzymes((prev) => {
        if (prev.includes(name)) return prev.filter((e) => e !== name);
        if (prev.length >= 2) return [prev[1], name];
        return [...prev, name];
      });
      return;
    }

    setVectorFragIdx(undefined);
    if (!useIndependentInsertEnzymes) {
      setInsertFragIdx(undefined);
    }
    setSelectedEnzymes((prev) => {
      if (prev.includes(name)) return prev.filter((e) => e !== name);
      if (prev.length >= 2) return [prev[1], name];
      return [...prev, name];
    });
  };

  // NEB Double-Digest Buffer / Temp / Star-Activity Compatibility
  const allSelectedEnzymes = useMemo(
    () =>
      Array.from(
        new Set([
          ...selectedEnzymes,
          ...(useIndependentInsertEnzymes ? insertEnzymes : []),
        ]),
      ),
    [selectedEnzymes, insertEnzymes, useIndependentInsertEnzymes],
  );

  const digestCompatibility = useMemo(
    () => checkDoubleDigestCompatibility(allSelectedEnzymes),
    [allSelectedEnzymes],
  );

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
    if (!insertConstruct || effectiveInsertEnzymes.length === 0) return [];
    try {
      return simulateDigest(insertConstruct, effectiveInsertEnzymes);
    } catch {
      return [];
    }
  }, [insertConstruct, effectiveInsertEnzymes]);

  const autoVectorFragIdx = useMemo(
    () => pickAutoBackboneIndex(vectorConstruct, vectorFragments),
    [vectorConstruct, vectorFragments],
  );

  const autoInsertFragIdx = useMemo(
    () => pickAutoInsertIndex(insertConstruct, insertFragments, effectiveInsertEnzymes),
    [insertConstruct, insertFragments, effectiveInsertEnzymes],
  );

  // Live Ligation Simulation
  const simulation = useMemo<{
    result: CloningResult | null;
    error: string | null;
  }>(() => {
    if (!vectorConstruct || !insertConstruct) {
      return {
        result: null,
        error: "Select both a DNA vector backbone and a DNA insert construct.",
      };
    }
    if (selectedEnzymes.length === 0) {
      return {
        result: null,
        error: "Select 1 or 2 restriction enzymes to digest the vector.",
      };
    }
    if (useIndependentInsertEnzymes && effectiveInsertEnzymes.length === 0) {
      return {
        result: null,
        error: "Select 1 or 2 insert restriction enzymes for compatible-end cloning.",
      };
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
        insertEnzymes: effectiveInsertEnzymes,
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
    effectiveInsertEnzymes,
    useIndependentInsertEnzymes,
    vectorFragIdx,
    insertFragIdx,
    vectorFragments.length,
    insertFragments.length,
    dephosphorylateVector,
    orientation,
    productName,
  ]);

  const isNonDirectional =
    simulation.result?.warnings.some((w) => /non-directional/i.test(w)) ?? false;

  const hasSelfLigationRisk =
    simulation.result?.warnings.some((w) => /self-ligat|self-compatible/i.test(w)) ??
    selectedEnzymes.length === 1;

  const isDirectional = Boolean(
    simulation.result &&
      !hasSelfLigationRisk &&
      !isNonDirectional &&
      selectedEnzymes.length >= 2,
  );

  const cliCommand = useMemo(() => {
    const vSlug = safeFileSlug(vectorConstruct?.name ?? "vector");
    const iSlug = safeFileSlug(insertConstruct?.name ?? "insert");
    const vecEnzFlag = selectedEnzymes.join(",") || "EcoRI,BamHI";
    const insEnzFlag =
      useIndependentInsertEnzymes &&
      insertEnzymes.length > 0 &&
      insertEnzymes.join(",") !== selectedEnzymes.join(",")
        ? ` --insert-enzymes ${insertEnzymes.join(",")}`
        : "";
    const cipFlag = dephosphorylateVector ? " --cip" : "";
    const safeName = safeFileSlug(productName || "Ligated_Construct");
    return `crackgene clone restriction ${vSlug}.cgene.json ${iSlug}.cgene.json -e ${vecEnzFlag}${insEnzFlag}${cipFlag} --name ${safeName} -o ${safeName}.cgene.json`;
  }, [
    vectorConstruct,
    insertConstruct,
    selectedEnzymes,
    useIndependentInsertEnzymes,
    insertEnzymes,
    dephosphorylateVector,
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
        <NonDnaExcludedNote excludedCount={excludedCount} theme={theme} />

        {/* Construct Pickers & Ligation Settings */}
        <div className={`rounded-xl border ${t.surface} p-4 space-y-3.5`}>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div className="space-y-1.5">
              <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                Vector Backbone
              </label>
              <select
                value={vectorConstruct?.id ?? ""}
                onChange={(e) => handleVectorChange(e.target.value)}
                className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
              >
                {dnaConstructs.length === 0 && (
                  <option value="">No DNA constructs in vault</option>
                )}
                {dnaConstructs.map((c) => (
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
                onChange={(e) => handleInsertChange(e.target.value)}
                className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
              >
                {dnaConstructs.length === 0 && (
                  <option value="">No DNA constructs in vault</option>
                )}
                {dnaConstructs.map((c) => (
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
            <div className="flex flex-wrap items-center gap-3.5">
              <label
                className={`inline-flex items-center gap-2 text-xs cursor-pointer ${t.textSecondary}`}
              >
                <input
                  type="checkbox"
                  checked={dephosphorylateVector}
                  onChange={(e) => setDephosphorylateVector(e.target.checked)}
                  className="rounded accent-indigo-500"
                />
                Dephosphorylate Vector (rSAP / CIP)
              </label>

              <label
                className={`inline-flex items-center gap-2 text-xs cursor-pointer ${t.textSecondary}`}
                title="Digest insert with different compatible-end enzymes (e.g. BamHI/BglII, XbaI/SpeI, SalI/XhoI)"
              >
                <input
                  type="checkbox"
                  checked={useIndependentInsertEnzymes}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setUseIndependentInsertEnzymes(checked);
                    if (checked && insertEnzymes.length === 0) {
                      setInsertEnzymes(selectedEnzymes);
                    }
                    setActiveEnzymeTarget("vector");
                    setInsertFragIdx(undefined);
                  }}
                  className="rounded accent-indigo-500"
                />
                Independent insert enzymes (compatible-end cloning)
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
              {!simulation.result ? (
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                    t.isDark
                      ? "bg-white/5 border-white/15 text-slate-300"
                      : "bg-slate-100 border-slate-300 text-slate-700"
                  }`}
                >
                  <AlertTriangle className="w-3 h-3" />
                  {selectedEnzymes.length === 0
                    ? "Select Restriction Enzymes"
                    : "Incompatible / Incomplete Digest"}
                </span>
              ) : isDirectional ? (
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                    t.isDark
                      ? "bg-emerald-500/15 border-emerald-400/35 text-emerald-300"
                      : "bg-emerald-50 border-emerald-300 text-emerald-800"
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
                      : "bg-amber-50 border-amber-300 text-amber-900"
                  }`}
                >
                  <AlertTriangle className="w-3 h-3" />
                  {hasSelfLigationRisk
                    ? dephosphorylateVector
                      ? "Non-Directional (rSAP Enabled)"
                      : "Self-Ligation Risk (Compatible / Blunt Ends)"
                    : "Non-Directional Ligation"}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* NEB Double-Digest Compatibility Banner */}
        {allSelectedEnzymes.length > 0 && (
          <div
            className={`rounded-xl border px-3.5 py-2.5 space-y-1.5 ${
              digestCompatibility.sequentialRequired ||
              digestCompatibility.starActivityWarnings.length > 0 ||
              digestCompatibility.warnings.length > 0
                ? t.isDark
                  ? "bg-amber-500/10 border-amber-500/30 text-amber-200"
                  : "bg-amber-50 border-amber-300 text-amber-950"
                : t.isDark
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                  : "bg-emerald-50 border-emerald-300 text-emerald-950"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 font-semibold">
                <Beaker className="w-3.5 h-3.5 shrink-0" />
                <span>NEB Digest Compatibility</span>
                <MetricHelpPopover
                  title="Methylation & Star Activity"
                  body={SCIENTIFIC_HELP.methylation}
                  theme={theme}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                <span
                  className={`rounded-md border px-2 py-0.5 font-semibold ${
                    digestCompatibility.sequentialRequired
                      ? t.isDark
                        ? "bg-rose-500/20 border-rose-400/40 text-rose-200"
                        : "bg-rose-100 border-rose-300 text-rose-900"
                      : t.isDark
                        ? "bg-white/8 border-white/15 text-slate-100"
                        : "bg-white border-slate-300 text-slate-800"
                  }`}
                >
                  Buffer: {digestCompatibility.recommendedBuffer}
                </span>
                <span
                  className={`rounded-md border px-2 py-0.5 ${
                    t.isDark
                      ? "bg-white/8 border-white/15 text-slate-200"
                      : "bg-white border-slate-300 text-slate-800"
                  }`}
                >
                  Temp:{" "}
                  {digestCompatibility.incubationTempC !== null
                    ? `${digestCompatibility.incubationTempC}°C`
                    : digestCompatibility.incubationTempsC.map((c) => `${c}°C`).join(" → ")}
                </span>
                <span
                  className={`rounded-md border px-2 py-0.5 ${
                    t.isDark
                      ? "bg-white/8 border-white/15 text-slate-200"
                      : "bg-white border-slate-300 text-slate-800"
                  }`}
                >
                  Heat Inact:{" "}
                  {digestCompatibility.heatInactivationTempC !== null
                    ? `${digestCompatibility.heatInactivationTempC}°C`
                    : "Spin-column cleanup"}
                </span>
              </div>
            </div>
            {digestCompatibility.warnings.length > 0 && (
              <ul className="list-disc pl-5 space-y-0.5 text-[11px]">
                {digestCompatibility.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Enzyme Picker (1 or 2 enzymes) with Cut Counts & Methylation Warnings */}
        <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Scissors className={`w-4 h-4 ${t.isDark ? "text-indigo-400" : "text-indigo-600"}`} />
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                {useIndependentInsertEnzymes
                  ? `Select ${activeEnzymeTarget === "vector" ? "Vector" : "Insert"} Enzymes (${activeSelectionList.length}/2)`
                  : `Select 1 or 2 Restriction Enzymes (${selectedEnzymes.length}/2)`}
              </h3>

              {useIndependentInsertEnzymes && (
                <div className={`inline-flex rounded-md border ${t.border} overflow-hidden text-[11px]`}>
                  <button
                    type="button"
                    onClick={() => setActiveEnzymeTarget("vector")}
                    className={`px-2.5 py-0.5 font-medium cursor-pointer transition-colors ${
                      activeEnzymeTarget === "vector"
                        ? t.isDark
                          ? "bg-indigo-500/25 text-indigo-200"
                          : "bg-indigo-100 text-indigo-900"
                        : t.textMuted
                    }`}
                  >
                    Vector ({selectedEnzymes.join(", ") || "none"})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveEnzymeTarget("insert")}
                    className={`px-2.5 py-0.5 font-medium cursor-pointer transition-colors ${
                      activeEnzymeTarget === "insert"
                        ? t.isDark
                          ? "bg-teal-500/25 text-teal-200"
                          : "bg-teal-100 text-teal-900"
                        : t.textMuted
                    }`}
                  >
                    Insert ({insertEnzymes.join(", ") || "none"})
                  </button>
                </div>
              )}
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
                {onlySharedEnzymes
                  ? useIndependentInsertEnzymes
                    ? activeEnzymeTarget === "vector"
                      ? "Showing Vector Cutters"
                      : "Showing Insert Cutters"
                    : "Showing Shared Cutters"
                  : "Show All Common"}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2 max-h-48 overflow-y-auto pr-1">
            {filteredEnzymes.map((enz) => {
              const selectedForActive = activeSelectionList.includes(enz.name);
              const selectedOnOther =
                useIndependentInsertEnzymes &&
                (activeEnzymeTarget === "vector"
                  ? insertEnzymes.includes(enz.name)
                  : selectedEnzymes.includes(enz.name));
              const stats = enzymeCatalogStats.get(enz.name);
              const vCuts = stats?.vectorCuts ?? 0;
              const iCuts = stats?.insertCuts ?? 0;
              const vBlocked = stats?.vectorBlocked ?? 0;
              const iBlocked = stats?.insertBlocked ?? 0;
              const hasBlocked = vBlocked > 0 || iBlocked > 0;
              const hasMeth = (stats?.methylationWarnings.length ?? 0) > 0 || hasBlocked;

              return (
                <button
                  key={enz.name}
                  type="button"
                  onClick={() => toggleEnzyme(enz.name)}
                  className={`rounded-lg border px-2.5 py-2 text-left transition-all cursor-pointer ${
                    selectedForActive
                      ? t.pillActive
                      : selectedOnOther
                        ? t.isDark
                          ? "bg-teal-500/10 border-teal-400/35 text-teal-200"
                          : "bg-teal-50 border-teal-300 text-teal-900"
                        : t.pillIdle
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-semibold truncate">{enz.name}</span>
                    {hasMeth && (
                      <span
                        title={`Methylation sensitivity: ${stats?.methylationWarnings.join(", ") || "Dam/Dcm/CpG"}${
                          hasBlocked ? " (site blocked by methylation)" : ""
                        }`}
                        className={`inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] font-mono uppercase ${
                          t.isDark
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        <ShieldAlert className="w-2.5 h-2.5" />
                        {hasBlocked ? "*" : stats?.methylationWarnings[0] ?? "Meth"}
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] opacity-80 truncate">
                    {enz.recognitionSeq} ({enz.overhangType === "blunt" ? "blunt" : enz.overhangType === "5_prime" ? "5'" : "3'"})
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 font-mono text-[11px]">
                    <span
                      className={
                        vCuts === 0 && vBlocked > 0
                          ? t.isDark
                            ? "text-rose-300 font-semibold"
                            : "text-rose-700 font-semibold"
                          : vCuts === 1
                            ? t.isDark
                              ? "text-emerald-300 font-semibold"
                              : "text-emerald-700 font-semibold"
                            : vCuts > 1
                              ? t.isDark
                                ? "text-amber-300"
                                : "text-amber-800"
                              : "opacity-60"
                      }
                    >
                      V:{vCuts}×{vBlocked > 0 ? "*" : ""}
                    </span>
                    <span className="opacity-40">·</span>
                    <span
                      className={
                        iCuts === 0 && iBlocked > 0
                          ? t.isDark
                            ? "text-rose-300 font-semibold"
                            : "text-rose-700 font-semibold"
                          : iCuts === 1
                            ? t.isDark
                              ? "text-emerald-300 font-semibold"
                              : "text-emerald-700 font-semibold"
                            : iCuts > 1
                              ? t.isDark
                                ? "text-amber-300"
                                : "text-amber-800"
                              : "opacity-60"
                      }
                    >
                      I:{iCuts}×{iBlocked > 0 ? "*" : ""}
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
                {vectorFragIdx === undefined
                  ? autoVectorFragIdx !== undefined
                    ? `Auto: Frag #${autoVectorFragIdx + 1}`
                    : "Auto-selected backbone"
                  : `Fragment #${vectorFragIdx + 1} selected`}
              </span>
            </div>

            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {vectorFragments.map((frag) => {
                const isExplicit = vectorFragIdx === frag.index;
                const isAuto = vectorFragIdx === undefined && autoVectorFragIdx === frag.index;
                const isHighlighted = isExplicit || isAuto;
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
                      isHighlighted ? t.pillActive : t.surfaceElevated
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-semibold">
                          Frag #{frag.index + 1} · {formatBp(frag.length)}
                        </span>
                        {isAuto && (
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${
                              t.isDark
                                ? "bg-emerald-500/20 text-emerald-300"
                                : "bg-emerald-100 text-emerald-800"
                            }`}
                          >
                            Auto
                          </span>
                        )}
                        {isExplicit && (
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${
                              t.isDark
                                ? "bg-indigo-500/30 text-indigo-200"
                                : "bg-indigo-200 text-indigo-900"
                            }`}
                          >
                            Selected
                          </span>
                        )}
                      </div>
                      <span className={`font-mono text-[11px] ${t.textMuted}`}>
                        {frag.start + 1}..{frag.end}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          t.isDark
                            ? "bg-cyan-500/15 text-cyan-300"
                            : "bg-cyan-50 text-cyan-900 border border-cyan-200"
                        }`}
                      >
                        {formatOverhangChip(frag.leftEnd)}
                      </span>
                      <span className={t.textMuted}>═══</span>
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          t.isDark
                            ? "bg-teal-500/15 text-teal-300"
                            : "bg-teal-50 text-teal-900 border border-teal-200"
                        }`}
                      >
                        {formatOverhangChip(frag.rightEnd)}
                      </span>
                    </div>
                    {feats.length > 0 && (
                      <div className={`mt-1.5 text-[11px] truncate ${t.textMuted}`}>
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
                {insertFragIdx === undefined
                  ? autoInsertFragIdx !== undefined
                    ? `Auto: Frag #${autoInsertFragIdx + 1}`
                    : "Auto-selected insert"
                  : `Fragment #${insertFragIdx + 1} selected`}
              </span>
            </div>

            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {insertFragments.map((frag) => {
                const isExplicit = insertFragIdx === frag.index;
                const isAuto = insertFragIdx === undefined && autoInsertFragIdx === frag.index;
                const isHighlighted = isExplicit || isAuto;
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
                      isHighlighted ? t.pillActive : t.surfaceElevated
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-semibold">
                          Frag #{frag.index + 1} · {formatBp(frag.length)}
                        </span>
                        {isAuto && (
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${
                              t.isDark
                                ? "bg-emerald-500/20 text-emerald-300"
                                : "bg-emerald-100 text-emerald-800"
                            }`}
                          >
                            Auto
                          </span>
                        )}
                        {isExplicit && (
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${
                              t.isDark
                                ? "bg-indigo-500/30 text-indigo-200"
                                : "bg-indigo-200 text-indigo-900"
                            }`}
                          >
                            Selected
                          </span>
                        )}
                      </div>
                      <span className={`font-mono text-[11px] ${t.textMuted}`}>
                        {frag.start + 1}..{frag.end}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          t.isDark
                            ? "bg-teal-500/15 text-teal-300"
                            : "bg-teal-50 text-teal-900 border border-teal-200"
                        }`}
                      >
                        {formatOverhangChip(frag.leftEnd)}
                      </span>
                      <span className={t.textMuted}>═══</span>
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          t.isDark
                            ? "bg-cyan-500/15 text-cyan-300"
                            : "bg-cyan-50 text-cyan-900 border border-cyan-200"
                        }`}
                      >
                        {formatOverhangChip(frag.rightEnd)}
                      </span>
                    </div>
                    {feats.length > 0 && (
                      <div className={`mt-1.5 text-[11px] truncate ${t.textMuted}`}>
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
                <Link2 className={`w-4 h-4 ${t.isDark ? "text-emerald-400" : "text-emerald-700"}`} />
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  Ligated Junctions &amp; Reading Frame Check
                </h3>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-xs">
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
                <button
                  type="button"
                  onClick={() => setShowProtocol((prev) => !prev)}
                  className={`inline-flex items-center gap-1 font-sans text-xs font-medium cursor-pointer ${
                    t.isDark
                      ? "text-indigo-300 hover:text-indigo-200"
                      : "text-indigo-700 hover:text-indigo-800"
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  {showProtocol ? "Hide Bench Protocol" : "Preview Bench Protocol"}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {simulation.result.junctions.map((junc) => {
                const formatted = formatJunctionOverhang(
                  junc.junctionSequence,
                  junc.metricLabel,
                );
                return (
                  <div
                    key={junc.index}
                    className={`rounded-lg border ${t.surfaceElevated} p-3 space-y-1.5`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 font-medium truncate">
                        <span className={t.textPrimary}>{junc.leftPartName}</span>
                        <ArrowRight
                          className={`w-3.5 h-3.5 shrink-0 ${
                            t.isDark ? "text-indigo-400" : "text-indigo-600"
                          }`}
                        />
                        <span className={t.textPrimary}>{junc.rightPartName}</span>
                      </div>

                      {junc.inFrame !== undefined ? (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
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
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            t.isDark
                              ? "bg-white/8 text-slate-300"
                              : "bg-slate-100 text-slate-700"
                          }`}
                        >
                          Non-Coding Scar
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 font-semibold ${
                            t.isDark
                              ? "bg-indigo-500/20 text-indigo-200"
                              : "bg-indigo-100 text-indigo-800"
                          }`}
                        >
                          {formatted.polarityLabel}
                        </span>
                        <span
                          className={`rounded px-2 py-0.5 select-all ${
                            t.isDark
                              ? "bg-[#0B0D12] text-cyan-300"
                              : "bg-slate-100 text-cyan-900"
                          }`}
                        >
                          {formatted.strandNotation}
                        </span>
                        {formatted.mateNote && (
                          <span className={`text-[11px] ${t.textMuted}`}>
                            ({formatted.mateNote})
                          </span>
                        )}
                      </div>
                      <span className={t.textMuted}>@ {junc.position + 1} bp</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Expandable Inline Bench Protocol Preview */}
        {simulation.result && showProtocol && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-2`}>
            <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
              Restriction Digest &amp; T4 Ligation Bench Protocol
            </h4>
            <pre
              className={`rounded-lg border p-3 text-[11px] font-mono whitespace-pre-wrap overflow-x-auto max-h-60 overflow-y-auto ${t.surfaceSubtle} ${t.textSecondary}`}
            >
              {simulation.result.protocolMarkdown}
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
