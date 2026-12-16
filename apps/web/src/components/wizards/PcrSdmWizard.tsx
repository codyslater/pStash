import React, { useEffect, useMemo, useState } from "react";
import {
  designMutagenesis,
  designPcrPrimers,
  simulatePcr,
  type Construct,
  type MutagenesisResult,
  type PcrSimulationResult,
  type PolymeraseId,
  type PrimerPairResult,
  type TargetOrganism,
} from "@crackgene/bio-core";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Dna,
  FileText,
  FlaskConical,
  Sparkles,
  Thermometer,
} from "lucide-react";
import type { WizardPanelProps } from "./types";
import {
  CliFooterBar,
  ErrorBanner,
  ExportActionButtons,
  NonDnaExcludedNote,
  ORGANISM_OPTIONS,
  POLYMERASE_OPTIONS,
  PrimerTable,
  WarningsBanner,
  cleanDnaInput,
  filterDnaConstructs,
  formatBp,
  getFeatureSpan,
  getWizardTheme,
  isDnaConstruct,
  safeFileSlug,
} from "./shared";
import { MetricHelpPopover, SCIENTIFIC_HELP } from "../panels/MetricHelpPopover";

const AA_THREE: Record<string, string> = {
  A: "Ala", R: "Arg", N: "Asn", D: "Asp", C: "Cys",
  E: "Glu", Q: "Gln", G: "Gly", H: "His", I: "Ile",
  L: "Leu", K: "Lys", M: "Met", F: "Phe", P: "Pro",
  S: "Ser", T: "Thr", W: "Trp", Y: "Tyr", V: "Val",
  "*": "Stop",
};

const LINEAR_SDM_MIN_FLANK_BP = 20;

function findBestCdsFeature(construct: Construct | undefined) {
  if (!construct) return undefined;
  return (
    construct.features.find((f) => /gfp/i.test(f.name)) ??
    construct.features.find((f) => f.type === "reporter" || f.type === "CDS")
  );
}

function getValidSelectionRange(
  selection: WizardPanelProps["selection"],
  construct: Construct | null | undefined,
): { start1: number; end1: number; length: number } | null {
  if (!selection || !construct || construct.sequence.length === 0) return null;
  const seqLen = construct.sequence.length;
  const start0 = Math.trunc(selection.start);
  const rawEnd0 = Math.trunc(selection.end);
  if (start0 < 0 || start0 >= seqLen || rawEnd0 < 0 || rawEnd0 > seqLen) return null;
  if (start0 === rawEnd0 && !selection.wrapsOrigin) return null;
  const end1 = rawEnd0 === 0 ? seqLen : rawEnd0;
  const length =
    construct.topology === "circular" && start0 >= end1
      ? seqLen - start0 + end1
      : end1 - start0;
  if (length <= 0) return null;
  return { start1: start0 + 1, end1, length };
}

function getCodonForwardBounds(
  template: Construct,
  featureName: string | undefined,
  aaMutation: string,
): { minPos: number; maxPos: number } | null {
  const match = aaMutation.trim().match(/^([A-Z*])?(\d+)([A-Z*])$/i);
  if (!match) return null;
  const residueNum = Number.parseInt(match[2], 10);
  if (!Number.isFinite(residueNum) || residueNum < 1) return null;

  const lower = featureName?.trim().toLowerCase();
  const feature = lower
    ? template.features.find(
        (f) => f.name.toLowerCase() === lower || f.label?.toLowerCase() === lower,
      ) ?? template.features.find((f) => f.name.toLowerCase().includes(lower))
    : template.features.find((f) => f.type === "CDS" || f.type === "reporter");
  if (!feature) return null;

  const fwdCoords: number[] = [];
  const tplLen = template.sequence.length;
  for (const seg of feature.segments) {
    if (seg.start <= seg.end) {
      for (let i = seg.start; i < seg.end; i++) fwdCoords.push(i);
    } else if (template.topology === "circular") {
      for (let i = seg.start; i < tplLen; i++) fwdCoords.push(i);
      for (let i = 0; i < seg.end; i++) fwdCoords.push(i);
    }
  }
  if (feature.strand === -1) fwdCoords.reverse();

  const codonIdx = residueNum - 1;
  if (codonIdx * 3 + 2 >= fwdCoords.length) return null;
  const positions = [
    fwdCoords[codonIdx * 3],
    fwdCoords[codonIdx * 3 + 1],
    fwdCoords[codonIdx * 3 + 2],
  ];
  return {
    minPos: Math.min(...positions),
    maxPos: Math.max(...positions),
  };
}

