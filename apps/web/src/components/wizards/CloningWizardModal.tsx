import React, { useEffect, useId, useRef, useState } from "react";
import {
  ArrowLeftRight,
  BookPlus,
  Check,
  Compass,
  Dna,
  FlaskConical,
  Grid,
  Layers,
  Scissors,
  Sparkles,
  X,
} from "lucide-react";
import type { Construct, Primer } from "@pstash/bio-core";
import { useWorkbenchStore } from "../../store/workbench-store";
import type { CloningWizardModalProps, WizardTab } from "./types";
import { getWizardTheme } from "./shared";
import { GibsonWizard } from "./GibsonWizard";
import { GoldenGateWizard } from "./GoldenGateWizard";
import { RestrictionLigationWizard } from "./RestrictionLigationWizard";
import { PcrSdmWizard } from "./PcrSdmWizard";
import { BatchCombinatorialWizard } from "./BatchCombinatorialWizard";
import { GatewayWizard } from "./GatewayWizard";
import { TopoTaWizard } from "./TopoTaWizard";

const WIZARD_TABS: Array<{
  id: WizardTab;
  label: string;
  subtitle: string;
  shortcut: string;
  code: string;
  badge?: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  {
    id: "gibson",
    label: "Gibson / HiFi",
    subtitle: "Seamless multi-fragment",
    shortcut: "1",
    code: "Digit1",
    Icon: Layers,
  },
  {
    id: "golden_gate",
    label: "Golden Gate",
    subtitle: "Overhang fidelity + domestication",
    shortcut: "2",
    code: "Digit2",
    badge: "Flagship",
    Icon: Sparkles,
  },
  {
    id: "restriction",
    label: "Restriction",
    subtitle: "Digest & T4 ligation",
    shortcut: "3",
    code: "Digit3",
    Icon: Scissors,
  },
  {
    id: "pcr_sdm",
    label: "PCR & SDM",
    subtitle: "Amplicons & codon mutations",
    shortcut: "4",
    code: "Digit4",
    Icon: FlaskConical,
  },
  {
    id: "batch",
    label: "Combinatorial Batch",
    subtitle: "Libraries & 96-well plates",
    shortcut: "5",
    code: "Digit5",
    Icon: Grid,
  },
  {
    id: "gateway",
    label: "Gateway",
    subtitle: "BP / LR / MultiSite",
    shortcut: "6",
    code: "Digit6",
    Icon: ArrowLeftRight,
  },
  {
    id: "topo_ta",
    label: "TOPO / TA",
    subtitle: "TA, Blunt & Directional",
    shortcut: "7",
    code: "Digit7",
    Icon: Compass,
  },
];

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function buildCloningLogMarkdown(
  construct: Construct,
  tab: WizardTab,
  primers?: Primer[],
): string {
  const methodLabel =
    WIZARD_TABS.find((tb) => tb.id === tab)?.label ?? "Cloning Assembly";
  const allPrimers =
    primers && primers.length > 0 ? primers : construct.primers;
  const latestHistory =
    construct.history.length > 0
      ? construct.history[construct.history.length - 1]
      : null;

  const lines: string[] = [
    `### ${methodLabel} — [[@${construct.name}]]`,
    "",
    `- **Product:** [[@${construct.name}]] (${construct.sequence.length.toLocaleString()} bp, ${construct.topology}, ${construct.features.length} features)`,
  ];

  if (latestHistory) {
    lines.push(`- **Operation:** ${latestHistory.summary}`);
    if (latestHistory.parentNames && latestHistory.parentNames.length > 0) {
      lines.push(
        `- **Parent Lineage:** ${latestHistory.parentNames.map((p) => `[[@${p}]]`).join(" + ")}`,
      );
    }
    if (latestHistory.enzymesUsed && latestHistory.enzymesUsed.length > 0) {
      lines.push(`- **Enzymes:** ${latestHistory.enzymesUsed.join(", ")}`);
    }
  } else if (construct.history.length > 0) {
    const parents = Array.from(
      new Set(construct.history.flatMap((h) => h.parentNames ?? [])),
    );
    if (parents.length > 0) {
      lines.push(
        `- **Lineage:** ${parents.map((p) => `[[@${p}]]`).join(" → ")}`,
      );
    }
  }

  if (allPrimers.length > 0) {
    lines.push(`- **Cloning Primers:** ${allPrimers.length} oligo(s)`);
  }

  lines.push("", `![[map:${construct.name}]]`);
  if (allPrimers.length > 0) {
    lines.push("", `![[oligos:${construct.name}]]`);
  }

  return lines.join("\n");
}

