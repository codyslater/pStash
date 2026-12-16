import React, { useEffect, useMemo, useState } from "react";
import {
  cloneGoldenGate,
  domesticateSequence,
  findRestrictionSites,
  reverseComplement,
  scoreGoldenGateOverhangs,
  selectOptimalOverhangs,
  sliceCircular,
  type CloningPart,
  type Construct,
  type ExtendedDomesticationResult,
  type ExtendedGoldenGateEnzyme,
  type ExtendedGoldenGateFidelityReport,
  type Feature,
  type FeatureSegment,
  type GoldenGateCloningResult,
  type PolymeraseId,
  type Strand,
  type TargetOrganism,
} from "@crackgene/bio-core";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  FlipHorizontal2,
  Grid3X3,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import { MetricHelpPopover, SCIENTIFIC_HELP } from "../panels/MetricHelpPopover";
import type { WizardPanelProps } from "./types";
import {
  CliFooterBar,
  ErrorBanner,
  ExportActionButtons,
  NonDnaExcludedNote,
  ORGANISM_OPTIONS,
  PrimerTable,
  VerifiedBadge,
  WarningsBanner,
  cleanDnaInput,
  filterDnaConstructs,
  formatBp,
  formatCliPartSpec,
  getFeatureSpan,
  getWizardTheme,
  isDnaConstruct,
  resolvePartDraft,
  safeFileSlug,
  type PartDraft,
} from "./shared";

const GG_ENZYMES: Array<{
  id: ExtendedGoldenGateEnzyme;
  motif: string;
  overhangLen: number;
  temp: string;
}> = [
  { id: "BsaI", motif: "GGTCTC", overhangLen: 4, temp: "37°C" },
  { id: "BsmBI", motif: "CGTCTC", overhangLen: 4, temp: "42°C" },
  { id: "BbsI", motif: "GAAGAC", overhangLen: 4, temp: "37°C" },
  { id: "Esp3I", motif: "CGTCTC", overhangLen: 4, temp: "37°C" },
  { id: "SapI", motif: "GCTCTTC", overhangLen: 3, temp: "37°C" },
  { id: "PaqCI", motif: "CACCTGC", overhangLen: 4, temp: "37°C" },
];

const AA_THREE: Record<string, string> = {
  A: "Ala", R: "Arg", N: "Asn", D: "Asp", C: "Cys",
  E: "Glu", Q: "Gln", G: "Gly", H: "His", I: "Ile",
  L: "Leu", K: "Lys", M: "Met", F: "Phe", P: "Pro",
  S: "Ser", T: "Thr", W: "Trp", Y: "Tyr", V: "Val",
  "*": "Stop",
};

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function expandLinearSegments(seg: FeatureSegment, seqLen: number): FeatureSegment[] {
  if (seqLen === 0) return [];
  if (seg.start <= seg.end) {
    const s = Math.max(0, Math.min(seqLen, seg.start));
    const e = Math.max(0, Math.min(seqLen, seg.end));
    return e > s ? [{ start: s, end: e }] : [];
  }
  const out: FeatureSegment[] = [];
  if (seg.start < seqLen) out.push({ start: seg.start, end: seqLen });
  if (seg.end > 0) out.push({ start: 0, end: Math.min(seqLen, seg.end) });
  return out;
}

function projectSegmentToPart(
  seg: FeatureSegment,
  parentLen: number,
  spanStart: number,
  spanEnd: number,
  spanLen: number,
  wrapsOrigin: boolean,
  reversed: boolean,
): FeatureSegment[] {
  const spanIntervals: Array<{ start: number; end: number; localOffset: number }> = wrapsOrigin
    ? [
        { start: spanStart, end: parentLen, localOffset: 0 },
        { start: 0, end: spanEnd, localOffset: parentLen - spanStart },
      ]
    : [{ start: spanStart, end: spanEnd, localOffset: 0 }];

  const projected: FeatureSegment[] = [];
  for (const piece of expandLinearSegments(seg, parentLen)) {
    for (const iv of spanIntervals) {
      const ovStart = Math.max(piece.start, iv.start);
      const ovEnd = Math.min(piece.end, iv.end);
      if (ovEnd <= ovStart) continue;

      const localStart = iv.localOffset + (ovStart - iv.start);
      const localEnd = iv.localOffset + (ovEnd - iv.start);

      if (reversed) {
        projected.push({
          start: spanLen - localEnd,
          end: spanLen - localStart,
        });
      } else {
        projected.push({
          start: localStart,
          end: localEnd,
        });
      }
    }
  }

  projected.sort((a, b) => a.start - b.start);
  const merged: FeatureSegment[] = [];
  for (const s of projected) {
    const prev = merged[merged.length - 1];
    if (prev && prev.end === s.start) {
      prev.end = s.end;
    } else {
      merged.push({ ...s });
    }
  }
  return merged;
}

/**
 * Materialize a linear working Construct matching `cloneGoldenGate` geometry exactly
 * (circular origin wrap-around slicing, reverse-complement, and full CDS feature remapping).
 */
function materializePartConstruct(part: CloningPart, fallbackLabel: string): Construct {
  const rawParentSeq = part.construct.sequence.toUpperCase();
  const parentLen = rawParentSeq.length;
  const label = part.label ?? fallbackLabel ?? part.construct.name;
  const reversed = Boolean(part.reverseComplement);

  let parentStart = part.start ?? 0;
  let parentEnd = part.end ?? parentLen;

  if (part.construct.topology === "circular" && parentLen > 0) {
    if (part.start !== undefined) parentStart = mod(part.start, parentLen);
    if (part.end !== undefined) {
      parentEnd = part.end === parentLen ? parentLen : mod(part.end, parentLen);
    }
  } else {
    parentStart = Math.max(0, Math.min(parentLen, parentStart));
    parentEnd = Math.max(0, Math.min(parentLen, parentEnd));
  }

  const wrapsOrigin =
    part.construct.topology === "circular" &&
    part.start !== undefined &&
    part.end !== undefined &&
    parentStart >= parentEnd &&
    !(parentStart === 0 && parentEnd === parentLen);

  const slicedSeq =
    part.start === undefined && part.end === undefined
      ? rawParentSeq
      : sliceCircular(rawParentSeq, parentStart, parentEnd, part.construct.topology);

  const sequence = reversed ? reverseComplement(slicedSeq, false) : slicedSeq;
  const spanLen = sequence.length;

  const remappedFeatures: Feature[] = [];
  for (const f of part.construct.features) {
    const newSegments: FeatureSegment[] = [];
    for (const seg of f.segments) {
      newSegments.push(
        ...projectSegmentToPart(
          seg,
          parentLen,
          parentStart,
          parentEnd,
          spanLen,
          wrapsOrigin,
          reversed,
        ),
      );
    }
    if (newSegments.length === 0) continue;

    newSegments.sort((a, b) => a.start - b.start);
    const merged: FeatureSegment[] = [];
    for (const seg of newSegments) {
      const prev = merged[merged.length - 1];
      if (prev && prev.end === seg.start) {
        prev.end = seg.end;
      } else {
        merged.push(seg);
      }
    }

    const newStrand: Strand = reversed
      ? f.strand === 1
        ? -1
        : f.strand === -1
          ? 1
          : 0
      : f.strand;

    remappedFeatures.push({
      ...f,
      segments: merged,
      strand: newStrand,
    });
  }

  return {
    ...part.construct,
    name: label,
    topology: "linear",
    sequence,
    features: remappedFeatures,
  };
}

function makeDefaultBackbone(
  dnaConstructs: Construct[],
  activeDnaConstruct: Construct | null,
): PartDraft {
  const chosen = activeDnaConstruct ?? dnaConstructs[0];
  if (!chosen) {
    return {
      uid: "gg-backbone",
      sourceType: "custom",
      constructId: "",
      featureId: "",
      customName: "Backbone",
      customSequence:
        "ATGCGATCGATCGATCGATCGGCTAGCTAGCTAGCTAGCGATCGTACGTACGTACGATCGATCGATCG",
      reverseComplement: false,
    };
  }
  return {
    uid: "gg-backbone",
    sourceType: "construct",
    constructId: chosen.id,
    featureId: "",
    customName: "Backbone",
    customSequence: "",
    reverseComplement: false,
  };
}

