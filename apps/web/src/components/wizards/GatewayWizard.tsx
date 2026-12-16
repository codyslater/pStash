import React, { useEffect, useMemo, useState } from "react";
import {
  GATEWAY_ATT_SITES,
  findGatewaySite,
  simulateGatewayBP,
  simulateGatewayLR,
  type Construct,
  type GatewayCloningResult,
  type PolymeraseId,
  type Primer,
  type PrimerOrderEntry,
} from "@pstash/bio-core";
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { copyToClipboard } from "../panels/panelTheme";
import type { WizardPanelProps } from "./types";
import {
  CliFooterBar,
  ErrorBanner,
  ExportActionButtons,
  NonDnaExcludedNote,
  POLYMERASE_OPTIONS,
  WarningsBanner,
  cleanDnaInput,
  createCustomDnaConstruct,
  filterDnaConstructs,
  formatBp,
  getFeatureSpan,
  getWizardTheme,
  isDnaConstruct,
  safeFileSlug,
} from "./shared";

type GatewayUiMode = "bp" | "lr" | "multisite_lr";

interface EntryCloneDraft {
  uid: string;
  sourceType: "construct" | "custom";
  constructId: string;
  customName: string;
  customSequence: string;
}

const DEMO_CCDB_MARKER =
  "ATGCAGTTTAAGGTTTACACCTATAAAAGAGAGAGCCGTTATCGTCTGTTTGTGGATGTACAGAGTGATATTATTGACACGCCCGGGCGACGGATGGTGATCCCCCTGGCCAGTGCACGTCTGCTGTCAGATAAAGTCTCCCGTGAACTTTACCCGGTGGTGCATATCGGGGATGAAAGCTGGCGCATGATGACCACCGATATGGCCAGTGTGCCGGTCTCCGTTATCGGGGAAGAAGTGGCTGATCTCAGCCACCGCGAAAATGACATCAAAAACGCCATTAACCTGATGTTCTGGGGAATATAA";

function makeDemoDonorSequence(): string {
  const leftBackbone =
    "TCGCGCGTTTCGGTGATGACGGTGAAAACCTCTGACACATGCAGCTCCCGGAGACGGTCACAGCTTGTCTGTAAGCGGATGCCGGGAGCAGACAAGCCCGTCAGGGCGCGTCAGCGGGTGTTGGCGGGTGTCGGGGCTGGCTTAACTATGCGGCATCAGAGCAGATTGTACTGAGAGTGCACCATATGCGGTGTGAAATACCGCACAGATGCGTAAGGAGAAAATACCGCATCAGGCGCC";
  const rightBackbone =
    "GGCCGCGAATTCGTAATCATGGTCATAGCTGTTTCCTGTGTGAAATTGTTATCCGCTCACAATTCCACACAACATACGAGCCGGAAGCATAAVYGTAAAGCCTGGGGTGCCTAATGAGTGAGCTAACTCACATTAATTGCGTTGCGCTCACTGCCCGCTTTCCAGTCGGGAAACCTGTCGTGCCAGCTGCATTAATGAATCGGCCAACGCGCGGGGAGAGGCGGTTTGCGTATTGGGCGCT"
      .replace(/[^ACGT]/g, "A");
  return `${leftBackbone}${GATEWAY_ATT_SITES.attP1}${DEMO_CCDB_MARKER}${GATEWAY_ATT_SITES.attP2}${rightBackbone}`;
}

function makeDemoDestSequence(): string {
  const leftBackbone =
    "TGGCGAATGGGACGCGCCCTGTAGCGGCGCATTAAGCGCGGCGGGTGTGGTGGTTACGCGCAGCGTGACCGCTACACTTGCCAGCGCCCTAGCGCCCGCTCCTTTCGCTTTCTTCCCTTCCTTTCTCGCCACGTTCGCCGGCTTTCCCCGTCAAGCTCTAAATCGGGGGCTCCCTTTAGGGTTCCGATTTAGTGCTTTACGGCACCTCGACCCCAAAAAACTTGATTAGGGTGATGGTTCACGTAGTGGGCCATCGCCCTGATAGACGGTTTTTCGCCCTTTGACGTTGGAGTCCACGTTCTTTAATAGTGGACTCTTGTTCCAAACTGGAACAACACTCAACCCTATCTCGGTCTATTCTTTTGATTTATAAGGGATTTTGCCGATTTCGGCCTATTGGTTAAAAAATGAGCTGATTTAACAAAAATTTAACGCGAATTTTAACAAAATATTAACGCTTACAATTTAGGTGGCACTTTTCGGGGAAATGTGCGCGGAACCCCTATTTGTTTATTTTTCTAAATACATTCAAATATGTATCCGCTCATGAGACAATAACCCTGATAAATGCTTCAATAATATTGAAAAAGGAAGAGT";
  const rightBackbone =
    "CTGACTAGCTGATATCGGATCCGAATTCGAGCTCCGTCGACAAGCTTGCGGCCGCACTCGAGCACCACCACCACCACCACTGAGATCCGGCTGCTAACAAAGCCCGAAAGGAAGCTGAGTTGGCTGCTGCCACCGCTGAGCAATAACTAGCATAACCCCTTGGGGCCTCTAAACGGGTCTTGAGGGGTTTTTTGCTGAAAGGAGGAACTATATCCGGAT";
  return `${leftBackbone}${GATEWAY_ATT_SITES.attR1}${DEMO_CCDB_MARKER}${GATEWAY_ATT_SITES.attR2}${rightBackbone}`;
}

function makeDemoEntrySequence(insertSeq = "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATC"): string {
  return `GCTAGCTCAGTCCTAGGTATAATGCTAGC${GATEWAY_ATT_SITES.attL1}${insertSeq}${GATEWAY_ATT_SITES.attL2}GGATCCGTCGACCTGCAGGCATGCAAGCTT`;
}

