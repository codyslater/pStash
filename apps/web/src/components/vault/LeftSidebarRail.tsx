import React from "react";
import { BookOpen, Dna, FlaskConical } from "lucide-react";
import type { LeftSidebarRailProps, SidebarTab } from "./types";
import { getRailTheme } from "./themeClasses";
import { VaultExplorer } from "./VaultExplorer";
import { OligoLibraryPanel } from "./OligoLibraryPanel";
import { LabNotesPanel } from "./LabNotesPanel";

export const LeftSidebarRail: React.FC<LeftSidebarRailProps> = ({
  activeTab,
  onTabChange,
  constructs,
  activeConstructId,
  oligos,
  notes,
  activeNoteId,
  theme,
  onSelectConstruct,
  onImportFiles,
  onCreateConstruct,
  onDeleteConstruct,
  onExportConstruct,
  onOpenMigrationWizard,
  onAddOligo,
  onDeleteOligo,
  onSelectNote,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  onOpenConstructByName,
}) => {
  const t = getRailTheme(theme);

  const tabs: ReadonlyArray<{
    id: SidebarTab;
    label: string;
    count: number;
    Icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: "vault", label: "Vault", count: constructs.length, Icon: Dna },
    { id: "oligos", label: "Oligos", count: oligos.length, Icon: FlaskConical },
    { id: "notes", label: "Notes", count: notes.length, Icon: BookOpen },
  ];

  return (
    <aside
      aria-label="Workspace sidebar"
      className={`flex h-full w-full min-w-0 flex-col overflow-hidden border-r select-none ${t.railBg}`}
    >
      {/* Sleek Segmented Rail Header */}
      <div className={`shrink-0 border-b px-2.5 py-2 ${t.headerBg}`}>
        <div
          role="tablist"
          aria-label="Sidebar sections"
          className={`grid grid-cols-3 gap-0.5 rounded-lg p-0.5 ${t.segmentedTrack}`}
        >
          {tabs.map(({ id, label, count, Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onTabChange(id)}
                className={`flex items-center justify-center gap-1 rounded-md px-1 py-1.5 text-[11px] font-medium transition-all cursor-pointer ${
                  isActive ? t.segmentedActive : t.segmentedInactive
                }`}
              >
                <Icon className="h-3 w-3 shrink-0" />
                <span>{label}</span>
                <span
                  className={`rounded-full px-1 py-0 font-mono text-[9px] leading-4 tabular-nums transition-colors ${
                    isActive ? t.countBadgeActive : t.countBadge
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Panel Content */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {activeTab === "vault" && (
          <VaultExplorer
            constructs={constructs}
            activeConstructId={activeConstructId}
            theme={theme}
            onSelectConstruct={onSelectConstruct}
            onImportFiles={onImportFiles}
            onCreateConstruct={onCreateConstruct}
            onDeleteConstruct={onDeleteConstruct}
            onExportConstruct={onExportConstruct}
            onOpenMigrationWizard={onOpenMigrationWizard}
          />
        )}

        {activeTab === "oligos" && (
          <OligoLibraryPanel
            oligos={oligos}
            constructs={constructs}
            theme={theme}
            onAddOligo={onAddOligo}
            onDeleteOligo={onDeleteOligo}
            onOpenConstructByName={onOpenConstructByName}
          />
        )}

        {activeTab === "notes" && (
          <LabNotesPanel
            notes={notes}
            activeNoteId={activeNoteId}
            constructs={constructs}
            theme={theme}
            onSelectNote={onSelectNote}
            onCreateNote={onCreateNote}
            onUpdateNote={onUpdateNote}
            onDeleteNote={onDeleteNote}
            onOpenConstructByName={onOpenConstructByName}
          />
        )}
      </div>
    </aside>
  );
};