function makeDefaultInserts(
  dnaConstructs: Construct[],
  activeDnaConstruct: Construct | null,
): PartDraft[] {
  const backbone = activeDnaConstruct ?? dnaConstructs[0];
  const insertConstruct =
    dnaConstructs.find((c) => c.id !== backbone?.id) ?? backbone;

  if (!insertConstruct) {
    return [
      {
        uid: "gg-ins-1",
        sourceType: "custom",
        constructId: "",
        featureId: "",
        customName: "Insert_1",
        customSequence:
          "ATGGTCTCGCTAGCTAGCGATCGATCGATCGTACGTACGTAGCTAGCATGCATGCATGCATGCATGCT",
        reverseComplement: false,
      },
    ];
  }

  const codingFeat = insertConstruct.features.find(
    (f) => f.type === "reporter" || f.type === "CDS",
  );
  const promoterFeat = insertConstruct.features.find(
    (f) => f.type === "promoter",
  );

  const list: PartDraft[] = [];
  if (promoterFeat) {
    list.push({
      uid: "gg-ins-1",
      sourceType: "construct",
      constructId: insertConstruct.id,
      featureId: promoterFeat.id,
      customName: "",
      customSequence: "",
      reverseComplement: false,
    });
  }
  list.push({
    uid: promoterFeat ? "gg-ins-2" : "gg-ins-1",
    sourceType: "construct",
    constructId: insertConstruct.id,
    featureId: codingFeat?.id ?? "",
    customName: "",
    customSequence: "",
    reverseComplement: false,
  });
  return list;
}