function primerOrderToPrimer(entry: PrimerOrderEntry, idx: number): Primer {
  const isRev = entry.name.endsWith("_R");
  return {
    id: `gw-primer-${Date.now()}-${idx}`,
    name: entry.name,
    sequence: entry.sequence,
    start: 0,
    end: 0,
    strand: isRev ? -1 : 1,
    tailLength: isRev
      ? `GGGG${GATEWAY_ATT_SITES.attB2}`.length
      : `GGGG${GATEWAY_ATT_SITES.attB1}`.length,
    tm: entry.tm,
    tmFull: entry.tm,
    gcPercent: entry.gcPercent,
    color: "#EC4899",
    notes: entry.notes,
  };
}

export const GatewayWizard: React.FC<WizardPanelProps> = ({
  constructs,
  activeConstruct,
  defaultPolymerase,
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
  const activeDna = useMemo(
    () => (activeConstruct && isDnaConstruct(activeConstruct) ? activeConstruct : null),
    [activeConstruct],
  );

  // Detect any existing donor (attP1+attP2), destination (attR1+attR2), or entry clones (attL1+attL2)
  const detectedDonors = useMemo(
    () =>
      dnaConstructs.filter(
        (c) =>
          findGatewaySite(c.sequence, GATEWAY_ATT_SITES.attP1, GATEWAY_ATT_SITES.core1, "attP1") &&
          findGatewaySite(c.sequence, GATEWAY_ATT_SITES.attP2, GATEWAY_ATT_SITES.core2, "attP2"),
      ),
    [dnaConstructs],
  );
  const detectedDests = useMemo(
    () =>
      dnaConstructs.filter(
        (c) =>
          findGatewaySite(c.sequence, GATEWAY_ATT_SITES.attR1, GATEWAY_ATT_SITES.core1, "attR1") &&
          findGatewaySite(c.sequence, GATEWAY_ATT_SITES.attR2, GATEWAY_ATT_SITES.core2, "attR2"),
      ),
    [dnaConstructs],
  );
  const detectedEntries = useMemo(
    () =>
      dnaConstructs.filter(
        (c) =>
          findGatewaySite(c.sequence, GATEWAY_ATT_SITES.attL1, GATEWAY_ATT_SITES.core1, "attL1") &&
          findGatewaySite(c.sequence, GATEWAY_ATT_SITES.attL2, GATEWAY_ATT_SITES.core2, "attL2"),
      ),
    [dnaConstructs],
  );

  const [mode, setMode] = useState<GatewayUiMode>("bp");
  const [polymerase, setPolymerase] = useState<PolymeraseId>(defaultPolymerase ?? "q5");
  const [addKozak, setAddKozak] = useState(true);
  const [productName, setProductName] = useState("");
  const [showProtocol, setShowProtocol] = useState(false);
  const [copiedPrimerName, setCopiedPrimerName] = useState<string | null>(null);

  // BP Insert state
  const [bpInsertSource, setBpInsertSource] = useState<"construct" | "custom">("construct");
  const [bpInsertConstructId, setBpInsertConstructId] = useState<string>(
    () => activeDna?.id ?? dnaConstructs[0]?.id ?? "",
  );
  const [bpInsertFeatureId, setBpInsertFeatureId] = useState<string>(() => {
    const c = activeDna ?? dnaConstructs[0];
    const cds = c?.features.find((f) => f.type === "reporter" || f.type === "CDS");
    return cds?.id ?? "";
  });
  const [bpCustomInsertName, setBpCustomInsertName] = useState("GOI_Insert");
  const [bpCustomInsertSeq, setBpCustomInsertSeq] = useState("");

  // Donor Vector (BP)
  const [donorSource, setDonorSource] = useState<"construct" | "custom">(
    () => (detectedDonors.length > 0 ? "construct" : "custom"),
  );
  const [donorConstructId, setDonorConstructId] = useState<string>(
    () => detectedDonors[0]?.id ?? dnaConstructs[0]?.id ?? "",
  );
  const [donorCustomName, setDonorCustomName] = useState("pDONR221");
  const [donorCustomSeq, setDonorCustomSeq] = useState(makeDemoDonorSequence);

  // Destination Vector (LR / MultiSite-LR)
  const [destSource, setDestSource] = useState<"construct" | "custom">(
    () => (detectedDests.length > 0 ? "construct" : "custom"),
  );
  const [destConstructId, setDestConstructId] = useState<string>(
    () => detectedDests[0]?.id ?? dnaConstructs[0]?.id ?? "",
  );
  const [destCustomName, setDestCustomName] = useState("pDEST17");
  const [destCustomSeq, setDestCustomSeq] = useState(makeDemoDestSequence);

  // Entry Clones (LR / MultiSite-LR)
  const [entryClones, setEntryClones] = useState<EntryCloneDraft[]>(() => {
    if (detectedEntries.length > 0) {
      return [
        {
          uid: "entry-1",
          sourceType: "construct",
          constructId: detectedEntries[0].id,
          customName: "pENTR_1",
          customSequence: "",
        },
      ];
    }
    return [
      {
        uid: "entry-1",
        sourceType: "custom",
        constructId: dnaConstructs[0]?.id ?? "",
        customName: "pENTR-eGFP",
        customSequence: makeDemoEntrySequence(
          "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACGGCGACGTAAACGGCCACAAGTTCAGCGTGTCCGGC",
        ),
      },
    ];
  });

  useEffect(() => {
    if (defaultPolymerase) setPolymerase(defaultPolymerase);
  }, [defaultPolymerase]);

  // Ensure entryClones has >= 2 items when switching to MultiSite-LR
  useEffect(() => {
    if (mode === "multisite_lr" && entryClones.length < 2) {
      setEntryClones((prev) => [
        ...prev,
        {
          uid: `entry-${Date.now()}`,
          sourceType: detectedEntries[1] ? "construct" : "custom",
          constructId: detectedEntries[1]?.id ?? dnaConstructs[0]?.id ?? "",
          customName: "pENTR-Tag",
          customSequence: makeDemoEntrySequence(
            "GGAGGCGGAGGTAGCGGAGGCGGAGGTAGCCATCATCACCATCACCAT",
          ),
        },
      ]);
    } else if (mode === "lr" && entryClones.length > 1) {
      setEntryClones((prev) => prev.slice(0, 1));
    }
  }, [mode, entryClones.length, detectedEntries, dnaConstructs]);

  // Resolve BP insert construct + span
  const resolvedBpInsert = useMemo(() => {
    if (bpInsertSource === "custom") {
      const cleaned = cleanDnaInput(bpCustomInsertSeq);
      if (cleaned.length < 15) return null;
      return {
        construct: createCustomDnaConstruct(
          "gw-bp-custom-insert",
          bpCustomInsertName.trim() || "GOI_Insert",
          cleaned,
        ),
        start: 0,
        end: cleaned.length,
      };
    }
    const c = dnaConstructs.find((x) => x.id === bpInsertConstructId);
    if (!c) return null;
    const feat = c.features.find((f) => f.id === bpInsertFeatureId);
    if (feat && feat.segments.length > 0) {
      const span = getFeatureSpan(feat, c.sequence.length);
      return { construct: c, start: span.start, end: span.end };
    }
    return { construct: c, start: 0, end: c.sequence.length };
  }, [
    bpInsertSource,
    bpCustomInsertSeq,
    bpCustomInsertName,
    dnaConstructs,
    bpInsertConstructId,
    bpInsertFeatureId,
  ]);

  const resolvedDonor = useMemo<Construct | null>(() => {
    if (donorSource === "custom") {
      const cleaned = cleanDnaInput(donorCustomSeq);
      if (cleaned.length < 30) return null;
      return createCustomDnaConstruct(
        "gw-custom-donor",
        donorCustomName.trim() || "pDONR221",
        cleaned,
      );
    }
    return dnaConstructs.find((c) => c.id === donorConstructId) ?? null;
  }, [donorSource, donorCustomSeq, donorCustomName, dnaConstructs, donorConstructId]);

  const resolvedDest = useMemo<Construct | null>(() => {
    if (destSource === "custom") {
      const cleaned = cleanDnaInput(destCustomSeq);
      if (cleaned.length < 30) return null;
      return createCustomDnaConstruct(
        "gw-custom-dest",
        destCustomName.trim() || "pDEST17",
        cleaned,
      );
    }
    return dnaConstructs.find((c) => c.id === destConstructId) ?? null;
  }, [destSource, destCustomSeq, destCustomName, dnaConstructs, destConstructId]);

  const resolvedEntries = useMemo(() => {
    const out: Construct[] = [];
    for (const draft of entryClones) {
      if (draft.sourceType === "custom") {
        const cleaned = cleanDnaInput(draft.customSequence);
        if (cleaned.length < 30) return { entries: [] as Construct[], error: `Entry clone "${draft.customName || "Custom"}": paste valid DNA with attL1/attL2.` };
        out.push(
          createCustomDnaConstruct(
            `gw-entry-${draft.uid}`,
            draft.customName.trim() || "pENTR",
            cleaned,
          ),
        );
      } else {
        const match = dnaConstructs.find((c) => c.id === draft.constructId);
        if (!match) return { entries: [] as Construct[], error: "Select a valid entry clone from Vault." };
        out.push(match);
      }
    }
    return { entries: out, error: null };
  }, [entryClones, dnaConstructs]);

  // Site detection status indicators
  const bpSiteStatus = useMemo(() => {
    const insSeq = resolvedBpInsert?.construct.sequence ?? "";
    const donSeq = resolvedDonor?.sequence ?? "";
    return {
      hasAttB1: Boolean(findGatewaySite(insSeq, GATEWAY_ATT_SITES.attB1, GATEWAY_ATT_SITES.core1, "attB1")),
      hasAttB2: Boolean(findGatewaySite(insSeq, GATEWAY_ATT_SITES.attB2, GATEWAY_ATT_SITES.core2, "attB2")),
      hasAttP1: Boolean(findGatewaySite(donSeq, GATEWAY_ATT_SITES.attP1, GATEWAY_ATT_SITES.core1, "attP1")),
      hasAttP2: Boolean(findGatewaySite(donSeq, GATEWAY_ATT_SITES.attP2, GATEWAY_ATT_SITES.core2, "attP2")),
    };
  }, [resolvedBpInsert, resolvedDonor]);

  const lrSiteStatus = useMemo(() => {
    const destSeq = resolvedDest?.sequence ?? "";
    const hasAttR1 = Boolean(findGatewaySite(destSeq, GATEWAY_ATT_SITES.attR1, GATEWAY_ATT_SITES.core1, "attR1"));
    const hasAttR2 = Boolean(findGatewaySite(destSeq, GATEWAY_ATT_SITES.attR2, GATEWAY_ATT_SITES.core2, "attR2"));
    const entryChecks = resolvedEntries.entries.map((c) => ({
      name: c.name,
      hasAttL1: Boolean(findGatewaySite(c.sequence, GATEWAY_ATT_SITES.attL1, GATEWAY_ATT_SITES.core1, "attL1")),
      hasAttL2: Boolean(findGatewaySite(c.sequence, GATEWAY_ATT_SITES.attL2, GATEWAY_ATT_SITES.core2, "attL2")),
    }));
    return { hasAttR1, hasAttR2, entryChecks };
  }, [resolvedDest, resolvedEntries.entries]);

  const simulation = useMemo<{
    result: GatewayCloningResult | null;
    error: string | null;
  }>(() => {
    try {
      if (mode === "bp") {
        if (!resolvedBpInsert) {
          return { result: null, error: "Select or paste a valid insert sequence (>= 15 bp)." };
        }
        if (!resolvedDonor) {
          return { result: null, error: "Select or paste a donor vector containing attP1 and attP2 sites." };
        }
        const res = simulateGatewayBP({
          insert: resolvedBpInsert.construct,
          insertStart: resolvedBpInsert.start,
          insertEnd: resolvedBpInsert.end,
          donorVector: resolvedDonor,
          addKozak,
          outputName: productName.trim() || undefined,
          thermo: { polymerase },
        });
        return { result: res, error: null };
      }

      if (resolvedEntries.error) {
        return { result: null, error: resolvedEntries.error };
      }
      if (resolvedEntries.entries.length === 0) {
        return { result: null, error: "Add at least one entry clone with attL1/attL2 sites." };
      }
      if (!resolvedDest) {
        return { result: null, error: "Select or paste a destination vector containing attR1 and attR2 sites." };
      }
      const res = simulateGatewayLR({
        entryClones: resolvedEntries.entries,
        destinationVector: resolvedDest,
        outputName: productName.trim() || undefined,
        thermo: { polymerase },
      });
      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    mode,
    resolvedBpInsert,
    resolvedDonor,
    addKozak,
    productName,
    polymerase,
    resolvedEntries,
    resolvedDest,
  ]);

  const cliCommand = useMemo(() => {
    const outSlug = safeFileSlug(
      simulation.result?.construct.name || productName || (mode === "bp" ? "pENTR_clone" : "pEXP_clone"),
    );
    if (mode === "bp") {
      const ins = safeFileSlug(resolvedBpInsert?.construct.name || "insert");
      const don = safeFileSlug(resolvedDonor?.name || "pDONR221");
      return `pstash clone gateway --bp ${ins}.pstash.json --donor ${don}.pstash.json${addKozak ? " --kozak" : ""} -o ${outSlug}.pstash.json`;
    }
    const entries = resolvedEntries.entries
      .map((e) => `${safeFileSlug(e.name)}.pstash.json`)
      .join(" ");
    const dest = safeFileSlug(resolvedDest?.name || "pDEST17");
    return `pstash clone gateway --lr ${entries || "pENTR.pstash.json"} --dest ${dest}.pstash.json -o ${outSlug}.pstash.json`;
  }, [mode, simulation.result, productName, resolvedBpInsert, resolvedDonor, addKozak, resolvedEntries.entries, resolvedDest]);

  const handleCopyPrimer = (entry: PrimerOrderEntry) => {
    void copyToClipboard(entry.sequence);
    setCopiedPrimerName(entry.name);
    setTimeout(() => setCopiedPrimerName((prev) => (prev === entry.name ? null : prev)), 1500);
  };

  const handleCreateConstruct = () => {
    if (!simulation.result) return;
    const primersToSave: Primer[] = [
      ...simulation.result.primers,
      ...simulation.result.primerOrders.map((po, i) => primerOrderToPrimer(po, i)),
    ];
    onConstructCreated(simulation.result.construct, primersToSave);
    onClose();
  };

  const selectedBpConstruct = dnaConstructs.find((c) => c.id === bpInsertConstructId);

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
        <NonDnaExcludedNote excludedCount={excludedCount} theme={theme} />

        {/* Reaction Mode & Summary Row */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className={`lg:col-span-8 rounded-xl border ${t.surface} p-4 space-y-3.5`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ArrowLeftRight
                  className={`w-4 h-4 ${t.isDark ? "text-pink-400" : "text-pink-600"}`}
                />
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  Gateway Recombination Mode
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "bp", label: "BP Clonase", sub: "attB × attP → attL" },
                    { id: "lr", label: "LR Clonase", sub: "attL × attR → attB" },
                    { id: "multisite_lr", label: "MultiSite LR", sub: "2–4 Entry Clones" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMode(m.id)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      mode === m.id ? t.pillActive : t.pillIdle
                    }`}
                    title={m.sub}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                  Product Name (optional)
                </label>
                <input
                  type="text"
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder={mode === "bp" ? "pENTR-Insert" : "pEXP-Expression"}
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
                />
              </div>

              <div className="space-y-1.5">
                <span className={`block text-[11px] font-medium ${t.textMuted}`}>
                  Polymerase (attB PCR)
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {POLYMERASE_OPTIONS.map((poly) => (
                    <button
                      key={poly.id}
                      type="button"
                      onClick={() => setPolymerase(poly.id)}
                      className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        polymerase === poly.id ? t.pillActive : t.pillIdle
                      }`}
                    >
                      {poly.shortLabel}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {mode === "bp" && (
              <label className={`inline-flex items-center gap-2 text-xs cursor-pointer ${t.textSecondary}`}>
                <input
                  type="checkbox"
                  checked={addKozak}
                  onChange={(e) => setAddKozak(e.target.checked)}
                  className="rounded accent-indigo-500"
                />
                <span>Include 5&apos; Kozak consensus (<code>GCCACC</code>) in attB1 forward primer</span>
              </label>
            )}
          </div>

          {/* Live Product Status Card */}
          <div className={`lg:col-span-4 rounded-xl border ${t.surface} p-4 flex flex-col justify-between gap-2.5`}>
            <div className="flex items-center justify-between gap-2">
              <span className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Reaction Status
              </span>
              {simulation.result && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                    t.isDark
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  {simulation.result.reaction} Ready
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className={`rounded-lg border ${t.surfaceSubtle} px-3 py-2`}>
                <div className={`text-[11px] uppercase tracking-wider ${t.textMuted}`}>
                  Clone Size
                </div>
                <div className={`font-mono tabular-nums text-base font-semibold ${t.textPrimary}`}>
                  {simulation.result
                    ? formatBp(simulation.result.construct.sequence.length)
                    : "—"}
                </div>
              </div>
              <div className={`rounded-lg border ${t.surfaceSubtle} px-3 py-2`}>
                <div className={`text-[11px] uppercase tracking-wider ${t.textMuted}`}>
                  Scar Sites
                </div>
                <div className={`font-mono tabular-nums text-base font-semibold ${t.textPrimary}`}>
                  {simulation.result ? simulation.result.scarSites.length : "—"}
                </div>
              </div>
            </div>

            {/* ccdB removal & In-Frame badges */}
            {simulation.result && (
              <div className="flex flex-wrap gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                    simulation.result.ccdBRemoved
                      ? t.isDark
                        ? "bg-emerald-500/15 border-emerald-400/35 text-emerald-300"
                        : "bg-emerald-50 border-emerald-300 text-emerald-800"
                      : t.isDark
                        ? "bg-amber-500/15 border-amber-400/35 text-amber-200"
                        : "bg-amber-50 border-amber-300 text-amber-900"
                  }`}
                >
                  {simulation.result.ccdBRemoved ? (
                    <ShieldCheck className="w-3 h-3" />
                  ) : (
                    <ShieldAlert className="w-3 h-3" />
                  )}
                  {simulation.result.ccdBRemoved ? "ccdB Removed" : "No ccdB Detected"}
                </span>

                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                    simulation.result.inFrameAcrossScars
                      ? t.isDark
                        ? "bg-cyan-500/15 border-cyan-400/35 text-cyan-200"
                        : "bg-cyan-50 border-cyan-300 text-cyan-800"
                      : t.isDark
                        ? "bg-amber-500/15 border-amber-400/35 text-amber-200"
                        : "bg-amber-50 border-amber-300 text-amber-900"
                  }`}
                >
                  {simulation.result.inFrameAcrossScars
                    ? "In-Frame Across Scars"
                    : "Check Frame (≠ 3n bp)"}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Inputs: BP vs LR / MultiSite-LR */}
        {mode === "bp" ? (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Insert / attB PCR Template */}
            <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                    1. Insert (attB1 / attB2 Flanked or PCR Template)
                  </h4>
                  <p className={`text-[11px] ${t.textMuted}`}>
                    {bpSiteStatus.hasAttB1 && bpSiteStatus.hasAttB2
                      ? "Existing attB1/attB2 recombination sites detected."
                      : "No attB sites found — attB1/attB2-tailed PCR primers will be auto-designed."}
                  </p>
                </div>
                <div className={`flex rounded-md border ${t.border} overflow-hidden text-[11px]`}>
                  <button
                    type="button"
                    onClick={() => setBpInsertSource("construct")}
                    className={`px-2 py-1 cursor-pointer ${
                      bpInsertSource === "construct" ? t.pillActive : t.textMuted
                    }`}
                  >
                    Vault
                  </button>
                  <button
                    type="button"
                    onClick={() => setBpInsertSource("custom")}
                    className={`px-2 py-1 cursor-pointer ${
                      bpInsertSource === "custom" ? t.pillActive : t.textMuted
                    }`}
                  >
                    Custom
                  </button>
                </div>
              </div>

              {bpInsertSource === "construct" ? (
                <div className="space-y-2">
                  <select
                    value={bpInsertConstructId}
                    onChange={(e) => {
                      setBpInsertConstructId(e.target.value);
                      setBpInsertFeatureId("");
                    }}
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                  >
                    {dnaConstructs.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.sequence.length.toLocaleString()} bp)
                      </option>
                    ))}
                  </select>
                  <select
                    value={bpInsertFeatureId}
                    onChange={(e) => setBpInsertFeatureId(e.target.value)}
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                  >
                    <option value="">Entire construct</option>
                    {(selectedBpConstruct?.features ?? []).map((f) => {
                      const span = getFeatureSpan(
                        f,
                        selectedBpConstruct?.sequence.length ?? 0,
                      );
                      return (
                        <option key={f.id} value={f.id}>
                          Feature: {f.name} ({f.type}, {span.length} bp)
                        </option>
                      );
                    })}
                  </select>
                </div>
              ) : (
                <div className="space-y-2">
                  <input
                    type="text"
                    value={bpCustomInsertName}
                    onChange={(e) => setBpCustomInsertName(e.target.value)}
                    placeholder="Insert name"
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
                  />
                  <textarea
                    rows={3}
                    value={bpCustomInsertSeq}
                    onChange={(e) => setBpCustomInsertSeq(e.target.value)}
                    placeholder="Paste 5' -> 3' insert DNA (>= 15 bp)..."
                    className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-[11px] outline-none ${t.input}`}
                  />
                </div>
              )}

              <div className="flex flex-wrap gap-1.5 text-[11px] font-mono">
                <span className={`rounded px-2 py-0.5 border ${bpSiteStatus.hasAttB1 ? t.pillActive : t.pillIdle}`}>
                  attB1: {bpSiteStatus.hasAttB1 ? "Detected" : "Primer Tail"}
                </span>
                <span className={`rounded px-2 py-0.5 border ${bpSiteStatus.hasAttB2 ? t.pillActive : t.pillIdle}`}>
                  attB2: {bpSiteStatus.hasAttB2 ? "Detected" : "Primer Tail"}
                </span>
              </div>
            </div>

            {/* Donor Vector (attP1 / attP2) */}
            <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                    2. Donor Vector (attP1 · ccdB · attP2)
                  </h4>
                  <p className={`text-[11px] ${t.textMuted}`}>
                    Select a Vault pDONR vector or use the built-in pDONR221 template.
                  </p>
                </div>
                <div className={`flex rounded-md border ${t.border} overflow-hidden text-[11px]`}>
                  <button
                    type="button"
                    onClick={() => setDonorSource("construct")}
                    className={`px-2 py-1 cursor-pointer ${
                      donorSource === "construct" ? t.pillActive : t.textMuted
                    }`}
                  >
                    Vault
                  </button>
                  <button
                    type="button"
                    onClick={() => setDonorSource("custom")}
                    className={`px-2 py-1 cursor-pointer ${
                      donorSource === "custom" ? t.pillActive : t.textMuted
                    }`}
                  >
                    Custom / Demo
                  </button>
                </div>
              </div>

              {donorSource === "construct" ? (
                <select
                  value={donorConstructId}
                  onChange={(e) => setDonorConstructId(e.target.value)}
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                >
                  {dnaConstructs.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.sequence.length.toLocaleString()} bp)
                    </option>
                  ))}
                </select>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={donorCustomName}
                      onChange={(e) => setDonorCustomName(e.target.value)}
                      placeholder="pDONR221"
                      className={`flex-1 rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setDonorCustomName("pDONR221");
                        setDonorCustomSeq(makeDemoDonorSequence());
                      }}
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
                    >
                      Load Demo pDONR221
                    </button>
                  </div>
                  <textarea
                    rows={3}
                    value={donorCustomSeq}
                    onChange={(e) => setDonorCustomSeq(e.target.value)}
                    placeholder="Paste donor vector sequence containing attP1 & attP2..."
                    className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-[11px] outline-none ${t.input}`}
                  />
                </div>
              )}

              <div className="flex flex-wrap gap-1.5 text-[11px] font-mono">
                <span className={`rounded px-2 py-0.5 border ${bpSiteStatus.hasAttP1 ? t.pillActive : t.pillIdle}`}>
                  attP1: {bpSiteStatus.hasAttP1 ? "Present" : "Missing"}
                </span>
                <span className={`rounded px-2 py-0.5 border ${bpSiteStatus.hasAttP2 ? t.pillActive : t.pillIdle}`}>
                  attP2: {bpSiteStatus.hasAttP2 ? "Present" : "Missing"}
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Entry Clones (1 for LR, 2–4 for MultiSite-LR) */}
            <div className={`lg:col-span-7 rounded-xl border ${t.surface} p-4 space-y-3`}>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                    1. Entry Clone{mode === "multisite_lr" ? "s" : ""} (attL1 / attL2)
                  </h4>
                  <p className={`text-[11px] ${t.textMuted}`}>
                    {mode === "multisite_lr"
                      ? "Order 2–4 entry clones to assemble via MultiSite Gateway LR Clonase II Plus."
                      : "Select an entry clone containing canonical attL1 and attL2 sites."}
                  </p>
                </div>
                {mode === "multisite_lr" && (
                  <button
                    type="button"
                    disabled={entryClones.length >= 4}
                    onClick={() =>
                      setEntryClones((prev) => [
                        ...prev,
                        {
                          uid: `entry-${Date.now()}`,
                          sourceType: "custom",
                          constructId: dnaConstructs[0]?.id ?? "",
                          customName: `pENTR_${prev.length + 1}`,
                          customSequence: makeDemoEntrySequence(),
                        },
                      ])
                    }
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium cursor-pointer disabled:opacity-40 ${t.buttonSecondary}`}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Entry
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                {entryClones.map((draft, idx) => {
                  const status = lrSiteStatus.entryChecks[idx];
                  return (
                    <div
                      key={draft.uid}
                      className={`rounded-lg border ${t.surfaceElevated} p-3 space-y-2`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`inline-flex items-center justify-center w-5 h-5 rounded font-mono text-[11px] font-bold ${t.pillActive}`}>
                          {idx + 1}
                        </span>
                        <div className={`flex rounded-md border ${t.border} overflow-hidden text-[11px]`}>
                          <button
                            type="button"
                            onClick={() =>
                              setEntryClones((prev) =>
                                prev.map((x) =>
                                  x.uid === draft.uid ? { ...x, sourceType: "construct" } : x,
                                ),
                              )
                            }
                            className={`px-2 py-0.5 cursor-pointer ${
                              draft.sourceType === "construct" ? t.pillActive : t.textMuted
                            }`}
                          >
                            Vault
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setEntryClones((prev) =>
                                prev.map((x) =>
                                  x.uid === draft.uid ? { ...x, sourceType: "custom" } : x,
                                ),
                              )
                            }
                            className={`px-2 py-0.5 cursor-pointer ${
                              draft.sourceType === "custom" ? t.pillActive : t.textMuted
                            }`}
                          >
                            Custom / Demo
                          </button>
                        </div>

                        {draft.sourceType === "construct" ? (
                          <select
                            value={draft.constructId}
                            onChange={(e) =>
                              setEntryClones((prev) =>
                                prev.map((x) =>
                                  x.uid === draft.uid ? { ...x, constructId: e.target.value } : x,
                                ),
                              )
                            }
                            className={`flex-1 min-w-[140px] rounded-lg border px-2 py-1 text-xs outline-none ${t.select}`}
                          >
                            {dnaConstructs.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name} ({c.sequence.length.toLocaleString()} bp)
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={draft.customName}
                            onChange={(e) =>
                              setEntryClones((prev) =>
                                prev.map((x) =>
                                  x.uid === draft.uid ? { ...x, customName: e.target.value } : x,
                                ),
                              )
                            }
                            className={`flex-1 rounded-lg border px-2 py-1 text-xs outline-none ${t.input}`}
                          />
                        )}

                        {mode === "multisite_lr" && (
                          <div className="flex items-center gap-0.5 ml-auto">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() =>
                                setEntryClones((prev) => {
                                  const next = [...prev];
                                  [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                  return next;
                                })
                              }
                              className={`p-1 rounded cursor-pointer disabled:opacity-30 ${t.buttonGhost}`}
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === entryClones.length - 1}
                              onClick={() =>
                                setEntryClones((prev) => {
                                  const next = [...prev];
                                  [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                                  return next;
                                })
                              }
                              className={`p-1 rounded cursor-pointer disabled:opacity-30 ${t.buttonGhost}`}
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={entryClones.length <= 2}
                              onClick={() =>
                                setEntryClones((prev) => prev.filter((x) => x.uid !== draft.uid))
                              }
                              className={`p-1 rounded cursor-pointer disabled:opacity-30 ${t.buttonGhost}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>

                      {draft.sourceType === "custom" && (
                        <textarea
                          rows={2}
                          value={draft.customSequence}
                          onChange={(e) =>
                            setEntryClones((prev) =>
                              prev.map((x) =>
                                x.uid === draft.uid ? { ...x, customSequence: e.target.value } : x,
                              ),
                            )
                          }
                          placeholder="Paste entry clone DNA containing attL1 & attL2..."
                          className={`w-full rounded-lg border px-2 py-1 font-mono text-[11px] outline-none ${t.input}`}
                        />
                      )}

                      {status && (
                        <div className="flex gap-1.5 text-[11px] font-mono">
                          <span className={`rounded px-1.5 py-0.5 border ${status.hasAttL1 ? t.pillActive : t.pillIdle}`}>
                            attL1: {status.hasAttL1 ? "Present" : "Missing"}
                          </span>
                          <span className={`rounded px-1.5 py-0.5 border ${status.hasAttL2 ? t.pillActive : t.pillIdle}`}>
                            attL2: {status.hasAttL2 ? "Present" : "Missing"}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Destination Vector (attR1 / attR2) */}
            <div className={`lg:col-span-5 rounded-xl border ${t.surface} p-4 space-y-3`}>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                    2. Destination Vector (attR1 · ccdB · attR2)
                  </h4>
                  <p className={`text-[11px] ${t.textMuted}`}>
                    Select a pDEST vector from Vault or use built-in pDEST17.
                  </p>
                </div>
                <div className={`flex rounded-md border ${t.border} overflow-hidden text-[11px]`}>
                  <button
                    type="button"
                    onClick={() => setDestSource("construct")}
                    className={`px-2 py-1 cursor-pointer ${
                      destSource === "construct" ? t.pillActive : t.textMuted
                    }`}
                  >
                    Vault
                  </button>
                  <button
                    type="button"
                    onClick={() => setDestSource("custom")}
                    className={`px-2 py-1 cursor-pointer ${
                      destSource === "custom" ? t.pillActive : t.textMuted
                    }`}
                  >
                    Custom / Demo
                  </button>
                </div>
              </div>

              {destSource === "construct" ? (
                <select
                  value={destConstructId}
                  onChange={(e) => setDestConstructId(e.target.value)}
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                >
                  {dnaConstructs.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.sequence.length.toLocaleString()} bp)
                    </option>
                  ))}
                </select>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={destCustomName}
                      onChange={(e) => setDestCustomName(e.target.value)}
                      placeholder="pDEST17"
                      className={`flex-1 rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setDestCustomName("pDEST17");
                        setDestCustomSeq(makeDemoDestSequence());
                      }}
                      className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
                    >
                      Load Demo pDEST17
                    </button>
                  </div>
                  <textarea
                    rows={4}
                    value={destCustomSeq}
                    onChange={(e) => setDestCustomSeq(e.target.value)}
                    placeholder="Paste destination vector sequence containing attR1 & attR2..."
                    className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-[11px] outline-none ${t.input}`}
                  />
                </div>
              )}

              <div className="flex flex-wrap gap-1.5 text-[11px] font-mono">
                <span className={`rounded px-2 py-0.5 border ${lrSiteStatus.hasAttR1 ? t.pillActive : t.pillIdle}`}>
                  attR1: {lrSiteStatus.hasAttR1 ? "Present" : "Missing"}
                </span>
                <span className={`rounded px-2 py-0.5 border ${lrSiteStatus.hasAttR2 ? t.pillActive : t.pillIdle}`}>
                  attR2: {lrSiteStatus.hasAttR2 ? "Present" : "Missing"}
                </span>
              </div>
            </div>
          </div>
        )}

        <ErrorBanner error={simulation.error} theme={theme} />
        {simulation.result && (
          <WarningsBanner warnings={simulation.result.warnings} theme={theme} />
        )}

        {/* Recombination Scars & Junctions */}
        {simulation.result && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
            <div className="flex items-center justify-between">
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Generated Recombination Scars ({simulation.result.scarSites.length})
              </h3>
              <span className={`text-[11px] font-mono ${t.textMuted}`}>
                {mode === "bp" ? "attB × attP → attL1 / attL2" : "attL × attR → attB1 / attB2"}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {simulation.result.scarSites.map((scar) => (
                <div
                  key={`${scar.name}-${scar.start}`}
                  className={`rounded-lg border ${t.surfaceElevated} p-3 space-y-1.5`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className={`font-mono font-semibold ${t.isDark ? "text-pink-300" : "text-pink-700"}`}>
                      {scar.name}
                    </span>
                    <span className={`font-mono text-[11px] ${t.textMuted}`}>
                      {scar.start + 1}..{scar.end} ({scar.end - scar.start} bp)
                    </span>
                  </div>
                  <div
                    className={`rounded px-2 py-1 font-mono text-[11px] break-all select-all ${
                      t.isDark ? "bg-[#0B0D12] text-cyan-300" : "bg-slate-100 text-cyan-800"
                    }`}
                  >
                    5&apos;-{scar.sequence}-3&apos;
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* attB Primer Orders Table (BP mode) */}
        {simulation.result && simulation.result.primerOrders.length > 0 && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-2.5`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  attB Primer Orders ({simulation.result.primerOrders.length})
                </h3>
                <p className={`text-[11px] ${t.textMuted}`}>
                  Includes 4G clamp + canonical 25-bp attB1/attB2 recombination tails (highlighted in cyan).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowProtocol((v) => !v)}
                className={`inline-flex items-center gap-1 text-xs font-medium cursor-pointer ${
                  t.isDark ? "text-indigo-300 hover:text-indigo-200" : "text-indigo-700 hover:text-indigo-800"
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                {showProtocol ? "Hide Bench Protocol" : "Preview Bench Protocol"}
              </button>
            </div>

            <div className={`rounded-lg border ${t.border} overflow-hidden`}>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className={`border-b text-[11px] font-semibold uppercase tracking-wider ${t.tableHeader}`}>
                      <th className="py-2 px-3">Oligo</th>
                      <th className="py-2 px-3">Sequence (5&apos; → 3&apos;)</th>
                      <th className="py-2 px-2.5 text-right">Len</th>
                      <th className="py-2 px-2.5 text-right">Tm</th>
                      <th className="py-2 px-2.5 text-right">GC%</th>
                      <th className="py-2 px-2.5 text-right">Scale</th>
                      <th className="py-2 px-2 text-right">
                        <span className="sr-only">Copy</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className={`divide-y ${t.isDark ? "divide-white/6" : "divide-slate-200/80"}`}>
                    {simulation.result.primerOrders.map((po) => {
                      const tailLen = po.name.endsWith("_R")
                        ? `GGGG${GATEWAY_ATT_SITES.attB2}`.length
                        : `GGGG${GATEWAY_ATT_SITES.attB1}${addKozak ? "GCCACC" : ""}`.length;
                      const tail = po.sequence.slice(0, Math.min(tailLen, po.sequence.length));
                      const core = po.sequence.slice(Math.min(tailLen, po.sequence.length));
                      return (
                        <tr key={po.name} className={`${t.tableRowHover} text-xs`}>
                          <td className="py-2 px-3 font-medium whitespace-nowrap">{po.name}</td>
                          <td className="py-2 px-3 font-mono text-[11px] max-w-[360px] break-all select-all">
                            <span className={t.isDark ? "text-cyan-300 font-semibold" : "text-cyan-700 font-semibold"}>
                              {tail}
                            </span>
                            <span className={t.textPrimary}>{core}</span>
                          </td>
                          <td className={`py-2 px-2.5 text-right font-mono tabular-nums ${t.textSecondary}`}>
                            {po.length} nt
                          </td>
                          <td className="py-2 px-2.5 text-right font-mono tabular-nums">
                            {po.tm !== undefined ? `${po.tm.toFixed(1)}°C` : "—"}
                          </td>
                          <td className={`py-2 px-2.5 text-right font-mono tabular-nums ${t.textSecondary}`}>
                            {po.gcPercent !== undefined ? `${po.gcPercent.toFixed(0)}%` : "—"}
                          </td>
                          <td className={`py-2 px-2.5 text-right font-mono text-[11px] ${t.textMuted}`}>
                            {po.scale} / {po.purification}
                          </td>
                          <td className="py-2 px-2 text-right">
                            <button
                              type="button"
                              onClick={() => handleCopyPrimer(po)}
                              aria-label={`Copy ${po.name}`}
                              className={`inline-flex items-center justify-center rounded-md border p-1 cursor-pointer ${t.buttonSecondary}`}
                            >
                              {copiedPrimerName === po.name ? (
                                <Check className="h-3.5 w-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Protocol toggle for LR mode when primerOrders is empty */}
        {simulation.result && simulation.result.primerOrders.length === 0 && (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setShowProtocol((v) => !v)}
              className={`inline-flex items-center gap-1 text-xs font-medium cursor-pointer ${
                t.isDark ? "text-indigo-300 hover:text-indigo-200" : "text-indigo-700 hover:text-indigo-800"
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              {showProtocol ? "Hide Bench Protocol" : "Preview Bench Protocol"}
            </button>
          </div>
        )}

        {showProtocol && simulation.result && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-2`}>
            <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
              Gateway {simulation.result.reaction} Bench Protocol
            </h4>
            <pre
              className={`rounded-lg border p-3 text-[11px] font-mono whitespace-pre-wrap overflow-x-auto max-h-60 overflow-y-auto ${t.surfaceSubtle} ${t.textSecondary}`}
            >
              {simulation.result.protocolMarkdown}
            </pre>
          </div>
        )}
      </div>

      {/* Pinned Footer */}
      <CliFooterBar
        command={cliCommand}
        theme={theme}
        onCopyCli={onCopyCli}
        actions={
          <>
            <ExportActionButtons
              primerOrders={simulation.result?.primerOrders}
              protocolMarkdown={simulation.result?.protocolMarkdown}
              baseName={simulation.result?.construct.name || productName || "Gateway_Clone"}
              theme={theme}
            />
            <button
              type="button"
              onClick={handleCreateConstruct}
              disabled={!simulation.result}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Create Construct
            </button>
          </>
        }
      />
    </div>
  );
};
