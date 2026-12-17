import React, { useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  FileSpreadsheet,
  FileText,
  GitBranch,
  GitPullRequest,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  NotionClient,
  buildCloningPlanNotionPayload,
  buildGoogleDocHtml,
  buildOligoSheetRows,
  rowsToGoogleSheetsTsv,
} from "@pstash/bio-core";
import {
  createGoogleWorkspaceClient,
  createIntegrationTransport,
  loadGoogleOAuthSession,
} from "../../lib/ai-client";
import { useWorkbenchStore } from "../../store/workbench-store";
import { useModalFocusTrap } from "../common";

export const BioProposalDrawer: React.FC = () => {
  const bioProposals = useWorkbenchStore((s) => s.bioProposals);
  const activeProposalId = useWorkbenchStore((s) => s.activeProposalId);
  const theme = useWorkbenchStore((s) => s.theme);
  const notionConfig = useWorkbenchStore((s) => s.notionConfig);
  const googleConfig = useWorkbenchStore((s) => s.googleConfig);
  const setGoogleConfig = useWorkbenchStore((s) => s.setGoogleConfig);

  const setActiveProposalId = useWorkbenchStore((s) => s.setActiveProposalId);
  const acceptBioProposal = useWorkbenchStore((s) => s.acceptBioProposal);
  const forkBioProposal = useWorkbenchStore((s) => s.forkBioProposal);
  const rejectBioProposal = useWorkbenchStore((s) => s.rejectBioProposal);
  const selectRange = useWorkbenchStore((s) => s.selectRange);
  const copyToClipboard = useWorkbenchStore((s) => s.copyToClipboard);
  const addToast = useWorkbenchStore((s) => s.addToast);

  const [exporting, setExporting] = useState<"notion" | "gdoc" | null>(null);

  const proposal = bioProposals.find((p) => p.id === activeProposalId) ?? null;
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(Boolean(proposal), dialogRef, () => setActiveProposalId(null));

  if (!proposal) return null;

  const isDark = theme === "dark";
  const { verification } = proposal;
  const diff = verification.diff;

  const handlePushToNotion = async () => {
    if (!notionConfig.token || !notionConfig.defaultParentId) {
      const md = [
        `# ${proposal.title}`,
        `> Bio-Compiler: ${verification.verdict.toUpperCase()} (${verification.summaryBadges.join(" · ")})`,
        "",
        proposal.rationale,
        proposal.protocolMarkdown ?? "",
      ].join("\n\n");
      await copyToClipboard(md, "Notion Markdown (configure token in Settings for direct sync)");
      return;
    }
    setExporting("notion");
    try {
      const client = new NotionClient(notionConfig.token, createIntegrationTransport());
      const parent =
        notionConfig.defaultParentType === "database"
          ? { database_id: notionConfig.defaultParentId }
          : { page_id: notionConfig.defaultParentId };
      const res = await client.pushPage(buildCloningPlanNotionPayload(proposal, parent));
      addToast({
        kind: "success",
        title: "Pushed Cloning Plan to Notion",
        description: `${res.title} (${res.blockCount} blocks)`,
      });
    } catch (err) {
      addToast({
        kind: "error",
        title: "Notion sync failed",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExporting(null);
    }
  };

  const handlePushToGoogleDoc = async () => {
    const html = buildGoogleDocHtml({
      title: proposal.title,
      construct: proposal.afterConstruct,
      proposal,
      markdownBody: proposal.protocolMarkdown,
    });
    if (!googleConfig.accessToken && !loadGoogleOAuthSession().refreshToken) {
      await copyToClipboard(
        proposal.protocolMarkdown ?? proposal.rationale,
        "Protocol text (add Google token in Settings for direct Google Docs sync)",
      );
      return;
    }
    setExporting("gdoc");
    try {
      const client = createGoogleWorkspaceClient(googleConfig.accessToken, {
        onTokenRefreshed: (accessToken, expiresAt) =>
          setGoogleConfig({
            accessToken,
            ...(expiresAt !== undefined ? { expiresAt } : {}),
          }),
      });
      const doc = await client.createGoogleDoc({
        title: proposal.title,
        html,
        folderId: googleConfig.defaultDriveFolderId || undefined,
      });
      addToast({
        kind: "success",
        title: "Created Google Doc",
        description: doc.url,
      });
    } catch (err) {
      addToast({
        kind: "error",
        title: "Google Docs export failed",
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExporting(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Bio-Diff Proposal Review"
    >
      <div
        ref={dialogRef}
        className={`w-full max-w-3xl max-h-[86vh] rounded-xl border shadow-2xl flex flex-col overflow-hidden ${
          isDark
            ? "bg-[#11151E] border-slate-700/80 text-slate-100"
            : "bg-white border-slate-200 text-slate-900"
        }`}
      >
        {/* Header */}
        <div
          className={`px-4 py-3 border-b flex items-center justify-between gap-3 ${
            isDark ? "border-slate-800 bg-[#0D1118]" : "border-slate-200 bg-slate-50"
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <GitPullRequest className="w-4 h-4 text-emerald-500 shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold text-sm truncate">{proposal.title}</div>
              <div className={`text-[11px] truncate ${isDark ? "text-slate-400" : "text-slate-600"}`}>
                Source: {proposal.source.toUpperCase()} · {proposal.afterConstruct.name} (
                {proposal.afterConstruct.sequence.length.toLocaleString()} bp{" "}
                {proposal.afterConstruct.topology})
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                verification.verdict === "verified"
                  ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                  : verification.verdict === "warning"
                    ? "bg-amber-500/15 text-amber-400 border border-amber-500/30"
                    : "bg-rose-500/15 text-rose-400 border border-rose-500/30"
              }`}
            >
              {verification.verdict === "verified" ? (
                <ShieldCheck className="w-3.5 h-3.5" />
              ) : verification.verdict === "warning" ? (
                <AlertTriangle className="w-3.5 h-3.5" />
              ) : (
                <ShieldAlert className="w-3.5 h-3.5" />
              )}
              Bio-Compiler: {verification.verdict.toUpperCase()}
            </span>
            <button
              type="button"
              onClick={() => setActiveProposalId(null)}
              className="p-1.5 rounded-md hover:bg-slate-500/20 cursor-pointer"
              aria-label="Close Bio-Diff Review"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {/* Rationale + Badges */}
          <div
            className={`p-3 rounded-lg border ${
              isDark ? "border-slate-800 bg-slate-900/50" : "border-slate-200 bg-slate-50"
            }`}
          >
            <p className="leading-relaxed">{proposal.rationale}</p>
            {verification.summaryBadges.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {verification.summaryBadges.map((b) => (
                  <span
                    key={b}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                      isDark
                        ? "bg-indigo-500/15 text-indigo-200 border border-indigo-500/30"
                        : "bg-indigo-50 text-indigo-700 border border-indigo-200"
                    }`}
                  >
                    {b}
                  </span>
                ))}
                {proposal.estimatedOligoCostUsd !== undefined && (
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                      isDark
                        ? "bg-emerald-500/15 text-emerald-200 border border-emerald-500/30"
                        : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                    }`}
                  >
                    Est. Oligos: ~${proposal.estimatedOligoCostUsd.toFixed(2)}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Bio-Compiler Invariant Checks */}
          <div>
            <h3 className="font-semibold text-[11px] uppercase tracking-wider opacity-70 mb-1.5">
              Bio-Compiler Deterministic Checks
            </h3>
            <div className="space-y-1">
              {verification.checks.map((c) => (
                <div
                  key={c.id}
                  className={`flex items-start gap-2 px-2.5 py-1.5 rounded border ${
                    c.passed
                      ? isDark
                        ? "border-emerald-500/20 bg-emerald-500/5"
                        : "border-emerald-200 bg-emerald-50/50"
                      : isDark
                        ? "border-rose-500/35 bg-rose-500/10"
                        : "border-rose-300 bg-rose-50"
                  }`}
                >
                  {c.passed ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 mt-0.5 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-500 mt-0.5 shrink-0" />
                  )}
                  <div>
                    <span className="font-medium">{c.label}: </span>
                    <span className={isDark ? "text-slate-300" : "text-slate-700"}>{c.details}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Multi-Step Cloning DAG Preview */}
          {proposal.planSteps && proposal.planSteps.length > 0 && (
            <div>
              <h3 className="font-semibold text-[11px] uppercase tracking-wider opacity-70 mb-1.5">
                Cloning Execution Plan ({proposal.planSteps.length} Steps)
              </h3>
              <div className="space-y-1.5">
                {proposal.planSteps.map((step, idx) => (
                  <div
                    key={step.id}
                    className={`flex items-start gap-2.5 px-3 py-2 rounded-lg border ${
                      isDark ? "border-slate-800 bg-slate-900/40" : "border-slate-200 bg-white"
                    }`}
                  >
                    <span className="w-5 h-5 rounded-full bg-indigo-600 text-white text-[10px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="font-medium">{step.title}</div>
                      <div className={isDark ? "text-slate-400" : "text-slate-600"}>{step.detail}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Semantic Sequence & AA Diff */}
          {diff && (diff.sequenceDiffs.length > 0 || diff.aminoAcidDiffs.length > 0 || diff.featureDiffs.length > 0) && (
            <div>
              <h3 className="font-semibold text-[11px] uppercase tracking-wider opacity-70 mb-1.5">
                Semantic Biological Diff (Δ{diff.lengthDelta >= 0 ? `+${diff.lengthDelta}` : diff.lengthDelta} bp ·{" "}
                {diff.identityPercent.toFixed(2)}% identity)
              </h3>
              {diff.sequenceDiffs.length > 0 && (
                <div className="space-y-1 mb-2">
                  {diff.sequenceDiffs.slice(0, 12).map((h, i) => (
                    <div
                      key={`${h.posA}-${i}`}
                      className={`flex items-center justify-between gap-2 px-2.5 py-1 rounded font-mono text-[11px] border ${
                        isDark ? "border-slate-800 bg-slate-950" : "border-slate-200 bg-slate-50"
                      }`}
                    >
                      <div className="truncate">
                        <span className="opacity-60 mr-2">bp {h.posA + 1}</span>
                        <span className="text-rose-400 line-through mr-1.5">
                          {h.seqA ? h.seqA.slice(0, 28) : "∅"}
                        </span>
                        <span className="opacity-60 mr-1.5">→</span>
                        <span className="text-emerald-400">
                          {h.seqB ? h.seqB.slice(0, 28) : "∅"}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          selectRange(h.posA, h.posA + Math.max(1, h.seqA.length), false, true);
                          setActiveProposalId(null);
                        }}
                        className="text-[10px] font-sans text-indigo-400 hover:underline shrink-0 cursor-pointer"
                      >
                        Focus
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {diff.aminoAcidDiffs.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {diff.aminoAcidDiffs.slice(0, 16).map((aa, i) => (
                    <span
                      key={`${aa.featureName}-${aa.residueNumber}-${i}`}
                      className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                        aa.kind === "silent"
                          ? isDark
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                            : "border-emerald-300 bg-emerald-50 text-emerald-800"
                          : isDark
                            ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                            : "border-amber-300 bg-amber-50 text-amber-800"
                      }`}
                    >
                      {aa.featureName}: {aa.notation} ({aa.kind})
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Diagnostic Gel Preview */}
          {proposal.diagnosticGel && (
            <div
              className={`p-3 rounded-lg border ${
                isDark ? "border-sky-500/30 bg-sky-500/10" : "border-sky-200 bg-sky-50"
              }`}
            >
              <div className="font-semibold mb-0.5">
                Auto-Selected Diagnostic Digest ({proposal.diagnosticGel.enzymes.join(" + ")})
              </div>
              <div className={isDark ? "text-sky-200" : "text-sky-900"}>
                {proposal.diagnosticGel.note}
              </div>
            </div>
          )}

          {/* Primer Orders */}
          {proposal.primerOrders && proposal.primerOrders.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <h3 className="font-semibold text-[11px] uppercase tracking-wider opacity-70">
                  Generated Primers ({proposal.primerOrders.length})
                </h3>
                <button
                  type="button"
                  onClick={() =>
                    void copyToClipboard(
                      rowsToGoogleSheetsTsv(buildOligoSheetRows(proposal.primerOrders!)),
                      "Primers TSV (paste into Google Sheets / IDT)",
                    )
                  }
                  className="inline-flex items-center gap-1 text-[11px] text-indigo-400 hover:underline cursor-pointer"
                >
                  <FileSpreadsheet className="w-3 h-3" />
                  Copy for Google Sheets / IDT
                </button>
              </div>
              <div className="space-y-1">
                {proposal.primerOrders.map((p) => (
                  <div
                    key={p.name}
                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border font-mono text-[11px] ${
                      isDark ? "border-slate-800 bg-slate-950" : "border-slate-200 bg-slate-50"
                    }`}
                  >
                    <span className="font-sans font-medium shrink-0">{p.name}</span>
                    <span className="truncate opacity-80">{p.sequence}</span>
                    <button
                      type="button"
                      onClick={() => void copyToClipboard(p.sequence, p.name)}
                      className="p-1 rounded hover:bg-slate-500/20 shrink-0 cursor-pointer"
                      aria-label={`Copy ${p.name}`}
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div
          className={`px-4 py-3 border-t flex flex-wrap items-center justify-between gap-2 ${
            isDark ? "border-slate-800 bg-[#0D1118]" : "border-slate-200 bg-slate-50"
          }`}
        >
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handlePushToNotion()}
              className={`h-8 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                isDark
                  ? "border-slate-700 hover:bg-slate-800 text-slate-200"
                  : "border-slate-300 hover:bg-slate-100 text-slate-800"
              }`}
            >
              {exporting === "notion" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <BookOpen className="w-3.5 h-3.5" />
              )}
              Send to Notion
            </button>
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handlePushToGoogleDoc()}
              className={`h-8 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                isDark
                  ? "border-slate-700 hover:bg-slate-800 text-slate-200"
                  : "border-slate-300 hover:bg-slate-100 text-slate-800"
              }`}
            >
              {exporting === "gdoc" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileText className="w-3.5 h-3.5" />
              )}
              Google Doc
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => rejectBioProposal(proposal.id)}
              className={`h-8 px-3 rounded-md border text-xs font-medium cursor-pointer ${
                isDark
                  ? "border-slate-700 hover:bg-rose-500/15 hover:text-rose-300"
                  : "border-slate-300 hover:bg-rose-50 hover:text-rose-700"
              }`}
            >
              Reject
            </button>
            <button
              type="button"
              onClick={() => forkBioProposal(proposal.id)}
              className={`h-8 px-3 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                isDark
                  ? "border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-100"
                  : "border-slate-300 bg-white hover:bg-slate-100 text-slate-800"
              }`}
            >
              <GitBranch className="w-3.5 h-3.5" />
              Fork as New
            </button>
            <button
              type="button"
              onClick={() => acceptBioProposal(proposal.id)}
              className="h-8 px-3.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
            >
              <Check className="w-3.5 h-3.5" />
              {proposal.beforeConstruct ? "Accept & Apply" : "Add to Vault"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
