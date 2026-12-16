import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  Compass,
  Dna,
  Download,
  FileUp,
  FlaskConical,
  GitMerge,
  Globe,
  Layers,
  Loader2,
  Moon,
  RotateCw,
  Scissors,
  Search,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  X,
} from "lucide-react";
import {
  type Construct,
  type CutSite,
  parseMultipleConstructs,
  searchWorkspace,
} from "@crackgene/bio-core";
import { useWorkbenchStore } from "../../store/workbench-store";
import { runAutoAnnotateAsync } from "../../workers/useBioWorker";

export interface CommandPaletteProps {
  activeConstruct: Construct | null;
  cutSites: CutSite[];
}

interface PaletteItem {
  id: string;
  group:
    | "Jump"
    | "Vault Search"
    | "Constructs"
    | "Features"
    | "Cut Sites"
    | "Actions"
    | "Fetch Online";
  title: string;
  subtitle?: string;
  shortcut?: string;
  icon: React.ReactNode;
  keywords: string;
  onSelect: () => void | Promise<void>;
}

function fuzzyMatch(query: string, text: string): number {
  if (!query) return 1;
  const q = query.toLowerCase().trim();
  const t = text.toLowerCase();
  if (t.includes(q)) return 100 - t.indexOf(q);
  let qi = 0;
  let score = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      qi++;
      score += 2;
    }
  }
  return qi === q.length ? score : 0;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  activeConstruct,
  cutSites,
}) => {
  const isOpen = useWorkbenchStore((s) => s.commandPaletteOpen);
  const setOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen);
  const theme = useWorkbenchStore((s) => s.theme);
  const constructs = useWorkbenchStore((s) => s.constructs);
  const customFeatures = useWorkbenchStore((s) => s.customFeatures);
  const selection = useWorkbenchStore((s) => s.selection);
  const publicationMode = useWorkbenchStore((s) => s.publicationMode);

  const selectConstruct = useWorkbenchStore((s) => s.selectConstruct);
  const selectRange = useWorkbenchStore((s) => s.selectRange);
  const setSelectedFeatureId = useWorkbenchStore((s) => s.setSelectedFeatureId);
  const requestScrollToBp = useWorkbenchStore((s) => s.requestScrollToBp);
  const updateConstruct = useWorkbenchStore((s) => s.updateConstruct);
  const addConstruct = useWorkbenchStore((s) => s.addConstruct);
  const exportConstruct = useWorkbenchStore((s) => s.exportConstruct);
  const openWizard = useWorkbenchStore((s) => s.openWizard);
  const toggleTheme = useWorkbenchStore((s) => s.toggleTheme);
  const togglePublicationMode = useWorkbenchStore((s) => s.togglePublicationMode);
  const rotateActiveOrigin = useWorkbenchStore((s) => s.rotateActiveOrigin);
  const flipActiveConstruct = useWorkbenchStore((s) => s.flipActiveConstruct);
  const setTerminalOpen = useWorkbenchStore((s) => s.setTerminalOpen);
  const setSettingsOpen = useWorkbenchStore((s) => s.setSettingsOpen);
  const setMigrationWizardOpen = useWorkbenchStore((s) => s.setMigrationWizardOpen);
  const addToast = useWorkbenchStore((s) => s.addToast);

  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [fetchingOnline, setFetchingOnline] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const isDark = theme === "dark";

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setSelectedIdx(0);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [isOpen]);

  const handleFetchExternal = async (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) return;

    const addgeneMatch = trimmed.match(/^(?:addgene[:#\s]*)?(\d{4,7})$/i);
    const ncbiMatch = trimmed.match(/^(?:ncbi[:\s]*)?([A-Z]{1,4}_?\d{5,}(?:\.\d+)?)$/i);

    setFetchingOnline(true);
    try {
      let url = "";
      let filename = `${trimmed}.gb`;
      let label = trimmed;

      if (addgeneMatch) {
        const id = addgeneMatch[1];
        label = `Addgene #${id}`;
        filename = `addgene_${id}.gb`;
        url = `https://www.addgene.org/browse/sequence_vdb/${id}/?format=gb`;
      } else {
        const acc = ncbiMatch ? ncbiMatch[1] : trimmed;
        label = `NCBI ${acc}`;
        filename = `${acc}.gb`;
        url = `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=nuccore&id=${encodeURIComponent(acc)}&rettype=gbwithparts&retmode=text`;
      }

      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${label}`);
      }
      const text = await res.text();
      const parsed = parseMultipleConstructs(text, filename);
      if (parsed.length === 0) {
        throw new Error(`No sequence records returned for ${label}`);
      }
      addConstruct(parsed[0], true);
      addToast({
        kind: "success",
        title: `Fetched ${parsed[0].name}`,
        description: `${parsed[0].sequence.length.toLocaleString()} bp from ${label}`,
      });
      setOpen(false);
    } catch (err) {
      addToast({
        kind: "warning",
        title: "Offline or remote fetch blocked",
        description:
          err instanceof Error
            ? `${err.message}. Download .gb/.dna locally or use \`crackgene fetch\` in CLI.`
            : "Network unavailable; drag a local .gb or .dna file into CrackGene.",
      });
    } finally {
      setFetchingOnline(false);
    }
  };

  const items = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];
    const trimmed = query.trim();

    // 1. Dynamic coordinate jump: `goto 1420`, `1420`, `1200..1850`, `1200-1850`
    if (activeConstruct && trimmed) {
      const rangeMatch = trimmed.match(/^(?:goto\s+)?(\d+)\s*(?:\.\.|-|:)\s*(\d+)$/i);
      const singleMatch = trimmed.match(/^(?:goto\s+)?(\d+)$/i);

      if (rangeMatch) {
        const s = Math.max(1, Number(rangeMatch[1]));
        const e = Math.min(activeConstruct.sequence.length, Number(rangeMatch[2]));
        list.push({
          id: "jump-range",
          group: "Jump",
          title: `Select range ${s.toLocaleString()}..${e.toLocaleString()} bp`,
          subtitle: `${activeConstruct.name} (${Math.abs(e - s + 1).toLocaleString()} bp)`,
          icon: <Compass className="w-4 h-4 text-cyan-400" />,
          keywords: trimmed,
          onSelect: () => {
            selectRange(s - 1, e, s > e, true);
            setOpen(false);
          },
        });
      } else if (singleMatch) {
        const bp = Math.min(activeConstruct.sequence.length, Math.max(1, Number(singleMatch[1])));
        list.push({
          id: "jump-bp",
          group: "Jump",
          title: `Go to coordinate bp ${bp.toLocaleString()}`,
          subtitle: activeConstruct.name,
          icon: <Compass className="w-4 h-4 text-cyan-400" />,
          keywords: trimmed,
          onSelect: () => {
            requestScrollToBp(bp - 1);
            selectRange(bp - 1, Math.min(activeConstruct.sequence.length, bp), false, true);
            setOpen(false);
          },
        });
      }
    }

    // 2. Dynamic NCBI / Addgene Fetch suggestion
    if (trimmed.length >= 4) {
      const looksLikeAccession =
        /^(?:addgene[:#\s]*)?\d{4,7}$/i.test(trimmed) ||
        /^(?:ncbi[:\s]*)?[A-Z]{1,4}_?\d{4,}(?:\.\d+)?$/i.test(trimmed) ||
        trimmed.toLowerCase().startsWith("fetch ");
      if (looksLikeAccession) {
        const target = trimmed.replace(/^fetch\s+/i, "").trim();
        list.push({
          id: "fetch-online",
          group: "Fetch Online",
          title: `Fetch "${target}" from NCBI Entrez / Addgene`,
          subtitle: "Downloads GenBank sequence directly into vault (requires internet)",
          icon: <Globe className="w-4 h-4 text-emerald-400" />,
          keywords: trimmed,
          onSelect: () => handleFetchExternal(target),
        });
      }
    }

    // 3. Quick Actions
    const actions: PaletteItem[] = [
      ...(activeConstruct && activeConstruct.topology === "circular" && selection
        ? [
            {
              id: "action-set-origin",
              group: "Actions" as const,
              title: `Set Origin to Selection Start (bp ${(selection.start + 1).toLocaleString()})`,
              subtitle: `Rotate ${activeConstruct.name} so bp 1 begins at current selection`,
              icon: <RotateCw className="w-4 h-4 text-cyan-400" />,
              keywords: "set origin rotate circular bp 1 start zero",
              onSelect: () => {
                rotateActiveOrigin(selection.start);
                setOpen(false);
              },
            },
          ]
        : []),
      ...(activeConstruct
        ? [
            {
              id: "action-flip-construct",
              group: "Actions" as const,
              title: "Flip / Reverse-Complement Active Construct",
              subtitle: `Invert ${activeConstruct.name} 5'↔3' and remap all features & primers`,
              icon: <ArrowLeftRight className="w-4 h-4 text-indigo-400" />,
              keywords: "flip reverse complement invert construct strand rc",
              onSelect: () => {
                flipActiveConstruct();
                setOpen(false);
              },
            },
          ]
        : []),
      {
        id: "action-pub-mode",
        group: "Actions",
        title: publicationMode ? "Exit Publication Mode" : "Toggle Publication Mode",
        subtitle: "Print-white manuscript layout with ≤10 unique cutters & SVG/PNG export",
        icon: <BookOpen className="w-4 h-4 text-emerald-400" />,
        keywords: "publication mode pub figure manuscript print white svg png",
        onSelect: () => {
          togglePublicationMode();
          setOpen(false);
        },
      },
      {
        id: "action-annotate",
        group: "Actions",
        title: "Auto-Annotate Active Construct",
        subtitle: "Match against Common Features + custom user library",
        icon: <Sparkles className="w-4 h-4 text-amber-400" />,
        keywords: "auto annotate features detect promoters cds",
        onSelect: async () => {
          if (!activeConstruct) return;
          setOpen(false);
          const result = await runAutoAnnotateAsync(activeConstruct, customFeatures);
          if (result.newFeatures.length > 0) {
            updateConstruct(result.construct, `Auto-annotate (+${result.newFeatures.length})`);
            addToast({
              kind: "success",
              title: `Auto-annotated +${result.newFeatures.length} features`,
              description: result.newFeatures.map((f) => f.name).slice(0, 4).join(", "),
            });
          } else {
            addToast({
              kind: "info",
              title: "No additional canonical features found",
            });
          }
        },
      },
      {
        id: "action-gibson",
        group: "Actions",
        title: "Gibson / HiFi Assembly Wizard",
        subtitle: "Seamless multi-fragment overhang primer design",
        icon: <GitMerge className="w-4 h-4 text-indigo-400" />,
        keywords: "gibson hifi seamless assembly clone wizard",
        onSelect: () => {
          openWizard("gibson");
          setOpen(false);
        },
      },
      {
        id: "action-goldengate",
        group: "Actions",
        title: "Golden Gate Wizard (Potapov Fidelity)",
        subtitle: "Type IIS BsaI/BsmBI/BbsI assembly + 1-click domestication",
        icon: <Layers className="w-4 h-4 text-cyan-400" />,
        keywords: "golden gate bsai bsmbi bbsi potapov domesticate clone wizard",
        onSelect: () => {
          openWizard("golden_gate");
          setOpen(false);
        },
      },
      {
        id: "action-restriction",
        group: "Actions",
        title: "Restriction Digest & Ligation Wizard",
        subtitle: "Classic directional sticky-end cloning",
        icon: <Scissors className="w-4 h-4 text-emerald-400" />,
        keywords: "restriction digest ligation sticky ends clone wizard",
        onSelect: () => {
          openWizard("restriction");
          setOpen(false);
        },
      },
      {
        id: "action-pcr-sdm",
        group: "Actions",
        title: "PCR / Site-Directed Mutagenesis (SDM)",
        subtitle: "Q5/Phusion primers & codon-aware AA mutagenesis (e.g. Y66H)",
        icon: <FlaskConical className="w-4 h-4 text-amber-400" />,
        keywords: "pcr sdm mutagenesis mutate primers q5 quikchange",
        onSelect: () => {
          openWizard("pcr_sdm");
          setOpen(false);
        },
      },
      {
        id: "action-batch",
        group: "Actions",
        title: "Batch Combinatorial Library Wizard",
        subtitle: "Generate 96-well plate libraries with deduplicated primers",
        icon: <Layers className="w-4 h-4 text-purple-400" />,
        keywords: "batch combinatorial library 96 well plate",
        onSelect: () => {
          openWizard("batch");
          setOpen(false);
        },
      },
      {
        id: "action-export-dna",
        group: "Actions",
        title: "Export SnapGene .dna",
        subtitle: activeConstruct ? `${activeConstruct.name}.dna` : "No construct open",
        icon: <Download className="w-4 h-4 text-cyan-400" />,
        keywords: "export snapgene dna binary download",
        onSelect: () => {
          if (activeConstruct) exportConstruct(activeConstruct, "dna");
          setOpen(false);
        },
      },
      {
        id: "action-export-gb",
        group: "Actions",
        title: "Export GenBank .gb",
        subtitle: activeConstruct ? `${activeConstruct.name}.gb` : "No construct open",
        icon: <Download className="w-4 h-4 text-slate-400" />,
        keywords: "export genbank gb gbk download",
        onSelect: () => {
          if (activeConstruct) exportConstruct(activeConstruct, "gb");
          setOpen(false);
        },
      },
      {
        id: "action-export-svg",
        group: "Actions",
        title: "Export Publication Vector SVG",
        subtitle: activeConstruct ? `${activeConstruct.name}.svg` : "No construct open",
        icon: <Download className="w-4 h-4 text-indigo-400" />,
        keywords: "export publication svg vector figure map",
        onSelect: () => {
          if (activeConstruct) exportConstruct(activeConstruct, "svg");
          setOpen(false);
        },
      },
      {
        id: "action-migrate",
        group: "Actions",
        title: "Migrate from SnapGene / Benchling / ApE / Geneious",
        subtitle: "Import plasmids, custom features, enzyme sets, oligos & ELN notes",
        icon: <FileUp className="w-4 h-4 text-emerald-400" />,
        keywords: "migrate import snapgene benchling ape geneious ftrs zip",
        onSelect: () => {
          setMigrationWizardOpen(true);
          setOpen(false);
        },
      },
      {
        id: "action-theme",
        group: "Actions",
        title: `Switch to ${isDark ? "Light" : "Dark"} Mode`,
        subtitle: isDark ? "Crisp laboratory paper theme" : "Obsidian slate pro theme",
        icon: isDark ? (
          <Sun className="w-4 h-4 text-amber-400" />
        ) : (
          <Moon className="w-4 h-4 text-indigo-400" />
        ),
        keywords: "toggle theme dark light mode appearance",
        onSelect: () => {
          toggleTheme();
          setOpen(false);
        },
      },
      {
        id: "action-terminal",
        group: "Actions",
        title: "Open Bio Console & Shell",
        subtitle: "PyMOL-style Bio REPL & CLI terminal",
        shortcut: "⌃`",
        icon: <Terminal className="w-4 h-4 text-cyan-400" />,
        keywords: "open bio console repl terminal shell pty cli",
        onSelect: () => {
          setTerminalOpen(true);
          setOpen(false);
        },
      },
      {
        id: "action-settings",
        group: "Actions",
        title: "Settings & AI Agent Setup (Claude / Codex / Antigravity)",
        subtitle: "Polymerase defaults, custom libraries, MCP & SKILL.md configs",
        icon: <Settings className="w-4 h-4 text-slate-400" />,
        keywords: "settings preferences cli mcp claude codex antigravity",
        onSelect: () => {
          setSettingsOpen(true);
          setOpen(false);
        },
      },
    ];
    list.push(...actions);

    // 4. Constructs in Vault
    for (const c of constructs) {
      list.push({
        id: `construct-${c.id}`,
        group: "Constructs",
        title: c.name,
        subtitle: `${c.sequence.length.toLocaleString()} bp · ${c.topology} · ${c.features.length} features`,
        icon: <Dna className="w-4 h-4 text-indigo-400" />,
        keywords: `${c.name} ${c.metadata.tags.join(" ")} ${c.description ?? ""}`,
        onSelect: () => {
          selectConstruct(c.id);
          setOpen(false);
        },
      });
    }

    // 5. Features on Active Construct
    if (activeConstruct) {
      for (const feat of activeConstruct.features) {
        const seg = feat.segments[0];
        const endSeg = feat.segments[feat.segments.length - 1];
        if (!seg || !endSeg) continue;
        list.push({
          id: `feat-${feat.id}`,
          group: "Features",
          title: feat.name,
          subtitle: `${feat.type} · ${(seg.start + 1).toLocaleString()}..${endSeg.end.toLocaleString()} bp`,
          icon: (
            <span
              className="w-3 h-3 rounded-full shrink-0"
              style={{ backgroundColor: feat.color || "#6366F1" }}
            />
          ),
          keywords: `${feat.name} ${feat.type} ${feat.notes ?? ""}`,
          onSelect: () => {
            setSelectedFeatureId(feat.id);
            selectRange(seg.start, endSeg.end, false, true);
            setOpen(false);
          },
        });
      }

      // 6. Restriction Cut Sites on Active Construct (deduplicated by enzyme + pos)
      for (const site of cutSites.slice(0, 60)) {
        list.push({
          id: `cut-${site.enzymeName}-${site.topCut}`,
          group: "Cut Sites",
          title: `${site.enzymeName} (${site.recognitionSeq})`,
          subtitle: `Cut at bp ${(site.topCut + 1).toLocaleString()}${
            site.totalCutsForEnzyme === 1 ? " · Unique" : ` · ${site.totalCutsForEnzyme ?? "?"} cuts`
          }${site.methylationBlocked ? " · Methylation Blocked *" : ""}`,
          icon: <Scissors className="w-3.5 h-3.5 text-cyan-400" />,
          keywords: `${site.enzymeName} ${site.recognitionSeq} enzyme cut`,
          onSelect: () => {
            selectRange(site.recognitionStart, site.recognitionEnd, false, true);
            setOpen(false);
          },
        });
      }
    }

    if (!trimmed) {
      // Show top actions + constructs when query is empty
      return list.filter(
        (i) => i.group === "Actions" || i.group === "Constructs" || i.group === "Jump",
      );
    }

    // 7. Workspace-Wide Search across ALL Vault constructs (features on other plasmids + >=8 bp DNA motifs!)
    const vaultHits: PaletteItem[] = [];
    if (trimmed.length >= 2) {
      const wsHits = searchWorkspace(constructs, trimmed, 16);
      for (let i = 0; i < wsHits.length; i++) {
        const hit = wsHits[i];
        // Avoid duplicating activeConstruct features & construct-name entries already indexed
        if (hit.kind === "construct") continue;
        if (hit.kind === "feature" && hit.constructId === activeConstruct?.id) continue;

        vaultHits.push({
          id: `vault-${hit.kind}-${hit.constructId}-${hit.start}-${hit.end}-${i}`,
          group: "Vault Search",
          title:
            hit.kind === "sequence"
              ? `${hit.constructName} — ${hit.title}`
              : `${hit.title} (${hit.constructName})`,
          subtitle: hit.subtitle,
          icon:
            hit.kind === "sequence" ? (
              <Dna className="w-4 h-4 text-cyan-400" />
            ) : (
              <span
                className="w-3 h-3 rounded-full shrink-0"
                style={{ backgroundColor: hit.color || "#6366F1" }}
              />
            ),
          keywords: `${hit.title} ${hit.subtitle} ${hit.constructName} ${trimmed}`,
          onSelect: () => {
            selectConstruct(hit.constructId);
            if (hit.end > hit.start || hit.wrapsOrigin) {
              selectRange(hit.start, hit.end, hit.wrapsOrigin, true);
            }
            setOpen(false);
          },
        });
      }
    }

    const scoredStandard = list
      .map((item) => ({
        item,
        score: Math.max(
          fuzzyMatch(trimmed, item.title) * 1.4,
          fuzzyMatch(trimmed, `${item.title} ${item.keywords}`),
        ),
      }))
      .filter((x) => x.score > 0 || x.item.group === "Jump" || x.item.group === "Fetch Online")
      .sort((a, b) => {
        if (a.item.group === "Jump" && b.item.group !== "Jump") return -1;
        if (b.item.group === "Jump" && a.item.group !== "Jump") return 1;
        if (a.item.group === "Fetch Online" && b.item.group !== "Fetch Online") return -1;
        if (b.item.group === "Fetch Online" && a.item.group !== "Fetch Online") return 1;
        return b.score - a.score;
      })
      .map((x) => x.item);

    return [...vaultHits, ...scoredStandard].slice(0, 32);
  }, [
    query,
    activeConstruct,
    constructs,
    cutSites,
    customFeatures,
    selection,
    publicationMode,
    isDark,
    selectConstruct,
    selectRange,
    setSelectedFeatureId,
    requestScrollToBp,
    updateConstruct,
    exportConstruct,
    openWizard,
    toggleTheme,
    togglePublicationMode,
    rotateActiveOrigin,
    flipActiveConstruct,
    setTerminalOpen,
    setSettingsOpen,
    setMigrationWizardOpen,
    addToast,
    setOpen,
  ]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!isOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIdx((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = items[selectedIdx];
      if (target) void target.onSelect();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-black/55 backdrop-blur-xs cg-backdrop-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        className={`w-full max-w-xl rounded-2xl border shadow-2xl overflow-hidden cg-modal-in ${
          isDark
            ? "bg-[#12151E]/95 border-white/[0.12] text-slate-100"
            : "bg-white/98 border-slate-200 text-slate-900"
        }`}
      >
        {/* Search Input */}
        <div
          className={`flex items-center gap-2.5 px-4 h-12 border-b ${
            isDark ? "border-white/[0.08]" : "border-slate-200"
          }`}
        >
          {fetchingOnline ? (
            <Loader2 className="w-4 h-4 text-cyan-400 animate-spin shrink-0" />
          ) : (
            <Search className="w-4 h-4 text-slate-400 shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Jump to construct, feature, enzyme, `goto 1420`, or NCBI / Addgene ID…"
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-slate-500"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="p-1 rounded text-slate-400 hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd
            className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
              isDark ? "bg-white/[0.07] text-slate-400" : "bg-slate-100 text-slate-500"
            }`}
          >
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div className="max-h-[54vh] overflow-y-auto py-1.5">
          {items.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              No matching commands, features, or constructs.
              <div className="mt-1 text-[11px] text-slate-500">
                Tip: Try <code className="font-mono">goto 1420</code>,{" "}
                <code className="font-mono">EcoRI</code>, or{" "}
                <code className="font-mono">L09137.2</code>.
              </div>
            </div>
          ) : (
            items.map((item, idx) => {
              const prevGroup = idx > 0 ? items[idx - 1].group : null;
              const showHeader = item.group !== prevGroup;
              const isSelected = idx === selectedIdx;

              return (
                <React.Fragment key={item.id}>
                  {showHeader && (
                    <div className="px-4 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={() => void item.onSelect()}
                    className={`w-full px-4 py-2 flex items-center gap-3 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? isDark
                          ? "bg-indigo-500/20 text-slate-100"
                          : "bg-indigo-50 text-indigo-950"
                        : isDark
                          ? "text-slate-300 hover:bg-white/[0.04]"
                          : "text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <div className="w-5 h-5 flex items-center justify-center shrink-0">
                      {item.icon}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-medium truncate">
                        {item.title}
                      </div>
                      {item.subtitle && (
                        <div className="text-[11px] text-slate-500 truncate">
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                    {item.shortcut && (
                      <kbd
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono shrink-0 ${
                          isDark
                            ? "bg-white/[0.07] text-slate-400"
                            : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {item.shortcut}
                      </kbd>
                    )}
                    {isSelected && (
                      <ArrowRight className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                    )}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        {/* Footer Hints */}
        <div
          className={`px-4 py-2 border-t flex items-center justify-between text-[11px] ${
            isDark
              ? "bg-[#0B0D12]/60 border-white/[0.07] text-slate-500"
              : "bg-slate-50 border-slate-200 text-slate-500"
          }`}
        >
          <div className="flex items-center gap-3">
            <span>↑↓ Navigate</span>
            <span>↵ Run</span>
            <span>
              Fetch: <code className="font-mono">L09137.2</code> or{" "}
              <code className="font-mono">addgene:42230</code>
            </span>
          </div>
          <span className="cg-mono-num">
            {constructs.length} constructs
          </span>
        </div>
      </div>
    </div>
  );
};
