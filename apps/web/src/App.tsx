import React, { useEffect, useMemo } from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import {
  type SyncEvent,
  reverseComplement,
  sliceCircular,
} from "@crackgene/bio-core";
import { useWorkbenchStore } from "./store/workbench-store";
import { useConstructCutSites } from "./workers/useBioWorker";
import { SelectionHud, SplitWorkbench, TitleBar } from "./components/layout";
import { CommandPalette } from "./components/command";
import { TerminalDrawer } from "./components/terminal";
import { MigrationWizardModal, SettingsModal } from "./components/settings";
import { LeftSidebarRail } from "./components/vault";
import { RightInspectorPanel } from "./components/panels";
import { CloningWizardModal } from "./components/wizards";

const WS_BRIDGE_URL = "ws://127.0.0.1:47821";

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

export function App() {
  const constructs = useWorkbenchStore((s) => s.constructs);
  const activeConstructId = useWorkbenchStore((s) => s.activeConstructId);
  const selection = useWorkbenchStore((s) => s.selection);
  const theme = useWorkbenchStore((s) => s.theme);
  const activeEnzymes = useWorkbenchStore((s) => s.activeEnzymes);
  const customFeatures = useWorkbenchStore((s) => s.customFeatures);
  const customEnzymeSets = useWorkbenchStore((s) => s.customEnzymeSets);
  const oligos = useWorkbenchStore((s) => s.oligos);
  const notes = useWorkbenchStore((s) => s.notes);
  const activeNoteId = useWorkbenchStore((s) => s.activeNoteId);

  const leftSidebarOpen = useWorkbenchStore((s) => s.leftSidebarOpen);
  const rightInspectorOpen = useWorkbenchStore((s) => s.rightInspectorOpen);
  const rightInspectorTab = useWorkbenchStore((s) => s.rightInspectorTab);
  const sidebarTab = useWorkbenchStore((s) => s.sidebarTab);
  const wizardState = useWorkbenchStore((s) => s.wizardState);
  const toasts = useWorkbenchStore((s) => s.toasts);

  const selectConstruct = useWorkbenchStore((s) => s.selectConstruct);
  const openConstructByName = useWorkbenchStore((s) => s.openConstructByName);
  const selectRange = useWorkbenchStore((s) => s.selectRange);
  const setActiveEnzymes = useWorkbenchStore((s) => s.setActiveEnzymes);
  const setRightInspectorTab = useWorkbenchStore((s) => s.setRightInspectorTab);
  const setSidebarTab = useWorkbenchStore((s) => s.setSidebarTab);
  const updateConstruct = useWorkbenchStore((s) => s.updateConstruct);
  const addConstruct = useWorkbenchStore((s) => s.addConstruct);
  const addConstructsBatch = useWorkbenchStore((s) => s.addConstructsBatch);
  const createNewConstruct = useWorkbenchStore((s) => s.createNewConstruct);
  const deleteConstruct = useWorkbenchStore((s) => s.deleteConstruct);
  const addPrimerToActive = useWorkbenchStore((s) => s.addPrimerToActive);
  const addOligo = useWorkbenchStore((s) => s.addOligo);
  const deleteOligo = useWorkbenchStore((s) => s.deleteOligo);
  const selectNote = useWorkbenchStore((s) => s.selectNote);
  const createNote = useWorkbenchStore((s) => s.createNote);
  const updateNote = useWorkbenchStore((s) => s.updateNote);
  const deleteNote = useWorkbenchStore((s) => s.deleteNote);
  const importFiles = useWorkbenchStore((s) => s.importFiles);
  const exportConstruct = useWorkbenchStore((s) => s.exportConstruct);
  const setMigrationWizardOpen = useWorkbenchStore((s) => s.setMigrationWizardOpen);
  const closeWizard = useWorkbenchStore((s) => s.closeWizard);
  const dismissToast = useWorkbenchStore((s) => s.dismissToast);
  const copyToClipboard = useWorkbenchStore((s) => s.copyToClipboard);
  const addToast = useWorkbenchStore((s) => s.addToast);
  const rotateActiveOrigin = useWorkbenchStore((s) => s.rotateActiveOrigin);

  const activeConstruct = useMemo(
    () => constructs.find((c) => c.id === activeConstructId) ?? null,
    [constructs, activeConstructId],
  );

  // Off-thread restriction site scanning via Bio Web Worker (graceful fallback)
  const { cutSites } = useConstructCutSites(activeConstruct, activeEnzymes);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const store = useWorkbenchStore.getState();

      // Cmd+K / Ctrl+K -> Command Palette
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        store.setCommandPaletteOpen(!store.commandPaletteOpen);
        return;
      }

      // Ctrl+` -> Terminal / Bio Console Drawer
      if (e.ctrlKey && (e.key === "`" || e.code === "Backquote")) {
        e.preventDefault();
        store.setTerminalOpen(!store.terminalOpen);
        return;
      }

      // Cmd+E -> Split View Toggle
      if (mod && e.key.toLowerCase() === "e" && !isEditableElement(e.target)) {
        e.preventDefault();
        store.toggleSplitView();
        return;
      }

      // Cmd+1 / Cmd+2 / Cmd+3 -> View Modes (Map / Split / Sequence)
      if (mod && !e.shiftKey && !e.altKey && !isEditableElement(e.target)) {
        if (e.key === "1") {
          e.preventDefault();
          store.setViewMode("map");
          return;
        }
        if (e.key === "2") {
          e.preventDefault();
          store.setViewMode("split");
          return;
        }
        if (e.key === "3") {
          e.preventDefault();
          store.setViewMode("sequence");
          return;
        }
      }

      // Cmd+Shift+C -> Copy Reverse Complement of active selection
      if (
        mod &&
        e.shiftKey &&
        e.key.toLowerCase() === "c" &&
        !isEditableElement(e.target)
      ) {
        const active = store.constructs.find(
          (c) => c.id === store.activeConstructId,
        );
        if (active && store.selection) {
          e.preventDefault();
          const wraps =
            store.selection.wrapsOrigin ??
            store.selection.start > store.selection.end;
          const seq = wraps
            ? sliceCircular(
                active.sequence,
                store.selection.start,
                store.selection.end,
              )
            : active.sequence.slice(store.selection.start, store.selection.end);
          if (seq) {
            store.copyToClipboard(
              reverseComplement(seq),
              `${seq.length} bp RevComp`,
            );
          }
        }
        return;
      }

      // Cmd+Z / Cmd+Shift+Z -> Undo / Redo (when not typing in a text field)
      if (mod && e.key.toLowerCase() === "z" && !isEditableElement(e.target)) {
        e.preventDefault();
        if (e.shiftKey) {
          store.redo();
        } else {
          store.undo();
        }
        return;
      }

      // Escape -> Close modals or clear selection
      if (e.key === "Escape") {
        if (store.commandPaletteOpen) {
          store.setCommandPaletteOpen(false);
        } else if (store.settingsOpen) {
          store.setSettingsOpen(false);
        } else if (store.migrationWizardOpen) {
          store.setMigrationWizardOpen(false);
        } else if (store.wizardState.isOpen) {
          store.closeWizard();
        } else if (store.selection && !isEditableElement(e.target)) {
          store.setSelection(null);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Live WebSocket bridge listener (ws://127.0.0.1:47821) for Wave 4 Desktop / CLI / MCP live sync
  // Connects automatically inside CrackGene Desktop (Tauri) or when explicitly enabled via ?live=1 / localStorage,
  // avoiding spurious ERR_CONNECTION_REFUSED console errors in standalone browser sessions.
  useEffect(() => {
    if (typeof WebSocket === "undefined" || typeof window === "undefined") return;
    const isTauri = "__TAURI_INTERNALS__" in window;
    const params = new URLSearchParams(window.location.search);
    const liveParam = params.get("live");
    const wsOverride = params.get("ws");
    const liveOptIn =
      isTauri ||
      liveParam === "1" ||
      liveParam === "true" ||
      Boolean(wsOverride) ||
      window.localStorage.getItem("crackgene.liveBridge") === "true";

    if (!liveOptIn) return;

    const targetUrl = wsOverride || WS_BRIDGE_URL;
    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let closedByCleanup = false;
    let backoffMs = 3000;

    const connect = () => {
      if (closedByCleanup) return;
      try {
        ws = new WebSocket(targetUrl);
      } catch {
        return;
      }

      ws.onopen = () => {
        backoffMs = 3000;
        useWorkbenchStore.getState().setWsBridgeStatus("connected");
      };

      ws.onmessage = (event) => {
        try {
          const parsed = JSON.parse(String(event.data)) as SyncEvent;
          if (parsed && typeof parsed.type === "string") {
            useWorkbenchStore.getState().handleSyncEvent(parsed);
          }
        } catch {
          // Ignore malformed payloads
        }
      };

      ws.onclose = () => {
        useWorkbenchStore.getState().setWsBridgeStatus("disconnected");
        if (!closedByCleanup) {
          retryTimer = setTimeout(connect, backoffMs);
          backoffMs = Math.min(30000, Math.round(backoffMs * 1.6));
        }
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    // Delay initial connection slightly so startup render is instant
    const bootTimer = setTimeout(connect, 1200);

    return () => {
      closedByCleanup = true;
      clearTimeout(bootTimer);
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, []);

  const isDark = theme === "dark";

  return (
    <div
      className={`h-screen w-screen flex flex-col overflow-hidden transition-colors ${
        isDark ? "bg-[#0B0D12] text-slate-100" : "bg-[#FFFFFF] text-slate-900"
      }`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          // Let dedicated dropzones (VaultExplorer / VerificationPanel / MigrationWizard) handle their own drops
          if (e.defaultPrevented) return;
          e.preventDefault();
          void importFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Top Unified macOS Overlay TitleBar */}
      <TitleBar />

      {/* Main 3-Pane IDE Workbench */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Collapsible Rail: Vault / Oligos / Mini-ELN Lab Notes */}
        {leftSidebarOpen && (
          <aside
            className={`w-[276px] shrink-0 h-full border-r overflow-hidden flex flex-col ${
              isDark
                ? "bg-[#12151E] border-white/[0.07]"
                : "bg-[#F8FAFC] border-slate-200"
            }`}
          >
            <LeftSidebarRail
              activeTab={sidebarTab}
              onTabChange={setSidebarTab}
              constructs={constructs}
              activeConstructId={activeConstructId}
              oligos={oligos}
              notes={notes}
              activeNoteId={activeNoteId}
              theme={theme}
              onSelectConstruct={selectConstruct}
              onImportFiles={(files) => void importFiles(files)}
              onCreateConstruct={() => {
                createNewConstruct();
              }}
              onDeleteConstruct={deleteConstruct}
              onExportConstruct={exportConstruct}
              onOpenMigrationWizard={() => setMigrationWizardOpen(true)}
              onAddOligo={addOligo}
              onDeleteOligo={deleteOligo}
              onSelectNote={selectNote}
              onCreateNote={createNote}
              onUpdateNote={updateNote}
              onDeleteNote={deleteNote}
              onOpenConstructByName={openConstructByName}
            />
          </aside>
        )}

        {/* Center Workbench: Synchronized Map + Sequence + Slide-Up Bio Console + Selection HUD */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <SplitWorkbench construct={activeConstruct} cutSites={cutSites} />
          <TerminalDrawer activeConstruct={activeConstruct} />
          <SelectionHud construct={activeConstruct} />
        </main>

        {/* Right Contextual Inspector Panel (8 Bio Analysis Tabs) */}
        {rightInspectorOpen && activeConstruct && (
          <aside
            className={`w-[344px] shrink-0 h-full border-l overflow-hidden flex flex-col ${
              isDark
                ? "bg-[#12151E] border-white/[0.07]"
                : "bg-[#F8FAFC] border-slate-200"
            }`}
          >
            <RightInspectorPanel
              activeTab={rightInspectorTab}
              onTabChange={setRightInspectorTab}
              construct={activeConstruct}
              allConstructs={constructs}
              oligos={oligos}
              selection={selection}
              theme={theme}
              activeEnzymes={activeEnzymes}
              customFeatures={customFeatures}
              customEnzymeSets={customEnzymeSets}
              onSelectRange={(start, end) => selectRange(start, end, start > end, true)}
              onUpdateConstruct={(updated) => updateConstruct(updated, "Inspector update")}
              onSelectEnzymes={setActiveEnzymes}
              onAddPrimer={addPrimerToActive}
              onOpenConstruct={selectConstruct}
              onCopyCli={(cmd) => copyToClipboard(cmd, "CLI command")}
              onRotateOrigin={rotateActiveOrigin}
            />
          </aside>
        )}
      </div>

      {/* Overlays & Modals */}
      <CommandPalette activeConstruct={activeConstruct} cutSites={cutSites} />

      <CloningWizardModal
        isOpen={wizardState.isOpen}
        initialTab={wizardState.tab}
        constructs={constructs}
        activeConstruct={activeConstruct}
        theme={theme}
        onClose={closeWizard}
        onConstructCreated={(construct, primers) => {
          addConstruct(construct, true);
          if (primers && primers.length > 0) {
            for (const p of primers) addOligo(p);
          }
          addToast({
            kind: "success",
            title: `Assembled ${construct.name}`,
            description: `${construct.sequence.length.toLocaleString()} bp${
              primers?.length ? ` · +${primers.length} primers` : ""
            }`,
          });
          closeWizard();
        }}
        onBatchCreated={(batchConstructs, batchPrimers) => {
          addConstructsBatch(batchConstructs, batchPrimers);
          addToast({
            kind: "success",
            title: `Generated ${batchConstructs.length} library constructs`,
            description: `${batchPrimers.length} deduplicated primers added to Oligo Library`,
          });
          closeWizard();
        }}
        onCopyCli={(cmd) => copyToClipboard(cmd, "CLI command")}
      />

      <SettingsModal />
      <MigrationWizardModal />

      {/* Floating Toast Stack */}
      {toasts.length > 0 && (
        <div className="fixed bottom-12 right-4 z-50 flex flex-col gap-2 pointer-events-none max-w-sm">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`pointer-events-auto px-3 py-2 rounded-xl border shadow-xl backdrop-blur-md flex items-start gap-2.5 text-xs cg-toast-in ${
                isDark
                  ? "bg-[#1A1E2B]/95 border-white/[0.12] text-slate-100"
                  : "bg-white/95 border-slate-200 text-slate-900"
              }`}
            >
              {toast.kind === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              ) : toast.kind === "error" || toast.kind === "warning" ? (
                <AlertCircle
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    toast.kind === "error" ? "text-rose-400" : "text-amber-400"
                  }`}
                />
              ) : (
                <Info className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
              )}
              <div className="flex-1 min-w-0">
                <div className="font-medium leading-snug">{toast.title}</div>
                {toast.description && (
                  <div className="text-[11px] text-slate-400 truncate mt-0.5">
                    {toast.description}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                className="p-0.5 text-slate-400 hover:text-slate-200 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default App;
