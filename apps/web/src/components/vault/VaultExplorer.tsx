import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  type Construct,
  type VerificationStatus,
  cleanPastedDna,
  searchWorkspace,
} from "@crackgene/bio-core";
import {
  ArrowRightLeft,
  Check,
  Download,
  FileUp,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  type ConstructExportFormat,
  type VaultExplorerProps,
  formatBpLength,
  resolveVerificationStatus,
} from "./types";
import { getRailTheme } from "./themeClasses";

export const SUPPORTED_IMPORT_EXTENSIONS = [
  ".dna",
  ".gb",
  ".gbk",
  ".ape",
  ".fa",
  ".fasta",
  ".embl",
  ".xdna",
  ".geneious",
  ".ma4",
  ".sbol",
  ".gff3",
  ".cgene.json",
  ".ab1",
  ".fastq",
  ".zip",
] as const;

const FILE_INPUT_ACCEPT = [
  ...SUPPORTED_IMPORT_EXTENSIONS,
  ".json",
  ".fq",
  ".gbff",
].join(",");

const EXPORT_FORMAT_OPTIONS: ReadonlyArray<{
  format: ConstructExportFormat;
  ext: string;
  label: string;
}> = [
  { format: "dna", ext: ".dna", label: "SnapGene Binary" },
  { format: "gb", ext: ".gb", label: "GenBank" },
  { format: "ape", ext: ".ape", label: "ApE Plasmid" },
  { format: "fasta", ext: ".fa", label: "FASTA" },
  { format: "cgene", ext: ".cgene.json", label: "CrackGene JSON" },
  { format: "svg", ext: ".svg", label: "Publication SVG" },
];

function TopologyIcon({
  topology,
  isDark,
  isActive,
}: {
  topology: Construct["topology"];
  isDark: boolean;
  isActive: boolean;
}) {
  const colorClass = isActive
    ? isDark
      ? "text-indigo-300"
      : "text-indigo-600"
    : topology === "circular"
      ? isDark
        ? "text-cyan-400/90"
        : "text-cyan-600"
      : isDark
        ? "text-amber-400/90"
        : "text-amber-600";

  if (topology === "circular") {
    return (
      <svg
        viewBox="0 0 16 16"
        className={`h-4 w-4 shrink-0 ${colorClass}`}
        fill="none"
        aria-label="Circular plasmid"
      >
        <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.5" opacity="0.35" />
        <path
          d="M8 2.5A5.5 5.5 0 0 1 13.5 8"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path
          d="M11.6 12.1A5.5 5.5 0 0 1 3.1 10.6"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          opacity="0.75"
        />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 16 16"
      className={`h-4 w-4 shrink-0 ${colorClass}`}
      fill="none"
      aria-label="Linear fragment"
    >
      <line x1="2" y1="6.5" x2="14" y2="6.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <line x1="2" y1="9.5" x2="14" y2="9.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.55" />
      <line x1="5" y1="4.5" x2="5" y2="11.5" stroke="currentColor" strokeWidth="1.2" opacity="0.4" />
      <line x1="11" y1="4.5" x2="11" y2="11.5" stroke="currentColor" strokeWidth="1.2" opacity="0.4" />
    </svg>
  );
}

function VerificationBadge({
  status,
  isDark,
}: {
  status: VerificationStatus;
  isDark: boolean;
}) {
  if (status === "verified") {
    return (
      <span
        title="Sequence verified (0 mismatches)"
        className="inline-flex items-center gap-1"
      >
        <span
          className={`h-2 w-2 rounded-full ${
            isDark
              ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.75)]"
              : "bg-emerald-500"
          }`}
        />
      </span>
    );
  }
  if (status === "mismatches") {
    return (
      <span
        title="Sequencing mismatches detected"
        className="inline-flex items-center gap-1"
      >
        <span
          className={`h-2 w-2 rounded-full ${
            isDark
              ? "bg-rose-400 shadow-[0_0_6px_rgba(251,113,133,0.75)]"
              : "bg-rose-500"
          }`}
        />
      </span>
    );
  }
  return (
    <span title="Unverified" className="inline-flex items-center gap-1">
      <span
        className={`h-2 w-2 rounded-full ${
          isDark ? "bg-slate-500/50" : "bg-slate-300"
        }`}
      />
    </span>
  );
}

function extractResistanceChips(construct: Construct): string[] {
  const seen = new Set<string>();
  const chips: string[] = [];

  const invRes = construct.metadata.inventory?.resistance ?? [];
  for (const r of invRes) {
    const clean = r.trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      chips.push(clean);
    }
  }

  if (chips.length === 0) {
    for (const f of construct.features) {
      if (f.type === "resistance") {
        const label = (f.label || f.name).trim();
        if (label && !seen.has(label.toLowerCase())) {
          seen.add(label.toLowerCase());
          chips.push(label);
        }
      }
    }
  }

  return chips.slice(0, 3);
}

