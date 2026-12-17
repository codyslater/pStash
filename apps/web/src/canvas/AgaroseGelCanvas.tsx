/**
 * AgaroseGelCanvas — Realistic 120fps Retina HTML5 Canvas 2D virtual agarose gel simulator.
 *
 * - Dark Mode: Authentic UV transilluminator / SYBR Safe / Ethidium / Cyan-Amber glowing
 *   fluorescent bands rendered with fast layered feathered gradients (`lighter` blending,
 *   zero per-band shadowBlur) and an offscreen bitmap cache for settled gels.
 * - Light Mode: Crisp inverted monochrome publication-figure gel (ink bands on pure white)
 *   ready for lab notebooks & manuscripts.
 * - 950ms electrophoretic Run Gel animation (thin stacked bands broadening as they migrate,
 *   ticking run-time readout, smooth ladder callout fade-in, spring hover reticle).
 * - Interactive band hover & click with exact bp size, apparent migration size
 *   (supercoiled / nicked / linear), flanking enzymes, and fragment coordinates.
 */

import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";
import type {
  DigestFragment,
  DnaConformation,
  GelBand,
  GelLane,
  GelSimulationResult,
} from "@pstash/bio-core";
import {
  type CanvasThemeMode,
  type FontPreset,
  drawCanvasTooltip,
  getCanvasTheme,
  setupRetinaCanvas,
  traceRoundedRect,
  truncateTextWithEllipsis,
  useCanvasFontPreset,
  useCanvasFontReady,
  useDevicePixelRatio,
  withAlpha,
} from "./theme";
import { formatBp } from "./geometry";
import {
  type SpringValue,
  computeFrameDtSec,
  prefersReducedMotion,
  stepSpring,
} from "./motion";

export type GelDyePreset = "sybr_safe" | "ethidium" | "cyan_amber";

export interface GelBandHit {
  laneId: string;
  laneLabel: string;
  laneKind: GelLane["kind"];
  bandIndex: number;
  band: GelBand;
  fragment?: DigestFragment;
  enzymes?: string[];
}

export interface AgaroseGelCanvasProps {
  simulation: GelSimulationResult;
  /** Optional map of laneId -> DigestFragment[] for flanking enzyme & coordinate tooltips. */
  fragmentsByLane?: Record<string, DigestFragment[]>;
  selectedBand?: { laneId: string; bandIndex: number } | null;
  theme?: CanvasThemeMode;
  fontPreset?: FontPreset;
  colorBlindSafe?: boolean;
  dyePreset?: GelDyePreset;
  /** UV transilluminator exposure multiplier (0.4 - 2.0, default 1.0). */
  exposure?: number;
  showLadderLabels?: boolean;
  showDyeFront?: boolean;
  /** Incrementing trigger counter that plays the electrophoretic migration animation from wells. */
  runTrigger?: number;
  className?: string;
  onBandClick?: (hit: GelBandHit) => void;
  onBandHover?: (hit: GelBandHit | null) => void;
}

export interface AgaroseGelCanvasHandle {
  runAnimation: () => void;
  exportPng: () => string | null;
}

interface BandRect {
  x: number;
  y: number;
  w: number;
  h: number;
  bandX: number;
  bandY: number;
  bandW: number;
  bandH: number;
  hit: GelBandHit;
}

interface GelCacheEntry {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  dpr: number;
  simulation: GelSimulationResult;
  fragmentsByLane?: Record<string, DigestFragment[]>;
  themeMode: CanvasThemeMode;
  fontPreset: FontPreset;
  colorBlindSafe: boolean;
  dyePreset: GelDyePreset;
  exposure: number;
  showLadderLabels: boolean;
  showDyeFront: boolean;
  rects: BandRect[];
}

interface DyePalette {
  core: string;
  glow: string;
  halo: string;
  bedBg: string;
  bedEdge: string;
  wellFill: string;
  wellStroke: string;
  dyeFront: string;
}

function getDyePalette(mode: CanvasThemeMode, preset: GelDyePreset): DyePalette {
  if (mode === "light") {
    return {
      core: "#0F172A",
      glow: "#1E293B",
      halo: "#334155",
      bedBg: "#FFFFFF",
      bedEdge: "#CBD5E1",
      wellFill: "#F1F5F9",
      wellStroke: "#64748B",
      dyeFront: "rgba(59, 130, 246, 0.14)",
    };
  }
  if (preset === "ethidium") {
    return {
      core: "#FFE4D6",
      glow: "#FB923C",
      halo: "#EA580C",
      bedBg: "#0A080C",
      bedEdge: "rgba(251, 146, 60, 0.22)",
      wellFill: "#050408",
      wellStroke: "rgba(251, 146, 60, 0.30)",
      dyeFront: "rgba(99, 102, 241, 0.14)",
    };
  }
  if (preset === "cyan_amber") {
    return {
      core: "#ECFEFF",
      glow: "#22D3EE",
      halo: "#F59E0B",
      bedBg: "#080B10",
      bedEdge: "rgba(34, 211, 238, 0.20)",
      wellFill: "#04060A",
      wellStroke: "rgba(148, 163, 184, 0.28)",
      dyeFront: "rgba(56, 189, 248, 0.14)",
    };
  }
  // Default: SYBR Safe glowing green-amber UV fluorescence
  return {
    core: "#F0FDF4",
    glow: "#34D399",
    halo: "#F59E0B",
    bedBg: "#070A0F",
    bedEdge: "rgba(52, 211, 153, 0.20)",
    wellFill: "#030508",
    wellStroke: "rgba(148, 163, 184, 0.28)",
    dyeFront: "rgba(56, 189, 248, 0.12)",
  };
}

