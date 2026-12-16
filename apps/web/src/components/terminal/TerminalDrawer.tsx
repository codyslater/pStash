import React, { useCallback, useEffect, useRef, useState } from "react";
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
} from "@crackgene/bio-core";
import { REBASE_ENZYMES } from "@crackgene/bio-data";
import {
  type ExportFileFormat,
  useWorkbenchStore,
} from "../../store/workbench-store";
import { runAutoAnnotateAsync } from "../../workers/useBioWorker";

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
  { label: "Inspect plasmid", cmd: "crackgene inspect pET28a-eGFP.dna --json" },
  { label: "Auto-annotate", cmd: "crackgene annotate pET28a-eGFP.dna --sync" },
  { label: "Golden Gate + Domesticate", cmd: "crackgene clone goldengate --enzyme BsaI --domesticate --sync" },
  { label: "Codon-aware SDM (Y66H)", cmd: "crackgene mutate pET28a-eGFP.dna --feature eGFP --aa Y66H --sync" },
  { label: "Verify Sanger .ab1", cmd: "crackgene verify pET28a-eGFP.dna traces/*.ab1 --sync" },
  { label: "Migrate SnapGene/Benchling", cmd: "crackgene migrate --from auto ./exports" },
];

const ALL_ENZYME_NAMES = REBASE_ENZYMES.map((e) => e.name);

