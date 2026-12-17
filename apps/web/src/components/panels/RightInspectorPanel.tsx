import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  CircleDashed,
  Clock,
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
import { ProteinPanel } from "./ProteinPanel";
import { HistoryDagPanel } from "./HistoryDagPanel";

interface TabDefinition {
  id: InspectorTab;
  label: string;
  shortLabel: string;
  Icon: React.ComponentType<{ className?: string }>;
}

const INSPECTOR_TABS: TabDefinition[] = [
  { id: "features", label: "Features", shortLabel: "Features", Icon: Layers },
  { id: "enzymes", label: "Enzymes", shortLabel: "Enzymes", Icon: Scissors },
  { id: "primers", label: "Primers", shortLabel: "Primers", Icon: Thermometer },
  { id: "verify", label: "Verify", shortLabel: "Verify", Icon: ShieldCheck },
  { id: "crispr", label: "CRISPR", shortLabel: "CRISPR", Icon: Crosshair },
  { id: "codon", label: "Codon Opt", shortLabel: "Codon", Icon: Cpu },
  { id: "gel", label: "Agarose Gel", shortLabel: "Gel", Icon: FlaskConical },
  { id: "protein", label: "Protein Studio", shortLabel: "Protein", Icon: Activity },
  { id: "history", label: "History", shortLabel: "History", Icon: GitBranch },
];