function getDyeHeaderLabel(mode: CanvasThemeMode, preset: GelDyePreset): string {
  if (mode === "light") return "Inverted Monograph";
  if (preset === "ethidium") return "UV · EtBr";
  if (preset === "cyan_amber") return "UV · Cyan/Amber";
  return "UV · SYBR Safe";
}

function formatConformation(c: DnaConformation): string {
  if (c === "supercoiled") return "Supercoiled";
  if (c === "nicked_circular") return "Nicked circular";
  return "Linear";
}

/**
 * Draws a physically-inspired slightly meniscus-curved agarose DNA band
 * using fast layered feathered gradients (zero Gaussian shadowBlur passes!).
 */
function drawRealisticBand(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  thickness: number,
  intensity: number,
  isReference: boolean,
  mode: CanvasThemeMode,
  dye: DyePalette
): void {
  const clampedInt = Math.max(0.12, Math.min(1.6, intensity));
  const coreH = thickness * (isReference ? 1.28 : 1);
  const smile = Math.min(1.8, coreH * 0.22);

  const traceBandShape = (padX: number, padY: number) => {
    const bx = x - padX;
    const bw = w + padX * 2;
    const bh = coreH + padY * 2;
    const topY = y - bh / 2;
    const botY = y + bh / 2;
    ctx.beginPath();
    ctx.moveTo(bx + 2, topY + smile * 0.4);
    ctx.quadraticCurveTo(bx + bw / 2, topY - smile * 0.25, bx + bw - 2, topY + smile * 0.4);
    ctx.quadraticCurveTo(bx + bw + 1, y, bx + bw - 2, botY + smile * 0.4);
    ctx.quadraticCurveTo(bx + bw / 2, botY - smile * 0.15, bx + 2, botY + smile * 0.4);
    ctx.quadraticCurveTo(bx - 1, y, bx + 2, topY + smile * 0.4);
    ctx.closePath();
  };

  ctx.save();
  if (mode === "dark") {
    // Pass 1 & 2: Fast GPU-friendly additive feathered bloom (replaces expensive shadowBlur)
    ctx.globalCompositeOperation = "lighter";

    const outerSpreadY = coreH * 0.9 + 5 + clampedInt * 5.5;
    const outerSpreadX = 5 + clampedInt * 3.5;
    const outerGrad = ctx.createLinearGradient(0, y - outerSpreadY, 0, y + outerSpreadY);
    const outerAlpha = Math.min(0.28, 0.12 * clampedInt);
    outerGrad.addColorStop(0, "rgba(0, 0, 0, 0)");
    outerGrad.addColorStop(0.32, withAlpha(dye.halo, outerAlpha * 0.55));
    outerGrad.addColorStop(0.5, withAlpha(dye.glow, outerAlpha));
    outerGrad.addColorStop(0.68, withAlpha(dye.halo, outerAlpha * 0.55));
    outerGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
    traceRoundedRect(
      ctx,
      x - outerSpreadX,
      y - outerSpreadY,
      w + outerSpreadX * 2,
      outerSpreadY * 2,
      outerSpreadY * 0.6
    );
    ctx.fillStyle = outerGrad;
    ctx.fill();

    // Inner concentrated UV bloom
    const midSpreadY = coreH * 0.6 + 2.4 + clampedInt * 2.2;
    const midSpreadX = 2.5 + clampedInt * 1.2;
    const midGrad = ctx.createLinearGradient(0, y - midSpreadY, 0, y + midSpreadY);
    const midAlpha = Math.min(0.52, 0.24 + clampedInt * 0.18);
    midGrad.addColorStop(0, "rgba(0, 0, 0, 0)");
    midGrad.addColorStop(0.35, withAlpha(dye.glow, midAlpha * 0.65));
    midGrad.addColorStop(0.5, withAlpha(dye.glow, midAlpha));
    midGrad.addColorStop(0.65, withAlpha(dye.glow, midAlpha * 0.65));
    midGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
    traceRoundedRect(
      ctx,
      x - midSpreadX,
      y - midSpreadY,
      w + midSpreadX * 2,
      midSpreadY * 2,
      midSpreadY * 0.55
    );
    ctx.fillStyle = midGrad;
    ctx.fill();

    // Pass 3: Luminous saturated meniscus core
    ctx.globalCompositeOperation = "source-over";
    const grad = ctx.createLinearGradient(x, y, x + w, y);
    const coreAlpha = Math.min(1, 0.48 + clampedInt * 0.46);
    grad.addColorStop(0, withAlpha(dye.glow, coreAlpha * 0.72));
    grad.addColorStop(0.18, withAlpha(dye.core, coreAlpha));
    grad.addColorStop(0.82, withAlpha(dye.core, coreAlpha));
    grad.addColorStop(1, withAlpha(dye.glow, coreAlpha * 0.72));
    traceBandShape(0, 0);
    ctx.fillStyle = grad;
    ctx.fill();
  } else {
    // Light Mode: Inverted monochrome publication gel (soft feathered charcoal on pure white)
    const featherY = coreH * 0.65 + 2.2 + clampedInt * 1.4;
    const featherGrad = ctx.createLinearGradient(0, y - featherY, 0, y + featherY);
    const featherAlpha = Math.min(0.24, 0.11 * clampedInt);
    featherGrad.addColorStop(0, "rgba(15, 23, 42, 0)");
    featherGrad.addColorStop(0.5, withAlpha("#0F172A", featherAlpha));
    featherGrad.addColorStop(1, "rgba(15, 23, 42, 0)");
    traceRoundedRect(ctx, x - 2, y - featherY, w + 4, featherY * 2, featherY * 0.5);
    ctx.fillStyle = featherGrad;
    ctx.fill();

    const inkAlpha = Math.min(0.96, 0.28 + clampedInt * 0.6);
    const grad = ctx.createLinearGradient(x, y, x + w, y);
    grad.addColorStop(0, withAlpha("#1E293B", inkAlpha * 0.7));
    grad.addColorStop(0.15, withAlpha("#0F172A", inkAlpha));
    grad.addColorStop(0.85, withAlpha("#0F172A", inkAlpha));
    grad.addColorStop(1, withAlpha("#1E293B", inkAlpha * 0.7));
    traceBandShape(0, 0);
    ctx.fillStyle = grad;
    ctx.fill();
  }
  ctx.restore();
}

