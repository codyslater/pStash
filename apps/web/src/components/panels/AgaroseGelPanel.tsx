import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Download,
  FlaskConical,
  Image as ImageIcon,
  Play,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  exportGelSvg,
  simulateAgaroseGel,
  simulateDigest,
  type DigestFragment,
  type GelLaneInput,
} from "@crackgene/bio-core";
import {
  DEFAULT_LADDER_ID,
  DNA_LADDER_LIST,
  ENZYME_SETS,
} from "@crackgene/bio-data";
import {
  AgaroseGelCanvas,
  type AgaroseGelCanvasHandle,
  type GelBandHit,
  type GelDyePreset,
} from "../../canvas";
import type { InspectorPanelProps } from "./types";
import {
  downloadDataUrl,
  downloadTextFile,
  formatBpCompact,
  getPanelPalette,
} from "./panelTheme";

export interface AgaroseGelPanelProps extends InspectorPanelProps {
  pendingGelEnzymes?: string[] | null;
  onClearPendingGelEnzymes?: () => void;
}

interface CustomLaneSpec {
  id: string;
  label: string;
  kind: "undigested" | "digest";
  enzymes: string[];
}

const QUICK_DIGEST_PRESETS: Array<{ label: string; enzymes: string[] }> = [
  { label: "EcoRI", enzymes: ["EcoRI"] },
  { label: "EcoRI + HindIII", enzymes: ["EcoRI", "HindIII"] },
  { label: "PvuII", enzymes: ["PvuII"] },
  { label: "BamHI + XhoI", enzymes: ["BamHI", "XhoI"] },
  { label: "BsaI", enzymes: ["BsaI"] },
];

function makeInitialLanes(): CustomLaneSpec[] {
  return [
    { id: "lane-uncut", label: "Uncut", kind: "undigested", enzymes: [] },
    { id: "lane-ecori", label: "EcoRI", kind: "digest", enzymes: ["EcoRI"] },
    {
      id: "lane-ecori-hindiii",
      label: "EcoRI+HindIII",
      kind: "digest",
      enzymes: ["EcoRI", "HindIII"],
    },
    { id: "lane-pvuii", label: "PvuII", kind: "digest", enzymes: ["PvuII"] },
  ];
}

