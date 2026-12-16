/**
 * LinearMapCanvas — 120fps Retina HTML5 Canvas 2D zoomable linear construct strip.
 *
 * Features:
 * - LOD-adaptive ruler ticks & coordinates.
 * - Directional feature arrows packed into non-overlapping horizontal lanes.
 * - Restriction site ticks with horizontal de-collided labels (unique bold, methylation `*`).
 * - Primer binding arrows with 5' flap tails.
 * - Interactive selection brush (drag to create, drag edges to resize, drag body to slide),
 *   bidirectionally synced with CircularMapCanvas and SequenceCanvas.
 */

import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";
import type { Construct, CutSite, Feature, Primer } from "@crackgene/bio-core";
import {
  type CanvasThemeMode,
  FONT_MONO,
  FONT_SANS,
  drawCanvasTooltip,
  getCanvasTheme,
  getContrastTextColor,
  getFeatureColor,
  setupRetinaCanvas,
  traceRoundedRect,
  withAlpha,
} from "./theme";
import {
  type RectHitTarget,
  type SequenceSelection,
  clampBp,
  computeLinearLod,
  formatBp,
  getLinearFeatureSpans,
  hitTestRects,
  normalizeCircularRange,
  packIntervalsIntoLanes,
} from "./geometry";
import {
  type SpringValue,
  computeFrameDtSec,
  damp,
  stepSpring,
} from "./motion";

export interface LinearMapCanvasProps {
  construct: Construct;
  cutSites?: CutSite[];
  selection?: SequenceSelection | null;
  selectedFeatureId?: string | null;
  theme?: CanvasThemeMode;
  showEnzymes?: boolean;
  uniqueCuttersOnly?: boolean;
  showPrimers?: boolean;
  publicationMode?: boolean;
  className?: string;
  onSelectionChange?: (selection: SequenceSelection | null) => void;
  onFeatureClick?: (feature: Feature) => void;
  onCutSiteClick?: (site: CutSite) => void;
  onPrimerClick?: (primer: Primer) => void;
  onViewportChange?: (range: { start: number; end: number }) => void;
}

export interface LinearMapCanvasHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;
  focusRange: (start: number, end: number) => void;
}

interface LinearCamera {
  viewStart: number;
  viewEnd: number;
  targetStart: number;
  targetEnd: number;
}

type BrushDragMode =
  | "none"
  | "create"
  | "move"
  | "resize-left"
  | "resize-right"
  | "pan";

interface DragState {
  mode: BrushDragMode;
  startX: number;
  anchorBp: number;
  origSelStart: number;
  origSelEnd: number;
  origViewStart: number;
  origViewEnd: number;
  moved: boolean;
}

type LinearHover =
  | { kind: "feature"; feature: Feature; x: number; y: number }
  | { kind: "enzyme"; site: CutSite; x: number; y: number }
  | { kind: "primer"; primer: Primer; x: number; y: number };

function traceHorizontalArrow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  strand: 1 | -1 | 0
): void {
  const head = strand === 0 ? 0 : Math.min(11, Math.max(5, w * 0.35), h * 0.85);
  const r = Math.min(3, h / 2, w / 4);
  ctx.beginPath();
  if (strand === 0 || w < 8) {
    traceRoundedRect(ctx, x, y, Math.max(2, w), h, r);
    return;
  }
  if (strand === 1) {
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - head, y);
    ctx.lineTo(x + w, y + h / 2);
    ctx.lineTo(x + w - head, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  } else {
    ctx.moveTo(x + head, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + head, y + h);
    ctx.lineTo(x, y + h / 2);
    ctx.closePath();
  }
}