export const PcrSdmWizard: React.FC<WizardPanelProps> = ({
  constructs,
  activeConstruct,
  initialSubMode,
  selection,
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
  const activeDnaConstruct = useMemo(
    () => (activeConstruct && isDnaConstruct(activeConstruct) ? activeConstruct : null),
    [activeConstruct],
  );

  const initialTemplate = useMemo(() => {
    if (activeDnaConstruct) return activeDnaConstruct;
    return (
      dnaConstructs.find((c) => c.features.some((f) => /gfp/i.test(f.name))) ??
      dnaConstructs[0]
    );
  }, [activeDnaConstruct, dnaConstructs]);

  const initialSelection = useMemo(
    () => getValidSelectionRange(selection, activeDnaConstruct ?? initialTemplate),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [wizardMode, setWizardMode] = useState<"pcr" | "sdm">(initialSubMode ?? "pcr");
  const [templateId, setTemplateId] = useState<string>(initialTemplate?.id ?? "");
  const [polymerase, setPolymerase] = useState<PolymeraseId>(defaultPolymerase ?? "q5");

  // Sync initialSubMode prop when changed by parent
  useEffect(() => {
    if (initialSubMode) {
      setWizardMode(initialSubMode);
    }
  }, [initialSubMode]);

  // Sync defaultPolymerase prop when changed by parent
  useEffect(() => {
    if (defaultPolymerase) {
      setPolymerase(defaultPolymerase);
    }
  }, [defaultPolymerase]);

  // Reconcile templateId if selected construct is deleted or non-DNA
  useEffect(() => {
    if (dnaConstructs.length === 0) return;
    if (!dnaConstructs.some((c) => c.id === templateId)) {
      const next = activeDnaConstruct ?? dnaConstructs[0];
      setTemplateId(next.id);
    }
  }, [dnaConstructs, templateId, activeDnaConstruct]);

  const template = useMemo(
    () => dnaConstructs.find((c) => c.id === templateId) ?? dnaConstructs[0],
    [dnaConstructs, templateId],
  );

  // ---------------- PCR STATE ----------------
  const [pcrInputMode, setPcrInputMode] = useState<"auto" | "custom">("auto");
  const initialPcrFeat = findBestCdsFeature(initialTemplate);
  const initialPcrSpan =
    initialTemplate && initialPcrFeat
      ? getFeatureSpan(initialPcrFeat, initialTemplate.sequence.length)
      : { start: 0, end: Math.min(800, initialTemplate?.sequence.length ?? 800) };

  const [pcrFeatureId, setPcrFeatureId] = useState<string>(
    initialSelection ? "" : (initialPcrFeat?.id ?? ""),
  );
  const [targetStart1, setTargetStart1] = useState<number>(
    initialSelection ? initialSelection.start1 : initialPcrSpan.start + 1,
  );
  const [targetEnd1, setTargetEnd1] = useState<number>(
    initialSelection ? initialSelection.end1 : initialPcrSpan.end,
  );
  const [forwardTail, setForwardTail] = useState("");
  const [reverseTail, setReverseTail] = useState("");
  const [selectedPairIdx, setSelectedPairIdx] = useState(0);
  const [customFwd, setCustomFwd] = useState("");
  const [customRev, setCustomRev] = useState("");
  const [pcrProductName, setPcrProductName] = useState(
    `${initialTemplate?.name ?? "Template"}_amplicon`,
  );

  // ---------------- SDM STATE ----------------
  const codingFeatures = useMemo(
    () =>
      (template?.features ?? []).filter(
        (f) => f.type === "CDS" || f.type === "reporter" || f.type === "resistance",
      ),
    [template],
  );

  const [sdmMode, setSdmMode] = useState<
    "codon_change" | "substitution" | "insertion" | "deletion"
  >("codon_change");
  const [sdmFeatureName, setSdmFeatureName] = useState<string>(
    () => findBestCdsFeature(initialTemplate)?.name ?? "",
  );
  const [aaMutation, setAaMutation] = useState<string>(() => {
    const feat = findBestCdsFeature(initialTemplate);
    return feat && /gfp/i.test(feat.name) ? "Y66H" : "2A";
  });
  const [sdmPosition1, setSdmPosition1] = useState<number>(() => {
    if (initialSelection) return initialSelection.start1;
    const len = initialTemplate?.sequence.length ?? 100;
    return Math.max(1, Math.min(len, 100));
  });
  const [sdmLength, setSdmLength] = useState<number>(() =>
    initialSelection && initialSelection.length >= 1 && initialSelection.length <= 500
      ? initialSelection.length
      : 3,
  );
  const [sdmNewSequence, setSdmNewSequence] = useState<string>("GGTACC");
  const [sdmStrategy, setSdmStrategy] = useState<
    "q5_back_to_back" | "quikchange_overlapping"
  >("q5_back_to_back");
  const [sdmOrganism, setSdmOrganism] = useState<TargetOrganism>("ecoli");
  const [sdmProductName, setSdmProductName] = useState<string>(
    `${initialTemplate?.name ?? "Template"}_mutant`,
  );
  const [showProtocol, setShowProtocol] = useState(false);

  // Apply external selection updates when valid for active DNA template
  useEffect(() => {
    const validSel = getValidSelectionRange(selection, activeDnaConstruct);
    if (!validSel || !activeDnaConstruct) return;
    setTemplateId(activeDnaConstruct.id);
    setPcrFeatureId("");
    setTargetStart1(validSel.start1);
    setTargetEnd1(validSel.end1);
    setSdmPosition1(validSel.start1);
    if (validSel.length >= 1 && validSel.length <= 500) {
      setSdmLength(validSel.length);
    }
    setSelectedPairIdx(0);
  }, [selection, activeDnaConstruct]);

  // Clamp sdmPosition1 whenever template changes length
  useEffect(() => {
    if (!template || template.sequence.length === 0) return;
    const maxPos = template.sequence.length;
    setSdmPosition1((prev) => {
      if (!Number.isFinite(prev) || prev < 1) return 1;
      return prev > maxPos ? maxPos : prev;
    });
  }, [template]);

  const handleTemplateChange = (nextId: string) => {
    setTemplateId(nextId);
    const nextTpl = dnaConstructs.find((c) => c.id === nextId);
    if (!nextTpl) return;
    const feat = findBestCdsFeature(nextTpl);
    if (feat) {
      const span = getFeatureSpan(feat, nextTpl.sequence.length);
      setPcrFeatureId(feat.id);
      setTargetStart1(span.start + 1);
      setTargetEnd1(span.end);
      setSdmFeatureName(feat.name);
      setAaMutation(/gfp/i.test(feat.name) ? "Y66H" : "2A");
    } else {
      setPcrFeatureId("");
      setTargetStart1(1);
      setTargetEnd1(Math.min(800, nextTpl.sequence.length));
      setSdmFeatureName("");
    }
    const maxPos = Math.max(1, nextTpl.sequence.length);
    setSdmPosition1((prev) => Math.max(1, Math.min(maxPos, prev)));
    setSelectedPairIdx(0);
    setPcrProductName(`${nextTpl.name}_amplicon`);
    setSdmProductName(`${nextTpl.name}_mutant`);
  };

  const handlePcrFeatureSelect = (featId: string) => {
    setPcrFeatureId(featId);
    setSelectedPairIdx(0);
    if (!template || !featId) return;
    const feat = template.features.find((f) => f.id === featId);
    if (feat) {
      const span = getFeatureSpan(feat, template.sequence.length);
      setTargetStart1(span.start + 1);
      setTargetEnd1(span.end);
      setPcrProductName(`${feat.name}_amplicon`);
    }
  };

  // Compute circular origin-wrap metadata for UI clarity
  const pcrRangeInfo = useMemo(() => {
    if (!template || template.sequence.length === 0) {
      return { wrapsOrigin: false, spanLen: 0 };
    }
    const seqLen = template.sequence.length;
    const start0 = Math.trunc(targetStart1) - 1;
    const end0 = Math.trunc(targetEnd1);
    const wrapsOrigin = template.topology === "circular" && start0 >= end0;
    const spanLen = wrapsOrigin ? seqLen - start0 + end0 : end0 - start0;
    return { wrapsOrigin, spanLen };
  }, [template, targetStart1, targetEnd1]);

  // ---------------- LIVE PCR CANDIDATES & SIMULATION ----------------
  const pcrCandidatePairs = useMemo<{
    pairs: PrimerPairResult[];
    error: string | null;
  }>(() => {
    if (wizardMode !== "pcr" || pcrInputMode !== "auto" || !template) {
      return { pairs: [], error: null };
    }
    const seqLen = template.sequence.length;
    if (!Number.isFinite(targetStart1) || !Number.isFinite(targetEnd1)) {
      return {
        pairs: [],
        error: "Enter valid numeric start and end coordinates.",
      };
    }

    const start0 = Math.trunc(targetStart1) - 1;
    const end0 = Math.trunc(targetEnd1);

    if (start0 < 0 || start0 >= seqLen) {
      return {
        pairs: [],
        error: `Start position (${targetStart1}) must be between 1 and ${seqLen.toLocaleString()} bp.`,
      };
    }
    if (end0 < 1 || end0 > seqLen) {
      return {
        pairs: [],
        error: `End position (${targetEnd1}) must be between 1 and ${seqLen.toLocaleString()} bp.`,
      };
    }
    if (template.topology === "linear" && end0 <= start0) {
      return {
        pairs: [],
        error: `On a linear template, End (${targetEnd1}) must be greater than Start (${targetStart1}).`,
      };
    }

    const spanLen =
      template.topology === "circular" && start0 >= end0
        ? seqLen - start0 + end0
        : end0 - start0;

    if (spanLen < 30) {
      return {
        pairs: [],
        error: `Target PCR region (${spanLen} bp) must be at least 30 bp long.`,
      };
    }

    try {
      const pairs = designPcrPrimers(template, start0, end0, {
        forwardTail: cleanDnaInput(forwardTail) || undefined,
        reverseTail: cleanDnaInput(reverseTail) || undefined,
        thermo: { polymerase },
        maxPairs: 4,
      });
      if (pairs.length === 0) {
        return {
          pairs: [],
          error: "No valid primer pairs found for the selected region and polymerase.",
        };
      }
      return { pairs, error: null };
    } catch (err) {
      return {
        pairs: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    wizardMode,
    pcrInputMode,
    template,
    targetStart1,
    targetEnd1,
    forwardTail,
    reverseTail,
    polymerase,
  ]);

  // Clamp selectedPairIdx whenever candidate pair list shrinks/changes
  useEffect(() => {
    if (pcrCandidatePairs.pairs.length === 0) {
      if (selectedPairIdx !== 0) setSelectedPairIdx(0);
    } else if (selectedPairIdx >= pcrCandidatePairs.pairs.length) {
      setSelectedPairIdx(0);
    }
  }, [pcrCandidatePairs.pairs.length, selectedPairIdx]);

  const effectivePairIdx =
    pcrCandidatePairs.pairs.length > 0
      ? Math.min(selectedPairIdx, pcrCandidatePairs.pairs.length - 1)
      : 0;

  const pcrSimulation = useMemo<{
    result: PcrSimulationResult | null;
    error: string | null;
  }>(() => {
    if (wizardMode !== "pcr" || !template) return { result: null, error: null };

    if (pcrInputMode === "auto") {
      if (pcrCandidatePairs.error) {
        return { result: null, error: pcrCandidatePairs.error };
      }
      const pair =
        pcrCandidatePairs.pairs[effectivePairIdx] ?? pcrCandidatePairs.pairs[0];
      if (!pair) return { result: null, error: "No candidate primer pair available." };

      try {
        const res = simulatePcr(template, pair.forward.sequence, pair.reverse.sequence, {
          forwardPrimerName: pair.forward.name,
          reversePrimerName: pair.reverse.name,
          thermo: { polymerase },
          productName: pcrProductName.trim() || `${template.name}_amplicon`,
        });
        return { result: res, error: null };
      } catch (err) {
        return {
          result: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    const fwd = cleanDnaInput(customFwd);
    const rev = cleanDnaInput(customRev);
    if (fwd.length < 12 || rev.length < 12) {
      return {
        result: null,
        error: "Enter both forward and reverse primers (each at least 12 nt of A/C/G/T).",
      };
    }

    try {
      const res = simulatePcr(template, fwd, rev, {
        thermo: { polymerase },
        productName: pcrProductName.trim() || `${template.name}_amplicon`,
      });
      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    wizardMode,
    template,
    pcrInputMode,
    pcrCandidatePairs,
    effectivePairIdx,
    polymerase,
    pcrProductName,
    customFwd,
    customRev,
  ]);

  // ---------------- LIVE SDM SIMULATION ----------------
  const sdmSimulation = useMemo<{
    result: MutagenesisResult | null;
    error: string | null;
  }>(() => {
    if (wizardMode !== "sdm" || !template) return { result: null, error: null };

    const seqLen = template.sequence.length;
    const isLinear = template.topology === "linear";
    const activeFeatureName = sdmFeatureName || codingFeatures[0]?.name || undefined;

    if (sdmMode !== "codon_change") {
      if (!Number.isFinite(sdmPosition1)) {
        return { result: null, error: "Enter a valid numeric edit start position." };
      }
      const pos0 = Math.trunc(sdmPosition1) - 1;
      const editLen = sdmMode === "insertion" ? 0 : Math.max(1, Math.trunc(sdmLength));
      const editEnd0 = pos0 + editLen;

      if (pos0 < 0 || pos0 > seqLen || editEnd0 > seqLen) {
        return {
          result: null,
          error: `Edit range (${pos0 + 1}..${editEnd0}) is out of bounds for "${template.name}" (${seqLen.toLocaleString()} bp).`,
        };
      }
      if (isLinear && (pos0 < LINEAR_SDM_MIN_FLANK_BP || seqLen - editEnd0 < LINEAR_SDM_MIN_FLANK_BP)) {
        const minAllowed = LINEAR_SDM_MIN_FLANK_BP + 1;
        const maxAllowed = Math.max(minAllowed, seqLen - LINEAR_SDM_MIN_FLANK_BP);
        return {
          result: null,
          error: `Linear-template SDM edits cannot be within ${LINEAR_SDM_MIN_FLANK_BP} bp of either template end (allowed window: ${minAllowed}..${maxAllowed} bp) because flanking primer annealing arms are required.`,
        };
      }
    } else if (isLinear) {
      const codonBounds = getCodonForwardBounds(template, activeFeatureName, aaMutation);
      if (
        codonBounds &&
        (codonBounds.minPos < LINEAR_SDM_MIN_FLANK_BP ||
          seqLen - (codonBounds.maxPos + 1) < LINEAR_SDM_MIN_FLANK_BP)
      ) {
        return {
          result: null,
          error: `Target codon (${codonBounds.minPos + 1}..${codonBounds.maxPos + 1} bp) is within ${LINEAR_SDM_MIN_FLANK_BP} bp of a linear template end; at least ${LINEAR_SDM_MIN_FLANK_BP} bp of flanking sequence on both sides is required for SDM primer annealing.`,
        };
      }
    }

    try {
      const effectiveName =
        sdmProductName.trim() ||
        (sdmMode === "codon_change" && aaMutation.trim()
          ? `${template.name}_${aaMutation.trim().toUpperCase()}`
          : `${template.name}_mutant`);

      const res = designMutagenesis({
        template,
        mode: sdmMode,
        cdsFeatureName: sdmMode === "codon_change" ? activeFeatureName : undefined,
        aaMutation: sdmMode === "codon_change" ? aaMutation.trim() : undefined,
        position: sdmMode !== "codon_change" ? Math.max(0, Math.trunc(sdmPosition1) - 1) : undefined,
        length:
          sdmMode === "substitution" || sdmMode === "deletion"
            ? Math.max(1, Math.trunc(sdmLength))
            : undefined,
        newSequence:
          sdmMode === "substitution" || sdmMode === "insertion"
            ? cleanDnaInput(sdmNewSequence)
            : undefined,
        strategy: sdmStrategy,
        organism: sdmOrganism,
        thermo: { polymerase },
        productName: effectiveName,
      });

      // Reject no-op codon changes (e.g., A2A where refAa === altAa or refCodon === altCodon)
      if (
        sdmMode === "codon_change" &&
        res.codonChange &&
        (res.codonChange.refAa === res.codonChange.altAa ||
          res.codonChange.refCodon === res.codonChange.altCodon)
      ) {
        const aaLabel = AA_THREE[res.codonChange.refAa] ?? res.codonChange.refAa;
        return {
          result: null,
          error: `Residue ${res.codonChange.residueNumber} is already ${aaLabel} (${res.codonChange.refCodon}) — specify a different target amino acid.`,
        };
      }

      // Secondary safeguard against clipped primers on linear templates (e.g. offset-resolved GFP codon near end)
      if (isLinear && res.primers.some((p) => p.sequence.length < 15)) {
        return {
          result: null,
          error: `Edit is too close to the end of linear template "${template.name}" to design full-length SDM primers (>=15 nt).`,
        };
      }

      return { result: res, error: null };
    } catch (err) {
      return {
        result: null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    wizardMode,
    template,
    sdmMode,
    sdmFeatureName,
    codingFeatures,
    aaMutation,
    sdmPosition1,
    sdmLength,
    sdmNewSequence,
    sdmStrategy,
    sdmOrganism,
    polymerase,
    sdmProductName,
  ]);

  const activeResult = wizardMode === "pcr" ? pcrSimulation.result : sdmSimulation.result;
  const activeError = wizardMode === "pcr" ? pcrSimulation.error : sdmSimulation.error;

  const cliCommand = useMemo(() => {
    const tplSlug = safeFileSlug(template?.name ?? "template");
    if (wizardMode === "pcr") {
      const activePair =
        pcrCandidatePairs.pairs[effectivePairIdx] ?? pcrCandidatePairs.pairs[0];
      const fwdSeq =
        pcrInputMode === "custom"
          ? cleanDnaInput(customFwd) || "FWD_SEQ"
          : pcrSimulation.result?.primers[0]?.sequence ??
            activePair?.forward.sequence ??
            "FWD_SEQ";
      const revSeq =
        pcrInputMode === "custom"
          ? cleanDnaInput(customRev) || "REV_SEQ"
          : pcrSimulation.result?.primers[1]?.sequence ??
            activePair?.reverse.sequence ??
            "REV_SEQ";
      const safeName = safeFileSlug(pcrProductName || `${tplSlug}_amplicon`);
      return `crackgene clone pcr ${tplSlug}.cgene.json --fwd ${fwdSeq} --rev ${revSeq} --polymerase ${polymerase} --name ${safeName} -o ${safeName}.cgene.json`;
    }

    const safeSdmName = safeFileSlug(sdmProductName || `${tplSlug}_mutant`);
    if (sdmMode === "codon_change") {
      const rawFeat = sdmFeatureName || codingFeatures[0]?.name || "CDS";
      const featArg = /\s/.test(rawFeat) ? `"${rawFeat}"` : rawFeat;
      const mutArg = aaMutation.trim().toUpperCase() || "Y66H";
      return `crackgene clone sdm ${tplSlug}.cgene.json --mode codon_change --feature ${featArg} --mutation ${mutArg} --strategy ${sdmStrategy} --organism ${sdmOrganism} --polymerase ${polymerase} --name ${safeSdmName} -o ${safeSdmName}.cgene.json`;
    }

    const pos0 = Math.max(0, Math.trunc(sdmPosition1) - 1);
    const lenFlag =
      sdmMode === "substitution" || sdmMode === "deletion"
        ? ` --length ${Math.max(1, Math.trunc(sdmLength))}`
        : "";
    const seqFlag =
      sdmMode === "substitution" || sdmMode === "insertion"
        ? ` --seq ${cleanDnaInput(sdmNewSequence) || "ACGT"}`
        : "";
    return `crackgene clone sdm ${tplSlug}.cgene.json --mode ${sdmMode} --position ${pos0}${lenFlag}${seqFlag} --strategy ${sdmStrategy} --organism ${sdmOrganism} --polymerase ${polymerase} --name ${safeSdmName} -o ${safeSdmName}.cgene.json`;
  }, [
    template,
    wizardMode,
    pcrInputMode,
    pcrCandidatePairs.pairs,
    effectivePairIdx,
    pcrSimulation.result,
    customFwd,
    customRev,
    polymerase,
    pcrProductName,
    sdmStrategy,
    sdmMode,
    sdmFeatureName,
    codingFeatures,
    aaMutation,
    sdmOrganism,
    sdmProductName,
    sdmPosition1,
    sdmLength,
    sdmNewSequence,
  ]);

  const handleCreate = () => {
    if (!activeResult) return;
    onConstructCreated(activeResult.construct, activeResult.primers);
    onClose();
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
        <NonDnaExcludedNote excludedCount={excludedCount} theme={theme} />

        {/* Top Mode Switcher + Template & Polymerase */}
        <div className={`rounded-xl border ${t.surface} p-4 space-y-3.5`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Segmented Mode Control */}
            <div
              className={`inline-flex rounded-lg border p-1 ${
                t.isDark
                  ? "bg-[#0B0D12] border-white/10"
                  : "bg-slate-100 border-slate-200"
              }`}
            >
              <button
                type="button"
                onClick={() => setWizardMode("pcr")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                  wizardMode === "pcr"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : t.textSecondary
                }`}
              >
                <FlaskConical className="w-3.5 h-3.5" />
                PCR Amplification
              </button>
              <button
                type="button"
                onClick={() => setWizardMode("sdm")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                  wizardMode === "sdm"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : t.textSecondary
                }`}
              >
                <Dna className="w-3.5 h-3.5" />
                Site-Directed Mutagenesis (SDM)
              </button>
            </div>

            {/* Polymerase Selector */}
            <div className="flex flex-wrap items-center gap-1.5">
              {POLYMERASE_OPTIONS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPolymerase(p.id)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    polymerase === p.id ? t.pillActive : t.pillIdle
                  }`}
                >
                  {p.shortLabel}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                Template Construct
              </label>
              <select
                value={template?.id ?? ""}
                onChange={(e) => handleTemplateChange(e.target.value)}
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
                Output Construct Name
              </label>
              <input
                type="text"
                value={wizardMode === "pcr" ? pcrProductName : sdmProductName}
                onChange={(e) =>
                  wizardMode === "pcr"
                    ? setPcrProductName(e.target.value)
                    : setSdmProductName(e.target.value)
                }
                className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.input}`}
              />
            </div>
          </div>
        </div>

        {/* ==================== PCR MODE ==================== */}
        {wizardMode === "pcr" && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-4`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                  Target Region or Custom Primers
                </h3>
                {pcrInputMode === "auto" && pcrRangeInfo.wrapsOrigin && pcrRangeInfo.spanLen >= 30 && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-mono font-medium ${
                      t.isDark
                        ? "bg-cyan-500/15 text-cyan-300"
                        : "bg-cyan-50 text-cyan-800 border border-cyan-200"
                    }`}
                  >
                    Wraps origin · {formatBp(pcrRangeInfo.spanLen)}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPcrInputMode("auto")}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                    pcrInputMode === "auto" ? t.pillActive : t.pillIdle
                  }`}
                >
                  Auto-Design Primers
                </button>
                <button
                  type="button"
                  onClick={() => setPcrInputMode("custom")}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                    pcrInputMode === "custom" ? t.pillActive : t.pillIdle
                  }`}
                >
                  Simulate Custom Primers
                </button>
              </div>
            </div>

            {pcrInputMode === "auto" ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                  <div className="md:col-span-4 space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      Target Feature Preset
                    </label>
                    <select
                      value={pcrFeatureId}
                      onChange={(e) => handlePcrFeatureSelect(e.target.value)}
                      className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                    >
                      <option value="">Custom bp range</option>
                      {(template?.features ?? []).map((f) => {
                        const span = getFeatureSpan(f, template?.sequence.length ?? 0);
                        return (
                          <option key={f.id} value={f.id}>
                            {f.name} ({f.type}, {span.start + 1}..{span.end})
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div className="md:col-span-2 space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      Start (1-idx)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={template?.sequence.length ?? 100000}
                      value={targetStart1}
                      onChange={(e) => {
                        setPcrFeatureId("");
                        setSelectedPairIdx(0);
                        setTargetStart1(Number(e.target.value));
                      }}
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none ${t.input}`}
                    />
                  </div>

                  <div className="md:col-span-2 space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      End (1-idx)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={template?.sequence.length ?? 100000}
                      value={targetEnd1}
                      onChange={(e) => {
                        setPcrFeatureId("");
                        setSelectedPairIdx(0);
                        setTargetEnd1(Number(e.target.value));
                      }}
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none ${t.input}`}
                    />
                  </div>

                  <div className="md:col-span-2 space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      5&apos; Fwd Tail (opt.)
                    </label>
                    <input
                      type="text"
                      value={forwardTail}
                      onChange={(e) => setForwardTail(e.target.value)}
                      placeholder="e.g. GAATTC"
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs uppercase outline-none ${t.input}`}
                    />
                  </div>

                  <div className="md:col-span-2 space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      5&apos; Rev Tail (opt.)
                    </label>
                    <input
                      type="text"
                      value={reverseTail}
                      onChange={(e) => setReverseTail(e.target.value)}
                      placeholder="e.g. GGATCC"
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs uppercase outline-none ${t.input}`}
                    />
                  </div>
                </div>

                {/* Candidate Primer Pairs */}
                {pcrCandidatePairs.pairs.length > 0 && (
                  <div className="space-y-1.5">
                    <div className={`text-[11px] font-medium ${t.textMuted}`}>
                      Ranked Candidate Primer Pairs ({pcrCandidatePairs.pairs.length})
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                      {pcrCandidatePairs.pairs.map((pair, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setSelectedPairIdx(idx)}
                          className={`rounded-lg border p-2.5 text-left transition-all cursor-pointer ${
                            effectivePairIdx === idx ? t.pillActive : t.surfaceElevated
                          }`}
                        >
                          <div className="flex items-center justify-between text-xs font-semibold">
                            <span>Pair #{idx + 1}</span>
                            <span
                              className={`font-mono text-[11px] ${
                                t.isDark ? "text-emerald-300" : "text-emerald-700"
                              }`}
                            >
                              Score {Math.round(pair.score)}
                            </span>
                          </div>
                          <div className={`mt-1 font-mono text-[11px] ${t.textSecondary}`}>
                            Ta {pair.recommendedTa.toFixed(1)}°C · {formatBp(pair.ampliconLength)}
                          </div>
                          <div className={`font-mono text-[11px] ${t.textMuted}`}>
                            F {pair.forward.annealingTm.tm.toFixed(1)}°C / R{" "}
                            {pair.reverse.annealingTm.tm.toFixed(1)}°C
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Forward Primer (5&apos; → 3&apos;)
                  </label>
                  <input
                    type="text"
                    value={customFwd}
                    onChange={(e) => setCustomFwd(e.target.value)}
                    placeholder="e.g. ATGGTGAGCAAGGGCGAGGAG"
                    className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs uppercase outline-none ${t.input}`}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Reverse Primer (5&apos; → 3&apos;)
                  </label>
                  <input
                    type="text"
                    value={customRev}
                    onChange={(e) => setCustomRev(e.target.value)}
                    placeholder="e.g. TTACTTGTACAGCTCGTCCATGCC"
                    className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs uppercase outline-none ${t.input}`}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================== SDM MODE ==================== */}
        {wizardMode === "sdm" && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-4`}>
            {/* Linear-Template SDM Guard Banner */}
            {template?.topology === "linear" && (
              <div
                className={`rounded-lg border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                  t.isDark
                    ? "bg-amber-500/12 border-amber-500/35 text-amber-200"
                    : "bg-amber-50 border-amber-300 text-amber-950"
                }`}
              >
                <AlertTriangle
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    t.isDark ? "text-amber-400" : "text-amber-700"
                  }`}
                />
                <div className="leading-relaxed">
                  <strong>Linear template selected:</strong> whole-plasmid SDM (Q5 KLD / QuikChange) is
                  designed for circular plasmids. Edits within {LINEAR_SDM_MIN_FLANK_BP} bp of either
                  linear end are blocked, and overlap-extension PCR or cloning into a circular vector is
                  recommended for linear fragments.
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: "codon_change", label: "Codon-Aware AA" },
                    { id: "substitution", label: "Substitution" },
                    { id: "insertion", label: "Insertion" },
                    { id: "deletion", label: "Deletion" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSdmMode(m.id)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium cursor-pointer ${
                      sdmMode === m.id ? t.pillActive : t.pillIdle
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {/* Q5 Back-to-Back vs QuikChange Strategy */}
              <div className="flex items-center gap-1.5">
                <span className={`text-[11px] ${t.textMuted}`}>Strategy:</span>
                <button
                  type="button"
                  onClick={() => setSdmStrategy("q5_back_to_back")}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                    sdmStrategy === "q5_back_to_back" ? t.pillActive : t.pillIdle
                  }`}
                >
                  Q5 Back-to-Back (KLD)
                </button>
                <button
                  type="button"
                  onClick={() => setSdmStrategy("quikchange_overlapping")}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                    sdmStrategy === "quikchange_overlapping" ? t.pillActive : t.pillIdle
                  }`}
                >
                  QuikChange Overlapping
                </button>
              </div>
            </div>

            {sdmMode === "codon_change" ? (
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-4 space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Target CDS / Reporter Feature
                  </label>
                  <select
                    value={sdmFeatureName || codingFeatures[0]?.name || ""}
                    onChange={(e) => setSdmFeatureName(e.target.value)}
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                  >
                    {codingFeatures.map((f) => (
                      <option key={f.id} value={f.name}>
                        {f.name} ({f.type})
                      </option>
                    ))}
                    {codingFeatures.length === 0 && (
                      <option value="">No CDS features on template</option>
                    )}
                  </select>
                </div>

                <div className="md:col-span-4 space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Amino Acid Mutation (e.g. Y66H, S65T, Q88*)
                  </label>
                  <input
                    type="text"
                    value={aaMutation}
                    onChange={(e) => setAaMutation(e.target.value.toUpperCase())}
                    placeholder="Y66H"
                    className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs font-bold tracking-wider uppercase outline-none ${t.input}`}
                  />
                </div>

                <div className="md:col-span-4 space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Codon Optimization Host
                  </label>
                  <select
                    value={sdmOrganism}
                    onChange={(e) => setSdmOrganism(e.target.value as TargetOrganism)}
                    className={`w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none ${t.select}`}
                  >
                    {ORGANISM_OPTIONS.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                    Edit Start Position (1-indexed bp)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={template?.sequence.length ?? 100000}
                    value={sdmPosition1}
                    onChange={(e) => setSdmPosition1(Number(e.target.value))}
                    className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none ${t.input}`}
                  />
                </div>

                {sdmMode !== "insertion" && (
                  <div className="space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      Length to {sdmMode === "deletion" ? "Delete" : "Replace"} (bp)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={sdmLength}
                      onChange={(e) => setSdmLength(Number(e.target.value))}
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none ${t.input}`}
                    />
                  </div>
                )}

                {sdmMode !== "deletion" && (
                  <div className="space-y-1.5">
                    <label className={`block text-[11px] font-medium ${t.textMuted}`}>
                      {sdmMode === "insertion" ? "Inserted DNA (5'→3')" : "Replacement DNA (5'→3')"}
                    </label>
                    <input
                      type="text"
                      value={sdmNewSequence}
                      onChange={(e) => setSdmNewSequence(e.target.value)}
                      placeholder="ACGT..."
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs uppercase outline-none ${t.input}`}
                    />
                  </div>
                )}
              </div>
            )}

            {/* Live Codon-Aware AA Mutation Card */}
            {sdmMode === "codon_change" && sdmSimulation.result?.codonChange && (
              <div
                className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
                  t.isDark
                    ? "bg-indigo-500/10 border-indigo-400/35"
                    : "bg-indigo-50/80 border-indigo-200"
                }`}
              >
                <div className="flex items-center gap-3">
                  <div
                    className={`rounded-lg px-2.5 py-1.5 font-mono text-sm font-bold ${
                      t.isDark
                        ? "bg-indigo-500/20 text-indigo-200"
                        : "bg-indigo-100 text-indigo-900"
                    }`}
                  >
                    {sdmSimulation.result.codonChange.notation}
                  </div>
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 font-mono text-sm font-semibold">
                      <span className={t.isDark ? "text-rose-300" : "text-rose-700"}>
                        {sdmSimulation.result.codonChange.refCodon} (
                        {AA_THREE[sdmSimulation.result.codonChange.refAa] ??
                          sdmSimulation.result.codonChange.refAa}
                        )
                      </span>
                      <ArrowRight
                        className={`w-4 h-4 ${t.isDark ? "text-indigo-400" : "text-indigo-600"}`}
                      />
                      <span className={t.isDark ? "text-emerald-300" : "text-emerald-700"}>
                        {sdmSimulation.result.codonChange.altCodon} (
                        {AA_THREE[sdmSimulation.result.codonChange.altAa] ??
                          sdmSimulation.result.codonChange.altAa}
                        )
                      </span>
                    </div>
                    <div className={`text-[11px] ${t.textMuted}`}>
                      Feature{" "}
                      <strong className={t.textPrimary}>
                        {sdmSimulation.result.codonChange.featureName}
                      </strong>{" "}
                      · Residue #{sdmSimulation.result.codonChange.residueNumber} · Minimal-mismatch
                      host-optimal codon selected
                    </div>
                  </div>
                </div>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                    t.isDark
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  Codon Verified
                </span>
              </div>
            )}
          </div>
        )}

        {/* Errors / Warnings */}
        <ErrorBanner error={activeError} theme={theme} />
        {activeResult && <WarningsBanner warnings={activeResult.warnings} theme={theme} />}

        {/* Live Simulation Readout Strip */}
        {activeResult && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className={`rounded-xl border ${t.surface} px-3.5 py-2.5`}>
              <div className={`text-[11px] uppercase tracking-wider ${t.textMuted}`}>
                {wizardMode === "pcr" ? "Amplicon Size" : "Mutant Size"}
              </div>
              <div className={`font-mono tabular-nums text-base font-bold ${t.textPrimary}`}>
                {formatBp(activeResult.construct.sequence.length)}
              </div>
            </div>

            <div className={`rounded-xl border ${t.surface} px-3.5 py-2.5`}>
              <div className={`text-[11px] uppercase tracking-wider flex items-center gap-1 ${t.textMuted}`}>
                <Thermometer
                  className={`w-3.5 h-3.5 ${t.isDark ? "text-emerald-400" : "text-emerald-700"}`}
                />
                <span>Recommended Ta</span>
                <MetricHelpPopover
                  title="Primer Tm & Annealing Temp"
                  body={SCIENTIFIC_HELP.owczarzy}
                  theme={theme}
                />
              </div>
              <div
                className={`font-mono tabular-nums text-base font-bold ${
                  t.isDark ? "text-emerald-300" : "text-emerald-700"
                }`}
              >
                {activeResult.recommendedTa.toFixed(1)}°C
              </div>
            </div>

            <div className={`rounded-xl border ${t.surface} px-3.5 py-2.5`}>
              <div className={`text-[11px] uppercase tracking-wider ${t.textMuted}`}>
                Fwd / Rev Anneal Tm
              </div>
              <div className={`font-mono tabular-nums text-sm font-semibold ${t.textPrimary}`}>
                {activeResult.forwardTm.toFixed(1)}°C / {activeResult.reverseTm.toFixed(1)}°C
              </div>
            </div>

            <div className={`rounded-xl border ${t.surface} px-3.5 py-2.5`}>
              <div className={`text-[11px] uppercase tracking-wider ${t.textMuted}`}>
                Polymerase / Mode
              </div>
              <div className={`font-mono text-xs font-semibold truncate mt-0.5 ${t.textPrimary}`}>
                {POLYMERASE_OPTIONS.find((p) => p.id === polymerase)?.shortLabel} ·{" "}
                {wizardMode === "pcr"
                  ? "Linear PCR"
                  : sdmStrategy === "q5_back_to_back"
                    ? "Q5 KLD"
                    : "QuikChange"}
              </div>
            </div>
          </div>
        )}

        {/* Primer Pair Table */}
        {activeResult && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
                {wizardMode === "pcr" ? "PCR Primer Pair" : "Mutagenic Primer Pair"} (
                {activeResult.primers.length})
              </h3>
              <button
                type="button"
                onClick={() => setShowProtocol((prev) => !prev)}
                className={`inline-flex items-center gap-1 text-xs font-medium cursor-pointer ${
                  t.isDark
                    ? "text-indigo-300 hover:text-indigo-200"
                    : "text-indigo-700 hover:text-indigo-800"
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                {showProtocol
                  ? "Hide Bench Protocol"
                  : wizardMode === "sdm"
                    ? "Preview KLD / SDM Protocol"
                    : "Preview PCR Protocol"}
              </button>
            </div>
            <PrimerTable
              primers={activeResult.primers}
              polymerase={polymerase}
              theme={theme}
            />
          </div>
        )}

        {/* Expandable Inline Bench / KLD Protocol Preview */}
        {activeResult && showProtocol && (
          <div className={`rounded-xl border ${t.surface} p-4 space-y-2`}>
            <h4 className={`text-xs font-semibold uppercase tracking-wider ${t.textSecondary}`}>
              {wizardMode === "sdm" ? "KLD / Mutagenesis Bench Protocol" : "PCR Thermocycling Protocol"}
            </h4>
            <pre
              className={`rounded-lg border p-3 text-[11px] font-mono whitespace-pre-wrap overflow-x-auto max-h-60 overflow-y-auto ${t.surfaceSubtle} ${t.textSecondary}`}
            >
              {activeResult.protocolMarkdown}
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
              primerOrders={activeResult?.primerOrders}
              protocolMarkdown={activeResult?.protocolMarkdown}
              baseName={
                (wizardMode === "pcr" ? pcrProductName : sdmProductName) ||
                "PCR_SDM_Product"
              }
              theme={theme}
            />
            <button
              type="button"
              onClick={handleCreate}
              disabled={!activeResult}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {wizardMode === "pcr"
                ? "Create Amplicon Construct"
                : "Create Mutant Construct"}
            </button>
          </>
        }
      />
    </div>
  );
};