export const RightInspectorPanel: React.FC<RightInspectorPanelProps> = (
  props
) => {
  const { activeTab, onTabChange, construct, activeEnzymes, theme } = props;
  const p = getPanelPalette(theme);
  const [pendingGelEnzymes, setPendingGelEnzymes] = useState<string[] | null>(
    null
  );
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Keep visited tab panels mounted (using CSS `hidden`) so Sanger traces, custom gel lanes,
  // and codon optimization results survive tab switches.
  const [visitedTabs, setVisitedTabs] = useState<Set<InspectorTab>>(
    () => new Set([activeTab])
  );

  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(activeTab)) return prev;
      const next = new Set(prev);
      next.add(activeTab);
      return next;
    });
  }, [activeTab]);

  const verificationStatus =
    construct?.metadata.inventory?.sequenceVerified ?? "unverified";

  const handleSimulateDigestInGel = (enzymes: string[]) => {
    setPendingGelEnzymes(enzymes);
    onTabChange("gel");
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    const cols = 3;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const nextIdx = (idx + 1) % INSPECTOR_TABS.length;
      onTabChange(INSPECTOR_TABS[nextIdx].id);
      tabRefs.current[nextIdx]?.focus();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prevIdx = (idx - 1 + INSPECTOR_TABS.length) % INSPECTOR_TABS.length;
      onTabChange(INSPECTOR_TABS[prevIdx].id);
      tabRefs.current[prevIdx]?.focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextIdx = (idx + cols) % INSPECTOR_TABS.length;
      onTabChange(INSPECTOR_TABS[nextIdx].id);
      tabRefs.current[nextIdx]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prevIdx = (idx - cols + INSPECTOR_TABS.length) % INSPECTOR_TABS.length;
      onTabChange(INSPECTOR_TABS[prevIdx].id);
      tabRefs.current[prevIdx]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      onTabChange(INSPECTOR_TABS[0].id);
      tabRefs.current[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      const lastIdx = INSPECTOR_TABS.length - 1;
      onTabChange(INSPECTOR_TABS[lastIdx].id);
      tabRefs.current[lastIdx]?.focus();
    }
  };

  const renderBadge = (tabId: InspectorTab) => {
    if (tabId === "features" && construct && construct.features.length > 0) {
      return (
        <span
          className={`absolute top-1 right-1 rounded-full px-1 py-0 text-[10.5px] leading-tight font-mono tabular-nums ${
            activeTab === tabId
              ? p.isDark
                ? "bg-indigo-400/25 text-indigo-200"
                : "bg-indigo-100 text-indigo-800"
              : p.isDark
                ? "bg-white/[0.08] text-slate-300"
                : "bg-slate-200/90 text-slate-700"
          }`}
        >
          {construct.features.length}
        </span>
      );
    }
    if (tabId === "enzymes" && activeEnzymes.length > 0) {
      return (
        <span
          className={`absolute top-1 right-1 rounded-full px-1 py-0 text-[10.5px] leading-tight font-mono tabular-nums ${
            activeTab === tabId
              ? p.isDark
                ? "bg-cyan-500/20 text-cyan-200"
                : "bg-cyan-100 text-cyan-800"
              : p.isDark
                ? "bg-white/[0.08] text-slate-300"
                : "bg-slate-200/90 text-slate-700"
          }`}
        >
          {activeEnzymes.length}
        </span>
      );
    }
    if (tabId === "primers" && construct && construct.primers.length > 0) {
      return (
        <span
          className={`absolute top-1 right-1 rounded-full px-1 py-0 text-[10.5px] leading-tight font-mono tabular-nums ${
            activeTab === tabId
              ? p.isDark
                ? "bg-teal-400/25 text-teal-200"
                : "bg-teal-100 text-teal-800"
              : p.isDark
                ? "bg-white/[0.08] text-slate-300"
                : "bg-slate-200/90 text-slate-700"
          }`}
        >
          {construct.primers.length}
        </span>
      );
    }
    if (tabId === "verify") {
      if (!construct && (props.pendingContigTraces?.length ?? 0) > 0) {
        return (
          <span
            className={`absolute top-1 right-1 rounded-full px-1 py-0 text-[10.5px] leading-tight font-mono tabular-nums ${
              p.isDark ? "bg-cyan-500/20 text-cyan-200" : "bg-cyan-100 text-cyan-800"
            }`}
            title={`${props.pendingContigTraces?.length} Sanger trace(s) staged for contig assembly`}
          >
            {props.pendingContigTraces?.length}
          </span>
        );
      }
      // Color-blind-safe geometric status icon (never color-only dot)
      if (verificationStatus === "verified") {
        return (
          <span
            className={`absolute top-1 right-1 ${
              p.isDark ? "text-emerald-300" : "text-emerald-700"
            }`}
            title="Verification: Verified (100% match)"
            aria-label="Verified"
          >
            <CheckCircle2 className="h-3 w-3" />
          </span>
        );
      }
      if (verificationStatus === "mismatches") {
        return (
          <span
            className={`absolute top-1 right-1 ${
              p.isDark ? "text-rose-300" : "text-rose-700"
            }`}
            title="Verification: Mismatches detected"
            aria-label="Mismatches detected"
          >
            <AlertOctagon className="h-3 w-3" />
          </span>
        );
      }
      if (construct && construct.alignments.length > 0) {
        return (
          <span
            className={`absolute top-1 right-1 ${
              p.isDark ? "text-amber-300" : "text-amber-700"
            }`}
            title={`Verification: ${construct.alignments.length} attached trace(s), pending review`}
            aria-label="Pending verification review"
          >
            <Clock className="h-3 w-3" />
          </span>
        );
      }
      return (
        <span
          className={`absolute top-1 right-1 ${
            p.isDark ? "text-slate-500" : "text-slate-400"
          }`}
          title="Verification: Unverified"
          aria-label="Unverified"
        >
          <CircleDashed className="h-3 w-3" />
        </span>
      );
    }
    if (tabId === "history" && construct && construct.history.length > 0) {
      return (
        <span
          className={`absolute top-1 right-1 rounded-full px-1 py-0 text-[10.5px] leading-tight font-mono tabular-nums ${
            p.isDark
              ? "bg-white/[0.08] text-slate-300"
              : "bg-slate-200/90 text-slate-700"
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
      aria-label="Construct Inspector"
      className={`flex h-full w-full flex-col overflow-hidden border-l ${p.border} ${p.root}`}
    >
      {/* Stacked Icon + Readable Label Tab Rail (3x3 grid, zero truncation at 300–344px) */}
      <div className={`border-b ${p.border} ${p.surface} p-1.5`}>
        <div
          className="grid grid-cols-3 gap-1"
          role="tablist"
          aria-label="Inspector panels"
        >
          {INSPECTOR_TABS.map(({ id, label, shortLabel, Icon }, idx) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`inspector-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls={`inspector-panel-${id}`}
                tabIndex={isActive ? 0 : -1}
                title={label}
                onClick={() => onTabChange(id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={`relative flex flex-col items-center justify-center gap-0.5 rounded-md px-1 py-1.5 text-[11px] leading-tight font-medium tracking-[-0.01em] transition-all cursor-pointer ${
                  isActive
                    ? p.isDark
                      ? "bg-[#1A1E2B] text-white shadow-2xs ring-1 ring-white/15"
                      : "bg-white text-indigo-700 shadow-xs ring-1 ring-slate-300"
                    : p.isDark
                      ? "text-slate-400 hover:bg-white/[0.04] hover:text-slate-100"
                      : "text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
                }`}
              >
                <Icon
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isActive
                      ? p.isDark
                        ? "text-indigo-300"
                        : "text-indigo-700"
                      : ""
                  }`}
                />
                <span className="max-w-full truncate">{shortLabel}</span>
                {renderBadge(id)}
              </button>
            );
          })}
        </div>
      </div>

      {/* Persistent Mounted Tab Panels (visited tabs stay alive via `hidden` CSS) */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {!construct && activeTab !== "verify" && (
          <div className={`p-4 text-xs ${p.textMuted}`}>
            <p className="font-medium mb-1">No construct selected</p>
            <p>
              Open a plasmid from the Vault, or switch to{" "}
              <button
                type="button"
                onClick={() => onTabChange("verify")}
                className="underline font-medium cursor-pointer"
              >
                Verify → Make Contig
              </button>{" "}
              to assemble Sanger <code className="font-mono">.ab1</code> traces de novo.
            </p>
          </div>
        )}
        {visitedTabs.has("features") && construct && (
          <div
            id="inspector-panel-features"
            role="tabpanel"
            aria-labelledby="inspector-tab-features"
            className={activeTab === "features" ? "h-full cg-panel-fade" : "hidden"}
          >
            <FeaturesPanel {...props} construct={construct} />
          </div>
        )}
        {visitedTabs.has("enzymes") && construct && (
          <div
            id="inspector-panel-enzymes"
            role="tabpanel"
            aria-labelledby="inspector-tab-enzymes"
            className={activeTab === "enzymes" ? "h-full cg-panel-fade" : "hidden"}
          >
            <EnzymesPanel
              {...props}
              construct={construct}
              onSimulateDigestInGel={handleSimulateDigestInGel}
            />
          </div>
        )}
        {visitedTabs.has("primers") && construct && (
          <div
            id="inspector-panel-primers"
            role="tabpanel"
            aria-labelledby="inspector-tab-primers"
            className={activeTab === "primers" ? "h-full cg-panel-fade" : "hidden"}
          >
            <PrimersPanel {...props} construct={construct} />
          </div>
        )}
        {visitedTabs.has("verify") && (
          <div
            id="inspector-panel-verify"
            role="tabpanel"
            aria-labelledby="inspector-tab-verify"
            className={activeTab === "verify" ? "h-full cg-panel-fade" : "hidden"}
          >
            <VerificationPanel {...props} construct={construct} />
          </div>
        )}
        {visitedTabs.has("crispr") && construct && (
          <div
            id="inspector-panel-crispr"
            role="tabpanel"
            aria-labelledby="inspector-tab-crispr"
            className={activeTab === "crispr" ? "h-full cg-panel-fade" : "hidden"}
          >
            <CrisprPanel {...props} construct={construct} />
          </div>
        )}
        {visitedTabs.has("codon") && construct && (
          <div
            id="inspector-panel-codon"
            role="tabpanel"
            aria-labelledby="inspector-tab-codon"
            className={activeTab === "codon" ? "h-full cg-panel-fade" : "hidden"}
          >
            <CodonOptPanel {...props} construct={construct} />
          </div>
        )}
        {visitedTabs.has("gel") && construct && (
          <div
            id="inspector-panel-gel"
            role="tabpanel"
            aria-labelledby="inspector-tab-gel"
            className={activeTab === "gel" ? "h-full cg-panel-fade" : "hidden"}
          >
            <AgaroseGelPanel
              {...props}
              construct={construct}
              pendingGelEnzymes={pendingGelEnzymes}
              onClearPendingGelEnzymes={() => setPendingGelEnzymes(null)}
            />
          </div>
        )}
        {visitedTabs.has("protein") && construct && (
          <div
            id="inspector-panel-protein"
            role="tabpanel"
            aria-labelledby="inspector-tab-protein"
            className={activeTab === "protein" ? "h-full cg-panel-fade" : "hidden"}
          >
            <ProteinPanel {...props} construct={construct} />
          </div>
        )}
        {visitedTabs.has("history") && construct && (
          <div
            id="inspector-panel-history"
            role="tabpanel"
            aria-labelledby="inspector-tab-history"
            className={activeTab === "history" ? "h-full cg-panel-fade" : "hidden"}
          >
            <HistoryDagPanel {...props} construct={construct} />
          </div>
        )}
      </div>
    </aside>
  );
};
