import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  Copy,
  Maximize2,
  Minimize2,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from "lucide-react";
import {
  type Construct,
  type TargetOrganism,
  calculateTm,
  designCrisprGuides,
  designMutagenesis,
  domesticateSequence,
  findRestrictionSites,
  gcContent,
  optimizeCodons,
  reverseComplement,
  simulateDigest,
  sliceCircular,
  translateDna,
} from "@pstash/bio-core";
import { REBASE_ENZYMES } from "@pstash/bio-data";
import {
  DEFAULT_TERMINAL_HEIGHT,
  type ExportFileFormat,
  useWorkbenchStore,
} from "../../store/workbench-store";
import { getCanvasFonts, getUiScaleXtermFontSize } from "../../canvas";
import { runAutoAnnotateAsync } from "../../workers/useBioWorker";
import { getTauriInvoke, isTauriEnvironment } from "../common";

export interface TerminalDrawerProps {
  activeConstruct: Construct | null;
}

type TerminalTab = "repl" | "shell";

interface ReplLine {
  id: string;
  kind: "input" | "info" | "success" | "warn" | "error" | "code";
  text: string;
}

const REPL_COMMANDS = [
  "help",
  "clear",
  "ls",
  "open",
  "inspect",
  "select",
  "origin",
  "flip",
  "digest",
  "annotate",
  "domesticate",
  "mutate",
  "crispr",
  "codon-opt",
  "tm",
  "revcomp",
  "translate",
  "export",
  "copy-cli",
];

const CLI_CHEATSHEET = [
  { label: "Inspect plasmid", cmd: "pstash inspect pET28a-eGFP.dna --json" },
  { label: "Auto-annotate", cmd: "pstash annotate pET28a-eGFP.dna --sync" },
  {
    label: "Golden Gate + Domesticate",
    cmd: "pstash clone goldengate backbone.dna insert.dna --enzyme BsaI --sync",
  },
  {
    label: "Restriction Digest Ligation",
    cmd: "pstash clone restriction vector.dna insert.dna --enzymes EcoRI,HindIII --sync",
  },
  {
    label: "Codon-aware SDM (Y66H)",
    cmd: "pstash clone sdm pET28a-eGFP.dna --feature eGFP --aa Y66H --sync",
  },
  {
    label: "Verify Sanger .ab1",
    cmd: "pstash verify pET28a-eGFP.dna traces/*.ab1 --sync",
  },
  {
    label: "Migrate SnapGene/Benchling",
    cmd: "pstash migrate --auto-detect --from auto ./exports",
  },
];

const ALL_ENZYME_NAMES = REBASE_ENZYMES.map((e) => e.name);

