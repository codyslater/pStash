import React, { useId, useRef } from "react";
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
  defaultPolymerase,
  onSelectConstruct,
  onSelectConstructRange,
  onImportFiles,
  onCreateConstruct,
  onDeleteConstruct,
  onRenameConstruct,
  onDuplicateConstruct,
  onToggleTopology,
  onExportConstruct,
  onOpenMigrationWizard,
  vaultFolderPath,
  diskSourcesByConstructId,
  onOpenVaultFolder,
  onSaveConstructToDisk,
  onAddOligo,
  onDeleteOligo,
  onSelectNote,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  onOpenConstructByName,
  registryEntities,
  onOpenRegistryEntity,
  onOpenOrderPlanner,
}) => {
  const t = getRailTheme(theme);
  const idPrefix = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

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
          {tabs.map(({ id, label, count, Icon }, idx) => {
            const isActive = activeTab === id;
            const tabId = `${idPrefix}-tab-${id}`;
            const panelId = `${idPrefix}-panel-${id}`;
            return (
              <button
                key={id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={tabId}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls={panelId}
                tabIndex={isActive ? 0 : -1}
                onClick={() => onTabChange(id)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight") {
                    e.preventDefault();
                    const nextIdx = (idx + 1) % tabs.length;
                    onTabChange(tabs[nextIdx].id);
                    tabRefs.current[nextIdx]?.focus();
                  } else if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    const prevIdx = (idx - 1 + tabs.length) % tabs.length;
                    onTabChange(tabs[prevIdx].id);
                    tabRefs.current[prevIdx]?.focus();
                  } else if (e.key === "Home") {
                    e.preventDefault();
                    onTabChange(tabs[0].id);
                    tabRefs.current[0]?.focus();
                  } else if (e.key === "End") {
                    e.preventDefault();
                    const lastIdx = tabs.length - 1;
                    onTabChange(tabs[lastIdx].id);
                    tabRefs.current[lastIdx]?.focus();
                  }
                }}
                className={`flex items-center justify-center gap-1 rounded-md px-1 py-1.5 text-[11px] font-medium tracking-[-0.01em] transition-all cursor-pointer ${
                  isActive ? t.segmentedActive : t.segmentedInactive
                }`}
              >
                <Icon className="h-3 w-3 shrink-0" />
                <span>{label}</span>
                <span
                  className={`rounded px-1 py-0 font-mono text-[10.5px] leading-4 tabular-nums transition-colors ${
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
      <div
        role="tabpanel"
        id={`${idPrefix}-panel-${activeTab}`}
        aria-labelledby={`${idPrefix}-tab-${activeTab}`}
        className="min-h-0 flex-1 overflow-hidden"
      >
        {activeTab === "vault" && (
          <VaultExplorer
            constructs={constructs}
            activeConstructId={activeConstructId}
            theme={theme}
            onSelectConstruct={onSelectConstruct}
            onSelectConstructRange={onSelectConstructRange}
            onImportFiles={onImportFiles}
            onCreateConstruct={onCreateConstruct}
            onDeleteConstruct={onDeleteConstruct}
            onRenameConstruct={onRenameConstruct}
            onDuplicateConstruct={onDuplicateConstruct}
            onToggleTopology={onToggleTopology}
            onExportConstruct={onExportConstruct}
            onOpenMigrationWizard={onOpenMigrationWizard}
            vaultFolderPath={vaultFolderPath}
            diskSourcesByConstructId={diskSourcesByConstructId}
            onOpenVaultFolder={onOpenVaultFolder}
            onSaveConstructToDisk={onSaveConstructToDisk}
          />
        )}

        {activeTab === "oligos" && (
          <OligoLibraryPanel
            oligos={oligos}
            constructs={constructs}
            theme={theme}
            defaultPolymerase={defaultPolymerase}
            onAddOligo={onAddOligo}
            onDeleteOligo={onDeleteOligo}
            onOpenConstructByName={onOpenConstructByName}
            onOpenOrderPlanner={onOpenOrderPlanner}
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
            registryEntities={registryEntities}
            onOpenRegistryEntity={onOpenRegistryEntity}
          />
        )}
      </div>
    </aside>
  );
};
