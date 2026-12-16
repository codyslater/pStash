import React, { useState } from "react";
import {
  Bot,
  Check,
  Copy,
  FileUp,
  Layers,
  Moon,
  Plus,
  RotateCcw,
  Settings,
  Sun,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  type FeatureType,
  type PolymeraseId,
  cleanPastedDna,
} from "@crackgene/bio-core";
import { useWorkbenchStore } from "../../store/workbench-store";

type SettingsTab = "general" | "libraries" | "agents";

const AI_AGENT_SNIPPETS: Array<{
  id: string;
  name: string;
  badge: string;
  fileHint: string;
  code: string;
}> = [
  {
    id: "claude-code",
    name: "Claude Code",
    badge: "CLI + MCP",
    fileHint: "Run in terminal (adds CrackGene MCP + SKILL.md)",
    code: `claude mcp add crackgene -- crackgene mcp\n\n# Or add to .mcp.json in your project:\n{\n  "mcpServers": {\n    "crackgene": {\n      "command": "crackgene",\n      "args": ["mcp", "--live"]\n    }\n  }\n}`,
  },
  {
    id: "claude-desktop",
    name: "Claude Desktop",
    badge: "MCP JSON",
    fileHint: "~/Library/Application Support/Claude/claude_desktop_config.json",
    code: `{\n  "mcpServers": {\n    "crackgene": {\n      "command": "crackgene",\n      "args": ["mcp", "--live"]\n    }\n  }\n}`,
  },
  {
    id: "codex",
    name: "OpenAI Codex",
    badge: "TOML + CLI",
    fileHint: "~/.codex/config.toml",
    code: `[mcp_servers.crackgene]\ncommand = "crackgene"\nargs = ["mcp", "--live"]\n\n# Plus CLI skill auto-discovery:\n# crackgene setup-agents --target codex`,
  },
  {
    id: "antigravity",
    name: "Antigravity",
    badge: "MCP + SKILL.md",
    fileHint: "~/.gemini/antigravity/mcp_config.json + skills/crackgene/SKILL.md",
    code: `{\n  "mcpServers": {\n    "crackgene": {\n      "command": "crackgene",\n      "args": ["mcp", "--live"]\n    }\n  }\n}\n\n# SKILL.md quick instruction:\n# Use crackgene CLI & MCP tools (inspect_construct, design_golden_gate,\n# domesticate_sequence, verify_sanger_traces) with --sync to update the live map.`,
  },
];

