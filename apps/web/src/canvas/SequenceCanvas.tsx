/**
 * SequenceCanvas — 120fps Virtualized Retina HTML5 Canvas 2D double-stranded DNA viewer.
 *
 * Handles 100 kb–200 kb+ constructs with zero lag via O(1) viewport row virtualization
 * and ref-backed smooth scroll animation (no React re-renders per scroll/hover/drag frame).
 *
 * Tracks:
 * - 5'->3' top strand & 3'->5' complementary bottom strand in JetBrains Mono
 * - Coordinate ruler every 10 bp + tabular-nums left gutter
 * - CDS-aligned, 3-frame, or 6-frame amino acid translation (1-letter / 3-letter, start M emerald, stop * rose)
 * - Restriction enzyme cleavage glyphs with exact staggered top/bottom cut brackets & sticky overhang
 * - Feature bars/arrows packed into non-overlapping lanes
 * - Primer binding arrows with 5' flap & base mismatch indicators
 * - Alignment / sequencing verification read tracks with highlighted SNP/indel diffs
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
  AlignmentRecord,
  AlignmentResult,
  AlignmentVariant,
  Construct,
  CutSite,
  Feature,
  Primer,
} from "@crackgene/bio-core";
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
  bpToRowCol,
  clampBp,
  colToPixelX,
  complementBase,
  computeBasesPerRow,
  computeVirtualRowMetrics,
  formatBp,
  getLinearFeatureSpans,
  hitTestRects,
  isBpInSelection,
  packIntervalsIntoLanes,
  pixelXToCol,
  reverseComplement,
  rowColToBp,
  translateCodon,
} from "./geometry";
import { computeFrameDtSec, damp } from "./motion";

export type TranslationTrackMode = "none" | "cds" | "frames_forward" | "frames_6";
export type AminoAcidFormat = "1-letter" | "3-letter";

export interface SequenceTrackVisibility {
  complement: boolean;
  translation: TranslationTrackMode;
  aminoAcidFormat: AminoAcidFormat;
  features: boolean;
  enzymes: boolean;
  uniqueCuttersOnly: boolean;
  primers: boolean;
  alignments: boolean;
}

export const DEFAULT_SEQUENCE_TRACKS: SequenceTrackVisibility = {
  complement: true,
  translation: "cds",
  aminoAcidFormat: "1-letter",
  features: true,
  enzymes: true,
  uniqueCuttersOnly: false,
  primers: true,
  alignments: true,
};

export interface SequenceCanvasProps {
  construct: Construct;
  cutSites?: CutSite[];
  alignments?: AlignmentRecord[];
  alignedReads?: AlignmentResult[];
  selection?: SequenceSelection | null;
  selectedFeatureId?: string | null;
  theme?: CanvasThemeMode;
  tracks?: Partial<SequenceTrackVisibility>;
  basesPerRow?: number;
  className?: string;
  onSelectionChange?: (selection: SequenceSelection | null) => void;
  onFeatureClick?: (feature: Feature) => void;
  onCutSiteClick?: (site: CutSite) => void;
  onPrimerClick?: (primer: Primer) => void;
  onHoverPositionChange?: (bp: number | null) => void;
}

export interface SequenceCanvasHandle {
  scrollToPosition: (bp: number, behavior?: "smooth" | "instant") => void;
  scrollToSelection: () => void;
  getVisibleRange: () => { start: number; end: number };
}

interface RowLayoutMetrics {
  gutterWidth: number;
  charWidth: number;
  groupSize: number;
  groupGapPx: number;
  enzymeY: number;
  enzymeHeight: number;
  rulerY: number;
  topStrandY: number;
  bottomStrandY: number;
  translationY: number;
  translationLaneCount: number;
  translationLaneH: number;
  featureY: number;
  featureLaneCount: number;
  featureLaneH: number;
  primerY: number;
  primerHeight: number;
  alignmentY: number;
  alignmentLaneCount: number;
  alignmentLaneH: number;
  rowHeight: number;
}

interface ScrollState {
  scrollTop: number;
  targetScrollTop: number;
}

interface DragState {
  mode: "none" | "select" | "scrollbar";
  anchorBp: number;
  scrollbarStartY: number;
  scrollbarStartTop: number;
  moved: boolean;
}

interface HoverInfo {
  bp: number;
  x: number;
  y: number;
  feature?: Feature;
  site?: CutSite;
  primer?: Primer;
  variant?: AlignmentVariant;
}

interface CdsInterval {
  feature: Feature;
  start: number;
  end: number;
  strand: 1 | -1;
}

export const SequenceCanvas = forwardRef<SequenceCanvasHandle, SequenceCanvasProps>(
  function SequenceCanvas(
    {
      construct,
      cutSites = [],
      alignments,
      alignedReads = [],
      selection = null,
      selectedFeatureId = null,
      theme: themeMode = "dark",
      tracks: tracksProp,
      basesPerRow: basesPerRowProp,
      className = "",
      onSelectionChange,
      onFeatureClick,
      onCutSiteClick,
      onPrimerClick,
      onHoverPositionChange,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const sizeRef = useRef({ width: 760, height: 520 });
    const rafIdRef = useRef<number | null>(null);
    const lastFrameTsRef = useRef<number>(0);

    const scrollRef = useRef<ScrollState>({ scrollTop: 0, targetScrollTop: 0 });
    const dragRef = useRef<DragState>({
      mode: "none",
      anchorBp: 0,
      scrollbarStartY: 0,
      scrollbarStartTop: 0,
      moved: false,
    });
    const hoverRef = useRef<HoverInfo | null>(null);
    const lastHoverBpRef = useRef<number | null>(null);
    const activeSelectionRef = useRef<SequenceSelection | null>(selection);

    const featureHitsRef = useRef<RectHitTarget<Feature>[]>([]);
    const enzymeHitsRef = useRef<RectHitTarget<CutSite>[]>([]);
    const primerHitsRef = useRef<RectHitTarget<Primer>[]>([]);
    const scrollbarThumbRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);

    useEffect(() => {
      if (dragRef.current.mode !== "select") {
        activeSelectionRef.current = selection;
      }
    }, [selection]);

    // Reset scroll when construct switches
    useEffect(() => {
      scrollRef.current = { scrollTop: 0, targetScrollTop: 0 };
    }, [construct.id]);

    const tracks: SequenceTrackVisibility = useMemo(
      () => ({ ...DEFAULT_SEQUENCE_TRACKS, ...tracksProp }),
      [tracksProp]
    );

    const theme = useMemo(() => getCanvasTheme(themeMode), [themeMode]);
    const seq = construct.sequence;
    const seqLength = seq.length;
    const activeAlignments = alignments ?? construct.alignments ?? [];

    // Precompute CDS intervals for CDS-aligned translation mode
    const cdsIntervals = useMemo<CdsInterval[]>(() => {
      const list: CdsInterval[] = [];
      for (const f of construct.features) {
        if (f.type !== "CDS" && f.type !== "gene" && f.type !== "reporter") continue;
        const strand: 1 | -1 = f.strand === -1 ? -1 : 1;
        for (const span of getLinearFeatureSpans(f, seqLength)) {
          list.push({ feature: f, start: span.start, end: span.end, strand });
        }
      }
      return list;
    }, [construct.features, seqLength]);

    // Precompute lane-packed features
    const packedFeatures = useMemo(() => {
      const items: Array<{ id: string; start: number; end: number; priority: number; data: Feature }> = [];
      for (const f of construct.features) {
        const prio = f.type === "CDS" || f.type === "resistance" ? 3 : 1;
        getLinearFeatureSpans(f, seqLength).forEach((sp, i) => {
          items.push({ id: `${f.id}:${i}`, start: sp.start, end: sp.end, priority: prio, data: f });
        });
      }
      return packIntervalsIntoLanes(items, Math.max(1, seqLength), {
        circular: false,
        minGapBp: 1,
        maxLanes: 4,
      });
    }, [construct.features, seqLength]);

    // Precompute sorted visible cut sites
    const visibleCutSites = useMemo(() => {
      if (!tracks.enzymes || cutSites.length === 0) return [];
      const list = tracks.uniqueCuttersOnly
        ? cutSites.filter((s) => (s.totalCutsForEnzyme ?? 1) === 1)
        : cutSites;
      return [...list].sort((a, b) => a.recognitionStart - b.recognitionStart);
    }, [cutSites, tracks.enzymes, tracks.uniqueCuttersOnly]);

    // Precompute variant lookup map for O(1) per-base verification highlight
    const variantByPos = useMemo(() => {
      const map = new Map<number, AlignmentVariant>();
      for (const rec of activeAlignments) {
        for (const v of rec.variants) {
          map.set(v.refPos, v);
        }
      }
      for (const res of alignedReads) {
        for (const v of res.variants) {
          map.set(v.refPos, v);
        }
      }
      return map;
    }, [activeAlignments, alignedReads]);

    // Compute fixed per-row vertical layout metrics
    const rowMetrics = useMemo<RowLayoutMetrics>(() => {
      const gutterWidth = Math.max(58, String(Math.max(1, seqLength)).length * 8 + 26);
      const charWidth = 9.2;
      const groupSize = 10;
      const groupGapPx = 8;

      let cursorY = 8;
      const enzymeHeight = tracks.enzymes && visibleCutSites.length > 0 ? 22 : 0;
      const enzymeY = cursorY;
      cursorY += enzymeHeight;

      const rulerY = cursorY;
      cursorY += 15;

      const topStrandY = cursorY;
      cursorY += 18;

      const bottomStrandY = cursorY;
      if (tracks.complement) cursorY += 16;

      const translationY = cursorY + 2;
      let translationLaneCount = 0;
      let translationLaneH = 17;
      if (tracks.translation === "cds") {
        translationLaneCount = cdsIntervals.length > 0 ? 1 : 0;
      } else if (tracks.translation === "frames_forward") {
        translationLaneCount = 3;
      } else if (tracks.translation === "frames_6") {
        translationLaneCount = 6;
        translationLaneH = 15;
      }
      if (translationLaneCount > 0) {
        cursorY += 2 + translationLaneCount * translationLaneH;
      }

      const featureY = cursorY + 4;
      const featureLaneCount =
        tracks.features && packedFeatures.laneCount > 0
          ? Math.min(3, packedFeatures.laneCount)
          : 0;
      const featureLaneH = 17;
      if (featureLaneCount > 0) {
        cursorY += 4 + featureLaneCount * featureLaneH;
      }

      const primerY = cursorY + 3;
      const primerHeight = tracks.primers && construct.primers.length > 0 ? 17 : 0;
      if (primerHeight > 0) {
        cursorY += 3 + primerHeight;
      }

      const alignmentY = cursorY + 3;
      const alignmentLaneCount =
        tracks.alignments && (activeAlignments.length > 0 || alignedReads.length > 0)
          ? Math.min(3, Math.max(activeAlignments.length, alignedReads.length))
          : 0;
      const alignmentLaneH = 16;
      if (alignmentLaneCount > 0) {
        cursorY += 3 + alignmentLaneCount * alignmentLaneH;
      }

      const rowHeight = cursorY + 14;
      return {
        gutterWidth,
        charWidth,
        groupSize,
        groupGapPx,
        enzymeY,
        enzymeHeight,
        rulerY,
        topStrandY,
        bottomStrandY,
        translationY,
        translationLaneCount,
        translationLaneH,
        featureY,
        featureLaneCount,
        featureLaneH,
        primerY,
        primerHeight,
        alignmentY,
        alignmentLaneCount,
        alignmentLaneH,
        rowHeight,
      };
    }, [
      seqLength,
      tracks,
      visibleCutSites.length,
      cdsIntervals.length,
      packedFeatures.laneCount,
      construct.primers.length,
      activeAlignments.length,
      alignedReads.length,
    ]);

    const getBasesPerRow = useCallback(
      (viewportWidth: number): number => {
        if (basesPerRowProp && basesPerRowProp >= 10) {
          return Math.round(basesPerRowProp / 10) * 10;
        }
        return computeBasesPerRow(
          viewportWidth,
          rowMetrics.charWidth,
          rowMetrics.gutterWidth,
          28,
          rowMetrics.groupSize,
          rowMetrics.groupGapPx
        );
      },
      [basesPerRowProp, rowMetrics]
    );

    const propsRef = useRef({
      construct,
      seq,
      seqLength,
      theme,
      tracks,
      rowMetrics,
      cdsIntervals,
      packedFeatures,
      visibleCutSites,
      activeAlignments,
      alignedReads,
      variantByPos,
      selectedFeatureId,
      onSelectionChange,
      onFeatureClick,
      onCutSiteClick,
      onPrimerClick,
      onHoverPositionChange,
    });

    propsRef.current = {
      construct,
      seq,
      seqLength,
      theme,
      tracks,
      rowMetrics,
      cdsIntervals,
      packedFeatures,
      visibleCutSites,
      activeAlignments,
      alignedReads,
      variantByPos,
      selectedFeatureId,
      onSelectionChange,
      onFeatureClick,
      onCutSiteClick,
      onPrimerClick,
      onHoverPositionChange,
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

      const p = propsRef.current;
      const t = p.theme;
      const m = p.rowMetrics;
      const basesPerRow = getBasesPerRow(width);
      const totalRows = p.seqLength <= 0 ? 0 : Math.ceil(p.seqLength / basesPerRow);
      const totalHeight = totalRows * m.rowHeight;
      const maxScroll = Math.max(0, totalHeight - height);

      // Frame-rate-independent smooth scroll damping (identical on 60Hz & 120Hz displays)
      const sc = scrollRef.current;
      sc.targetScrollTop = Math.max(0, Math.min(maxScroll, sc.targetScrollTop));
      const dScroll = sc.targetScrollTop - sc.scrollTop;
      let needsAnotherFrame = false;
      if (Math.abs(dScroll) > 0.35) {
        sc.scrollTop = damp(sc.scrollTop, sc.targetScrollTop, 16, dt);
        if (Math.abs(sc.targetScrollTop - sc.scrollTop) > 0.35) {
          needsAnotherFrame = true;
        } else {
          sc.scrollTop = sc.targetScrollTop;
        }
      } else {
        sc.scrollTop = sc.targetScrollTop;
      }

      // Clear background
      ctx.fillStyle = t.bg;
      ctx.fillRect(0, 0, width, height);

      // Left gutter background band
      ctx.fillStyle = t.bgElevated;
      ctx.fillRect(0, 0, m.gutterWidth - 8, height);
      ctx.strokeStyle = t.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(m.gutterWidth - 8, 0);
      ctx.lineTo(m.gutterWidth - 8, height);
      ctx.stroke();

      if (p.seqLength === 0) {
        ctx.font = `500 13px ${FONT_SANS}`;
        ctx.fillStyle = t.textMuted;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("No sequence data loaded", width / 2, height / 2);
        return;
      }

      const metrics = computeVirtualRowMetrics(
        p.seqLength,
        basesPerRow,
        m.rowHeight,
        height,
        sc.scrollTop,
        1
      );

      const sel = activeSelectionRef.current;
      const isCircular = p.construct.topology === "circular";
      const featureHits: RectHitTarget<Feature>[] = [];
      const enzymeHits: RectHitTarget<CutSite>[] = [];
      const primerHits: RectHitTarget<Primer>[] = [];

      const bpToRowX = (col: number) =>
        colToPixelX(col, m.gutterWidth, m.charWidth, m.groupSize, m.groupGapPx);

      // Render ONLY the visible virtual rows!
      for (let row = metrics.startRow; row <= metrics.endRow; row++) {
        const rowStartBp = row * basesPerRow;
        const rowEndBp = Math.min(p.seqLength, rowStartBp + basesPerRow);
        const rowLen = rowEndBp - rowStartBp;
        const rowTop = row * m.rowHeight - sc.scrollTop;

        // Subtle row separator hairline
        ctx.strokeStyle = t.border;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(m.gutterWidth - 8, rowTop + m.rowHeight - 2);
        ctx.lineTo(width - 14, rowTop + m.rowHeight - 2);
        ctx.stroke();

        // Left gutter 1-indexed coordinate (tabular-nums)
        ctx.font = `500 11px ${FONT_MONO}`;
        ctx.fillStyle = t.textMuted;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(
          (rowStartBp + 1).toLocaleString("en-US"),
          m.gutterWidth - 16,
          rowTop + m.topStrandY + 8
        );

        // 5' / 3' strand markers in gutter
        ctx.font = `600 9px ${FONT_MONO}`;
        ctx.fillStyle = withAlpha(t.textMuted, 0.72);
        ctx.fillText("5'", m.gutterWidth - 16, rowTop + m.rulerY + 6);
        if (p.tracks.complement) {
          ctx.fillText("3'", m.gutterWidth - 16, rowTop + m.bottomStrandY + 7);
        }

        // 1. Coordinate ruler ticks every 10 bp
        ctx.font = `400 9.5px ${FONT_MONO}`;
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        for (let col = 0; col < rowLen; col += 10) {
          const x = bpToRowX(col);
          ctx.fillStyle = t.textMuted;
          ctx.fillText(String(rowStartBp + col + 1), x, rowTop + m.rulerY + 11);
          ctx.strokeStyle = t.ringTick;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x + 0.5, rowTop + m.rulerY + 12);
          ctx.lineTo(x + 0.5, rowTop + m.topStrandY);
          ctx.stroke();
        }

        // 2. Selection highlight across bases in this row
        if (sel) {
          const bandTop = rowTop + m.topStrandY - 1;
          const bandH = p.tracks.complement ? 34 : 18;
          ctx.fillStyle = t.selectionFill;
          let runStart = -1;
          for (let col = 0; col <= rowLen; col++) {
            const inSel =
              col < rowLen && isBpInSelection(rowStartBp + col, sel, p.seqLength, isCircular);
            if (inSel && runStart === -1) {
              runStart = col;
            } else if (!inSel && runStart !== -1) {
              const x1 = bpToRowX(runStart);
              const x2 = bpToRowX(col - 1) + m.charWidth;
              ctx.fillRect(x1, bandTop, x2 - x1, bandH);
              ctx.fillStyle = t.selectionStroke;
              ctx.fillRect(x1, bandTop, x2 - x1, 1.5);
              ctx.fillStyle = t.selectionFill;
              runStart = -1;
            }
          }
        }

        // 3. Hover column crosshair highlight
        if (hoverRef.current) {
          const hBp = hoverRef.current.bp;
          if (hBp >= rowStartBp && hBp < rowEndBp) {
            const hx = bpToRowX(hBp - rowStartBp);
            ctx.fillStyle =
              t.mode === "dark" ? "rgba(255, 255, 255, 0.06)" : "rgba(15, 23, 42, 0.05)";
            ctx.fillRect(hx, rowTop + m.topStrandY - 1, m.charWidth, p.tracks.complement ? 34 : 18);
          }
        }

        // 4. Top Strand (5' -> 3') & Bottom Strand (3' -> 5') Monospace Nucleotides
        ctx.font = `600 12.5px ${FONT_MONO}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const topBaseMidY = rowTop + m.topStrandY + 9;
        const botBaseMidY = rowTop + m.bottomStrandY + 8;

        for (let col = 0; col < rowLen; col++) {
          const bp = rowStartBp + col;
          const base = p.seq[bp].toUpperCase();
          const cx = bpToRowX(col) + m.charWidth / 2;

          // Highlight variant position directly on DNA sequence
          const variant = p.tracks.alignments ? p.variantByPos.get(bp) : undefined;
          if (variant) {
            ctx.fillStyle = withAlpha(t.verificationErr, 0.25);
            ctx.fillRect(cx - m.charWidth / 2, rowTop + m.topStrandY, m.charWidth, 17);
          }

          ctx.fillStyle =
            t.bases[base as keyof typeof t.bases] ?? t.bases.N;
          ctx.fillText(base, cx, topBaseMidY);

          if (p.tracks.complement) {
            const comp = complementBase(base);
            ctx.fillStyle = withAlpha(
              t.bases[comp as keyof typeof t.bases] ?? t.bases.N,
              t.mode === "dark" ? 0.68 : 0.72
            );
            ctx.fillText(comp, cx, botBaseMidY);
          }
        }

        // 5. Restriction Enzyme Cleavage Glyphs (staggered top/bottom brackets + overhang!)
        if (m.enzymeHeight > 0) {
          let lastPillEndX = -Infinity;
          for (const site of p.visibleCutSites) {
            if (site.recognitionEnd <= rowStartBp || site.recognitionStart >= rowEndBp) {
              continue;
            }
            const sCol = Math.max(0, site.recognitionStart - rowStartBp);
            const eCol = Math.min(rowLen, site.recognitionEnd - rowStartBp);
            const recX1 = bpToRowX(sCol);
            const recX2 = bpToRowX(Math.max(sCol, eCol - 1)) + m.charWidth;
            const isUnique = (site.totalCutsForEnzyme ?? 1) === 1;
            const isBlocked = site.methylationBlocked;
            const strokeColor = isBlocked
              ? t.enzymeBlocked
              : isUnique
                ? t.selectionStroke
                : t.enzymeMulti;

            // Subtle recognition motif box tint
            ctx.fillStyle = withAlpha(strokeColor, t.mode === "dark" ? 0.14 : 0.1);
            ctx.fillRect(
              recX1,
              rowTop + m.topStrandY,
              recX2 - recX1,
              p.tracks.complement ? 33 : 17
            );

            // Staggered top/bottom cleavage bracket path
            const topInRow = site.topCut >= rowStartBp && site.topCut <= rowEndBp;
            const botInRow = site.bottomCut >= rowStartBp && site.bottomCut <= rowEndBp;
            if (topInRow && botInRow) {
              const topCol = site.topCut - rowStartBp;
              const botCol = site.bottomCut - rowStartBp;
              const topCutX =
                topCol < rowLen ? bpToRowX(topCol) : bpToRowX(rowLen - 1) + m.charWidth;
              const botCutX =
                botCol < rowLen ? bpToRowX(botCol) : bpToRowX(rowLen - 1) + m.charWidth;
              const yTop = rowTop + m.topStrandY - 2;
              const yMid = rowTop + m.topStrandY + 17;
              const yBot = p.tracks.complement ? rowTop + m.bottomStrandY + 16 : yMid + 4;

              ctx.save();
              ctx.strokeStyle = strokeColor;
              ctx.lineWidth = isUnique ? 1.8 : 1.25;
              if (isBlocked) ctx.setLineDash([2, 2]);
              ctx.beginPath();
              ctx.moveTo(topCutX, yTop);
              ctx.lineTo(topCutX, yMid);
              ctx.lineTo(botCutX, yMid);
              ctx.lineTo(botCutX, yBot);
              ctx.stroke();

              // Small cleavage triangles on top & bottom
              ctx.setLineDash([]);
              ctx.fillStyle = strokeColor;
              ctx.beginPath();
              ctx.moveTo(topCutX, yTop + 4);
              ctx.lineTo(topCutX - 3, yTop - 1);
              ctx.lineTo(topCutX + 3, yTop - 1);
              ctx.closePath();
              ctx.fill();
              if (p.tracks.complement) {
                ctx.beginPath();
                ctx.moveTo(botCutX, yBot - 4);
                ctx.lineTo(botCutX - 3, yBot + 1);
                ctx.lineTo(botCutX + 3, yBot + 1);
                ctx.closePath();
                ctx.fill();
              }
              ctx.restore();
            }

            // Enzyme label pill above site
            const label = isBlocked ? `${site.enzymeName}*` : site.enzymeName;
            ctx.font = `${isUnique ? 600 : 500} 10px ${FONT_MONO}`;
            const pillW = ctx.measureText(label).width + 10;
            const pillX = Math.max(m.gutterWidth, Math.max(lastPillEndX + 4, recX1));
            const pillY = rowTop + m.enzymeY + 2;

            if (pillX + pillW <= width - 16) {
              traceRoundedRect(ctx, pillX, pillY, pillW, 15, 4);
              ctx.fillStyle = withAlpha(strokeColor, t.mode === "dark" ? 0.18 : 0.12);
              ctx.fill();
              ctx.strokeStyle = withAlpha(strokeColor, 0.55);
              ctx.lineWidth = 0.9;
              ctx.stroke();

              ctx.fillStyle = isBlocked
                ? t.enzymeBlocked
                : isUnique
                  ? t.enzymeUnique
                  : t.enzymeMulti;
              ctx.textAlign = "left";
              ctx.textBaseline = "middle";
              ctx.fillText(label, pillX + 5, pillY + 7.5);
              lastPillEndX = pillX + pillW;

              enzymeHits.push({
                id: `${site.enzymeName}@${site.topCut}`,
                x: pillX,
                y: pillY,
                width: pillW,
                height: 15,
                data: site,
              });
            }
          }
        }

        // 6. Amino Acid Translation Track (CDS-aligned, 3-frame, or 6-frame)
        if (m.translationLaneCount > 0) {
          const drawCodonBox = (
            startBp: number,
            codonStr: string,
            laneIndex: number,
            codonIndex: number,
            reverse: boolean
          ) => {
            const c0 = startBp - rowStartBp;
            const c2 = Math.min(rowLen - 1, c0 + 2);
            if (c0 < 0 || c0 >= rowLen) return;
            const x1 = bpToRowX(c0) + 0.5;
            const x2 = bpToRowX(c2) + m.charWidth - 0.5;
            const boxW = Math.max(m.charWidth, x2 - x1);
            const y = rowTop + m.translationY + laneIndex * m.translationLaneH;
            const h = m.translationLaneH - 2;

            const aa = translateCodon(reverse ? reverseComplement(codonStr) : codonStr);
            const bg = aa.isStart
              ? t.codonStartBg
              : aa.isStop
                ? t.codonStopBg
                : codonIndex % 2 === 0
                  ? t.codonBgEven
                  : t.codonBgOdd;
            const fg = aa.isStart
              ? t.codonStartText
              : aa.isStop
                ? t.codonStopText
                : t.codonText;

            traceRoundedRect(ctx, x1, y, boxW, h, 3);
            ctx.fillStyle = bg;
            ctx.fill();

            ctx.font = `600 ${p.tracks.aminoAcidFormat === "3-letter" ? 9 : 10}px ${FONT_MONO}`;
            ctx.fillStyle = fg;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            const text = p.tracks.aminoAcidFormat === "3-letter" ? aa.three : aa.one;
            ctx.fillText(text, x1 + boxW / 2, y + h / 2 + 0.5, boxW - 2);
          };

          if (p.tracks.translation === "cds") {
            for (const cds of p.cdsIntervals) {
              if (cds.end <= rowStartBp || cds.start >= rowEndBp) continue;
              const overlapStart = Math.max(cds.start, rowStartBp);
              const overlapEnd = Math.min(cds.end, rowEndBp);

              if (cds.strand === 1) {
                const firstCodonIdx = Math.floor((overlapStart - cds.start) / 3);
                for (
                  let bp = cds.start + firstCodonIdx * 3;
                  bp + 3 <= cds.end && bp < overlapEnd;
                  bp += 3
                ) {
                  if (bp < rowStartBp) continue;
                  const idx = Math.floor((bp - cds.start) / 3);
                  drawCodonBox(bp, p.seq.slice(bp, bp + 3), 0, idx, false);
                }
              } else {
                const rem = (cds.end - overlapStart) % 3;
                const firstBp = overlapStart + (rem === 0 ? 0 : rem - 3);
                for (let bp = Math.max(cds.start, firstBp); bp + 3 <= cds.end && bp < overlapEnd; bp += 3) {
                  if (bp < rowStartBp) continue;
                  const idx = Math.floor((cds.end - (bp + 3)) / 3);
                  drawCodonBox(bp, p.seq.slice(bp, bp + 3), 0, idx, true);
                }
              }
            }
          } else {
            const frames =
              p.tracks.translation === "frames_6"
                ? [
                    { offset: 0, rev: false, label: "+1" },
                    { offset: 1, rev: false, label: "+2" },
                    { offset: 2, rev: false, label: "+3" },
                    { offset: 0, rev: true, label: "-1" },
                    { offset: 1, rev: true, label: "-2" },
                    { offset: 2, rev: true, label: "-3" },
                  ]
                : [
                    { offset: 0, rev: false, label: "+1" },
                    { offset: 1, rev: false, label: "+2" },
                    { offset: 2, rev: false, label: "+3" },
                  ];

            frames.forEach((fr, laneIdx) => {
              // Frame label in left gutter
              ctx.font = `500 9px ${FONT_MONO}`;
              ctx.fillStyle = t.textMuted;
              ctx.textAlign = "right";
              ctx.textBaseline = "middle";
              ctx.fillText(
                fr.label,
                m.gutterWidth - 16,
                rowTop + m.translationY + laneIdx * m.translationLaneH + m.translationLaneH / 2
              );

              const firstMod = (rowStartBp - fr.offset) % 3;
              const startBp =
                firstMod === 0 ? rowStartBp : rowStartBp + (3 - ((firstMod + 3) % 3));
              for (let bp = startBp; bp + 3 <= p.seqLength && bp < rowEndBp; bp += 3) {
                const idx = Math.floor((bp - fr.offset) / 3);
                drawCodonBox(bp, p.seq.slice(bp, bp + 3), laneIdx, idx, fr.rev);
              }
            });
          }
        }

        // 7. Feature Bars & Directional Arrows
        if (m.featureLaneCount > 0) {
          for (const item of p.packedFeatures.items) {
            if (item.lane >= m.featureLaneCount) continue;
            if (item.end <= rowStartBp || item.start >= rowEndBp) continue;

            const feat = item.data;
            const sCol = Math.max(0, item.start - rowStartBp);
            const eCol = Math.min(rowLen, item.end - rowStartBp);
            const x1 = bpToRowX(sCol);
            const x2 = bpToRowX(Math.max(sCol, eCol - 1)) + m.charWidth;
            const w = Math.max(4, x2 - x1);
            const y = rowTop + m.featureY + item.lane * m.featureLaneH;
            const h = m.featureLaneH - 3;
            const color = getFeatureColor(feat, t);
            const isSelected = p.selectedFeatureId === feat.id;

            const hasLeftTip = feat.strand === -1 && item.start >= rowStartBp;
            const hasRightTip = feat.strand === 1 && item.end <= rowEndBp;
            const head = Math.min(8, w * 0.35);

            ctx.save();
            ctx.beginPath();
            if (hasRightTip) {
              ctx.moveTo(x1, y);
              ctx.lineTo(x1 + w - head, y);
              ctx.lineTo(x1 + w, y + h / 2);
              ctx.lineTo(x1 + w - head, y + h);
              ctx.lineTo(x1, y + h);
              ctx.closePath();
            } else if (hasLeftTip) {
              ctx.moveTo(x1 + head, y);
              ctx.lineTo(x1 + w, y);
              ctx.lineTo(x1 + w, y + h);
              ctx.lineTo(x1 + head, y + h);
              ctx.lineTo(x1, y + h / 2);
              ctx.closePath();
            } else {
              traceRoundedRect(ctx, x1, y, w, h, 3);
            }

            ctx.fillStyle = withAlpha(color, isSelected ? 0.96 : t.mode === "dark" ? 0.82 : 0.88);
            ctx.fill();
            if (isSelected) {
              ctx.strokeStyle = t.mode === "dark" ? "#FFFFFF" : "#0F172A";
              ctx.lineWidth = 1.5;
              ctx.stroke();
            }

            if (w >= 28) {
              ctx.font = `600 10px ${FONT_SANS}`;
              ctx.fillStyle = getContrastTextColor(color);
              ctx.textAlign = "left";
              ctx.textBaseline = "middle";
              ctx.fillText(feat.label || feat.name, x1 + (hasLeftTip ? head + 4 : 6), y + h / 2 + 0.5, w - 14);
            }
            ctx.restore();

            featureHits.push({ id: feat.id, x: x1, y, width: w, height: h, data: feat });
          }
        }

        // 8. Primer Binding Arrows (with mismatch markers & 5' flap indicator)
        if (m.primerHeight > 0) {
          for (const pr of p.construct.primers) {
            const pStart = Math.min(pr.start, pr.end);
            const pEnd = Math.max(pr.start, pr.end);
            if (pEnd <= rowStartBp || pStart >= rowEndBp) continue;

            const sCol = Math.max(0, pStart - rowStartBp);
            const eCol = Math.min(rowLen, pEnd - rowStartBp);
            const x1 = bpToRowX(sCol);
            const x2 = bpToRowX(Math.max(sCol, eCol - 1)) + m.charWidth;
            const y = rowTop + m.primerY + 7;
            const color = pr.color || t.primerDefault;

            ctx.save();
            ctx.strokeStyle = color;
            ctx.fillStyle = color;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x1, y);
            ctx.lineTo(x2, y);
            ctx.stroke();

            // Arrowhead on 3' end
            if (pr.strand === 1 && pEnd <= rowEndBp) {
              ctx.beginPath();
              ctx.moveTo(x2, y);
              ctx.lineTo(x2 - 6, y - 4);
              ctx.lineTo(x2 - 6, y + 4);
              ctx.closePath();
              ctx.fill();
            } else if (pr.strand === -1 && pStart >= rowStartBp) {
              ctx.beginPath();
              ctx.moveTo(x1, y);
              ctx.lineTo(x1 + 6, y - 4);
              ctx.lineTo(x1 + 6, y + 4);
              ctx.closePath();
              ctx.fill();
            }

            // 5' flap indicator
            if (pr.tailLength && pr.tailLength > 0) {
              const fiveAtStart = pr.strand === 1 && pStart >= rowStartBp;
              const fiveAtEnd = pr.strand === -1 && pEnd <= rowEndBp;
              if (fiveAtStart || fiveAtEnd) {
                const fx = fiveAtStart ? x1 : x2;
                const dir = fiveAtStart ? -1 : 1;
                ctx.beginPath();
                ctx.moveTo(fx, y);
                ctx.lineTo(fx + dir * 7, y + 5);
                ctx.strokeStyle = t.primerFlap;
                ctx.lineWidth = 1.5;
                ctx.setLineDash([2, 2]);
                ctx.stroke();
                ctx.setLineDash([]);
              }
            }

            // Check annealing base mismatches against construct template
            const tail = pr.tailLength ?? 0;
            const annealSeq =
              pr.strand === 1
                ? pr.sequence.slice(tail).toUpperCase()
                : reverseComplement(pr.sequence.slice(tail)).toUpperCase();
            for (let bp = Math.max(pStart, rowStartBp); bp < Math.min(pEnd, rowEndBp); bp++) {
              const idx = bp - pStart;
              if (idx >= 0 && idx < annealSeq.length && annealSeq[idx] !== p.seq[bp].toUpperCase()) {
                const mx = bpToRowX(bp - rowStartBp) + m.charWidth / 2;
                ctx.beginPath();
                ctx.arc(mx, y, 3, 0, Math.PI * 2);
                ctx.fillStyle = t.verificationErr;
                ctx.fill();
              }
            }

            ctx.font = `500 9.5px ${FONT_MONO}`;
            ctx.fillStyle = color;
            ctx.textAlign = "left";
            ctx.textBaseline = "bottom";
            ctx.fillText(pr.name, x1 + 4, y - 2, Math.max(20, x2 - x1 - 8));
            ctx.restore();

            primerHits.push({
              id: pr.id,
              x: x1,
              y: y - 7,
              width: Math.max(12, x2 - x1),
              height: 15,
              data: pr,
            });
          }
        }

        // 9. Alignment / Verification Read Tracks with SNP/Indel Diffs
        if (m.alignmentLaneCount > 0) {
          const recs = p.activeAlignments.slice(0, m.alignmentLaneCount);
          recs.forEach((rec, laneIdx) => {
            const coversRow = rec.wrapsOrigin
              ? rowEndBp > rec.refStart || rowStartBp < rec.refEnd
              : rec.refEnd > rowStartBp && rec.refStart < rowEndBp;
            if (!coversRow) return;

            const sCol = rec.wrapsOrigin
              ? rowStartBp >= rec.refStart
                ? 0
                : 0
              : Math.max(0, rec.refStart - rowStartBp);
            const eCol = rec.wrapsOrigin
              ? rowEndBp <= rec.refEnd
                ? rowLen
                : rowStartBp >= rec.refStart
                  ? rowLen
                  : Math.max(0, rec.refEnd - rowStartBp)
              : Math.min(rowLen, rec.refEnd - rowStartBp);
            if (eCol <= sCol) return;

            const x1 = bpToRowX(sCol);
            const x2 = bpToRowX(Math.max(sCol, eCol - 1)) + m.charWidth;
            const y = rowTop + m.alignmentY + laneIdx * m.alignmentLaneH;
            const h = m.alignmentLaneH - 4;

            traceRoundedRect(ctx, x1, y, Math.max(6, x2 - x1), h, 3);
            ctx.fillStyle = withAlpha(
              rec.passed ? t.verificationOk : t.verificationWarn,
              t.mode === "dark" ? 0.22 : 0.16
            );
            ctx.fill();
            ctx.strokeStyle = withAlpha(
              rec.passed ? t.verificationOk : t.verificationWarn,
              0.55
            );
            ctx.lineWidth = 0.9;
            ctx.stroke();

            // Read name in left gutter
            if (laneIdx === 0 || sCol === 0) {
              ctx.font = `500 8.5px ${FONT_MONO}`;
              ctx.fillStyle = rec.passed ? t.verificationOk : t.verificationWarn;
              ctx.textAlign = "left";
              ctx.textBaseline = "middle";
              ctx.fillText(
                `${rec.readName} (${rec.identityPercent.toFixed(1)}%)`,
                x1 + 5,
                y + h / 2,
                Math.max(24, x2 - x1 - 10)
              );
            }

            // SNP / Indel diffs on this read
            for (const v of rec.variants) {
              if (v.refPos < rowStartBp || v.refPos >= rowEndBp) continue;
              const vx = bpToRowX(v.refPos - rowStartBp);
              const vColor =
                v.type === "deletion"
                  ? t.verificationWarn
                  : v.type === "insertion"
                    ? "#A855F7"
                    : t.verificationErr;
              ctx.fillStyle = vColor;
              ctx.fillRect(vx, y, m.charWidth, h);
              ctx.font = `700 9.5px ${FONT_MONO}`;
              ctx.fillStyle = "#FFFFFF";
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              const glyph = v.type === "deletion" ? "−" : v.readBase.slice(0, 1) || "*";
              ctx.fillText(glyph, vx + m.charWidth / 2, y + h / 2 + 0.5);
            }
          });
        }
      }

      featureHitsRef.current = featureHits;
      enzymeHitsRef.current = enzymeHits;
      primerHitsRef.current = primerHits;

      // 10. Sleek Custom Vertical Scrollbar
      if (maxScroll > 0) {
        const trackX = width - 10;
        const trackY = 6;
        const trackH = Math.max(24, height - 12);
        const thumbH = Math.max(28, (height / totalHeight) * trackH);
        const thumbY = trackY + (sc.scrollTop / maxScroll) * (trackH - thumbH);

        traceRoundedRect(ctx, trackX, trackY, 6, trackH, 3);
        ctx.fillStyle =
          t.mode === "dark" ? "rgba(148, 163, 184, 0.10)" : "rgba(15, 23, 42, 0.08)";
        ctx.fill();

        traceRoundedRect(ctx, trackX, thumbY, 6, thumbH, 3);
        ctx.fillStyle =
          dragRef.current.mode === "scrollbar"
            ? t.selectionStroke
            : t.mode === "dark"
              ? "rgba(148, 163, 184, 0.42)"
              : "rgba(15, 23, 42, 0.30)";
        ctx.fill();

        scrollbarThumbRef.current = { x: trackX - 4, y: thumbY, w: 14, h: thumbH };
      } else {
        scrollbarThumbRef.current = null;
      }

      // 11. Hover Tooltip
      const hover = hoverRef.current;
      if (hover && dragRef.current.mode === "none") {
        if (hover.site) {
          const s = hover.site;
          const lines = [
            `${s.recognitionSeq} · cut ${s.topCut + 1}/${s.bottomCut + 1}`,
            `${s.overhang.type.replace("_", "' ")}${s.overhang.sequence ? ` overhang: ${s.overhang.sequence}` : " (blunt)"}`,
          ];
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
        } else if (hover.feature) {
          const f = hover.feature;
          const spans = getLinearFeatureSpans(f, p.seqLength);
          const totalLen = spans.reduce((acc, s) => acc + (s.end - s.start), 0);
          drawCanvasTooltip(
            ctx,
            t,
            width,
            height,
            hover.x,
            hover.y,
            f.name,
            [
              `${f.type} · ${f.strand === 1 ? "5'→3'" : f.strand === -1 ? "3'←5'" : "·"} · ${formatBp(totalLen)}`,
              `Pos ${(hover.bp + 1).toLocaleString()} (${p.seq[hover.bp]?.toUpperCase() ?? ""})`,
            ],
            getFeatureColor(f, t)
          );
        } else if (hover.primer) {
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
              pr.tm ? `Tm ${pr.tm.toFixed(1)}°C · ${pr.sequence.length} nt` : `${pr.sequence.length} nt`,
            ],
            pr.color || t.primerDefault
          );
        } else if (hover.variant) {
          const v = hover.variant;
          drawCanvasTooltip(
            ctx,
            t,
            width,
            height,
            hover.x,
            hover.y,
            `${v.type.toUpperCase()} at bp ${v.refPos + 1}`,
            [
              `${v.refBase} → ${v.readBase} · ${v.impact}${v.aaChange ? ` (${v.aaChange})` : ""}`,
              v.quality !== undefined ? `Phred Q${v.quality}` : v.featureName ?? "Reference diff",
            ],
            t.verificationErr
          );
        } else if (hover.bp >= 0 && hover.bp < p.seqLength) {
          const base = p.seq[hover.bp].toUpperCase();
          drawCanvasTooltip(
            ctx,
            t,
            width,
            height,
            hover.x,
            hover.y,
            `Position ${(hover.bp + 1).toLocaleString()}`,
            [`5' ${base} / 3' ${complementBase(base)}`],
            t.bases[base as keyof typeof t.bases] ?? t.bases.N
          );
        }
      }

      if (needsAnotherFrame) {
        rafIdRef.current = requestAnimationFrame(drawFrame);
      } else {
        lastFrameTsRef.current = 0;
      }
    }, [getBasesPerRow]);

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
      alignments,
      alignedReads,
      selection,
      selectedFeatureId,
      themeMode,
      tracks,
      basesPerRowProp,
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

    // Imperative handle: scrollToPosition(bp)
    const scrollToPosition = useCallback(
      (bp: number, behavior: "smooth" | "instant" = "smooth") => {
        const { width, height } = sizeRef.current;
        const basesPerRow = getBasesPerRow(width);
        const m = propsRef.current.rowMetrics;
        const clamped = clampBp(bp, Math.max(1, propsRef.current.seqLength));
        const { row } = bpToRowCol(clamped, basesPerRow);
        const targetTop = Math.max(0, row * m.rowHeight - height * 0.25);

        scrollRef.current.targetScrollTop = targetTop;
        if (behavior === "instant") {
          scrollRef.current.scrollTop = targetTop;
        }
        scheduleRender();
      },
      [getBasesPerRow, scheduleRender]
    );

    useImperativeHandle(
      ref,
      () => ({
        scrollToPosition,
        scrollToSelection: () => {
          const sel = activeSelectionRef.current;
          if (sel) scrollToPosition(sel.start, "smooth");
        },
        getVisibleRange: () => {
          const { width, height } = sizeRef.current;
          const basesPerRow = getBasesPerRow(width);
          const v = computeVirtualRowMetrics(
            propsRef.current.seqLength,
            basesPerRow,
            propsRef.current.rowMetrics.rowHeight,
            height,
            scrollRef.current.scrollTop,
            0
          );
          return { start: v.visibleBpStart, end: v.visibleBpEnd };
        },
      }),
      [getBasesPerRow, scrollToPosition]
    );

    // Wheel vertical scrolling
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        scrollRef.current.targetScrollTop += e.deltaY;
        scheduleRender();
      };
      canvas.addEventListener("wheel", onWheel, { passive: false });
      return () => canvas.removeEventListener("wheel", onWheel);
    }, [scheduleRender]);

    const pointToBp = useCallback(
      (x: number, y: number): number => {
        const { width } = sizeRef.current;
        const m = propsRef.current.rowMetrics;
        const basesPerRow = getBasesPerRow(width);
        const row = Math.max(0, Math.floor((y + scrollRef.current.scrollTop) / m.rowHeight));
        const col = pixelXToCol(x, m.gutterWidth, m.charWidth, basesPerRow, m.groupSize, m.groupGapPx);
        return rowColToBp(row, col, basesPerRow, propsRef.current.seqLength);
      },
      [getBasesPerRow]
    );

    const handlePointerDown = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        canvas.setPointerCapture(e.pointerId);

        // Scrollbar thumb drag
        const thumb = scrollbarThumbRef.current;
        if (thumb && x >= thumb.x && x <= thumb.x + thumb.w && y >= thumb.y && y <= thumb.y + thumb.h) {
          dragRef.current = {
            mode: "scrollbar",
            anchorBp: 0,
            scrollbarStartY: y,
            scrollbarStartTop: scrollRef.current.scrollTop,
            moved: true,
          };
          return;
        }

        const bp = pointToBp(x, y);
        dragRef.current = {
          mode: "select",
          anchorBp: bp,
          scrollbarStartY: y,
          scrollbarStartTop: scrollRef.current.scrollTop,
          moved: false,
        };
      },
      [pointToBp]
    );

    const handlePointerMove = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const drag = dragRef.current;

        if (drag.mode === "scrollbar") {
          const { width, height } = sizeRef.current;
          const m = propsRef.current.rowMetrics;
          const basesPerRow = getBasesPerRow(width);
          const totalRows = Math.ceil(propsRef.current.seqLength / basesPerRow);
          const totalHeight = totalRows * m.rowHeight;
          const maxScroll = Math.max(1, totalHeight - height);
          const trackH = Math.max(24, height - 12);
          const thumbH = Math.max(28, (height / totalHeight) * trackH);
          const dy = y - drag.scrollbarStartY;
          const scrollDelta = (dy / Math.max(1, trackH - thumbH)) * maxScroll;
          scrollRef.current.targetScrollTop = drag.scrollbarStartTop + scrollDelta;
          scrollRef.current.scrollTop = Math.max(0, Math.min(maxScroll, scrollRef.current.targetScrollTop));
          scheduleRender();
          return;
        }

        const bp = pointToBp(x, y);

        if (drag.mode === "select") {
          if (bp !== drag.anchorBp || Math.abs(y - drag.scrollbarStartY) > 3) {
            drag.moved = true;
          }
          if (drag.moved) {
            const s = Math.min(drag.anchorBp, bp);
            const en = Math.max(drag.anchorBp, bp) + 1;
            const nextSel: SequenceSelection = {
              start: s,
              end: Math.min(propsRef.current.seqLength, en),
              wrapsOrigin: false,
            };
            activeSelectionRef.current = nextSel;
            propsRef.current.onSelectionChange?.(nextSel);
            scheduleRender();
          }
          return;
        }

        // Idle hover
        const enz = hitTestRects(x, y, enzymeHitsRef.current, 1);
        const feat = hitTestRects(x, y, featureHitsRef.current, 1);
        const pr = hitTestRects(x, y, primerHitsRef.current, 2);
        const variant = propsRef.current.variantByPos.get(bp);

        hoverRef.current = {
          bp,
          x,
          y,
          site: enz?.data,
          feature: feat?.data,
          primer: pr?.data,
          variant,
        };

        if (bp !== lastHoverBpRef.current) {
          lastHoverBpRef.current = bp;
          propsRef.current.onHoverPositionChange?.(bp);
        }

        canvas.style.cursor = enz || feat || pr ? "pointer" : "text";
        scheduleRender();
      },
      [getBasesPerRow, pointToBp, scheduleRender]
    );

    const handlePointerUp = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const drag = dragRef.current;

        if (drag.mode === "select" && !drag.moved) {
          const enz = hitTestRects(x, y, enzymeHitsRef.current, 1);
          const feat = hitTestRects(x, y, featureHitsRef.current, 1);
          const pr = hitTestRects(x, y, primerHitsRef.current, 2);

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
        if (lastHoverBpRef.current !== null) {
          lastHoverBpRef.current = null;
          propsRef.current.onHoverPositionChange?.(null);
        }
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
          aria-label={`Double-stranded DNA sequence viewer for ${construct.name}`}
        />
      </div>
    );
  }
);