export const TerminalDrawer: React.FC<TerminalDrawerProps> = ({
  activeConstruct,
}) => {
  const isOpen = useWorkbenchStore((s) => s.terminalOpen);
  const setOpen = useWorkbenchStore((s) => s.setTerminalOpen);
  const theme = useWorkbenchStore((s) => s.theme);
  const fontPreset = useWorkbenchStore((s) => s.fontPreset);
  const uiScale = useWorkbenchStore((s) => s.uiScale);
  const constructs = useWorkbenchStore((s) => s.constructs);
  const constructRevisions = useWorkbenchStore((s) => s.constructRevisions);
  const customFeatures = useWorkbenchStore((s) => s.customFeatures);
  const activeEnzymes = useWorkbenchStore((s) => s.activeEnzymes);
  const defaultPolymerase = useWorkbenchStore((s) => s.defaultPolymerase);
  const terminalHeight = useWorkbenchStore((s) => s.terminalHeight);

  const selectRange = useWorkbenchStore((s) => s.selectRange);
  const setActiveEnzymes = useWorkbenchStore((s) => s.setActiveEnzymes);
  const setRightInspectorTab = useWorkbenchStore((s) => s.setRightInspectorTab);
  const setTerminalHeight = useWorkbenchStore((s) => s.setTerminalHeight);
  const updateConstruct = useWorkbenchStore((s) => s.updateConstruct);
  const updateConstructIfRevision = useWorkbenchStore(
    (s) => s.updateConstructIfRevision,
  );
  const addConstruct = useWorkbenchStore((s) => s.addConstruct);
  const openConstructByName = useWorkbenchStore((s) => s.openConstructByName);
  const exportConstruct = useWorkbenchStore((s) => s.exportConstruct);
  const copyToClipboard = useWorkbenchStore((s) => s.copyToClipboard);
  const rotateActiveOrigin = useWorkbenchStore((s) => s.rotateActiveOrigin);
  const flipActiveConstruct = useWorkbenchStore((s) => s.flipActiveConstruct);

  const [tab, setTab] = useState<TerminalTab>("repl");
  const [shellEverOpened, setShellEverOpened] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [tabCycle, setTabCycle] = useState<{
    prefix: string;
    matches: string[];
    idx: number;
  } | null>(null);
  const [lastCliEquivalent, setLastCliEquivalent] = useState(
    "pstash inspect pET28a-eGFP.dna --sync",
  );
  const [lines, setLines] = useState<ReplLine[]>([
    {
      id: "boot-1",
      kind: "info",
      text: "pStash Bio Console v0.1 — PyMOL-style interactive molecular biology REPL.",
    },
    {
      id: "boot-2",
      kind: "code",
      text: "Click a quick chip below or type `help` to list all molecular biology commands.",
    },
  ]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const xtermHostRef = useRef<HTMLDivElement>(null);
  const xtermMountedRef = useRef(false);
  const xtermInstanceRef = useRef<{
    options: {
      fontFamily?: string;
      fontSize?: number;
      theme?: {
        background?: string;
        foreground?: string;
        cursor?: string;
        selectionBackground?: string;
      };
    };
    focus?: () => void;
  } | null>(null);
  const xtermRefitRef = useRef<(() => void) | null>(null);

  const isDark = theme === "dark";
  const isTauri = isTauriEnvironment();

  const buildXtermTheme = useCallback(
    (dark: boolean) =>
      dark
        ? {
            background: "#0B0D12",
            foreground: "#E2E8F0",
            cursor: "#22D3EE",
            selectionBackground: "rgba(99, 102, 241, 0.35)",
          }
        : {
            background: "#F8FAFC",
            foreground: "#0F172A",
            cursor: "#4F46E5",
            selectionBackground: "rgba(99, 102, 241, 0.25)",
          },
    [],
  );

  useEffect(() => {
    if (isOpen && tab === "shell") {
      setShellEverOpened(true);
    }
  }, [isOpen, tab]);

  // Update xterm typography & size in place and refit once font faces settle (M7)
  useEffect(() => {
    if (!xtermInstanceRef.current) return;
    xtermInstanceRef.current.options.fontFamily = getCanvasFonts(fontPreset).fontMono;
    xtermInstanceRef.current.options.fontSize = getUiScaleXtermFontSize(uiScale);
    xtermRefitRef.current?.();
    let active = true;
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (fonts?.ready) {
      void fonts.ready.then(() => {
        if (active) xtermRefitRef.current?.();
      });
    }
    return () => {
      active = false;
    };
  }, [fontPreset, uiScale]);

  // Update xterm theme in place without tearing down the PTY session (H1)
  useEffect(() => {
    if (!xtermInstanceRef.current) return;
    xtermInstanceRef.current.options.theme = buildXtermTheme(isDark);
  }, [isDark, buildXtermTheme]);

  // Refit xterm grid when shell becomes visible again or drawer expand state changes (M7)
  useEffect(() => {
    if (isOpen && tab === "shell") {
      xtermRefitRef.current?.();
    }
  }, [isOpen, tab, expanded]);

  // Dynamic clickable example chips tailored to the currently open construct
  const dynamicChips = useMemo(() => {
    const firstCds =
      activeConstruct?.features.find((f) => f.type === "CDS") ??
      activeConstruct?.features[0];
    const featName = firstCds?.name;
    return [
      "inspect",
      "annotate",
      "digest EcoRI HindIII",
      ...(featName ? [`select ${featName}`, `crispr ${featName}`] : []),
      "domesticate BsaI",
      "help",
    ];
  }, [activeConstruct]);

  const pushLines = useCallback(
    (entries: Array<{ kind: ReplLine["kind"]; text: string }>) => {
      const ts = Date.now();
      setLines((prev) => [
        ...prev.slice(-240),
        ...entries.map((e, i) => ({
          id: `${ts}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          ...e,
        })),
      ]);
    },
    [],
  );

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [lines, tab, isOpen]);

  useEffect(() => {
    if (isOpen && tab === "repl") {
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [isOpen, tab]);

  // Mount xterm.js lazily once Shell tab is first opened; keep PTY alive across
  // theme switches, tab changes, and drawer hide/show until unmount (H1 + M7).
  useEffect(() => {
    if (!shellEverOpened || !xtermHostRef.current || xtermMountedRef.current) {
      return;
    }

    let disposed = false;
    let cleanupFn: (() => void) | null = null;

    void (async () => {
      try {
        const [{ Terminal }, { FitAddon }] = await Promise.all([
          import("@xterm/xterm"),
          import("@xterm/addon-fit"),
        ]);
        const hostEl = xtermHostRef.current;
        if (disposed || !hostEl) return;

        const initialThemeDark = useWorkbenchStore.getState().theme === "dark";
        const term = new Terminal({
          cursorBlink: true,
          fontSize: getUiScaleXtermFontSize(useWorkbenchStore.getState().uiScale),
          fontFamily: getCanvasFonts(useWorkbenchStore.getState().fontPreset).fontMono,
          theme: buildXtermTheme(initialThemeDark),
        });
        const fitAddon = new FitAddon();
        term.loadAddon(fitAddon);
        term.open(hostEl);
        if (hostEl.clientWidth > 0 && hostEl.clientHeight > 0) {
          fitAddon.fit();
        }
        xtermMountedRef.current = true;
        xtermInstanceRef.current = term;

        const invoke = getTauriInvoke();
        let activeSessionId: string | null = null;
        let unlistenData: (() => void) | null = null;
        let unlistenExit: (() => void) | null = null;
        let ptyConnected = false;
        let lastSentCols = term.cols || 100;
        let lastSentRows = term.rows || 20;
        let refitRaf = 0;

        const scheduleRefit = () => {
          if (disposed || refitRaf !== 0) return;
          refitRaf = requestAnimationFrame(() => {
            refitRaf = 0;
            if (disposed) return;
            const host = xtermHostRef.current;
            if (!host || host.clientWidth === 0 || host.clientHeight === 0) return;
            try {
              fitAddon.fit();
              if (
                ptyConnected &&
                activeSessionId &&
                invoke &&
                (term.cols !== lastSentCols || term.rows !== lastSentRows)
              ) {
                lastSentCols = term.cols;
                lastSentRows = term.rows;
                void invoke("pty_resize", {
                  sessionId: activeSessionId,
                  cols: term.cols,
                  rows: term.rows,
                }).catch(() => {});
              }
            } catch {
              // ignore
            }
          });
        };
        xtermRefitRef.current = scheduleRefit;

        if (isTauri && invoke) {
          try {
            const spawned = await invoke<{
              sessionId: string;
              shell: string;
              cols: number;
              rows: number;
            }>("pty_spawn", {
              cols: term.cols || 100,
              rows: term.rows || 20,
            });
            if (disposed) {
              void invoke("pty_kill", { sessionId: spawned.sessionId }).catch(() => {});
              term.dispose();
              xtermInstanceRef.current = null;
              xtermRefitRef.current = null;
              xtermMountedRef.current = false;
              return;
            }
            activeSessionId = spawned.sessionId;
            lastSentCols = spawned.cols || term.cols || 100;
            lastSentRows = spawned.rows || term.rows || 20;
            ptyConnected = true;

            const win = window as unknown as {
              __TAURI__?: {
                event?: {
                  listen?: <T>(
                    event: string,
                    cb: (evt: { payload: T }) => void,
                  ) => Promise<() => void>;
                };
              };
            };
            const listen = win.__TAURI__?.event?.listen;
            if (listen) {
              unlistenData = await listen<{ sessionId: string; data: string }>(
                "pty://data",
                (evt) => {
                  if (evt.payload?.sessionId === activeSessionId) {
                    term.write(evt.payload.data);
                  }
                },
              );
              unlistenExit = await listen<{
                sessionId: string;
                code?: number | null;
              }>("pty://exit", (evt) => {
                if (evt.payload?.sessionId === activeSessionId) {
                  term.writeln(
                    `\r\n\x1b[90m[PTY exited with code ${evt.payload.code ?? 0}]\x1b[0m`,
                  );
                  activeSessionId = null;
                }
              });
            }
            scheduleRefit();
          } catch (err) {
            term.writeln(
              `\x1b[33m[PTY fallback]\x1b[0m Could not attach native shell: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
        }

        if (!ptyConnected) {
          term.writeln("\x1b[1;36mpStash CLI Recipes (Web Preview)\x1b[0m");
          term.writeln(
            "\x1b[90mNative PTY shell activates automatically inside pStash Desktop (Tauri).\x1b[0m",
          );
          term.writeln(
            "\x1b[90mUse the Bio REPL tab for instant in-browser commands, or copy a CLI recipe on the right.\x1b[0m",
          );
          term.write("\r\n\x1b[32mpstash\x1b[0m $ ");
        }

        let buf = "";
        const dataDisp = term.onData((data) => {
          if (ptyConnected && activeSessionId && invoke) {
            void invoke("pty_write", {
              sessionId: activeSessionId,
              data,
            }).catch(() => {});
            return;
          }
          if (data === "\r") {
            const cmd = buf.trim();
            term.write("\r\n");
            if (cmd) {
              if (cmd === "clear") {
                term.clear();
              } else if (cmd === "help") {
                term.writeln(
                  "Available CLI commands: pstash inspect | annotate | digest | clone | verify | migrate | mcp | install-agent",
                );
              } else {
                term.writeln(
                  `\x1b[33m[web preview]\x1b[0m Run in your local terminal: \x1b[36m${cmd}\x1b[0m`,
                );
              }
            }
            buf = "";
            term.write("\x1b[32mpstash\x1b[0m $ ");
          } else if (data === "\u007F") {
            if (buf.length > 0) {
              buf = buf.slice(0, -1);
              term.write("\b \b");
            }
          } else if (data >= " ") {
            buf += data;
            term.write(data);
          }
        });

        window.addEventListener("resize", scheduleRefit);
        const resizeObs =
          typeof ResizeObserver !== "undefined"
            ? new ResizeObserver(() => scheduleRefit())
            : null;
        resizeObs?.observe(hostEl);

        cleanupFn = () => {
          if (refitRaf !== 0) cancelAnimationFrame(refitRaf);
          resizeObs?.disconnect();
          window.removeEventListener("resize", scheduleRefit);
          dataDisp.dispose();
          unlistenData?.();
          unlistenExit?.();
          if (activeSessionId && invoke) {
            void invoke("pty_kill", { sessionId: activeSessionId }).catch(() => {});
          }
          term.dispose();
          xtermInstanceRef.current = null;
          xtermRefitRef.current = null;
          xtermMountedRef.current = false;
        };
      } catch {
        // xterm unavailable in headless test env
      }
    })();

    return () => {
      disposed = true;
      cleanupFn?.();
    };
  }, [shellEverOpened, isTauri, buildXtermTheme]);

  // Top-border drag handle to resize drawer smoothly (rAF-coalesced, persist on release — M3)
  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const targetEl = e.currentTarget;
      const pointerId = e.pointerId;
      const startY = e.clientY;
      const startH = expanded ? 360 : terminalHeight;
      const maxH = Math.min(520, Math.floor(window.innerHeight * 0.55));
      let pendingH: number | null = null;
      let latestH = startH;
      let rafId = 0;

      try {
        targetEl.setPointerCapture(pointerId);
      } catch {
        // ignore
      }
      setResizing(true);
      setExpanded(false);

      const onMove = (ev: PointerEvent) => {
        const delta = startY - ev.clientY;
        pendingH = Math.max(140, Math.min(maxH, startH + delta));
        latestH = pendingH;
        if (rafId === 0) {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            if (pendingH !== null) {
              setTerminalHeight(pendingH, false);
              pendingH = null;
            }
          });
        }
      };

      const cleanup = () => {
        if (rafId !== 0) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        setTerminalHeight(latestH, true);
        setResizing(false);
        try {
          if (targetEl.hasPointerCapture(pointerId)) {
            targetEl.releasePointerCapture(pointerId);
          }
        } catch {
          // ignore
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
        window.removeEventListener("blur", cleanup);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
      window.addEventListener("blur", cleanup);
    },
    [expanded, terminalHeight, setTerminalHeight],
  );

  const executeRepl = async (rawCmd: string) => {
    const trimmed = rawCmd.trim();
    if (!trimmed) return;

    setHistory((h) => [trimmed, ...h.slice(0, 49)]);
    setHistoryIdx(-1);
    setTabCycle(null);
    pushLines([{ kind: "input", text: `> ${trimmed}` }]);

    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const args = parts.slice(1);

    const requireActive = (): Construct | null => {
      if (!activeConstruct) {
        pushLines([{ kind: "error", text: "No construct is currently open." }]);
        return null;
      }
      return activeConstruct;
    };

    try {
      switch (cmd) {
        case "help": {
          pushLines([
            { kind: "info", text: "pStash Bio REPL Commands:" },
            { kind: "code", text: "  inspect                       Summarize active construct, GC%, features, methylation" },
            { kind: "code", text: "  ls | open <name>              List vault constructs or switch tab" },
            { kind: "code", text: "  select <start>..<end>|<feat>  Highlight bases or feature on map & sequence" },
            { kind: "code", text: "  origin <bp|feature>           Rotate circular construct origin (bp 1) to position" },
            { kind: "code", text: "  flip                          Reverse-complement active construct & remap features" },
            { kind: "code", text: "  digest <Enz1> [Enz2...]       Virtual restriction digest + open Gel preview" },
            { kind: "code", text: "  annotate                      Auto-annotate construct against Common + custom features" },
            { kind: "code", text: "  domesticate [BsaI] [ecoli]    Silent Type IIS domestication (100% protein identity)" },
            { kind: "code", text: "  mutate <feature> <Y66H>       Codon-aware site-directed mutagenesis + open mutant" },
            { kind: "code", text: "  crispr [feature] [SpCas9]     Design top ranked CRISPR gRNAs + open CRISPR panel" },
            { kind: "code", text: "  codon-opt <feature> <host>    Optimize CDS codons (ecoli|human|mouse|yeast|cho|insect)" },
            { kind: "code", text: "  tm <DNA> | revcomp <DNA>      Instant Q5/Phusion/Taq Tm or reverse complement" },
            { kind: "code", text: "  export dna|gb|ape|fasta|svg   Export active construct" },
            { kind: "code", text: "  copy-cli | clear              Copy equivalent CLI command or clear console" },
          ]);
          return;
        }

        case "clear": {
          setLines([]);
          return;
        }

        case "ls": {
          pushLines(
            constructs.map((c) => ({
              kind: c.id === activeConstruct?.id ? "success" : "code",
              text: `${c.id === activeConstruct?.id ? "*" : " "} ${c.name.padEnd(20)} ${String(c.sequence.length).padStart(6)} bp  ${c.topology.padEnd(9)} ${c.features.length} features`,
            })),
          );
          return;
        }

        case "open": {
          if (args.length === 0) {
            pushLines([{ kind: "warn", text: "Usage: open <construct-name>" }]);
            return;
          }
          const name = args.join(" ");
          const lower = name.trim().toLowerCase();
          const match = constructs.find(
            (c) =>
              c.name.toLowerCase() === lower ||
              c.id.toLowerCase() === lower ||
              c.name.toLowerCase().includes(lower),
          );
          if (!match) {
            pushLines([
              { kind: "error", text: `Construct "${name}" not found in vault. Run \`ls\` to view available constructs.` },
            ]);
            return;
          }
          openConstructByName(name);
          pushLines([{ kind: "success", text: `Opened ${match.name} (${match.sequence.length.toLocaleString()} bp)` }]);
          return;
        }

        case "inspect": {
          const c = requireActive();
          if (!c) return;
          const gc = gcContent(c.sequence);
          const uniqueSites = findRestrictionSites(c, { uniqueOnly: true });
          const uniqueNames = Array.from(new Set(uniqueSites.map((s) => s.enzymeName)));
          setLastCliEquivalent(`pstash inspect "${c.name}.dna" --json`);
          pushLines([
            {
              kind: "success",
              text: `${c.name} — ${c.sequence.length.toLocaleString()} bp (${c.topology}, ${c.moleculeType}) · GC ${gc.toFixed(1)}%`,
            },
            {
              kind: "code",
              text: `Features (${c.features.length}): ${c.features.map((f) => f.name).join(", ") || "none"}`,
            },
            {
              kind: "code",
              text: `Unique cutters (${uniqueNames.length}): ${uniqueNames.slice(0, 14).join(", ")}${uniqueNames.length > 14 ? "…" : ""}`,
            },
          ]);
          return;
        }

        case "select": {
          const c = requireActive();
          if (!c) return;
          if (args.length === 0) {
            pushLines([{ kind: "warn", text: "Usage: select 1200..1850  OR  select eGFP" }]);
            return;
          }
          const argStr = args.join(" ");
          const rangeMatch = argStr.match(/^(\d+)\s*(?:\.\.|-|:)\s*(\d+)$/);
          if (rangeMatch) {
            const s = Math.max(1, Number(rangeMatch[1]));
            const e = Math.min(c.sequence.length, Number(rangeMatch[2]));
            selectRange(s - 1, e, s > e, true);
            const sub = sliceCircular(c.sequence, s - 1, e);
            pushLines([
              {
                kind: "success",
                text: `Selected ${s.toLocaleString()}..${e.toLocaleString()} (${sub.length.toLocaleString()} bp, GC ${gcContent(sub).toFixed(1)}%)`,
              },
            ]);
            return;
          }
          const feat = c.features.find(
            (f) =>
              f.name.toLowerCase() === argStr.toLowerCase() ||
              f.name.toLowerCase().includes(argStr.toLowerCase()),
          );
          if (!feat || feat.segments.length === 0) {
            pushLines([{ kind: "error", text: `Feature "${argStr}" not found on ${c.name}.` }]);
            return;
          }
          const start = feat.segments[0].start;
          const end = feat.segments[feat.segments.length - 1].end;
          const wraps =
            c.topology === "circular" &&
            (end < start || feat.segments.some((s) => s.start > s.end));
          selectRange(start, end, wraps, true);
          pushLines([
            {
              kind: "success",
              text: `Selected feature ${feat.name} (${(start + 1).toLocaleString()}..${end.toLocaleString()} bp, ${feat.type})`,
            },
          ]);
          return;
        }

        case "origin": {
          const c = requireActive();
          if (!c) return;
          if (c.topology !== "circular") {
            pushLines([
              {
                kind: "warn",
                text: `${c.name} is linear — origin rotation only applies to circular constructs.`,
              },
            ]);
            return;
          }
          if (args.length === 0) {
            pushLines([
              {
                kind: "warn",
                text: "Usage: origin <bp | featureName>  (e.g. origin 5130  or  origin eGFP)",
              },
            ]);
            return;
          }
          const argStr = args.join(" ");
          const num = Number(argStr);
          if (Number.isFinite(num) && /^\d+$/.test(argStr.trim())) {
            const origin0 = Math.max(0, Math.min(c.sequence.length - 1, Math.floor(num) - 1));
            rotateActiveOrigin(origin0);
            pushLines([
              {
                kind: "success",
                text: `Rotated ${c.name} origin to bp ${(origin0 + 1).toLocaleString()}.`,
              },
            ]);
            return;
          }
          const feat = c.features.find(
            (f) =>
              f.name.toLowerCase() === argStr.toLowerCase() ||
              f.name.toLowerCase().includes(argStr.toLowerCase()),
          );
          if (!feat || feat.segments.length === 0) {
            pushLines([
              {
                kind: "error",
                text: `Feature or coordinate "${argStr}" not found on ${c.name}.`,
              },
            ]);
            return;
          }
          const start0 = feat.segments[0].start;
          rotateActiveOrigin(start0);
          pushLines([
            {
              kind: "success",
              text: `Rotated ${c.name} origin to ${feat.name} start (bp ${(start0 + 1).toLocaleString()}).`,
            },
          ]);
          return;
        }

        case "flip": {
          const c = requireActive();
          if (!c) return;
          flipActiveConstruct();
          pushLines([
            {
              kind: "success",
              text: `Flipped ${c.name} (5'↔3' reverse complement; ${c.features.length} features remapped).`,
            },
          ]);
          return;
        }

        case "digest": {
          const c = requireActive();
          if (!c) return;
          if (args.length === 0) {
            pushLines([{ kind: "warn", text: "Usage: digest EcoRI [HindIII ...]" }]);
            return;
          }
          const frags = simulateDigest(c, args);
          // Merge requested enzymes with active enzymes instead of silently discarding user's map enzymes
          const merged = Array.from(new Set([...activeEnzymes, ...args]));
          setActiveEnzymes(merged);
          setRightInspectorTab("gel");
          setLastCliEquivalent(
            `pstash digest "${c.name}.dna" --enzymes ${args.join(",")} --sync`,
          );
          pushLines([
            {
              kind: "success",
              text: `Digest of ${c.name} with ${args.join(" + ")} → ${frags.length} fragment(s):`,
            },
            ...frags.map((f, idx) => ({
              kind: "code" as const,
              text: `  #${idx + 1}: ${f.length.toLocaleString().padStart(6)} bp  (${(f.start + 1).toLocaleString()}..${f.end.toLocaleString()})  [${f.leftEnzyme ?? "end"} → ${f.rightEnzyme ?? "end"}]`,
            })),
          ]);
          return;
        }

        case "annotate": {
          const c = requireActive();
          if (!c) return;
          const expectedRev = constructRevisions[c.id] ?? 1;
          setLastCliEquivalent(`pstash annotate "${c.name}.dna" --sync`);
          const res = await runAutoAnnotateAsync(c, customFeatures);
          if (res.newFeatures.length === 0) {
            pushLines([
              {
                kind: "info",
                text: `No new features added (${c.features.length} already annotated).`,
              },
            ]);
          } else {
            const committed = updateConstructIfRevision(
              res.construct,
              expectedRev,
              `REPL auto-annotate (+${res.newFeatures.length})`,
            );
            if (committed) {
              pushLines([
                {
                  kind: "success",
                  text: `Added ${res.newFeatures.length} feature(s): ${res.newFeatures.map((f) => f.name).join(", ")}`,
                },
              ]);
            } else {
              pushLines([
                {
                  kind: "warn",
                  text: `Skipped applying stale annotation because ${c.name} was edited during scan.`,
                },
              ]);
            }
          }
          return;
        }

        case "domesticate": {
          const c = requireActive();
          if (!c) return;
          const enzyme = args[0] || "BsaI";
          const organism = (args[1] as TargetOrganism) || "ecoli";
          const res = domesticateSequence(c, { enzyme, organism });
          setLastCliEquivalent(
            `pstash domesticate "${c.name}.dna" --enzyme ${enzyme} --organism ${organism} --sync`,
          );
          if (res.sitesRemoved === 0) {
            pushLines([
              {
                kind: "info",
                text: `${c.name} has 0 internal ${enzyme} sites — already domesticated!`,
              },
            ]);
            return;
          }
          updateConstruct(res.domesticatedConstruct, `Domesticate ${enzyme}`);
          pushLines([
            {
              kind: "success",
              text: `Removed ${res.sitesRemoved} ${enzyme} site(s) · Remaining: ${res.sitesRemaining} · Protein Identity: ${res.proteinIdentityPreserved ? "100% VERIFIED" : "CHECK"}`,
            },
            ...res.mutations.slice(0, 8).map((m) => ({
              kind: "code" as const,
              text: `  bp ${(m.position + 1).toLocaleString()}: ${m.refBase}→${m.altBase}${m.cdsName ? ` (${m.cdsName}: ${m.refCodon}→${m.altCodon} [${m.aminoAcid}])` : " (non-coding)"}`,
            })),
          ]);
          return;
        }

        case "mutate": {
          const c = requireActive();
          if (!c) return;
          if (args.length < 2) {
            pushLines([
              { kind: "warn", text: "Usage: mutate <featureName> <AAmut>  (e.g. mutate eGFP Y66H)" },
            ]);
            return;
          }
          const [featName, aaMut] = args;
          const res = designMutagenesis(c, {
            mode: "codon_change",
            cdsFeatureName: featName,
            aaMutation: aaMut,
            thermo: { polymerase: defaultPolymerase },
            productName: `${c.name}_${aaMut}`,
          });
          addConstruct(res.construct, true);
          setLastCliEquivalent(
            `pstash clone sdm "${c.name}.dna" --feature ${featName} --aa ${aaMut} --sync`,
          );
          pushLines([
            {
              kind: "success",
              text: `Created mutant ${res.construct.name} (${featName} ${aaMut}) with ${res.primers.length} SDM primers!`,
            },
            ...res.primers.map((p) => ({
              kind: "code" as const,
              text: `  ${p.name}: 5'-${p.sequence}-3' (${p.sequence.length} nt, Tm ${p.tm?.toFixed(1) ?? "—"}°C)`,
            })),
          ]);
          return;
        }

        case "crispr": {
          const c = requireActive();
          if (!c) return;
          const targetFeatureName = args[0];
          const res = designCrisprGuides(c, {
            targetFeatureName,
            casEnzyme: "SpCas9",
            maxGuides: 10,
          });
          updateConstruct({ ...c, crisprGuides: res.guides }, "Design CRISPR guides");
          setRightInspectorTab("crispr");
          setLastCliEquivalent(
            `pstash crispr "${c.name}.dna"${targetFeatureName ? ` --feature ${targetFeatureName}` : ""} --cas SpCas9`,
          );
          pushLines([
            {
              kind: "success",
              text: `Found ${res.guides.length} ranked SpCas9 guides (${res.totalCandidatesScanned} scanned):`,
            },
            ...res.guides.slice(0, 5).map((g, i) => ({
              kind: "code" as const,
              text: `  #${i + 1}  ${g.spacer}-${g.pam}  RS2:${g.onTargetScore.toFixed(0)}  Spec:${g.specificityScore.toFixed(0)}  GC:${g.gcPercent.toFixed(0)}%  bp ${(g.cutPosition + 1).toLocaleString()}`,
            })),
          ]);
          return;
        }

        case "codon-opt": {
          const c = requireActive();
          if (!c) return;
          if (args.length < 1) {
            pushLines([
              {
                kind: "warn",
                text: "Usage: codon-opt <featureName> [ecoli|human|mouse|yeast|cho|insect]",
              },
            ]);
            return;
          }
          const featName = args[0];
          const organism = (args[1]?.toLowerCase() as TargetOrganism) || "human";
          const feat = c.features.find(
            (f) => f.name.toLowerCase() === featName.toLowerCase(),
          );
          if (!feat || feat.segments.length === 0) {
            pushLines([
              { kind: "error", text: `CDS feature "${featName}" not found on ${c.name}.` },
            ]);
            return;
          }
          const seg = feat.segments[0];
          const endSeg = feat.segments[feat.segments.length - 1];
          try {
            const res = optimizeCodons(c, {
              organism,
              featureName: feat.name,
              cdsStart: seg.start,
              cdsEnd: endSeg.end,
              cdsStrand: feat.strand === -1 ? -1 : feat.strand === 1 ? 1 : undefined,
              translationTable: feat.translationTable,
              avoidEnzymes: ["BsaI", "BsmBI"],
            });
            if (res.updatedConstruct) {
              updateConstruct(
                res.updatedConstruct,
                `Codon-optimize ${feat.name} for ${organism}`,
              );
            }
            setLastCliEquivalent(
              `pstash codon-opt "${c.name}.dna" --feature ${feat.name} --organism ${organism} --sync`,
            );
            pushLines([
              {
                kind: "success",
                text: `Optimized ${feat.name} for ${organism}: CAI ${res.originalCai.toFixed(2)}→${res.optimizedCai.toFixed(2)}, GC ${res.originalGcPercent.toFixed(1)}%→${res.optimizedGcPercent.toFixed(1)}%, ${res.codonsChanged} codons changed · Protein 100% verified: ${res.proteinIdentityVerified}`,
              },
            ]);
          } catch (err) {
            pushLines([
              {
                kind: "error",
                text: err instanceof Error ? err.message : String(err),
              },
            ]);
          }
          return;
        }

        case "tm": {
          const seq = (args[0] || "").toUpperCase().replace(/[^ACGTU]/g, "");
          if (seq.length < 6) {
            pushLines([{ kind: "warn", text: "Usage: tm <DNA_SEQUENCE> (min 6 nt)" }]);
            return;
          }
          const res = calculateTm(seq, { polymerase: defaultPolymerase });
          pushLines([
            {
              kind: "success",
              text: `${seq.length} nt · ${defaultPolymerase.toUpperCase()} Tm ${res.tm.toFixed(1)}°C (Basic ${res.tmBasic.toFixed(1)}°C) · GC ${res.gcPercent.toFixed(1)}% · ΔG ${res.deltaG.toFixed(1)} kcal/mol`,
            },
          ]);
          return;
        }

        case "revcomp": {
          const seq = (args[0] || "").toUpperCase();
          if (!seq) {
            pushLines([{ kind: "warn", text: "Usage: revcomp <DNA_SEQUENCE>" }]);
            return;
          }
          const rc = reverseComplement(seq);
          pushLines([{ kind: "code", text: `5'-${rc}-3'` }]);
          return;
        }

        case "translate": {
          const c = requireActive();
          if (!c) return;
          const argStr = args.join(" ");
          const feat = argStr
            ? c.features.find((f) => f.name.toLowerCase() === argStr.toLowerCase())
            : undefined;
          let seq = "";
          if (feat && feat.segments.length > 0) {
            const raw = feat.segments
              .map((s) =>
                s.start > s.end && c.topology === "circular"
                  ? sliceCircular(c.sequence, s.start, s.end)
                  : c.sequence.slice(s.start, s.end),
              )
              .join("");
            seq = feat.strand === -1 ? reverseComplement(raw, c.moleculeType === "RNA") : raw;
          } else {
            seq = argStr.replace(/[^ACGTU]/gi, "");
          }
          if (!seq) {
            pushLines([{ kind: "warn", text: "Usage: translate <featureName | DNA>" }]);
            return;
          }
          const aa = translateDna(seq);
          pushLines([
            {
              kind: "code",
              text: `${aa.length} aa: ${aa.length > 96 ? `${aa.slice(0, 96)}…` : aa}`,
            },
          ]);
          return;
        }

        case "export": {
          const c = requireActive();
          if (!c) return;
          const fmt = (args[0]?.toLowerCase() || "dna") as ExportFileFormat;
          if (!["dna", "gb", "ape", "fasta", "pstash", "svg"].includes(fmt)) {
            pushLines([
              { kind: "warn", text: "Supported formats: dna, gb, ape, fasta, pstash, svg" },
            ]);
            return;
          }
          exportConstruct(c, fmt);
          setLastCliEquivalent(`pstash convert "${c.name}.pstash.json" --to ${fmt}`);
          pushLines([
            {
              kind: "success",
              text: `Exported ${c.name}.${fmt === "pstash" ? "pstash.json" : fmt}`,
            },
          ]);
          return;
        }

        case "copy-cli": {
          void copyToClipboard(lastCliEquivalent, "CLI command");
          pushLines([{ kind: "success", text: `Copied: ${lastCliEquivalent}` }]);
          return;
        }

        default: {
          pushLines([
            {
              kind: "error",
              text: `Unknown command "${cmd}". Type "help" for available Bio REPL commands.`,
            },
          ]);
        }
      }
    } catch (err) {
      pushLines([
        {
          kind: "error",
          text: err instanceof Error ? err.message : String(err),
        },
      ]);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (input.trim()) {
        setInput("");
        setTabCycle(null);
      } else {
        setOpen(false);
      }
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      const val = input;
      setInput("");
      setTabCycle(null);
      void executeRepl(val);
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (history.length === 0) return;
      const next = Math.min(history.length - 1, historyIdx + 1);
      setHistoryIdx(next);
      setInput(history[next] ?? "");
      setTabCycle(null);
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setInput("");
      } else {
        const next = historyIdx - 1;
        setHistoryIdx(next);
        setInput(history[next] ?? "");
      }
      setTabCycle(null);
      return;
    }

    // WCAG 2.1.2 NO KEYBOARD TRAP: Only preventDefault on Tab when !shiftKey AND an actual candidate matches!
    if (e.key === "Tab" && !e.shiftKey) {
      const tokens = input.split(/\s+/);
      const last = tokens[tokens.length - 1] ?? "";
      if (!last) return; // Allow normal Tab focus traversal when input is empty or ends with space!

      // Cycle existing autocomplete candidates if user presses Tab repeatedly
      if (
        tabCycle &&
        tabCycle.matches.length > 1 &&
        tabCycle.matches[tabCycle.idx] === last
      ) {
        e.preventDefault();
        const nextIdx = (tabCycle.idx + 1) % tabCycle.matches.length;
        tokens[tokens.length - 1] = tabCycle.matches[nextIdx];
        setInput(tokens.join(" "));
        setTabCycle({ ...tabCycle, idx: nextIdx });
        return;
      }

      const lower = last.toLowerCase();
      let pool: string[] = [];
      if (tokens.length === 1) {
        pool = REPL_COMMANDS;
      } else {
        const featNames = activeConstruct?.features.map((f) => f.name) ?? [];
        const constructNames = constructs.map((c) => c.name);
        pool = [...featNames, ...ALL_ENZYME_NAMES, ...constructNames];
      }

      const matches = Array.from(
        new Set(pool.filter((item) => item.toLowerCase().startsWith(lower))),
      );
      if (matches.length === 0) return; // No match -> let Tab move focus normally!
      // If exact single match already typed, let Tab move focus normally so user is never trapped!
      if (matches.length === 1 && matches[0].toLowerCase() === lower) return;

      e.preventDefault();
      tokens[tokens.length - 1] = matches[0];
      setInput(tokens.join(" "));
      setTabCycle({ prefix: lower, matches, idx: 0 });
    }
  };

  if (!isOpen && !shellEverOpened) return null;

  const heightStyle = expanded
    ? { height: "min(360px, 45vh)" }
    : { height: `min(${terminalHeight}px, 48vh)` };

  return (
    <section
      aria-label="Bio Console and Shell Drawer"
      aria-hidden={!isOpen || undefined}
      style={isOpen ? heightStyle : undefined}
      className={
        !isOpen
          ? "hidden"
          : `shrink-0 border-t flex flex-col cg-drawer-up ${
              resizing
                ? "select-none"
                : "transition-[height] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
            } ${
              isDark
                ? "bg-[#0B0D12] border-white/[0.1] text-slate-200"
                : "bg-slate-50 border-slate-300 text-slate-800"
            }`
      }
    >
      {/* Draggable Top Resize Handle */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize Bio Console drawer"
        aria-valuenow={terminalHeight}
        aria-valuemin={140}
        aria-valuemax={520}
        tabIndex={0}
        onPointerDown={handleResizePointerDown}
        onDoubleClick={() => {
          setExpanded(false);
          setTerminalHeight(DEFAULT_TERMINAL_HEIGHT);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setExpanded(false);
            setTerminalHeight(terminalHeight + 24);
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            setExpanded(false);
            setTerminalHeight(terminalHeight - 24);
          }
        }}
        title="Drag up/down to resize · Double-click to reset"
        className={`h-1.5 shrink-0 cursor-row-resize relative group ${
          resizing
            ? "bg-indigo-500/50"
            : isDark
              ? "hover:bg-indigo-500/35"
              : "hover:bg-indigo-500/30"
        }`}
      >
        <span
          aria-hidden="true"
          className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-1 w-10 rounded-full ${
            resizing
              ? "bg-indigo-400"
              : isDark
                ? "bg-white/20 group-hover:bg-indigo-400"
                : "bg-slate-400/70 group-hover:bg-indigo-500"
          }`}
        />
      </div>

      {/* Drawer Header */}
      <div
        className={`h-8 shrink-0 px-3 flex items-center justify-between border-b text-xs ${
          isDark
            ? "bg-[#12151E] border-white/[0.07]"
            : "bg-slate-100 border-slate-200"
        }`}
      >
        <div role="tablist" aria-label="Console modes" className="flex items-center gap-1">
          <TerminalIcon
            className={`w-3.5 h-3.5 mr-1 ${isDark ? "text-cyan-400" : "text-cyan-700"}`}
          />
          <button
            type="button"
            role="tab"
            aria-selected={tab === "repl"}
            onClick={() => setTab("repl")}
            className={`px-2 py-0.5 rounded font-medium transition-colors cursor-pointer ${
              tab === "repl"
                ? isDark
                  ? "bg-white/10 text-cyan-300"
                  : "bg-white text-cyan-800 shadow-2xs"
                : isDark
                  ? "text-slate-400 hover:text-slate-200"
                  : "text-slate-600 hover:text-slate-900"
            }`}
          >
            Bio REPL
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "shell"}
            onClick={() => setTab("shell")}
            className={`px-2 py-0.5 rounded font-medium transition-colors cursor-pointer ${
              tab === "shell"
                ? isDark
                  ? "bg-white/10 text-indigo-300"
                  : "bg-white text-indigo-800 shadow-2xs"
                : isDark
                  ? "text-slate-400 hover:text-slate-200"
                  : "text-slate-600 hover:text-slate-900"
            }`}
          >
            {isTauri ? "Shell PTY" : "CLI Recipes (Web Preview)"}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {tab === "repl" && (
            <>
              <button
                type="button"
                onClick={() => void copyToClipboard(lastCliEquivalent, "CLI command")}
                title={`Copy equivalent CLI: ${lastCliEquivalent}`}
                className={`h-6 px-2 rounded text-[11px] font-mono flex items-center gap-1 transition-colors cursor-pointer ${
                  isDark
                    ? "bg-white/[0.06] hover:bg-white/10 text-slate-300"
                    : "bg-white border border-slate-300 text-slate-700 hover:bg-slate-50"
                }`}
              >
                <Copy className="w-3 h-3" />
                Copy CLI
              </button>
              <button
                type="button"
                aria-label="Clear console output"
                onClick={() => setLines([])}
                title="Clear Console"
                className={`p-1 rounded cursor-pointer ${
                  isDark
                    ? "text-slate-400 hover:text-slate-100"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            aria-label={expanded ? "Compact console height" : "Expand console height"}
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? "Compact height" : "Expand height"}
            className={`p-1 rounded cursor-pointer ${
              isDark
                ? "text-slate-400 hover:text-slate-100"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            {expanded ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            type="button"
            aria-label="Close Bio Console"
            onClick={() => setOpen(false)}
            title="Close Console (Ctrl+` or Esc)"
            className={`p-1 rounded cursor-pointer ${
              isDark
                ? "text-slate-400 hover:text-slate-100"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Bio REPL Body */}
      {tab === "repl" && (
        <div role="tabpanel" className="flex-1 min-h-0 flex flex-col font-mono text-xs">
          <div
            ref={scrollRef}
            onClick={() => inputRef.current?.focus()}
            className="flex-1 overflow-y-auto px-3 py-2 space-y-0.5 cursor-text"
          >
            {lines.map((line) => {
              const cls =
                line.kind === "input"
                  ? isDark
                    ? "text-cyan-400 font-semibold mt-1"
                    : "text-cyan-800 font-semibold mt-1"
                  : line.kind === "success"
                    ? isDark
                      ? "text-emerald-400"
                      : "text-emerald-800"
                    : line.kind === "warn"
                      ? isDark
                        ? "text-amber-300"
                        : "text-amber-800"
                      : line.kind === "error"
                        ? isDark
                          ? "text-rose-400"
                          : "text-rose-700"
                        : line.kind === "info"
                          ? isDark
                            ? "text-indigo-300"
                            : "text-indigo-800"
                          : isDark
                            ? "text-slate-300"
                            : "text-slate-700";
              return (
                <div
                  key={line.id}
                  className={`whitespace-pre-wrap break-all leading-relaxed ${cls}`}
                >
                  {line.text}
                </div>
              );
            })}
          </div>

          {/* Clickable Dynamic Example Chips */}
          <div
            className={`px-3 py-1 flex items-center gap-1.5 overflow-x-auto no-scrollbar border-t ${
              isDark
                ? "bg-[#0E1118] border-white/[0.06]"
                : "bg-slate-100/80 border-slate-200"
            }`}
          >
            <span
              className={`font-sans text-[11px] shrink-0 ${
                isDark ? "text-slate-400" : "text-slate-600"
              }`}
            >
              Try:
            </span>
            {dynamicChips.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => void executeRepl(chip)}
                className={`px-2 py-0.5 rounded-md text-[11px] shrink-0 transition-colors cursor-pointer ${
                  isDark
                    ? "bg-white/[0.06] hover:bg-cyan-500/20 text-slate-300 hover:text-cyan-200"
                    : "bg-white hover:bg-indigo-50 text-slate-700 hover:text-indigo-800 border border-slate-300/80"
                }`}
              >
                {chip}
              </button>
            ))}
          </div>

          {/* Prompt Bar */}
          <div
            className={`h-8 shrink-0 px-3 flex items-center gap-2 border-t ${
              isDark
                ? "bg-[#10131C] border-white/[0.07]"
                : "bg-white border-slate-200"
            }`}
          >
            <span
              className={`flex items-center gap-1 shrink-0 font-semibold ${
                isDark ? "text-cyan-400" : "text-cyan-800"
              }`}
            >
              <span>{activeConstruct?.name ?? "bio"}</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </span>
            <input
              ref={inputRef}
              type="text"
              aria-label="Bio REPL command input"
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                setTabCycle(null);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Type command (Tab completes matching enzymes & features; Esc clears/closes)…"
              className={`flex-1 bg-transparent text-xs ${
                isDark
                  ? "text-slate-100 placeholder:text-slate-400"
                  : "text-slate-900 placeholder:text-slate-500"
              }`}
            />
          </div>
        </div>
      )}

      {/* Shell PTY (xterm.js) + Quick-Copy CLI Cheat Sheet — kept mounted once opened so PTY survives tab/drawer switches */}
      {shellEverOpened && (
        <div
          role="tabpanel"
          aria-hidden={tab !== "shell" || undefined}
          className={tab === "shell" ? "flex-1 min-h-0 flex overflow-hidden" : "hidden"}
        >
          <div ref={xtermHostRef} className="flex-1 min-w-0 h-full overflow-hidden" />
          <div
            className={`w-76 shrink-0 border-l p-2.5 overflow-y-auto hidden md:block ${
              isDark
                ? "bg-[#12151E] border-white/[0.07]"
                : "bg-white border-slate-200"
            }`}
          >
            <div
              className={`text-[11px] font-semibold uppercase tracking-wider mb-2 ${
                isDark ? "text-slate-400" : "text-slate-600"
              }`}
            >
              Quick-Copy CLI Recipes
            </div>
            <div className="space-y-1.5">
              {CLI_CHEATSHEET.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => void copyToClipboard(item.cmd, item.label)}
                  className={`w-full text-left p-2 rounded-lg border transition-colors cursor-pointer group ${
                    isDark
                      ? "bg-[#0B0D12] border-white/[0.07] hover:border-cyan-500/40"
                      : "bg-slate-50 border-slate-200 hover:border-indigo-400"
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-medium">
                    <span>{item.label}</span>
                    <Copy
                      className={`w-3 h-3 ${
                        isDark
                          ? "text-slate-400 group-hover:text-cyan-400"
                          : "text-slate-500 group-hover:text-indigo-700"
                      }`}
                    />
                  </div>
                  <div
                    className={`mt-0.5 font-mono text-[11px] truncate ${
                      isDark ? "text-slate-400" : "text-slate-600"
                    }`}
                  >
                    {item.cmd}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
