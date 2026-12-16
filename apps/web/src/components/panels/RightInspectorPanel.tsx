import React, { useState } from "react";
import {
  Cpu,
  Crosshair,
  FlaskConical,
  GitBranch,
  Layers,
  Scissors,
  ShieldCheck,
  Thermometer,
} from "lucide-react";
import type { InspectorTab, RightInspectorPanelProps } from "./types";
import { getPanelPalette } from "./panelTheme";
import { FeaturesPanel } from "./FeaturesPanel";
import { EnzymesPanel } from "./EnzymesPanel";
import { PrimersPanel } from "./PrimersPanel";
import { VerificationPanel } from "./VerificationPanel";
import { CrisprPanel } from "./CrisprPanel";
import { CodonOptPanel } from "./CodonOptPanel";
import { AgaroseGelPanel } from "./AgaroseGelPanel";
import { HistoryDagPanel } from "./HistoryDagPanel";

interface TabDefinition {
  id: InspectorTab;
  label: string;
  shortLabel: string;
  Icon: React.ComponentType<{ className?: string }>;
}

const INSPECTOR_TABS: TabDefinition[] = [
  { id: "features", label: "Features", shortLabel: "Feat", Icon: Layers },
  { id: "enzymes", label: "Enzymes", shortLabel: "Enz", Icon: Scissors },
  { id: "primers", label: "Primers", shortLabel: "Prim", Icon: Thermometer },
  { id: "verify", label: "Verify", shortLabel: "Verify", Icon: ShieldCheck },
  { id: "crispr", label: "CRISPR", shortLabel: "CRISPR", Icon: Crosshair },
  { id: "codon", label: "Codon Opt", shortLabel: "Codon", Icon: Cpu },
  { id: "gel", label: "Agarose Gel", shortLabel: "Gel", Icon: FlaskConical },
  { id: "history", label: "History DAG", shortLabel: "DAG", Icon: GitBranch },
];

export const RightInspectorPanel: React.FC<RightInspectorPanelProps> = (
  props
) => {
  const { activeTab, onTabChange, construct, activeEnzymes, theme } = props;
  const p = getPanelPalette(theme);
  const [pendingGelEnzymes, setPendingGelEnzymes] = useState<string[] | null>(
    null
  );

  const verificationStatus =
    construct.metadata.inventory?.sequenceVerified ?? "unverified";

  const handleSimulateDigestInGel = (enzymes: string[]) => {
    setPendingGelEnzymes(enzymes);
    onTabChange("gel");
  };

  const renderBadge = (tabId: InspectorTab) => {
    if (tabId === "features" && construct.features.length > 0) {
      return (
        <span
          className={`rounded-full px-1 py-0 text-[9px] font-mono tabular-nums ${
            activeTab === tabId
              ? p.isDark
                ? "bg-indigo-400/25 text-indigo-200"
                : "bg-indigo-100 text-indigo-700"
              : p.isDark
                ? "bg-white/[0.07] text-slate-400"
                : "bg-slate-200/80 text-slate-600"
          }`}
        >
          {construct.features.length}
        </span>
      );
    }
    if (tabId === "enzymes" && activeEnzymes.length > 0) {
      return (
        <span
          className={`rounded-full px-1 py-0 text-[9px] font-mono tabular-nums ${
            p.isDark
              ? "bg-cyan-500/20 text-cyan-300"
              : "bg-cyan-100 text-cyan-700"
          }`}
        >
          {activeEnzymes.length}
        </span>
      );
    }
    if (tabId === "primers" && construct.primers.length > 0) {
      return (
        <span
          className={`rounded-full px-1 py-0 text-[9px] font-mono tabular-nums ${
            activeTab === tabId
              ? p.isDark
                ? "bg-teal-400/25 text-teal-200"
                : "bg-teal-100 text-teal-700"
              : p.isDark
                ? "bg-white/[0.07] text-slate-400"
                : "bg-slate-200/80 text-slate-600"
          }`}
        >
          {construct.primers.length}
        </span>
      );
    }
    if (tabId === "verify") {
      const dotColor =
        verificationStatus === "verified"
          ? "bg-emerald-400"
          : verificationStatus === "mismatches"
            ? "bg-rose-400"
            : construct.alignments.length > 0
              ? "bg-amber-400"
              : p.isDark
                ? "bg-slate-600"
                : "bg-slate-300";
      return (
        <span
          className={`h-1.5 w-1.5 rounded-full ${dotColor}`}
          title={`Verification: ${verificationStatus}`}
        />
      );
    }
    if (tabId === "history" && construct.history.length > 0) {
      return (
        <span
          className={`rounded-full px-1 py-0 text-[9px] font-mono tabular-nums ${
            p.isDark
              ? "bg-white/[0.07] text-slate-400"
              : "bg-slate-200/80 text-slate-600"
          }`}
        >
          {construct.history.length}
        </span>
      );
    }
    return null;
  };

  return (
    <aside
      className={`flex h-full w-full flex-col overflow-hidden border-l ${p.border} ${p.root}`}
    >
      {/* Compact Segmented Icon + Label Tab Rail (2x4 responsive grid for crisp zero-clipping pro layout) */}
      <div className={`border-b ${p.border} ${p.surface} p-1.5`}>
        <div className="grid grid-cols-4 gap-1" role="tablist" aria-label="Inspector panels">
          {INSPECTOR_TABS.map(({ id, label, shortLabel, Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={isActive}
                title={label}
                onClick={() => onTabChange(id)}
                className={`relative flex items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-[10.5px] font-medium transition-all ${
                  isActive
                    ? p.isDark
                      ? "bg-[#1A1E2B] text-white shadow-xs ring-1 ring-white/15"
                      : "bg-white text-indigo-700 shadow-2xs ring-1 ring-slate-200"
                    : p.isDark
                      ? "text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
                      : "text-slate-600 hover:bg-slate-200/60 hover:text-slate-900"
                }`}
              >
                <Icon
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isActive
                      ? p.isDark
                        ? "text-indigo-400"
                        : "text-indigo-600"
                      : ""
                  }`}
                />
                <span className="truncate">{shortLabel}</span>
                {renderBadge(id)}
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Contextual Panel Content (120ms GPU crossfade on tab change) */}
      <div className="min-h-0 flex-1 overflow-hidden">
        <div key={activeTab} className="h-full cg-panel-fade">
          {activeTab === "features" && <FeaturesPanel {...props} />}
          {activeTab === "enzymes" && (
            <EnzymesPanel
              {...props}
              onSimulateDigestInGel={handleSimulateDigestInGel}
            />
          )}
          {activeTab === "primers" && <PrimersPanel {...props} />}
          {activeTab === "verify" && <VerificationPanel {...props} />}
          {activeTab === "crispr" && <CrisprPanel {...props} />}
          {activeTab === "codon" && <CodonOptPanel {...props} />}
          {activeTab === "gel" && (
            <AgaroseGelPanel
              {...props}
              pendingGelEnzymes={pendingGelEnzymes}
              onClearPendingGelEnzymes={() => setPendingGelEnzymes(null)}
            />
          )}
          {activeTab === "history" && <HistoryDagPanel {...props} />}
        </div>
      </div>
    </aside>
  );
};