export const LinearMapCanvas = forwardRef<LinearMapCanvasHandle, LinearMapCanvasProps>(
  function LinearMapCanvas(
    {
      construct,
      cutSites = [],
      selection = null,
      selectedFeatureId = null,
      theme: themeMode = "dark",
      showEnzymes = true,
      uniqueCuttersOnly = false,
      showPrimers = true,
      publicationMode = false,
      className = "",
      onSelectionChange,
      onFeatureClick,
      onCutSiteClick,
      onPrimerClick,
      onViewportChange,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const sizeRef = useRef({ width: 720, height: 180 });
    const rafIdRef = useRef<number | null>(null);
    const lastFrameTsRef = useRef<number>(0);
    const hoverSpringsRef = useRef<Map<string, SpringValue>>(new Map());

    const seqLength = Math.max(1, construct.sequence.length);
    const effectiveThemeMode: CanvasThemeMode = publicationMode ? "light" : themeMode;
    const theme = useMemo(() => getCanvasTheme(effectiveThemeMode), [effectiveThemeMode]);

    const cameraRef = useRef<LinearCamera>({
      viewStart: 0,
      viewEnd: seqLength,
      targetStart: 0,
      targetEnd: seqLength,
    });

    // Reset viewport when construct changes
    useEffect(() => {
      cameraRef.current = {
        viewStart: 0,
        viewEnd: seqLength,
        targetStart: 0,
        targetEnd: seqLength,
      };
    }, [construct.id, seqLength]);

    const activeSelectionRef = useRef<SequenceSelection | null>(selection);
    const dragRef = useRef<DragState>({
      mode: "none",
      startX: 0,
      anchorBp: 0,
      origSelStart: 0,
      origSelEnd: 0,
      origViewStart: 0,
      origViewEnd: seqLength,
      moved: false,
    });

    useEffect(() => {
      if (dragRef.current.mode === "none") {
        activeSelectionRef.current = selection;
      }
    }, [selection]);

    const hoverRef = useRef<LinearHover | null>(null);
    const featureRectsRef = useRef<RectHitTarget<Feature>[]>([]);
    const enzymeRectsRef = useRef<RectHitTarget<CutSite>[]>([]);
    const primerRectsRef = useRef<RectHitTarget<Primer>[]>([]);

    // Pack linear feature spans into non-overlapping lanes
    const packedFeatures = useMemo(() => {
      const items: Array<{
        id: string;
        start: number;
        end: number;
        priority: number;
        data: Feature;
      }> = [];
      for (const feat of construct.features) {
        const spans = getLinearFeatureSpans(feat, seqLength);
        const prio =
          feat.type === "CDS" || feat.type === "resistance" || feat.type === "rep_origin"
            ? 3
            : 1;
        spans.forEach((span, idx) => {
          items.push({
            id: `${feat.id}:${idx}`,
            start: span.start,
            end: span.end,
            priority: prio,
            data: feat,
          });
        });
      }
      return packIntervalsIntoLanes(items, seqLength, {
        circular: false,
        minGapBp: Math.max(4, Math.round(seqLength * 0.002)),
        maxLanes: 6,
      });
    }, [construct.features, seqLength]);

    const packedPrimers = useMemo(() => {
      const items = construct.primers.map((p) => ({
        id: p.id,
        start: Math.min(p.start, p.end),
        end: Math.max(p.start, p.end),
        priority: 1,
        data: p,
      }));
      return packIntervalsIntoLanes(items, seqLength, {
        circular: false,
        minGapBp: 2,
        maxLanes: 3,
      });
    }, [construct.primers, seqLength]);

    const visibleCutSites = useMemo(() => {
      if (!showEnzymes) return [];
      const list =
        publicationMode || uniqueCuttersOnly
          ? cutSites.filter((s) => (s.totalCutsForEnzyme ?? 1) === 1)
          : cutSites;
      const sorted = [...list].sort((a, b) => a.topCut - b.topCut);
      if (!publicationMode || sorted.length <= 10) return sorted;
      const picked: CutSite[] = [];
      const minSpacing = seqLength / 11;
      for (const site of sorted) {
        if (picked.length === 0 || site.topCut - picked[picked.length - 1].topCut >= minSpacing) {
          picked.push(site);
          if (picked.length >= 10) break;
        }
      }
      return picked;
    }, [cutSites, showEnzymes, uniqueCuttersOnly, publicationMode, seqLength]);

    const propsRef = useRef({
      construct,
      theme,
      seqLength,
      packedFeatures,
      packedPrimers,
      visibleCutSites,
      selectedFeatureId,
      showEnzymes,
      showPrimers,
      publicationMode,
      onSelectionChange,
      onFeatureClick,
      onCutSiteClick,
      onPrimerClick,
      onViewportChange,
    });

    propsRef.current = {
      construct,
      theme,
      seqLength,
      packedFeatures,
      packedPrimers,
      visibleCutSites,
      selectedFeatureId,
      showEnzymes,
      showPrimers,
      publicationMode,
      onSelectionChange,
      onFeatureClick,
      onCutSiteClick,
      onPrimerClick,
      onViewportChange,
    };

    const padLeft = 18;
    const padRight = 18;

    const bpToX = useCallback((bp: number, width: number, cam: LinearCamera): number => {
      const usableW = Math.max(1, width - padLeft - padRight);
      const span = Math.max(1, cam.viewEnd - cam.viewStart);
      return padLeft + ((bp - cam.viewStart) / span) * usableW;
    }, []);

    const xToBp = useCallback((x: number, width: number, cam: LinearCamera): number => {
      const usableW = Math.max(1, width - padLeft - padRight);
      const span = Math.max(1, cam.viewEnd - cam.viewStart);
      const raw = cam.viewStart + ((x - padLeft) / usableW) * span;
      return clampBp(raw, propsRef.current.seqLength);
    }, []);

    const drawFrame = useCallback((nowTs?: number) => {
      rafIdRef.current = null;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const { width, height } = sizeRef.current;
      if (width <= 0 || height <= 0) return;

      const ctx = setupRetinaCanvas(canvas, width, height);
      if (!ctx) return;

      const frameNow = typeof nowTs === "number" ? nowTs : performance.now();
      const dt = computeFrameDtSec(frameNow, lastFrameTsRef.current);
      lastFrameTsRef.current = frameNow;

      const cam = cameraRef.current;
      let needsAnotherFrame = false;

      if (
        Math.abs(cam.targetStart - cam.viewStart) > 0.25 ||
        Math.abs(cam.targetEnd - cam.viewEnd) > 0.25
      ) {
        cam.viewStart = damp(cam.viewStart, cam.targetStart, 15, dt);
        cam.viewEnd = damp(cam.viewEnd, cam.targetEnd, 15, dt);
        if (
          Math.abs(cam.targetStart - cam.viewStart) > 0.25 ||
          Math.abs(cam.targetEnd - cam.viewEnd) > 0.25
        ) {
          needsAnotherFrame = true;
        } else {
          cam.viewStart = cam.targetStart;
          cam.viewEnd = cam.targetEnd;
        }
      } else {
        cam.viewStart = cam.targetStart;
        cam.viewEnd = cam.targetEnd;
      }

      const p = propsRef.current;
      const t = p.theme;
      const len = p.seqLength;
      const pub = p.publicationMode;
      const visibleSpan = Math.max(1, cam.viewEnd - cam.viewStart);
      const usableW = Math.max(1, width - padLeft - padRight);
      const lod = computeLinearLod(visibleSpan, usableW);
      const hover = hoverRef.current;

      ctx.fillStyle = t.bg;
      ctx.fillRect(0, 0, width, height);

      const featureRects: RectHitTarget<Feature>[] = [];
      const enzymeRects: RectHitTarget<CutSite>[] = [];
      const primerRects: RectHitTarget<Primer>[] = [];

      const enzymeBandY = p.showEnzymes && p.visibleCutSites.length > 0 ? 24 : 8;
      const rulerY = enzymeBandY + 14;
      const backboneY = rulerY + 14;

      // 1. Selection Brush Overlay (supports split origin-wrapping ranges on linear strip; hidden in publication mode)
      const sel = activeSelectionRef.current;
      if (!pub && sel) {
        const norm = normalizeCircularRange(
          sel.start,
          sel.end,
          len,
          p.construct.topology === "circular",
          sel.wrapsOrigin
        );
        if (norm.length > 0) {
          const ranges: Array<[number, number]> = norm.wrapsOrigin
            ? [
                [norm.start, len],
                [0, norm.end],
              ]
            : [[norm.start, norm.end]];

          ctx.save();
          for (const [s, e] of ranges) {
            const x1 = Math.max(padLeft, bpToX(s, width, cam));
            const x2 = Math.min(width - padRight, bpToX(e, width, cam));
            if (x2 <= x1) continue;

            ctx.fillStyle = t.selectionFill;
            ctx.fillRect(x1, rulerY - 2, x2 - x1, height - rulerY - 8);

            // Top active accent bar
            ctx.fillStyle = t.selectionStroke;
            ctx.fillRect(x1, rulerY - 2, x2 - x1, 2.5);

            // Draggable left/right handles
            ctx.strokeStyle = t.selectionStroke;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(x1, rulerY - 2);
            ctx.lineTo(x1, height - 10);
            ctx.moveTo(x2, rulerY - 2);
            ctx.lineTo(x2, height - 10);
            ctx.stroke();

            // Pill grip handles
            for (const hx of [x1, x2]) {
              traceRoundedRect(ctx, hx - 3, backboneY - 9, 6, 18, 3);
              ctx.fillStyle = t.selectionHandle;
              ctx.fill();
            }
          }
          ctx.restore();
        }
      }

      // 2. Restriction Enzyme Site Ticks & De-Collided Top Labels
      if (p.showEnzymes && p.visibleCutSites.length > 0) {
        ctx.save();
        let lastLabelRightX = -Infinity;
        let drawnLabels = 0;

        // Prioritize unique cutters first for label slots, then draw ticks for all visible
        for (const site of p.visibleCutSites) {
          if (site.topCut < cam.viewStart || site.topCut > cam.viewEnd) continue;
          const x = bpToX(site.topCut, width, cam);
          const isUnique = (site.totalCutsForEnzyme ?? 1) === 1;
          const isBlocked = site.methylationBlocked;
          const isHovered =
            hover?.kind === "enzyme" &&
            hover.site.enzymeName === site.enzymeName &&
            hover.site.topCut === site.topCut;

          ctx.beginPath();
          ctx.moveTo(x, enzymeBandY + 2);
          ctx.lineTo(x, backboneY + 3);
          ctx.strokeStyle = isBlocked
            ? t.enzymeBlocked
            : isHovered
              ? t.selectionStroke
              : isUnique
                ? withAlpha(t.enzymeUnique, 0.55)
                : withAlpha(t.enzymeMulti, 0.32);
          ctx.lineWidth = isHovered ? 1.8 : isUnique ? 1.15 : 0.75;
          if (isBlocked) ctx.setLineDash([2, 2]);
          ctx.stroke();
          ctx.setLineDash([]);

          const text = isBlocked ? `${site.enzymeName}*` : site.enzymeName;
          ctx.font = `${isUnique ? 600 : 400} 10px ${FONT_MONO}`;
          const tw = ctx.measureText(text).width;
          const lx = x - tw / 2;

          if (
            (isUnique || drawnLabels < lod.maxEnzymeLabels) &&
            lx > lastLabelRightX + 6 &&
            lx >= padLeft &&
            lx + tw <= width - padRight
          ) {
            ctx.fillStyle = isBlocked
              ? t.enzymeBlocked
              : isHovered
                ? t.selectionStroke
                : isUnique
                  ? t.enzymeUnique
                  : t.enzymeMulti;
            ctx.textAlign = "left";
            ctx.textBaseline = "bottom";
            ctx.fillText(text, lx, enzymeBandY);
            lastLabelRightX = lx + tw;
            drawnLabels++;

            enzymeRects.push({
              id: `${site.enzymeName}@${site.topCut}`,
              x: lx - 2,
              y: enzymeBandY - 12,
              width: tw + 4,
              height: 15,
              data: site,
            });
          } else {
            enzymeRects.push({
              id: `${site.enzymeName}@${site.topCut}`,
              x: x - 3,
              y: enzymeBandY,
              width: 6,
              height: backboneY - enzymeBandY + 4,
              data: site,
            });
          }
        }
        ctx.restore();
      }

      // 3. Coordinate Ruler + Backbone Line
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(padLeft, backboneY);
      ctx.lineTo(width - padRight, backboneY);
      ctx.strokeStyle = t.ringBackbone;
      ctx.lineWidth = pub ? 2.2 : 2;
      ctx.stroke();

      const firstMinor = Math.ceil(cam.viewStart / lod.minorTickStep) * lod.minorTickStep;
      ctx.strokeStyle = t.ringTick;
      ctx.lineWidth = 1;
      for (let bp = firstMinor; bp <= cam.viewEnd; bp += lod.minorTickStep) {
        if (bp % lod.majorTickStep === 0) continue;
        const x = bpToX(bp, width, cam);
        ctx.beginPath();
        ctx.moveTo(x, backboneY - 4);
        ctx.lineTo(x, backboneY);
        ctx.stroke();
      }

      const firstMajor = Math.ceil(cam.viewStart / lod.majorTickStep) * lod.majorTickStep;
      ctx.font = `500 9.5px ${FONT_MONO}`;
      ctx.fillStyle = t.textMuted;
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      for (let bp = firstMajor; bp <= cam.viewEnd; bp += lod.majorTickStep) {
        const x = bpToX(bp, width, cam);
        ctx.beginPath();
        ctx.moveTo(x, backboneY - 7);
        ctx.lineTo(x, backboneY + 1);
        ctx.strokeStyle = t.ringTickMajor;
        ctx.lineWidth = 1.25;
        ctx.stroke();
        const label = bp === 0 ? "1" : bp >= 10000 ? `${(bp / 1000).toFixed(1)}k` : `${bp}`;
        ctx.fillText(label, x, backboneY - 8);
      }
      ctx.restore();

      // 4. Packed Feature Lanes
      const lanesTop = backboneY + 10;
      const laneCount = Math.max(1, p.packedFeatures.laneCount);
      const primerReserve = p.showPrimers && p.packedPrimers.items.length > 0 ? 28 : 10;
      const availFeatureH = Math.max(24, height - lanesTop - primerReserve);
      const lanePitch = Math.min(24, Math.max(14, availFeatureH / laneCount));
      const barH = Math.max(10, lanePitch - 5);

      const hoverSprings = hoverSpringsRef.current;
      const seenFeatIds = new Set<string>();

      for (const item of p.packedFeatures.items) {
        if (item.end < cam.viewStart || item.start > cam.viewEnd) continue;
        const feat = item.data;
        seenFeatIds.add(feat.id);
        const x1 = Math.max(padLeft, bpToX(item.start, width, cam));
        const x2 = Math.min(width - padRight, bpToX(item.end, width, cam));
        const w = Math.max(3, x2 - x1);
        const baseY = lanesTop + item.lane * lanePitch;
        const color = getFeatureColor(feat, t);
        const isHovered = !pub && hover?.kind === "feature" && hover.feature.id === feat.id;
        const isSelected = !pub && p.selectedFeatureId === feat.id;

        let sp = hoverSprings.get(feat.id);
        if (isHovered && !sp) {
          sp = { value: 0, velocity: 0 };
          hoverSprings.set(feat.id, sp);
        }
        let hoverVal = 0;
        if (sp) {
          const target = isHovered ? 1 : 0;
          const moving = stepSpring(sp, target, 320, 26, dt);
          if (moving) needsAnotherFrame = true;
          hoverVal = Math.max(0, Math.min(1.2, sp.value));
          if (!moving && target === 0) hoverSprings.delete(feat.id);
        }
        const y = baseY - hoverVal * 1.6;

        ctx.save();
        traceHorizontalArrow(ctx, x1, y, w, barH, feat.strand);
        const glowBlur = isSelected ? 10 : 10 * hoverVal;
        if (glowBlur > 0.2) {
          ctx.shadowColor = withAlpha(color, 0.55);
          ctx.shadowBlur = glowBlur;
        }
        const baseAlpha = pub ? 0.92 : t.mode === "dark" ? 0.85 : 0.88;
        ctx.fillStyle = withAlpha(
          color,
          isSelected ? 0.97 : baseAlpha + (0.97 - baseAlpha) * Math.min(1, hoverVal)
        );
        ctx.fill();
        ctx.shadowColor = "transparent";
        ctx.shadowBlur = 0;

        ctx.strokeStyle = isSelected
          ? t.mode === "dark"
            ? "#FFFFFF"
            : "#0F172A"
          : hoverVal > 0.15
            ? t.hoverGlow
            : withAlpha(color, 1);
        ctx.lineWidth = isSelected ? 1.8 : 0.85 + 0.55 * Math.min(1, hoverVal);
        ctx.stroke();

        // Inline feature name when wide enough
        if (lod.showInlineFeatureText && w >= 34) {
          const text = feat.label || feat.name;
          ctx.font = `600 10px ${FONT_SANS}`;
          ctx.fillStyle = getContrastTextColor(color);
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(text, x1 + w / 2, y + barH / 2 + 0.5, w - 12);
        }
        ctx.restore();

        featureRects.push({
          id: feat.id,
          x: x1,
          y: baseY,
          width: w,
          height: barH,
          data: feat,
        });
      }

      for (const id of hoverSprings.keys()) {
        if (!seenFeatIds.has(id)) hoverSprings.delete(id);
      }

      // 5. Primer Arrows with 5' Flap Tails
      if (!pub && p.showPrimers && p.packedPrimers.items.length > 0) {
        const primerBaseY = lanesTop + laneCount * lanePitch + 6;
        for (const item of p.packedPrimers.items) {
          if (item.end < cam.viewStart || item.start > cam.viewEnd) continue;
          const pr = item.data;
          const x1 = Math.max(padLeft, bpToX(item.start, width, cam));
          const x2 = Math.min(width - padRight, bpToX(item.end, width, cam));
          const w = Math.max(8, x2 - x1);
          const y = primerBaseY + item.lane * 11;
          const color = pr.color || t.primerDefault;
          const isHovered = hover?.kind === "primer" && hover.primer.id === pr.id;

          ctx.save();
          ctx.strokeStyle = color;
          ctx.fillStyle = color;
          ctx.lineWidth = isHovered ? 2.6 : 1.8;

          ctx.beginPath();
          ctx.moveTo(x1, y);
          ctx.lineTo(x1 + w, y);
          ctx.stroke();

          // Arrowhead
          const tipX = pr.strand === 1 ? x1 + w : x1;
          const dir = pr.strand === 1 ? -1 : 1;
          ctx.beginPath();
          ctx.moveTo(tipX, y);
          ctx.lineTo(tipX + dir * 6, y - 3.5);
          ctx.lineTo(tipX + dir * 6, y + 3.5);
          ctx.closePath();
          ctx.fill();

          // 5' flap tail
          if (pr.tailLength && pr.tailLength > 0) {
            const fiveX = pr.strand === 1 ? x1 : x1 + w;
            ctx.beginPath();
            ctx.moveTo(fiveX, y);
            ctx.lineTo(fiveX + dir * 7, y + 6);
            ctx.strokeStyle = t.primerFlap;
            ctx.lineWidth = 1.4;
            ctx.setLineDash([2, 2]);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          ctx.restore();

          primerRects.push({
            id: pr.id,
            x: x1 - 2,
            y: y - 5,
            width: w + 4,
            height: 11,
            data: pr,
          });
        }
      }

      featureRectsRef.current = featureRects;
      enzymeRectsRef.current = enzymeRects;
      primerRectsRef.current = primerRects;

      // 6. Hover Tooltip
      if (hover && dragRef.current.mode === "none") {
        if (hover.kind === "feature") {
          const f = hover.feature;
          const spans = getLinearFeatureSpans(f, len);
          const totalLen = spans.reduce((acc, s) => acc + (s.end - s.start), 0);
          const first = spans[0];
          drawCanvasTooltip(
            ctx,
            t,
            width,
            height,
            hover.x,
            hover.y,
            f.name,
            [
              `${f.type} · ${f.strand === 1 ? "+" : f.strand === -1 ? "−" : "·"}`,
              first ? `${first.start + 1}..${first.end} (${formatBp(totalLen)})` : formatBp(totalLen),
            ],
            getFeatureColor(f, t)
          );
        } else if (hover.kind === "enzyme") {
          const s = hover.site;
          const lines = [`${s.recognitionSeq} · cut ${s.topCut + 1}`];
          if (s.methylationBlocked) {
            lines.push(`⚠ Blocked (${s.methylationWarnings.join(", ").toUpperCase()})`);
          }
          drawCanvasTooltip(
            ctx,
            t,
            width,
            height,
            hover.x,
            hover.y,
            s.methylationBlocked ? `${s.enzymeName}*` : s.enzymeName,
            lines,
            s.methylationBlocked ? t.enzymeBlocked : t.selectionStroke
          );
        } else if (hover.kind === "primer") {
          const pr = hover.primer;
          drawCanvasTooltip(
            ctx,
            t,
            width,
            height,
            hover.x,
            hover.y,
            pr.name,
            [
              `${pr.strand === 1 ? "Fwd (+)" : "Rev (−)"} · ${pr.start + 1}..${pr.end}`,
              pr.tm ? `Tm ${pr.tm.toFixed(1)}°C` : `${pr.sequence.length} nt`,
            ],
            pr.color || t.primerDefault
          );
        }
      }

      if (needsAnotherFrame) {
        rafIdRef.current = requestAnimationFrame(drawFrame);
      } else {
        lastFrameTsRef.current = 0;
      }
    }, [bpToX]);

    const scheduleRender = useCallback(() => {
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(drawFrame);
      }
    }, [drawFrame]);

    useEffect(() => {
      scheduleRender();
    }, [
      construct,
      cutSites,
      selection,
      selectedFeatureId,
      themeMode,
      showEnzymes,
      uniqueCuttersOnly,
      showPrimers,
      publicationMode,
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

    const applyZoom = useCallback(
      (factor: number, anchorBp?: number) => {
        const cam = cameraRef.current;
        const len = propsRef.current.seqLength;
        const curSpan = Math.max(20, cam.targetEnd - cam.targetStart);
        const nextSpan = Math.max(Math.min(40, len), Math.min(len, curSpan / factor));
        const anchor = anchorBp ?? (cam.targetStart + cam.targetEnd) / 2;
        const ratio = (anchor - cam.targetStart) / curSpan;
        let nextStart = anchor - ratio * nextSpan;
        let nextEnd = nextStart + nextSpan;

        if (nextStart < 0) {
          nextEnd -= nextStart;
          nextStart = 0;
        }
        if (nextEnd > len) {
          nextStart -= nextEnd - len;
          nextEnd = len;
        }
        cam.targetStart = Math.max(0, nextStart);
        cam.targetEnd = Math.min(len, nextEnd);
        propsRef.current.onViewportChange?.({
          start: Math.round(cam.targetStart),
          end: Math.round(cam.targetEnd),
        });
        scheduleRender();
      },
      [scheduleRender]
    );

    const resetView = useCallback(() => {
      const len = propsRef.current.seqLength;
      cameraRef.current.targetStart = 0;
      cameraRef.current.targetEnd = len;
      propsRef.current.onViewportChange?.({ start: 0, end: len });
      scheduleRender();
    }, [scheduleRender]);

    useImperativeHandle(
      ref,
      () => ({
        zoomIn: () => applyZoom(1.4),
        zoomOut: () => applyZoom(1 / 1.4),
        resetView,
        focusRange: (start: number, end: number) => {
          const len = propsRef.current.seqLength;
          const pad = Math.max(20, Math.round((end - start) * 0.12));
          cameraRef.current.targetStart = Math.max(0, start - pad);
          cameraRef.current.targetEnd = Math.min(len, end + pad);
          scheduleRender();
        },
      }),
      [applyZoom, resetView, scheduleRender]
    );

    // Wheel zoom & horizontal pan
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const cam = cameraRef.current;
        const len = propsRef.current.seqLength;

        if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
          const anchor = xToBp(mx, sizeRef.current.width, cam);
          const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.009 : 0.0028));
          applyZoom(factor, anchor);
        } else {
          const span = cam.targetEnd - cam.targetStart;
          const deltaBp = (e.deltaX / Math.max(1, sizeRef.current.width - padLeft - padRight)) * span;
          let nextStart = cam.targetStart + deltaBp;
          let nextEnd = cam.targetEnd + deltaBp;
          if (nextStart < 0) {
            nextEnd -= nextStart;
            nextStart = 0;
          }
          if (nextEnd > len) {
            nextStart -= nextEnd - len;
            nextEnd = len;
          }
          cam.targetStart = Math.max(0, nextStart);
          cam.targetEnd = Math.min(len, nextEnd);
          scheduleRender();
        }
      };
      canvas.addEventListener("wheel", onWheel, { passive: false });
      return () => canvas.removeEventListener("wheel", onWheel);
    }, [applyZoom, scheduleRender, xToBp]);

    const handlePointerDown = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const cam = cameraRef.current;
        const width = sizeRef.current.width;
        const bp = xToBp(x, width, cam);
        canvas.setPointerCapture(e.pointerId);

        if (e.shiftKey || e.button === 1) {
          dragRef.current = {
            mode: "pan",
            startX: x,
            anchorBp: bp,
            origSelStart: 0,
            origSelEnd: 0,
            origViewStart: cam.targetStart,
            origViewEnd: cam.targetEnd,
            moved: false,
          };
          return;
        }

        // Check existing selection brush handles / body
        const sel = activeSelectionRef.current;
        if (sel && !sel.wrapsOrigin) {
          const leftX = bpToX(sel.start, width, cam);
          const rightX = bpToX(sel.end, width, cam);
          if (Math.abs(x - leftX) <= 8) {
            dragRef.current = {
              mode: "resize-left",
              startX: x,
              anchorBp: bp,
              origSelStart: sel.start,
              origSelEnd: sel.end,
              origViewStart: cam.targetStart,
              origViewEnd: cam.targetEnd,
              moved: false,
            };
            return;
          }
          if (Math.abs(x - rightX) <= 8) {
            dragRef.current = {
              mode: "resize-right",
              startX: x,
              anchorBp: bp,
              origSelStart: sel.start,
              origSelEnd: sel.end,
              origViewStart: cam.targetStart,
              origViewEnd: cam.targetEnd,
              moved: false,
            };
            return;
          }
          if (x > leftX + 8 && x < rightX - 8) {
            dragRef.current = {
              mode: "move",
              startX: x,
              anchorBp: bp,
              origSelStart: sel.start,
              origSelEnd: sel.end,
              origViewStart: cam.targetStart,
              origViewEnd: cam.targetEnd,
              moved: false,
            };
            return;
          }
        }

        dragRef.current = {
          mode: "create",
          startX: x,
          anchorBp: bp,
          origSelStart: bp,
          origSelEnd: bp,
          origViewStart: cam.targetStart,
          origViewEnd: cam.targetEnd,
          moved: false,
        };
      },
      [bpToX, xToBp]
    );

    const handlePointerMove = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const width = sizeRef.current.width;
        const cam = cameraRef.current;
        const len = propsRef.current.seqLength;
        const drag = dragRef.current;

        if (drag.mode !== "none") {
          if (Math.abs(x - drag.startX) > 3) drag.moved = true;
          if (!drag.moved) return;

          if (drag.mode === "pan") {
            const span = drag.origViewEnd - drag.origViewStart;
            const deltaBp = ((drag.startX - x) / Math.max(1, width - padLeft - padRight)) * span;
            const clampedStart = Math.max(0, Math.min(len - span, drag.origViewStart + deltaBp));
            cam.targetStart = clampedStart;
            cam.targetEnd = clampedStart + span;
            canvas.style.cursor = "grabbing";
            scheduleRender();
            return;
          }

          const curBp = xToBp(x, width, cam);
          let nextSel: SequenceSelection | null = null;

          if (drag.mode === "create") {
            const s = Math.min(drag.anchorBp, curBp);
            const en = Math.max(drag.anchorBp, curBp);
            nextSel = { start: s, end: Math.max(s + 1, en), wrapsOrigin: false };
          } else if (drag.mode === "resize-left") {
            const s = Math.min(curBp, drag.origSelEnd - 1);
            nextSel = { start: clampBp(s, len), end: drag.origSelEnd, wrapsOrigin: false };
          } else if (drag.mode === "resize-right") {
            const en = Math.max(curBp, drag.origSelStart + 1);
            nextSel = { start: drag.origSelStart, end: clampBp(en, len), wrapsOrigin: false };
          } else if (drag.mode === "move") {
            const delta = curBp - drag.anchorBp;
            const selLen = drag.origSelEnd - drag.origSelStart;
            const s = Math.max(0, Math.min(len - selLen, drag.origSelStart + delta));
            nextSel = { start: s, end: s + selLen, wrapsOrigin: false };
          }

          if (nextSel) {
            activeSelectionRef.current = nextSel;
            propsRef.current.onSelectionChange?.(nextSel);
            scheduleRender();
          }
          return;
        }

        // Idle hover
        const enz = hitTestRects(x, y, enzymeRectsRef.current, 2);
        if (enz) {
          hoverRef.current = { kind: "enzyme", site: enz.data, x, y };
          canvas.style.cursor = "pointer";
          scheduleRender();
          return;
        }
        const feat = hitTestRects(x, y, featureRectsRef.current, 1);
        if (feat) {
          hoverRef.current = { kind: "feature", feature: feat.data, x, y };
          canvas.style.cursor = "pointer";
          scheduleRender();
          return;
        }
        const pr = hitTestRects(x, y, primerRectsRef.current, 2);
        if (pr) {
          hoverRef.current = { kind: "primer", primer: pr.data, x, y };
          canvas.style.cursor = "pointer";
          scheduleRender();
          return;
        }

        hoverRef.current = null;
        // Cursor hints for brush handles
        const sel = activeSelectionRef.current;
        if (sel && !sel.wrapsOrigin) {
          const lx = bpToX(sel.start, width, cam);
          const rx = bpToX(sel.end, width, cam);
          if (Math.abs(x - lx) <= 8 || Math.abs(x - rx) <= 8) {
            canvas.style.cursor = "ew-resize";
          } else if (x > lx + 8 && x < rx - 8) {
            canvas.style.cursor = "grab";
          } else {
            canvas.style.cursor = "crosshair";
          }
        } else {
          canvas.style.cursor = "crosshair";
        }
        scheduleRender();
      },
      [bpToX, scheduleRender, xToBp]
    );

    const handlePointerUp = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const drag = dragRef.current;

        if (!drag.moved) {
          const enz = hitTestRects(x, y, enzymeRectsRef.current, 2);
          const feat = hitTestRects(x, y, featureRectsRef.current, 1);
          const pr = hitTestRects(x, y, primerRectsRef.current, 2);

          if (enz) {
            propsRef.current.onCutSiteClick?.(enz.data);
          } else if (feat) {
            propsRef.current.onFeatureClick?.(feat.data);
            const spans = getLinearFeatureSpans(feat.data, propsRef.current.seqLength);
            if (spans.length > 0) {
              const sel: SequenceSelection = {
                start: spans[0].start,
                end: spans[spans.length - 1].end,
                wrapsOrigin: false,
              };
              activeSelectionRef.current = sel;
              propsRef.current.onSelectionChange?.(sel);
            }
          } else if (pr) {
            propsRef.current.onPrimerClick?.(pr.data);
          } else if (activeSelectionRef.current) {
            activeSelectionRef.current = null;
            propsRef.current.onSelectionChange?.(null);
          }
        }

        drag.mode = "none";
        drag.moved = false;
        if (canvas.hasPointerCapture(e.pointerId)) {
          canvas.releasePointerCapture(e.pointerId);
        }
        scheduleRender();
      },
      [scheduleRender]
    );

    const handlePointerLeave = useCallback(() => {
      if (dragRef.current.mode === "none") {
        hoverRef.current = null;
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
          className="block h-full w-full touch-none"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerLeave}
          onDoubleClick={resetView}
          aria-label={`Linear map overview of ${construct.name}`}
        />
      </div>
    );
  }
);