export const AgaroseGelPanel: React.FC<AgaroseGelPanelProps> = ({
  construct,
  theme,
  activeEnzymes,
  onSelectRange,
  pendingGelEnzymes,
  onClearPendingGelEnzymes,
}) => {
  const p = getPanelPalette(theme);
  const gelRef = useRef<AgaroseGelCanvasHandle | null>(null);

  const [lanes, setLanes] = useState<CustomLaneSpec[]>(makeInitialLanes);
  const [agarosePercent, setAgarosePercent] = useState(1.0);
  const [ladderId, setLadderId] = useState<string>(DEFAULT_LADDER_ID);
  const [dyePreset, setDyePreset] = useState<GelDyePreset>("sybr_safe");
  const [customEnzymeInput, setCustomEnzymeInput] = useState("");
  const [selectedHit, setSelectedHit] = useState<GelBandHit | null>(null);
  const [hoveredHit, setHoveredHit] = useState<GelBandHit | null>(null);
  const [runTrigger, setRunTrigger] = useState(0);

  useEffect(() => {
    setSelectedHit(null);
    setHoveredHit(null);
  }, [construct.id]);

  // React to "Simulate Digest in Gel" trigger from EnzymesPanel
  useEffect(() => {
    if (!pendingGelEnzymes || pendingGelEnzymes.length === 0) return;
    const label = pendingGelEnzymes.join("+");
    setLanes((prev) => {
      const exists = prev.some(
        (l) =>
          l.kind === "digest" &&
          l.enzymes.join(",") === pendingGelEnzymes.join(",")
      );
      if (exists) return prev;
      return [
        ...prev,
        {
          id: `lane-custom-${Date.now()}`,
          label: label.length > 16 ? `${pendingGelEnzymes[0]}+${pendingGelEnzymes.length - 1}` : label,
          kind: "digest",
          enzymes: [...pendingGelEnzymes],
        },
      ];
    });
    setRunTrigger((n) => n + 1);
    onClearPendingGelEnzymes?.();
  }, [pendingGelEnzymes, onClearPendingGelEnzymes]);

  // Run digest & gel simulation live
  const { simulation, fragmentsByLane } = useMemo(() => {
    const fragMap: Record<string, DigestFragment[]> = {};
    const laneInputs: GelLaneInput[] = lanes.map((spec) => {
      if (spec.kind === "undigested") {
        return {
          id: spec.id,
          label: spec.label,
          kind: "undigested",
          construct,
        };
      }
      const fragments = simulateDigest(construct, spec.enzymes);
      fragMap[spec.id] = fragments;
      return {
        id: spec.id,
        label: spec.label,
        kind: "digest",
        construct,
        enzymes: spec.enzymes,
        fragments,
      };
    });

    const sim = simulateAgaroseGel(laneInputs, {
      agarosePercent,
      ladderId,
      includeLadder: true,
    });
    return { simulation: sim, fragmentsByLane: fragMap };
  }, [construct, lanes, agarosePercent, ladderId]);

  const addDigestLane = (enzymes: string[], label?: string) => {
    const clean = enzymes.map((e) => e.trim()).filter(Boolean);
    if (clean.length === 0) return;
    setLanes((prev) => [
      ...prev,
      {
        id: `lane-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        label: label ?? clean.join("+"),
        kind: "digest",
        enzymes: clean,
      },
    ]);
    setRunTrigger((n) => n + 1);
  };

  const handleAddCustomLane = (e: React.FormEvent) => {
    e.preventDefault();
    const parts = customEnzymeInput
      .split(/[+,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    addDigestLane(parts);
    setCustomEnzymeInput("");
  };

  const removeLane = (id: string) => {
    setLanes((prev) => prev.filter((l) => l.id !== id));
    if (selectedHit?.laneId === id) {
      setSelectedHit(null);
    }
  };

  const handleExportSvg = () => {
    const svg = exportGelSvg(simulation, {
      theme,
      title: `${construct.name} — Virtual Agarose Gel`,
      showLadderLabels: true,
    });
    const safeName = construct.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    downloadTextFile(svg, `${safeName}_gel.svg`, "image/svg+xml;charset=utf-8");
  };

  const handleExportPng = () => {
    const dataUrl = gelRef.current?.exportPng();
    if (!dataUrl) return;
    const safeName = construct.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    downloadDataUrl(dataUrl, `${safeName}_gel.png`);
  };

  const inspected = hoveredHit ?? selectedHit;

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {/* Header & Controls */}
      <div className={`border-b ${p.border} px-3 py-2.5 space-y-2`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <FlaskConical className="h-3.5 w-3.5 text-cyan-400" />
            <span className="text-xs font-semibold tracking-tight">
              Agarose Gel Simulator
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setRunTrigger((n) => n + 1)}
              className={`cg-press inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium ${p.buttonPrimary}`}
              title="Run electrophoretic migration animation"
            >
              <Play className="h-3 w-3" />
              Run Gel
            </button>
            <button
              type="button"
              onClick={handleExportSvg}
              className={`cg-press inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium ${p.buttonSecondary}`}
              title="Export publication vector SVG"
            >
              <Download className="h-3 w-3" />
              SVG
            </button>
            <button
              type="button"
              onClick={handleExportPng}
              className={`cg-press inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10.5px] font-medium ${p.buttonSecondary}`}
              title="Export high-DPI PNG snapshot"
            >
              <ImageIcon className="h-3 w-3" />
              PNG
            </button>
          </div>
        </div>

        {/* Agarose % Slider & Ladder Selector */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <div className="mb-0.5 flex items-center justify-between text-[10px]">
              <span className={p.textMuted}>Agarose %</span>
              <span className="font-mono font-semibold tabular-nums text-cyan-400">
                {agarosePercent.toFixed(1)}%
              </span>
            </div>
            <input
              type="range"
              min={0.5}
              max={3.0}
              step={0.1}
              value={agarosePercent}
              onChange={(e) => setAgarosePercent(Number(e.target.value))}
              className="w-full accent-indigo-500"
            />
          </div>

          <div>
            <label className={`mb-0.5 block text-[10px] ${p.textMuted}`}>
              DNA Ladder
            </label>
            <select
              value={ladderId}
              onChange={(e) => setLadderId(e.target.value)}
              className={`w-full rounded-md px-2 py-1 text-[11px] ${p.input}`}
            >
              {DNA_LADDER_LIST.map((ladder) => (
                <option key={ladder.id} value={ladder.id}>
                  {ladder.name.replace(" DNA Ladder", "").replace("Thermo Scientific ", "")}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Dark mode fluorescent dye selector */}
        {p.isDark && (
          <div className="flex items-center justify-between">
            <span className={`text-[10px] ${p.textMuted}`}>UV Stain</span>
            <div className="flex gap-1">
              {(
                [
                  ["sybr_safe", "SYBR Safe"],
                  ["ethidium", "EtBr"],
                  ["cyan_amber", "Cyan/Amber"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setDyePreset(id)}
                  className={`rounded px-2 py-0.5 text-[10px] font-medium ${
                    dyePreset === id ? p.chipActive : p.chipInactive
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {/* Embedded AgaroseGelCanvas */}
        <div
          className={`overflow-hidden rounded-lg border ${p.border}`}
          style={{ height: 300 }}
        >
          <AgaroseGelCanvas
            ref={gelRef}
            simulation={simulation}
            fragmentsByLane={fragmentsByLane}
            selectedBand={
              selectedHit
                ? {
                    laneId: selectedHit.laneId,
                    bandIndex: selectedHit.bandIndex,
                  }
                : null
            }
            theme={theme}
            dyePreset={dyePreset}
            showLadderLabels
            showDyeFront
            runTrigger={runTrigger}
            className="h-full w-full"
            onBandClick={(hit) => {
              setSelectedHit(hit);
              if (hit.fragment) {
                onSelectRange(hit.fragment.start, hit.fragment.end);
              }
            }}
            onBandHover={setHoveredHit}
          />
        </div>

        {/* Band Inspector Readout */}
        <div className={`rounded-lg border p-2.5 ${p.border} ${p.surface}`}>
          <div className="flex items-center justify-between">
            <span className={`text-[10px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
              Band Inspector
            </span>
            {inspected?.fragment && (
              <button
                type="button"
                onClick={() =>
                  onSelectRange(
                    inspected.fragment!.start,
                    inspected.fragment!.end
                  )
                }
                className="text-[10px] font-medium text-indigo-400 hover:underline"
              >
                Select on map →
              </button>
            )}
          </div>

          {inspected ? (
            <div className="mt-1.5 space-y-1 font-mono text-[11px] tabular-nums">
              <div className="flex items-center justify-between">
                <span className="font-semibold">
                  {inspected.laneLabel} · {formatBpCompact(inspected.band.sizeBp)}
                </span>
                <span className={`rounded px-1.5 py-0.5 text-[9.5px] ${p.badgeNeutral}`}>
                  {inspected.band.conformation.replace("_", " ")}
                </span>
              </div>
              <div className={`flex flex-wrap gap-3 text-[10px] ${p.textMuted}`}>
                <span>
                  Apparent: {formatBpCompact(inspected.band.apparentSizeBp)}
                </span>
                {inspected.fragment && (
                  <>
                    <span>
                      Coord: {inspected.fragment.start + 1}..{inspected.fragment.end}
                    </span>
                    {(inspected.fragment.leftEnzyme ||
                      inspected.fragment.rightEnzyme) && (
                      <span>
                        Ends: {inspected.fragment.leftEnzyme ?? "5'"} /{" "}
                        {inspected.fragment.rightEnzyme ?? "3'"}
                      </span>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <p className={`mt-1 text-[11px] ${p.textMuted}`}>
              Hover or click any gel band to inspect exact fragment bp, conformation,
              and flanking restriction sites.
            </p>
          )}
        </div>

        {/* Multi-Lane Builder */}
        <div className={`rounded-lg border p-2.5 space-y-2 ${p.border} ${p.surface}`}>
          <div className="flex items-center justify-between">
            <span className={`text-[10px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
              Lanes ({lanes.length})
            </span>
            <button
              type="button"
              onClick={() => setLanes(makeInitialLanes())}
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${p.buttonGhost}`}
              title="Reset default digest lanes"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </button>
          </div>

          {/* Active Lanes List */}
          <div className="flex flex-wrap gap-1">
            {lanes.map((lane) => (
              <span
                key={lane.id}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-mono ${p.border} ${p.surfaceElevated}`}
              >
                <span>{lane.label}</span>
                {lanes.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeLane(lane.id)}
                    className="opacity-60 hover:text-rose-400 hover:opacity-100"
                    title="Remove lane"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                )}
              </span>
            ))}
          </div>

          {/* Quick Add Presets */}
          <div className="flex flex-wrap items-center gap-1">
            {QUICK_DIGEST_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => addDigestLane(preset.enzymes, preset.label)}
                className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] ${p.chipInactive}`}
              >
                <Plus className="h-2.5 w-2.5" />
                {preset.label}
              </button>
            ))}
            {activeEnzymes.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  addDigestLane(
                    activeEnzymes.slice(0, 4),
                    activeEnzymes.slice(0, 2).join("+") +
                      (activeEnzymes.length > 2 ? `+${activeEnzymes.length - 2}` : "")
                  )
                }
                className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] ${p.chipActive}`}
              >
                <Plus className="h-2.5 w-2.5" />
                Active Map Enzymes
              </button>
            )}
          </div>

          {/* Custom Enzyme Digest Input */}
          <form onSubmit={handleAddCustomLane} className="flex gap-1.5">
            <input
              type="text"
              list="crackgene-gel-enzymes"
              value={customEnzymeInput}
              onChange={(e) => setCustomEnzymeInput(e.target.value)}
              placeholder="Add custom lane (e.g. NcoI + NotI)..."
              className={`flex-1 rounded-md px-2 py-1 text-[11px] ${p.input}`}
            />
            <datalist id="crackgene-gel-enzymes">
              {ENZYME_SETS.common.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <button
              type="submit"
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium ${p.buttonPrimary}`}
            >
              <Plus className="h-3 w-3" />
              Lane
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
