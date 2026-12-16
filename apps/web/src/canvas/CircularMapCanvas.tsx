/**
 * CircularMapCanvas — 120fps Retina HTML5 Canvas 2D polar plasmid map renderer.
 *
 * Features:
 * - Zero React re-renders during pan, zoom, drag-selection, or hover (ref-backed camera + coalesced rAF).
 * - Automatic inner/outer concentric track lane packing with directional 5'->3' curved arrow polygons.
 * - Radial de-colliding callout labels with clean elbow leaders for features & restriction sites.
 * - Unique cutters in bold; methylation-blocked sites with `*` warning indicator.
 * - Primer binding arrows with angled 5' flap tails & optional CRISPR gRNA score pins.
 * - Optional GC% radial sparkline ring & Sequencing Verification Coverage Ring (emerald + rose mismatch ticks).
 * - Origin-wrapping interactive selection arc (`onSelectionChange({ start, end, wrapsOrigin })`).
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
  Construct,
  CrisprGuide,
  CutSite,
  Feature,
  Primer,
  VerificationReport,
} from "@crackgene/bio-core";
import {
  type CanvasThemeMode,
  FONT_MONO,
  FONT_SANS,
  drawCanvasTooltip,
  getCanvasTheme,
  getFeatureColor,
  setupRetinaCanvas,
  traceRoundedRect,
  withAlpha,
} from "./theme";
import {
  type CircularArcHitTarget,
  type PackedInterval,
  type PositionedRadialLabel,
  type RadialLabelInput,
  type SequenceSelection,
  TWO_PI,
  angleToBp,
  bpToAngle,
  circularDragToSelection,
  computeCircularLod,
  computeGcContent,
  computeGcProfile,
  formatBp,
  getFeatureCircularSpan,
  hitTestCircularArcs,
  layoutRadialLabels,
  normalizeCircularRange,
  packIntervalsIntoLanes,
  polarToCartesian,
  traceCurvedArrowArc,
} from "./geometry";
import {
  type SpringValue,
  computeFrameDtSec,
  damp,
  easeOutCubic,
  prefersReducedMotion,
  stepSpring,
} from "./motion";

export interface CircularMapCanvasProps {
  construct: Construct;
  cutSites?: CutSite[];
  verification?: VerificationReport | null;
  crisprGuides?: CrisprGuide[];
  selection?: SequenceSelection | null;
  selectedFeatureId?: string | null;
  selectedCutSiteKey?: string | null;
  theme?: CanvasThemeMode;
  showEnzymes?: boolean;
  uniqueCuttersOnly?: boolean;
  showPrimers?: boolean;
  showCrispr?: boolean;
  showGcRing?: boolean;
  showVerificationRing?: boolean;
  showLabels?: boolean;
  /** Timestamp (e.g. Date.now()) triggering a 650ms luminous live-sync ripple pulse. */
  syncPulseAt?: number;
  /** Clean print-white manuscript publication mode (<=10 unique cutters, zero UI overlays). */
  publicationMode?: boolean;
  className?: string;
  onSelectionChange?: (selection: SequenceSelection | null) => void;
  onFeatureClick?: (feature: Feature) => void;
  onFeatureHover?: (feature: Feature | null) => void;
  onCutSiteClick?: (site: CutSite) => void;
  onPrimerClick?: (primer: Primer) => void;
  onCrisprClick?: (guide: CrisprGuide) => void;
}

export interface CircularMapCanvasHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;
  exportPng: () => string | null;
}

type HoverPayload =
  | { kind: "feature"; feature: Feature; x: number; y: number }
  | { kind: "enzyme"; site: CutSite; x: number; y: number }
  | { kind: "primer"; primer: Primer; x: number; y: number }
  | { kind: "crispr"; guide: CrisprGuide; x: number; y: number }
  | { kind: "ring"; bp: number; x: number; y: number };

interface LabelHitBox {
  x: number;
  y: number;
  width: number;
  height: number;
  payload:
    | { kind: "feature"; feature: Feature }
    | { kind: "enzyme"; site: CutSite };
}

interface PointHitTarget<T> {
  x: number;
  y: number;
  radius: number;
  data: T;
}

interface CameraState {
  zoom: number;
  panX: number;
  panY: number;
  targetZoom: number;
  targetPanX: number;
  targetPanY: number;
}

interface DragState {
  mode: "none" | "pan" | "select";
  startX: number;
  startY: number;
  startPanX: number;
  startPanY: number;
  anchorBp: number;
  lastAngle: number;
  cumulativeDeltaAngle: number;
  moved: boolean;
}

function getCutSiteKey(site: CutSite): string {
  return `${site.enzymeName}@${site.topCut}`;
}