export const VaultExplorer: React.FC<VaultExplorerProps> = ({
  constructs,
  activeConstructId,
  theme,
  onSelectConstruct,
  onImportFiles,
  onCreateConstruct,
  onDeleteConstruct,
  onExportConstruct,
  onOpenMigrationWizard,
}) => {
  const t = getRailTheme(theme);
  const [query, setQuery] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [openExportId, setOpenExportId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | VerificationStatus>("all");

  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Close export popover / delete confirm on outside click or Escape
  useEffect(() => {
    if (!openExportId && !confirmDeleteId) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-vault-popover]")) return;
      setOpenExportId(null);
      setConfirmDeleteId(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenExportId(null);
        setConfirmDeleteId(null);
      }
    };
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [openExportId, confirmDeleteId]);

  const enrichedConstructs = useMemo(() => {
    return constructs.map((construct) => ({
      construct,
      status: resolveVerificationStatus(construct),
      resistance: extractResistanceChips(construct),
      tags: construct.metadata.tags ?? [],
    }));
  }, [constructs]);

  // Workspace-wide DNA motif search (>=8 bp) across all constructs in vault
  const dnaHitsByConstruct = useMemo(() => {
    const map = new Map<string, number>();
    const raw = query.trim();
    if (raw.length < 8) return map;
    const cleaned = cleanPastedDna(raw, true);
    // Only treat as DNA motif search if >=8 valid bases and mostly DNA characters (not a normal English word)
    if (cleaned.sequence.length < 8) return map;
    const rawAlpha = raw.replace(/[^a-zA-Z]/g, "");
    if (rawAlpha.length > 0 && cleaned.sequence.length / rawAlpha.length < 0.8 && !cleaned.hadFastaHeader) {
      return map;
    }
    const hits = searchWorkspace(constructs, cleaned.sequence, 64);
    for (const h of hits) {
      if (h.kind === "sequence") {
        map.set(h.constructId, (map.get(h.constructId) ?? 0) + 1);
      }
    }
    return map;
  }, [constructs, query]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return enrichedConstructs.filter(({ construct, status, resistance, tags }) => {
      if (statusFilter !== "all" && status !== statusFilter) return false;
      if (!q) return true;
      if (dnaHitsByConstruct.has(construct.id)) return true;
      if (construct.name.toLowerCase().includes(q)) return true;
      if (construct.description?.toLowerCase().includes(q)) return true;
      if (construct.topology.toLowerCase().includes(q)) return true;
      if (status.includes(q)) return true;
      if (resistance.some((r) => r.toLowerCase().includes(q))) return true;
      if (tags.some((tag) => tag.toLowerCase().includes(q))) return true;
      if (construct.features.some((f) => f.name.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [enrichedConstructs, query, statusFilter, dnaHitsByConstruct]);

  const verifiedCount = useMemo(
    () => enrichedConstructs.filter((c) => c.status === "verified").length,
    [enrichedConstructs],
  );
  const mismatchCount = useMemo(
    () => enrichedConstructs.filter((c) => c.status === "mismatches").length,
    [enrichedConstructs],
  );

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    if (e.dataTransfer.types.includes("Files")) {
      setIsDragging(true);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragging(false);
    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      onImportFiles(files);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      onImportFiles(files);
    }
    // Reset so selecting the same file again re-triggers change
    e.target.value = "";
  };

  return (
    <div
      ref={containerRef}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className="relative flex h-full min-h-0 flex-col"
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={FILE_INPUT_ACCEPT}
        onChange={handleFileInputChange}
        className="hidden"
        aria-label="Import sequence files"
      />

      {/* Top Action Controls */}
      <div className={`shrink-0 space-y-2 border-b px-3 py-2.5 ${t.borderSubtle}`}>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onCreateConstruct}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${t.buttonPrimary}`}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${t.buttonSecondary}`}
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Import File</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenMigrationWizard}
          className={`group flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-[11px] font-medium transition-all cursor-pointer ${
            t.isDark
              ? "border-indigo-400/25 bg-gradient-to-r from-indigo-500/15 via-cyan-500/10 to-emerald-500/10 text-indigo-200 hover:border-indigo-400/45 hover:from-indigo-500/25 hover:via-cyan-500/15"
              : "border-indigo-200 bg-gradient-to-r from-indigo-50 via-sky-50 to-emerald-50 text-indigo-700 hover:border-indigo-300 hover:from-indigo-100/70"
          }`}
        >
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            <ArrowRightLeft className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
            <span className="truncate">Migrate from SnapGene / Benchling / ApE</span>
          </span>
          <Sparkles className="h-3 w-3 shrink-0 opacity-70 transition-transform group-hover:scale-110" />
        </button>

        {/* Search Input */}
        <div className="relative">
          <Search
            className={`pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 ${t.textMuted}`}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text");
              if (pasted && (pasted.includes("\n") || pasted.trimStart().startsWith(">"))) {
                const cleaned = cleanPastedDna(pasted, true);
                if (cleaned.sequence.length >= 8) {
                  e.preventDefault();
                  setQuery(cleaned.sequence);
                }
              }
            }}
            placeholder="Filter constructs, tags, resistance..."
            title="Filter by construct name, feature, tag, resistance, or ≥8 bp DNA motif"
            aria-label="Filter constructs"
            className={`w-full rounded-md border py-1.5 pr-7 pl-8 text-xs outline-none transition-colors ${t.inputBg}`}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear filter"
              className={`absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 cursor-pointer ${t.buttonGhost}`}
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        {/* Compact Status Filter Bar */}
        {constructs.length > 0 && (
          <div className="flex items-center justify-between gap-1 text-[10px]">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: "all", label: `All ${constructs.length}` },
                  ...(verifiedCount > 0
                    ? [{ id: "verified" as const, label: `Verified ${verifiedCount}` }]
                    : []),
                  ...(mismatchCount > 0
                    ? [{ id: "mismatches" as const, label: `Issues ${mismatchCount}` }]
                    : []),
                ] as const
              ).map((pill) => {
                const active = statusFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setStatusFilter(pill.id)}
                    className={`rounded px-1.5 py-0.5 font-mono tabular-nums transition-colors cursor-pointer ${
                      active
                        ? t.isDark
                          ? "bg-white/12 text-slate-100"
                          : "bg-slate-200 text-slate-900"
                        : t.isDark
                          ? "text-slate-400 hover:bg-white/[0.06] hover:text-slate-200"
                          : "text-slate-500 hover:bg-slate-200/60 hover:text-slate-800"
                    }`}
                  >
                    {pill.label}
                  </button>
                );
              })}
            </div>
            <span className={`font-mono tabular-nums ${t.textMuted}`}>
              {filtered.length}/{constructs.length}
            </span>
          </div>
        )}
      </div>

      {/* Construct List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {constructs.length === 0 ? (
          <div
            className={`mt-4 flex flex-col items-center justify-center rounded-lg border border-dashed px-4 py-8 text-center ${
              t.isDark
                ? "border-white/10 bg-white/[0.015]"
                : "border-slate-300 bg-white/60"
            }`}
          >
            <FileUp className={`mb-2.5 h-7 w-7 ${t.textMuted}`} />
            <p className={`text-xs font-medium ${t.textPrimary}`}>Your Vault is empty</p>
            <p className={`mt-1 text-[11px] leading-relaxed ${t.textMuted}`}>
              Drop <span className="font-mono">.dna</span>, <span className="font-mono">.gb</span>,{" "}
              <span className="font-mono">.ape</span>, <span className="font-mono">.fasta</span>, or{" "}
              <span className="font-mono">.zip</span> files anywhere here.
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-3 py-8 text-center">
            <p className={`text-xs ${t.textMuted}`}>No constructs match &ldquo;{query}&rdquo;</p>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setStatusFilter("all");
              }}
              className={`mt-2 rounded px-2 py-1 text-[11px] font-medium cursor-pointer ${t.buttonSecondary}`}
            >
              Reset filters
            </button>
          </div>
        ) : (
          <ul className="space-y-1" role="listbox" aria-label="Vault constructs">
            {filtered.map(({ construct, status, resistance, tags }) => {
              const isActive = construct.id === activeConstructId;
              const isExportOpen = openExportId === construct.id;
              const isConfirmDelete = confirmDeleteId === construct.id;
              const dnaHitCount = dnaHitsByConstruct.get(construct.id) ?? 0;

              return (
                <li
                  key={construct.id}
                  role="option"
                  aria-selected={isActive}
                  className={`group relative rounded-lg border px-2.5 py-2 transition-all ${
                    isActive
                      ? t.cardBgActive
                      : `${t.cardBg} ${t.cardBgHover}`
                  }`}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelectConstruct(construct.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectConstruct(construct.id);
                      }
                    }}
                    className="cursor-pointer outline-none"
                  >
                    {/* Top Row: Icon + Name + Verification + Actions */}
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <TopologyIcon
                          topology={construct.topology}
                          isDark={t.isDark}
                          isActive={isActive}
                        />
                        <span
                          title={construct.name}
                          className={`truncate text-xs font-medium ${t.textPrimary}`}
                        >
                          {construct.name}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {/* Hover Quick Actions */}
                        <div
                          data-vault-popover
                          onClick={(e) => e.stopPropagation()}
                          className={`flex items-center gap-0.5 transition-opacity ${
                            isExportOpen || isConfirmDelete
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                          }`}
                        >
                          <button
                            type="button"
                            title="Quick export construct"
                            aria-label={`Export ${construct.name}`}
                            aria-expanded={isExportOpen}
                            onClick={() => {
                              setConfirmDeleteId(null);
                              setOpenExportId(isExportOpen ? null : construct.id);
                            }}
                            className={`rounded p-1 transition-colors cursor-pointer ${
                              isExportOpen
                                ? t.isDark
                                  ? "bg-indigo-500/25 text-indigo-200"
                                  : "bg-indigo-100 text-indigo-700"
                                : t.buttonGhost
                            }`}
                          >
                            <Download className="h-3 w-3" />
                          </button>

                          {isConfirmDelete ? (
                            <div className="flex items-center gap-0.5">
                              <button
                                type="button"
                                title="Confirm delete"
                                aria-label={`Confirm delete ${construct.name}`}
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  onDeleteConstruct(construct.id);
                                }}
                                className="rounded bg-rose-500/90 p-1 text-white hover:bg-rose-500 cursor-pointer"
                              >
                                <Check className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                title="Cancel delete"
                                aria-label="Cancel delete"
                                onClick={() => setConfirmDeleteId(null)}
                                className={`rounded p-1 cursor-pointer ${t.buttonGhost}`}
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              title="Delete construct"
                              aria-label={`Delete ${construct.name}`}
                              onClick={() => {
                                setOpenExportId(null);
                                setConfirmDeleteId(construct.id);
                              }}
                              className={`rounded p-1 transition-colors cursor-pointer ${
                                t.isDark
                                  ? "text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                                  : "text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                              }`}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>

                        <VerificationBadge status={status} isDark={t.isDark} />
                      </div>
                    </div>

                    {/* Meta Row: Length + Feature Count + Topology */}
                    <div className="mt-1 flex items-center gap-2 pl-5.5 text-[11px]">
                      <span className={`font-mono tabular-nums ${t.textSecondary}`}>
                        {formatBpLength(construct)}
                      </span>
                      <span className={`text-[10px] ${t.textMuted}`}>·</span>
                      <span className={`font-mono tabular-nums text-[10px] ${t.textMuted}`}>
                        {construct.features.length} feat
                      </span>
                      {dnaHitCount > 0 && (
                        <span
                          className={`rounded px-1.5 py-0 text-[9.5px] font-mono font-semibold tabular-nums ${
                            t.isDark
                              ? "bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-400/30"
                              : "bg-cyan-50 text-cyan-700 ring-1 ring-cyan-200"
                          }`}
                        >
                          {dnaHitCount} DNA {dnaHitCount === 1 ? "hit" : "hits"}
                        </span>
                      )}
                      {construct.moleculeType !== "dsDNA" && (
                        <span
                          className={`rounded px-1 py-0 text-[9px] font-mono uppercase ${
                            t.isDark
                              ? "bg-purple-500/20 text-purple-300"
                              : "bg-purple-100 text-purple-700"
                          }`}
                        >
                          {construct.moleculeType}
                        </span>
                      )}
                    </div>

                    {/* Resistance & Tag Chips */}
                    {(resistance.length > 0 || tags.length > 0) && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1 pl-5.5">
                        {resistance.map((marker) => (
                          <span
                            key={`res-${marker}`}
                            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                              t.isDark
                                ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-inset ring-emerald-400/25"
                                : "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200"
                            }`}
                          >
                            {marker}
                          </span>
                        ))}
                        {tags.slice(0, 3).map((tag) => (
                          <span
                            key={`tag-${tag}`}
                            className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] leading-none ${
                              t.isDark
                                ? "bg-white/[0.06] text-slate-300"
                                : "bg-slate-100 text-slate-600"
                            }`}
                          >
                            #{tag}
                          </span>
                        ))}
                        {tags.length > 3 && (
                          <span className={`text-[10px] font-mono ${t.textMuted}`}>
                            +{tags.length - 3}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Quick Export Popover Menu */}
                  {isExportOpen && (
                    <div
                      data-vault-popover
                      role="menu"
                      aria-label={`Export formats for ${construct.name}`}
                      className={`absolute top-9 right-2 z-30 w-48 rounded-lg p-1 ${t.popoverBg}`}
                    >
                      <div
                        className={`px-2 py-1 text-[10px] font-semibold uppercase tracking-wider ${t.textMuted}`}
                      >
                        Quick Export
                      </div>
                      {EXPORT_FORMAT_OPTIONS.map((opt) => (
                        <button
                          key={opt.format}
                          type="button"
                          role="menuitem"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenExportId(null);
                            onExportConstruct(construct, opt.format);
                          }}
                          className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                            t.isDark
                              ? "text-slate-200 hover:bg-indigo-500/20 hover:text-white"
                              : "text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"
                          }`}
                        >
                          <span>{opt.label}</span>
                          <span className={`font-mono text-[10px] ${t.textMuted}`}>
                            {opt.ext}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Subtle Footer Drop Hint */}
      <div
        className={`shrink-0 border-t px-3 py-1.5 text-[10px] flex items-center justify-between ${t.borderSubtle} ${t.textMuted}`}
      >
        <span>Drop .dna, .gb, .ape, .ab1, .zip</span>
        <span className="font-mono tabular-nums">16 formats</span>
      </div>

      {/* Full-Panel Multi-Format Drag-and-Drop Overlay */}
      {isDragging && (
        <div
          className={`pointer-events-none absolute inset-1.5 z-40 flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-4 text-center backdrop-blur-md transition-all ${
            t.isDark
              ? "border-indigo-400 bg-[#0E121D]/90 text-slate-100 shadow-2xl shadow-indigo-950/60"
              : "border-indigo-500 bg-indigo-50/92 text-indigo-950 shadow-xl"
          }`}
        >
          <div
            className={`mb-2.5 flex h-11 w-11 items-center justify-center rounded-full ${
              t.isDark
                ? "bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-400/40"
                : "bg-indigo-100 text-indigo-600 ring-1 ring-indigo-300"
            }`}
          >
            <FileUp className="h-5 w-5" />
          </div>
          <p className="text-xs font-semibold">Drop files to import into Vault</p>
          <p className={`mt-1 text-[10px] ${t.textMuted}`}>
            Constructs, Sanger traces, FASTQ reads, or migration archives
          </p>
          <div className="mt-3 flex flex-wrap justify-center gap-1">
            {SUPPORTED_IMPORT_EXTENSIONS.map((ext) => (
              <span
                key={ext}
                className={`rounded px-1.5 py-0.5 font-mono text-[9px] ${
                  t.isDark
                    ? "bg-white/[0.08] text-indigo-200"
                    : "bg-white text-indigo-700 ring-1 ring-indigo-200"
                }`}
              >
                {ext}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
