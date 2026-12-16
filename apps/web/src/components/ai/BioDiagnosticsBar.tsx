import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  GitPullRequest,
  Info,
  MapPin,
  Sparkles,
  Wrench,
  X,
} from "lucide-react";
import {
  type BioDiagnostic,
  autoAnnotateConstruct,
  createBioProposal,
  designMutagenesis,
  diagnoseConstruct,
  domesticateSequence,
  optimizeCodons,
  replaceRange,
  reverseComplement,
} from "@pstash/bio-core";
import { useWorkbenchStore } from "../../store/workbench-store";

export const BioDiagnosticsBar: React.FC = () => {
  const constructs = useWorkbenchStore((s) => s.constructs);
  const activeConstructId = useWorkbenchStore((s) => s.activeConstructId);
  const verificationReports = useWorkbenchStore((s) => s.verificationReports);
  const bioProposals = useWorkbenchStore((s) => s.bioProposals);
  const canvasCallouts = useWorkbenchStore((s) => s.canvasCallouts);
  const theme = useWorkbenchStore((s) => s.theme);

  const selectRange = useWorkbenchStore((s) => s.selectRange);
  const selectConstruct = useWorkbenchStore((s) => s.selectConstruct);
  const proposeBioEdit = useWorkbenchStore((s) => s.proposeBioEdit);
  const setActiveProposalId = useWorkbenchStore((s) => s.setActiveProposalId);
  const dismissCanvasCallout = useWorkbenchStore((s) => s.dismissCanvasCallout);
  const addToast = useWorkbenchStore((s) => s.addToast);

  const [expanded, setExpanded] = useState(false);

  const isDark = theme === "dark";
  const activeConstruct = useMemo(
    () => constructs.find((c) => c.id === activeConstructId) ?? null,
    [constructs, activeConstructId],
  );

  const diagSummary = useMemo(() => {
    if (!activeConstruct) return null;
    return diagnoseConstruct(activeConstruct, {
      verificationReport: verificationReports[activeConstruct.id] ?? null,
      vaultConstructs: constructs,
    });
  }, [activeConstruct, verificationReports, constructs]);

  const activeCallouts = useMemo(
    () => canvasCallouts.filter((c) => c.constructId === activeConstructId),
    [canvasCallouts, activeConstructId],
  );

  const runQuickFix = (diag: BioDiagnostic) => {
    if (!activeConstruct || !diag.quickFix) return;
    const fix = diag.quickFix;

    try {
      if (fix.kind === "focus_range") {
        selectRange(fix.start, fix.end, false, true);
        return;
      }
      if (fix.kind === "open_construct") {
        selectConstruct(fix.constructId);
        return;
      }
      if (fix.kind === "domesticate_silent") {
        const dom = domesticateSequence(activeConstruct, { enzyme: fix.enzyme, organism: "ecoli" });
        const proposal = createBioProposal({
          title: `Domesticate ${fix.enzyme} silently (${dom.mutations.length} nt)`,
          rationale: `Eliminated internal ${fix.enzyme} recognition site(s) in ${activeConstruct.name} while preserving 100% protein sequence identity.`,
          source: "quick_fix",
          beforeConstruct: activeConstruct,
          afterConstruct: dom.domesticatedConstruct,
          invariants: {
            preserveProteinIdentity: true,
            noNewFrameshiftsOrStops: true,
            forbiddenEnzymes: [fix.enzyme],
          },
        });
        proposeBioEdit(proposal, true);
        return;
      }
      if (fix.kind === "auto_annotate") {
        const res = autoAnnotateConstruct(activeConstruct);
        const proposal = createBioProposal({
          title: `Auto-annotate (+${res.newFeatures.length} features)`,
          rationale: `Mapped standard DNA + 6-frame protein features onto ${activeConstruct.name}.`,
          source: "quick_fix",
          beforeConstruct: activeConstruct,
          afterConstruct: res.construct,
          invariants: { preserveProteinIdentity: true, noNewFrameshiftsOrStops: false },
        });
        proposeBioEdit(proposal, true);
        return;
      }
      if (fix.kind === "codon_optimize") {
        const feat = activeConstruct.features.find((f) => f.id === fix.featureId);
        if (!feat || feat.segments.length === 0) return;
        const seg = feat.segments[0];
        const raw = activeConstruct.sequence.slice(seg.start, seg.end);
        const coding = feat.strand === -1 ? reverseComplement(raw) : raw;
        const opt = optimizeCodons(coding, {
          organism: fix.organism,
          avoidEnzymes: ["BsaI", "BsmBI"],
        });
        const repl = feat.strand === -1 ? reverseComplement(opt.optimizedSequence) : opt.optimizedSequence;
        const updated = replaceRange(activeConstruct, seg.start, seg.end, repl);
        const proposal = createBioProposal({
          title: `Codon-optimize ${feat.name} (${fix.organism})`,
          rationale: `Balanced GC window (${opt.originalGcPercent.toFixed(1)}% → ${opt.optimizedGcPercent.toFixed(1)}%) and CAI (${opt.originalCai.toFixed(2)} → ${opt.optimizedCai.toFixed(2)}) with 100% protein identity.`,
          source: "quick_fix",
          beforeConstruct: activeConstruct,
          afterConstruct: updated,
          invariants: { preserveProteinIdentity: true, noNewFrameshiftsOrStops: true },
        });
        proposeBioEdit(proposal, true);
        return;
      }
      if (fix.kind === "revert_variant_sdm") {
        const sdm = designMutagenesis({
          template: activeConstruct,
          mode: "substitution",
          position: fix.position,
          length: fix.refBase.length,
          newSequence: fix.refBase,
          strategy: "q5_back_to_back",
        });
        const proposal = createBioProposal({
          title: `Revert ${fix.aaNotation ?? `bp ${fix.position + 1}`} (Q5 SDM)`,
          rationale: `Designed NEB Q5 back-to-back reversion primers for sequencing discrepancy at bp ${fix.position + 1}.`,
          source: "quick_fix",
          beforeConstruct: activeConstruct,
          afterConstruct: sdm.construct,
          primerOrders: sdm.primerOrders,
          protocolMarkdown: sdm.protocolMarkdown,
        });
        proposeBioEdit(proposal, true);
      }
    } catch (err) {
      addToast({
        kind: "error",
        title: "Quick fix failed",
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const hasContent =
    (diagSummary && diagSummary.total > 0) ||
    bioProposals.length > 0 ||
    activeCallouts.length > 0;

  if (!hasContent) return null;

  return (
    <div
      className={`shrink-0 border-b text-xs transition-colors ${
        isDark
          ? "bg-[#0F131B] border-slate-800/90 text-slate-200"
          : "bg-slate-50/90 border-slate-200 text-slate-800"
      }`}
    >
      <div className="px-3 py-1 flex items-center justify-between gap-2 min-h-[28px]">
        <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
          {diagSummary && diagSummary.total > 0 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
                diagSummary.errors > 0
                  ? isDark
                    ? "bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                    : "bg-rose-100 text-rose-800 hover:bg-rose-200"
                  : diagSummary.warnings > 0
                    ? isDark
                      ? "bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                      : "bg-amber-100 text-amber-800 hover:bg-amber-200"
                    : isDark
                      ? "bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"
                      : "bg-sky-100 text-sky-800 hover:bg-sky-200"
              }`}
            >
              {diagSummary.errors > 0 ? (
                <AlertCircle className="w-3.5 h-3.5" />
              ) : diagSummary.warnings > 0 ? (
                <AlertTriangle className="w-3.5 h-3.5" />
              ) : (
                <Info className="w-3.5 h-3.5" />
              )}
              <span>
                Bio-Linter: {diagSummary.errors > 0 ? `${diagSummary.errors} err` : ""}
                {diagSummary.errors > 0 && diagSummary.warnings > 0 ? " · " : ""}
                {diagSummary.warnings > 0 ? `${diagSummary.warnings} warn` : ""}
                {diagSummary.errors === 0 && diagSummary.warnings === 0
                  ? `${diagSummary.infos} tip`
                  : ""}
              </span>
              {expanded ? (
                <ChevronUp className="w-3 h-3 opacity-75" />
              ) : (
                <ChevronDown className="w-3 h-3 opacity-75" />
              )}
            </button>
          )}

          {/* First diagnostic inline quick fix preview when collapsed */}
          {!expanded && diagSummary && diagSummary.diagnostics[0] && (
            <div className="hidden md:flex items-center gap-2 min-w-0 truncate">
              <span className={isDark ? "text-slate-400 truncate" : "text-slate-600 truncate"}>
                {diagSummary.diagnostics[0].title}
              </span>
              {diagSummary.diagnostics[0].quickFix && (
                <button
                  type="button"
                  onClick={() => runQuickFix(diagSummary.diagnostics[0])}
                  className={`shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-medium cursor-pointer ${
                    isDark
                      ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25"
                      : "border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                  }`}
                >
                  <Wrench className="w-3 h-3" />
                  {diagSummary.diagnostics[0].quickFix.label}
                </button>
              )}
            </div>
          )}

          {/* Active Agent Callout Pins */}
          {activeCallouts.map((pin) => (
            <div
              key={pin.id}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] ${
                isDark
                  ? "border-violet-500/40 bg-violet-500/15 text-violet-200"
                  : "border-violet-300 bg-violet-50 text-violet-800"
              }`}
            >
              <button
                type="button"
                onClick={() => selectRange(pin.start, pin.end, false, true)}
                className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                title={pin.note ?? `Jump to bp ${pin.start + 1}–${pin.end}`}
              >
                <MapPin className="w-3 h-3" />
                <span className="font-medium">{pin.label}</span>
                <span className="opacity-70 font-mono">
                  {pin.start + 1}–{pin.end}
                </span>
              </button>
              <button
                type="button"
                aria-label="Dismiss callout"
                onClick={() => dismissCanvasCallout(pin.id)}
                className="ml-0.5 p-0.5 rounded hover:bg-black/15 cursor-pointer"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </div>
          ))}
        </div>

        {/* Pending Bio-Diff Proposals Pill */}
        {bioProposals.length > 0 && (
          <button
            type="button"
            onClick={() => setActiveProposalId(bioProposals[0].id)}
            className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold shadow-sm cursor-pointer"
          >
            <GitPullRequest className="w-3.5 h-3.5" />
            <span>
              Review {bioProposals.length} Bio-Diff{bioProposals.length > 1 ? "s" : ""}
            </span>
          </button>
        )}
      </div>

      {/* Expanded Biological Linter List */}
      {expanded && diagSummary && diagSummary.diagnostics.length > 0 && (
        <div
          className={`px-3 py-2 border-t space-y-1.5 max-h-48 overflow-y-auto ${
            isDark ? "border-slate-800 bg-[#0B0E14]" : "border-slate-200 bg-white"
          }`}
        >
          {diagSummary.diagnostics.map((d) => (
            <div
              key={d.id}
              className={`flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-md border ${
                isDark
                  ? "border-slate-800/80 bg-slate-900/50"
                  : "border-slate-200 bg-slate-50/70"
              }`}
            >
              <div className="flex items-start gap-2 min-w-0">
                {d.severity === "error" ? (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-500 mt-0.5 shrink-0" />
                ) : d.severity === "warning" ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500 mt-0.5 shrink-0" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5 text-sky-500 mt-0.5 shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="font-medium leading-tight">{d.title}</div>
                  <div
                    className={`text-[11px] leading-snug ${
                      isDark ? "text-slate-400" : "text-slate-600"
                    }`}
                  >
                    {d.message}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {d.range && (
                  <button
                    type="button"
                    onClick={() => selectRange(d.range!.start, d.range!.end, false, true)}
                    className={`px-2 py-1 rounded border text-[11px] font-mono cursor-pointer ${
                      isDark
                        ? "border-slate-700 hover:bg-slate-800 text-slate-300"
                        : "border-slate-300 hover:bg-slate-100 text-slate-700"
                    }`}
                  >
                    {d.range.start + 1}..{d.range.end}
                  </button>
                )}
                {d.quickFix && (
                  <button
                    type="button"
                    onClick={() => runQuickFix(d)}
                    className="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Wrench className="w-3 h-3" />
                    {d.quickFix.label}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
