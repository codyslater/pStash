import React, { useMemo, useState } from "react";
import {
  Clock,
  ExternalLink,
  GitBranch,
  Layers,
  Scissors,
  Thermometer,
} from "lucide-react";
import {
  buildLineageGraph,
  type HistoryOperation,
  type LineageGraphNode,
  type ProvenanceSpan,
} from "@crackgene/bio-core";
import type { InspectorPanelProps } from "./types";
import { getPanelPalette } from "./panelTheme";

interface OpStyle {
  label: string;
  hex: string;
}

const OPERATION_STYLES: Record<HistoryOperation, OpStyle> = {
  gibson_assembly: { label: "Gibson", hex: "#6366F1" },
  golden_gate: { label: "Golden Gate", hex: "#F59E0B" },
  site_directed_mutagenesis: { label: "SDM", hex: "#EC4899" },
  restriction_ligation: { label: "Restriction", hex: "#06B6D4" },
  pcr_amplification: { label: "PCR", hex: "#14B8A6" },
  domestication: { label: "Domesticate", hex: "#A855F7" },
  codon_optimization: { label: "Codon Opt", hex: "#818CF8" },
  combinatorial_batch: { label: "Batch", hex: "#FB923C" },
  crispr_edit: { label: "CRISPR", hex: "#10B981" },
  gateway_recombination: { label: "Gateway", hex: "#38BDF8" },
  topo_cloning: { label: "TOPO", hex: "#22D3EE" },
  linearize: { label: "Linearize", hex: "#94A3B8" },
  circularize: { label: "Circularize", hex: "#94A3B8" },
  edit: { label: "Edit", hex: "#64748B" },
  import: { label: "Import", hex: "#10B981" },
  create: { label: "Create", hex: "#6366F1" },
};

function formatTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