function buildBatchCloningLogMarkdown(
  batchConstructs: Construct[],
  primers: Primer[],
): string {
  const first = batchConstructs[0];
  const lines: string[] = [
    `### Combinatorial Batch Assembly (${batchConstructs.length} constructs)`,
    "",
    `- **Library Size:** ${batchConstructs.length} constructs · ${primers.length} deduplicated primers`,
    `- **Products:** ${batchConstructs
      .slice(0, 8)
      .map((c) => `[[@${c.name}]] (${c.sequence.length.toLocaleString()} bp)`)
      .join(", ")}${batchConstructs.length > 8 ? `, +${batchConstructs.length - 8} more` : ""}`,
  ];
  if (first) {
    lines.push("", `![[map:${first.name}]]`);
    if (primers.length > 0 || first.primers.length > 0) {
      lines.push("", `![[oligos:${first.name}]]`);
    }
  }
  return lines.join("\n");
}

export const CloningWizardModal: React.FC<
  CloningWizardModalProps & {
    onLogToTodaysNote?: (sectionMarkdown: string, linkedConstructName?: string) => void;
  }
> = ({
  isOpen,
  initialTab = "golden_gate",
  initialSubMode,
  selection,
  defaultPolymerase,
  colorBlindSafe,
  constructs,
  activeConstruct,
  theme,
  onClose,
  onConstructCreated,
  onBatchCreated,
  onCopyCli,
  onLogToTodaysNote,
}) => {
  const t = getWizardTheme(theme);
  const titleId = useId();
  const [activeTab, setActiveTab] = useState<WizardTab>(initialTab);
  const [lastCreated, setLastCreated] = useState<{
    construct: Construct;
    primers?: Primer[];
  } | null>(null);
  const [autoLogOnAssemble, setAutoLogOnAssemble] = useState(false);
  const [loggedNotice, setLoggedNotice] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  // Sync tab when modal opens or initialTab prop changes
  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  // Focus capture, initial focus inside modal, Tab focus trap, and restoration on close
  useEffect(() => {
    if (!isOpen) return;

    previouslyFocusedRef.current = document.activeElement as HTMLElement | null;
    const raf = window.requestAnimationFrame(() => {
      const activeIdx = WIZARD_TABS.findIndex((tb) => tb.id === initialTab);
      const targetTab = tabRefs.current[activeIdx >= 0 ? activeIdx : 0];
      if (targetTab) {
        targetTab.focus();
      } else {
        dialogRef.current?.focus();
      }
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      // Focus trap: cycle Tab / Shift+Tab within modal dialog
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null && !el.hasAttribute("inert"));

        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const current = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!current || current === first || !dialogRef.current.contains(current)) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!current || current === last || !dialogRef.current.contains(current)) {
            e.preventDefault();
            first.focus();
          }
        }
        return;
      }

      // WCAG 2.1.4 safe shortcut: Alt+Shift+1..5 (uses e.code for macOS option-key compatibility,
      // and guards against Cmd/Ctrl collisions with browser/app shortcuts)
      if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey) {
        const matchedTab = WIZARD_TABS.find((tab) => tab.code === e.code);
        if (matchedTab) {
          e.preventDefault();
          setActiveTab(matchedTab.id);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("keydown", handleKeyDown);
      if (
        previouslyFocusedRef.current &&
        typeof previouslyFocusedRef.current.focus === "function" &&
        document.contains(previouslyFocusedRef.current)
      ) {
        previouslyFocusedRef.current.focus();
      }
    };
  }, [isOpen, initialTab, onClose]);

  if (!isOpen) return null;

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const next = (idx + 1) % WIZARD_TABS.length;
      setActiveTab(WIZARD_TABS[next].id);
      tabRefs.current[next]?.focus();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prev = (idx - 1 + WIZARD_TABS.length) % WIZARD_TABS.length;
      setActiveTab(WIZARD_TABS[prev].id);
      tabRefs.current[prev]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      setActiveTab(WIZARD_TABS[0].id);
      tabRefs.current[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      const last = WIZARD_TABS.length - 1;
      setActiveTab(WIZARD_TABS[last].id);
      tabRefs.current[last]?.focus();
    }
  };

  const emitLogToNote = (markdown: string, constructName?: string) => {
    if (onLogToTodaysNote) {
      onLogToTodaysNote(markdown, constructName);
    } else {
      useWorkbenchStore.getState().appendToTodaysNote(markdown, constructName);
    }
    setLoggedNotice(true);
    setTimeout(() => setLoggedNotice(false), 1800);
  };

  const handleLogCurrent = () => {
    const target = lastCreated?.construct ?? activeConstruct ?? constructs[0];
    if (!target) return;
    const primers =
      lastCreated?.construct.id === target.id ? lastCreated.primers : target.primers;
    const md = buildCloningLogMarkdown(target, activeTab, primers);
    emitLogToNote(md, target.name);
  };

  const wrappedOnConstructCreated = (construct: Construct, primers?: Primer[]) => {
    setLastCreated({ construct, primers });
    onConstructCreated(construct, primers);
    const md = buildCloningLogMarkdown(construct, activeTab, primers);
    if (autoLogOnAssemble) {
      emitLogToNote(md, construct.name);
    } else {
      useWorkbenchStore.getState().addToast({
        kind: "info",
        title: `Log ${construct.name} to Today's Note?`,
        description: "Capture lineage, plasmid map & cloning oligos in ELN",
        durationMs: 7500,
        action: {
          label: "Log to Today's Note",
          onClick: () => emitLogToNote(md, construct.name),
        },
      });
    }
  };

  const wrappedOnBatchCreated = onBatchCreated
    ? (batchConstructs: Construct[], batchPrimers: Primer[]) => {
        if (batchConstructs[0]) {
          setLastCreated({ construct: batchConstructs[0], primers: batchPrimers });
        }
        onBatchCreated(batchConstructs, batchPrimers);
        const md = buildBatchCloningLogMarkdown(batchConstructs, batchPrimers);
        if (autoLogOnAssemble) {
          emitLogToNote(md, batchConstructs[0]?.name);
        } else if (batchConstructs[0]) {
          useWorkbenchStore.getState().addToast({
            kind: "info",
            title: `Log ${batchConstructs.length} batch constructs to Today's Note?`,
            durationMs: 7500,
            action: {
              label: "Log to Today's Note",
              onClick: () => emitLogToNote(md, batchConstructs[0]?.name),
            },
          });
        }
      }
    : undefined;

  const panelProps = {
    constructs,
    activeConstruct,
    initialSubMode,
    selection,
    defaultPolymerase,
    colorBlindSafe,
    theme,
    onClose,
    onConstructCreated: wrappedOnConstructCreated,
    onBatchCreated: wrappedOnBatchCreated,
    onCopyCli,
  };

  return (
    <div
      data-modal="cloning-wizard"
      className={`fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-5 backdrop-blur-md cg-backdrop-in ${
        t.isDark ? "bg-black/75" : "bg-slate-900/45"
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={`relative flex flex-col w-full max-w-[1220px] h-[94vh] sm:h-[92vh] max-h-[880px] rounded-2xl border shadow-2xl overflow-hidden cg-modal-in ${t.modalBg}`}
        style={{
          boxShadow: t.isDark
            ? "0 25px 70px -12px rgba(0, 0, 0, 0.75), 0 0 0 1px rgba(255,255,255,0.06)"
            : "0 25px 60px -15px rgba(15, 23, 42, 0.25)",
        }}
      >
        {/* Header */}
        <div
          className={`shrink-0 border-b ${t.border} px-5 py-3 flex items-center justify-between gap-4 ${
            t.isDark ? "bg-[#0E1118]/90" : "bg-slate-50/90"
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                t.isDark
                  ? "bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-400/30"
                  : "bg-indigo-600 text-white shadow-xs"
              }`}
            >
              <Dna className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id={titleId}
                className={`text-sm font-semibold tracking-tight truncate ${t.textPrimary}`}
              >
                In-Silico Cloning &amp; Assembly Studio
              </h2>
              <p className={`text-[11px] truncate ${t.textMuted}`}>
                Live thermodynamic primer design, Golden Gate ligation fidelity, silent domestication, and 96-well plate batch export.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label
              className={`hidden sm:inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium cursor-pointer select-none ${t.buttonSecondary}`}
              title="Automatically append assembled construct lineage, map, and oligos to Today's Lab Note"
            >
              <input
                type="checkbox"
                checked={autoLogOnAssemble}
                onChange={(e) => setAutoLogOnAssemble(e.target.checked)}
                className="h-3 w-3 accent-indigo-500"
              />
              <span>Auto-log</span>
            </label>

            <button
              type="button"
              disabled={!lastCreated && !activeConstruct && constructs.length === 0}
              onClick={handleLogCurrent}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer disabled:opacity-45 ${t.buttonSecondary}`}
              title="Log active/assembled construct lineage, map, and primers to Today's Lab Note"
            >
              {loggedNotice ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <BookPlus className="w-3.5 h-3.5" />
              )}
              <span>{loggedNotice ? "Logged" : "Log to Today's Note"}</span>
            </button>

            <span
              className={`hidden lg:inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] ${
                t.isDark
                  ? "bg-white/[0.04] border-white/10 text-slate-300"
                  : "bg-white border-slate-200 text-slate-600"
              }`}
            >
              Alt+Shift+1–7 switch · Esc close
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close cloning wizard"
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${t.buttonGhost}`}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Tab Strip */}
        <div
          role="tablist"
          aria-label="Cloning methods"
          className={`shrink-0 border-b ${t.border} px-5 py-2 flex items-center gap-1.5 overflow-x-auto ${
            t.isDark ? "bg-[#0B0D12]" : "bg-white"
          }`}
        >
          {WIZARD_TABS.map(({ id, label, shortcut, badge, Icon }, idx) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`wizard-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`wizard-panel-${id}`}
                tabIndex={active ? 0 : -1}
                onClick={() => setActiveTab(id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={`group shrink-0 inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-all cursor-pointer ${
                  active
                    ? t.isDark
                      ? "bg-indigo-500/20 border-indigo-400/45 text-indigo-100 shadow-xs"
                      : "bg-indigo-50 border-indigo-300 text-indigo-900 shadow-2xs"
                    : t.isDark
                      ? "bg-transparent border-transparent text-slate-300 hover:bg-white/[0.04] hover:text-white"
                      : "bg-transparent border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <Icon
                  className={`w-3.5 h-3.5 ${
                    active
                      ? t.isDark
                        ? "text-indigo-300"
                        : "text-indigo-700"
                      : "opacity-75 group-hover:opacity-100"
                  }`}
                />
                <span>{label}</span>
                {badge && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] leading-none font-semibold uppercase tracking-wide ${
                      t.isDark
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-emerald-100 text-emerald-800"
                    }`}
                  >
                    {badge}
                  </span>
                )}
                <kbd
                  className={`hidden sm:inline-block rounded px-1 font-mono text-[11px] ${
                    active
                      ? t.isDark
                        ? "bg-indigo-400/20 text-indigo-200"
                        : "bg-indigo-200/80 text-indigo-900"
                      : t.isDark
                        ? "bg-white/[0.06] text-slate-400"
                        : "bg-slate-200/80 text-slate-600"
                  }`}
                >
                  {shortcut}
                </kbd>
              </button>
            );
          })}
        </div>

        {/* Active Wizard Workspace (zero overflow: each wizard manages its own inner scroll + pinned footer) */}
        <div
          id={`wizard-panel-${activeTab}`}
          role="tabpanel"
          aria-labelledby={`wizard-tab-${activeTab}`}
          className="flex-1 min-h-0 overflow-hidden"
        >
          {activeTab === "gibson" && <GibsonWizard {...panelProps} />}
          {activeTab === "golden_gate" && <GoldenGateWizard {...panelProps} />}
          {activeTab === "restriction" && <RestrictionLigationWizard {...panelProps} />}
          {activeTab === "pcr_sdm" && <PcrSdmWizard {...panelProps} />}
          {activeTab === "batch" && <BatchCombinatorialWizard {...panelProps} />}
          {activeTab === "gateway" && <GatewayWizard {...panelProps} />}
          {activeTab === "topo_ta" && <TopoTaWizard {...panelProps} />}
        </div>
      </div>
    </div>
  );
};