export const CircularMapCanvas = forwardRef<CircularMapCanvasHandle, CircularMapCanvasProps>(
  function CircularMapCanvas(
    {
      construct,
      cutSites = [],
      verification = null,
      crisprGuides,
      selection = null,
      selectedFeatureId = null,
      selectedCutSiteKey = null,
      theme: themeMode = "dark",
      showEnzymes = true,
      uniqueCuttersOnly = false,
      showPrimers = true,
      showCrispr = true,
      showGcRing = true,
      showVerificationRing = true,
      showLabels = true,
      syncPulseAt,
      publicationMode = false,
      className = "",
      onSelectionChange,
      onFeatureClick,
      onFeatureHover,
      onCutSiteClick,
      onPrimerClick,
      onCrisprClick,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const sizeRef = useRef({ width: 640, height: 520 });

    const cameraRef = useRef<CameraState>({
      zoom: 1,
      panX: 0,
      panY: 0,
      targetZoom: 1,
      targetPanX: 0,
      targetPanY: 0,
    });

    const dragRef = useRef<DragState>({
      mode: "none",
      startX: 0,
      startY: 0,
      startPanX: 0,
      startPanY: 0,
      anchorBp: 0,
      lastAngle: 0,
      cumulativeDeltaAngle: 0,
      moved: false,
    });

    const hoverRef = useRef<HoverPayload | null>(null);
    const lastNotifiedFeatureIdRef = useRef<string | null>(null);
    const activeSelectionRef = useRef<SequenceSelection | null>(selection);
    const rafIdRef = useRef<number | null>(null);
    const lastFrameTsRef = useRef<number>(0);
    const hoverSpringsRef = useRef<Map<string, SpringValue>>(new Map());
    const selRevealRef = useRef<SpringValue>({ value: 1, velocity: 0 });
    const pulseStartRef = useRef<number | null>(null);
    const lastSyncPulsePropRef = useRef<number | undefined>(syncPulseAt);

    // Hit-test caches rebuilt on each render frame (zero React state!)
    const featureTargetsRef = useRef<CircularArcHitTarget<Feature>[]>([]);
    const primerTargetsRef = useRef<CircularArcHitTarget<Primer>[]>([]);
    const crisprTargetsRef = useRef<PointHitTarget<CrisprGuide>[]>([]);
    const labelHitBoxesRef = useRef<LabelHitBox[]>([]);
    const geomCacheRef = useRef({ cx: 320, cy: 260, baseRadius: 150 });

    // Sync incoming controlled selection prop into ref without clobbering active drag
    useEffect(() => {
      if (dragRef.current.mode !== "select") {
        const prev = activeSelectionRef.current;
        const changed =
          selection !== null &&
          (!prev ||
            prev.start !== selection.start ||
            prev.end !== selection.end ||
            Boolean(prev.wrapsOrigin) !== Boolean(selection.wrapsOrigin));
        activeSelectionRef.current = selection;
        if (changed) {
          selRevealRef.current = prefersReducedMotion()
            ? { value: 1, velocity: 0 }
            : { value: 0.15, velocity: 0 };
        }
      }
    }, [selection]);

    const seqLength = Math.max(1, construct.sequence.length);
    const activeGuides = crisprGuides ?? construct.crisprGuides ?? [];
    const effectiveThemeMode: CanvasThemeMode = publicationMode ? "light" : themeMode;
    const theme = useMemo(() => getCanvasTheme(effectiveThemeMode), [effectiveThemeMode]);

    // Precompute GC% and radial GC profile (memoized on sequence)
    const gcPercent = useMemo(
      () => computeGcContent(construct.sequence),
      [construct.sequence]
    );
    const gcProfile = useMemo(
      () => computeGcProfile(construct.sequence, 180),
      [construct.sequence]
    );

    // Precompute lane-packed features split cleanly into outer (forward/undirected) and inner (reverse)
    const packedFeatures = useMemo(() => {
      const outerInput: Array<{
        id: string;
        start: number;
        end: number;
        wrapsOrigin: boolean;
        priority: number;
        data: Feature;
      }> = [];
      const innerInput: Array<{
        id: string;
        start: number;
        end: number;
        wrapsOrigin: boolean;
        priority: number;
        data: Feature;
      }> = [];

      const gapBp = Math.max(12, Math.round(seqLength * 0.008));

      for (const f of construct.features) {
        const span = getFeatureCircularSpan(f, seqLength);
        if (span.length <= 0) continue;
        const priority =
          f.type === "CDS" || f.type === "resistance" || f.type === "rep_origin"
            ? 3
            : f.type === "promoter" || f.type === "terminator"
              ? 2
              : 1;
        const entry = {
          id: f.id,
          start: span.start,
          end: span.end,
          wrapsOrigin: span.wrapsOrigin,
          priority,
          data: f,
        };
        if (f.strand === -1) {
          innerInput.push(entry);
        } else {
          outerInput.push(entry);
        }
      }

      return {
        outer: packIntervalsIntoLanes(outerInput, seqLength, {
          circular: true,
          minGapBp: gapBp,
          maxLanes: 5,
        }),
        inner: packIntervalsIntoLanes(innerInput, seqLength, {
          circular: true,
          minGapBp: gapBp,
          maxLanes: 5,
        }),
      };
    }, [construct.features, seqLength]);

    // Precompute lane-packed primers
    const packedPrimers = useMemo(() => {
      const gapBp = Math.max(8, Math.round(seqLength * 0.004));
      return packIntervalsIntoLanes(
        construct.primers.map((p) => ({
          id: p.id,
          start: p.start,
          end: p.end,
          wrapsOrigin: p.start > p.end,
          priority: 1,
          data: p,
        })),
        seqLength,
        { circular: true, minGapBp: gapBp, maxLanes: 3 }
      );
    }, [construct.primers, seqLength]);

    // Filter cut sites (in publication mode: <=10 cleanly spaced unique cutters)
    const visibleCutSites = useMemo(() => {
      if (!showEnzymes || cutSites.length === 0) return [];
      const filtered =
        publicationMode || uniqueCuttersOnly
          ? cutSites.filter((s) => (s.totalCutsForEnzyme ?? 1) === 1)
          : cutSites;
      if (!publicationMode || filtered.length <= 10) return filtered;
      const sorted = [...filtered].sort((a, b) => a.topCut - b.topCut);
      const picked: CutSite[] = [];
      const minSpacing = seqLength / 11;
      for (const site of sorted) {
        if (picked.length === 0 || site.topCut - picked[picked.length - 1].topCut >= minSpacing) {
          picked.push(site);
          if (picked.length >= 10) break;
        }
      }
      if (picked.length < 10) {
        for (const site of sorted) {
          if (picked.length >= 10) break;
          if (!picked.includes(site)) picked.push(site);
        }
      }
      return picked;
    }, [cutSites, showEnzymes, uniqueCuttersOnly, publicationMode, seqLength]);

    // Latest props stored in ref for rAF draw loop (avoids re-binding listeners)
    const propsRef = useRef({
      construct,
      theme,
      seqLength,
      gcPercent,
      gcProfile,
      packedFeatures,
      packedPrimers,
      visibleCutSites,
      verification,
      activeGuides,
      selectedFeatureId,
      selectedCutSiteKey,
      showEnzymes,
      showPrimers,
      showCrispr,
      showGcRing,
      showVerificationRing,
      showLabels,
      publicationMode,
      onSelectionChange,
      onFeatureClick,
      onFeatureHover,
      onCutSiteClick,
      onPrimerClick,
      onCrisprClick,
    });

    propsRef.current = {
      construct,
      theme,
      seqLength,
      gcPercent,
      gcProfile,
      packedFeatures,
      packedPrimers,
      visibleCutSites,
      verification,
      activeGuides,
      selectedFeatureId,
      selectedCutSiteKey,
      showEnzymes,
      showPrimers,
      showCrispr,
      showGcRing,
      showVerificationRing,
      showLabels,
      publicationMode,
      onSelectionChange,
      onFeatureClick,
      onFeatureHover,
      onCutSiteClick,
      onPrimerClick,
      onCrisprClick,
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
      const dt = computeFrameDtSec(frameNow, lastFrameTsRef.current);
      lastFrameTsRef.current = frameNow;

      const cam = cameraRef.current;
      // Frame-rate-independent exponential camera damping (identical feel on 60Hz & 120Hz ProMotion)
      const dz = cam.targetZoom - cam.zoom;
      const dx = cam.targetPanX - cam.panX;
      const dy = cam.targetPanY - cam.panY;
      let needsAnotherFrame = false;

      if (Math.abs(dz) > 0.0008 || Math.abs(dx) > 0.15 || Math.abs(dy) > 0.15) {
        cam.zoom = damp(cam.zoom, cam.targetZoom, 14, dt);
        cam.panX = damp(cam.panX, cam.targetPanX, 14, dt);
        cam.panY = damp(cam.panY, cam.targetPanY, 14, dt);
        if (
          Math.abs(cam.targetZoom - cam.zoom) > 0.0008 ||
          Math.abs(cam.targetPanX - cam.panX) > 0.15 ||
          Math.abs(cam.targetPanY - cam.panY) > 0.15
        ) {
          needsAnotherFrame = true;
        } else {
          cam.zoom = cam.targetZoom;
          cam.panX = cam.targetPanX;
          cam.panY = cam.targetPanY;
        }
      } else {
        cam.zoom = cam.targetZoom;
        cam.panX = cam.targetPanX;
        cam.panY = cam.targetPanY;
      }

      const p = propsRef.current;
      const t = p.theme;
      const len = p.seqLength;
      const hover = hoverRef.current;
      const pub = p.publicationMode;

      // Clear background
      ctx.fillStyle = t.bg;
      ctx.fillRect(0, 0, width, height);

      // Subtle radial ambient glow in Dark Mode for depth (hidden in publication mode)
      if (!pub && t.mode === "dark") {
        const glow = ctx.createRadialGradient(
          width / 2 + cam.panX,
          height / 2 + cam.panY,
          10,
          width / 2 + cam.panX,
          height / 2 + cam.panY,
          Math.max(width, height) * 0.55
        );
        glow.addColorStop(0, "rgba(99, 102, 241, 0.06)");
        glow.addColorStop(0.55, "rgba(15, 23, 42, 0.02)");
        glow.addColorStop(1, "rgba(11, 13, 18, 0)");
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, width, height);
      }

      const minDim = Math.min(width, height);
      const radiusFactor = width < 480 ? 0.245 : 0.285;
      const baseRadius = Math.max(58, Math.min(width * radiusFactor, height * 0.285, minDim * 0.285)) * cam.zoom;
      const cx = width / 2 + cam.panX;
      const cy = height / 2 + cam.panY;
      geomCacheRef.current = { cx, cy, baseRadius };

      const lod = computeCircularLod(len, cam.zoom, baseRadius / Math.max(0.1, cam.zoom));
      const trackThickness = Math.max(8, Math.min(16, baseRadius * 0.072));
      const trackGap = Math.max(3, trackThickness * 0.32);

      // Reset hit-test caches
      const featureHits: CircularArcHitTarget<Feature>[] = [];
      const primerHits: CircularArcHitTarget<Primer>[] = [];
      const crisprHits: PointHitTarget<CrisprGuide>[] = [];
      const labelHits: LabelHitBox[] = [];

      // 1. Optional GC% radial sparkline ring (innermost concentric data ring)
      const innerLanes = Math.max(1, p.packedFeatures.inner.laneCount);
      const innerFeatureFloor =
        baseRadius - 8 - innerLanes * (trackThickness + trackGap);
      if (!pub && p.showGcRing && innerFeatureFloor > 52) {
        const gcMidR = Math.max(44, innerFeatureFloor - 14);
        const gcAmp = Math.min(10, Math.max(5, baseRadius * 0.048));

        // 50% GC baseline circle
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, gcMidR, 0, TWO_PI);
        ctx.strokeStyle = t.gcBaseline;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]);
        ctx.stroke();
        ctx.setLineDash([]);

        // Radial GC wave
        const bins = p.gcProfile.length;
        ctx.beginPath();
        for (let i = 0; i <= bins; i++) {
          const val = p.gcProfile[i % bins];
          const delta = (val - 0.5) * 2 * gcAmp;
          const a = -Math.PI / 2 + (i / bins) * TWO_PI;
          const pt = polarToCartesian(cx, cy, gcMidR + delta, a);
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.closePath();
        ctx.fillStyle = withAlpha("#06B6D4", t.mode === "dark" ? 0.12 : 0.1);
        ctx.fill();
        ctx.strokeStyle = t.gcHigh;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.restore();
      }

      // 2. Optional Sequencing Verification Coverage Ring (emerald = covered, rose = mismatch ticks)
      const outerLanes = Math.max(1, p.packedFeatures.outer.laneCount);
      const outerFeatureCeiling =
        baseRadius + 8 + outerLanes * (trackThickness + trackGap);

      let outerCursorR = outerFeatureCeiling;

      if (!pub && p.showVerificationRing && p.verification) {
        const verR = outerCursorR + 8;
        outerCursorR = verR + 7;

        ctx.save();
        // Base uncovered track
        ctx.beginPath();
        ctx.arc(cx, cy, verR, 0, TWO_PI);
        ctx.strokeStyle = t.verificationUncovered;
        ctx.lineWidth = 4;
        ctx.stroke();

        // Covered intervals in luminous emerald
        ctx.lineWidth = 4.5;
        ctx.lineCap = "butt";
        for (const interval of p.verification.coverageIntervals) {
          if (interval.depth <= 0) continue;
          const a1 = bpToAngle(interval.start, len);
          const a2 = bpToAngle(interval.end, len);
          if (a2 <= a1) continue;
          ctx.beginPath();
          ctx.arc(cx, cy, verR, a1, a2, false);
          ctx.strokeStyle = t.verificationOk;
          ctx.stroke();
        }

        // Rose mismatch ticks at every variant coordinate
        for (const variant of p.verification.variants) {
          const a = bpToAngle(variant.refPos, len);
          const innerPt = polarToCartesian(cx, cy, verR - 5.5, a);
          const outerPt = polarToCartesian(cx, cy, verR + 5.5, a);
          ctx.beginPath();
          ctx.moveTo(innerPt.x, innerPt.y);
          ctx.lineTo(outerPt.x, outerPt.y);
          ctx.strokeStyle = t.verificationErr;
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
        ctx.restore();
      }

      // 3. Interactive Selection Arc (translucent luminous wedge + smooth reveal sweep)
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
          if (stepSpring(selRevealRef.current, 1, 260, 24, dt)) {
            needsAnotherFrame = true;
          }
          const reveal = Math.max(0.05, Math.min(1, selRevealRef.current.value));
          const aStart = bpToAngle(norm.start, len);
          const sweep = (norm.length / len) * TWO_PI * reveal;
          const aEnd = aStart + sweep;
          const wedgeInner = Math.max(36, innerFeatureFloor - 4);
          const wedgeOuter = outerCursorR + 10;

          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, wedgeOuter, aStart, aEnd, false);
          ctx.arc(cx, cy, wedgeInner, aEnd, aStart, true);
          ctx.closePath();
          ctx.fillStyle = t.selectionFill;
          ctx.fill();

          // Outer glowing arc highlight
          ctx.beginPath();
          ctx.arc(cx, cy, baseRadius, aStart, aEnd, false);
          ctx.strokeStyle = t.selectionStroke;
          ctx.lineWidth = 3;
          ctx.stroke();

          // Crisp radial start/end boundary ticks + handles
          for (const boundaryAngle of [aStart, aEnd]) {
            const p0 = polarToCartesian(cx, cy, wedgeInner, boundaryAngle);
            const p1 = polarToCartesian(cx, cy, wedgeOuter, boundaryAngle);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.strokeStyle = t.selectionStroke;
            ctx.lineWidth = 1.5;
            ctx.stroke();

            const handlePt = polarToCartesian(cx, cy, baseRadius, boundaryAngle);
            ctx.beginPath();
            ctx.arc(handlePt.x, handlePt.y, 4.2, 0, TWO_PI);
            ctx.fillStyle = t.selectionHandle;
            ctx.fill();
            ctx.strokeStyle = t.bg;
            ctx.lineWidth = 1.5;
            ctx.stroke();
          }
          ctx.restore();
        }
      }

      // 4. Main Backbone Ring + Coordinate Ticks
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius, 0, TWO_PI);
      ctx.strokeStyle = t.ringBackbone;
      ctx.lineWidth = pub ? 2.2 : 2;
      ctx.stroke();

      // Optional 650ms CLI/MCP Live-Sync Concentric Ripple Pulse
      if (!pub && pulseStartRef.current !== null) {
        const elapsed = frameNow - pulseStartRef.current;
        const duration = 650;
        if (elapsed < duration) {
          const rawP = Math.max(0, Math.min(1, elapsed / duration));
          const eased = easeOutCubic(rawP);
          const rippleR = baseRadius + 48 * eased;
          const opacity = (1 - eased) * 0.52;
          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, rippleR, 0, TWO_PI);
          ctx.strokeStyle = withAlpha(t.mode === "dark" ? "#22D3EE" : "#4F46E5", opacity);
          ctx.lineWidth = 3 * (1 - rawP) + 0.8;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(cx, cy, baseRadius + 24 * eased, 0, TWO_PI);
          ctx.strokeStyle = withAlpha("#6366F1", opacity * 0.65);
          ctx.lineWidth = 1.6 * (1 - rawP) + 0.5;
          ctx.stroke();
          ctx.restore();
          needsAnotherFrame = true;
        } else {
          pulseStartRef.current = null;
        }
      }

      // Subtle concentric inner/outer track guide rings
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius + 4, 0, TWO_PI);
      ctx.strokeStyle = t.ringTrack;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Origin 12 o'clock notch
      const originTop = polarToCartesian(cx, cy, baseRadius - 6, -Math.PI / 2);
      const originBot = polarToCartesian(cx, cy, baseRadius + 6, -Math.PI / 2);
      ctx.beginPath();
      ctx.moveTo(originTop.x, originTop.y);
      ctx.lineTo(originBot.x, originBot.y);
      ctx.strokeStyle = t.textSecondary;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Minor ticks
      if (lod.showMinorTicks && lod.minorTickStep > 0) {
        ctx.strokeStyle = t.ringTick;
        ctx.lineWidth = 1;
        for (let bp = 0; bp < len; bp += lod.minorTickStep) {
          if (bp % lod.majorTickStep === 0) continue;
          const a = bpToAngle(bp, len);
          const p0 = polarToCartesian(cx, cy, baseRadius - 3, a);
          const p1 = polarToCartesian(cx, cy, baseRadius, a);
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
      }

      // Major ticks + coordinate numbers
      ctx.font = `500 9.5px ${FONT_MONO}`;
      ctx.fillStyle = t.textMuted;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let bp = 0; bp < len; bp += lod.majorTickStep) {
        // Avoid crowding the origin with a near-end tick
        if (bp > 0 && len - bp < lod.majorTickStep * 0.45) continue;
        const a = bpToAngle(bp, len);
        const p0 = polarToCartesian(cx, cy, baseRadius - 6, a);
        const p1 = polarToCartesian(cx, cy, baseRadius + 1, a);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.strokeStyle = t.ringTickMajor;
        ctx.lineWidth = 1.25;
        ctx.stroke();

        if (baseRadius > 78) {
          const labelPt = polarToCartesian(cx, cy, baseRadius - 16, a);
          const labelStr = bp === 0 ? "1" : bp >= 10000 ? `${(bp / 1000).toFixed(0)}k` : `${bp}`;
          ctx.fillText(labelStr, labelPt.x, labelPt.y);
        }
      }
      ctx.restore();

      // 5. Concentric Feature Tracks (outer = forward/undirected, inner = reverse)
      const hoverSprings = hoverSpringsRef.current;
      const activeFeatureIds = new Set<string>();

      const drawFeatureTrack = (
        packed: PackedInterval<Feature>[],
        direction: "outer" | "inner"
      ) => {
        for (const item of packed) {
          const feat = item.data;
          const sweep = (item.length / len) * TWO_PI;
          if (sweep < lod.minFeatureArcRad && feat.id !== p.selectedFeatureId) continue;

          activeFeatureIds.add(feat.id);
          const startAngle = bpToAngle(item.start, len);
          const endAngle = startAngle + Math.max(sweep, 0.014);

          const baseInnerR =
            direction === "outer"
              ? baseRadius + 7 + item.lane * (trackThickness + trackGap)
              : Math.max(
                  28,
                  baseRadius - 7 - (item.lane + 1) * trackThickness - item.lane * trackGap
                );
          const baseOuterR = baseInnerR + trackThickness;

          const color = getFeatureColor(feat, t);
          const isHovered = !pub && hover?.kind === "feature" && hover.feature.id === feat.id;
          const isSelected = !pub && p.selectedFeatureId === feat.id;

          let spring = hoverSprings.get(feat.id);
          if (isHovered && !spring) {
            spring = { value: 0, velocity: 0 };
            hoverSprings.set(feat.id, spring);
          }
          let hoverProgress = 0;
          if (spring) {
            const target = isHovered ? 1 : 0;
            const moving = stepSpring(spring, target, 320, 26, dt);
            if (moving) needsAnotherFrame = true;
            hoverProgress = Math.max(0, Math.min(1.25, spring.value));
            if (!moving && target === 0) {
              hoverSprings.delete(feat.id);
            }
          }

          const liftPx = hoverProgress * 3.5 * (direction === "outer" ? 1 : -1);
          const innerR = Math.max(22, baseInnerR + liftPx);
          const outerR = Math.max(innerR + 4, baseOuterR + liftPx);

          ctx.save();
          traceCurvedArrowArc(ctx, cx, cy, innerR, outerR, startAngle, endAngle, feat.strand);

          const glowBlur = isSelected ? Math.max(14, 13 * hoverProgress) : 13 * hoverProgress;
          if (glowBlur > 0.2) {
            ctx.shadowColor = withAlpha(color, 0.45 + 0.25 * Math.min(1, hoverProgress));
            ctx.shadowBlur = glowBlur;
          }

          const baseAlpha = pub ? 0.92 : t.mode === "dark" ? 0.84 : 0.88;
          const fillAlpha = isSelected
            ? 0.98
            : baseAlpha + (0.98 - baseAlpha) * Math.min(1, hoverProgress);
          ctx.fillStyle = withAlpha(color, fillAlpha);
          ctx.fill();

          ctx.shadowColor = "transparent";
          ctx.shadowBlur = 0;

          ctx.strokeStyle = isSelected
            ? t.mode === "dark"
              ? "#FFFFFF"
              : "#0F172A"
            : hoverProgress > 0.15
              ? t.hoverGlow
              : withAlpha(color, 1);
          ctx.lineWidth = isSelected ? 2 : 0.9 + 0.65 * Math.min(1, hoverProgress);
          ctx.stroke();
          ctx.restore();

          featureHits.push({
            id: feat.id,
            start: item.start,
            end: item.end,
            wrapsOrigin: Boolean(item.wrapsOrigin),
            innerRadius: baseInnerR,
            outerRadius: baseOuterR,
            data: feat,
          });
        }
      };

      drawFeatureTrack(p.packedFeatures.outer.items, "outer");
      drawFeatureTrack(p.packedFeatures.inner.items, "inner");

      // Clean up stale feature hover springs (e.g., after construct switch)
      for (const id of hoverSprings.keys()) {
        if (!activeFeatureIds.has(id)) hoverSprings.delete(id);
      }

      // 6. Primer Binding Arrows with 5' Flap Tails
      if (!pub && p.showPrimers && p.packedPrimers.items.length > 0) {
        const primerBaseR = outerCursorR + 9;
        const primerStep = 8;
        outerCursorR = primerBaseR + p.packedPrimers.laneCount * primerStep + 4;

        for (const item of p.packedPrimers.items) {
          const primer = item.data;
          const r = primerBaseR + item.lane * primerStep;
          const startA = bpToAngle(item.start, len);
          const sweep = Math.max((item.length / len) * TWO_PI, 0.032);
          const endA = startA + sweep;
          const color = primer.color || t.primerDefault;
          const isHovered = hover?.kind === "primer" && hover.primer.id === primer.id;

          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, r, startA, endA, false);
          ctx.strokeStyle = color;
          ctx.lineWidth = isHovered ? 3.2 : 2.1;
          ctx.lineCap = "round";
          ctx.stroke();

          // Directional 3' arrowhead
          const tipAngle = primer.strand === 1 ? endA : startA;
          const backAngle = primer.strand === 1 ? endA - 0.035 : startA + 0.035;
          const tipPt = polarToCartesian(cx, cy, r, tipAngle);
          const leftWing = polarToCartesian(cx, cy, r + 3.6, backAngle);
          const rightWing = polarToCartesian(cx, cy, r - 3.6, backAngle);
          ctx.beginPath();
          ctx.moveTo(tipPt.x, tipPt.y);
          ctx.lineTo(leftWing.x, leftWing.y);
          ctx.lineTo(rightWing.x, rightWing.y);
          ctx.closePath();
          ctx.fillStyle = color;
          ctx.fill();

          // 5' non-annealing flap tail (angled outward)
          if (primer.tailLength && primer.tailLength > 0) {
            const fivePrimeAngle = primer.strand === 1 ? startA : endA;
            const flapDir = primer.strand === 1 ? -0.055 : 0.055;
            const flapStart = polarToCartesian(cx, cy, r, fivePrimeAngle);
            const flapEnd = polarToCartesian(cx, cy, r + 9, fivePrimeAngle + flapDir);
            ctx.beginPath();
            ctx.moveTo(flapStart.x, flapStart.y);
            ctx.lineTo(flapEnd.x, flapEnd.y);
            ctx.strokeStyle = t.primerFlap;
            ctx.lineWidth = 1.6;
            ctx.setLineDash([2, 2]);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          ctx.restore();

          primerHits.push({
            id: primer.id,
            start: item.start,
            end: item.end,
            wrapsOrigin: Boolean(item.wrapsOrigin),
            innerRadius: r - 4,
            outerRadius: r + 4,
            data: primer,
          });
        }
      }

      // 7. Optional CRISPR gRNA Pins
      if (!pub && p.showCrispr && p.activeGuides.length > 0) {
        const pinR = baseRadius + 4;
        for (const guide of p.activeGuides.slice(0, 40)) {
          const a = bpToAngle(guide.cutPosition, len);
          const basePt = polarToCartesian(cx, cy, baseRadius, a);
          const headPt = polarToCartesian(cx, cy, pinR + 10, a);
          const color =
            guide.onTargetScore >= 65
              ? t.crisprHigh
              : guide.onTargetScore >= 40
                ? t.crisprMid
                : t.crisprLow;
          const isHovered = hover?.kind === "crispr" && hover.guide.id === guide.id;

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(basePt.x, basePt.y);
          ctx.lineTo(headPt.x, headPt.y);
          ctx.strokeStyle = withAlpha(color, 0.75);
          ctx.lineWidth = 1.25;
          ctx.stroke();

          // Diamond pin head
          const s = isHovered ? 4.8 : 3.6;
          ctx.beginPath();
          ctx.moveTo(headPt.x, headPt.y - s);
          ctx.lineTo(headPt.x + s, headPt.y);
          ctx.lineTo(headPt.x, headPt.y + s);
          ctx.lineTo(headPt.x - s, headPt.y);
          ctx.closePath();
          ctx.fillStyle = color;
          ctx.fill();
          ctx.strokeStyle = t.bg;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.restore();

          crisprHits.push({ x: headPt.x, y: headPt.y, radius: 7, data: guide });
        }
      }

      // 8. Restriction Enzyme Cut Ticks + Radial De-Colliding Callout Labels
      const labelInputs: RadialLabelInput<
        { kind: "feature"; feature: Feature } | { kind: "enzyme"; site: CutSite }
      >[] = [];

      // Feature callouts
      if (p.showLabels) {
        for (const hit of featureHits) {
          const feat = hit.data;
          const span = normalizeCircularRange(hit.start, hit.end, len, true, hit.wrapsOrigin);
          const midBp = (span.start + span.length / 2) % len;
          const angle = bpToAngle(midBp, len);
          const prio =
            feat.id === p.selectedFeatureId
              ? 100
              : feat.type === "CDS" || feat.type === "resistance" || feat.type === "rep_origin"
                ? 40
                : 25;
          labelInputs.push({
            id: `feat:${feat.id}`,
            text: feat.label || feat.name,
            angle,
            anchorRadius: hit.outerRadius,
            color: getFeatureColor(feat, t),
            bold: feat.id === p.selectedFeatureId || feat.type === "CDS",
            priority: prio,
            data: { kind: "feature", feature: feat },
          });
        }
      }

      // Restriction cut site ticks & callouts
      const enzymeTickR = outerCursorR + 4;
      for (const site of p.visibleCutSites) {
        const a = bpToAngle(site.topCut, len);
        const isUnique = (site.totalCutsForEnzyme ?? 1) === 1;
        const isBlocked = site.methylationBlocked;
        const isSelected = p.selectedCutSiteKey === getCutSiteKey(site);

        const p0 = polarToCartesian(cx, cy, baseRadius, a);
        const p1 = polarToCartesian(cx, cy, enzymeTickR, a);

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.strokeStyle = isBlocked
          ? t.enzymeBlocked
          : isSelected
            ? t.selectionStroke
            : isUnique
              ? withAlpha(t.enzymeUnique, 0.55)
              : withAlpha(t.enzymeMulti, 0.35);
        ctx.lineWidth = isSelected ? 1.8 : isUnique ? 1.15 : 0.8;
        if (isBlocked) ctx.setLineDash([2, 2]);
        ctx.stroke();
        ctx.restore();

        if (p.showLabels) {
          const labelText = isBlocked ? `${site.enzymeName}*` : site.enzymeName;
          labelInputs.push({
            id: `enz:${getCutSiteKey(site)}`,
            text: labelText,
            subtext: `${site.topCut + 1}`,
            angle: a,
            anchorRadius: enzymeTickR,
            color: isBlocked
              ? t.enzymeBlocked
              : isSelected
                ? t.selectionStroke
                : isUnique
                  ? t.enzymeUnique
                  : t.enzymeMulti,
            bold: isUnique || isSelected,
            warning: isBlocked,
            priority: isSelected ? 110 : isUnique ? 35 : 12,
            data: { kind: "enzyme", site },
          });
        }
      }

      if (p.showLabels && labelInputs.length > 0) {
        const isCompact = width < 480;
        const labelRadius = outerCursorR + (isCompact ? 16 : 24);
        const elbowLen = isCompact ? 8 : 14;
        const positioned: PositionedRadialLabel<
          { kind: "feature"; feature: Feature } | { kind: "enzyme"; site: CutSite }
        >[] = layoutRadialLabels(labelInputs, {
          cx,
          cy,
          labelRadius,
          elbowLength: elbowLen,
          minVerticalGap: 16,
          minY: 46,
          maxY: height - 42,
          maxLabels: lod.maxFeatureLabels + lod.maxEnzymeLabels,
        });

        ctx.save();
        ctx.textBaseline = "middle";
        const edgePad = 8;
        for (const lbl of positioned) {
          const isFeat = lbl.data?.kind === "feature";
          const isHovered =
            (hover?.kind === "feature" &&
              lbl.data?.kind === "feature" &&
              hover.feature.id === lbl.data.feature.id) ||
            (hover?.kind === "enzyme" &&
              lbl.data?.kind === "enzyme" &&
              getCutSiteKey(hover.site) === getCutSiteKey(lbl.data.site));

          // Clamp label anchor inside horizontal viewport so callout labels never clip off canvas edges
          const clampedLabelX =
            lbl.side === "right"
              ? Math.min(lbl.labelPoint.x, width - 58)
              : Math.max(lbl.labelPoint.x, 58);
          const clampedKneeX =
            lbl.side === "right"
              ? Math.min(lbl.knee.x, clampedLabelX - 4)
              : Math.max(lbl.knee.x, clampedLabelX + 4);

          // Elbow leader line: anchor -> knee -> labelPoint
          ctx.beginPath();
          ctx.moveTo(lbl.anchor.x, lbl.anchor.y);
          ctx.lineTo(clampedKneeX, lbl.knee.y);
          ctx.lineTo(clampedLabelX, lbl.labelPoint.y);
          ctx.strokeStyle = isHovered
            ? lbl.color
            : lbl.warning
              ? withAlpha(t.enzymeBlocked, 0.55)
              : isFeat
                ? withAlpha(lbl.color, 0.52)
                : t.leaderLine;
          ctx.lineWidth = isHovered ? 1.5 : 0.9;
          ctx.stroke();

          // Small anchor dot for features
          if (isFeat) {
            ctx.beginPath();
            ctx.arc(clampedLabelX, lbl.labelPoint.y, 2.5, 0, TWO_PI);
            ctx.fillStyle = lbl.color;
            ctx.fill();
          }

          // Text label
          ctx.font = `${pub || lbl.bold ? 600 : 400} ${isFeat ? 11 : 10}px ${
            isFeat ? FONT_SANS : FONT_MONO
          }`;
          ctx.textAlign = lbl.align;
          const textX = clampedLabelX + (lbl.side === "right" ? 5 : -5);
          const availW = Math.max(
            32,
            lbl.side === "right" ? width - edgePad - textX : textX - edgePad
          );
          const measuredW = ctx.measureText(lbl.text).width;
          const renderedW = Math.min(measuredW, availW);

          if (isHovered) {
            const pillX = lbl.side === "right" ? textX - 4 : textX - renderedW - 4;
            traceRoundedRect(ctx, pillX, lbl.y - 8, renderedW + 8, 16, 4);
            ctx.fillStyle = withAlpha(lbl.color, t.mode === "dark" ? 0.18 : 0.12);
            ctx.fill();
          }

          ctx.fillStyle = isFeat
            ? isHovered
              ? t.textPrimary
              : t.textSecondary
            : lbl.color;
          ctx.fillText(lbl.text, textX, lbl.y, availW);

          if (lbl.subtext && baseRadius > 105) {
            ctx.font = `400 9px ${FONT_MONO}`;
            const subW = ctx.measureText(lbl.subtext).width;
            if (renderedW + 5 + subW <= availW) {
              ctx.fillStyle = t.textMuted;
              const subX =
                lbl.side === "right" ? textX + renderedW + 5 : textX - renderedW - 5;
              ctx.fillText(lbl.subtext, subX, lbl.y);
            }
          }

          if (lbl.data) {
            const hitX = lbl.side === "right" ? textX - 4 : textX - renderedW - 4;
            labelHits.push({
              x: hitX,
              y: lbl.y - 8,
              width: renderedW + 8,
              height: 16,
              payload: lbl.data,
            });
          }
        }
        ctx.restore();
      }

      // 9. Central Construct Info Hub (Title, Size, Topology Badge, GC%, Verification Badge)
      if (baseRadius >= 62) {
        ctx.save();
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";

        const maxCenterW = Math.max(80, innerFeatureFloor * 1.45);
        const titleSize = Math.max(12, Math.min(18, baseRadius * 0.11));
        ctx.font = `600 ${titleSize}px ${FONT_SANS}`;
        ctx.fillStyle = t.textPrimary;
        ctx.fillText(p.construct.name, cx, cy - 18, maxCenterW);

        ctx.font = `500 ${Math.max(10.5, titleSize * 0.72)}px ${FONT_MONO}`;
        ctx.fillStyle = t.textSecondary;
        ctx.fillText(
          `${formatBp(len)} · ${p.gcPercent.toFixed(1)}% GC`,
          cx,
          cy + 2,
          maxCenterW
        );

        // Topology pill badge
        const badgeText = p.construct.topology === "circular" ? "CIRCULAR" : "LINEAR";
        ctx.font = `600 9px ${FONT_MONO}`;
        const badgeW = ctx.measureText(badgeText).width + 14;
        const badgeY = cy + 16;
        traceRoundedRect(ctx, cx - badgeW / 2, badgeY, badgeW, 16, 8);
        ctx.fillStyle = t.bgSubtle;
        ctx.fill();
        ctx.strokeStyle = t.borderStrong;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = t.textMuted;
        ctx.fillText(badgeText, cx, badgeY + 8.5);

        // Optional verification status micro-pill (hidden in publication mode)
        if (!pub && p.verification && innerFeatureFloor > 78) {
          const vText = p.verification.passed
            ? `✓ VERIFIED ${p.verification.coveragePercent.toFixed(0)}%`
            : `${p.verification.variants.length} VARIANT${p.verification.variants.length === 1 ? "" : "S"}`;
          const vColor = p.verification.passed ? t.verificationOk : t.verificationErr;
          ctx.font = `600 9px ${FONT_MONO}`;
          const vw = ctx.measureText(vText).width + 14;
          const vy = badgeY + 21;
          traceRoundedRect(ctx, cx - vw / 2, vy, vw, 16, 8);
          ctx.fillStyle = withAlpha(vColor, 0.14);
          ctx.fill();
          ctx.strokeStyle = withAlpha(vColor, 0.45);
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = vColor;
          ctx.fillText(vText, cx, vy + 8.5);
        }
        ctx.restore();
      }

      // 10. Live Selection HUD Pill (top-left of canvas when selection is active; hidden in publication mode)
      if (!pub && sel) {
        const norm = normalizeCircularRange(
          sel.start,
          sel.end,
          len,
          p.construct.topology === "circular",
          sel.wrapsOrigin
        );
        if (norm.length > 0) {
          const dispStart = norm.start + 1;
          const dispEnd = norm.end === 0 ? len : norm.end;
          const selText = `${dispStart.toLocaleString()}..${dispEnd.toLocaleString()} · ${formatBp(norm.length)}${norm.wrapsOrigin ? " (origin wrap)" : ""}`;
          ctx.save();
          ctx.font = `500 11px ${FONT_MONO}`;
          const tw = ctx.measureText(selText).width;
          traceRoundedRect(ctx, 14, 14, tw + 22, 26, 7);
          ctx.fillStyle = t.surfaceGlass;
          ctx.fill();
          ctx.strokeStyle = withAlpha(t.selectionStroke, 0.55);
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = t.selectionStroke;
          ctx.beginPath();
          ctx.arc(24, 27, 3.2, 0, TWO_PI);
          ctx.fill();
          ctx.fillStyle = t.textPrimary;
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(selText, 32, 27);
          ctx.restore();
        }
      }

      // Commit hit-test caches
      featureTargetsRef.current = featureHits;
      primerTargetsRef.current = primerHits;
      crisprTargetsRef.current = crisprHits;
      labelHitBoxesRef.current = labelHits;

      // 11. Hover Tooltip (zero React re-renders!)
      if (hover && dragRef.current.mode === "none") {
        if (hover.kind === "feature") {
          const f = hover.feature;
          const span = getFeatureCircularSpan(f, len);
          const color = getFeatureColor(f, t);
          const lines = [
            `${f.type} · ${f.strand === 1 ? "5' → 3' (+)" : f.strand === -1 ? "3' ← 5' (−)" : "undirected"}`,
            `${span.start + 1}..${span.end === 0 ? len : span.end} (${formatBp(span.length)})`,
          ];
          if (f.notes) lines.push(f.notes.slice(0, 48));
          drawCanvasTooltip(ctx, t, width, height, hover.x, hover.y, f.name, lines, color);
        } else if (hover.kind === "enzyme") {
          const s = hover.site;
          const uniqueTag = (s.totalCutsForEnzyme ?? 1) === 1 ? "Unique cutter" : `${s.totalCutsForEnzyme} sites`;
          const lines = [
            `${s.recognitionSeq} · cut ${s.topCut + 1}/${s.bottomCut + 1}`,
            `${uniqueTag} · ${s.overhang.type.replace("_", "' ")}${s.overhang.sequence ? ` (${s.overhang.sequence})` : ""}`,
          ];
          if (s.methylationBlocked) {
            lines.push(`⚠ Blocked by ${s.methylationWarnings.join(", ").toUpperCase()} methylation`);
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
          const lines = [
            `${pr.strand === 1 ? "Forward (+)" : "Reverse (−)"} · ${pr.sequence.length} nt`,
            `${pr.start + 1}..${pr.end}${pr.tm ? ` · Tm ${pr.tm.toFixed(1)}°C` : ""}`,
          ];
          if (pr.tailLength) lines.push(`5' flap tail: ${pr.tailLength} nt`);
          drawCanvasTooltip(ctx, t, width, height, hover.x, hover.y, pr.name, lines, pr.color || t.primerDefault);
        } else if (hover.kind === "crispr") {
          const g = hover.guide;
          const lines = [
            `${g.casEnzyme} · PAM ${g.pam} · cut ${g.cutPosition + 1}`,
            `On-target ${g.onTargetScore.toFixed(0)} · Spec ${g.specificityScore.toFixed(0)} · GC ${g.gcPercent.toFixed(0)}%`,
          ];
          drawCanvasTooltip(ctx, t, width, height, hover.x, hover.y, g.spacer, lines, t.crisprHigh);
        }
      }

      if (needsAnotherFrame) {
        rafIdRef.current = requestAnimationFrame(drawFrame);
      } else {
        lastFrameTsRef.current = 0;
      }
    }, []);

    const scheduleRender = useCallback(() => {
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(drawFrame);
      }
    }, [drawFrame]);

    // Trigger 650ms luminous live-sync ripple pulse when CLI/MCP updates construct
    useEffect(() => {
      if (syncPulseAt && syncPulseAt !== lastSyncPulsePropRef.current) {
        lastSyncPulsePropRef.current = syncPulseAt;
        if (!prefersReducedMotion()) {
          pulseStartRef.current = performance.now();
          scheduleRender();
        }
      }
    }, [syncPulseAt, scheduleRender]);

    // Trigger redraw when reactive props change
    useEffect(() => {
      scheduleRender();
    }, [
      construct,
      cutSites,
      verification,
      crisprGuides,
      selection,
      selectedFeatureId,
      selectedCutSiteKey,
      themeMode,
      showEnzymes,
      uniqueCuttersOnly,
      showPrimers,
      showCrispr,
      showGcRing,
      showVerificationRing,
      showLabels,
      publicationMode,
      scheduleRender,
    ]);

    // ResizeObserver for crisp responsive Retina canvas
    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      const updateSize = () => {
        const rect = container.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          sizeRef.current = { width: rect.width, height: rect.height };
          scheduleRender();
        }
      };

      updateSize();
      const observer = new ResizeObserver(updateSize);
      observer.observe(container);
      return () => {
        observer.disconnect();
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
      };
    }, [scheduleRender]);

    // Imperative handle
    const zoomBy = useCallback(
      (factor: number) => {
        const cam = cameraRef.current;
        cam.targetZoom = Math.max(0.55, Math.min(6, cam.targetZoom * factor));
        scheduleRender();
      },
      [scheduleRender]
    );

    const resetView = useCallback(() => {
      const cam = cameraRef.current;
      cam.targetZoom = 1;
      cam.targetPanX = 0;
      cam.targetPanY = 0;
      scheduleRender();
    }, [scheduleRender]);

    useImperativeHandle(
      ref,
      () => ({
        zoomIn: () => zoomBy(1.25),
        zoomOut: () => zoomBy(0.8),
        resetView,
        exportPng: () => canvasRef.current?.toDataURL("image/png") ?? null,
      }),
      [zoomBy, resetView]
    );

    // Hit-testing helper in CSS pixel space
    const hitTestPoint = useCallback((x: number, y: number): HoverPayload | null => {
      const { cx, cy, baseRadius } = geomCacheRef.current;
      const len = propsRef.current.seqLength;

      // 1. Labels first (topmost layer)
      for (let i = labelHitBoxesRef.current.length - 1; i >= 0; i--) {
        const box = labelHitBoxesRef.current[i];
        if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) {
          if (box.payload.kind === "feature") {
            return { kind: "feature", feature: box.payload.feature, x, y };
          }
          return { kind: "enzyme", site: box.payload.site, x, y };
        }
      }

      // 2. CRISPR pins
      for (const pin of crisprTargetsRef.current) {
        if (Math.hypot(x - pin.x, y - pin.y) <= pin.radius) {
          return { kind: "crispr", guide: pin.data, x, y };
        }
      }

      // 3. Primers
      const primerHit = hitTestCircularArcs(x, y, cx, cy, len, primerTargetsRef.current, 4);
      if (primerHit) {
        return { kind: "primer", primer: primerHit.data, x, y };
      }

      // 4. Feature arcs
      const featHit = hitTestCircularArcs(x, y, cx, cy, len, featureTargetsRef.current, 3);
      if (featHit) {
        return { kind: "feature", feature: featHit.data, x, y };
      }

      // 5. Backbone ring proximity (for drag-selection cursor)
      const dist = Math.hypot(x - cx, y - cy);
      if (Math.abs(dist - baseRadius) <= Math.max(24, baseRadius * 0.22)) {
        const bp = angleToBp(Math.atan2(y - cy, x - cx), len);
        return { kind: "ring", bp, x, y };
      }

      return null;
    }, []);

    // Pointer & wheel interactions (non-passive wheel listener for pinch-zoom)
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const cam = cameraRef.current;

        if (e.ctrlKey || e.metaKey || Math.abs(e.deltaX) < 2) {
          // Trackpad pinch or vertical wheel zoom centered under cursor
          const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.008 : 0.0022));
          const nextZoom = Math.max(0.55, Math.min(6, cam.targetZoom * factor));
          const ratio = nextZoom / cam.targetZoom;
          const cx = sizeRef.current.width / 2 + cam.targetPanX;
          const cy = sizeRef.current.height / 2 + cam.targetPanY;
          cam.targetPanX += (mx - cx) * (1 - ratio);
          cam.targetPanY += (my - cy) * (1 - ratio);
          cam.targetZoom = nextZoom;
        } else {
          // Two-finger horizontal/diagonal trackpad pan
          cam.targetPanX -= e.deltaX;
          cam.targetPanY -= e.deltaY;
        }
        scheduleRender();
      };

      canvas.addEventListener("wheel", onWheel, { passive: false });
      return () => canvas.removeEventListener("wheel", onWheel);
    }, [scheduleRender]);

    const handlePointerDown = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        canvas.setPointerCapture(e.pointerId);

        const { cx, cy, baseRadius } = geomCacheRef.current;
        const dist = Math.hypot(x - cx, y - cy);
        const angle = Math.atan2(y - cy, x - cx);
        const bp = angleToBp(angle, propsRef.current.seqLength);

        const isPanModifier = e.button === 1 || e.shiftKey || e.altKey;
        const nearRing = dist >= baseRadius * 0.52 && dist <= baseRadius * 1.48;

        if (isPanModifier || !nearRing) {
          dragRef.current = {
            mode: "pan",
            startX: x,
            startY: y,
            startPanX: cameraRef.current.targetPanX,
            startPanY: cameraRef.current.targetPanY,
            anchorBp: bp,
            lastAngle: angle,
            cumulativeDeltaAngle: 0,
            moved: false,
          };
        } else {
          dragRef.current = {
            mode: "select",
            startX: x,
            startY: y,
            startPanX: cameraRef.current.targetPanX,
            startPanY: cameraRef.current.targetPanY,
            anchorBp: bp,
            lastAngle: angle,
            cumulativeDeltaAngle: 0,
            moved: false,
          };
        }
      },
      []
    );

    const handlePointerMove = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const drag = dragRef.current;

        if (drag.mode === "pan") {
          const dx = x - drag.startX;
          const dy = y - drag.startY;
          if (Math.hypot(dx, dy) > 3) drag.moved = true;
          cameraRef.current.targetPanX = drag.startPanX + dx;
          cameraRef.current.targetPanY = drag.startPanY + dy;
          canvas.style.cursor = "grabbing";
          scheduleRender();
          return;
        }

        if (drag.mode === "select") {
          const { cx, cy } = geomCacheRef.current;
          const distFromStart = Math.hypot(x - drag.startX, y - drag.startY);
          if (distFromStart > 4) drag.moved = true;

          if (drag.moved) {
            const angle = Math.atan2(y - cy, x - cx);
            let step = angle - drag.lastAngle;
            if (step > Math.PI) step -= TWO_PI;
            if (step < -Math.PI) step += TWO_PI;
            drag.cumulativeDeltaAngle += step;
            drag.lastAngle = angle;

            const nextSel = circularDragToSelection(
              drag.anchorBp,
              drag.cumulativeDeltaAngle,
              propsRef.current.seqLength
            );
            activeSelectionRef.current = nextSel;
            propsRef.current.onSelectionChange?.(nextSel);
            canvas.style.cursor = "crosshair";
            scheduleRender();
          }
          return;
        }

        // Idle hover
        const hit = hitTestPoint(x, y);
        hoverRef.current = hit;

        const hoveredFeat = hit?.kind === "feature" ? hit.feature : null;
        const nextFeatId = hoveredFeat?.id ?? null;
        if (nextFeatId !== lastNotifiedFeatureIdRef.current) {
          lastNotifiedFeatureIdRef.current = nextFeatId;
          propsRef.current.onFeatureHover?.(hoveredFeat);
        }

        if (hit && hit.kind !== "ring") {
          canvas.style.cursor = "pointer";
        } else if (hit?.kind === "ring") {
          canvas.style.cursor = "crosshair";
        } else {
          canvas.style.cursor = "grab";
        }
        scheduleRender();
      },
      [hitTestPoint, scheduleRender]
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
          const hit = hitTestPoint(x, y);
          if (hit?.kind === "feature") {
            propsRef.current.onFeatureClick?.(hit.feature);
            const span = getFeatureCircularSpan(hit.feature, propsRef.current.seqLength);
            if (span.length > 0) {
              const featSel: SequenceSelection = {
                start: span.start,
                end: span.end,
                wrapsOrigin: span.wrapsOrigin,
              };
              activeSelectionRef.current = featSel;
              propsRef.current.onSelectionChange?.(featSel);
            }
          } else if (hit?.kind === "enzyme") {
            propsRef.current.onCutSiteClick?.(hit.site);
          } else if (hit?.kind === "primer") {
            propsRef.current.onPrimerClick?.(hit.primer);
          } else if (hit?.kind === "crispr") {
            propsRef.current.onCrisprClick?.(hit.guide);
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
      [hitTestPoint, scheduleRender]
    );

    const handlePointerLeave = useCallback(() => {
      if (dragRef.current.mode === "none") {
        hoverRef.current = null;
        if (lastNotifiedFeatureIdRef.current !== null) {
          lastNotifiedFeatureIdRef.current = null;
          propsRef.current.onFeatureHover?.(null);
        }
        scheduleRender();
      }
    }, [scheduleRender]);

    const btnClass =
      themeMode === "light"
        ? "h-7 w-7 rounded-md border border-slate-200 bg-white/90 text-slate-700 shadow-xs hover:bg-slate-100 active:scale-95 transition"
        : "h-7 w-7 rounded-md border border-slate-700/70 bg-slate-900/85 text-slate-200 shadow-xs hover:bg-slate-800 active:scale-95 transition";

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
          aria-label={`Circular plasmid map of ${construct.name}`}
        />

        {/* Minimal Floating Zoom/Reset Controls (hidden in Publication Mode for clean figures) */}
        {!publicationMode && (
          <div className="pointer-events-auto absolute right-3 bottom-3 flex items-center gap-1">
            <button
              type="button"
              onClick={() => zoomBy(1.25)}
              className={btnClass}
              title="Zoom in"
              aria-label="Zoom in"
            >
              +
            </button>
            <button
              type="button"
              onClick={() => zoomBy(0.8)}
              className={btnClass}
              title="Zoom out"
              aria-label="Zoom out"
            >
              −
            </button>
            <button
              type="button"
              onClick={resetView}
              className={`${btnClass} w-auto px-2 font-mono text-[11px]`}
              title="Reset view (double-click)"
              aria-label="Reset view"
            >
              1:1
            </button>
          </div>
        )}
      </div>
    );
  }
);