export const GoldenGateWizard: React.FC<WizardPanelProps> = ({
  constructs,
  activeConstruct,
  defaultPolymerase = "q5",
  theme,
  onClose,
  onConstructCreated,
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

  const [enzyme, setEnzyme] = useState<ExtendedGoldenGateEnzyme>("BsaI");
  const [organism, setOrganism] = useState<TargetOrganism>("ecoli");
  const [backbone, setBackbone] = useState<PartDraft>(() =>
    makeDefaultBackbone(dnaConstructs, activeDnaConstruct),
  );
  const [inserts, setInserts] = useState<PartDraft[]>(() =>
    makeDefaultInserts(dnaConstructs, activeDnaConstruct),
  );
  // Raw editable overhangs decoupled from selectOptimalOverhangs so partial typing / Backspace never snaps back
  const [overhangs, setOverhangs] = useState<string[]>(() =>
    selectOptimalOverhangs(
      1 + makeDefaultInserts(dnaConstructs, activeDnaConstruct).length,
      "BsaI",
    ),
  );
  const [domesticationApplied, setDomesticationApplied] = useState(false);
  const [focusedCell, setFocusedCell] = useState<{ r: number; c: number } | null>(null);
  const [productName, setProductName] = useState(() => {
    const base = activeDnaConstruct?.name ?? dnaConstructs[0]?.name ?? "Construct";
    return `${base}_GoldenGate`;
  });

  const enzymeMeta = useMemo(
    () => GG_ENZYMES.find((e) => e.id === enzyme) ?? GG_ENZYMES[0],
    [enzyme],
  );
  const requiredOverhangCount = 1 + inserts.length;

  // Reconcile deleted or filtered constructIds whenever dnaConstructs changes
  useEffect(() => {
    const validIds = new Set(dnaConstructs.map((c) => c.id));
    const fallbackId = dnaConstructs[0]?.id ?? "";

    setBackbone((prev) => {
      if (prev.sourceType !== "construct") return prev;
      if (!fallbackId) {
        return {
          ...prev,
          sourceType: "custom",
          constructId: "",
          featureId: "",
          customName: prev.customName || "Backbone",
        };
      }
      if (!validIds.has(prev.constructId)) {
        return { ...prev, constructId: fallbackId, featureId: "" };
      }
      return prev;
    });

    setInserts((prev) => {
      let changed = false;
      const next = prev.map((ins, i) => {
        if (ins.sourceType !== "construct") return ins;
        if (!fallbackId) {
          changed = true;
          return {
            ...ins,
            sourceType: "custom" as const,
            constructId: "",
            featureId: "",
            customName: ins.customName || `Insert_${i + 1}`,
          };
        }
        if (!validIds.has(ins.constructId)) {
          changed = true;
          return { ...ins, constructId: fallbackId, featureId: "" };
        }
        return ins;
      });
      return changed ? next : prev;
    });
  }, [dnaConstructs]);

  // Safety resize ONLY when requiredOverhangCount changes (never on individual overhang edits)
  useEffect(() => {
    setOverhangs((prev) => {
      if (prev.length === requiredOverhangCount) return prev;
      return selectOptimalOverhangs(requiredOverhangCount, enzyme);
    });
  }, [requiredOverhangCount, enzyme]);

  const handleEnzymeChange = (nextEnzyme: ExtendedGoldenGateEnzyme) => {
    setEnzyme(nextEnzyme);
    setDomesticationApplied(false);
    setOverhangs(selectOptimalOverhangs(requiredOverhangCount, nextEnzyme));
  };

  const handleOptimizeOverhangs = () => {
    setOverhangs(selectOptimalOverhangs(requiredOverhangCount, enzyme));
  };

  const handleOverhangInput = (idx: number, raw: string) => {
    const clean = raw
      .toUpperCase()
      .replace(/[^ACGT]/g, "")
      .slice(0, enzymeMeta.overhangLen);
    setOverhangs((prev) => {
      const next = [...prev];
      next[idx] = clean;
      return next;
    });
  };

  const applySubstitution = (idx: number, suggested: string) => {
    setOverhangs((prev) => {
      const next = [...prev];
      next[idx] = suggested;
      return next;
    });
  };

  const addInsert = () => {
    const fallbackConstruct =
      dnaConstructs[inserts.length % Math.max(1, dnaConstructs.length)];
    const nextInserts: PartDraft[] = [
      ...inserts,
      {
        uid: `gg-ins-${Date.now()}-${inserts.length + 1}`,
        sourceType: fallbackConstruct ? "construct" : "custom",
        constructId: fallbackConstruct?.id ?? "",
        featureId: "",
        customName: `Insert_${inserts.length + 1}`,
        customSequence: "",
        reverseComplement: false,
      },
    ];
    setInserts(nextInserts);
    setOverhangs(selectOptimalOverhangs(1 + nextInserts.length, enzyme));
  };

  const removeInsert = (uid: string) => {
    if (inserts.length <= 1) return;
    const nextInserts = inserts.filter((ins) => ins.uid !== uid);
    setInserts(nextInserts);
    setOverhangs(selectOptimalOverhangs(1 + nextInserts.length, enzyme));
  };

  const moveInsert = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= inserts.length) return;
    setInserts((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const updateInsert = (uid: string, patch: Partial<PartDraft>) => {
    setInserts((prev) =>
      prev.map((ins) => {
        if (ins.uid !== uid) return ins;
        const merged = { ...ins, ...patch };
        if (patch.sourceType === "construct" && !merged.constructId) {
          merged.constructId = dnaConstructs[0]?.id ?? "";
        }
        return merged;
      }),
    );
    setDomesticationApplied(false);
  };

  // Resolve backbone & inserts (DNA-only constructs)
  const resolved = useMemo(() => {
    const bb = resolvePartDraft(backbone, dnaConstructs, "Backbone");
    const insList: CloningPart[] = [];
    const errors: string[] = [];
    if (!bb) errors.push("Backbone requires a valid DNA construct or >= 15 bp DNA sequence.");
    inserts.forEach((draft, i) => {
      const p = resolvePartDraft(draft, dnaConstructs, `Insert_${i + 1}`);
      if (!p) {
        errors.push(`Insert #${i + 1} requires a valid DNA construct or >= 15 bp DNA sequence.`);
      } else {
        insList.push(p);
      }
    });
    return { backbone: bb, inserts: insList, errors };
  }, [backbone, inserts, dnaConstructs]);

  // Live Potapov Fidelity & N×N Heatmap — only score when every overhang is complete
  const allOverhangsComplete =
    overhangs.length === requiredOverhangCount &&
    overhangs.every((oh) => oh.length === enzymeMeta.overhangLen);

  const fidelityReport = useMemo<ExtendedGoldenGateFidelityReport | null>(() => {
    if (!allOverhangsComplete) return null;
    try {
      return scoreGoldenGateOverhangs(enzyme, overhangs);
    } catch {
      return null;
    }
  }, [enzyme, overhangs, allOverhangsComplete]);

  // Live Golden Gate Assembly Simulation — only simulate when overhangs are complete
  const simulation = useMemo<{
    result: GoldenGateCloningResult | null;
    error: string | null;
  }>(() => {
    if (resolved.errors.length > 0) {
      return { result: null, error: resolved.errors[0] };
    }
    if (!resolved.backbone || resolved.inserts.length === 0) {
      return { result: null, error: "Select a backbone and at least one insert." };
    }
    if (!allOverhangsComplete) {
      return {
        result: null,
        error: `Complete all ${requiredOverhangCount} overhangs (${enzymeMeta.overhangLen} bp A/C/G/T each) to simulate Golden Gate assembly.`,
      };
    }

    try {
      const res = cloneGoldenGate({
        backbone: resolved.backbone,
        inserts: resolved.inserts,
        enzyme,
        overhangs,
        autoDomesticate: domesticationApplied,
        organism,
        thermo: { polymerase },
        productName: productName.trim() || "GoldenGate_Assembly",
      });
      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    resolved,
    allOverhangsComplete,
    requiredOverhangCount,
    enzymeMeta.overhangLen,
    enzyme,
    overhangs,
    domesticationApplied,
    organism,
    polymerase,
    productName,
  ]);

  // Live Internal Site Detection & Domestication Preview across Backbone + Inserts
  // Uses exact cloneGoldenGate geometry (origin-wrapping + RC + remapped CDS) and matches
  // simulation.result.domesticationResults when available.
  const domesticationPreview = useMemo(() => {
    const entries: Array<{
      partLabel: string;
      role: "Backbone" | "Insert";
      siteCount: number;
      result: ExtendedDomesticationResult;
      motifSamples: Array<{ start: number; end: number; before: string; after: string }>;
    }> = [];

    const candidates: Array<{
      part: CloningPart;
      role: "Backbone" | "Insert";
      fallbackLabel: string;
    }> = [];
    if (resolved.backbone) {
      candidates.push({
        part: resolved.backbone,
        role: "Backbone",
        fallbackLabel: resolved.backbone.construct.name,
      });
    }
    resolved.inserts.forEach((ins, i) => {
      candidates.push({
        part: ins,
        role: "Insert",
        fallbackLabel: `Insert_${i + 1}`,
      });
    });

    const simDomPool = simulation.result?.domesticationResults
      ? [...simulation.result.domesticationResults]
      : [];

    for (const { part, role, fallbackLabel } of candidates) {
      const targetConstruct = materializePartConstruct(part, fallbackLabel);
      const sites = findRestrictionSites(targetConstruct, {
        enzymeNames: [enzyme],
        includeBlocked: true,
        includeNicking: false,
        methylationOverride: { dam: false, dcm: false, cpg: false },
      });

      if (sites.length > 0) {
        try {
          let domRes: ExtendedDomesticationResult | undefined;
          if (domesticationApplied && simDomPool.length > 0) {
            const matchIdx = simDomPool.findIndex(
              (d) =>
                d.originalConstruct.name === targetConstruct.name &&
                d.originalConstruct.sequence === targetConstruct.sequence,
            );
            if (matchIdx >= 0) {
              domRes = simDomPool.splice(matchIdx, 1)[0];
            }
          }
          if (!domRes) {
            domRes = domesticateSequence(targetConstruct, { enzyme, organism });
          }

          const motifSamples = sites.map((s) => ({
            start: s.recognitionStart,
            end: s.recognitionEnd,
            before: targetConstruct.sequence.slice(s.recognitionStart, s.recognitionEnd),
            after: domRes.domesticatedConstruct.sequence.slice(
              s.recognitionStart,
              s.recognitionEnd,
            ),
          }));

          entries.push({
            partLabel: targetConstruct.name,
            role,
            siteCount: sites.length,
            result: domRes,
            motifSamples,
          });
        } catch {
          // Ignore edge cases on malformed sequences
        }
      }
    }

    const totalSites = entries.reduce((sum, e) => sum + e.siteCount, 0);
    const totalSitesRemoved = entries.reduce((sum, e) => sum + e.result.sitesRemoved, 0);
    const totalSitesRemaining = entries.reduce((sum, e) => sum + e.result.sitesRemaining, 0);
    const allProteinPreserved = entries.every((e) => e.result.proteinIdentityVerified);
    return {
      entries,
      totalSites,
      totalSitesRemoved,
      totalSitesRemaining,
      allProteinPreserved,
    };
  }, [
    resolved.backbone,
    resolved.inserts,
    enzyme,
    organism,
    domesticationApplied,
    simulation.result,
  ]);

  // Exact CLI command matching packages/cli/src/commands/clone.ts
  const cliCommand = useMemo(() => {
    const bbSpec = resolved.backbone
      ? formatCliPartSpec(resolved.backbone)
      : "backbone.cgene.json";
    const insSpecs =
      resolved.inserts.length > 0
        ? resolved.inserts.map(formatCliPartSpec).join(" ")
        : "insert1.cgene.json";
    const ohFlag = allOverhangsComplete ? ` --overhangs ${overhangs.join(",")}` : "";
    const noDomFlag = !domesticationApplied ? " --no-domesticate" : "";
    const rawName = productName.trim() || "GoldenGate_Assembly";
    const nameArg = /\s/.test(rawName) ? JSON.stringify(rawName) : rawName;
    const outSlug = safeFileSlug(rawName);
    return `crackgene clone goldengate ${bbSpec} ${insSpecs} -e ${enzyme}${ohFlag}${noDomFlag} --organism ${organism} --polymerase ${polymerase} --name ${nameArg} -o ${outSlug}.cgene.json`;
  }, [
    resolved.backbone,
    resolved.inserts,
    enzyme,
    overhangs,
    allOverhangsComplete,
    domesticationApplied,
    organism,
    polymerase,
    productName,
  ]);

  const fidelityPct = fidelityReport ? fidelityReport.overallFidelity * 100 : null;
  const fidelityTier =
    fidelityPct === null
      ? "neutral"
      : fidelityPct >= 95
        ? "high"
        : fidelityPct >= 85
          ? "mid"
          : "low";

  const handleAssemble = () => {
    if (!simulation.result) return;
    onConstructCreated(simulation.result.construct, simulation.result.primers);
    onClose();
  };

  // Color-blind-safe dual-encoded Potapov heatmap cell styling
  // Cognate: Sky/Blue (#0284C7/#38BDF8) + ✓ glyph
  // Mild cross-talk: Amber + dashed border
  // High risk: Crimson + border-2 + ! glyph + diagonal hatch
  const getHeatmapCellStyle = (
    r: number,
    c: number,
    val: number,
    ohRow: string,
  ): {
    bg: string;
    bgImage?: string;
    text: string;
    borderClass: string;
    glyph: string;
    tierLabel: string;
  } => {
    const hatchPattern = t.isDark
      ? "repeating-linear-gradient(-45deg, transparent, transparent 4px, rgba(255,255,255,0.12) 4px, rgba(255,255,255,0.12) 6px)"
      : "repeating-linear-gradient(-45deg, transparent, transparent 4px, rgba(136,19,55,0.10) 4px, rgba(136,19,55,0.10) 6px)";

    const isDiag = r === c;
    if (isDiag) {
      const perFid = fidelityReport?.perOverhangFidelity[ohRow] ?? 1;
      if (perFid >= 0.95) {
        return {
          bg: t.isDark ? "rgba(2, 132, 199, 0.44)" : "rgba(56, 189, 248, 0.28)",
          text: t.isDark ? "#E0F2FE" : "#075985",
          borderClass: t.isDark ? "border border-sky-400/70" : "border border-sky-600/60",
          glyph: "✓",
          tierLabel: "Cognate high fidelity",
        };
      }
      if (perFid >= 0.85) {
        return {
          bg: t.isDark ? "rgba(245, 158, 11, 0.36)" : "rgba(245, 158, 11, 0.24)",
          text: t.isDark ? "#FEF3C7" : "#92400E",
          borderClass: t.isDark
            ? "border border-dashed border-amber-400/80"
            : "border border-dashed border-amber-700/75",
          glyph: "~",
          tierLabel: "Cognate moderate fidelity",
        };
      }
      return {
        bg: t.isDark ? "rgba(225, 29, 72, 0.45)" : "rgba(225, 29, 72, 0.22)",
        bgImage: hatchPattern,
        text: t.isDark ? "#FFE4E6" : "#881337",
        borderClass: t.isDark ? "border-2 border-rose-400" : "border-2 border-rose-700",
        glyph: "!",
        tierLabel: "Cognate low fidelity risk",
      };
    }

    // Off-diagonal cross-ligation
    if (val <= 0.1) {
      return {
        bg: t.isDark ? "rgba(255, 255, 255, 0.03)" : "rgba(15, 23, 42, 0.04)",
        text: t.isDark ? "#94A3B8" : "#64748B",
        borderClass: "border border-transparent",
        glyph: "",
        tierLabel: "Negligible cross-talk",
      };
    }
    if (val < 6) {
      const alpha = Math.min(0.35, 0.14 + (val / 6) * 0.18);
      return {
        bg: `rgba(245, 158, 11, ${alpha.toFixed(2)})`,
        text: t.isDark ? "#FEF3C7" : "#92400E",
        borderClass: t.isDark
          ? "border border-dashed border-amber-400/65"
          : "border border-dashed border-amber-700/65",
        glyph: "",
        tierLabel: "Mild cross-talk",
      };
    }
    if (val < 20) {
      const alpha = Math.min(0.55, 0.28 + ((val - 6) / 14) * 0.25);
      return {
        bg: `rgba(245, 158, 11, ${alpha.toFixed(2)})`,
        text: t.isDark ? "#FEF3C7" : "#78350F",
        borderClass: t.isDark
          ? "border border-dashed border-amber-300/85"
          : "border border-dashed border-amber-800/80",
        glyph: "",
        tierLabel: "Moderate cross-talk",
      };
    }
    const alpha = Math.min(0.75, 0.42 + Math.min(1, val / 80) * 0.33);
    return {
      bg: `rgba(225, 29, 72, ${alpha.toFixed(2)})`,
      bgImage: hatchPattern,
      text: t.isDark ? "#FFE4E6" : "#881337",
      borderClass: t.isDark ? "border-2 border-rose-400" : "border-2 border-rose-700",
      glyph: "!",
      tierLabel: "High cross-talk risk",
    };
  };

  const bbConstruct = dnaConstructs.find((c) => c.id === backbone.constructId);
  const bbFeature = bbConstruct?.features.find((f) => f.id === backbone.featureId);
  const bbLen =
    backbone.sourceType === "custom"
      ? cleanDnaInput(backbone.customSequence).length
      : bbConstruct
        ? bbFeature
          ? getFeatureSpan(bbFeature, bbConstruct.sequence.length).length
          : bbConstruct.sequence.length
        : 0;

  const domCleanAndVerified =
    domesticationPreview.totalSites === 0 ||
    (domesticationApplied &&
      domesticationPreview.totalSitesRemaining === 0 &&
      domesticationPreview.allProteinPreserved);

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
        {/* Top Bar: Type IIS Enzyme Picker & Product Name */}
        <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                Type IIS Enzyme Selection
              </h3>
              <p className={`text-[11px] ${t.textMuted}`}>
                Empirically scored with Potapov / Pryor T4 DNA ligase fidelity matrices.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                aria-label="Assembled product name"
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                placeholder="GoldenGate_Product"
                className={`w-52 rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
              />
              <select
                aria-label="Host organism for silent domestication"
                value={organism}
                onChange={(e) => setOrganism(e.target.value as TargetOrganism)}
                title="Host organism for silent domestication codon usage"
                className={`rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
              >
                {ORGANISM_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    Host: {o.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {GG_ENZYMES.map((e) => {
              const active = enzyme === e.id;
              return (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => handleEnzymeChange(e.id)}
                  className={`rounded-lg border px-3 py-2 text-left transition-all cursor-pointer ${
                    active ? t.pillActive : t.pillIdle
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">{e.id}</span>
                    <span className="font-mono text-[11px] opacity-80">{e.overhangLen}bp</span>
                  </div>
                  <div className="font-mono text-[11px] opacity-80 mt-0.5">
                    {e.motif} · {e.temp}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Main 2-Column Workspace: Left = Parts & Overhangs, Right = Potapov Heatmap & Domestication */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          {/* Left Column (7 cols): Backbone + Ordered Inserts + Overhang Chips */}
          <div className="xl:col-span-7 space-y-4">
            {/* Backbone + Inserts */}
            <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
              <div className="flex items-center justify-between">
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  Backbone &amp; Ordered Inserts ({1 + inserts.length} Parts)
                </h3>
                <button
                  type="button"
                  onClick={addInsert}
                  disabled={inserts.length >= 16}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${t.buttonSecondary}`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Insert
                </button>
              </div>

              <NonDnaExcludedNote excludedCount={excludedCount} theme={theme} />

              {/* Backbone Card */}
              <div className={`rounded-lg border ${t.surfaceElevated} p-3 space-y-2`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider ${
                      t.isDark
                        ? "bg-purple-500/20 text-purple-300"
                        : "bg-purple-100 text-purple-800"
                    }`}
                  >
                    Backbone
                  </span>

                  <div className={`flex items-center rounded-md border ${t.border} overflow-hidden text-[11px]`}>
                    <button
                      type="button"
                      disabled={dnaConstructs.length === 0}
                      onClick={() => {
                        setBackbone((prev) => ({
                          ...prev,
                          sourceType: "construct",
                          constructId: prev.constructId || dnaConstructs[0]?.id || "",
                        }));
                        setDomesticationApplied(false);
                      }}
                      className={`px-2 py-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        backbone.sourceType === "construct"
                          ? t.isDark
                            ? "bg-indigo-500/25 text-indigo-200 font-medium"
                            : "bg-indigo-100 text-indigo-800 font-medium"
                          : t.textMuted
                      }`}
                    >
                      Vault
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBackbone((prev) => ({
                          ...prev,
                          sourceType: "custom",
                          customName: prev.customName || "Backbone",
                        }));
                        setDomesticationApplied(false);
                      }}
                      className={`px-2 py-1 cursor-pointer ${
                        backbone.sourceType === "custom"
                          ? t.isDark
                            ? "bg-indigo-500/25 text-indigo-200 font-medium"
                            : "bg-indigo-100 text-indigo-800 font-medium"
                          : t.textMuted
                      }`}
                    >
                      Custom DNA
                    </button>
                  </div>

                  {backbone.sourceType === "construct" && dnaConstructs.length > 0 ? (
                    <>
                      <select
                        aria-label="Backbone vault construct"
                        value={backbone.constructId}
                        onChange={(e) => {
                          setBackbone((prev) => ({
                            ...prev,
                            sourceType: "construct",
                            constructId: e.target.value,
                            featureId: "",
                          }));
                          setDomesticationApplied(false);
                        }}
                        className={`flex-1 min-w-[140px] rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                      >
                        {dnaConstructs.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.sequence.length.toLocaleString()} bp)
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Backbone feature slice"
                        value={backbone.featureId}
                        onChange={(e) => {
                          setBackbone((prev) => ({ ...prev, featureId: e.target.value }));
                          setDomesticationApplied(false);
                        }}
                        className={`flex-1 min-w-[130px] rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                      >
                        <option value="">Entire plasmid</option>
                        {(bbConstruct?.features ?? []).map((f) => (
                          <option key={f.id} value={f.id}>
                            Feature: {f.name} ({f.type})
                          </option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <input
                      type="text"
                      aria-label="Custom backbone name"
                      value={backbone.customName}
                      onChange={(e) => {
                        setBackbone((prev) => ({ ...prev, customName: e.target.value }));
                        setDomesticationApplied(false);
                      }}
                      placeholder="Backbone"
                      className={`flex-1 min-w-[130px] rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
                    />
                  )}

                  <span className={`font-mono tabular-nums text-[11px] ${t.textMuted}`}>
                    {formatBp(bbLen)}
                  </span>

                  <button
                    type="button"
                    aria-label="Toggle reverse complement for backbone"
                    onClick={() => {
                      setBackbone((prev) => ({
                        ...prev,
                        reverseComplement: !prev.reverseComplement,
                      }));
                      setDomesticationApplied(false);
                    }}
                    className={`rounded border px-1.5 py-0.5 text-[11px] font-mono cursor-pointer ${
                      backbone.reverseComplement ? t.pillActive : t.pillIdle
                    }`}
                    title="Flip backbone strand"
                  >
                    <FlipHorizontal2 className="w-3 h-3 inline mr-0.5" />
                    {backbone.reverseComplement ? "RC" : "+"}
                  </button>
                </div>

                {backbone.sourceType === "custom" && (
                  <textarea
                    rows={2}
                    aria-label="Custom backbone DNA sequence"
                    value={backbone.customSequence}
                    onChange={(e) => {
                      setBackbone((prev) => ({ ...prev, customSequence: e.target.value }));
                      setDomesticationApplied(false);
                    }}
                    placeholder="Paste 5' -> 3' backbone DNA sequence (>= 15 bp)..."
                    className={`w-full rounded-lg border px-2 py-1.5 font-mono text-[11px] outline-none ${t.input}`}
                  />
                )}
              </div>

              {/* Ordered Insert Cards */}
              <div className="space-y-2">
                {inserts.map((ins, idx) => {
                  const selC = dnaConstructs.find((c) => c.id === ins.constructId);
                  const selF = selC?.features.find((f) => f.id === ins.featureId);
                  const insLen =
                    ins.sourceType === "custom"
                      ? cleanDnaInput(ins.customSequence).length
                      : selC
                        ? selF
                          ? getFeatureSpan(selF, selC.sequence.length).length
                          : selC.sequence.length
                        : 0;

                  return (
                    <div
                      key={ins.uid}
                      className={`rounded-lg border ${t.surfaceElevated} p-2.5 space-y-2`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold ${
                            t.isDark
                              ? "bg-teal-500/20 text-teal-300"
                              : "bg-teal-100 text-teal-800"
                          }`}
                        >
                          Ins {idx + 1}
                        </span>

                        <div className={`flex items-center rounded-md border ${t.border} overflow-hidden text-[11px]`}>
                          <button
                            type="button"
                            disabled={dnaConstructs.length === 0}
                            onClick={() =>
                              updateInsert(ins.uid, {
                                sourceType: "construct",
                                constructId: ins.constructId || dnaConstructs[0]?.id || "",
                              })
                            }
                            className={`px-2 py-1 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                              ins.sourceType === "construct"
                                ? t.isDark
                                  ? "bg-indigo-500/25 text-indigo-200 font-medium"
                                  : "bg-indigo-100 text-indigo-800 font-medium"
                                : t.textMuted
                            }`}
                          >
                            Vault
                          </button>
                          <button
                            type="button"
                            onClick={() => updateInsert(ins.uid, { sourceType: "custom" })}
                            className={`px-2 py-1 cursor-pointer ${
                              ins.sourceType === "custom"
                                ? t.isDark
                                  ? "bg-indigo-500/25 text-indigo-200 font-medium"
                                  : "bg-indigo-100 text-indigo-800 font-medium"
                                : t.textMuted
                            }`}
                          >
                            DNA
                          </button>
                        </div>

                        {ins.sourceType === "construct" && dnaConstructs.length > 0 ? (
                          <>
                            <select
                              aria-label={`Insert ${idx + 1} vault construct`}
                              value={ins.constructId}
                              onChange={(e) =>
                                updateInsert(ins.uid, {
                                  constructId: e.target.value,
                                  featureId: "",
                                })
                              }
                              className={`flex-1 min-w-[130px] rounded-lg border px-2 py-1 text-xs outline-none ${t.select}`}
                            >
                              {dnaConstructs.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                            <select
                              aria-label={`Insert ${idx + 1} feature slice`}
                              value={ins.featureId}
                              onChange={(e) =>
                                updateInsert(ins.uid, { featureId: e.target.value })
                              }
                              className={`flex-1 min-w-[130px] rounded-lg border px-2 py-1 text-xs outline-none ${t.select}`}
                            >
                              <option value="">Entire construct</option>
                              {(selC?.features ?? []).map((f) => {
                                const span = getFeatureSpan(f, selC?.sequence.length ?? 0);
                                return (
                                  <option key={f.id} value={f.id}>
                                    {f.name} ({span.length} bp)
                                  </option>
                                );
                              })}
                            </select>
                          </>
                        ) : (
                          <input
                            type="text"
                            aria-label={`Insert ${idx + 1} custom name`}
                            value={ins.customName}
                            onChange={(e) =>
                              updateInsert(ins.uid, { customName: e.target.value })
                            }
                            placeholder={`Insert_${idx + 1}`}
                            className={`flex-1 min-w-[110px] rounded-lg border px-2 py-1 text-xs outline-none ${t.input}`}
                          />
                        )}

                        <span className={`font-mono tabular-nums text-[11px] ${t.textMuted}`}>
                          {formatBp(insLen)}
                        </span>

                        <button
                          type="button"
                          aria-label={`Toggle reverse complement for insert ${idx + 1}`}
                          onClick={() =>
                            updateInsert(ins.uid, {
                              reverseComplement: !ins.reverseComplement,
                            })
                          }
                          className={`rounded border px-1.5 py-0.5 text-[11px] font-mono cursor-pointer ${
                            ins.reverseComplement ? t.pillActive : t.pillIdle
                          }`}
                          title="Flip strand"
                        >
                          <FlipHorizontal2 className="w-3 h-3 inline mr-0.5" />
                          {ins.reverseComplement ? "RC" : "+"}
                        </button>

                        <div className="flex items-center gap-0.5 ml-auto">
                          <button
                            type="button"
                            aria-label={`Move insert ${idx + 1} up`}
                            onClick={() => moveInsert(idx, -1)}
                            disabled={idx === 0}
                            title="Move insert up"
                            className={`p-1 rounded cursor-pointer disabled:opacity-30 ${t.buttonGhost}`}
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Move insert ${idx + 1} down`}
                            onClick={() => moveInsert(idx, 1)}
                            disabled={idx === inserts.length - 1}
                            title="Move insert down"
                            className={`p-1 rounded cursor-pointer disabled:opacity-30 ${t.buttonGhost}`}
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove insert ${idx + 1}`}
                            onClick={() => removeInsert(ins.uid)}
                            disabled={inserts.length <= 1}
                            title="Remove insert"
                            className={`p-1 rounded cursor-pointer disabled:opacity-30 ${
                              t.isDark ? "hover:text-rose-300" : "hover:text-rose-700"
                            } ${t.buttonGhost}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {ins.sourceType === "custom" && (
                        <textarea
                          rows={2}
                          aria-label={`Insert ${idx + 1} custom DNA sequence`}
                          value={ins.customSequence}
                          onChange={(e) =>
                            updateInsert(ins.uid, { customSequence: e.target.value })
                          }
                          placeholder="Paste 5' -> 3' insert DNA sequence (>= 15 bp)..."
                          className={`w-full rounded-lg border px-2 py-1 font-mono text-[11px] outline-none ${t.input}`}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Editable Overhang Chips */}
            <div className={`rounded-xl border ${t.surface} p-4 space-y-3`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                    Junction Overhangs ({requiredOverhangCount} × {enzymeMeta.overhangLen} bp)
                  </h3>
                  <p className={`text-[11px] ${t.textMuted}`}>
                    Edit any sticky overhang inline to test cross-talk, or optimize in 1 click.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleOptimizeOverhangs}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors cursor-pointer"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  Optimize Overhangs
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {Array.from({ length: requiredOverhangCount }, (_, idx) => {
                  const oh = overhangs[idx] ?? "";
                  const perFid = fidelityReport?.perOverhangFidelity[oh];
                  const isComplete = oh.length === enzymeMeta.overhangLen;
                  const chipTone = !isComplete
                    ? t.isDark
                      ? "border-rose-500/60 bg-rose-500/10"
                      : "border-rose-300 bg-rose-50"
                    : perFid !== undefined && perFid < 0.9
                      ? t.isDark
                        ? "border-amber-400/60 bg-amber-500/10"
                        : "border-amber-300 bg-amber-50"
                      : t.isDark
                        ? "border-sky-400/40 bg-sky-500/10"
                        : "border-sky-300 bg-sky-50/70";

                  const leftLabel = idx === 0 ? "BB" : `Ins${idx}`;
                  const rightLabel =
                    idx === requiredOverhangCount - 1 ? "BB" : `Ins${idx + 1}`;

                  return (
                    <div
                      key={idx}
                      className={`rounded-lg border px-2.5 py-1.5 flex flex-col gap-1 ${chipTone}`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                        <span className={t.textMuted}>
                          {leftLabel}→{rightLabel}
                        </span>
                        {isComplete && perFid !== undefined ? (
                          <span
                            className={`tabular-nums font-semibold ${
                              perFid >= 0.95
                                ? t.isDark
                                  ? "text-sky-300"
                                  : "text-sky-800"
                                : perFid >= 0.85
                                  ? t.isDark
                                    ? "text-amber-300"
                                    : "text-amber-800"
                                  : t.isDark
                                    ? "text-rose-300"
                                    : "text-rose-700"
                            }`}
                          >
                            {(perFid * 100).toFixed(0)}%
                          </span>
                        ) : !isComplete ? (
                          <span
                            className={`tabular-nums font-semibold ${
                              t.isDark ? "text-rose-300" : "text-rose-700"
                            }`}
                          >
                            {oh.length}/{enzymeMeta.overhangLen}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1">
                        <span className={`font-mono text-[11px] ${t.textMuted}`}>5&apos;-</span>
                        <input
                          type="text"
                          aria-label={`Junction ${idx + 1} overhang (${enzymeMeta.overhangLen} bp)`}
                          value={oh}
                          maxLength={enzymeMeta.overhangLen}
                          onChange={(e) => handleOverhangInput(idx, e.target.value)}
                          placeholder={"N".repeat(enzymeMeta.overhangLen)}
                          className={`w-16 rounded px-1.5 py-0.5 text-center font-mono text-xs font-bold tracking-widest uppercase outline-none ${
                            t.isDark
                              ? "bg-[#0B0D12] text-slate-100 border border-white/15 focus:border-sky-400"
                              : "bg-white text-slate-900 border border-slate-300 focus:border-sky-600"
                          }`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {!allOverhangsComplete && (
                <div
                  role="status"
                  className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                    t.isDark
                      ? "border-amber-500/35 bg-amber-500/10 text-amber-200"
                      : "border-amber-300 bg-amber-50 text-amber-900"
                  }`}
                >
                  <AlertTriangle
                    className={`w-3.5 h-3.5 shrink-0 ${
                      t.isDark ? "text-amber-300" : "text-amber-700"
                    }`}
                  />
                  <span>
                    Incomplete overhang: enter exactly {enzymeMeta.overhangLen} bases (A/C/G/T) for
                    every junction to score Potapov fidelity and simulate primers.
                  </span>
                </div>
              )}

              {/* Recommended Substitutions from Potapov */}
              {fidelityReport && fidelityReport.recommendedSubstitutions.length > 0 && (
                <div
                  className={`rounded-lg border px-3 py-2 space-y-1.5 ${
                    t.isDark
                      ? "bg-amber-500/10 border-amber-500/30"
                      : "bg-amber-50 border-amber-300"
                  }`}
                >
                  <div
                    className={`text-[11px] font-semibold ${
                      t.isDark ? "text-amber-300" : "text-amber-900"
                    }`}
                  >
                    Recommended High-Fidelity Replacements
                  </div>
                  <div className="space-y-1">
                    {fidelityReport.recommendedSubstitutions.map((sub) => (
                      <div
                        key={sub.index}
                        className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                      >
                        <span className={t.textSecondary}>
                          OH #{sub.index + 1}{" "}
                          <code
                            className={`font-mono font-bold ${
                              t.isDark ? "text-rose-300" : "text-rose-700"
                            }`}
                          >
                            {sub.currentOverhang}
                          </code>{" "}
                          →{" "}
                          <code
                            className={`font-mono font-bold ${
                              t.isDark ? "text-emerald-300" : "text-emerald-700"
                            }`}
                          >
                            {sub.suggestedOverhang}
                          </code>{" "}
                          ({sub.reason})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            applySubstitution(sub.index, sub.suggestedOverhang)
                          }
                          className="rounded-md bg-emerald-700 hover:bg-emerald-800 px-2 py-0.5 text-[11px] font-semibold text-white cursor-pointer"
                        >
                          Apply ({(sub.expectedOverallFidelity * 100).toFixed(1)}%)
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* 1-Click Automatic Domestication Panel */}
            <div
              className={`rounded-xl border p-4 space-y-3 ${
                domesticationPreview.totalSites === 0
                  ? t.surface
                  : domCleanAndVerified
                    ? t.isDark
                      ? "bg-emerald-950/25 border-emerald-500/35"
                      : "bg-emerald-50/70 border-emerald-300"
                    : t.isDark
                      ? "bg-amber-950/25 border-amber-500/35"
                      : "bg-amber-50/80 border-amber-300"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {domCleanAndVerified ? (
                    <ShieldCheck
                      className={`w-4 h-4 shrink-0 ${
                        t.isDark ? "text-emerald-300" : "text-emerald-700"
                      }`}
                    />
                  ) : (
                    <ShieldAlert
                      className={`w-4 h-4 shrink-0 ${
                        t.isDark ? "text-amber-300" : "text-amber-700"
                      }`}
                    />
                  )}
                  <div>
                    <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textPrimary}`}>
                      Automatic Silent Domestication ({enzyme})
                    </h3>
                    <p className={`text-[11px] ${t.textMuted}`}>
                      {domesticationPreview.totalSites === 0
                        ? `Zero internal ${enzyme} (${enzymeMeta.motif}) sites detected in backbone or inserts.`
                        : domesticationApplied
                          ? domesticationPreview.totalSitesRemaining === 0
                            ? `Applied silent codon mutations — ${domesticationPreview.totalSitesRemoved} internal ${enzyme} site(s) eliminated.`
                            : `Applied domestication — ${domesticationPreview.totalSitesRemoved} site(s) removed, ${domesticationPreview.totalSitesRemaining} site(s) still remaining.`
                          : `${domesticationPreview.totalSites} internal ${enzyme} site(s) detected${
                              domesticationPreview.totalSitesRemaining > 0
                                ? ` (${domesticationPreview.totalSitesRemoved} auto-removable, ${domesticationPreview.totalSitesRemaining} unresolved)`
                                : ""
                            }. Apply 1-click silent domestication before assembly.`}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {domesticationPreview.totalSites > 0 &&
                    (domesticationPreview.allProteinPreserved ? (
                      <VerifiedBadge
                        label="100% Protein Identity Verified"
                        theme={theme}
                      />
                    ) : (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                          t.isDark
                            ? "bg-rose-500/15 border-rose-400/40 text-rose-200"
                            : "bg-rose-50 border-rose-300 text-rose-800"
                        }`}
                      >
                        <AlertTriangle className="w-3 h-3" />
                        Protein Mismatch Warning
                      </span>
                    ))}
                  {domesticationPreview.totalSites > 0 && (
                    <button
                      type="button"
                      onClick={() => setDomesticationApplied((prev) => !prev)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                        domesticationApplied
                          ? `${t.buttonSecondary} border`
                          : "bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-xs"
                      }`}
                    >
                      {domesticationApplied ? (
                        <>
                          <RotateCcw className="w-3.5 h-3.5" />
                          Undo Domestication
                        </>
                      ) : (
                        <>
                          <Wand2 className="w-3.5 h-3.5" />
                          Apply 1-Click Domestication
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>

              {domesticationPreview.entries.length > 0 && (
                <div className="space-y-2">
                  {domesticationPreview.entries.map((entry, idx) => {
                    const hasRemaining = entry.result.sitesRemaining > 0;
                    const proteinOk = entry.result.proteinIdentityVerified;
                    return (
                      <div
                        key={idx}
                        className={`rounded-lg border ${t.surfaceElevated} p-3 space-y-2`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2">
                            <span className={`font-semibold ${t.textPrimary}`}>
                              {entry.partLabel}
                            </span>
                            <span
                              className={`text-[11px] uppercase font-mono px-1.5 py-0.5 rounded ${
                                t.isDark
                                  ? "bg-white/8 text-slate-300"
                                  : "bg-slate-100 text-slate-700"
                              }`}
                            >
                              {entry.role}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                            <span
                              className={
                                hasRemaining
                                  ? t.isDark
                                    ? "text-amber-300 font-medium"
                                    : "text-amber-800 font-medium"
                                  : t.isDark
                                    ? "text-emerald-300"
                                    : "text-emerald-700"
                              }
                            >
                              {entry.result.sitesRemoved} removed
                              {hasRemaining ? ` · ${entry.result.sitesRemaining} remaining` : ""}
                            </span>
                            <span className={t.textMuted}>·</span>
                            <span
                              className={
                                proteinOk
                                  ? t.isDark
                                    ? "text-emerald-300"
                                    : "text-emerald-700"
                                  : t.isDark
                                    ? "text-rose-300 font-semibold"
                                    : "text-rose-700 font-semibold"
                              }
                            >
                              {proteinOk ? "0 AA changes" : "Protein sequence altered!"}
                            </span>
                          </div>
                        </div>

                        {entry.result.warnings.length > 0 && (
                          <div
                            className={`rounded-md border px-2.5 py-1.5 text-[11px] space-y-0.5 ${
                              t.isDark
                                ? "bg-amber-500/10 border-amber-500/30 text-amber-200"
                                : "bg-amber-50 border-amber-300 text-amber-900"
                            }`}
                          >
                            {entry.result.warnings.map((w, wIdx) => (
                              <div key={wIdx}>{w}</div>
                            ))}
                          </div>
                        )}

                        {entry.result.mutations.length > 0 && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            {entry.result.mutations.map((mut, mIdx) => {
                              // Match motif sample by mut.position range instead of array index
                              const sample = entry.motifSamples.find(
                                (s) => mut.position >= s.start && mut.position < s.end,
                              );
                              const aaLabel = mut.aminoAcid
                                ? `${AA_THREE[mut.aminoAcid] ?? mut.aminoAcid} (${mut.aminoAcid})`
                                : "Non-coding";
                              return (
                                <div
                                  key={`${mut.position}-${mIdx}`}
                                  className={`rounded-md border px-2.5 py-1.5 text-[11px] font-mono flex flex-col gap-0.5 ${t.surfaceSubtle}`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className={t.textMuted}>
                                      pos {mut.position + 1} · {mut.cdsName ?? "Intergenic"}
                                    </span>
                                    <span
                                      className={
                                        t.isDark ? "text-emerald-300" : "text-emerald-700"
                                      }
                                    >
                                      {mut.refBase}→{mut.altBase}
                                    </span>
                                  </div>
                                  {sample && (
                                    <div className="flex items-center gap-1.5">
                                      <span
                                        className={`line-through ${
                                          t.isDark ? "text-rose-300" : "text-rose-700"
                                        }`}
                                      >
                                        {sample.before}
                                      </span>
                                      <span className={t.textMuted}>→</span>
                                      <span
                                        className={`font-semibold ${
                                          t.isDark ? "text-emerald-300" : "text-emerald-700"
                                        }`}
                                      >
                                        {sample.after}
                                      </span>
                                    </div>
                                  )}
                                  {mut.refCodon && mut.altCodon && (
                                    <div className={`text-[11px] ${t.textSecondary}`}>
                                      Codon {mut.refCodon} → {mut.altCodon} · {aaLabel}
                                      {mut.isSilent ? " (Silent)" : " (Non-synonymous)"}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right Column (5 cols): Live Potapov Fidelity Score & Interactive N×N Heatmap */}
          <div className="xl:col-span-5 space-y-4">
            <div className={`rounded-xl border ${t.surface} p-4 space-y-4`}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Grid3X3
                    className={`w-4 h-4 ${t.isDark ? "text-sky-300" : "text-sky-700"}`}
                  />
                  <div>
                    <div className="flex items-center gap-1.5">
                      <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                        Potapov Fidelity Matrix
                      </h3>
                      <MetricHelpPopover
                        title="Potapov T4 Ligase Fidelity"
                        body={SCIENTIFIC_HELP.potapov(enzyme)}
                        theme={theme}
                      />
                    </div>
                    <p className={`text-[11px] ${t.textMuted}`}>
                      N×N overhang cross-reactivity ({enzyme})
                    </p>
                  </div>
                </div>

                {/* Big Fidelity Score Pill */}
                <div
                  className={`rounded-xl border px-3 py-1.5 text-right ${
                    fidelityTier === "high"
                      ? t.isDark
                        ? "bg-sky-500/15 border-sky-400/35 text-sky-200"
                        : "bg-sky-50 border-sky-300 text-sky-900"
                      : fidelityTier === "mid"
                        ? t.isDark
                          ? "bg-amber-500/15 border-amber-400/35 text-amber-200"
                          : "bg-amber-50 border-amber-300 text-amber-900"
                        : fidelityTier === "low"
                          ? t.isDark
                            ? "bg-rose-500/15 border-rose-400/35 text-rose-200"
                            : "bg-rose-50 border-rose-300 text-rose-900"
                          : `${t.surfaceSubtle} ${t.textMuted}`
                  }`}
                >
                  <div className="text-[11px] uppercase tracking-wider font-semibold opacity-85">
                    Assembly Fidelity
                  </div>
                  <div className="font-mono tabular-nums text-xl font-bold leading-tight">
                    {fidelityPct !== null ? `${fidelityPct.toFixed(1)}%` : "—"}
                  </div>
                </div>
              </div>

              {/* Interactive N×N Heatmap Grid */}
              {fidelityReport && fidelityReport.heatmapMatrix.length > 0 ? (
                <div className="space-y-2.5">
                  <div className="overflow-x-auto pb-1">
                    <div
                      className="inline-grid gap-1 min-w-full"
                      style={{
                        gridTemplateColumns: `56px repeat(${fidelityReport.overhangs.length}, minmax(46px, 1fr))`,
                      }}
                    >
                      {/* Top-left corner */}
                      <div className={`text-[11px] font-mono flex items-end justify-end pr-1 pb-1 ${t.textMuted}`}>
                        5&apos; OH
                      </div>

                      {/* Column headers */}
                      {fidelityReport.overhangs.map((oh, cIdx) => (
                        <div
                          key={`col-${cIdx}`}
                          className={`text-center font-mono text-[11px] font-semibold pb-1 ${t.textSecondary}`}
                        >
                          {oh}
                        </div>
                      ))}

                      {/* Matrix rows */}
                      {fidelityReport.heatmapMatrix.map((row, rIdx) => (
                        <React.Fragment key={`row-${rIdx}`}>
                          <div
                            className={`flex items-center justify-end pr-1.5 font-mono text-[11px] font-semibold ${t.textSecondary}`}
                          >
                            {fidelityReport.overhangs[rIdx]}
                          </div>
                          {row.map((val, cIdx) => {
                            const ohA = fidelityReport.overhangs[rIdx];
                            const ohB = fidelityReport.overhangs[cIdx];
                            const style = getHeatmapCellStyle(rIdx, cIdx, val, ohA);
                            const isActive =
                              focusedCell?.r === rIdx && focusedCell?.c === cIdx;
                            const valueText =
                              rIdx === cIdx
                                ? String(Math.round(val))
                                : val >= 0.5
                                  ? val.toFixed(val >= 10 ? 0 : 1)
                                  : "·";

                            return (
                              <button
                                key={`cell-${rIdx}-${cIdx}`}
                                type="button"
                                onMouseEnter={() => setFocusedCell({ r: rIdx, c: cIdx })}
                                onMouseLeave={() => setFocusedCell(null)}
                                onFocus={() => setFocusedCell({ r: rIdx, c: cIdx })}
                                onBlur={() => setFocusedCell(null)}
                                aria-label={`${ohA} × ${ohB}: ${
                                  rIdx === cIdx ? "Cognate" : "Off-target"
                                } score ${val.toFixed(1)} (${style.tierLabel})`}
                                style={{
                                  backgroundColor: style.bg,
                                  backgroundImage: style.bgImage,
                                  color: style.text,
                                }}
                                className={`h-9 rounded-md font-mono tabular-nums text-[11px] font-semibold transition-transform cursor-default flex items-center justify-center gap-0.5 focus:outline-none focus:ring-2 focus:ring-indigo-400 ${
                                  style.borderClass
                                } ${isActive ? "scale-105 ring-2 ring-indigo-400" : ""}`}
                                title={`${ohA} × ${ohB}: ${val.toFixed(1)} (${style.tierLabel})`}
                              >
                                {style.glyph && (
                                  <span aria-hidden="true" className="text-[11px] font-bold leading-none">
                                    {style.glyph}
                                  </span>
                                )}
                                <span>{valueText}</span>
                              </button>
                            );
                          })}
                        </React.Fragment>
                      ))}
                    </div>
                  </div>

                  {/* Heatmap Legend & Hover/Focus Readout */}
                  <div
                    className={`rounded-lg border px-3 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2 ${t.surfaceSubtle}`}
                  >
                    {focusedCell && fidelityReport.heatmapMatrix[focusedCell.r] ? (
                      <div className="font-mono flex items-center gap-2 flex-wrap">
                        <span className={t.textPrimary}>
                          {fidelityReport.overhangs[focusedCell.r]} ×{" "}
                          {fidelityReport.overhangs[focusedCell.c]}
                        </span>
                        <span className={t.textMuted}>·</span>
                        <span
                          className={
                            focusedCell.r === focusedCell.c
                              ? t.isDark
                                ? "text-sky-300 font-semibold"
                                : "text-sky-800 font-semibold"
                              : (fidelityReport.heatmapMatrix[focusedCell.r][focusedCell.c] ?? 0) >= 20
                                ? t.isDark
                                  ? "text-rose-300 font-semibold"
                                  : "text-rose-700 font-semibold"
                                : (fidelityReport.heatmapMatrix[focusedCell.r][focusedCell.c] ?? 0) > 0.1
                                  ? t.isDark
                                    ? "text-amber-300 font-semibold"
                                    : "text-amber-800 font-semibold"
                                  : t.textSecondary
                          }
                        >
                          {focusedCell.r === focusedCell.c ? "Cognate" : "Off-target"} score:{" "}
                          {(
                            fidelityReport.heatmapMatrix[focusedCell.r][focusedCell.c] ?? 0
                          ).toFixed(1)}
                        </span>
                      </div>
                    ) : (
                      <div className={`flex flex-wrap items-center gap-3 text-[11px] ${t.textMuted}`}>
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className={`inline-flex items-center justify-center w-4 h-4 rounded-xs text-[11px] font-bold border ${
                              t.isDark
                                ? "bg-sky-600/45 border-sky-400/70 text-sky-100"
                                : "bg-sky-200 border-sky-600/60 text-sky-900"
                            }`}
                          >
                            ✓
                          </span>
                          Cognate
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className={`inline-block w-4 h-4 rounded-xs border border-dashed ${
                              t.isDark
                                ? "bg-amber-500/35 border-amber-400/80"
                                : "bg-amber-200 border-amber-700/80"
                            }`}
                          />
                          Mild cross-talk
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className={`inline-flex items-center justify-center w-4 h-4 rounded-xs text-[11px] font-bold border-2 ${
                              t.isDark
                                ? "bg-rose-600/50 border-rose-400 text-rose-100"
                                : "bg-rose-200 border-rose-700 text-rose-900"
                            }`}
                            style={{
                              backgroundImage: t.isDark
                                ? "repeating-linear-gradient(-45deg, transparent, transparent 3px, rgba(255,255,255,0.16) 3px, rgba(255,255,255,0.16) 5px)"
                                : "repeating-linear-gradient(-45deg, transparent, transparent 3px, rgba(136,19,55,0.14) 3px, rgba(136,19,55,0.14) 5px)",
                            }}
                          >
                            !
                          </span>
                          High risk
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Top Cross-Talk Warnings */}
                  {fidelityReport.crossTalkPairs.filter((p) => !p.isCognate && p.ligationScore >= 4)
                    .length > 0 && (
                    <div className="space-y-1">
                      <div
                        className={`text-[11px] font-semibold uppercase tracking-wider ${
                          t.isDark ? "text-rose-300" : "text-rose-700"
                        }`}
                      >
                        Cross-Talk Risks
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {fidelityReport.crossTalkPairs
                          .filter((p) => !p.isCognate && p.ligationScore >= 4)
                          .slice(0, 6)
                          .map((p, idx) => (
                            <span
                              key={idx}
                              className={`rounded-md border px-2 py-0.5 font-mono text-[11px] ${
                                t.isDark
                                  ? "bg-rose-500/15 border-rose-500/35 text-rose-200"
                                  : "bg-rose-50 border-rose-300 text-rose-800"
                              }`}
                            >
                              {p.overhangA}↔{p.overhangB} ({p.ligationScore.toFixed(1)})
                            </span>
                          ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className={`py-8 text-center text-xs ${t.textMuted}`}>
                  Enter complete {enzymeMeta.overhangLen}-bp overhangs to compute the Potapov matrix.
                </div>
              )}

              {/* Assembled Product Metrics */}
              {simulation.result && (
                <div className={`grid grid-cols-3 gap-2 pt-2 border-t ${t.border}`}>
                  <div className={`rounded-lg border ${t.surfaceSubtle} px-2.5 py-2`}>
                    <div className={`text-[11px] ${t.textMuted}`}>Product</div>
                    <div className={`font-mono tabular-nums text-xs font-semibold ${t.textPrimary}`}>
                      {formatBp(simulation.result.construct.sequence.length)}
                    </div>
                  </div>
                  <div className={`rounded-lg border ${t.surfaceSubtle} px-2.5 py-2`}>
                    <div className={`text-[11px] ${t.textMuted}`}>Primers</div>
                    <div className={`font-mono tabular-nums text-xs font-semibold ${t.textPrimary}`}>
                      {simulation.result.primers.length} oligos
                    </div>
                  </div>
                  <div className={`rounded-lg border ${t.surfaceSubtle} px-2.5 py-2`}>
                    <div className={`text-[11px] ${t.textMuted}`}>Features</div>
                    <div className={`font-mono tabular-nums text-xs font-semibold ${t.textPrimary}`}>
                      {simulation.result.construct.features.length}
                    </div>
                  </div>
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

        {/* Generated Type IIS Primers */}
        {simulation.result && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  Generated Type IIS PCR Primers ({simulation.result.primers.length})
                </h3>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    t.isDark
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  Clamp + {enzyme} + Overhang
                </span>
              </div>
            </div>
            <PrimerTable
              primers={simulation.result.primers}
              polymerase={polymerase}
              theme={theme}
            />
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
              primerOrders={simulation.result?.primerOrders}
              protocolMarkdown={simulation.result?.protocolMarkdown}
              baseName={productName || "GoldenGate_Assembly"}
              theme={theme}
            />
            <button
              type="button"
              onClick={handleAssemble}
              disabled={!simulation.result}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Assemble &amp; Open Construct
            </button>
          </>
        }
      />
    </div>
  );
};
