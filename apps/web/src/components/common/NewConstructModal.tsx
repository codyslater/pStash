import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { CircleDot, Dna, Globe, Plus, Upload, X } from "lucide-react";
import { cleanPastedDna, gcContent } from "@crackgene/bio-core";
import { useModalFocusTrap } from "./useModalFocusTrap";

export interface NewConstructModalProps {
  isOpen: boolean;
  isDark?: boolean;
  defaultCount?: number;
  onClose: () => void;
  onCreate: (opts: {
    name: string;
    sequence: string;
    topology: "circular" | "linear";
  }) => void;
  onImportFiles: (files: FileList | File[]) => void;
  onOpenFetchPalette?: () => void;
}

export const NewConstructModal: React.FC<NewConstructModalProps> = ({
  isOpen,
  isDark = true,
  defaultCount = 1,
  onClose,
  onCreate,
  onImportFiles,
  onOpenFetchPalette,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const nameFieldId = useId();
  const seqFieldId = useId();

  const [name, setName] = useState("");
  const [topology, setTopology] = useState<"circular" | "linear">("circular");
  const [rawSeq, setRawSeq] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setName("");
      setTopology("circular");
      setRawSeq("");
      setError(null);
    }
  }, [isOpen]);

  useModalFocusTrap(isOpen, containerRef, onClose, {
    initialFocusRef: nameInputRef,
  });

  const cleaned = useMemo(() => cleanPastedDna(rawSeq, true), [rawSeq]);
  const liveGc = useMemo(
    () => (cleaned.sequence.length > 0 ? gcContent(cleaned.sequence) : 0),
    [cleaned.sequence],
  );

  if (!isOpen) return null;

  const resolvedName =
    name.trim() || cleaned.extractedName || `Untitled Construct ${defaultCount}`;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (rawSeq.trim().length > 0 && cleaned.sequence.length === 0) {
      setError("No valid DNA bases (A/C/G/T/N/IUPAC) detected in pasted text.");
      return;
    }
    const seq =
      cleaned.sequence.length > 0
        ? cleaned.sequence
        : "ATGCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGATCGTAA";
    onCreate({
      name: resolvedName,
      sequence: seq,
      topology,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs cg-backdrop-in"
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
        className={`w-full max-w-lg rounded-2xl border shadow-2xl overflow-hidden cg-modal-in ${
          isDark
            ? "bg-[#12151E] border-white/[0.14] text-slate-100"
            : "bg-white border-slate-200 text-slate-900"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".dna,.gb,.gbk,.ape,.fa,.fasta,.embl,.xdna,.geneious,.cgene.json,.json,.zip"
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              onImportFiles(e.target.files);
              onClose();
            }
            e.target.value = "";
          }}
        />

        {/* Header */}
        <div
          className={`px-5 py-3.5 border-b flex items-center justify-between ${
            isDark ? "border-white/[0.08]" : "border-slate-200"
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                isDark
                  ? "bg-indigo-500/20 text-indigo-300"
                  : "bg-indigo-100 text-indigo-700"
              }`}
            >
              <Dna className="w-4 h-4" />
            </div>
            <div>
              <h2 id={titleId} className="text-sm font-semibold">
                New DNA Construct
              </h2>
              <p className={`text-[11px] ${isDark ? "text-slate-400" : "text-slate-600"}`}>
                Paste raw DNA / FASTA / GenBank sequence or import a file
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close New Construct dialog"
            className={`p-1.5 rounded-lg cursor-pointer ${
              isDark
                ? "text-slate-400 hover:text-slate-100 hover:bg-white/10"
                : "text-slate-500 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Name + Topology */}
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-end">
            <div className="space-y-1">
              <label
                htmlFor={nameFieldId}
                className={`block text-[11px] font-semibold ${
                  isDark ? "text-slate-300" : "text-slate-700"
                }`}
              >
                Construct Name
              </label>
              <input
                ref={nameInputRef}
                id={nameFieldId}
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={cleaned.extractedName || `e.g. pET28a-mCherry`}
                className={`w-full h-9 px-3 rounded-lg border text-xs ${
                  isDark
                    ? "bg-[#0B0D12] border-white/15 text-slate-100 placeholder:text-slate-500"
                    : "bg-slate-50 border-slate-300 text-slate-900 placeholder:text-slate-400"
                }`}
              />
            </div>

            <div className="space-y-1">
              <span
                className={`block text-[11px] font-semibold ${
                  isDark ? "text-slate-300" : "text-slate-700"
                }`}
              >
                Topology
              </span>
              <div
                role="group"
                aria-label="Construct topology"
                className={`inline-grid grid-cols-2 p-0.5 rounded-lg border text-xs font-medium ${
                  isDark
                    ? "bg-[#0B0D12] border-white/10"
                    : "bg-slate-100 border-slate-300"
                }`}
              >
                <button
                  type="button"
                  aria-pressed={topology === "circular"}
                  onClick={() => setTopology("circular")}
                  className={`h-8 px-2.5 rounded-md flex items-center gap-1.5 cursor-pointer transition-colors ${
                    topology === "circular"
                      ? isDark
                        ? "bg-indigo-600 text-white"
                        : "bg-indigo-600 text-white"
                      : isDark
                        ? "text-slate-400 hover:text-slate-200"
                        : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <CircleDot className="w-3.5 h-3.5" />
                  Circular
                </button>
                <button
                  type="button"
                  aria-pressed={topology === "linear"}
                  onClick={() => setTopology("linear")}
                  className={`h-8 px-2.5 rounded-md flex items-center gap-1.5 cursor-pointer transition-colors ${
                    topology === "linear"
                      ? "bg-indigo-600 text-white"
                      : isDark
                        ? "text-slate-400 hover:text-slate-200"
                        : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <svg
                    viewBox="0 0 16 16"
                    className="w-3.5 h-3.5"
                    fill="none"
                    aria-hidden="true"
                  >
                    <line x1="2" y1="6.5" x2="14" y2="6.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                    <line x1="2" y1="9.5" x2="14" y2="9.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.6" />
                  </svg>
                  Linear
                </button>
              </div>
            </div>
          </div>

          {/* Paste DNA / FASTA */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={seqFieldId}
                className={`text-[11px] font-semibold ${
                  isDark ? "text-slate-300" : "text-slate-700"
                }`}
              >
                DNA Sequence (optional — FASTA headers, numbers &amp; spaces auto-cleaned)
              </label>
              <span
                className={`font-mono text-[11px] tabular-nums ${
                  cleaned.sequence.length > 0
                    ? isDark
                      ? "text-cyan-300"
                      : "text-cyan-700"
                    : isDark
                      ? "text-slate-400"
                      : "text-slate-500"
                }`}
              >
                {cleaned.sequence.length > 0
                  ? `${cleaned.sequence.length.toLocaleString()} bp · GC ${liveGc.toFixed(1)}%`
                  : "Blank = 60 bp starter"}
              </span>
            </div>

            <textarea
              id={seqFieldId}
              rows={5}
              value={rawSeq}
              onChange={(e) => {
                setRawSeq(e.target.value);
                setError(null);
                const parsed = cleanPastedDna(e.target.value, true);
                if (parsed.hadFastaHeader && parsed.extractedName && !name.trim()) {
                  setName(parsed.extractedName);
                }
              }}
              placeholder={">MyInsert\nATGGTGAGCAAGGGCGAGGAGCTGTTCACC..."}
              spellCheck={false}
              className={`w-full rounded-xl border p-3 font-mono text-xs leading-relaxed resize-y ${
                isDark
                  ? "bg-[#0B0D12] border-white/15 text-slate-100 placeholder:text-slate-500"
                  : "bg-slate-50 border-slate-300 text-slate-900 placeholder:text-slate-400"
              }`}
            />

            {cleaned.strippedCount > 0 && (
              <div
                className={`text-[11px] ${
                  isDark ? "text-cyan-300" : "text-cyan-700"
                }`}
              >
                Cleaned {cleaned.strippedCount} non-DNA character(s)
                {cleaned.hadFastaHeader ? " · extracted FASTA header" : ""}
                {cleaned.convertedRnaU ? " · converted U→T" : ""}
              </div>
            )}
            {error && (
              <div
                className={`text-[11px] font-medium ${
                  isDark ? "text-rose-300" : "text-rose-700"
                }`}
              >
                {error}
              </div>
            )}
          </div>

          {/* Quick Alternative Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.08]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                  isDark
                    ? "border-white/15 bg-white/[0.05] text-slate-200 hover:bg-white/10"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                <Upload className="w-3.5 h-3.5" />
                Import File…
              </button>
              {onOpenFetchPalette && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenFetchPalette();
                  }}
                  className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                    isDark
                      ? "border-white/15 bg-white/[0.05] text-slate-200 hover:bg-white/10"
                      : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  Fetch NCBI / Addgene
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className={`h-8 px-3 rounded-lg border text-xs font-medium cursor-pointer ${
                  isDark
                    ? "border-white/15 bg-white/[0.05] text-slate-200 hover:bg-white/10"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-8 px-3.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Create Construct
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
