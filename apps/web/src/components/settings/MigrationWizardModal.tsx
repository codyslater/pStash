import React, { useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Copy,
  FileUp,
  FolderSearch,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import {
  KnownAppPaths,
  type MigrationBundle,
  type MigrationConflictStrategy,
  type MigrationFileEntry,
  type MigrationMergeResult,
  type MigrationSource,
  migrateFromFiles,
} from "@crackgene/bio-core";
import { REBASE_ENZYMES } from "@crackgene/bio-data";
import { useWorkbenchStore } from "../../store/workbench-store";

const SOURCES: Array<{
  id: MigrationSource;
  name: string;
  tagline: string;
  formats: string;
}> = [
  {
    id: "auto",
    name: "Auto-Detect",
    tagline: "Sniffs binary magic bytes, headers & ZIP layout",
    formats: ".dna, .ftrs, .zip, .ape, .gb, .geneious",
  },
  {
    id: "snapgene",
    name: "SnapGene",
    tagline: "Plasmids, customCommonFeatures.ftrs, SnapGene.ini",
    formats: ".dna, .rna, .prot, .ftrs, .ini",
  },
  {
    id: "benchling",
    name: "Benchling",
    tagline: "ZIP exports, GenBank/FASTA, CSV oligos & HTML ELN notes",
    formats: ".zip, .gb, .csv, .html",
  },
  {
    id: "ape",
    name: "ApE",
    tagline: "ApE sequences, Default_Features.txt & Default_Enzymes.txt",
    formats: ".ape, .gb, .txt",
  },
  {
    id: "geneious",
    name: "Geneious Prime",
    tagline: "Geneious XML archives & workspace exports",
    formats: ".geneious, .zip, .gb, .fasta",
  },
];

const KNOWN_ENZYME_NAMES = REBASE_ENZYMES.map((e) => e.name);

export const MigrationWizardModal: React.FC = () => {
  const isOpen = useWorkbenchStore((s) => s.migrationWizardOpen);
  const setOpen = useWorkbenchStore((s) => s.setMigrationWizardOpen);
  const theme = useWorkbenchStore((s) => s.theme);
  const applyMigrationBundle = useWorkbenchStore((s) => s.applyMigrationBundle);
  const copyToClipboard = useWorkbenchStore((s) => s.copyToClipboard);
  const addToast = useWorkbenchStore((s) => s.addToast);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [source, setSource] = useState<MigrationSource>("auto");
  const [conflictStrategy, setConflictStrategy] =
    useState<MigrationConflictStrategy>("rename");
  const [dragOver, setDragOver] = useState(false);
  const [selectedFileCount, setSelectedFileCount] = useState(0);
  const [bundle, setBundle] = useState<MigrationBundle | null>(null);
  const [commitResult, setCommitResult] = useState<MigrationMergeResult | null>(
    null,
  );
  const [probeMessage, setProbeMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const isDark = theme === "dark";

  const dryRunResult = useMemo(() => {
    if (!bundle) return null;
    return applyMigrationBundle(bundle, conflictStrategy, true);
  }, [bundle, conflictStrategy, applyMigrationBundle]);

  if (!isOpen) return null;

  const isMac =
    typeof navigator !== "undefined" &&
    navigator.platform.toLowerCase().includes("mac");
  const platformKey = isMac ? "darwin" : "win32";

  const osPaths =
    source === "snapgene" || source === "ape" || source === "geneious"
      ? KnownAppPaths[source][platformKey]
      : [
          ...KnownAppPaths.snapgene[platformKey].slice(0, 2),
          ...KnownAppPaths.ape[platformKey].slice(0, 1),
          ...KnownAppPaths.geneious[platformKey].slice(0, 1),
        ];

  const processFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setSelectedFileCount(files.length);

    const entries: MigrationFileEntry[] = await Promise.all(
      files.map(async (f) => ({
        relativePath:
          (f as File & { webkitRelativePath?: string }).webkitRelativePath ||
          f.name,
        bytes: new Uint8Array(await f.arrayBuffer()),
        modifiedAt: new Date(f.lastModified).toISOString(),
      })),
    );

    const parsedBundle = migrateFromFiles(entries, {
      source,
      extractEmbeddedPrimers: true,
      knownEnzymes: KNOWN_ENZYME_NAMES,
    });

    setBundle(parsedBundle);
    setStep(2);
  };

  const handleScanLocalSetup = async () => {
    const isTauri = "__TAURI_INTERNALS__" in window;
    if (isTauri) {
      try {
        const tauri = (
          window as unknown as {
            __TAURI_INTERNALS__?: {
              invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__;
        if (tauri?.invoke) {
          const detected = await tauri.invoke("probe_legacy_apps", {
            source,
          });
          setProbeMessage(
            `Desktop scan completed: ${JSON.stringify(detected).slice(0, 140)}`,
          );
          return;
        }
      } catch {
        // Fall through to helpful guidance
      }
    }
    setProbeMessage(
      `Browser sandbox cannot read OS folders silently. Select files from the paths above using the picker below, or run: crackgene migrate --from ${source === "auto" ? "auto" : source} --scan`,
    );
  };

  const handleCommit = () => {
    if (!bundle) return;
    const res = applyMigrationBundle(bundle, conflictStrategy, false);
    setCommitResult(res);
    setStep(3);
    addToast({
      kind: "success",
      title: `Migration complete (${bundle.source})`,
      description: `Imported ${res.summary.counts.constructs.imported} constructs, ${res.summary.counts.customFeatures.imported} custom features, ${res.summary.counts.oligos.imported} oligos`,
    });
  };

  const handleClose = () => {
    setOpen(false);
    setTimeout(() => {
      setStep(1);
      setBundle(null);
      setCommitResult(null);
      setProbeMessage(null);
    }, 150);
  };

  const cliCmd = `crackgene migrate --from ${bundle?.source ?? source} --conflict ${conflictStrategy} ./exports --sync`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs cg-backdrop-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        className={`w-full max-w-2xl max-h-[86vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden cg-modal-in ${
          isDark
            ? "bg-[#12151E] border-white/[0.12] text-slate-100"
            : "bg-white border-slate-200 text-slate-900"
        }`}
      >
        {/* Header */}
        <div
          className={`px-5 py-3.5 border-b flex items-center justify-between shrink-0 ${
            isDark ? "border-white/[0.08]" : "border-slate-200"
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center">
              <FileUp className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold">
                1-Click Setup &amp; Library Migration Wizard
              </h2>
              <p className="text-[11px] text-slate-400">
                Bring your plasmids, custom features, enzyme sets, oligos &amp; lab notes
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step Indicator */}
        <div
          className={`px-5 py-2 border-b flex items-center gap-2 text-[11px] font-medium shrink-0 ${
            isDark
              ? "bg-[#0E1118] border-white/[0.07]"
              : "bg-slate-50 border-slate-200"
          }`}
        >
          {[
            [1, "1. Source & Files"],
            [2, "2. Dry-Run Preview"],
            [3, "3. Imported"],
          ].map(([n, label]) => (
            <div
              key={n}
              className={`px-2.5 py-1 rounded-full ${
                step === n
                  ? "bg-indigo-500/20 text-indigo-300"
                  : step > (n as number)
                    ? "text-emerald-400"
                    : "text-slate-500"
              }`}
            >
              {label}
            </div>
          ))}
        </div>

        {/* Step Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {step === 1 && (
            <>
              {/* Source Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {SOURCES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSource(s.id)}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                      source === s.id
                        ? "border-indigo-500 bg-indigo-500/15"
                        : isDark
                          ? "border-white/[0.08] bg-[#1A1E2B]/50 hover:border-white/20"
                          : "border-slate-200 bg-slate-50 hover:border-slate-300"
                    }`}
                  >
                    <div className="text-xs font-semibold">{s.name}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5 leading-snug">
                      {s.tagline}
                    </div>
                    <div className="text-[10px] font-mono text-cyan-400/80 mt-1.5 truncate">
                      {s.formats}
                    </div>
                  </button>
                ))}
              </div>

              {/* Verified OS Paths + Local Scan */}
              <div
                className={`p-3.5 rounded-xl border space-y-2 ${
                  isDark
                    ? "bg-[#0B0D12] border-white/[0.08]"
                    : "bg-slate-50 border-slate-200"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-300">
                    Verified {isMac ? "macOS" : "Windows"} Library Paths
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleScanLocalSetup()}
                    className="h-6 px-2.5 rounded-md bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <FolderSearch className="w-3 h-3" />
                    Scan Local {isMac ? "Mac" : "Windows"} Setup
                  </button>
                </div>
                <div className="space-y-1">
                  {osPaths.map((p) => (
                    <div
                      key={p.path}
                      className="flex items-center justify-between gap-2 text-[11px]"
                    >
                      <code className="font-mono text-slate-400 truncate">
                        {p.path}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(p.path, p.description)}
                        className="text-slate-500 hover:text-cyan-400 shrink-0"
                        title="Copy path"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
                {probeMessage && (
                  <div className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-1.5">
                    {probeMessage}
                  </div>
                )}
              </div>

              {/* Drag-and-Drop Picker */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  void processFiles(e.dataTransfer.files);
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`p-7 rounded-2xl border-2 border-dashed text-center cursor-pointer transition-all ${
                  dragOver
                    ? "border-cyan-400 bg-cyan-500/10"
                    : isDark
                      ? "border-white/15 bg-[#1A1E2B]/30 hover:border-indigo-400/60 hover:bg-indigo-500/5"
                      : "border-slate-300 bg-slate-50 hover:border-indigo-400"
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files) void processFiles(e.target.files);
                  }}
                />
                <Upload className="w-7 h-7 mx-auto text-indigo-400 mb-2" />
                <div className="text-xs font-semibold">
                  Drop SnapGene .dna / .ftrs, Benchling .zip, ApE .txt, or Geneious files here
                </div>
                <div className="text-[11px] text-slate-400 mt-1">
                  Or click to select multiple files — 100% local in-memory dry-run preview first
                </div>
              </div>
            </>
          )}

          {step === 2 && bundle && dryRunResult && (
            <>
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-semibold flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-cyan-400" />
                    Detected Source:{" "}
                    <span className="uppercase text-cyan-400 font-mono">
                      {bundle.source}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Analyzed {selectedFileCount} file(s) — dry-run preview (nothing modified yet)
                  </div>
                </div>

                {/* Conflict Strategy */}
                <div className="flex items-center gap-1.5 text-[11px]">
                  <span className="text-slate-400">Conflicts:</span>
                  {(["skip", "rename", "overwrite"] as const).map((strat) => (
                    <button
                      key={strat}
                      type="button"
                      onClick={() => setConflictStrategy(strat)}
                      className={`px-2 py-1 rounded-md font-medium capitalize cursor-pointer ${
                        conflictStrategy === strat
                          ? "bg-indigo-500 text-white"
                          : isDark
                            ? "bg-white/[0.07] text-slate-300 hover:bg-white/10"
                            : "bg-slate-200 text-slate-700"
                      }`}
                    >
                      {strat}
                    </button>
                  ))}
                </div>
              </div>

              {/* Counts Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 cg-mono-num">
                {[
                  ["Constructs", bundle.constructs.length, dryRunResult.summary.counts.constructs],
                  ["Custom Features", bundle.customFeatures.length, dryRunResult.summary.counts.customFeatures],
                  ["Enzyme Sets", bundle.enzymeSets.length, dryRunResult.summary.counts.enzymeSets],
                  ["Oligos / Primers", bundle.oligos.length, dryRunResult.summary.counts.oligos],
                  ["Lab Notes", bundle.labNotes.length, dryRunResult.summary.counts.labNotes],
                  ["Preferences", bundle.preferences ? 1 : 0, null],
                ].map(([label, total, stats]) => (
                  <div
                    key={label as string}
                    className={`p-3 rounded-xl border ${
                      isDark
                        ? "bg-[#1A1E2B]/70 border-white/[0.08]"
                        : "bg-slate-50 border-slate-200"
                    }`}
                  >
                    <div className="text-[11px] font-sans text-slate-400">
                      {label as string}
                    </div>
                    <div className="text-lg font-bold mt-0.5">
                      {total as number}
                    </div>
                    {stats && typeof stats === "object" && (
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        +{stats.imported} new · {stats.skipped} skip ·{" "}
                        {stats.overwritten} overwrite
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Diagnostics */}
              {bundle.diagnostics.length > 0 && (
                <div
                  className={`p-3 rounded-xl border max-h-36 overflow-y-auto space-y-1 text-[11px] ${
                    isDark
                      ? "bg-[#0B0D12] border-white/[0.08]"
                      : "bg-slate-50 border-slate-200"
                  }`}
                >
                  {bundle.diagnostics.slice(0, 12).map((d, idx) => (
                    <div
                      key={`${d.code}-${idx}`}
                      className="flex items-start gap-2"
                    >
                      <AlertTriangle
                        className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                          d.level === "error"
                            ? "text-rose-400"
                            : d.level === "warning"
                              ? "text-amber-400"
                              : "text-cyan-400"
                        }`}
                      />
                      <span className="text-slate-300">
                        <strong className="font-mono">{d.file}:</strong>{" "}
                        {d.message}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {step === 3 && commitResult && (
            <div className="py-4 text-center space-y-4">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center">
                <CheckCircle2 className="w-7 h-7" />
              </div>
              <div>
                <h3 className="text-base font-semibold">
                  Workspace Migration Complete!
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Imported{" "}
                  <strong>{commitResult.summary.counts.constructs.imported}</strong>{" "}
                  constructs,{" "}
                  <strong>{commitResult.summary.counts.customFeatures.imported}</strong>{" "}
                  custom features,{" "}
                  <strong>{commitResult.summary.counts.enzymeSets.imported}</strong>{" "}
                  enzyme sets,{" "}
                  <strong>{commitResult.summary.counts.oligos.imported}</strong>{" "}
                  oligos, and{" "}
                  <strong>{commitResult.summary.counts.labNotes.imported}</strong>{" "}
                  lab notes.
                </p>
              </div>

              <div
                className={`p-3 rounded-xl border text-left flex items-center justify-between gap-2 ${
                  isDark
                    ? "bg-[#0B0D12] border-white/[0.09]"
                    : "bg-slate-50 border-slate-200"
                }`}
              >
                <code className="text-[11px] font-mono text-cyan-400 truncate">
                  {cliCmd}
                </code>
                <button
                  type="button"
                  onClick={() => copyToClipboard(cliCmd, "Migration CLI command")}
                  className="h-7 px-2.5 rounded-md bg-white/[0.08] hover:bg-white/15 text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  Copy CLI
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className={`px-5 py-3 border-t flex items-center justify-between shrink-0 ${
            isDark
              ? "bg-[#0E1118] border-white/[0.08]"
              : "bg-slate-50 border-slate-200"
          }`}
        >
          <button
            type="button"
            onClick={() => copyToClipboard(cliCmd, "Migration CLI command")}
            className="text-[11px] font-mono text-slate-400 hover:text-cyan-400 flex items-center gap-1.5 cursor-pointer"
          >
            <Copy className="w-3 h-3" />
            Copy CLI Command
          </button>

          <div className="flex items-center gap-2">
            {step === 2 && (
              <>
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="h-8 px-3 rounded-lg border border-white/10 text-xs font-medium flex items-center gap-1 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back
                </button>
                <button
                  type="button"
                  onClick={handleCommit}
                  className="h-8 px-4 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  Import into Vault
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            {step === 3 && (
              <button
                type="button"
                onClick={handleClose}
                className="h-8 px-4 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-semibold cursor-pointer"
              >
                Done
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
