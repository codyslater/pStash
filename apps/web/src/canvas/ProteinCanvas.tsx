/**
 * ProteinCanvas — 120fps Retina HTML5 Canvas 2D biophysical track viewer.
 *
 * Renders:
 * 1. Residue coordinate scale bar (1 .. N aa)
 * 2. Kyte-Doolittle hydropathy curve (-4.5 to +4.5) with +1.6 threshold & TM helix shaded bands
 * 3. Chou-Fasman secondary structure strip (α-helix / β-sheet / coil)
 * 4. Protease cleavage cut ticks with collision-aware staggered tags
 * 5. Interactive hover crosshair & biophysical tooltip
 */

import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type {
  HydropathyProfile,
  ProteaseId,
  SecondaryStructurePrediction,
} from "@pstash/bio-core";
import {
  type CanvasThemeMode,
  type FontPreset,
  drawCanvasTooltip,
  getCanvasTheme,
  setupRetinaCanvas,
  snapHairline,
  traceRoundedRect,
  useCanvasFontReady,
  useDevicePixelRatio,
  withAlpha,
} from "./theme";

export interface ProteinCutTick {
  protease: ProteaseId;
  position: number;
  motif: string;
}

export interface ProteinCanvasProps {
  sequence: string;
  hydropathy: HydropathyProfile;
  secondaryStructure: SecondaryStructurePrediction;
  proteaseCuts?: ProteinCutTick[];
  selectedRange?: { start: number; end: number } | null;
  theme?: CanvasThemeMode;
  colorBlindSafe?: boolean;
  fontPreset?: FontPreset;
  height?: number;
  className?: string;
  onResidueHover?: (residueIndex: number | null) => void;
  onResidueClick?: (residueIndex: number) => void;
}

export interface ProteinCanvasHandle {
  exportPng: () => string | null;
}

const PROTEASE_SHORT_LABEL: Record<ProteaseId, string> = {
  TEV: "TEV",
  HRV_3C: "3C",
  Thrombin: "Thr",
  Factor_Xa: "FXa",
  Enterokinase: "EK",
  Trypsin: "Tryp",
  Chymotrypsin: "Chym",
  Lys_C: "LysC",
  Asp_N: "AspN",
};

const PROTEASE_COLOR: Record<ProteaseId, string> = {
  TEV: "#10B981",
  HRV_3C: "#06B6D4",
  Thrombin: "#F59E0B",
  Factor_Xa: "#A855F7",
  Enterokinase: "#EC4899",
  Trypsin: "#6366F1",
  Chymotrypsin: "#3B82F6",
  Lys_C: "#14B8A6",
  Asp_N: "#F43F5E",
};