export const AgaroseGelCanvas = forwardRef<AgaroseGelCanvasHandle, AgaroseGelCanvasProps>(
  function AgaroseGelCanvas(
    {
      simulation,
      fragmentsByLane,
      selectedBand = null,
      theme: themeMode = "dark",
      fontPreset,
      colorBlindSafe = false,
      dyePreset = "sybr_safe",
      exposure = 1.0,
      showLadderLabels = true,
      showDyeFront = true,
      runTrigger,
      className = "",
      onBandClick,
      onBandHover,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const sizeRef = useRef({ width: 540, height: 420 });
    const rafIdRef = useRef<number | null>(null);
    const lastFrameTsRef = useRef<number>(0);

    const bandRectsRef = useRef<BandRect[]>([]);
    const hoverRef = useRef<{ hit: GelBandHit; x: number; y: number } | null>(null);
    const lastHoverKeyRef = useRef<string | null>(null);
    const hoverReticleSpringRef = useRef<SpringValue>({ value: 0, velocity: 0 });
    const gelCacheRef = useRef<GelCacheEntry | null>(null);

    const migrationRef = useRef<{ active: boolean; startTs: number; durationMs: number }>({
      active: false,
      startTs: -1,
      durationMs: 950,
    });
    const lastRunTriggerRef = useRef<number | undefined>(runTrigger);

    const activeFontPreset = useCanvasFontPreset(fontPreset);
    const theme = useMemo(
      () => getCanvasTheme(themeMode, { colorBlindSafe, fontPreset: activeFontPreset }),
      [themeMode, colorBlindSafe, activeFontPreset]
    );
    const dye = useMemo(() => getDyePalette(themeMode, dyePreset), [themeMode, dyePreset]);

    const propsRef = useRef({
      simulation,
      fragmentsByLane,
      selectedBand,
      theme,
      themeMode,
      activeFontPreset,
      colorBlindSafe,
      dyePreset,
      dye,
      exposure,
      showLadderLabels,
      showDyeFront,
      onBandClick,
      onBandHover,
    });

    propsRef.current = {
      simulation,
      fragmentsByLane,
      selectedBand,
      theme,
      themeMode,
      activeFontPreset,
      colorBlindSafe,
      dyePreset,
      dye,
      exposure,
      showLadderLabels,
      showDyeFront,
      onBandClick,
      onBandHover,
    };

    /**
     * Renders the static gel slab, headers, wells, bands, and ladder callouts to `ctx`
     * and returns the computed band hit rectangles.
     */
    const renderGelBase = useCallback(
      (
        ctx: CanvasRenderingContext2D,
        width: number,
        height: number,
        rawT: number,
        migrationProgress: number,
        fadeAlpha: number
      ): BandRect[] => {
        const p = propsRef.current;
        const t = p.theme;
        const d = p.dye;
        const sim = p.simulation;
        const lanes = sim.lanes;

        // Clear background
        ctx.fillStyle = t.bg;
        ctx.fillRect(0, 0, width, height);

        // Header metadata bar (with live ticking run-time readout during 950ms migration!)
        const headerY = 14;
        const isRunning = rawT < 1;
        const timeStr = isRunning
          ? `${Math.round(sim.runTimeMin * rawT)} / ${sim.runTimeMin} min`
          : `${sim.runTimeMin} min`;

        ctx.font = `600 11px ${t.fontMono}`;
        ctx.fillStyle = t.textSecondary;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        const metaText = `${sim.agarosePercent.toFixed(1)}% Agarose · ${sim.voltageV}V · ${timeStr}`;
        ctx.fillText(truncateTextWithEllipsis(ctx, metaText, Math.max(80, width - 135)), 16, headerY);

        ctx.font = `500 10.5px ${t.fontMono}`;
        ctx.fillStyle = t.textMuted;
        ctx.textAlign = "right";
        ctx.fillText(getDyeHeaderLabel(t.mode, p.dyePreset), width - 16, headerY);

        const ladderGutter = p.showLadderLabels ? 72 : 18;
        const gelLeft = ladderGutter;
        const gelRight = width - 18;
        const gelTop = 52;
        const gelBottom = height - 18;
        const gelW = Math.max(120, gelRight - gelLeft);
        const gelH = Math.max(120, gelBottom - gelTop);

        // Gel slab container
        ctx.save();
        traceRoundedRect(ctx, gelLeft, gelTop, gelW, gelH, 10);
        ctx.fillStyle = d.bedBg;
        ctx.fill();

        if (t.mode === "dark") {
          const uvGrad = ctx.createRadialGradient(
            gelLeft + gelW / 2,
            gelTop + gelH * 0.48,
            12,
            gelLeft + gelW / 2,
            gelTop + gelH * 0.5,
            Math.max(gelW, gelH) * 0.65
          );
          uvGrad.addColorStop(0, withAlpha(d.glow, 0.065 * p.exposure));
          uvGrad.addColorStop(0.65, "rgba(15, 23, 42, 0.03)");
          uvGrad.addColorStop(1, "rgba(0, 0, 0, 0.25)");
          ctx.fillStyle = uvGrad;
          ctx.fill();
        }

        ctx.strokeStyle = d.bedEdge;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.restore();

        if (lanes.length === 0) {
          ctx.font = `500 12px ${t.fontSans}`;
          ctx.fillStyle = t.textMuted;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("No gel lanes simulated", gelLeft + gelW / 2, gelTop + gelH / 2);
          return [];
        }

        const laneCount = lanes.length;
        const lanePadX = 16;
        const laneAreaW = Math.max(40, gelW - lanePadX * 2);
        const lanePitch = laneAreaW / laneCount;
        const wellW = Math.max(4, Math.min(54, Math.min(lanePitch * 0.62, lanePitch - 2)));
        const wellH = 9;
        const wellY = gelTop + 14;
        const runTop = wellY + wellH + 14;
        const runBottom = gelBottom - 16;
        const runH = Math.max(60, runBottom - runTop);

        // Optional tracking dye front band gliding smoothly down from wells
        if (p.showDyeFront) {
          const startFrontY = wellY + wellH + 6;
          const targetFrontY = runTop + runH * 0.94;
          const frontY = startFrontY + (targetFrontY - startFrontY) * migrationProgress;
          ctx.save();
          ctx.globalAlpha = fadeAlpha;
          const frontGrad = ctx.createLinearGradient(0, frontY - 8, 0, frontY + 8);
          frontGrad.addColorStop(0, "rgba(0,0,0,0)");
          frontGrad.addColorStop(0.5, d.dyeFront);
          frontGrad.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = frontGrad;
          ctx.fillRect(gelLeft + 6, frontY - 8, gelW - 12, 16);
          ctx.restore();
        }

        const rects: BandRect[] = [];

        lanes.forEach((lane, laneIdx) => {
          const centerX = gelLeft + lanePadX + (laneIdx + 0.5) * lanePitch;
          const wellX = centerX - wellW / 2;

          ctx.save();
          ctx.font = `${lane.kind === "ladder" ? 700 : 500} 11px ${t.fontSans}`;
          ctx.fillStyle = lane.kind === "ladder" ? t.textPrimary : t.textSecondary;
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";
          ctx.fillText(
            truncateTextWithEllipsis(ctx, lane.label, Math.max(28, lanePitch - 4)),
            centerX,
            gelTop - 8
          );

          ctx.strokeStyle =
            t.mode === "dark" ? "rgba(148, 163, 184, 0.04)" : "rgba(15, 23, 42, 0.04)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(centerX, wellY + wellH);
          ctx.lineTo(centerX, runBottom);
          ctx.stroke();

          traceRoundedRect(ctx, wellX, wellY, wellW, wellH, 2.5);
          ctx.fillStyle = d.wellFill;
          ctx.fill();
          ctx.strokeStyle = d.wellStroke;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.restore();

          const laneFragments = p.fragmentsByLane?.[lane.id];
          const startBandY = wellY + wellH + 3;

          lane.bands.forEach((band, bandIdx) => {
            const mig = Math.max(0.02, Math.min(0.98, band.relativeMigration));
            const targetBandY = runTop + mig * runH;
            const bandY = startBandY + (targetBandY - startBandY) * migrationProgress;
            const bandW = wellW * 0.96;
            const bandX = centerX - bandW / 2;

            // Stacked thin (1.8px) at well bottom, smoothly broadening as bands separate
            const baseThickness = Math.max(2.6, Math.min(5.5, 2.8 + mig * 2.2));
            const thickness =
              1.8 + (baseThickness - 1.8) * (0.25 + 0.75 * migrationProgress);
            const effIntensity =
              band.intensity * p.exposure * fadeAlpha * (0.65 + 0.35 * migrationProgress);

            drawRealisticBand(
              ctx,
              bandX,
              bandY,
              bandW,
              thickness,
              effIntensity,
              Boolean(band.isReferenceBand),
              t.mode,
              d
            );

            const matchedFragment =
              band.fragmentIndex !== undefined && laneFragments
                ? laneFragments[band.fragmentIndex]
                : laneFragments?.find((f) => Math.abs(f.length - band.sizeBp) <= 2);

            const hit: GelBandHit = {
              laneId: lane.id,
              laneLabel: lane.label,
              laneKind: lane.kind,
              bandIndex: bandIdx,
              band,
              fragment: matchedFragment,
              enzymes: lane.enzymes,
            };

            rects.push({
              x: bandX - 4,
              y: bandY - Math.max(6, baseThickness),
              w: bandW + 8,
              h: Math.max(12, baseThickness * 2),
              bandX,
              bandY,
              bandW,
              bandH: thickness,
              hit,
            });
          });
        });

        // Crisp Ladder Size Callouts on the left edge (de-collided + clamped cleanly to [gelTop + 6, gelBottom - 6], fading in over final 30% of run!)
        if (p.showLadderLabels) {
          const ladderAlpha = rawT >= 1 ? 1 : rawT < 0.7 ? 0 : (rawT - 0.7) / 0.3;
          const ladderLane = lanes.find((l) => l.kind === "ladder") ?? lanes[0];
          if (ladderLane && ladderLane.bands.length > 0 && ladderAlpha > 0.01) {
            const minLabelY = gelTop + 6;
            const maxLabelY = gelBottom - 6;
            const items = ladderLane.bands
              .map((band) => ({
                band,
                anchorY: runTop + Math.max(0.02, Math.min(0.98, band.relativeMigration)) * runH,
                y: runTop + Math.max(0.02, Math.min(0.98, band.relativeMigration)) * runH,
                label: band.label || formatBp(band.sizeBp, true),
              }))
              .sort((a, b) => a.anchorY - b.anchorY);

            const minGap = 13;
            const maxCount = Math.max(1, Math.floor((maxLabelY - minLabelY) / minGap) + 1);
            let visibleItems = items;
            if (visibleItems.length > maxCount) {
              // Keep reference bands first, then evenly spaced bands
              visibleItems = [...items]
                .sort(
                  (a, b) =>
                    Number(Boolean(b.band.isReferenceBand)) -
                      Number(Boolean(a.band.isReferenceBand)) ||
                    b.band.intensity - a.band.intensity
                )
                .slice(0, maxCount)
                .sort((a, b) => a.anchorY - b.anchorY);
            }

            for (const item of visibleItems) {
              item.y = Math.max(minLabelY, Math.min(maxLabelY, item.y));
            }
            for (let i = 1; i < visibleItems.length; i++) {
              if (visibleItems[i].y - visibleItems[i - 1].y < minGap) {
                visibleItems[i].y = visibleItems[i - 1].y + minGap;
              }
            }
            if (visibleItems.length > 0 && visibleItems[visibleItems.length - 1].y > maxLabelY) {
              visibleItems[visibleItems.length - 1].y = maxLabelY;
              for (let i = visibleItems.length - 2; i >= 0; i--) {
                if (visibleItems[i + 1].y - visibleItems[i].y < minGap) {
                  visibleItems[i].y = visibleItems[i + 1].y - minGap;
                }
              }
            }
            // Top-bound clamp so dense ladders NEVER push into the header!
            if (visibleItems.length > 0 && visibleItems[0].y < minLabelY) {
              visibleItems[0].y = minLabelY;
              for (let i = 1; i < visibleItems.length; i++) {
                if (visibleItems[i].y - visibleItems[i - 1].y < minGap) {
                  visibleItems[i].y = visibleItems[i - 1].y + minGap;
                }
              }
            }

            ctx.save();
            ctx.globalAlpha = ladderAlpha;
            for (const item of visibleItems) {
              ctx.beginPath();
              ctx.moveTo(gelLeft, item.anchorY);
              ctx.lineTo(gelLeft - 5, item.anchorY);
              ctx.lineTo(gelLeft - 9, item.y);
              ctx.strokeStyle = item.band.isReferenceBand ? t.textSecondary : t.leaderLine;
              ctx.lineWidth = item.band.isReferenceBand ? 1.2 : 0.85;
              ctx.stroke();

              ctx.font = `${item.band.isReferenceBand ? 700 : 400} 10.5px ${t.fontMono}`;
              ctx.fillStyle = item.band.isReferenceBand ? t.textPrimary : t.textMuted;
              ctx.textAlign = "right";
              ctx.textBaseline = "middle";
              ctx.fillText(item.label, gelLeft - 12, item.y);
            }
            ctx.restore();
          }
        }

        return rects;
      },
      []
    );

    const drawFrame = useCallback(
      (nowTs?: number) => {
        rafIdRef.current = null;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const { width, height } = sizeRef.current;
        if (width <= 0 || height <= 0) return;

        const dpr =
          typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 3) : 1;
        const ctx = setupRetinaCanvas(canvas, width, height, { dpr, alpha: false });
        if (!ctx) return;

        const frameNow = typeof nowTs === "number" ? nowTs : performance.now();
        const dt = computeFrameDtSec(frameNow, lastFrameTsRef.current);
        lastFrameTsRef.current = frameNow;

        let rawT = 1;
        let migrationProgress = 1;
        let fadeAlpha = 1;
        let needsAnotherFrame = false;

        if (migrationRef.current.active) {
          if (prefersReducedMotion()) {
            migrationRef.current.active = false;
          } else {
            if (migrationRef.current.startTs < 0) {
              migrationRef.current.startTs = frameNow;
            }
            const elapsed = Math.max(0, frameNow - migrationRef.current.startTs);
            rawT = Math.min(1, elapsed / migrationRef.current.durationMs);
            migrationProgress = 1 - Math.pow(1 - rawT, 3.2);
            fadeAlpha = Math.min(1, rawT / 0.14);
            if (rawT < 1) {
              needsAnotherFrame = true;
            } else {
              migrationRef.current.active = false;
              rawT = 1;
              migrationProgress = 1;
              fadeAlpha = 1;
            }
          }
        }

        const p = propsRef.current;
        const t = p.theme;
        const d = p.dye;

        let rects: BandRect[];
        if (!migrationRef.current.active && typeof document !== "undefined") {
          // Use offscreen bitmap cache for settled gels (instant blit on hover/selection!)
          const cache = gelCacheRef.current;
          const cacheValid =
            cache &&
            cache.width === width &&
            cache.height === height &&
            cache.dpr === dpr &&
            cache.simulation === p.simulation &&
            cache.fragmentsByLane === p.fragmentsByLane &&
            cache.themeMode === p.themeMode &&
            cache.fontPreset === p.theme.fontPreset &&
            cache.colorBlindSafe === p.colorBlindSafe &&
            cache.dyePreset === p.dyePreset &&
            cache.exposure === p.exposure &&
            cache.showLadderLabels === p.showLadderLabels &&
            cache.showDyeFront === p.showDyeFront;

          if (cacheValid) {
            ctx.drawImage(cache.canvas, 0, 0, width, height);
            rects = cache.rects;
          } else {
            const offscreen = cache?.canvas ?? document.createElement("canvas");
            const offCtx = setupRetinaCanvas(offscreen, width, height, { dpr, alpha: false });
            if (offCtx) {
              rects = renderGelBase(offCtx, width, height, 1, 1, 1);
              gelCacheRef.current = {
                canvas: offscreen,
                width,
                height,
                dpr,
                simulation: p.simulation,
                fragmentsByLane: p.fragmentsByLane,
                themeMode: p.themeMode,
                fontPreset: p.theme.fontPreset,
                colorBlindSafe: p.colorBlindSafe,
                dyePreset: p.dyePreset,
                exposure: p.exposure,
                showLadderLabels: p.showLadderLabels,
                showDyeFront: p.showDyeFront,
                rects,
              };
              ctx.drawImage(offscreen, 0, 0, width, height);
            } else {
              rects = renderGelBase(ctx, width, height, 1, 1, 1);
            }
          }
        } else {
          // Live animation frame (invalidate cache until settled)
          rects = renderGelBase(ctx, width, height, rawT, migrationProgress, fadeAlpha);
        }

        bandRectsRef.current = rects;

        // Spring-animated hover / selection reticles drawn over the cached gel bitmap
        const hover = hoverRef.current;
        const hoverTarget = hover ? 1 : 0;
        if (stepSpring(hoverReticleSpringRef.current, hoverTarget, 340, 26, dt)) {
          needsAnotherFrame = true;
        }
        const hoverScale = Math.max(0, Math.min(1.15, hoverReticleSpringRef.current.value));

        for (const r of rects) {
          const isSelected =
            p.selectedBand?.laneId === r.hit.laneId &&
            p.selectedBand?.bandIndex === r.hit.bandIndex;
          const isHovered =
            hover?.hit.laneId === r.hit.laneId && hover?.hit.bandIndex === r.hit.bandIndex;

          if (isSelected || (isHovered && hoverScale > 0.02)) {
            const pad = isSelected ? 4 : 4 + (1 - Math.min(1, hoverScale)) * 3;
            ctx.save();
            traceRoundedRect(
              ctx,
              r.bandX - pad,
              r.bandY - r.bandH / 2 - pad,
              r.bandW + pad * 2,
              r.bandH + pad * 2,
              4
            );
            ctx.strokeStyle = isSelected
              ? t.selectionStroke
              : withAlpha(t.selectionStroke, 0.78 * Math.min(1, hoverScale));
            ctx.lineWidth = isSelected ? 1.8 : 1.3;
            ctx.stroke();
            ctx.restore();
          }
        }

        // Rich interactive tooltip on band hover
        if (hover) {
          const { hit } = hover;
          const b = hit.band;
          const lines: string[] = [
            `Size: ${formatBp(b.sizeBp)} · ${formatConformation(b.conformation)}`,
          ];
          if (b.conformation !== "linear" || Math.abs(b.apparentSizeBp - b.sizeBp) > 5) {
            lines.push(`Apparent migration: ~${formatBp(b.apparentSizeBp)}`);
          }
          if (hit.fragment) {
            const leftE = hit.fragment.leftEnzyme ?? "end";
            const rightE = hit.fragment.rightEnzyme ?? "end";
            lines.push(`Flanking: ${leftE} – ${rightE}`);
            lines.push(
              `Coords: ${(hit.fragment.start + 1).toLocaleString()}..${hit.fragment.end.toLocaleString()}${hit.fragment.wrapsOrigin ? " (wraps origin)" : ""}`
            );
          } else if (hit.enzymes && hit.enzymes.length > 0) {
            lines.push(`Enzymes: ${hit.enzymes.join(", ")}`);
          }

          drawCanvasTooltip(
            ctx,
            t,
            width,
            height,
            hover.x,
            hover.y,
            `${hit.laneLabel} · ${b.label || formatBp(b.sizeBp, true)}`,
            lines,
            t.mode === "dark" ? d.glow : t.selectionStroke
          );
        }

        if (needsAnotherFrame) {
          rafIdRef.current = requestAnimationFrame(drawFrame);
        } else {
          lastFrameTsRef.current = 0;
        }
      },
      [renderGelBase]
    );

    const scheduleRender = useCallback(() => {
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(drawFrame);
      }
    }, [drawFrame]);

    const handleFontsReady = useCallback(() => {
      gelCacheRef.current = null;
      scheduleRender();
    }, [scheduleRender]);

    useDevicePixelRatio(scheduleRender);
    useCanvasFontReady(handleFontsReady);

    const runAnimation = useCallback(() => {
      if (prefersReducedMotion()) {
        migrationRef.current.active = false;
        scheduleRender();
        return;
      }
      migrationRef.current = {
        active: true,
        startTs: -1,
        durationMs: 950,
      };
      scheduleRender();
    }, [scheduleRender]);

    useEffect(() => {
      if (runTrigger !== undefined && runTrigger !== lastRunTriggerRef.current) {
        lastRunTriggerRef.current = runTrigger;
        runAnimation();
      }
    }, [runTrigger, runAnimation]);

    useEffect(() => {
      scheduleRender();
    }, [
      simulation,
      fragmentsByLane,
      selectedBand,
      themeMode,
      activeFontPreset,
      colorBlindSafe,
      dyePreset,
      exposure,
      showLadderLabels,
      showDyeFront,
      scheduleRender,
    ]);

    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;
      const update = () => {
        const rect = container.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          sizeRef.current = { width: rect.width, height: rect.height };
          scheduleRender();
        }
      };
      update();
      const observer = new ResizeObserver(update);
      observer.observe(container);
      return () => {
        observer.disconnect();
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
      };
    }, [scheduleRender]);

    useImperativeHandle(
      ref,
      () => ({
        runAnimation,
        exportPng: () => canvasRef.current?.toDataURL("image/png") ?? null,
      }),
      [runAnimation]
    );

    const findBandAt = useCallback((x: number, y: number): GelBandHit | null => {
      let best: { hit: GelBandHit; dist: number } | null = null;
      for (const r of bandRectsRef.current) {
        if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
          const dist = Math.abs(y - (r.y + r.h / 2));
          if (!best || dist < best.dist) {
            best = { hit: r.hit, dist };
          }
        }
      }
      return best?.hit ?? null;
    }, []);

    const handlePointerMove = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const prevHover = hoverRef.current;
        const hit = findBandAt(x, y);

        hoverRef.current = hit ? { hit, x, y } : null;
        canvas.style.cursor = hit ? "pointer" : "default";

        const key = hit ? `${hit.laneId}:${hit.bandIndex}` : null;
        if (key !== lastHoverKeyRef.current) {
          lastHoverKeyRef.current = key;
          propsRef.current.onBandHover?.(hit);
        }

        // Bail out on empty pointermove when nothing was hovered before or now!
        if (!hit && !prevHover) {
          return;
        }
        scheduleRender();
      },
      [findBandAt, scheduleRender]
    );

    const handlePointerDown = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const hit = findBandAt(x, y);
        if (hit) {
          propsRef.current.onBandClick?.(hit);
        }
      },
      [findBandAt]
    );

    // Keyboard band explorer across lanes and bands (M11)
    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLCanvasElement>) => {
        const rects = bandRectsRef.current;
        if (rects.length === 0) return;

        if (e.key === "Escape") {
          hoverRef.current = null;
          if (lastHoverKeyRef.current !== null) {
            lastHoverKeyRef.current = null;
            propsRef.current.onBandHover?.(null);
          }
          scheduleRender();
          return;
        }

        if (e.key === "Enter" || e.key === " ") {
          if (hoverRef.current?.hit) {
            e.preventDefault();
            propsRef.current.onBandClick?.(hoverRef.current.hit);
          }
          return;
        }

        if (
          e.key !== "ArrowLeft" &&
          e.key !== "ArrowRight" &&
          e.key !== "ArrowUp" &&
          e.key !== "ArrowDown"
        ) {
          return;
        }
        e.preventDefault();

        // Group rendered band rects by laneId preserving visual order
        const laneIds: string[] = [];
        const byLane = new Map<string, typeof rects>();
        for (const r of rects) {
          let list = byLane.get(r.hit.laneId);
          if (!list) {
            list = [];
            byLane.set(r.hit.laneId, list);
            laneIds.push(r.hit.laneId);
          }
          list.push(r);
        }
        if (laneIds.length === 0) return;

        const curHit = hoverRef.current?.hit;
        let laneIdx = curHit ? laneIds.indexOf(curHit.laneId) : 0;
        if (laneIdx < 0) laneIdx = 0;
        let laneList = byLane.get(laneIds[laneIdx])!;
        let bandPos = curHit
          ? laneList.findIndex((r) => r.hit.bandIndex === curHit.bandIndex)
          : -1;

        if (e.key === "ArrowRight") {
          laneIdx = (laneIdx + 1) % laneIds.length;
          laneList = byLane.get(laneIds[laneIdx])!;
          bandPos = Math.min(Math.max(0, bandPos), laneList.length - 1);
        } else if (e.key === "ArrowLeft") {
          laneIdx = (laneIdx - 1 + laneIds.length) % laneIds.length;
          laneList = byLane.get(laneIds[laneIdx])!;
          bandPos = Math.min(Math.max(0, bandPos), laneList.length - 1);
        } else if (e.key === "ArrowDown") {
          bandPos = bandPos < 0 ? 0 : (bandPos + 1) % laneList.length;
        } else if (e.key === "ArrowUp") {
          bandPos = bandPos <= 0 ? laneList.length - 1 : bandPos - 1;
        }

        const target = laneList[Math.max(0, Math.min(laneList.length - 1, bandPos))];
        if (target) {
          hoverRef.current = {
            hit: target.hit,
            x: target.x + target.w / 2,
            y: target.y + target.h / 2,
          };
          const key = `${target.hit.laneId}:${target.hit.bandIndex}`;
          if (key !== lastHoverKeyRef.current) {
            lastHoverKeyRef.current = key;
            propsRef.current.onBandHover?.(target.hit);
          }
          scheduleRender();
        }
      },
      [scheduleRender]
    );

    const handlePointerLeave = useCallback(() => {
      const hadHover = hoverRef.current !== null;
      hoverRef.current = null;
      if (lastHoverKeyRef.current !== null) {
        lastHoverKeyRef.current = null;
        propsRef.current.onBandHover?.(null);
      }
      if (hadHover) {
        scheduleRender();
      }
    }, [scheduleRender]);

    return (
      <div
        ref={containerRef}
        className={`relative h-full w-full overflow-hidden select-none ${className}`}
        style={{ backgroundColor: theme.bg }}
      >
        <canvas
          ref={canvasRef}
          role="application"
          tabIndex={0}
          className="block h-full w-full"
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerLeave={handlePointerLeave}
          onKeyDown={handleKeyDown}
          aria-label={`Virtual ${simulation.agarosePercent}% agarose gel simulation with ${simulation.lanes.length} lanes. Use arrow keys to inspect bands and Enter to select.`}
        />
      </div>
    );
  }
);
