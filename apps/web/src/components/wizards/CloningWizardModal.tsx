import React, { useEffect, useState } from "react";
import {
  Dna,
  FlaskConical,
  Grid,
  Layers,
  Scissors,
  Sparkles,
  X,
} from "lucide-react";
import type { CloningWizardModalProps, WizardTab } from "./types";
import { getWizardTheme } from "./shared";
import { GibsonWizard } from "./GibsonWizard";
import { GoldenGateWizard } from "./GoldenGateWizard";
import { RestrictionLigationWizard } from "./RestrictionLigationWizard";
import { PcrSdmWizard } from "./PcrSdmWizard";
import { BatchCombinatorialWizard } from "./BatchCombinatorialWizard";

const WIZARD_TABS: Array<{
  id: WizardTab;
  label: string;
  subtitle: string;
  shortcut: string;
  badge?: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  {
    id: "gibson",
    label: "Gibson / HiFi",
    subtitle: "Seamless multi-fragment",
    shortcut: "1",
    Icon: Layers,
  },
  {
    id: "golden_gate",
    label: "Golden Gate",
    subtitle: "Potapov fidelity + domestication",
    shortcut: "2",
    badge: "Flagship",
    Icon: Sparkles,
  },
  {
    id: "restriction",
    label: "Restriction",
    subtitle: "Digest & T4 ligation",
    shortcut: "3",
    Icon: Scissors,
  },
  {
    id: "pcr_sdm",
    label: "PCR & SDM",
    subtitle: "Amplicons & codon mutations",
    shortcut: "4",
    Icon: FlaskConical,
  },
  {
    id: "batch",
    label: "Combinatorial Batch",
    subtitle: "Libraries & 96-well plates",
    shortcut: "5",
    Icon: Grid,
  },
];

export const CloningWizardModal: React.FC<CloningWizardModalProps> = ({
  isOpen,
  initialTab = "golden_gate",
  constructs,
  activeConstruct,
  theme,
  onClose,
  onConstructCreated,
  onBatchCreated,
  onCopyCli,
}) => {
  const t = getWizardTheme(theme);
  const [activeTab, setActiveTab] = useState<WizardTab>(initialTab);

  // Sync tab when modal opens or initialTab prop changes
  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  // Keyboard shortcuts: Esc to close, Alt+1..5 (or 1..5 outside text inputs) to switch tabs
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }

      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (e.key >= "1" && e.key <= "5" && (e.altKey || !isTyping)) {
        const idx = Number(e.key) - 1;
        const tab = WIZARD_TABS[idx];
        if (tab) {
          e.preventDefault();
          setActiveTab(tab.id);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const panelProps = {
    constructs,
    activeConstruct,
    theme,
    onClose,
    onConstructCreated,
    onBatchCreated,
    onCopyCli,
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 backdrop-blur-md cg-backdrop-in ${
        t.isDark ? "bg-black/75" : "bg-slate-900/45"
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="CrackGene Cloning Studio"
    >
      <div
        className={`relative flex flex-col w-full max-w-[1220px] h-[92vh] max-h-[880px] rounded-2xl border shadow-2xl overflow-hidden cg-modal-in ${t.modalBg}`}
        style={{
          boxShadow: t.isDark
            ? "0 25px 70px -12px rgba(0, 0, 0, 0.75), 0 0 0 1px rgba(255,255,255,0.06)"
            : "0 25px 60px -15px rgba(15, 23, 42, 0.25)",
        }}
      >
        {/* Header */}
        <div
          className={`shrink-0 border-b ${t.border} px-5 py-3.5 flex items-center justify-between gap-4 ${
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
              <h2 className={`text-sm font-semibold tracking-tight truncate ${t.textPrimary}`}>
                In-Silico Cloning &amp; Assembly Studio
              </h2>
              <p className={`text-[11px] truncate ${t.textMuted}`}>
                Live thermodynamic primer design, Potapov Golden Gate fidelity, silent domestication, and 96-well plate batch export.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`hidden md:inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[10px] ${
                t.isDark
                  ? "bg-white/[0.04] border-white/10 text-slate-400"
                  : "bg-white border-slate-200 text-slate-500"
              }`}
            >
              1–5 switch · Esc close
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
          {WIZARD_TABS.map(({ id, label, shortcut, badge, Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(id)}
                className={`group shrink-0 inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-all cursor-pointer ${
                  active
                    ? t.isDark
                      ? "bg-indigo-500/20 border-indigo-400/45 text-indigo-100 shadow-xs"
                      : "bg-indigo-50 border-indigo-300 text-indigo-800 shadow-2xs"
                    : t.isDark
                      ? "bg-transparent border-transparent text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
                      : "bg-transparent border-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <Icon
                  className={`w-3.5 h-3.5 ${
                    active
                      ? t.isDark
                        ? "text-indigo-300"
                        : "text-indigo-600"
                      : "opacity-70 group-hover:opacity-100"
                  }`}
                />
                <span>{label}</span>
                {badge && (
                  <span
                    className={`rounded-full px-1.5 py-0.2 text-[9px] font-semibold uppercase tracking-wide ${
                      t.isDark
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-emerald-100 text-emerald-800"
                    }`}
                  >
                    {badge}
                  </span>
                )}
                <kbd
                  className={`hidden sm:inline-block rounded px-1 font-mono text-[9px] ${
                    active
                      ? t.isDark
                        ? "bg-indigo-400/20 text-indigo-200"
                        : "bg-indigo-200/70 text-indigo-800"
                      : t.isDark
                        ? "bg-white/[0.06] text-slate-500"
                        : "bg-slate-200/70 text-slate-500"
                  }`}
                >
                  {shortcut}
                </kbd>
              </button>
            );
          })}
        </div>

        {/* Active Wizard Workspace (zero overflow: each wizard manages its own inner scroll + pinned footer) */}
        <div className="flex-1 min-h-0 overflow-hidden">
          {activeTab === "gibson" && <GibsonWizard {...panelProps} />}
          {activeTab === "golden_gate" && <GoldenGateWizard {...panelProps} />}
          {activeTab === "restriction" && <RestrictionLigationWizard {...panelProps} />}
          {activeTab === "pcr_sdm" && <PcrSdmWizard {...panelProps} />}
          {activeTab === "batch" && <BatchCombinatorialWizard {...panelProps} />}
        </div>
      </div>
    </div>
  );
};