interface PositionedNode {
  node: LineageGraphNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

export const HistoryDagPanel: React.FC<InspectorPanelProps> = ({
  construct,
  allConstructs,
  theme,
  onSelectRange,
  onOpenConstruct,
}) => {
  const p = getPanelPalette(theme);
  const seqLen = Math.max(1, construct.sequence.length);

  const graph = useMemo(() => buildLineageGraph(construct), [construct]);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(() =>
    graph.nodes.length > 0 ? graph.nodes[graph.nodes.length - 1].id : null
  );

  const activeNode = useMemo(() => {
    if (graph.nodes.length === 0) return null;
    return (
      graph.nodes.find((n) => n.id === selectedNodeId) ??
      graph.nodes[graph.nodes.length - 1]
    );
  }, [graph.nodes, selectedNodeId]);

  const constructLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of allConstructs ?? []) {
      map.set(c.id, c.name);
    }
    return map;
  }, [allConstructs]);

  // Compute clean hierarchical DAG SVG coordinates (top-to-bottom by topological depth)
  const layout = useMemo(() => {
    const nodeW = 196;
    const nodeH = 52;
    const gapX = 24;
    const gapY = 34;
    const padX = 16;
    const padY = 16;

    const byDepth = new Map<number, LineageGraphNode[]>();
    let maxDepth = 0;
    for (const node of graph.nodes) {
      maxDepth = Math.max(maxDepth, node.depth);
      const row = byDepth.get(node.depth) ?? [];
      row.push(node);
      byDepth.set(node.depth, row);
    }

    let maxRowLen = 1;
    for (const row of byDepth.values()) {
      maxRowLen = Math.max(maxRowLen, row.length);
    }

    const svgWidth = Math.max(
      260,
      padX * 2 + maxRowLen * nodeW + Math.max(0, maxRowLen - 1) * gapX
    );
    const svgHeight = Math.max(
      110,
      padY * 2 + (maxDepth + 1) * nodeH + maxDepth * gapY
    );

    const positioned: PositionedNode[] = [];
    const byId = new Map<string, PositionedNode>();

    for (let d = 0; d <= maxDepth; d++) {
      const row = byDepth.get(d) ?? [];
      const rowTotalW =
        row.length * nodeW + Math.max(0, row.length - 1) * gapX;
      const startX = (svgWidth - rowTotalW) / 2;
      const y = padY + d * (nodeH + gapY);

      row.forEach((node, idx) => {
        const pos: PositionedNode = {
          node,
          x: startX + idx * (nodeW + gapX),
          y,
          width: nodeW,
          height: nodeH,
        };
        positioned.push(pos);
        byId.set(node.id, pos);
      });
    }

    return { positioned, byId, svgWidth, svgHeight };
  }, [graph]);

  const activeSpans: ProvenanceSpan[] =
    activeNode && activeNode.sourceSpans.length > 0
      ? activeNode.sourceSpans
      : graph.provenanceSpans;

  return (
    <div className={`flex h-full flex-col ${p.root}`}>
      {/* Header */}
      <div className={`border-b ${p.border} px-3 py-2.5`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <GitBranch className="h-3.5 w-3.5 text-purple-400" />
            <span className="text-xs font-semibold tracking-tight">
              Cloning History &amp; Provenance
            </span>
          </div>
          <span
            className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${p.badgeNeutral}`}
          >
            {graph.nodes.length} step{graph.nodes.length === 1 ? "" : "s"}
          </span>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {graph.nodes.length === 0 ? (
          <div className={`rounded-lg border p-6 text-center ${p.border} ${p.surface}`}>
            <GitBranch className={`mx-auto h-5 w-5 ${p.textMuted}`} />
            <p className={`mt-2 text-xs font-medium ${p.textSecondary}`}>
              Initial Construct ({construct.name})
            </p>
            <p className={`mt-1 text-[11px] ${p.textMuted}`}>
              Run Gibson Assembly, Golden Gate, SDM, PCR, or Codon Optimization
              to record a full visual provenance DAG.
            </p>
          </div>
        ) : (
          <>
            {/* Interactive SVG DAG Canvas */}
            <div
              className={`overflow-x-auto rounded-lg border ${p.border} ${p.surface}`}
            >
              <svg
                width={layout.svgWidth}
                height={layout.svgHeight}
                viewBox={`0 0 ${layout.svgWidth} ${layout.svgHeight}`}
                className="mx-auto block select-none"
              >
                <defs>
                  <marker
                    id="dag-arrow"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path
                      d="M 0 1.5 L 10 5 L 0 8.5 z"
                      fill={p.isDark ? "#64748B" : "#94A3B8"}
                    />
                  </marker>
                </defs>

                {/* Curved Cubic Bezier Edges */}
                {graph.edges.map((edge, idx) => {
                  const from = layout.byId.get(edge.fromId);
                  const to = layout.byId.get(edge.toId);
                  if (!from || !to) return null;
                  const x1 = from.x + from.width / 2;
                  const y1 = from.y + from.height;
                  const x2 = to.x + to.width / 2;
                  const y2 = to.y;
                  const midY = (y1 + y2) / 2;
                  const d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2 - 3}`;
                  const edgeStyle = OPERATION_STYLES[edge.operation];
                  return (
                    <path
                      key={`${edge.fromId}-${edge.toId}-${idx}`}
                      d={d}
                      fill="none"
                      stroke={edgeStyle?.hex ?? (p.isDark ? "#475569" : "#94A3B8")}
                      strokeOpacity={p.isDark ? 0.65 : 0.75}
                      strokeWidth={1.75}
                      markerEnd="url(#dag-arrow)"
                    />
                  );
                })}

                {/* DAG Nodes */}
                {layout.positioned.map(({ node, x, y, width, height }) => {
                  const style = OPERATION_STYLES[node.operation] ?? {
                    label: node.operation,
                    hex: "#6366F1",
                  };
                  const isSelected = activeNode?.id === node.id;
                  const shortSummary =
                    node.summary.length > 28
                      ? `${node.summary.slice(0, 27)}…`
                      : node.summary;

                  return (
                    <g
                      key={node.id}
                      onClick={() => setSelectedNodeId(node.id)}
                      className="cursor-pointer"
                    >
                      <rect
                        x={x}
                        y={y}
                        width={width}
                        height={height}
                        rx={8}
                        fill={
                          isSelected
                            ? p.isDark
                              ? "#1E2438"
                              : "#EEF2FF"
                            : p.isDark
                              ? "#12151E"
                              : "#FFFFFF"
                        }
                        stroke={
                          isSelected
                            ? style.hex
                            : p.isDark
                              ? "rgba(255,255,255,0.14)"
                              : "#CBD5E1"
                        }
                        strokeWidth={isSelected ? 1.8 : 1}
                      />
                      {/* Left Jewel Accent Stripe */}
                      <rect
                        x={x}
                        y={y}
                        width={4}
                        height={height}
                        rx={2}
                        fill={style.hex}
                      />
                      {/* Operation Pill */}
                      <rect
                        x={x + 12}
                        y={y + 8}
                        width={Math.min(92, style.label.length * 6.5 + 14)}
                        height={16}
                        rx={4}
                        fill={style.hex}
                        fillOpacity={p.isDark ? 0.22 : 0.14}
                      />
                      <text
                        x={x + 18}
                        y={y + 19}
                        fontSize={9.5}
                        fontWeight={700}
                        fill={style.hex}
                      >
                        {style.label}
                      </text>
                      {/* Timestamp */}
                      <text
                        x={x + width - 10}
                        y={y + 19}
                        textAnchor="end"
                        fontSize={8.5}
                        fill={p.isDark ? "#94A3B8" : "#64748B"}
                      >
                        {formatTimestamp(node.timestamp).split(",")[0]}
                      </text>
                      {/* Summary */}
                      <text
                        x={x + 12}
                        y={y + 39}
                        fontSize={10.5}
                        fontWeight={500}
                        fill={p.isDark ? "#F1F5F9" : "#0F172A"}
                      >
                        {shortSummary}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Selected Node Detail Card */}
            {activeNode && (
              <div className={`rounded-lg border p-3 space-y-2.5 ${p.border} ${p.surfaceElevated}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider"
                      style={{
                        backgroundColor: `${(OPERATION_STYLES[activeNode.operation]?.hex ?? "#6366F1")}${p.isDark ? "26" : "18"}`,
                        color: OPERATION_STYLES[activeNode.operation]?.hex ?? "#6366F1",
                      }}
                    >
                      {OPERATION_STYLES[activeNode.operation]?.label ??
                        activeNode.operation}
                    </span>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 font-mono text-[10px] ${p.textMuted}`}
                  >
                    <Clock className="h-3 w-3" />
                    {formatTimestamp(activeNode.timestamp)}
                  </span>
                </div>

                <p className="text-xs leading-relaxed">{activeNode.summary}</p>

                {/* Parent Constructs */}
                {activeNode.parentIds.length > 0 && (
                  <div className="space-y-1">
                    <div className={`text-[10px] font-semibold uppercase tracking-wider ${p.textMuted}`}>
                      Parent Constructs
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeNode.parentIds.map((pid, idx) => {
                        const label =
                          activeNode.parentNames[idx] ??
                          constructLookup.get(pid) ??
                          pid;
                        const canOpen = Boolean(
                          onOpenConstruct && constructLookup.has(pid)
                        );
                        return canOpen ? (
                          <button
                            key={pid}
                            type="button"
                            onClick={() => onOpenConstruct?.(pid)}
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-medium ${p.chipActive}`}
                          >
                            {label}
                            <ExternalLink className="h-2.5 w-2.5" />
                          </button>
                        ) : (
                          <span
                            key={pid}
                            className={`rounded-md px-2 py-0.5 text-[10.5px] ${p.badgeNeutral}`}
                          >
                            {label}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Enzymes & Primers Used */}
                {(activeNode.enzymesUsed.length > 0 ||
                  activeNode.primersUsed.length > 0) && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {activeNode.enzymesUsed.map((enz) => (
                      <span
                        key={enz}
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                          p.isDark
                            ? "bg-cyan-500/15 text-cyan-300"
                            : "bg-cyan-50 text-cyan-700"
                        }`}
                      >
                        <Scissors className="h-2.5 w-2.5" />
                        {enz}
                      </span>
                    ))}
                    {activeNode.primersUsed.map((pr) => (
                      <span
                        key={pr}
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                          p.isDark
                            ? "bg-teal-500/15 text-teal-300"
                            : "bg-teal-50 text-teal-700"
                        }`}
                      >
                        <Thermometer className="h-2.5 w-2.5" />
                        {pr}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Color-Coded Provenance Spans */}
            {activeSpans.length > 0 && (
              <div className={`rounded-lg border ${p.border} overflow-hidden`}>
                <div
                  className={`flex items-center justify-between border-b px-2.5 py-1.5 ${p.border} ${p.surface}`}
                >
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold">
                    <Layers className="h-3.5 w-3.5 text-indigo-400" />
                    Inherited Provenance Spans
                  </span>
                  <span className={`font-mono text-[10px] ${p.textMuted}`}>
                    Click to highlight
                  </span>
                </div>

                {/* Mini Linear Provenance Bar */}
                <div className="px-2.5 pt-2.5 pb-1">
                  <div
                    className={`relative h-3 w-full overflow-hidden rounded-full ${
                      p.isDark ? "bg-white/10" : "bg-slate-200"
                    }`}
                  >
                    {activeSpans.map((span, idx) => {
                      const leftPct = (span.childStart / seqLen) * 100;
                      const widthPct = Math.max(
                        1.5,
                        ((span.childEnd - span.childStart) / seqLen) * 100
                      );
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() =>
                            onSelectRange(span.childStart, span.childEnd)
                          }
                          title={`${span.parentName}: ${span.childStart + 1}..${span.childEnd} bp`}
                          className="absolute top-0 h-full transition-opacity hover:opacity-85"
                          style={{
                            left: `${Math.min(100, leftPct)}%`,
                            width: `${Math.min(100 - leftPct, widthPct)}%`,
                            backgroundColor: span.color ?? "#6366F1",
                          }}
                        />
                      );
                    })}
                  </div>
                </div>

                {/* Clickable Span Rows */}
                <div className={`divide-y ${p.divider}`}>
                  {activeSpans.map((span, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() =>
                        onSelectRange(span.childStart, span.childEnd)
                      }
                      className={`flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors ${p.surfaceHover}`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: span.color ?? "#6366F1" }}
                        />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium">
                            {span.parentName}
                            {span.inverted && (
                              <span className="ml-1 text-[10px] text-amber-400">
                                (inv)
                              </span>
                            )}
                          </div>
                          <div className={`font-mono text-[10px] tabular-nums ${p.textMuted}`}>
                            from {span.parentStart + 1}..{span.parentEnd}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[10.5px] font-medium tabular-nums">
                        {span.childStart + 1}..{span.childEnd} bp
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
