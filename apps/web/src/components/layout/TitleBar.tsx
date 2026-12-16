import React from "react";
import {
  CircleDot,
  Columns2,
  Command,
  Dna,
  GitMerge,
  Minus,
  Moon,
  PanelLeft,
  PanelRight,
  Plus,
  Radio,
  Redo2,
  Settings,
  Sun,
  Terminal,
  Undo2,
  X,
} from "lucide-react";
import {
  type MapMode,
  type ViewMode,
  useWorkbenchStore,
} from "../../store/workbench-store";

const isTauriEnv =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const TitleBar: React.FC = () => {
  const constructs = useWorkbenchStore((s) => s.constructs);
  const openTabIds = useWorkbenchStore((s) => s.openTabIds);
  const activeConstructId = useWorkbenchStore((s) => s.activeConstructId);
  const dirtyConstructIds = useWorkbenchStore((s) => s.dirtyConstructIds);
  const viewMode = useWorkbenchStore((s) => s.viewMode);
  const mapMode = useWorkbenchStore((s) => s.mapMode);
  const theme = useWorkbenchStore((s) => s.theme);
  const leftSidebarOpen = useWorkbenchStore((s) => s.leftSidebarOpen);
  const rightInspectorOpen = useWorkbenchStore((s) => s.rightInspectorOpen);
  const terminalOpen = useWorkbenchStore((s) => s.terminalOpen);
  const wsBridgeStatus = useWorkbenchStore((s) => s.wsBridgeStatus);
  const canUndo = useWorkbenchStore((s) => s.undoStack.length > 0);
  const canRedo = useWorkbenchStore((s) => s.redoStack.length > 0);

  const selectConstruct = useWorkbenchStore((s) => s.selectConstruct);
  const closeTab = useWorkbenchStore((s) => s.closeTab);
  const createNewConstruct = useWorkbenchStore((s) => s.createNewConstruct);
  const setViewMode = useWorkbenchStore((s) => s.setViewMode);
  const setMapMode = useWorkbenchStore((s) => s.setMapMode);
  const toggleTheme = useWorkbenchStore((s) => s.toggleTheme);
  const setLeftSidebarOpen = useWorkbenchStore((s) => s.setLeftSidebarOpen);
  const setRightInspectorOpen = useWorkbenchStore((s) => s.setRightInspectorOpen);
  const setTerminalOpen = useWorkbenchStore((s) => s.setTerminalOpen);
  const setCommandPaletteOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen);
  const setSettingsOpen = useWorkbenchStore((s) => s.setSettingsOpen);
  const openWizard = useWorkbenchStore((s) => s.openWizard);
  const undo = useWorkbenchStore((s) => s.undo);
  const redo = useWorkbenchStore((s) => s.redo);

  const isDark = theme === "dark";
  const openTabs = openTabIds
    .map((id) => constructs.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const viewOptions: Array<{ id: ViewMode; label: string }> = [
    { id: "map", label: "Map" },
    { id: "split", label: "Split" },
    { id: "sequence", label: "Sequence" },
  ];

  const mapOptions: Array<{ id: MapMode; label: string; icon: React.ReactNode }> = [
    { id: "circular", label: "Circular", icon: <CircleDot className="w-3.5 h-3.5" /> },
    { id: "linear", label: "Linear", icon: <Minus className="w-3.5 h-3.5" /> },
  ];

  return (
    <header
      data-tauri-drag-region
      className={`h-11 shrink-0 flex items-center gap-2 border-b px-2.5 select-none transition-colors ${
        isTauriEnv ? "pl-[76px]" : "pl-2.5"
      } ${
        isDark
          ? "bg-[#10131C]/95 border-white/[0.07] text-slate-200"
          : "bg-[#F8FAFC]/95 border-slate-200/90 text-slate-800"
      }`}
    >
      {/* Left: Brand & Sidebar Toggle */}
      <div className="flex items-center gap-1.5 shrink-0" data-no-drag>
        <div className="flex items-center gap-1.5 pr-1">
          <div className="w-6 h-6 rounded-md bg-gradient-to-br from-indigo-500 via-cyan-500 to-emerald-400 p-[1px] shadow-sm shadow-indigo-500/20">
            <div
              className={`w-full h-full rounded-[5px] flex items-center justify-center ${
                isDark ? "bg-[#0B0D12]" : "bg-white"
              }`}
            >
              <Dna className="w-3.5 h-3.5 text-cyan-400" />
            </div>
          </div>
          <span className="text-[13px] font-semibold tracking-tight hidden xl:inline">
            CrackGene
          </span>
        </div>

        <button
          type="button"
          onClick={() => setLeftSidebarOpen(!leftSidebarOpen)}
          title="Toggle Vault Sidebar"
          className={`p-1.5 rounded-md transition-colors ${
            leftSidebarOpen
              ? isDark
                ? "bg-white/[0.08] text-slate-100"
                : "bg-slate-200/80 text-slate-900"
              : isDark
                ? "text-slate-400 hover:bg-white/[0.06] hover:text-slate-200"
                : "text-slate-500 hover:bg-slate-200/60 hover:text-slate-800"
          }`}
        >
          <PanelLeft className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Center-Left: Open Construct Tabs */}
      <div
        data-no-drag
        className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar py-1"
      >
        {openTabs.map((construct) => {
          const isActive = construct.id === activeConstructId;
          const isDirty = dirtyConstructIds.includes(construct.id);
          const verifyStatus = construct.metadata.inventory?.sequenceVerified;
          return (
            <div
              key={construct.id}
              onClick={() => selectConstruct(construct.id)}
              role="tab"
              aria-selected={isActive}
              className={`group flex items-center gap-1.5 h-7 pl-2.5 pr-1.5 rounded-md text-xs font-medium cursor-pointer shrink-0 max-w-[190px] border transition-all ${
                isActive
                  ? isDark
                    ? "bg-[#1A1E2B] border-white/[0.12] text-slate-100 shadow-sm"
                    : "bg-white border-slate-300/80 text-slate-900 shadow-xs"
                  : isDark
                    ? "bg-transparent border-transparent text-slate-400 hover:bg-white/[0.04] hover:text-slate-200"
                    : "bg-transparent border-transparent text-slate-500 hover:bg-slate-200/60 hover:text-slate-800"
              }`}
            >
              {construct.topology === "circular" ? (
                <CircleDot
                  className={`w-3 h-3 shrink-0 ${
                    isActive ? "text-cyan-400" : "text-slate-500"
                  }`}
                />
              ) : (
                <Minus
                  className={`w-3 h-3 shrink-0 ${
                    isActive ? "text-indigo-400" : "text-slate-500"
                  }`}
                />
              )}
              <span className="truncate">{construct.name}</span>

              {verifyStatus === "verified" && (
                <span
                  title="Sequence Verified"
                  className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"
                />
              )}
              {verifyStatus === "mismatches" && (
                <span
                  title="Sequencing Mismatches Detected"
                  className="w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0"
                />
              )}
              {isDirty && (
                <span
                  title="Modified in session"
                  className="w-1.5 h-1.5 rounded-full bg-indigo-400 shrink-0"
                />
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(construct.id);
                }}
                title={`Close ${construct.name}`}
                className={`ml-0.5 p-0.5 rounded opacity-60 group-hover:opacity-100 transition-opacity ${
                  isDark ? "hover:bg-white/10" : "hover:bg-slate-200"
                }`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => createNewConstruct()}
          title="New Construct"
          className={`p-1 rounded-md shrink-0 transition-colors ${
            isDark
              ? "text-slate-400 hover:bg-white/[0.06] hover:text-slate-200"
              : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
          }`}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Right Controls */}
      <div className="flex items-center gap-1.5 shrink-0" data-no-drag>
        {/* Undo / Redo */}
        <div className="hidden lg:flex items-center gap-0.5 mr-0.5">
          <button
            type="button"
            disabled={!canUndo}
            onClick={undo}
            title="Undo (Cmd+Z)"
            className={`p-1.5 rounded-md transition-colors disabled:opacity-30 disabled:pointer-events-none ${
              isDark
                ? "text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
                : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
            }`}
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={redo}
            title="Redo (Cmd+Shift+Z)"
            className={`p-1.5 rounded-md transition-colors disabled:opacity-30 disabled:pointer-events-none ${
              isDark
                ? "text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
                : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
            }`}
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* View Mode Segmented Control (GPU-composited sliding active pill) */}
        <div
          className={`relative grid grid-cols-3 p-0.5 rounded-lg border text-[11px] font-medium ${
            isDark
              ? "bg-[#0B0D12] border-white/[0.08]"
              : "bg-slate-200/60 border-slate-300/60"
          }`}
        >
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-md transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
              isDark
                ? "bg-[#1A1E2B] shadow-xs"
                : "bg-white shadow-xs"
            }`}
            style={{
              transform: `translateX(${Math.max(
                0,
                viewOptions.findIndex((o) => o.id === viewMode),
              ) * 100}%)`,
            }}
          />
          {viewOptions.map((opt) => {
            const active = viewMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setViewMode(opt.id)}
                title={`${opt.label} View`}
                className={`relative z-10 px-2 py-1 rounded-md transition-colors flex items-center justify-center gap-1 cursor-pointer ${
                  active
                    ? isDark
                      ? "text-slate-100"
                      : "text-slate-900"
                    : isDark
                      ? "text-slate-400 hover:text-slate-200"
                      : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {opt.id === "split" && <Columns2 className="w-3 h-3" />}
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>

        {/* Map Mode Switch (Circular / Linear) with sliding pill */}
        {viewMode !== "sequence" && (
          <div
            className={`relative hidden sm:grid grid-cols-2 p-0.5 rounded-lg border ${
              isDark
                ? "bg-[#0B0D12] border-white/[0.08]"
                : "bg-slate-200/60 border-slate-300/60"
            }`}
          >
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/2)] rounded-md transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                isDark ? "bg-[#1A1E2B]" : "bg-white shadow-xs"
              }`}
              style={{
                transform: `translateX(${mapMode === "linear" ? 100 : 0}%)`,
              }}
            />
            {mapOptions.map((opt) => {
              const active = mapMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMapMode(opt.id)}
                  title={`${opt.label} Map`}
                  className={`relative z-10 p-1 rounded-md transition-colors flex items-center justify-center cursor-pointer ${
                    active
                      ? isDark
                        ? "text-cyan-300"
                        : "text-cyan-700"
                      : isDark
                        ? "text-slate-400 hover:text-slate-200"
                        : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  {opt.icon}
                </button>
              );
            })}
          </div>
        )}

        {/* Quick Clone Wizard CTA */}
        <button
          type="button"
          onClick={() => openWizard()}
          className="cg-press h-7 px-2.5 rounded-md text-xs font-medium flex items-center gap-1.5 bg-indigo-500 hover:bg-indigo-400 text-white shadow-sm shadow-indigo-500/25 cursor-pointer"
        >
          <GitMerge className="w-3.5 h-3.5" />
          <span>Clone</span>
        </button>

        {/* Cmd+K Command Palette Trigger Pill */}
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          title="Command Palette (Cmd+K)"
          className={`h-7 px-2 rounded-md border text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
            isDark
              ? "bg-[#0B0D12] border-white/[0.09] text-slate-400 hover:border-white/20 hover:text-slate-200"
              : "bg-white border-slate-300/80 text-slate-500 hover:border-slate-400 hover:text-slate-800"
          }`}
        >
          <Command className="w-3 h-3" />
          <span className="hidden md:inline">Search</span>
          <kbd
            className={`px-1 py-0.2 rounded text-[10px] font-mono ${
              isDark ? "bg-white/[0.07] text-slate-300" : "bg-slate-100 text-slate-600"
            }`}
          >
            ⌘K
          </kbd>
        </button>

        {/* Live Bridge Status Pill */}
        {wsBridgeStatus === "connected" && (
          <span
            title="Connected to local CrackGene CLI / MCP live bridge"
            className="hidden xl:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-500/25"
          >
            <Radio className="w-2.5 h-2.5 animate-pulse" />
            Live
          </span>
        )}

        {/* Terminal Drawer Toggle */}
        <button
          type="button"
          onClick={() => setTerminalOpen(!terminalOpen)}
          title="Bio Console & Shell (Ctrl+`)"
          className={`cg-press p-1.5 rounded-md ${
            terminalOpen
              ? isDark
                ? "bg-cyan-500/20 text-cyan-300"
                : "bg-cyan-100 text-cyan-800"
              : isDark
                ? "text-slate-400 hover:bg-white/[0.06] hover:text-slate-200"
                : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
          }`}
        >
          <Terminal className="w-3.5 h-3.5" />
        </button>

        {/* Theme Toggle */}
        <button
          type="button"
          onClick={toggleTheme}
          title={`Switch to ${isDark ? "Light" : "Dark"} Mode`}
          className={`cg-press p-1.5 rounded-md ${
            isDark
              ? "text-slate-400 hover:bg-white/[0.06] hover:text-amber-300"
              : "text-slate-500 hover:bg-slate-200/70 hover:text-indigo-600"
          }`}
        >
          {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
        </button>

        {/* Settings */}
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          title="Settings & AI Agent Setup"
          className={`p-1.5 rounded-md transition-colors ${
            isDark
              ? "text-slate-400 hover:bg-white/[0.06] hover:text-slate-100"
              : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
          }`}
        >
          <Settings className="w-3.5 h-3.5" />
        </button>

        {/* Inspector Toggle */}
        <button
          type="button"
          onClick={() => setRightInspectorOpen(!rightInspectorOpen)}
          title="Toggle Right Inspector"
          className={`p-1.5 rounded-md transition-colors ${
            rightInspectorOpen
              ? isDark
                ? "bg-white/[0.08] text-slate-100"
                : "bg-slate-200/80 text-slate-900"
              : isDark
                ? "text-slate-400 hover:bg-white/[0.06] hover:text-slate-200"
                : "text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
          }`}
        >
          <PanelRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
};
