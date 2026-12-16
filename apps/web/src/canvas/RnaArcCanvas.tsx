/**
 * RnaArcCanvas — Retina Canvas 2D RNA Secondary Structure Arc Diagram.
 *
 * Renders:
 * - Semi-circular colored base-pair arcs (G-C indigo, A-U emerald, G-U wobble amber)
 * - Baseline RNA nucleotides with coordinate ruler ticks
 * - Aligned dot-bracket notation track directly below the sequence
 * - MFE (kcal/mol), paired %, pair count, and max stem length summary bar
 * - Interactive pointer hover highlighting paired bases & arc with floating HUD tooltip
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RnaBasePair, RnaFoldResult } from "@pstash/bio-core";
import {
  drawCanvasTooltip,
  getCanvasTheme,
  setupRetinaCanvas,
  snapHairline,
  useCanvasFontReady,
  useDevicePixelRatio,
} from "./theme";

export interface RnaArcCanvasProps {
  fold: RnaFoldResult;
  theme: "dark" | "light";
  height?: number;
  className?: string;
  title?: string;
}

type PairClass = "GC" | "AU" | "GU";

function classifyPair(pair: string): PairClass {
  const p = pair.toUpperCase();
  if (p === "GC" || p === "CG") return "GC";
  if (p === "AU" || p === "UA") return "AU";
  return "GU";
}

function getPairColor(kind: PairClass, theme: "dark" | "light"): string {
  if (kind === "GC") return theme === "dark" ? "#818cf8" : "#4f46e5"; // indigo
  if (kind === "AU") return theme === "dark" ? "#34d399" : "#059669"; // emerald
  return theme === "dark" ? "#fbbf24" : "#d97706"; // amber (G-U wobble)
}

function getBaseColor(base: string, theme: "dark" | "light"): string {
  switch (base.toUpperCase()) {
    case "A":
      return theme === "dark" ? "#34d399" : "#047857";
    case "U":
    case "T":
      return theme === "dark" ? "#fb7185" : "#be123c";
    case "G":
      return theme === "dark" ? "#60a5fa" : "#1d4ed8";
    case "C":
      return theme === "dark" ? "#c084fc" : "#7e22ce";
    default:
      return theme === "dark" ? "#94a3b8" : "#64748b";
  }
}

export const RnaArcCanvas: React.FC<RnaArcCanvasProps> = ({
  fold,
  theme,
  height = 250,
  className = "",
  title,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [width, setWidth] = useState<number>(640);
  const [fontRev, setFontRev] = useState(0);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [pointerPos, setPointerPos] = useState<{ x: number; y: number } | null>(null);

  const dpr = useDevicePixelRatio();
  useCanvasFontReady(useCallback(() => setFontRev((r) => r + 1), []));

  // Measure responsive container width
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        if (w > 40) setWidth(w);
      }
    });
    ro.observe(el);
    const rect = el.getBoundingClientRect();
    if (rect.width > 40) setWidth(Math.floor(rect.width));
    return () => ro.disconnect();
  }, []);

  // Fast index -> partner pair lookup
  const pairByIndex = useMemo(() => {
    const map = new Map<number, RnaBasePair>();
    for (const p of fold.pairs) {
      map.set(p.i, p);
      map.set(p.j, p);
    }
    return map;
  }, [fold.pairs]);

  const pairCounts = useMemo(() => {
    let gc = 0;
    let au = 0;
    let gu = 0;
    for (const p of fold.pairs) {
      const k = classifyPair(p.pair);
      if (k === "GC") gc++;
      else if (k === "AU") au++;
      else gu++;
    }
    return { gc, au, gu };
  }, [fold.pairs]);

  // Layout geometry metrics
  const layout = useMemo(() => {
    const n = fold.sequence.length;
    const padX = 24;
    const plotW = Math.max(80, width - padX * 2);
    const baselineY = Math.max(88, height - 66);
    const maxArcHeight = Math.max(40, baselineY - 22);
    const pitch = n > 1 ? plotW / (n - 1) : plotW;
    const xOf = (idx: number) => (n <= 1 ? padX + plotW / 2 : padX + idx * pitch);
    return { n, padX, plotW, baselineY, maxArcHeight, pitch, xOf };
  }, [fold.sequence.length, width, height]);

  // Render Retina Canvas 2D
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = setupRetinaCanvas(canvas, width, height, { dpr, alpha: false });
    if (!ctx) return;

    const canvasTheme = getCanvasTheme(theme);
    const { n, padX, plotW, baselineY, maxArcHeight, pitch, xOf } = layout;

    // Background
    ctx.fillStyle = canvasTheme.bg;
    ctx.fillRect(0, 0, width, height);

    // Subtle top gradient glow
    const grad = ctx.createLinearGradient(0, 0, 0, baselineY);
    grad.addColorStop(
      0,
      theme === "dark" ? "rgba(99, 102, 241, 0.06)" : "rgba(79, 70, 229, 0.035)",
    );
    grad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, baselineY);

    if (n === 0) {
      ctx.font = `500 12px ${canvasTheme.fontSans}`;
      ctx.fillStyle = canvasTheme.textMuted;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Enter an RNA or DNA sequence (>= 6 nt) to compute MFE secondary structure.", width / 2, height / 2);
      return;
    }

    // Determine max span among arcs so we preserve semicircular aesthetics while never clipping
    let maxRadiusX = 0;
    for (const p of fold.pairs) {
      const rx = ((p.j - p.i) * pitch) / 2;
      if (rx > maxRadiusX) maxRadiusX = rx;
    }
    const yScale = maxRadiusX > maxArcHeight ? maxArcHeight / maxRadiusX : 1;

    const hoveredPair = hoverIdx !== null ? pairByIndex.get(hoverIdx) ?? null : null;

    // Draw base-pair arcs (outer/longer first so inner stems layer cleanly)
    const sortedPairs = [...fold.pairs].sort((a, b) => (b.j - b.i) - (a.j - a.i));
    for (const p of sortedPairs) {
      const x1 = xOf(p.i);
      const x2 = xOf(p.j);
      const cx = (x1 + x2) / 2;
      const rx = Math.max(1.5, (x2 - x1) / 2);
      const ry = Math.max(4, rx * yScale);
      const kind = classifyPair(p.pair);
      const color = getPairColor(kind, theme);

      const isActive = hoveredPair !== null && hoveredPair.i === p.i && hoveredPair.j === p.j;
      const isDimmed = hoveredPair !== null && !isActive;

      ctx.save();
      ctx.beginPath();
      ctx.ellipse(cx, baselineY - 2, rx, ry, 0, Math.PI, 0, false);
      ctx.strokeStyle = color;
      ctx.lineWidth = isActive ? 2.6 : n > 140 ? 1.1 : 1.65;
      ctx.globalAlpha = isActive ? 1.0 : isDimmed ? 0.22 : 0.82;
      if (isActive) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 8;
      }
      ctx.stroke();
      ctx.restore();
    }

    // Baseline rule
    const yLine = snapHairline(baselineY, dpr);
    ctx.beginPath();
    ctx.moveTo(padX - 4, yLine);
    ctx.lineTo(padX + plotW + 4, yLine);
    ctx.strokeStyle = canvasTheme.borderStrong;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Nucleotide baseline dots or letters + Dot-bracket track
    const showLetters = pitch >= 7.2;
    const letterFontSize = pitch >= 12 ? 11 : pitch >= 9 ? 9.5 : 8;
    const seqY = baselineY + 15;
    const dbY = baselineY + 30;
    const tickY = baselineY + 46;

    // Draw hover pillar highlight
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < n) {
      const highlightIndices = hoveredPair ? [hoveredPair.i, hoveredPair.j] : [hoverIdx];
      for (const hi of highlightIndices) {
        const hx = xOf(hi);
        ctx.save();
        ctx.fillStyle =
          theme === "dark" ? "rgba(99, 102, 241, 0.24)" : "rgba(79, 70, 229, 0.14)";
        const boxW = Math.max(6, Math.min(16, pitch));
        ctx.fillRect(hx - boxW / 2, baselineY + 2, boxW, 34);
        ctx.beginPath();
        ctx.arc(hx, baselineY - 2, 3.2, 0, Math.PI * 2);
        ctx.fillStyle = hoveredPair
          ? getPairColor(classifyPair(hoveredPair.pair), theme)
          : canvasTheme.textPrimary;
        ctx.fill();
        ctx.restore();
      }
    }

    if (showLetters) {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let i = 0; i < n; i++) {
        const x = xOf(i);
        const base = fold.sequence[i];
        const dbChar = fold.dotBracket[i] ?? ".";
        const pair = pairByIndex.get(i);

        // Sequence base
        ctx.font = `600 ${letterFontSize}px ${canvasTheme.fontMono}`;
        ctx.fillStyle = getBaseColor(base, theme);
        ctx.fillText(base, x, seqY);

        // Dot-bracket char
        ctx.font = `600 ${letterFontSize}px ${canvasTheme.fontMono}`;
        ctx.fillStyle = pair
          ? getPairColor(classifyPair(pair.pair), theme)
          : canvasTheme.textMuted;
        ctx.fillText(dbChar, x, dbY);
      }
    } else {
      // Compact heat-ribbon for long RNAs (up to 320 nt) where letters would overlap
      const segW = Math.max(1.5, pitch);
      for (let i = 0; i < n; i++) {
        const x = xOf(i);
        const base = fold.sequence[i];
        const pair = pairByIndex.get(i);

        ctx.fillStyle = getBaseColor(base, theme);
        ctx.fillRect(x - segW / 2, seqY - 4, Math.max(1, segW - 0.3), 7);

        ctx.fillStyle = pair
          ? getPairColor(classifyPair(pair.pair), theme)
          : theme === "dark"
            ? "rgba(148, 163, 184, 0.22)"
            : "rgba(100, 116, 139, 0.2)";
        ctx.fillRect(x - segW / 2, dbY - 3, Math.max(1, segW - 0.3), 5);
      }
    }

    // Coordinate ticks every 10 / 20 / 50 nt
    const tickStep = n > 200 ? 50 : n > 80 ? 20 : 10;
    ctx.font = `500 9.5px ${canvasTheme.fontMono}`;
    ctx.fillStyle = canvasTheme.textMuted;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < n; i++) {
      const pos1 = i + 1;
      if (pos1 === 1 || pos1 === n || pos1 % tickStep === 0) {
        const x = snapHairline(xOf(i), dpr);
        ctx.beginPath();
        ctx.moveTo(x, baselineY + 38);
        ctx.lineTo(x, baselineY + 42);
        ctx.strokeStyle = canvasTheme.borderStrong;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillText(String(pos1), x, tickY + 5);
      }
    }

    // Floating HUD tooltip on hover
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < n && pointerPos) {
      const base = fold.sequence[hoverIdx];
      const db = fold.dotBracket[hoverIdx] ?? ".";
      if (hoveredPair) {
        const partnerIdx = hoveredPair.i === hoverIdx ? hoveredPair.j : hoveredPair.i;
        const partnerBase = fold.sequence[partnerIdx];
        const kind = classifyPair(hoveredPair.pair);
        const color = getPairColor(kind, theme);
        const kindLabel =
          kind === "GC" ? "G–C Watson-Crick" : kind === "AU" ? "A–U Watson-Crick" : "G–U Wobble";
        drawCanvasTooltip(
          ctx,
          canvasTheme,
          width,
          height,
          pointerPos.x,
          pointerPos.y,
          `nt ${hoveredPair.i + 1} (${fold.sequence[hoveredPair.i]}) ↔ nt ${hoveredPair.j + 1} (${fold.sequence[hoveredPair.j]})`,
          [
            `Pair: ${kindLabel} · Span ${hoveredPair.j - hoveredPair.i} nt`,
            `Cursor: nt ${hoverIdx + 1} (${base}) paired with nt ${partnerIdx + 1} (${partnerBase})`,
          ],
          color,
        );
      } else {
        drawCanvasTooltip(
          ctx,
          canvasTheme,
          width,
          height,
          pointerPos.x,
          pointerPos.y,
          `nt ${hoverIdx + 1} (${base}) — Unpaired`,
          [`Dot-bracket: "${db}"`, "Accessible single-stranded loop/bulge"],
          getBaseColor(base, theme),
        );
      }
    }
  }, [fold, theme, width, height, dpr, fontRev, layout, hoverIdx, pointerPos, pairByIndex]);

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setPointerPos({ x, y });
    if (layout.n === 0) {
      setHoverIdx(null);
      return;
    }
    const rawIdx =
      layout.n <= 1 ? 0 : Math.round((x - layout.padX) / Math.max(0.001, layout.pitch));
    if (rawIdx >= 0 && rawIdx < layout.n) {
      setHoverIdx(rawIdx);
    } else {
      setHoverIdx(null);
    }
  };

  const handlePointerLeave = () => {
    setHoverIdx(null);
    setPointerPos(null);
  };

  const isDark = theme === "dark";
  const pairedPct = (fold.pairedFraction * 100).toFixed(1);

  return (
    <div
      className={`overflow-hidden rounded-lg border ${
        isDark
          ? "border-slate-700/80 bg-slate-950/90 text-slate-200"
          : "border-slate-200 bg-white text-slate-800"
      } ${className}`}
    >
      {/* Metrics & Legend Header */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-[11px] ${
          isDark ? "border-slate-800 bg-slate-900/70" : "border-slate-200 bg-slate-50"
        }`}
      >
        <div className="flex flex-wrap items-center gap-3">
          {title && <span className="font-semibold">{title}</span>}
          <span className="inline-flex items-center gap-1 font-mono">
            <span className={isDark ? "text-slate-400" : "text-slate-500"}>MFE:</span>
            <strong className={isDark ? "text-indigo-300" : "text-indigo-700"}>
              {fold.mfeKcalMol.toFixed(2)} kcal/mol
            </strong>
          </span>
          <span className="inline-flex items-center gap-1 font-mono">
            <span className={isDark ? "text-slate-400" : "text-slate-500"}>Paired:</span>
            <strong className={isDark ? "text-emerald-300" : "text-emerald-700"}>
              {pairedPct}%
            </strong>
            <span className={isDark ? "text-slate-500" : "text-slate-400"}>
              ({fold.pairs.length} bp)
            </span>
          </span>
          <span className="inline-flex items-center gap-1 font-mono">
            <span className={isDark ? "text-slate-400" : "text-slate-500"}>Max stem:</span>
            <strong>{fold.maxStemLength} bp</strong>
          </span>
        </div>

        <div className="flex items-center gap-3 font-mono text-[10px]">
          <span className="inline-flex items-center gap-1">
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: getPairColor("GC", theme) }}
            />
            G-C ({pairCounts.gc})
          </span>
          <span className="inline-flex items-center gap-1">
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: getPairColor("AU", theme) }}
            />
            A-U ({pairCounts.au})
          </span>
          <span className="inline-flex items-center gap-1">
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: getPairColor("GU", theme) }}
            />
            G-U ({pairCounts.gu})
          </span>
        </div>
      </div>

      {/* Retina Canvas Viewport */}
      <div ref={containerRef} className="relative w-full" style={{ height }}>
        <canvas
          ref={canvasRef}
          style={{ width: "100%", height: `${height}px`, display: "block" }}
          className="cursor-crosshair"
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
        />
      </div>

      {/* Monospace Sequence + Dot-Bracket Strip */}
      {fold.sequence.length > 0 && (
        <div
          className={`border-t px-3 py-1.5 font-mono text-[10px] leading-relaxed overflow-x-auto whitespace-pre select-all ${
            isDark
              ? "border-slate-800 bg-slate-900/50 text-slate-300"
              : "border-slate-200 bg-slate-50/80 text-slate-700"
          }`}
          title="RNA sequence and dot-bracket secondary structure"
        >
          <div>5&apos;-{fold.sequence}-3&apos;</div>
          <div className={isDark ? "text-indigo-300" : "text-indigo-700"}>
            {"   "}
            {fold.dotBracket}
          </div>
        </div>
      )}
    </div>
  );
};
