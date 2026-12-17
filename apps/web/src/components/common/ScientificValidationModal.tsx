import React, { useId, useRef, useState } from "react";
import {
  CheckCircle2,
  Database,
  FileCheck2,
  FlaskConical,
  HardDrive,
  Play,
  RotateCcw,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";
import {
  runScientificSelfTest,
  type ScientificSelfTestReport,
} from "@pstash/bio-core";
import { useModalFocusTrap } from "./useModalFocusTrap";

export interface ScientificValidationModalProps {
  isOpen: boolean;
  isDark?: boolean;
  onClose: () => void;
}

export const ScientificValidationModal: React.FC<
  ScientificValidationModalProps
> = ({ isOpen, isDark = true, onClose }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const runButtonRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [report, setReport] = useState<ScientificSelfTestReport | null>(null);

  useModalFocusTrap(isOpen, containerRef, onClose, {
    initialFocusRef: runButtonRef,
  });

  if (!isOpen) return null;

  const handleRunSelfTest = () => {
    const result = runScientificSelfTest();
    setReport(result);
  };

  const evidenceCards = [
    {
      icon: <FlaskConical className="w-4 h-4" />,
      title: "Biopython 1.85 Differential Oracle",
      badge: "0 divergences",
      accent: isDark
        ? "bg-emerald-500/15 text-emerald-300 border-emerald-400/25"
        : "bg-emerald-50 text-emerald-800 border-emerald-200",
      points: [
        "20,250 IUPAC codon translation checks (3,375 codons × 6 NCBI genetic tables)",
        "541 REBASE restriction enzymes audited against Bio.Restriction",
        "1,500 seeded cloning, digest, codec & verification cases vs Biopython",
      ],
    },
    {
      icon: <FileCheck2 className="w-4 h-4" />,
      title: "Open Vendor Corpus & CI Suite",
      badge: "600+ tests",
      accent: isDark
        ? "bg-indigo-500/15 text-indigo-300 border-indigo-400/25"
        : "bg-indigo-50 text-indigo-800 border-indigo-200",
      points: [
        "19 open-licensed Biopython vendor test fixtures (.dna, .gb, .embl, .xdna, .ab1, .gff, .fastq)",
        "Full binary trace decoding for .ab1 ABIF, Staden .scf v2/v3 & .ztr v1.2",
        "Deterministic property fuzzing across circular coordinates & codecs",
      ],
    },
    {
      icon: <HardDrive className="w-4 h-4" />,
      title: "Plain-File Local-First Guarantee",
      badge: "Zero lock-in",
      accent: isDark
        ? "bg-cyan-500/15 text-cyan-300 border-cyan-400/25"
        : "bg-cyan-50 text-cyan-800 border-cyan-200",
      points: [
        "Standard plain files on your disk: .dna, .gb, .md, .pstash.json",
        "Native Git binary .dna diff driver (pstash git-init) — no SaaS vault trap",
        "100% offline engine execution with zero network calls required",
      ],
    },
  ];

  return (
    <div
      className="fixed inset-0 z-[72] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs cg-backdrop-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`w-full max-w-3xl max-h-[88vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden cg-modal-in ${
          isDark
            ? "bg-[#12151E] border-white/[0.14] text-slate-100"
            : "bg-white border-slate-200 text-slate-900"
        }`}
      >
        {/* Header */}
        <div
          className={`px-5 py-3.5 border-b flex items-center justify-between shrink-0 ${
            isDark ? "border-white/[0.08]" : "border-slate-200"
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                isDark
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "bg-emerald-100 text-emerald-700"
              }`}
            >
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 id={titleId} className="text-sm font-semibold truncate">
                Scientific Validation &amp; Live Self-Test
              </h2>
              <p
                className={`text-[11px] truncate ${
                  isDark ? "text-slate-400" : "text-slate-600"
                }`}
              >
                Independent Biopython 1.85 differential verification &amp; 12 in-app algorithmic invariants
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Scientific Validation dialog"
            className={`p-1.5 rounded-lg cursor-pointer ${
              isDark
                ? "text-slate-400 hover:text-slate-100 hover:bg-white/10"
                : "text-slate-500 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Verification Evidence Grid */}
          <section aria-label="Scientific Verification Evidence" className="space-y-2.5">
            <div className="flex items-center gap-2">
              <Database
                className={`w-3.5 h-3.5 ${
                  isDark ? "text-cyan-300" : "text-indigo-700"
                }`}
              />
              <h3
                className={`text-[11px] font-semibold uppercase tracking-wider ${
                  isDark ? "text-cyan-300" : "text-indigo-700"
                }`}
              >
                Scientific Verification Evidence
              </h3>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {evidenceCards.map((card) => (
                <div
                  key={card.title}
                  className={`rounded-xl border p-3.5 flex flex-col gap-2 ${
                    isDark
                      ? "bg-[#0B0D12]/80 border-white/[0.08]"
                      : "bg-slate-50 border-slate-200"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={
                          isDark ? "text-slate-300 shrink-0" : "text-slate-700 shrink-0"
                        }
                      >
                        {card.icon}
                      </span>
                      <h4 className="text-xs font-semibold leading-snug">
                        {card.title}
                      </h4>
                    </div>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold shrink-0 ${card.accent}`}
                    >
                      {card.badge}
                    </span>
                  </div>
                  <ul
                    className={`space-y-1 text-[11px] leading-relaxed ${
                      isDark ? "text-slate-300" : "text-slate-700"
                    }`}
                  >
                    {card.points.map((pt) => (
                      <li key={pt} className="flex items-start gap-1.5">
                        <span
                          aria-hidden="true"
                          className={`mt-1.5 w-1 h-1 rounded-full shrink-0 ${
                            isDark ? "bg-slate-500" : "bg-slate-400"
                          }`}
                        />
                        <span>{pt}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>

          {/* Interactive Self-Test Runner */}
          <section
            aria-label="Interactive Self-Test Runner"
            className={`rounded-xl border overflow-hidden ${
              isDark
                ? "bg-[#0B0D12] border-white/[0.09]"
                : "bg-slate-50 border-slate-200"
            }`}
          >
            <div
              className={`px-4 py-3 border-b flex flex-wrap items-center justify-between gap-3 ${
                isDark
                  ? "bg-[#0E1118] border-white/[0.08]"
                  : "bg-white border-slate-200"
              }`}
            >
              <div className="space-y-0.5">
                <h3 className="text-xs font-semibold">
                  In-App Deterministic Engine Self-Test (12 Checks)
                </h3>
                <p
                  className={`text-[11px] ${
                    isDark ? "text-slate-400" : "text-slate-600"
                  }`}
                >
                  Executes live in your browser/Desktop runtime with zero network I/O
                </p>
              </div>

              <button
                ref={runButtonRef}
                type="button"
                onClick={handleRunSelfTest}
                className="h-8 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
              >
                {report ? (
                  <RotateCcw className="w-3.5 h-3.5" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                Run Built-In Self-Test Now
              </button>
            </div>

            {!report ? (
              <div
                className={`px-4 py-6 text-center space-y-1.5 ${
                  isDark ? "text-slate-400" : "text-slate-600"
                }`}
              >
                <p className="text-xs font-medium">
                  Ready to verify genetic codes, circular digests, Golden Gate domestication,
                  CRISPR/Cas12a/Cas13 scoring, Sanger contig closure, whole-plasmid deletion
                  detection, and SnapGene/GenBank codecs.
                </p>
                <p className="text-[11px] opacity-85">
                  Click <strong>Run Built-In Self-Test Now</strong> to inspect live expected vs.
                  actual outputs and sub-millisecond per-check timings.
                </p>
              </div>
            ) : (
              <div className="p-4 space-y-3">
                {/* Summary Banner */}
                <div
                  role="status"
                  className={`rounded-lg border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 ${
                    report.passed
                      ? isDark
                        ? "bg-emerald-500/12 border-emerald-400/30 text-emerald-200"
                        : "bg-emerald-50 border-emerald-300 text-emerald-900"
                      : isDark
                        ? "bg-rose-500/12 border-rose-400/30 text-rose-200"
                        : "bg-rose-50 border-rose-300 text-rose-900"
                  }`}
                >
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    {report.passed ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="w-4 h-4 shrink-0 text-rose-400" />
                    )}
                    <span>
                      {report.passed
                        ? `All ${report.passedChecks}/${report.totalChecks} scientific checks passed`
                        : `${report.passedChecks}/${report.totalChecks} checks passed (${report.totalChecks - report.passedChecks} failed)`}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] tabular-nums opacity-90">
                    Total runtime: {report.durationMs.toFixed(2)} ms
                  </span>
                </div>

                {/* Per-Check Results */}
                <ul className="space-y-2">
                  {report.checks.map((chk, idx) => (
                    <li
                      key={chk.id}
                      className={`rounded-lg border p-3 space-y-1.5 ${
                        isDark
                          ? "bg-[#12151E] border-white/[0.08]"
                          : "bg-white border-slate-200"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {chk.passed ? (
                            <CheckCircle2
                              className={`w-4 h-4 shrink-0 ${
                                isDark ? "text-emerald-400" : "text-emerald-600"
                              }`}
                            />
                          ) : (
                            <XCircle
                              className={`w-4 h-4 shrink-0 ${
                                isDark ? "text-rose-400" : "text-rose-600"
                              }`}
                            />
                          )}
                          <span className="text-xs font-semibold truncate">
                            {idx + 1}. {chk.title}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${
                              isDark
                                ? "bg-white/[0.06] text-slate-300"
                                : "bg-slate-100 text-slate-700"
                            }`}
                          >
                            {chk.category}
                          </span>
                        </div>
                        <span
                          className={`font-mono text-[11px] tabular-nums shrink-0 ${
                            isDark ? "text-slate-400" : "text-slate-500"
                          }`}
                        >
                          {chk.durationMs.toFixed(2)} ms
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pl-6 text-[11px] font-mono">
                        <div
                          className={`rounded px-2 py-1 border ${
                            isDark
                              ? "bg-[#0B0D12] border-white/[0.06] text-slate-300"
                              : "bg-slate-50 border-slate-200 text-slate-700"
                          }`}
                        >
                          <span
                            className={`font-sans font-semibold mr-1.5 ${
                              isDark ? "text-slate-400" : "text-slate-500"
                            }`}
                          >
                            Expected:
                          </span>
                          <span className="break-all">{chk.expected}</span>
                        </div>
                        <div
                          className={`rounded px-2 py-1 border ${
                            chk.passed
                              ? isDark
                                ? "bg-emerald-500/8 border-emerald-400/20 text-emerald-200"
                                : "bg-emerald-50/70 border-emerald-200 text-emerald-900"
                              : isDark
                                ? "bg-rose-500/10 border-rose-400/25 text-rose-200"
                                : "bg-rose-50 border-rose-200 text-rose-900"
                          }`}
                        >
                          <span
                            className={`font-sans font-semibold mr-1.5 ${
                              chk.passed
                                ? isDark
                                  ? "text-emerald-300"
                                  : "text-emerald-700"
                                : isDark
                                  ? "text-rose-300"
                                  : "text-rose-700"
                            }`}
                          >
                            Actual:
                          </span>
                          <span className="break-all">{chk.actual}</span>
                        </div>
                      </div>

                      {chk.error && (
                        <p
                          className={`pl-6 text-[11px] font-mono ${
                            isDark ? "text-rose-300" : "text-rose-700"
                          }`}
                        >
                          {chk.error}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div
          className={`px-5 py-3 border-t flex items-center justify-between gap-2 shrink-0 ${
            isDark
              ? "bg-[#0E1118] border-white/[0.08]"
              : "bg-slate-50 border-slate-200"
          }`}
        >
          <span
            className={`text-[11px] ${
              isDark ? "text-slate-400" : "text-slate-600"
            }`}
          >
            Engine: <code className="font-mono">@pstash/bio-core</code> · Pure TypeScript,
            deterministic &amp; offline
          </span>
          <button
            type="button"
            onClick={onClose}
            className={`h-8 px-3.5 rounded-lg border text-xs font-medium cursor-pointer ${
              isDark
                ? "border-white/15 bg-white/[0.05] text-slate-200 hover:bg-white/10"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
            }`}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