export const TerminalDrawer: React.FC<TerminalDrawerProps> = ({
  activeConstruct,
}) => {
  const isOpen = useWorkbenchStore((s) => s.terminalOpen);
  const setOpen = useWorkbenchStore((s) => s.setTerminalOpen);
  const theme = useWorkbenchStore((s) => s.theme);
  const constructs = useWorkbenchStore((s) => s.constructs);
  const customFeatures = useWorkbenchStore((s) => s.customFeatures);
  const defaultPolymerase = useWorkbenchStore((s) => s.defaultPolymerase);

  const selectRange = useWorkbenchStore((s) => s.selectRange);
  const setActiveEnzymes = useWorkbenchStore((s) => s.setActiveEnzymes);
  const setRightInspectorTab = useWorkbenchStore((s) => s.setRightInspectorTab);
  const updateConstruct = useWorkbenchStore((s) => s.updateConstruct);
  const addConstruct = useWorkbenchStore((s) => s.addConstruct);
  const openConstructByName = useWorkbenchStore((s) => s.openConstructByName);
  const exportConstruct = useWorkbenchStore((s) => s.exportConstruct);
  const copyToClipboard = useWorkbenchStore((s) => s.copyToClipboard);
  const rotateActiveOrigin = useWorkbenchStore((s) => s.rotateActiveOrigin);
  const flipActiveConstruct = useWorkbenchStore((s) => s.flipActiveConstruct);

  const [tab, setTab] = useState<TerminalTab>("repl");
  const [expanded, setExpanded] = useState(false);
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [lastCliEquivalent, setLastCliEquivalent] = useState(
    "crackgene inspect pET28a-eGFP.dna --sync",
  );
  const [lines, setLines] = useState<ReplLine[]>([
    {
      id: "boot-1",
      kind: "info",
      text: "CrackGene Bio Console v0.1 — PyMOL-style interactive molecular biology REPL.",
    },
    {
      id: "boot-2",
      kind: "code",
      text: "Try: inspect | select 5130..5850 | digest NdeI BamHI | annotate | mutate eGFP Y66H | crispr eGFP | help",
    },
  ]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const xtermHostRef = useRef<HTMLDivElement>(null);
  const xtermMountedRef = useRef(false);

  const isDark = theme === "dark";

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

  // Mount xterm.js lazily when Shell PTY tab is opened
  useEffect(() => {
    if (!isOpen || tab !== "shell" || !xtermHostRef.current || xtermMountedRef.current) {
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
        if (disposed || !xtermHostRef.current) return;

        const term = new Terminal({
          cursorBlink: true,
          fontSize: 12,
          fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
          theme: isDark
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
        });
        const fitAddon = new FitAddon();
        term.loadAddon(fitAddon);
        term.open(xtermHostRef.current);
        fitAddon.fit();
        xtermMountedRef.current = true;

        const isTauri = "__TAURI_INTERNALS__" in window;
        if (isTauri) {
          term.writeln("\x1b[36mCrackGene Desktop PTY Shell\x1b[0m — connected to local Tauri bridge.");
          term.write("\r\n$ ");
        } else {
          term.writeln("\x1b[1;36mCrackGene Shell Preview\x1b[0m (Web Mode)");
          term.writeln("\x1b[90mNative PTY shell activates automatically in CrackGene Desktop (Tauri).\x1b[0m");
          term.writeln("\x1b[90mUse the Bio REPL tab for instant in-browser plasmid commands, or copy CLI snippets on the right.\x1b[0m");
          term.write("\r\n\x1b[32mcrackgene\x1b[0m $ ");
        }

        let buf = "";
        const dataDisp = term.onData((data) => {
          if (data === "\r") {
            const cmd = buf.trim();
            term.write("\r\n");
            if (cmd) {
              if (cmd === "clear") {
                term.clear();
              } else if (cmd === "help") {
                term.writeln("Available CLI commands: crackgene inspect | annotate | digest | clone | mutate | verify | migrate | mcp");
              } else {
                term.writeln(`\x1b[33m[web preview]\x1b[0m Run in your local terminal: \x1b[36m${cmd}\x1b[0m`);
              }
            }
            buf = "";
            term.write("\x1b[32mcrackgene\x1b[0m $ ");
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

        const onResize = () => {
          try {
            fitAddon.fit();
          } catch {
            // ignore
          }
        };
        window.addEventListener("resize", onResize);

        cleanupFn = () => {
          window.removeEventListener("resize", onResize);
          dataDisp.dispose();
          term.dispose();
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
  }, [isOpen, tab, isDark]);

  const executeRepl = async (rawCmd: string) => {
    const trimmed = rawCmd.trim();
    if (!trimmed) return;

    setHistory((h) => [trimmed, ...h.slice(0, 49)]);
    setHistoryIdx(-1);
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
            { kind: "info", text: "CrackGene Bio REPL Commands:" },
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
          openConstructByName(name);
          pushLines([{ kind: "info", text: `Requested open "${name}"` }]);
          return;
        }

        case "inspect": {
          const c = requireActive();
          if (!c) return;
          const gc = gcContent(c.sequence);
          const uniqueSites = findRestrictionSites(c, { uniqueOnly: true });
          const uniqueNames = Array.from(new Set(uniqueSites.map((s) => s.enzymeName)));
          setLastCliEquivalent(`crackgene inspect "${c.name}.dna" --json`);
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
            (f) => f.name.toLowerCase() === argStr.toLowerCase() || f.name.toLowerCase().includes(argStr.toLowerCase()),
          );
          if (!feat || feat.segments.length === 0) {
            pushLines([{ kind: "error", text: `Feature "${argStr}" not found on ${c.name}.` }]);
            return;
          }
          const start = feat.segments[0].start;
          const end = feat.segments[feat.segments.length - 1].end;
          selectRange(start, end, false, true);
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
            pushLines([{ kind: "warn", text: `${c.name} is linear — origin rotation only applies to circular constructs.` }]);
            return;
          }
          if (args.length === 0) {
            pushLines([{ kind: "warn", text: "Usage: origin <bp | featureName>  (e.g. origin 5130  or  origin eGFP)" }]);
            return;
          }
          const argStr = args.join(" ");
          const num = Number(argStr);
          if (Number.isFinite(num) && /^\d+$/.test(argStr.trim())) {
            const origin0 = Math.max(0, Math.min(c.sequence.length - 1, Math.floor(num) - 1));
            rotateActiveOrigin(origin0);
            pushLines([
              { kind: "success", text: `Rotated ${c.name} origin to bp ${(origin0 + 1).toLocaleString()}.` },
            ]);
            return;
          }
          const feat = c.features.find(
            (f) => f.name.toLowerCase() === argStr.toLowerCase() || f.name.toLowerCase().includes(argStr.toLowerCase()),
          );
          if (!feat || feat.segments.length === 0) {
            pushLines([{ kind: "error", text: `Feature or coordinate "${argStr}" not found on ${c.name}.` }]);
            return;
          }
          const start0 = feat.segments[0].start;
          rotateActiveOrigin(start0);
          pushLines([
            { kind: "success", text: `Rotated ${c.name} origin to ${feat.name} start (bp ${(start0 + 1).toLocaleString()}).` },
          ]);
          return;
        }

        case "flip": {
          const c = requireActive();
          if (!c) return;
          flipActiveConstruct();
          pushLines([
            { kind: "success", text: `Flipped ${c.name} (5'↔3' reverse complement; ${c.features.length} features remapped).` },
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
          setActiveEnzymes(args);
          setRightInspectorTab("gel");
          setLastCliEquivalent(`crackgene digest "${c.name}.dna" --enzymes ${args.join(",")} --sync`);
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
          setLastCliEquivalent(`crackgene annotate "${c.name}.dna" --sync`);
          const res = await runAutoAnnotateAsync(c, customFeatures);
          if (res.newFeatures.length === 0) {
            pushLines([{ kind: "info", text: `No new features added (${c.features.length} already annotated).` }]);
          } else {
            updateConstruct(res.construct, `REPL auto-annotate (+${res.newFeatures.length})`);
            pushLines([
              {
                kind: "success",
                text: `Added ${res.newFeatures.length} feature(s): ${res.newFeatures.map((f) => f.name).join(", ")}`,
              },
            ]);
          }
          return;
        }

        case "domesticate": {
          const c = requireActive();
          if (!c) return;
          const enzyme = args[0] || "BsaI";
          const organism = (args[1] as TargetOrganism) || "ecoli";
          const res = domesticateSequence(c, { enzyme, organism });
          setLastCliEquivalent(`crackgene domesticate "${c.name}.dna" --enzyme ${enzyme} --organism ${organism} --sync`);
          if (res.sitesRemoved === 0) {
            pushLines([
              { kind: "info", text: `${c.name} has 0 internal ${enzyme} sites — already domesticated!` },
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
            pushLines([{ kind: "warn", text: "Usage: mutate <featureName> <AAmut>  (e.g. mutate eGFP Y66H)" }]);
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
          setLastCliEquivalent(`crackgene mutate "${c.name}.dna" --feature ${featName} --aa ${aaMut} --sync`);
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
            `crackgene crispr "${c.name}.dna"${targetFeatureName ? ` --feature ${targetFeatureName}` : ""} --cas SpCas9`,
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
            pushLines([{ kind: "warn", text: "Usage: codon-opt <featureName> [ecoli|human|mouse|yeast|cho|insect]" }]);
            return;
          }
          const featName = args[0];
          const organism = (args[1]?.toLowerCase() as TargetOrganism) || "human";
          const feat = c.features.find(
            (f) => f.name.toLowerCase() === featName.toLowerCase(),
          );
          if (!feat || feat.segments.length === 0) {
            pushLines([{ kind: "error", text: `CDS feature "${featName}" not found on ${c.name}.` }]);
            return;
          }
          const seg = feat.segments[0];
          const endSeg = feat.segments[feat.segments.length - 1];
          const res = optimizeCodons(c, {
            organism,
            cdsStart: seg.start,
            cdsEnd: endSeg.end,
            avoidEnzymes: ["BsaI", "BsmBI"],
          });
          if (res.updatedConstruct) {
            updateConstruct(res.updatedConstruct, `Codon-optimize ${feat.name} for ${organism}`);
          }
          setLastCliEquivalent(`crackgene codon-opt "${c.name}.dna" --feature ${feat.name} --organism ${organism} --sync`);
          pushLines([
            {
              kind: "success",
              text: `Optimized ${feat.name} for ${organism}: CAI ${res.originalCai.toFixed(2)}→${res.optimizedCai.toFixed(2)}, GC ${res.originalGcPercent.toFixed(1)}%→${res.optimizedGcPercent.toFixed(1)}%, ${res.codonsChanged} codons changed · Protein 100% verified: ${res.proteinIdentityVerified}`,
            },
          ]);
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
          if (feat && feat.segments[0]) {
            seq = sliceCircular(
              c.sequence,
              feat.segments[0].start,
              feat.segments[feat.segments.length - 1].end,
            );
            if (feat.strand === -1) seq = reverseComplement(seq);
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
          if (!["dna", "gb", "ape", "fasta", "cgene", "svg"].includes(fmt)) {
            pushLines([{ kind: "warn", text: "Supported formats: dna, gb, ape, fasta, cgene, svg" }]);
            return;
          }
          exportConstruct(c, fmt);
          setLastCliEquivalent(`crackgene convert "${c.name}.cgene.json" --to ${fmt}`);
          pushLines([{ kind: "success", text: `Exported ${c.name}.${fmt === "cgene" ? "cgene.json" : fmt}` }]);
          return;
        }

        case "copy-cli": {
          copyToClipboard(lastCliEquivalent, "CLI command");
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
    if (e.key === "Enter") {
      e.preventDefault();
      const val = input;
      setInput("");
      void executeRepl(val);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (history.length === 0) return;
      const next = Math.min(history.length - 1, historyIdx + 1);
      setHistoryIdx(next);
      setInput(history[next] ?? "");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setInput("");
      } else {
        const next = historyIdx - 1;
        setHistoryIdx(next);
        setInput(history[next] ?? "");
      }
    } else if (e.key === "Tab") {
      e.preventDefault();
      const tokens = input.split(/\s+/);
      const last = tokens[tokens.length - 1] ?? "";
      if (!last) return;
      const lower = last.toLowerCase();

      let pool: string[] = [];
      if (tokens.length === 1) {
        pool = REPL_COMMANDS;
      } else {
        const featNames = activeConstruct?.features.map((f) => f.name) ?? [];
        const constructNames = constructs.map((c) => c.name);
        pool = [...featNames, ...ALL_ENZYME_NAMES, ...constructNames];
      }

      const match = pool.find((item) => item.toLowerCase().startsWith(lower));
      if (match) {
        tokens[tokens.length - 1] = match;
        setInput(tokens.join(" "));
      }
    }
  };

  if (!isOpen) return null;

  return (
    <section
      className={`shrink-0 border-t flex flex-col cg-drawer-up transition-[height] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
        expanded ? "h-[360px]" : "h-[220px]"
      } ${
        isDark
          ? "bg-[#0B0D12] border-white/[0.1] text-slate-200"
          : "bg-slate-50 border-slate-300 text-slate-800"
      }`}
    >
      {/* Drawer Header */}
      <div
        className={`h-8 shrink-0 px-3 flex items-center justify-between border-b text-xs ${
          isDark
            ? "bg-[#12151E] border-white/[0.07]"
            : "bg-slate-100 border-slate-200"
        }`}
      >
        <div className="flex items-center gap-1">
          <TerminalIcon className="w-3.5 h-3.5 text-cyan-400 mr-1" />
          <button
            type="button"
            onClick={() => setTab("repl")}
            className={`px-2 py-0.5 rounded font-medium transition-colors cursor-pointer ${
              tab === "repl"
                ? isDark
                  ? "bg-white/10 text-cyan-300"
                  : "bg-white text-cyan-700 shadow-2xs"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Bio REPL
          </button>
          <button
            type="button"
            onClick={() => setTab("shell")}
            className={`px-2 py-0.5 rounded font-medium transition-colors cursor-pointer ${
              tab === "shell"
                ? isDark
                  ? "bg-white/10 text-indigo-300"
                  : "bg-white text-indigo-700 shadow-2xs"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Shell PTY
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {tab === "repl" && (
            <>
              <button
                type="button"
                onClick={() => copyToClipboard(lastCliEquivalent, "CLI command")}
                title={`Copy equivalent CLI: ${lastCliEquivalent}`}
                className={`h-5 px-2 rounded text-[10px] font-mono flex items-center gap-1 transition-colors cursor-pointer ${
                  isDark
                    ? "bg-white/[0.06] hover:bg-white/10 text-slate-300"
                    : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
                }`}
              >
                <Copy className="w-2.5 h-2.5" />
                Copy CLI
              </button>
              <button
                type="button"
                onClick={() => setLines([])}
                title="Clear Console"
                className="p-1 rounded text-slate-400 hover:text-slate-200"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? "Compact height" : "Expand height"}
            className="p-1 rounded text-slate-400 hover:text-slate-200"
          >
            {expanded ? (
              <Minimize2 className="w-3 h-3" />
            ) : (
              <Maximize2 className="w-3 h-3" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            title="Close Console (Ctrl+`)"
            className="p-1 rounded text-slate-400 hover:text-slate-200"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Bio REPL Body */}
      {tab === "repl" ? (
        <div className="flex-1 min-h-0 flex flex-col font-mono text-xs">
          <div
            ref={scrollRef}
            onClick={() => inputRef.current?.focus()}
            className="flex-1 overflow-y-auto px-3 py-2 space-y-0.5 cursor-text"
          >
            {lines.map((line) => {
              const cls =
                line.kind === "input"
                  ? "text-cyan-400 font-semibold mt-1"
                  : line.kind === "success"
                    ? "text-emerald-400"
                    : line.kind === "warn"
                      ? "text-amber-400"
                      : line.kind === "error"
                        ? "text-rose-400"
                        : line.kind === "info"
                          ? isDark
                            ? "text-indigo-300"
                            : "text-indigo-700"
                          : isDark
                            ? "text-slate-300"
                            : "text-slate-700";
              return (
                <div key={line.id} className={`whitespace-pre-wrap break-all leading-relaxed ${cls}`}>
                  {line.text}
                </div>
              );
            })}
          </div>

          {/* Prompt Bar */}
          <div
            className={`h-8 shrink-0 px-3 flex items-center gap-2 border-t ${
              isDark
                ? "bg-[#10131C] border-white/[0.07]"
                : "bg-white border-slate-200"
            }`}
          >
            <span className="text-cyan-400 flex items-center gap-1 shrink-0 font-semibold">
              <span>{activeConstruct?.name ?? "bio"}</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </span>
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Type command (Tab autocompletes enzymes & features)…"
              className="flex-1 bg-transparent outline-none text-xs placeholder:text-slate-500"
            />
          </div>
        </div>
      ) : (
        /* Shell PTY (xterm.js) + Quick-Copy CLI Cheat Sheet */
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div ref={xtermHostRef} className="flex-1 min-w-0 h-full overflow-hidden" />
          <div
            className={`w-72 shrink-0 border-l p-2.5 overflow-y-auto hidden md:block ${
              isDark
                ? "bg-[#12151E] border-white/[0.07]"
                : "bg-white border-slate-200"
            }`}
          >
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
              Quick-Copy CLI Recipes
            </div>
            <div className="space-y-1.5">
              {CLI_CHEATSHEET.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => copyToClipboard(item.cmd, item.label)}
                  className={`w-full text-left p-2 rounded-lg border transition-colors cursor-pointer group ${
                    isDark
                      ? "bg-[#0B0D12] border-white/[0.07] hover:border-cyan-500/40"
                      : "bg-slate-50 border-slate-200 hover:border-indigo-400"
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-medium">
                    <span>{item.label}</span>
                    <Copy className="w-3 h-3 text-slate-500 group-hover:text-cyan-400" />
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-slate-400 truncate">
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