export const SettingsModal: React.FC = () => {
  const isOpen = useWorkbenchStore((s) => s.settingsOpen);
  const setOpen = useWorkbenchStore((s) => s.setSettingsOpen);
  const theme = useWorkbenchStore((s) => s.theme);
  const setTheme = useWorkbenchStore((s) => s.setTheme);
  const defaultPolymerase = useWorkbenchStore((s) => s.defaultPolymerase);
  const setDefaultPolymerase = useWorkbenchStore((s) => s.setDefaultPolymerase);
  const customFeatures = useWorkbenchStore((s) => s.customFeatures);
  const customEnzymeSets = useWorkbenchStore((s) => s.customEnzymeSets);
  const addCustomFeature = useWorkbenchStore((s) => s.addCustomFeature);
  const deleteCustomFeature = useWorkbenchStore((s) => s.deleteCustomFeature);
  const addCustomEnzymeSet = useWorkbenchStore((s) => s.addCustomEnzymeSet);
  const deleteCustomEnzymeSet = useWorkbenchStore((s) => s.deleteCustomEnzymeSet);
  const setMigrationWizardOpen = useWorkbenchStore((s) => s.setMigrationWizardOpen);
  const copyToClipboard = useWorkbenchStore((s) => s.copyToClipboard);
  const resetStarterVault = useWorkbenchStore((s) => s.resetStarterVault);

  const [tab, setTab] = useState<SettingsTab>("general");
  const [selectedAgent, setSelectedAgent] = useState(AI_AGENT_SNIPPETS[0].id);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Add custom enzyme set form
  const [newSetName, setNewSetName] = useState("");
  const [newSetEnzymes, setNewSetEnzymes] = useState("");

  // Add custom feature form
  const [newFeatName, setNewFeatName] = useState("");
  const [newFeatType, setNewFeatType] = useState<FeatureType>("misc_feature");
  const [newFeatSeq, setNewFeatSeq] = useState("");

  if (!isOpen) return null;

  const isDark = theme === "dark";

  const copyWithState = (key: string, text: string, label: string) => {
    copyToClipboard(text, label);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const handleAddEnzymeSet = (e: React.FormEvent) => {
    e.preventDefault();
    const enzymes = newSetEnzymes
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!newSetName.trim() || enzymes.length === 0) return;
    addCustomEnzymeSet({
      id: `enzset-${Date.now()}`,
      name: newSetName.trim(),
      enzymes,
      unresolvedEnzymes: [],
      sourceFile: "user-settings",
    });
    setNewSetName("");
    setNewSetEnzymes("");
  };

  const handleAddCustomFeature = (e: React.FormEvent) => {
    e.preventDefault();
    const res = cleanPastedDna(newFeatSeq, true);
    const cleaned = res.sequence;
    const resolvedName = newFeatName.trim() || res.extractedName || "";
    if (!resolvedName || cleaned.length < 6) return;
    addCustomFeature({
      id: `cfeat-${Date.now()}`,
      name: resolvedName,
      type: newFeatType,
      sequence: cleaned,
      moleculeType: "DNA",
      color: "#6366F1",
      strand: 1,
      sourceFile: "user-settings",
    });
    setNewFeatName("");
    setNewFeatSeq("");
  };

  const activeSnippet =
    AI_AGENT_SNIPPETS.find((a) => a.id === selectedAgent) ?? AI_AGENT_SNIPPETS[0];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs cg-backdrop-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className={`w-full max-w-3xl max-h-[84vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden cg-modal-in ${
          isDark
            ? "bg-[#12151E] border-white/[0.12] text-slate-100"
            : "bg-white border-slate-200 text-slate-900"
        }`}
      >
        {/* Header */}
        <div
          className={`h-13 px-5 flex items-center justify-between border-b shrink-0 ${
            isDark ? "border-white/[0.08]" : "border-slate-200"
          }`}
        >
          <div className="flex items-center gap-2.5">
            <Settings className="w-4 h-4 text-indigo-400" />
            <h2 className="text-sm font-semibold">Workbench Settings & Agent Setup</h2>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-200 hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Tab Rail */}
          <nav
            className={`w-48 shrink-0 border-r p-3 space-y-1 ${
              isDark
                ? "bg-[#0E1118] border-white/[0.07]"
                : "bg-slate-50 border-slate-200"
            }`}
          >
            {(
              [
                ["general", "General", <Settings key="g" className="w-3.5 h-3.5" />],
                ["libraries", "Enzymes & Features", <Layers key="l" className="w-3.5 h-3.5" />],
                ["agents", "CLI & AI Agents", <Bot key="a" className="w-3.5 h-3.5" />],
              ] as const
            ).map(([id, label, icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`w-full px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-2 transition-colors cursor-pointer ${
                  tab === id
                    ? isDark
                      ? "bg-indigo-500/20 text-indigo-200"
                      : "bg-indigo-50 text-indigo-700"
                    : isDark
                      ? "text-slate-400 hover:bg-white/[0.05] hover:text-slate-200"
                      : "text-slate-600 hover:bg-slate-200/60"
                }`}
              >
                {icon}
                <span>{label}</span>
              </button>
            ))}

            <div className="pt-4 mt-4 border-t border-white/[0.07]">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setMigrationWizardOpen(true);
                }}
                className={`w-full px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-2 transition-colors cursor-pointer ${
                  isDark
                    ? "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                    : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                }`}
              >
                <FileUp className="w-3.5 h-3.5" />
                <span>Migrate Library…</span>
              </button>
            </div>
          </nav>

          {/* Content Area */}
          <div className="flex-1 overflow-y-auto p-5 space-y-6">
            {tab === "general" && (
              <>
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                    Appearance
                  </h3>
                  <div className="grid grid-cols-2 gap-3">
                    {(["dark", "light"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setTheme(mode)}
                        className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                          theme === mode
                            ? "border-indigo-500 bg-indigo-500/10"
                            : isDark
                              ? "border-white/[0.08] bg-[#1A1E2B]/50 hover:border-white/20"
                              : "border-slate-200 bg-slate-50 hover:border-slate-300"
                        }`}
                      >
                        <div className="flex items-center gap-2 text-xs font-semibold">
                          {mode === "dark" ? (
                            <Moon className="w-4 h-4 text-indigo-400" />
                          ) : (
                            <Sun className="w-4 h-4 text-amber-500" />
                          )}
                          <span>{mode === "dark" ? "Obsidian Dark" : "Lab Paper Light"}</span>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-1">
                          {mode === "dark"
                            ? "Deep obsidian-slate canvas with jewel-toned tracks"
                            : "Crisp pure-white publication canvas"}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                    Default PCR Polymerase (Tm & Ta Engine)
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {(
                      [
                        ["q5", "NEB Q5", "Hi-Fi (+3°C Ta)"],
                        ["phusion", "Phusion", "HF Buffer"],
                        ["taq", "Standard Taq", "50 mM Na+"],
                        ["basic", "Basic", "Salt-adjusted"],
                      ] as Array<[PolymeraseId, string, string]>
                    ).map(([id, name, desc]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setDefaultPolymerase(id)}
                        className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                          defaultPolymerase === id
                            ? "border-cyan-500 bg-cyan-500/10"
                            : isDark
                              ? "border-white/[0.08] bg-[#1A1E2B]/50 hover:border-white/20"
                              : "border-slate-200 bg-slate-50 hover:border-slate-300"
                        }`}
                      >
                        <div className="text-xs font-semibold">{name}</div>
                        <div className="text-[10px] text-slate-400 mt-0.5">{desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                <div
                  className={`p-4 rounded-xl border flex items-center justify-between gap-4 ${
                    isDark
                      ? "bg-[#1A1E2B]/60 border-white/[0.08]"
                      : "bg-slate-50 border-slate-200"
                  }`}
                >
                  <div>
                    <div className="text-xs font-semibold">
                      Switching from SnapGene, Benchling, ApE, or Geneious?
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Import your plasmids, custom common features, enzyme sets, oligos, and lab notes in 1 click.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setMigrationWizardOpen(true);
                    }}
                    className="h-8 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-white text-xs font-medium shrink-0 cursor-pointer"
                  >
                    Open Migration Wizard
                  </button>
                </div>

                <div className="pt-2 border-t border-white/[0.07] flex items-center justify-between">
                  <div>
                    <div className="text-xs font-medium">Reset Starter Vault</div>
                    <div className="text-[11px] text-slate-500">
                      Restores pET28a-eGFP, pUC19, pX330-Cas9, starter oligos, and lab notes.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={resetStarterVault}
                    className={`h-8 px-3 rounded-lg border text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                      isDark
                        ? "border-rose-500/30 text-rose-300 hover:bg-rose-500/15"
                        : "border-rose-200 text-rose-600 hover:bg-rose-50"
                    }`}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset Vault
                  </button>
                </div>
              </>
            )}

            {tab === "libraries" && (
              <>
                {/* Custom Enzyme Sets */}
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                    Custom Enzyme Sets ({customEnzymeSets.length})
                  </h3>
                  <form onSubmit={handleAddEnzymeSet} className="flex gap-2 mb-3">
                    <input
                      type="text"
                      value={newSetName}
                      onChange={(e) => setNewSetName(e.target.value)}
                      placeholder="Set name (e.g. Lab Stock)"
                      className={`h-8 px-2.5 rounded-lg border text-xs outline-none w-40 ${
                        isDark
                          ? "bg-[#0B0D12] border-white/10"
                          : "bg-slate-50 border-slate-300"
                      }`}
                    />
                    <input
                      type="text"
                      value={newSetEnzymes}
                      onChange={(e) => setNewSetEnzymes(e.target.value)}
                      placeholder="EcoRI, BamHI, NdeI, BsaI"
                      className={`h-8 px-2.5 rounded-lg border text-xs font-mono outline-none flex-1 ${
                        isDark
                          ? "bg-[#0B0D12] border-white/10"
                          : "bg-slate-50 border-slate-300"
                      }`}
                    />
                    <button
                      type="submit"
                      className="h-8 px-3 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-medium flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add
                    </button>
                  </form>

                  {customEnzymeSets.length === 0 ? (
                    <div className="text-xs text-slate-500 py-3">
                      No custom enzyme sets yet. Add one above or migrate from SnapGene / ApE.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {customEnzymeSets.map((s) => (
                        <div
                          key={s.id}
                          className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 ${
                            isDark
                              ? "bg-[#1A1E2B]/60 border-white/[0.07]"
                              : "bg-slate-50 border-slate-200"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold">{s.name}</div>
                            <div className="text-[11px] font-mono text-slate-400 truncate">
                              {s.enzymes.join(", ")}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => deleteCustomEnzymeSet(s.id)}
                            className="p-1.5 rounded text-slate-400 hover:text-rose-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Custom Common Features */}
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                    Custom Common Features for Auto-Annotation ({customFeatures.length})
                  </h3>
                  <form onSubmit={handleAddCustomFeature} className="space-y-2 mb-3">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newFeatName}
                        onChange={(e) => setNewFeatName(e.target.value)}
                        placeholder="Feature name (e.g. mCherry)"
                        className={`h-8 px-2.5 rounded-lg border text-xs outline-none flex-1 ${
                          isDark
                            ? "bg-[#0B0D12] border-white/10"
                            : "bg-slate-50 border-slate-300"
                        }`}
                      />
                      <select
                        value={newFeatType}
                        onChange={(e) => setNewFeatType(e.target.value as FeatureType)}
                        className={`h-8 px-2 rounded-lg border text-xs outline-none ${
                          isDark
                            ? "bg-[#0B0D12] border-white/10"
                            : "bg-slate-50 border-slate-300"
                        }`}
                      >
                        <option value="misc_feature">misc_feature</option>
                        <option value="CDS">CDS</option>
                        <option value="promoter">promoter</option>
                        <option value="tag">tag</option>
                        <option value="reporter">reporter</option>
                        <option value="resistance">resistance</option>
                      </select>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newFeatSeq}
                        onChange={(e) => {
                          const val = e.target.value;
                          setNewFeatSeq(val);
                          const res = cleanPastedDna(val, true);
                          if (res.hadFastaHeader && res.extractedName && !newFeatName.trim()) {
                            setNewFeatName(res.extractedName);
                          }
                        }}
                        placeholder="DNA motif sequence (FASTA / GenBank paste auto-cleaned, ≥6 bp)"
                        className={`h-8 px-2.5 rounded-lg border text-xs font-mono outline-none flex-1 ${
                          isDark
                            ? "bg-[#0B0D12] border-white/10"
                            : "bg-slate-50 border-slate-300"
                        }`}
                      />
                      <button
                        type="submit"
                        className="h-8 px-3 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-medium flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add
                      </button>
                    </div>
                  </form>

                  {customFeatures.length === 0 ? (
                    <div className="text-xs text-slate-500 py-3">
                      No custom features yet. Migrating SnapGene{" "}
                      <code className="font-mono">.ftrs</code> or ApE{" "}
                      <code className="font-mono">Default_Features.txt</code> populates this automatically.
                    </div>
                  ) : (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {customFeatures.map((f) => (
                        <div
                          key={f.id}
                          className={`p-2 rounded-lg border flex items-center justify-between gap-2 ${
                            isDark
                              ? "bg-[#1A1E2B]/60 border-white/[0.07]"
                              : "bg-slate-50 border-slate-200"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-semibold flex items-center gap-1.5">
                              <span
                                className="w-2.5 h-2.5 rounded-full"
                                style={{ backgroundColor: f.color }}
                              />
                              <span>{f.name}</span>
                              <span className="text-[10px] font-mono text-slate-400">
                                {f.type} · {f.sequence.length} bp
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => deleteCustomFeature(f.id)}
                            className="p-1 rounded text-slate-400 hover:text-rose-400"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}

            {tab === "agents" && (
              <div className="space-y-4">
                {/* 1-Click CLI PATH Install */}
                <div
                  className={`p-3.5 rounded-xl border ${
                    isDark
                      ? "bg-[#0B0D12] border-white/[0.09]"
                      : "bg-slate-50 border-slate-200"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      <Terminal className="w-4 h-4 text-cyan-400" />
                      <span>1-Click CLI PATH & Live Bridge Setup</span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        copyWithState(
                          "cli-path",
                          "npm install -g @crackgene/cli && crackgene setup-agents --all",
                          "CLI install command",
                        )
                      }
                      className="h-6 px-2 rounded-md bg-cyan-500/20 text-cyan-300 text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                    >
                      {copiedKey === "cli-path" ? (
                        <Check className="w-3 h-3" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      {copiedKey === "cli-path" ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <pre className="text-[11px] font-mono text-cyan-300 overflow-x-auto">
                    npm install -g @crackgene/cli &amp;&amp; crackgene setup-agents --all
                  </pre>
                </div>

                {/* Agent Picker */}
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                    MCP &amp; SKILL.md Configuration by AI Agent
                  </h3>
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {AI_AGENT_SNIPPETS.map((agent) => (
                      <button
                        key={agent.id}
                        type="button"
                        onClick={() => setSelectedAgent(agent.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          selectedAgent === agent.id
                            ? "bg-indigo-500/20 border-indigo-500/60 text-indigo-200"
                            : isDark
                              ? "bg-[#1A1E2B]/60 border-white/[0.08] text-slate-400 hover:text-slate-200"
                              : "bg-slate-50 border-slate-200 text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {agent.name}
                      </button>
                    ))}
                  </div>

                  <div
                    className={`rounded-xl border overflow-hidden ${
                      isDark
                        ? "bg-[#0B0D12] border-white/[0.09]"
                        : "bg-slate-900 text-slate-100 border-slate-700"
                    }`}
                  >
                    <div className="px-3.5 py-2 border-b border-white/[0.08] flex items-center justify-between gap-2 text-[11px]">
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-200">
                          {activeSnippet.name}
                        </span>
                        <span className="ml-2 px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 text-[10px]">
                          {activeSnippet.badge}
                        </span>
                        <div className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                          {activeSnippet.fileHint}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          copyWithState(
                            activeSnippet.id,
                            activeSnippet.code,
                            `${activeSnippet.name} config`,
                          )
                        }
                        className="h-7 px-2.5 rounded-md bg-indigo-500 hover:bg-indigo-400 text-white text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        {copiedKey === activeSnippet.id ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        {copiedKey === activeSnippet.id ? "Copied" : "Copy Config"}
                      </button>
                    </div>
                    <pre className="p-3.5 text-[11px] font-mono text-slate-300 overflow-x-auto leading-relaxed">
                      {activeSnippet.code}
                    </pre>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