export const ProteinCanvas = forwardRef<ProteinCanvasHandle, ProteinCanvasProps>(
  (
    {
      sequence,
      hydropathy,
      secondaryStructure,
      proteaseCuts = [],
      selectedRange = null,
      theme = "dark",
      colorBlindSafe = false,
      fontPreset,
      height = 224,
      className = "",
      onResidueHover,
      onResidueClick,
    },
    ref,
  ) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [size, setSize] = useState<{ width: number; height: number }>({
      width: 310,
      height,
    });
    const [hoverPos, setHoverPos] = useState<{
      residueIdx: number;
      x: number;
      y: number;
    } | null>(null);

    const dpr = useDevicePixelRatio();
    const [fontTick, setFontTick] = useState(0);
    const bumpFontTick = useCallback(() => setFontTick((v) => v + 1), []);
    useCanvasFontReady(bumpFontTick);

    useImperativeHandle(ref, () => ({
      exportPng: () => canvasRef.current?.toDataURL("image/png") ?? null,
    }));

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const update = () => {
        const rect = el.getBoundingClientRect();
        if (rect.width > 10) {
          setSize({
            width: Math.floor(rect.width),
            height,
          });
        }
      };
      update();
      if (typeof ResizeObserver === "undefined") return;
      const obs = new ResizeObserver(update);
      obs.observe(el);
      return () => obs.disconnect();
    }, [height]);

    const draw = useCallback(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const w = size.width;
      const h = size.height;
      const ctx = setupRetinaCanvas(canvas, w, h, { dpr });
      if (!ctx) return;

      const t = getCanvasTheme(theme, { colorBlindSafe, fontPreset });
      const isDark = t.mode === "dark";

      // Background
      ctx.fillStyle = t.bgElevated;
      ctx.fillRect(0, 0, w, h);

      const actualLen = sequence.length;
      const n = Math.max(1, actualLen);
      const padL = 32;
      const padR = 12;
      const plotW = Math.max(40, w - padL - padR);
      const toX = (aaIdx: number) => padL + (aaIdx / Math.max(1, n - 1)) * plotW;
      const toSpanX = (aaBoundary: number) => padL + (aaBoundary / n) * plotW;

      // Track vertical geometry
      const rulerY = 18;
      const hydroTop = 26;
      const hydroBottom = 114;
      const hydroH = hydroBottom - hydroTop;
      const kdToY = (score: number) => {
        const clamped = Math.max(-4.5, Math.min(4.5, score));
        const norm = (4.5 - clamped) / 9.0;
        return hydroTop + norm * hydroH;
      };
      const zeroY = kdToY(0);
      const tmThresholdY = kdToY(1.6);

      const ssLabelY = 128;
      const ssTop = 134;
      const ssH = 18;

      const cutLabelY = 166;
      const cutLineY = 172;
      const cutBottom = h - 8;

      // Subtle track card backgrounds
      ctx.fillStyle = isDark ? "rgba(11, 13, 18, 0.55)" : "rgba(241, 245, 249, 0.65)";
      traceRoundedRect(ctx, padL, hydroTop, plotW, hydroH, 4);
      ctx.fill();

      // Selected residue span highlight
      if (selectedRange && selectedRange.end > selectedRange.start) {
        const sx = toSpanX(Math.max(0, selectedRange.start));
        const ex = toSpanX(Math.min(n, selectedRange.end));
        ctx.fillStyle = t.selectionFill;
        ctx.fillRect(sx, hydroTop, Math.max(2, ex - sx), ssTop + ssH - hydroTop);
      }

      // 1. Scale Ruler (1 .. N aa)
      ctx.strokeStyle = t.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, snapHairline(rulerY, dpr));
      ctx.lineTo(padL + plotW, snapHairline(rulerY, dpr));
      ctx.stroke();

      ctx.font = `500 9.5px ${t.fontMono}`;
      ctx.fillStyle = t.textMuted;
      ctx.textBaseline = "bottom";
      const approxStep = actualLen <= 80 ? 20 : actualLen <= 250 ? 50 : actualLen <= 600 ? 100 : 200;
      const ticks: number[] = [0];
      for (let pos = approxStep - 1; pos < actualLen - approxStep * 0.35; pos += approxStep) {
        ticks.push(pos);
      }
      if (actualLen > 1) ticks.push(actualLen - 1);

      ticks.forEach((aaIdx, idx) => {
        const x = snapHairline(
          actualLen === 0 ? padL : toSpanX(aaIdx + (idx === ticks.length - 1 ? 1 : 0)),
          dpr,
        );
        ctx.strokeStyle = t.ringTickMajor;
        ctx.beginPath();
        ctx.moveTo(x, rulerY - 3);
        ctx.lineTo(x, rulerY);
        ctx.stroke();
        const label =
          actualLen === 0
            ? "0 aa"
            : idx === ticks.length - 1
              ? `${actualLen} aa`
              : `${aaIdx + 1}`;
        ctx.textAlign = idx === 0 ? "left" : idx === ticks.length - 1 ? "right" : "center";
        ctx.fillText(label, x, rulerY - 4);
      });

      // 2. TM Helix Shaded Bands
      for (const tm of hydropathy.transmembraneHelices) {
        const x0 = toSpanX(tm.start);
        const x1 = toSpanX(tm.end);
        const bw = Math.max(4, x1 - x0);
        ctx.fillStyle = isDark
          ? "rgba(245, 158, 11, 0.16)"
          : "rgba(217, 119, 6, 0.14)";
        ctx.fillRect(x0, hydroTop, bw, hydroH);

        ctx.strokeStyle = isDark
          ? "rgba(251, 191, 36, 0.45)"
          : "rgba(180, 83, 9, 0.40)";
        ctx.lineWidth = 1;
        ctx.strokeRect(x0, hydroTop, bw, hydroH);

        if (bw >= 18) {
          ctx.fillStyle = isDark ? "#FCD34D" : "#92400E";
          ctx.font = `700 8.5px ${t.fontSans}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillText("TM", x0 + bw / 2, hydroTop + 2);
        }
      }

      // Hydropathy horizontal guidelines (+1.6 TM threshold & 0 baseline)
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = isDark
        ? "rgba(251, 191, 36, 0.35)"
        : "rgba(180, 83, 9, 0.32)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, snapHairline(tmThresholdY, dpr));
      ctx.lineTo(padL + plotW, snapHairline(tmThresholdY, dpr));
      ctx.stroke();
      ctx.restore();

      ctx.strokeStyle = t.borderStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, snapHairline(zeroY, dpr));
      ctx.lineTo(padL + plotW, snapHairline(zeroY, dpr));
      ctx.stroke();

      // Y-axis hydropathy labels
      ctx.font = `500 8.5px ${t.fontMono}`;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillStyle = t.textMuted;
      ctx.fillText("+4.5", padL - 4, hydroTop + 5);
      ctx.fillStyle = isDark ? "#FBBF24" : "#B45309";
      ctx.fillText("+1.6", padL - 4, tmThresholdY);
      ctx.fillStyle = t.textMuted;
      ctx.fillText("0", padL - 4, zeroY);
      ctx.fillText("-4.5", padL - 4, hydroBottom - 5);

      // Hydropathy curve & split fills
      const scores = hydropathy.scores;
      if (scores.length > 0) {
        const hydroColor = colorBlindSafe
          ? isDark
            ? "#E69F00"
            : "#B45309"
          : isDark
            ? "#22D3EE"
            : "#0891B2";
        const philicColor = colorBlindSafe
          ? isDark
            ? "#56B4E9"
            : "#0060B0"
          : isDark
            ? "#818CF8"
            : "#4F46E5";

        // Clip above zero for hydrophobic fill
        ctx.save();
        ctx.beginPath();
        ctx.rect(padL, hydroTop, plotW, Math.max(0, zeroY - hydroTop));
        ctx.clip();
        ctx.beginPath();
        ctx.moveTo(toX(0), zeroY);
        for (let i = 0; i < scores.length; i++) {
          ctx.lineTo(toX(i), kdToY(scores[i]));
        }
        ctx.lineTo(toX(scores.length - 1), zeroY);
        ctx.closePath();
        ctx.fillStyle = withAlpha(hydroColor, isDark ? 0.24 : 0.18);
        ctx.fill();
        ctx.restore();

        // Clip below zero for hydrophilic fill
        ctx.save();
        ctx.beginPath();
        ctx.rect(padL, zeroY, plotW, Math.max(0, hydroBottom - zeroY));
        ctx.clip();
        ctx.beginPath();
        ctx.moveTo(toX(0), zeroY);
        for (let i = 0; i < scores.length; i++) {
          ctx.lineTo(toX(i), kdToY(scores[i]));
        }
        ctx.lineTo(toX(scores.length - 1), zeroY);
        ctx.closePath();
        ctx.fillStyle = withAlpha(philicColor, isDark ? 0.18 : 0.12);
        ctx.fill();
        ctx.restore();

        // Main hydropathy stroke
        ctx.beginPath();
        for (let i = 0; i < scores.length; i++) {
          const px = toX(i);
          const py = kdToY(scores[i]);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = hydroColor;
        ctx.lineWidth = 1.6;
        ctx.lineJoin = "round";
        ctx.stroke();
      }

      // Hydropathy Track Caption
      ctx.font = `600 9px ${t.fontSans}`;
      ctx.fillStyle = t.textSecondary;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(`Kyte-Doolittle (w=${hydropathy.windowSize})`, padL + 5, hydroTop + 3);

      // 3. Chou-Fasman Secondary Structure Strip
      ctx.font = `600 9px ${t.fontSans}`;
      ctx.fillStyle = t.textMuted;
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText("2° Structure (Chou-Fasman)", padL, ssLabelY);

      const helixColor = colorBlindSafe
        ? isDark
          ? "#D55E00"
          : "#C84B00"
        : isDark
          ? "#FB7185"
          : "#E11D48";
      const sheetColor = colorBlindSafe
        ? isDark
          ? "#56B4E9"
          : "#0072B2"
        : isDark
          ? "#22D3EE"
          : "#0891B2";
      const coilColor = isDark ? "rgba(148, 163, 184, 0.28)" : "rgba(100, 116, 139, 0.25)";

      // Mini legend right-aligned above 2° strip
      ctx.font = `500 8.5px ${t.fontSans}`;
      ctx.textAlign = "right";
      ctx.fillStyle = t.textMuted;
      const legItems: Array<{ label: string; color: string }> = [
        { label: "α-Helix", color: helixColor },
        { label: "β-Sheet", color: sheetColor },
        { label: "Coil", color: isDark ? "#94A3B8" : "#64748B" },
      ];
      let legX = padL + plotW;
      for (let i = legItems.length - 1; i >= 0; i--) {
        const item = legItems[i];
        const tw = ctx.measureText(item.label).width;
        ctx.fillStyle = t.textMuted;
        ctx.fillText(item.label, legX, ssLabelY);
        ctx.fillStyle = item.color;
        ctx.fillRect(legX - tw - 9, ssLabelY - 7, 6, 6);
        legX -= tw + 16;
      }

      // Secondary structure strip background
      ctx.fillStyle = isDark ? "rgba(11, 13, 18, 0.55)" : "rgba(241, 245, 249, 0.8)";
      traceRoundedRect(ctx, padL, ssTop, plotW, ssH, 3);
      ctx.fill();

      for (const seg of secondaryStructure.segments) {
        const x0 = toSpanX(seg.start);
        const x1 = toSpanX(seg.end);
        const sw = Math.max(1.5, x1 - x0);
        if (seg.type === "H") {
          ctx.fillStyle = helixColor;
          traceRoundedRect(ctx, x0, ssTop + 2, sw, ssH - 4, 2);
          ctx.fill();
        } else if (seg.type === "E") {
          ctx.fillStyle = sheetColor;
          ctx.fillRect(x0, ssTop + 4, sw, ssH - 8);
        } else {
          ctx.fillStyle = coilColor;
          ctx.fillRect(x0, ssTop + ssH / 2 - 1.5, sw, 3);
        }
      }

      // 4. Protease Cut Ticks Track
      ctx.font = `600 9px ${t.fontSans}`;
      ctx.fillStyle = t.textMuted;
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(`Protease Cuts (${proteaseCuts.length})`, padL, cutLabelY);

      ctx.strokeStyle = t.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, snapHairline(cutLineY, dpr));
      ctx.lineTo(padL + plotW, snapHairline(cutLineY, dpr));
      ctx.stroke();

      if (proteaseCuts.length > 0) {
        const maxDisplayCuts = 48;
        const cutsToDraw = proteaseCuts.slice(0, maxDisplayCuts);
        const rowLastRight = [-Infinity, -Infinity];
        ctx.font = `600 8.5px ${t.fontMono}`;

        for (const cut of cutsToDraw) {
          const cx = snapHairline(toSpanX(cut.position), dpr);
          const tag = PROTEASE_SHORT_LABEL[cut.protease] ?? cut.protease;
          const color = PROTEASE_COLOR[cut.protease] ?? "#6366F1";

          // Vertical tick stem
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(cx, cutLineY);
          ctx.lineTo(cx, cutLineY + 7);
          ctx.stroke();

          // Stagger tag pill across 2 rows to avoid collisions
          const tagW = ctx.measureText(tag).width + 6;
          let rowIdx = 0;
          if (cx - tagW / 2 <= rowLastRight[0] + 2) {
            rowIdx = 1;
          }
          if (cx - tagW / 2 > rowLastRight[rowIdx] + 2) {
            const ty = cutLineY + 9 + rowIdx * 15;
            if (ty + 13 <= cutBottom + 4) {
              const tx = Math.max(padL, Math.min(padL + plotW - tagW, cx - tagW / 2));
              ctx.fillStyle = withAlpha(color, isDark ? 0.22 : 0.14);
              traceRoundedRect(ctx, tx, ty, tagW, 13, 3);
              ctx.fill();
              ctx.strokeStyle = withAlpha(color, 0.55);
              ctx.lineWidth = 0.8;
              ctx.stroke();

              ctx.fillStyle = isDark ? "#F8FAFC" : "#0F172A";
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillText(tag, tx + tagW / 2, ty + 6.5);
              rowLastRight[rowIdx] = tx + tagW;
            }
          }
        }
      } else {
        ctx.font = `400 9.5px ${t.fontSans}`;
        ctx.fillStyle = t.textMuted;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(
          "No selected protease cleavage sites in this sequence",
          padL + plotW / 2,
          cutLineY + 18,
        );
      }

      // 5. Interactive Hover Crosshair & Tooltip
      if (hoverPos && hoverPos.residueIdx >= 0 && hoverPos.residueIdx < sequence.length) {
        const idx = hoverPos.residueIdx;
        const cx = snapHairline(toX(idx), dpr);

        ctx.save();
        ctx.strokeStyle = isDark ? "rgba(248, 250, 252, 0.55)" : "rgba(15, 23, 42, 0.45)";
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(cx, hydroTop);
        ctx.lineTo(cx, cutLineY + 8);
        ctx.stroke();
        ctx.restore();

        const kd = scores[idx] ?? 0;
        const ssState = secondaryStructure.states[idx] ?? "C";
        const ssText = ssState === "H" ? "α-Helix" : ssState === "E" ? "β-Sheet" : "Coil";
        const tmHit = hydropathy.transmembraneHelices.find(
          (tm) => idx >= tm.start && idx < tm.end,
        );
        const nearbyCut = proteaseCuts.find((c) => Math.abs(c.position - (idx + 1)) <= 2);

        const lines = [
          `KD: ${kd >= 0 ? "+" : ""}${kd.toFixed(2)}  ·  2°: ${ssText}`,
          ...(tmHit ? [`TM Helix (${tmHit.start + 1}..${tmHit.end}, mean ${tmHit.meanHydropathy})`] : []),
          ...(nearbyCut
            ? [`Cut: ${PROTEASE_SHORT_LABEL[nearbyCut.protease]} @ ${nearbyCut.position} (${nearbyCut.motif})`]
            : []),
        ];

        drawCanvasTooltip(
          ctx,
          t,
          w,
          h,
          hoverPos.x,
          hoverPos.y,
          `Res ${idx + 1} (${sequence[idx]})`,
          lines,
        );
      }
    }, [
      size,
      dpr,
      fontTick,
      theme,
      colorBlindSafe,
      fontPreset,
      sequence,
      hydropathy,
      secondaryStructure,
      proteaseCuts,
      selectedRange,
      hoverPos,
    ]);

    useEffect(() => {
      draw();
    }, [draw]);

    const resolveResidueFromPointer = (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas || sequence.length === 0) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const padL = 32;
      const padR = 12;
      const plotW = Math.max(40, size.width - padL - padR);
      if (x < padL || x > padL + plotW) return null;
      const frac = Math.max(0, Math.min(1, (x - padL) / plotW));
      const idx = Math.max(
        0,
        Math.min(sequence.length - 1, Math.round(frac * Math.max(1, sequence.length - 1))),
      );
      return { residueIdx: idx, x, y };
    };

    return (
      <div
        ref={containerRef}
        className={`relative w-full select-none ${className}`}
        style={{ height }}
      >
        <canvas
          ref={canvasRef}
          className="block h-full w-full cursor-crosshair"
          onMouseMove={(e) => {
            const hit = resolveResidueFromPointer(e.clientX, e.clientY);
            setHoverPos(hit);
            onResidueHover?.(hit ? hit.residueIdx : null);
          }}
          onMouseLeave={() => {
            setHoverPos(null);
            onResidueHover?.(null);
          }}
          onClick={(e) => {
            const hit = resolveResidueFromPointer(e.clientX, e.clientY);
            if (hit) onResidueClick?.(hit.residueIdx);
          }}
        />
      </div>
    );
  },
);

ProteinCanvas.displayName = "ProteinCanvas";
