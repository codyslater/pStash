/**
 * AgaroseGelCanvas — Realistic Retina HTML5 Canvas 2D virtual agarose gel simulator.
 *
 * - Dark Mode: Authentic UV transilluminator / SYBR Safe / Ethidium / Cyan-Amber glowing
 *   fluorescent bands with multi-pass Gaussian bloom proportional to fragment mass intensity,
 *   recessed sample well slots, lane headers, and de-collided ladder size callouts.
 * - Light Mode: Crisp inverted monochrome publication-figure gel (ink bands on pure white)
 *   ready for lab notebooks & manuscripts.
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
} from "@crackgene/bio-core";
import {
  type CanvasThemeMode,
  FONT_MONO,
  FONT_SANS,
  drawCanvasTooltip,
  getCanvasTheme,
  setupRetinaCanvas,
  traceRoundedRect,
  withAlpha,
} from "./theme";
import { formatBp } from "./geometry";
import { prefersReducedMotion } from "./motion";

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
  hit: GelBandHit;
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
      glow: "rgba(15, 23, 42, 0.45)",
      halo: "rgba(15, 23, 42, 0.16)",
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

function formatConformation(c: DnaConformation): string {
  if (c === "supercoiled") return "Supercoiled";
  if (c === "nicked_circular") return "Nicked circular";
  return "Linear";
}

/**
 * Draws a physically-inspired slightly meniscus-curved agarose DNA band.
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
    // Pass 1: Wide fluorescent outer UV halo
    traceBandShape(3, 2.2);
    ctx.shadowColor = dye.halo;
    ctx.shadowBlur = 10 + clampedInt * 14;
    ctx.fillStyle = withAlpha(dye.glow, Math.min(0.42, 0.18 * clampedInt));
    ctx.fill();

    // Pass 2: Bright mid glow
    traceBandShape(1, 0.8);
    ctx.shadowColor = dye.glow;
    ctx.shadowBlur = 5 + clampedInt * 8;
    ctx.fillStyle = withAlpha(dye.glow, Math.min(0.92, 0.55 + clampedInt * 0.32));
    ctx.fill();

    // Pass 3: Luminous saturated core
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    const grad = ctx.createLinearGradient(x, y, x + w, y);
    const coreAlpha = Math.min(1, 0.45 + clampedInt * 0.48);
    grad.addColorStop(0, withAlpha(dye.glow, coreAlpha * 0.72));
    grad.addColorStop(0.18, withAlpha(dye.core, coreAlpha));
    grad.addColorStop(0.82, withAlpha(dye.core, coreAlpha));
    grad.addColorStop(1, withAlpha(dye.glow, coreAlpha * 0.72));
    traceBandShape(0, 0);
    ctx.fillStyle = grad;
    ctx.fill();
  } else {
    // Light Mode: Inverted monochrome publication gel (soft feathered charcoal on pure white)
    traceBandShape(1.5, 1.2);
    ctx.shadowColor = dye.glow;
    ctx.shadowBlur = 3 + clampedInt * 3;
    ctx.fillStyle = withAlpha("#0F172A", Math.min(0.32, 0.14 * clampedInt));
    ctx.fill();

    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    const inkAlpha = Math.min(0.96, 0.26 + clampedInt * 0.62);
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

    const bandRectsRef = useRef<BandRect[]>([]);
    const hoverRef = useRef<{ hit: GelBandHit; x: number; y: number } | null>(null);
    const lastHoverKeyRef = useRef<string | null>(null);
    const migrationRef = useRef<{ active: boolean; startTs: number; durationMs: number }>({
      active: false,
      startTs: 0,
      durationMs: 850,
    });
    const lastRunTriggerRef = useRef<number | undefined>(runTrigger);

    const theme = useMemo(() => getCanvasTheme(themeMode), [themeMode]);
    const dye = useMemo(() => getDyePalette(themeMode, dyePreset), [themeMode, dyePreset]);

    const propsRef = useRef({
      simulation,
      fragmentsByLane,
      selectedBand,
      theme,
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
      dye,
      exposure,
      showLadderLabels,
      showDyeFront,
      onBandClick,
      onBandHover,
    };

    const drawFrame = useCallback((nowTs?: number) => {
      rafIdRef.current = null;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const { width, height } = sizeRef.current;
      if (width <= 0 || height <= 0) return;

      const ctx = setupRetinaCanvas(canvas, width, height);
      if (!ctx) return;

      const frameNow = typeof nowTs === "number" ? nowTs : performance.now();
      let migrationProgress = 1;
      let fadeAlpha = 1;
      let needsAnotherFrame = false;

      if (migrationRef.current.active) {
        if (prefersReducedMotion()) {
          migrationRef.current.active = false;
        } else {
          const elapsed = Math.max(0, frameNow - migrationRef.current.startTs);
          const rawT = Math.min(1, elapsed / migrationRef.current.durationMs);
          // Physically-inspired logarithmic-feel electrophoretic deceleration
          migrationProgress = 1 - Math.pow(1 - rawT, 3.2);
          fadeAlpha = Math.min(1, rawT / 0.14);
          if (rawT < 1) {
            needsAnotherFrame = true;
          } else {
            migrationRef.current.active = false;
            migrationProgress = 1;
            fadeAlpha = 1;
          }
        }
      }

      const p = propsRef.current;
      const t = p.theme;
      const d = p.dye;
      const sim = p.simulation;
      const lanes = sim.lanes;

      // Clear background
      ctx.fillStyle = t.bg;
      ctx.fillRect(0, 0, width, height);

      // Header metadata bar
      const headerY = 14;
      ctx.font = `600 11px ${FONT_MONO}`;
      ctx.fillStyle = t.textSecondary;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        `${sim.agarosePercent.toFixed(1)}% Agarose · ${sim.voltageV}V · ${sim.runTimeMin} min`,
        16,
        headerY
      );

      ctx.font = `500 10px ${FONT_MONO}`;
      ctx.fillStyle = t.textMuted;
      ctx.textAlign = "right";
      ctx.fillText(
        t.mode === "dark" ? `UV · ${p.dye.glow === "#FB923C" ? "EtBr" : "SYBR Safe"}` : "Inverted Monograph",
        width - 16,
        headerY
      );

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

      // Subtle UV transilluminator central illumination in Dark Mode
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
        ctx.font = `500 12px ${FONT_SANS}`;
        ctx.fillStyle = t.textMuted;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("No gel lanes simulated", gelLeft + gelW / 2, gelTop + gelH / 2);
        return;
      }

      const laneCount = lanes.length;
      const lanePadX = 16;
      const laneAreaW = Math.max(40, gelW - lanePadX * 2);
      const lanePitch = laneAreaW / laneCount;
      const wellW = Math.max(18, Math.min(54, lanePitch * 0.62));
      const wellH = 9;
      const wellY = gelTop + 14;
      const runTop = wellY + wellH + 14;
      const runBottom = gelBottom - 16;
      const runH = Math.max(60, runBottom - runTop);

      // Optional tracking dye front band gliding smoothly down from wells
      if (p.showDyeFront) {
        const startFrontY = wellY + wellH + 8;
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
      const hover = hoverRef.current;

      // Render lanes, headers, recessed wells, and bands
      lanes.forEach((lane, laneIdx) => {
        const centerX = gelLeft + lanePadX + (laneIdx + 0.5) * lanePitch;
        const wellX = centerX - wellW / 2;

        // Lane header label above gel slab
        ctx.save();
        ctx.font = `${lane.kind === "ladder" ? 700 : 500} 11px ${FONT_SANS}`;
        ctx.fillStyle = lane.kind === "ladder" ? t.textPrimary : t.textSecondary;
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        ctx.fillText(lane.label, centerX, gelTop - 8, Math.max(28, lanePitch - 4));

        // Subtle lane vertical guide
        ctx.strokeStyle =
          t.mode === "dark" ? "rgba(148, 163, 184, 0.04)" : "rgba(15, 23, 42, 0.04)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(centerX, wellY + wellH);
        ctx.lineTo(centerX, runBottom);
        ctx.stroke();

        // Recessed sample well slot
        traceRoundedRect(ctx, wellX, wellY, wellW, wellH, 2.5);
        ctx.fillStyle = d.wellFill;
        ctx.fill();
        ctx.strokeStyle = d.wellStroke;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();

        const laneFragments = p.fragmentsByLane?.[lane.id];

        // Bands in this lane (migrate from well bottom to equilibrium Y)
        const startBandY = wellY + wellH + 4;
        lane.bands.forEach((band, bandIdx) => {
          const mig = Math.max(0.02, Math.min(0.98, band.relativeMigration));
          const targetBandY = runTop + mig * runH;
          const bandY = startBandY + (targetBandY - startBandY) * migrationProgress;
          const bandW = wellW * 0.96;
          const bandX = centerX - bandW / 2;

          // Larger fragments form slightly sharper/thinner bands; smaller fragments diffuse slightly wider
          const baseThickness = Math.max(2.6, Math.min(5.5, 2.8 + mig * 2.2));
          const effIntensity = band.intensity * p.exposure * fadeAlpha;

          drawRealisticBand(
            ctx,
            bandX,
            bandY,
            bandW,
            baseThickness,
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

          const isSelected =
            p.selectedBand?.laneId === lane.id && p.selectedBand?.bandIndex === bandIdx;
          const isHovered =
            hover?.hit.laneId === lane.id && hover?.hit.bandIndex === bandIdx;

          if (isSelected || isHovered) {
            ctx.save();
            traceRoundedRect(
              ctx,
              bandX - 4,
              bandY - baseThickness / 2 - 4,
              bandW + 8,
              baseThickness + 8,
              4
            );
            ctx.strokeStyle = isSelected ? t.selectionStroke : withAlpha(t.selectionStroke, 0.72);
            ctx.lineWidth = isSelected ? 1.8 : 1.25;
            ctx.stroke();
            ctx.restore();
          }

          rects.push({
            x: bandX - 4,
            y: bandY - Math.max(6, baseThickness),
            w: bandW + 8,
            h: Math.max(12, baseThickness * 2),
            hit,
          });
        });
      });

      // Crisp Ladder Size Callouts on the left edge (de-collided vertically!)
      if (p.showLadderLabels) {
        const ladderLane = lanes.find((l) => l.kind === "ladder") ?? lanes[0];
        if (ladderLane && ladderLane.bands.length > 0) {
          const items = ladderLane.bands
            .map((band) => ({
              band,
              anchorY: runTop + Math.max(0.02, Math.min(0.98, band.relativeMigration)) * runH,
              y: runTop + Math.max(0.02, Math.min(0.98, band.relativeMigration)) * runH,
              label: band.label || formatBp(band.sizeBp, true),
            }))
            .sort((a, b) => a.anchorY - b.anchorY);

          // Select priority bands if very dense, then de-collide vertically
          const minGap = 13;
          for (let i = 1; i < items.length; i++) {
            if (items[i].y - items[i - 1].y < minGap) {
              items[i].y = items[i - 1].y + minGap;
            }
          }
          if (items.length > 0 && items[items.length - 1].y > gelBottom - 6) {
            items[items.length - 1].y = gelBottom - 6;
            for (let i = items.length - 2; i >= 0; i--) {
              if (items[i + 1].y - items[i].y < minGap) {
                items[i].y = items[i + 1].y - minGap;
              }
            }
          }

          ctx.save();
          for (const item of items) {
            // Tick connecting gel edge to callout text
            ctx.beginPath();
            ctx.moveTo(gelLeft, item.anchorY);
            ctx.lineTo(gelLeft - 5, item.anchorY);
            ctx.lineTo(gelLeft - 9, item.y);
            ctx.strokeStyle = item.band.isReferenceBand ? t.textSecondary : t.leaderLine;
            ctx.lineWidth = item.band.isReferenceBand ? 1.2 : 0.85;
            ctx.stroke();

            ctx.font = `${item.band.isReferenceBand ? 700 : 400} 10px ${FONT_MONO}`;
            ctx.fillStyle = item.band.isReferenceBand ? t.textPrimary : t.textMuted;
            ctx.textAlign = "right";
            ctx.textBaseline = "middle";
            ctx.fillText(item.label, gelLeft - 12, item.y);
          }
          ctx.restore();
        }
      }

      bandRectsRef.current = rects;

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
      }
    }, []);

    const scheduleRender = useCallback(() => {
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(drawFrame);
      }
    }, [drawFrame]);

    const runAnimation = useCallback(() => {
      if (prefersReducedMotion()) {
        migrationRef.current.active = false;
        scheduleRender();
        return;
      }
      migrationRef.current = {
        active: true,
        startTs: performance.now(),
        durationMs: 850,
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
        const hit = findBandAt(x, y);

        hoverRef.current = hit ? { hit, x, y } : null;
        canvas.style.cursor = hit ? "pointer" : "default";

        const key = hit ? `${hit.laneId}:${hit.bandIndex}` : null;
        if (key !== lastHoverKeyRef.current) {
          lastHoverKeyRef.current = key;
          propsRef.current.onBandHover?.(hit);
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

    const handlePointerLeave = useCallback(() => {
      hoverRef.current = null;
      if (lastHoverKeyRef.current !== null) {
        lastHoverKeyRef.current = null;
        propsRef.current.onBandHover?.(null);
      }
      scheduleRender();
    }, [scheduleRender]);

    return (
      <div
        ref={containerRef}
        className={`relative h-full w-full overflow-hidden select-none ${className}`}
        style={{ backgroundColor: theme.bg }}
      >
        <canvas
          ref={canvasRef}
          className="block h-full w-full"
          onPointerMove={handlePointerMove}
          onPointerDown={handlePointerDown}
          onPointerLeave={handlePointerLeave}
          aria-label={`Virtual ${simulation.agarosePercent}% agarose gel simulation`}
        />
      </div>
    );
  }
);
