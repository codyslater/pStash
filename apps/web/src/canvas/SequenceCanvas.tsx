/**
 * SequenceCanvas — 120fps Virtualized Retina HTML5 Canvas 2D double-stranded DNA viewer.
 *
 * Handles 100 kb–200 kb+ constructs with zero lag via O(1) viewport row virtualization,
 * binary-searched cut sites, precomputed complement colors & primer mismatches, and
 * ref-backed zero-lag trackpad scrolling + distance-clamped smooth jump glide.
 *
 * Tracks:
 * - 5'->3' top strand & 3'->5' complementary bottom strand in crisp 13px monospace
 * - Coordinate ruler every 10 bp + tabular-nums left gutter
 * - CDS-aligned, 3-frame, or 6-frame amino acid translation (handles row-wrapped codons)
 * - Restriction enzyme cleavage glyphs with split row-wrapping brackets & deduplicated pills
 * - Feature bars/arrows packed into non-overlapping lanes (origin-wrapping safe)
 * - Lane-packed primer binding arrows with 5' flap & precomputed base mismatch markers
 * - Alignment / sequencing verification read tracks with origin-wrapping & SNP/indel diffs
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
} from "@pstash/bio-core";
import {
  type CanvasThemeMode,
  type FontPreset,
  drawCanvasTooltip,
  getCanvasTheme,
  getContrastTextColor,
  getFeatureColor,
  setupRetinaCanvas,
  snapHairline,
  traceRoundedRect,
  truncateTextWithEllipsis,
  useCanvasFontPreset,
  useCanvasFontReady,
  useDevicePixelRatio,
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
  getFeatureCircularSpan,
  getLinearFeatureSpans,
  hitTestRects,
  normalizeCircularRange,
  packIntervalsIntoLanes,
  pixelXToCol,
  recomputeAnchoredScrollTop,
  reverseComplement,
  rowColToBp,
  translateCodon,
} from "./geometry";
import {
  computeFrameDtSec,
  createWheelGestureClassifier,
  damp,
  easeOutQuart,
  prefersReducedMotion,
} from "./motion";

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

export interface SequenceCanvasContextHit {
  bp: number;
  feature?: Feature;
  site?: CutSite;
  primer?: Primer;
}

export interface SequenceCanvasProps {
  construct: Construct;
  cutSites?: CutSite[];
  alignments?: AlignmentRecord[];
  alignedReads?: AlignmentResult[];
  selection?: SequenceSelection | null;
  selectedFeatureId?: string | null;
  theme?: CanvasThemeMode;
  fontPreset?: FontPreset;
  colorBlindSafe?: boolean;
  tracks?: Partial<SequenceTrackVisibility>;
  basesPerRow?: number;
  className?: string;
  onSelectionChange?: (selection: SequenceSelection | null) => void;
  onFeatureClick?: (feature: Feature) => void;
  onCutSiteClick?: (site: CutSite) => void;
  onPrimerClick?: (primer: Primer) => void;
  onHoverPositionChange?: (bp: number | null) => void;
  onContextMenuCanvas?: (
    e: React.MouseEvent<HTMLCanvasElement>,
    hit: SequenceCanvasContextHit | null
  ) => void;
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
  primerLaneCount: number;
  primerLaneH: number;
  alignmentY: number;
  alignmentLaneCount: number;
  alignmentLaneH: number;
  rowHeight: number;
}

interface ScrollState {
  scrollTop: number;
  targetScrollTop: number;
  glideActive: boolean;
  glideStartTs: number;
  glideFrom: number;
  glideTo: number;
  glideDurationMs: number;
}

interface DragState {
  mode: "none" | "select" | "scrollbar";
  anchorBp: number;
  scrollbarStartY: number;
  scrollbarStartTop: number;
  lastPointerX: number;
  lastPointerY: number;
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

export interface CdsInterval {
  feature: Feature;
  start: number;
  end: number;
  strand: 1 | -1;
  wrapsOrigin?: boolean;
  wrapSegment?: "tail" | "head";
  tailBases?: number;
  headBases?: number;
  tailStart?: number;
  headEnd?: number;
  tailLength?: number;
  headLength?: number;
}

export interface CdsRowCodon {
  startBp: number;
  codonStr: string;
  aminoAcid: ReturnType<typeof translateCodon>;
  codonIndex: number;
  reverse: boolean;
  basesInRow: number;
  isCrossOrigin: boolean;
}

/**
 * Builds linear CDS intervals (with explicit `tailBases` and `headBases` for
 * circular origin-wrapping features) for CDS-aligned translation tracks.
 */
export function buildCdsIntervals(
  features: readonly Feature[],
  topology: Construct["topology"],
  seqLength: number,
): CdsInterval[] {
  const list: CdsInterval[] = [];
  for (const f of features) {
    if (f.type !== "CDS" && f.type !== "gene" && f.type !== "reporter") continue;
    const strand: 1 | -1 = f.strand === -1 ? -1 : 1;
    const spans = getLinearFeatureSpans(f, seqLength);
    const wrapsOrigin =
      topology === "circular" &&
      spans.length === 2 &&
      spans[0].end === seqLength &&
      spans[1].start === 0;
    if (wrapsOrigin) {
      const tailLen = spans[0].end - spans[0].start;
      const headLen = spans[1].end;
      const tailBases =
        strand === 1 ? tailLen % 3 : headLen % 3 > 0 ? 3 - (headLen % 3) : 0;
      const headBases =
        strand === 1 ? (tailBases > 0 ? 3 - tailBases : 0) : headLen % 3;
      const common = {
        feature: f,
        strand,
        wrapsOrigin: true as const,
        tailBases,
        headBases,
        tailStart: spans[0].start,
        headEnd: spans[1].end,
        tailLength: tailLen,
        headLength: headLen,
      };
      list.push({
        ...common,
        start: spans[0].start,
        end: spans[0].end,
        wrapSegment: "tail",
      });
      list.push({
        ...common,
        start: spans[1].start,
        end: spans[1].end,
        wrapSegment: "head",
      });
    } else {
      for (const span of spans) {
        list.push({ feature: f, start: span.start, end: span.end, strand });
      }
    }
  }
  return list;
}

function countCodonBasesInRow(startBp: number, rowStartBp: number, rowEndBp: number): number {
  const rowLen = rowEndBp - rowStartBp;
  if (rowLen <= 0) return 0;
  const rawC0 = startBp - rowStartBp;
  const rawC2 = rawC0 + 2;
  if (rawC2 < 0 || rawC0 >= rowLen) return 0;
  return Math.min(rowLen - 1, rawC2) - Math.max(0, rawC0) + 1;
}

/**
 * Computes all CDS codons intersecting `[rowStartBp, rowEndBp)` in 5'->3' reading frame,
 * handling both `+1` and `-1` circular origin-wrapping CDSs without duplicating
 * cross-origin bridging codons on single-row constructs.
 */
export function computeCdsRowCodons(
  cdsIntervals: readonly CdsInterval[],
  seq: string,
  seqLength: number,
  rowStartBp: number,
  rowEndBp: number,
): CdsRowCodon[] {
  const codons: CdsRowCodon[] = [];
  if (seqLength <= 0 || rowEndBp <= rowStartBp) return codons;

  const pushCodon = (
    startBp: number,
    codonStr: string,
    codonIndex: number,
    reverse: boolean,
    isCrossOrigin: boolean,
  ) => {
    if (codonStr.length !== 3) return;
    const basesInRow = countCodonBasesInRow(startBp, rowStartBp, rowEndBp);
    if (basesInRow <= 0) return;
    codons.push({
      startBp,
      codonStr,
      aminoAcid: translateCodon(reverse ? reverseComplement(codonStr) : codonStr),
      codonIndex,
      reverse,
      basesInRow,
      isCrossOrigin,
    });
  };

  for (const cds of cdsIntervals) {
    if (cds.end <= rowStartBp || cds.start >= rowEndBp) continue;
    const overlapStart = Math.max(cds.start, rowStartBp);
    const overlapEnd = Math.min(cds.end, rowEndBp);
    const tailBases = cds.tailBases ?? 0;
    const headBases = cds.headBases ?? 0;
    const isTailSeg = cds.wrapSegment ? cds.wrapSegment === "tail" : cds.end === seqLength;
    const isHeadSeg = cds.wrapSegment ? cds.wrapSegment === "head" : cds.start === 0;

    if (cds.strand === 1) {
      const segPhaseOffset = cds.wrapsOrigin && isHeadSeg ? headBases : 0;
      const anchorStart = cds.start + segPhaseOffset;
      const baseCodonIdx =
        cds.wrapsOrigin && isHeadSeg ? Math.ceil((cds.tailLength ?? 0) / 3) : 0;
      const firstCodonIdx = Math.max(0, Math.floor((overlapStart - anchorStart) / 3));
      const startBpLoop = anchorStart + firstCodonIdx * 3;
      const backBp =
        startBpLoop - 3 >= anchorStart && startBpLoop > rowStartBp
          ? startBpLoop - 3
          : startBpLoop;
      for (let bp = backBp; bp + 3 <= cds.end && bp < overlapEnd; bp += 3) {
        if (bp + 3 <= rowStartBp) continue;
        const idx = baseCodonIdx + Math.floor((bp - anchorStart) / 3);
        pushCodon(bp, seq.slice(bp, bp + 3), idx, false, false);
      }

      if (cds.wrapsOrigin && tailBases > 0 && headBases > 0 && seqLength >= 3) {
        const originStart = seqLength - tailBases;
        if (
          cds.tailStart !== undefined &&
          cds.headEnd !== undefined &&
          originStart >= cds.tailStart &&
          headBases <= cds.headEnd
        ) {
          const crossCodon = seq.slice(originStart) + seq.slice(0, headBases);
          const idx = Math.floor((originStart - cds.tailStart) / 3);
          if (isTailSeg && rowEndBp === seqLength && tailBases >= 2) {
            pushCodon(originStart, crossCodon, idx, false, true);
          } else if (isHeadSeg && rowStartBp === 0 && headBases >= 2) {
            pushCodon(-tailBases, crossCodon, idx, false, true);
          }
        }
      }
    } else {
      const effectiveEnd =
        cds.wrapsOrigin && isTailSeg ? seqLength - tailBases : cds.end;
      const baseCodonIdx =
        cds.wrapsOrigin && isTailSeg ? Math.ceil((cds.headLength ?? 0) / 3) : 0;
      const rem = (((effectiveEnd - overlapStart) % 3) + 3) % 3;
      const alignedStart = overlapStart + rem;
      const backBp =
        alignedStart - 3 >= cds.start && alignedStart > rowStartBp
          ? alignedStart - 3
          : alignedStart;
      for (
        let bp = Math.max(cds.start, backBp);
        bp + 3 <= effectiveEnd && bp < overlapEnd;
        bp += 3
      ) {
        if (bp + 3 <= rowStartBp) continue;
        const idx = baseCodonIdx + Math.floor((effectiveEnd - (bp + 3)) / 3);
        pushCodon(bp, seq.slice(bp, bp + 3), idx, true, false);
      }

      if (cds.wrapsOrigin && tailBases > 0 && headBases > 0 && seqLength >= 3) {
        const originStart = seqLength - tailBases;
        if (
          cds.tailStart !== undefined &&
          cds.headEnd !== undefined &&
          originStart >= cds.tailStart &&
          headBases <= cds.headEnd
        ) {
          const crossCodon = seq.slice(originStart) + seq.slice(0, headBases);
          const idx = Math.floor(cds.headEnd / 3);
          if (isTailSeg && rowEndBp === seqLength && tailBases >= 2) {
            pushCodon(originStart, crossCodon, idx, true, true);
          } else if (isHeadSeg && rowStartBp === 0 && headBases >= 2) {
            pushCodon(-tailBases, crossCodon, idx, true, true);
          }
        }
      }
    }
  }

  return codons;
}

interface IndexedCutSite {
  site: CutSite;
  segStart: number;
  segEnd: number;
  wrapsOrigin: boolean;
  showPill: boolean;
  minPos: number;
  maxPos: number;
}

interface PrecomputedPrimer {
  primer: Primer;
  start: number;
  end: number;
  lane: number;
  isStartSegment: boolean;
  isEndSegment: boolean;
  mismatchBps: number[];
}

/** Binary searches first index in sorted `sites` where `maxPos >= rowStartBp`. */
function lowerBoundCutSites(sites: IndexedCutSite[], rowStartBp: number): number {
  let lo = 0;
  let hi = sites.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    // Note: sites are sorted by minPos; maxSpan is at most ~30bp so back up slightly
    if (sites[mid].minPos < rowStartBp - 48) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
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
      fontPreset,
      colorBlindSafe = false,
      tracks: tracksProp,
      basesPerRow: basesPerRowProp,
      className = "",
      onSelectionChange,
      onFeatureClick,
      onCutSiteClick,
      onPrimerClick,
      onHoverPositionChange,
      onContextMenuCanvas,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const sizeRef = useRef({ width: 760, height: 520 });
    const rafIdRef = useRef<number | null>(null);
    const lastFrameTsRef = useRef<number>(0);

    const scrollRef = useRef<ScrollState>({
      scrollTop: 0,
      targetScrollTop: 0,
      glideActive: false,
      glideStartTs: -1,
      glideFrom: 0,
      glideTo: 0,
      glideDurationMs: 260,
    });
    const pulseTargetRef = useRef<{ bp: number; startTs: number } | null>(null);

    const dragRef = useRef<DragState>({
      mode: "none",
      anchorBp: 0,
      scrollbarStartY: 0,
      scrollbarStartTop: 0,
      lastPointerX: 0,
      lastPointerY: 0,
      moved: false,
    });
    const hoverRef = useRef<HoverInfo | null>(null);
    const scrollbarHoveredRef = useRef<boolean>(false);
    const lastHoverBpRef = useRef<number | null>(null);
    const activeSelectionRef = useRef<SequenceSelection | null>(selection);
    const pendingSelectionRef = useRef<{ hasPending: boolean; sel: SequenceSelection | null }>({
      hasPending: false,
      sel: null,
    });
    const selectionEmitRafRef = useRef<number | null>(null);
    const wheelClassifierRef = useRef(createWheelGestureClassifier());
    const lastLayoutRef = useRef<{
      constructId: string;
      basesPerRow: number;
      rowHeight: number;
    } | null>(null);

    const featureHitsRef = useRef<RectHitTarget<Feature>[]>([]);
    const enzymeHitsRef = useRef<RectHitTarget<CutSite>[]>([]);
    const primerHitsRef = useRef<RectHitTarget<Primer>[]>([]);
    const scrollbarThumbRef = useRef<{
      x: number;
      y: number;
      w: number;
      h: number;
      trackY: number;
      trackH: number;
      maxScroll: number;
    } | null>(null);

    useEffect(() => {
      if (dragRef.current.mode !== "select") {
        activeSelectionRef.current = selection;
      }
    }, [selection]);

    // Reset scroll & clear jump pulse when construct switches
    useEffect(() => {
      scrollRef.current = {
        scrollTop: 0,
        targetScrollTop: 0,
        glideActive: false,
        glideStartTs: -1,
        glideFrom: 0,
        glideTo: 0,
        glideDurationMs: 260,
      };
      pulseTargetRef.current = null;
      hoverRef.current = null;
    }, [construct.id]);

    const tracks: SequenceTrackVisibility = useMemo(
      () => ({ ...DEFAULT_SEQUENCE_TRACKS, ...tracksProp }),
      [tracksProp]
    );

    const activeFontPreset = useCanvasFontPreset(fontPreset);
    const theme = useMemo(
      () => getCanvasTheme(themeMode, { colorBlindSafe, fontPreset: activeFontPreset }),
      [themeMode, colorBlindSafe, activeFontPreset]
    );
    const seq = construct.sequence;
    const seqLength = seq.length;
    const activeAlignments = alignments ?? construct.alignments ?? [];

    // Precompute CDS intervals for CDS-aligned translation mode (including circular origin boundary metadata!)
    const cdsIntervals = useMemo<CdsInterval[]>(
      () => buildCdsIntervals(construct.features, construct.topology, seqLength),
      [construct.features, construct.topology, seqLength]
    );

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

    // Precompute lane-packed primers AND mismatch bp indices (splits origin-wrapping primers cleanly!)
    const precomputedPrimers = useMemo<{ items: PrecomputedPrimer[]; laneCount: number }>(() => {
      if (!tracks.primers || construct.primers.length === 0) {
        return { items: [], laneCount: 0 };
      }
      const primerSpans: Array<{
        id: string;
        start: number;
        end: number;
        priority: number;
        data: {
          primer: Primer;
          annealOffset: number;
          isStartSegment: boolean;
          isEndSegment: boolean;
        };
      }> = [];

      for (const pr of construct.primers) {
        if (construct.topology === "circular" && pr.start > pr.end && seqLength > 0) {
          const tailLen = seqLength - pr.start;
          primerSpans.push({
            id: `${pr.id}:0`,
            start: pr.start,
            end: seqLength,
            priority: 1,
            data: { primer: pr, annealOffset: 0, isStartSegment: true, isEndSegment: false },
          });
          if (pr.end > 0) {
            primerSpans.push({
              id: `${pr.id}:1`,
              start: 0,
              end: pr.end,
              priority: 1,
              data: { primer: pr, annealOffset: tailLen, isStartSegment: false, isEndSegment: true },
            });
          }
        } else {
          const s = Math.min(pr.start, pr.end);
          const e = Math.max(pr.start, pr.end);
          primerSpans.push({
            id: pr.id,
            start: s,
            end: e,
            priority: 1,
            data: { primer: pr, annealOffset: 0, isStartSegment: true, isEndSegment: true },
          });
        }
      }

      const packed = packIntervalsIntoLanes(primerSpans, Math.max(1, seqLength), {
        circular: false,
        minGapBp: 2,
        maxLanes: 3,
      });

      const upperSeq = seq.toUpperCase();
      const items: PrecomputedPrimer[] = packed.items.map((item) => {
        const { primer: pr, annealOffset, isStartSegment, isEndSegment } = item.data;
        const tail = pr.tailLength ?? 0;
        const annealSeq =
          pr.strand === 1
            ? pr.sequence.slice(tail).toUpperCase()
            : reverseComplement(pr.sequence.slice(tail)).toUpperCase();
        const mismatchBps: number[] = [];
        for (let bp = item.start; bp < Math.min(item.end, seqLength); bp++) {
          const idx = annealOffset + (bp - item.start);
          if (idx >= 0 && idx < annealSeq.length && annealSeq[idx] !== upperSeq[bp]) {
            mismatchBps.push(bp);
          }
        }
        return {
          primer: pr,
          start: item.start,
          end: item.end,
          lane: item.lane,
          isStartSegment,
          isEndSegment,
          mismatchBps,
        };
      });

      return { items, laneCount: packed.laneCount };
    }, [construct.primers, construct.topology, seq, seqLength, tracks.primers]);

    // Precompute sorted visible cut sites indexed for binary search per row (splits origin-wrapping recognition motifs!)
    const indexedCutSites = useMemo<IndexedCutSite[]>(() => {
      if (!tracks.enzymes || cutSites.length === 0) return [];
      const list = tracks.uniqueCuttersOnly
        ? cutSites.filter((s) => (s.totalCutsForEnzyme ?? 1) === 1)
        : cutSites;
      const entries: IndexedCutSite[] = [];
      for (const site of list) {
        if (site.recognitionStart > site.recognitionEnd && seqLength > 0) {
          entries.push({
            site,
            segStart: site.recognitionStart,
            segEnd: seqLength,
            wrapsOrigin: true,
            showPill: true,
            minPos: site.topCut >= site.recognitionStart
              ? Math.min(site.recognitionStart, site.topCut)
              : site.recognitionStart,
            maxPos: seqLength,
          });
          if (site.recognitionEnd > 0) {
            entries.push({
              site,
              segStart: 0,
              segEnd: site.recognitionEnd,
              wrapsOrigin: true,
              showPill: false,
              minPos: 0,
              maxPos: Math.max(
                site.recognitionEnd,
                site.topCut <= site.recognitionEnd ? site.topCut : 0,
                site.bottomCut <= site.recognitionEnd ? site.bottomCut : 0,
              ),
            });
          }
        } else {
          entries.push({
            site,
            segStart: site.recognitionStart,
            segEnd: site.recognitionEnd,
            wrapsOrigin: false,
            showPill: true,
            minPos: Math.min(site.recognitionStart, site.topCut, site.bottomCut),
            maxPos: Math.max(site.recognitionEnd, site.topCut, site.bottomCut),
          });
        }
      }
      return entries.sort((a, b) => a.minPos - b.minPos);
    }, [cutSites, seqLength, tracks.enzymes, tracks.uniqueCuttersOnly]);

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

    // Compute fixed per-row vertical layout metrics (crisp 13px nucleotides, >=10.5px micro-labels)
    const rowMetrics = useMemo<RowLayoutMetrics>(() => {
      const gutterWidth = Math.max(60, String(Math.max(1, seqLength)).length * 8 + 28);
      const charWidth = 9.6;
      const groupSize = 10;
      const groupGapPx = 8;

      let cursorY = 8;
      const enzymeHeight = tracks.enzymes && indexedCutSites.length > 0 ? 23 : 0;
      const enzymeY = cursorY;
      cursorY += enzymeHeight;

      const rulerY = cursorY;
      cursorY += 16;

      const topStrandY = cursorY;
      cursorY += 19;

      const bottomStrandY = cursorY;
      if (tracks.complement) cursorY += 17;

      const translationY = cursorY + 2;
      let translationLaneCount = 0;
      let translationLaneH = 18;
      if (tracks.translation === "cds") {
        translationLaneCount = cdsIntervals.length > 0 ? 1 : 0;
      } else if (tracks.translation === "frames_forward") {
        translationLaneCount = 3;
      } else if (tracks.translation === "frames_6") {
        translationLaneCount = 6;
        translationLaneH = 16;
      }
      if (translationLaneCount > 0) {
        cursorY += 2 + translationLaneCount * translationLaneH;
      }

      const featureY = cursorY + 4;
      const featureLaneCount =
        tracks.features && packedFeatures.laneCount > 0
          ? Math.min(3, packedFeatures.laneCount)
          : 0;
      const featureLaneH = 18;
      if (featureLaneCount > 0) {
        cursorY += 4 + featureLaneCount * featureLaneH;
      }

      const primerY = cursorY + 3;
      const primerLaneCount = precomputedPrimers.laneCount;
      const primerLaneH = 18;
      if (primerLaneCount > 0) {
        cursorY += 3 + primerLaneCount * primerLaneH;
      }

      // Only reserve alignment height for actually rendered activeAlignments (no wasted empty gap!)
      const alignmentY = cursorY + 3;
      const alignmentLaneCount =
        tracks.alignments && activeAlignments.length > 0
          ? Math.min(3, activeAlignments.length)
          : 0;
      const alignmentLaneH = 17;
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
        primerLaneCount,
        primerLaneH,
        alignmentY,
        alignmentLaneCount,
        alignmentLaneH,
        rowHeight,
      };
    }, [
      seqLength,
      tracks,
      indexedCutSites.length,
      cdsIntervals.length,
      packedFeatures.laneCount,
      precomputedPrimers.laneCount,
      activeAlignments.length,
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
      precomputedPrimers,
      indexedCutSites,
      activeAlignments,
      variantByPos,
      selectedFeatureId,
      onSelectionChange,
      onFeatureClick,
      onCutSiteClick,
      onPrimerClick,
      onHoverPositionChange,
      onContextMenuCanvas,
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
      precomputedPrimers,
      indexedCutSites,
      activeAlignments,
      variantByPos,
      selectedFeatureId,
      onSelectionChange,
      onFeatureClick,
      onCutSiteClick,
      onPrimerClick,
      onHoverPositionChange,
      onContextMenuCanvas,
    };

    // Frame-coalesced selection sync during drag + immediate commit on release (M4)
    const emitThrottledSelection = useCallback((sel: SequenceSelection | null, immediate = false) => {
      if (immediate) {
        if (selectionEmitRafRef.current !== null) {
          cancelAnimationFrame(selectionEmitRafRef.current);
          selectionEmitRafRef.current = null;
        }
        pendingSelectionRef.current = { hasPending: false, sel: null };
        propsRef.current.onSelectionChange?.(sel);
        return;
      }
      pendingSelectionRef.current = { hasPending: true, sel };
      if (selectionEmitRafRef.current === null) {
        selectionEmitRafRef.current = requestAnimationFrame(() => {
          selectionEmitRafRef.current = null;
          if (pendingSelectionRef.current.hasPending) {
            const next = pendingSelectionRef.current.sel;
            pendingSelectionRef.current = { hasPending: false, sel: null };
            propsRef.current.onSelectionChange?.(next);
          }
        });
      }
    }, []);

    const pointToBp = useCallback(
      (x: number, y: number): number => {
        const { width } = sizeRef.current;
        const m = propsRef.current.rowMetrics;
        const basesPerRow = getBasesPerRow(width);
        const row = Math.max(0, Math.floor((y + scrollRef.current.scrollTop) / m.rowHeight));
        const col = pixelXToCol(
          x,
          m.gutterWidth,
          m.charWidth,
          basesPerRow,
          m.groupSize,
          m.groupGapPx
        );
        return rowColToBp(row, col, basesPerRow, propsRef.current.seqLength);
      },
      [getBasesPerRow]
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

        const p = propsRef.current;
        const t = p.theme;
        const m = p.rowMetrics;
        const basesPerRow = getBasesPerRow(width);
        const totalRows = p.seqLength <= 0 ? 0 : Math.ceil(p.seqLength / basesPerRow);
        const totalHeight = totalRows * m.rowHeight;
        const maxScroll = Math.max(0, totalHeight - height);

        const sc = scrollRef.current;
        let needsAnotherFrame = false;

        // Drag-selection edge auto-scroll
        const drag = dragRef.current;
        if (drag.mode === "select" && drag.moved && maxScroll > 0) {
          const edgeZone = 30;
          let autoVel = 0;
          if (drag.lastPointerY < edgeZone) {
            autoVel = -((edgeZone - Math.max(0, drag.lastPointerY)) / edgeZone) * 620;
          } else if (drag.lastPointerY > height - edgeZone) {
            autoVel =
              ((Math.min(height, drag.lastPointerY) - (height - edgeZone)) / edgeZone) * 620;
          }
          if (autoVel !== 0) {
            sc.glideActive = false;
            const prevTop = sc.scrollTop;
            const nextTop = Math.max(0, Math.min(maxScroll, sc.scrollTop + autoVel * dt));
            sc.scrollTop = nextTop;
            sc.targetScrollTop = nextTop;
            const curBp = pointToBp(drag.lastPointerX, drag.lastPointerY);
            const s = Math.min(drag.anchorBp, curBp);
            const en = Math.min(p.seqLength, Math.max(drag.anchorBp, curBp) + 1);
            const prevSel = activeSelectionRef.current;
            const nextSel: SequenceSelection = { start: s, end: en, wrapsOrigin: false };
            const selChanged =
              !prevSel || prevSel.start !== nextSel.start || prevSel.end !== nextSel.end;
            if (selChanged) {
              activeSelectionRef.current = nextSel;
              emitThrottledSelection(nextSel, false);
            }
            if (Math.abs(nextTop - prevTop) > 0.01 || selChanged) {
              needsAnotherFrame = true;
            }
          }
        }

        // Distance-clamped easeOutQuart glide OR standard frame-rate-independent smooth damping
        sc.targetScrollTop = Math.max(0, Math.min(maxScroll, sc.targetScrollTop));
        if (sc.glideActive) {
          if (prefersReducedMotion()) {
            sc.scrollTop = sc.targetScrollTop;
            sc.glideActive = false;
          } else {
            if (sc.glideStartTs < 0) sc.glideStartTs = frameNow;
            const elapsed = Math.max(0, frameNow - sc.glideStartTs);
            const rawT = Math.min(1, elapsed / sc.glideDurationMs);
            const eased = easeOutQuart(rawT);
            sc.scrollTop = sc.glideFrom + (sc.glideTo - sc.glideFrom) * eased;
            if (rawT < 1) {
              needsAnotherFrame = true;
            } else {
              sc.scrollTop = sc.glideTo;
              sc.targetScrollTop = sc.glideTo;
              sc.glideActive = false;
            }
          }
        } else {
          const dScroll = sc.targetScrollTop - sc.scrollTop;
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
        }

        // 600ms target row/base highlight pulse after scrollToPosition jump
        let pulseBp: number | null = null;
        let pulseAlpha = 0;
        if (pulseTargetRef.current) {
          if (prefersReducedMotion()) {
            pulseTargetRef.current = null;
          } else {
            if (pulseTargetRef.current.startTs < 0) {
              pulseTargetRef.current.startTs = frameNow;
            }
            const elapsed = Math.max(0, frameNow - pulseTargetRef.current.startTs);
            if (elapsed < 600) {
              pulseBp = pulseTargetRef.current.bp;
              pulseAlpha = 1 - easeOutQuart(elapsed / 600);
              needsAnotherFrame = true;
            } else {
              pulseTargetRef.current = null;
            }
          }
        }

        // Clear background
        ctx.fillStyle = t.bg;
        ctx.fillRect(0, 0, width, height);

        // Left gutter background band (snapped 1px hairline on 1x displays)
        const gutterLineX = snapHairline(m.gutterWidth - 8, dpr);
        ctx.fillStyle = t.bgElevated;
        ctx.fillRect(0, 0, m.gutterWidth - 8, height);
        ctx.strokeStyle = t.border;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(gutterLineX, 0);
        ctx.lineTo(gutterLineX, height);
        ctx.stroke();

        if (p.seqLength === 0) {
          ctx.font = `500 13px ${t.fontSans}`;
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

        // Hoist normalizeCircularRange OUTSIDE row loop -> O(1) intersection per row!
        const sel = activeSelectionRef.current;
        const isCircular = p.construct.topology === "circular";
        const selIntervals: Array<[number, number]> = [];
        if (sel) {
          const norm = normalizeCircularRange(
            sel.start,
            sel.end,
            p.seqLength,
            isCircular,
            sel.wrapsOrigin
          );
          if (norm.length > 0) {
            if (norm.wrapsOrigin) {
              selIntervals.push([norm.start, p.seqLength], [0, norm.end]);
            } else {
              selIntervals.push([norm.start, norm.end]);
            }
          }
        }

        const hover = hoverRef.current;
        const featureHits: RectHitTarget<Feature>[] = [];
        const enzymeHits: RectHitTarget<CutSite>[] = [];
        const primerHits: RectHitTarget<Primer>[] = [];

        const bpToRowX = (col: number) =>
          colToPixelX(col, m.gutterWidth, m.charWidth, m.groupSize, m.groupGapPx);

        const codonFont = `600 ${p.tracks.aminoAcidFormat === "3-letter" ? 10.5 : 10.5}px ${t.fontMono}`;

        // Render ONLY the visible virtual rows!
        for (let row = metrics.startRow; row <= metrics.endRow; row++) {
          const rowStartBp = row * basesPerRow;
          const rowEndBp = Math.min(p.seqLength, rowStartBp + basesPerRow);
          const rowLen = rowEndBp - rowStartBp;
          const rowTop = row * m.rowHeight - sc.scrollTop;

          // Subtle row separator hairline
          const sepY = snapHairline(rowTop + m.rowHeight - 2, dpr);
          ctx.strokeStyle = t.border;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(m.gutterWidth - 8, sepY);
          ctx.lineTo(width - 14, sepY);
          ctx.stroke();

          // Landing pulse highlight on target row & target base after scrollToPosition
          if (pulseBp !== null && pulseBp >= rowStartBp && pulseBp < rowEndBp && pulseAlpha > 0.01) {
            const pulseColor = t.mode === "dark" ? "#22D3EE" : "#4F46E5";
            ctx.fillStyle = withAlpha(pulseColor, 0.14 * pulseAlpha);
            ctx.fillRect(m.gutterWidth - 7, rowTop + 2, width - m.gutterWidth - 7, m.rowHeight - 6);
            const px = bpToRowX(pulseBp - rowStartBp);
            ctx.fillStyle = withAlpha(pulseColor, 0.35 * pulseAlpha);
            ctx.fillRect(
              px - 1,
              rowTop + m.topStrandY - 2,
              m.charWidth + 2,
              p.tracks.complement ? 38 : 21
            );
          }

          // Left gutter 1-indexed coordinate (tabular-nums)
          ctx.font = `500 11px ${t.fontMono}`;
          ctx.fillStyle = t.textMuted;
          ctx.textAlign = "right";
          ctx.textBaseline = "middle";
          ctx.fillText(
            (rowStartBp + 1).toLocaleString("en-US"),
            m.gutterWidth - 16,
            rowTop + m.topStrandY + 9
          );

          // 5' / 3' strand markers in gutter (>=10.5px readable!)
          ctx.font = `600 10.5px ${t.fontMono}`;
          ctx.fillStyle = t.textMuted;
          ctx.fillText("5'", m.gutterWidth - 16, rowTop + m.rulerY + 7);
          if (p.tracks.complement) {
            ctx.fillText("3'", m.gutterWidth - 16, rowTop + m.bottomStrandY + 8);
          }

          // 1. Coordinate ruler ticks every 10 bp
          ctx.font = `400 10.5px ${t.fontMono}`;
          ctx.textAlign = "left";
          ctx.textBaseline = "bottom";
          ctx.fillStyle = t.textMuted;
          ctx.strokeStyle = t.ringTick;
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let col = 0; col < rowLen; col += 10) {
            const x = bpToRowX(col);
            ctx.fillText(String(rowStartBp + col + 1), x, rowTop + m.rulerY + 12);
            const tx = snapHairline(x, dpr);
            ctx.moveTo(tx, rowTop + m.rulerY + 13);
            ctx.lineTo(tx, rowTop + m.topStrandY);
          }
          ctx.stroke();

          // 2. Selection highlight across bases in this row (O(1) interval intersection!)
          if (selIntervals.length > 0) {
            const bandTop = rowTop + m.topStrandY - 1;
            const bandH = p.tracks.complement ? 36 : 19;
            for (const [is, ie] of selIntervals) {
              const os = Math.max(rowStartBp, is);
              const oe = Math.min(rowEndBp, ie);
              if (oe <= os) continue;
              const x1 = bpToRowX(os - rowStartBp);
              const x2 = bpToRowX(oe - rowStartBp - 1) + m.charWidth;
              ctx.fillStyle = t.selectionFill;
              ctx.fillRect(x1, bandTop, x2 - x1, bandH);
              ctx.fillStyle = t.selectionStroke;
              ctx.fillRect(x1, bandTop, x2 - x1, 1.5);
            }
          }

          // 3. Hover column crosshair highlight
          if (hover && hover.bp >= rowStartBp && hover.bp < rowEndBp) {
            const hx = bpToRowX(hover.bp - rowStartBp);
            ctx.fillStyle =
              t.mode === "dark" ? "rgba(255, 255, 255, 0.06)" : "rgba(15, 23, 42, 0.05)";
            ctx.fillRect(
              hx,
              rowTop + m.topStrandY - 1,
              m.charWidth,
              p.tracks.complement ? 36 : 19
            );
          }

          // 4. Top Strand (5' -> 3') & Bottom Strand (3' -> 5') in crisp 13px monospace
          // Uses precomputed `t.basesComplement` (0.85 opacity) — zero per-frame withAlpha() allocations!
          ctx.font = `600 13px ${t.fontMono}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          const topBaseMidY = rowTop + m.topStrandY + 9.5;
          const botBaseMidY = rowTop + m.bottomStrandY + 8.5;

          // First pass: variant background cells + top strand bases
          for (let col = 0; col < rowLen; col++) {
            const bp = rowStartBp + col;
            const base = p.seq[bp].toUpperCase();
            const cx = bpToRowX(col) + m.charWidth / 2;

            const variant = p.tracks.alignments ? p.variantByPos.get(bp) : undefined;
            if (variant) {
              ctx.fillStyle = withAlpha(t.verificationErr, 0.25);
              ctx.fillRect(cx - m.charWidth / 2, rowTop + m.topStrandY, m.charWidth, 18);
            }

            ctx.fillStyle = t.bases[base as keyof typeof t.bases] ?? t.bases.N;
            ctx.fillText(base, cx, topBaseMidY);
          }

          // Second pass: complement strand (clean 0.85 precomputed colors, no fillStyle ping-pong)
          if (p.tracks.complement) {
            ctx.font = `500 13px ${t.fontMono}`;
            for (let col = 0; col < rowLen; col++) {
              const bp = rowStartBp + col;
              const comp = complementBase(p.seq[bp]);
              const cx = bpToRowX(col) + m.charWidth / 2;
              ctx.fillStyle =
                t.basesComplement[comp as keyof typeof t.basesComplement] ??
                t.basesComplement.N;
              ctx.fillText(comp, cx, botBaseMidY);
            }
          }

          // 5. Restriction Enzyme Cleavage Glyphs (binary-searched + row-wrapping split brackets + deduplicated pills!)
          if (m.enzymeHeight > 0) {
            let lastPillEndX = -Infinity;
            const startIdx = lowerBoundCutSites(p.indexedCutSites, rowStartBp);
            for (let idx = startIdx; idx < p.indexedCutSites.length; idx++) {
              const entry = p.indexedCutSites[idx];
              if (entry.minPos > rowEndBp) break;
              if (entry.maxPos < rowStartBp) continue;

              const site = entry.site;
              const isUnique = (site.totalCutsForEnzyme ?? 1) === 1;
              const isBlocked = site.methylationBlocked;
              const isHovered =
                hover?.site?.enzymeName === site.enzymeName &&
                hover?.site?.topCut === site.topCut;
              const strokeColor = isBlocked
                ? t.enzymeBlocked
                : isHovered
                  ? t.selectionStroke
                  : isUnique
                    ? t.selectionStroke
                    : t.enzymeMulti;

              // Subtle recognition motif box tint (clamped to this row & segment!)
              const recOverlapStart = Math.max(rowStartBp, entry.segStart);
              const recOverlapEnd = Math.min(rowEndBp, entry.segEnd);
              const sCol = Math.max(0, recOverlapStart - rowStartBp);
              const eCol = Math.min(rowLen, recOverlapEnd - rowStartBp);
              const recX1 = bpToRowX(sCol);
              const recX2 =
                eCol > sCol ? bpToRowX(eCol - 1) + m.charWidth : recX1 + m.charWidth;

              if (recOverlapEnd > recOverlapStart) {
                ctx.fillStyle = withAlpha(
                  strokeColor,
                  isHovered ? 0.24 : t.mode === "dark" ? 0.14 : 0.1
                );
                ctx.fillRect(
                  recX1,
                  rowTop + m.topStrandY,
                  recX2 - recX1,
                  p.tracks.complement ? 35 : 18
                );
              }

              // Staggered top/bottom cleavage bracket (supports BOTH same-row AND row/origin-wrapping cut sites!)
              const topInSegment =
                site.topCut >= entry.segStart &&
                (site.topCut < entry.segEnd ||
                  (site.topCut === entry.segEnd && entry.segEnd === p.seqLength));
              const botInSegment =
                site.bottomCut >= entry.segStart &&
                (site.bottomCut < entry.segEnd ||
                  (site.bottomCut === entry.segEnd && entry.segEnd === p.seqLength));
              const topInRow =
                topInSegment &&
                site.topCut >= rowStartBp &&
                (site.topCut < rowEndBp ||
                  (site.topCut === rowEndBp && rowEndBp === p.seqLength));
              const botInRow =
                botInSegment &&
                site.bottomCut >= rowStartBp &&
                (site.bottomCut < rowEndBp ||
                  (site.bottomCut === rowEndBp && rowEndBp === p.seqLength));

              if (topInRow || botInRow) {
                const rowLeftX = bpToRowX(0);
                const rowRightX = bpToRowX(rowLen - 1) + m.charWidth;
                const cutPosToX = (bpPos: number) => {
                  const col = bpPos - rowStartBp;
                  return col < rowLen ? bpToRowX(col) : rowRightX;
                };
                const yTop = rowTop + m.topStrandY - 2;
                const yMid = rowTop + m.topStrandY + 18;
                const yBot = p.tracks.complement ? rowTop + m.bottomStrandY + 17 : yMid + 4;

                ctx.save();
                ctx.strokeStyle = strokeColor;
                ctx.lineWidth = isHovered ? 2.2 : isUnique ? 1.8 : 1.25;
                if (isBlocked) ctx.setLineDash([2, 2]);

                if (topInRow && botInRow) {
                  const topCutX = cutPosToX(site.topCut);
                  const botCutX = cutPosToX(site.bottomCut);
                  ctx.beginPath();
                  ctx.moveTo(topCutX, yTop);
                  ctx.lineTo(topCutX, yMid);
                  ctx.lineTo(botCutX, yMid);
                  ctx.lineTo(botCutX, yBot);
                  ctx.stroke();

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
                } else if (topInRow) {
                  // Top cut on this row, bottom cut wraps to next (or previous) row / origin
                  const topCutX = cutPosToX(site.topCut);
                  const goesRight = entry.wrapsOrigin
                    ? site.bottomCut < site.topCut
                    : site.bottomCut > site.topCut;
                  const edgeX = goesRight ? rowRightX : rowLeftX;
                  ctx.beginPath();
                  ctx.moveTo(topCutX, yTop);
                  ctx.lineTo(topCutX, yMid);
                  ctx.lineTo(edgeX, yMid);
                  ctx.stroke();

                  ctx.setLineDash([]);
                  ctx.fillStyle = strokeColor;
                  ctx.beginPath();
                  ctx.moveTo(topCutX, yTop + 4);
                  ctx.lineTo(topCutX - 3, yTop - 1);
                  ctx.lineTo(topCutX + 3, yTop - 1);
                  ctx.closePath();
                  ctx.fill();
                } else if (botInRow) {
                  // Bottom cut on this row, top cut came from previous (or next) row / origin
                  const botCutX = cutPosToX(site.bottomCut);
                  const comesFromLeft = entry.wrapsOrigin
                    ? site.bottomCut < site.topCut
                    : site.bottomCut > site.topCut;
                  const edgeX = comesFromLeft ? rowLeftX : rowRightX;
                  ctx.beginPath();
                  ctx.moveTo(edgeX, yMid);
                  ctx.lineTo(botCutX, yMid);
                  ctx.lineTo(botCutX, yBot);
                  ctx.stroke();

                  if (p.tracks.complement) {
                    ctx.setLineDash([]);
                    ctx.fillStyle = strokeColor;
                    ctx.beginPath();
                    ctx.moveTo(botCutX, yBot - 4);
                    ctx.lineTo(botCutX - 3, yBot + 1);
                    ctx.lineTo(botCutX + 3, yBot + 1);
                    ctx.closePath();
                    ctx.fill();
                  }
                }
                ctx.restore();
              }

              // Draw enzyme label pill ONLY on the row where recognitionStart sits (zero duplicate pills!)
              const isPillRow =
                entry.showPill &&
                site.recognitionStart >= rowStartBp &&
                site.recognitionStart < rowEndBp;
              if (isPillRow) {
                const label = isBlocked ? `${site.enzymeName}*` : site.enzymeName;
                ctx.font = `${isUnique ? 600 : 500} 10.5px ${t.fontMono}`;
                const pillW = ctx.measureText(label).width + 10;
                const pillX = Math.max(m.gutterWidth, Math.max(lastPillEndX + 4, recX1));
                const pillY = rowTop + m.enzymeY + 2;

                if (pillX + pillW <= width - 16) {
                  traceRoundedRect(ctx, pillX, pillY, pillW, 16, 4);
                  ctx.fillStyle = withAlpha(
                    strokeColor,
                    isHovered ? 0.3 : t.mode === "dark" ? 0.18 : 0.12
                  );
                  ctx.fill();
                  ctx.strokeStyle = withAlpha(strokeColor, isHovered ? 0.95 : 0.55);
                  ctx.lineWidth = isHovered ? 1.3 : 0.9;
                  ctx.stroke();

                  ctx.fillStyle = isBlocked
                    ? t.enzymeBlocked
                    : isUnique
                      ? t.enzymeUnique
                      : t.enzymeMulti;
                  ctx.textAlign = "left";
                  ctx.textBaseline = "middle";
                  ctx.fillText(label, pillX + 5, pillY + 8);
                  lastPillEndX = pillX + pillW;

                  enzymeHits.push({
                    id: `${site.enzymeName}@${site.topCut}`,
                    x: pillX,
                    y: pillY,
                    width: pillW,
                    height: 16,
                    data: site,
                  });
                }
              }
            }
          }

          // 6. Amino Acid Translation Track (hoisted ctx.font + row-wrapped codon support!)
          if (m.translationLaneCount > 0) {
            ctx.font = codonFont;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";

            const drawCodonBox = (
              startBp: number,
              codonStr: string,
              laneIndex: number,
              codonIndex: number,
              reverse: boolean,
              precomputedAa?: ReturnType<typeof translateCodon>
            ) => {
              const rawC0 = startBp - rowStartBp;
              const rawC2 = rawC0 + 2;
              if (rawC2 < 0 || rawC0 >= rowLen) return;
              const c0 = Math.max(0, rawC0);
              const c2 = Math.min(rowLen - 1, rawC2);
              const basesInThisRow = c2 - c0 + 1;

              const x1 = bpToRowX(c0) + 0.5;
              const x2 = bpToRowX(c2) + m.charWidth - 0.5;
              const boxW = Math.max(m.charWidth, x2 - x1);
              const y = rowTop + m.translationY + laneIndex * m.translationLaneH;
              const h = m.translationLaneH - 2;

              const aa =
                precomputedAa ?? translateCodon(reverse ? reverseComplement(codonStr) : codonStr);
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

              // Render AA glyph on whichever row holds >= 2 bases of the codon (no duplicates, no missing wrapped codons!)
              if (basesInThisRow >= 2) {
                ctx.fillStyle = fg;
                const text =
                  p.tracks.aminoAcidFormat === "3-letter" && basesInThisRow === 3
                    ? aa.three
                    : aa.one;
                ctx.fillText(text, x1 + boxW / 2, y + h / 2 + 0.5);
              }
            };

            if (p.tracks.translation === "cds") {
              const rowCodons = computeCdsRowCodons(
                p.cdsIntervals,
                p.seq,
                p.seqLength,
                rowStartBp,
                rowEndBp,
              );
              for (const c of rowCodons) {
                drawCodonBox(c.startBp, c.codonStr, 0, c.codonIndex, c.reverse, c.aminoAcid);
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
                ctx.font = `500 10.5px ${t.fontMono}`;
                ctx.fillStyle = t.textMuted;
                ctx.textAlign = "right";
                ctx.fillText(
                  fr.label,
                  m.gutterWidth - 16,
                  rowTop + m.translationY + laneIdx * m.translationLaneH + m.translationLaneH / 2
                );

                ctx.font = codonFont;
                ctx.textAlign = "center";
                // For reverse strand frames (-1/-2/-3), anchor codons 5'->3' from seqLength backwards!
                const phase = fr.rev
                  ? (((p.seqLength - fr.offset) % 3) + 3) % 3
                  : fr.offset;
                const firstMod = (rowStartBp - phase) % 3;
                const alignedStart =
                  firstMod === 0 ? rowStartBp : rowStartBp + (3 - ((firstMod + 3) % 3));
                const loopStart =
                  alignedStart - 3 >= phase && alignedStart > rowStartBp
                    ? alignedStart - 3
                    : alignedStart;
                for (let bp = loopStart; bp + 3 <= p.seqLength && bp < rowEndBp; bp += 3) {
                  if (bp + 3 <= rowStartBp) continue;
                  const idx = fr.rev
                    ? Math.floor((p.seqLength - fr.offset - (bp + 3)) / 3)
                    : Math.floor((bp - phase) / 3);
                  drawCodonBox(bp, p.seq.slice(bp, bp + 3), laneIdx, idx, fr.rev);
                }
                if (
                  p.construct.topology === "circular" &&
                  phase > 0 &&
                  p.seqLength >= 3
                ) {
                  const tailBases = 3 - phase;
                  const originStart = p.seqLength - tailBases;
                  const crossCodon = p.seq.slice(originStart) + p.seq.slice(0, phase);
                  if (crossCodon.length === 3) {
                    if (rowEndBp === p.seqLength && tailBases >= 2) {
                      drawCodonBox(originStart, crossCodon, laneIdx, 0, fr.rev);
                    } else if (rowStartBp === 0 && phase >= 2) {
                      drawCodonBox(-tailBases, crossCodon, laneIdx, 0, fr.rev);
                    }
                  }
                }
              });
            }
          }

          // 7. Feature Bars & Directional Arrows (with hover highlight + WCAG contrast text + ellipsis!)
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
              const isHovered = hover?.feature?.id === feat.id;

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

              ctx.fillStyle = withAlpha(
                color,
                isSelected ? 0.98 : isHovered ? 0.95 : t.mode === "dark" ? 0.84 : 0.9
              );
              ctx.fill();
              if (isSelected || isHovered) {
                ctx.strokeStyle = isSelected
                  ? t.mode === "dark"
                    ? "#FFFFFF"
                    : "#0F172A"
                  : t.hoverGlow;
                ctx.lineWidth = isSelected ? 1.6 : 1.25;
                ctx.stroke();
              }

              if (w >= 28) {
                ctx.font = `600 10.5px ${t.fontSans}`;
                ctx.fillStyle = getContrastTextColor(color);
                ctx.textAlign = "left";
                ctx.textBaseline = "middle";
                const textStartX = x1 + (hasLeftTip ? head + 4 : 6);
                const textBudget = Math.max(0, w - (hasLeftTip ? head : 0) - (hasRightTip ? head : 0) - 10);
                if (textBudget >= 14) {
                  ctx.fillText(
                    truncateTextWithEllipsis(ctx, feat.label || feat.name, textBudget),
                    textStartX,
                    y + h / 2 + 0.5
                  );
                }
              }
              ctx.restore();

              featureHits.push({ id: feat.id, x: x1, y, width: w, height: h, data: feat });
            }
          }

          // 8. Lane-Packed Primer Binding Arrows (with precomputed mismatches + hover highlight!)
          if (m.primerLaneCount > 0) {
            for (const item of p.precomputedPrimers.items) {
              if (item.end <= rowStartBp || item.start >= rowEndBp) continue;
              const pr = item.primer;
              const sCol = Math.max(0, item.start - rowStartBp);
              const eCol = Math.min(rowLen, item.end - rowStartBp);
              const x1 = bpToRowX(sCol);
              const x2 = bpToRowX(Math.max(sCol, eCol - 1)) + m.charWidth;
              const y = rowTop + m.primerY + item.lane * m.primerLaneH + 9;
              const color = pr.color || t.primerDefault;
              const isHovered = hover?.primer?.id === pr.id;

              ctx.save();
              ctx.strokeStyle = color;
              ctx.fillStyle = color;
              ctx.lineWidth = isHovered ? 2.8 : 2;
              ctx.beginPath();
              ctx.moveTo(x1, y);
              ctx.lineTo(x2, y);
              ctx.stroke();

              if (pr.strand === 1 && item.isEndSegment && item.end <= rowEndBp) {
                ctx.beginPath();
                ctx.moveTo(x2, y);
                ctx.lineTo(x2 - 6, y - 4);
                ctx.lineTo(x2 - 6, y + 4);
                ctx.closePath();
                ctx.fill();
              } else if (pr.strand === -1 && item.isStartSegment && item.start >= rowStartBp) {
                ctx.beginPath();
                ctx.moveTo(x1, y);
                ctx.lineTo(x1 + 6, y - 4);
                ctx.lineTo(x1 + 6, y + 4);
                ctx.closePath();
                ctx.fill();
              }

              if (pr.tailLength && pr.tailLength > 0) {
                const fiveAtStart = pr.strand === 1 && item.isStartSegment && item.start >= rowStartBp;
                const fiveAtEnd = pr.strand === -1 && item.isEndSegment && item.end <= rowEndBp;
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

              // Precomputed mismatch markers (zero per-frame reverseComplement!)
              for (const bp of item.mismatchBps) {
                if (bp < rowStartBp || bp >= rowEndBp) continue;
                const mx = bpToRowX(bp - rowStartBp) + m.charWidth / 2;
                ctx.beginPath();
                ctx.arc(mx, y, 3, 0, Math.PI * 2);
                ctx.fillStyle = t.verificationErr;
                ctx.fill();
              }

              ctx.font = `${isHovered ? 600 : 500} 10.5px ${t.fontMono}`;
              ctx.fillStyle = color;
              ctx.textAlign = "left";
              ctx.textBaseline = "bottom";
              const nameBudget = Math.max(16, x2 - x1 - 8);
              ctx.fillText(truncateTextWithEllipsis(ctx, pr.name, nameBudget), x1 + 4, y - 2);
              ctx.restore();

              primerHits.push({
                id: pr.id,
                x: x1,
                y: y - 8,
                width: Math.max(12, x2 - x1),
                height: 16,
                data: pr,
              });
            }
          }

          // 9. Alignment / Verification Read Tracks (fixed origin-wrapping segments + >=10.5px text + WCAG mismatch fill!)
          if (m.alignmentLaneCount > 0) {
            const recs = p.activeAlignments.slice(0, m.alignmentLaneCount);
            recs.forEach((rec, laneIdx) => {
              const segs: Array<[number, number]> = rec.wrapsOrigin
                ? [
                    [rec.refStart, p.seqLength],
                    [0, rec.refEnd],
                  ]
                : [[rec.refStart, rec.refEnd]];

              const y = rowTop + m.alignmentY + laneIdx * m.alignmentLaneH;
              const h = m.alignmentLaneH - 3;

              for (const [segStart, segEnd] of segs) {
                if (segEnd <= rowStartBp || segStart >= rowEndBp) continue;
                const sCol = Math.max(0, segStart - rowStartBp);
                const eCol = Math.min(rowLen, segEnd - rowStartBp);
                if (eCol <= sCol) continue;

                const x1 = bpToRowX(sCol);
                const x2 = bpToRowX(Math.max(sCol, eCol - 1)) + m.charWidth;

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

                if (laneIdx === 0 || sCol === 0) {
                  ctx.font = `500 10.5px ${t.fontMono}`;
                  ctx.fillStyle = rec.passed ? t.verificationOk : t.verificationWarn;
                  ctx.textAlign = "left";
                  ctx.textBaseline = "middle";
                  const readText = `${rec.readName} (${rec.identityPercent.toFixed(1)}%)`;
                  const avail = Math.max(0, x2 - x1 - 10);
                  if (avail >= 24) {
                    ctx.fillText(
                      truncateTextWithEllipsis(ctx, readText, avail),
                      x1 + 5,
                      y + h / 2 + 0.5
                    );
                  }
                }
              }

              // SNP / Indel diffs on this read (using WCAG AA mismatchFill #E11D48 / #C84B00!)
              for (const v of rec.variants) {
                if (v.refPos < rowStartBp || v.refPos >= rowEndBp) continue;
                const vx = bpToRowX(v.refPos - rowStartBp);
                const vColor =
                  v.type === "deletion"
                    ? t.verificationWarn
                    : v.type === "insertion"
                      ? "#7C3AED"
                      : t.mismatchFill;
                ctx.fillStyle = vColor;
                ctx.fillRect(vx, y, m.charWidth, h);
                ctx.font = `700 10.5px ${t.fontMono}`;
                ctx.fillStyle = getContrastTextColor(vColor);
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

        // 10. Interactive Custom Vertical Scrollbar (hover highlight + track-click support!)
        if (maxScroll > 0) {
          const trackX = width - 10;
          const trackY = 6;
          const trackH = Math.max(24, height - 12);
          const thumbH = Math.max(28, (height / totalHeight) * trackH);
          const thumbY = trackY + (sc.scrollTop / maxScroll) * (trackH - thumbH);
          const sbActive = dragRef.current.mode === "scrollbar" || scrollbarHoveredRef.current;

          traceRoundedRect(ctx, trackX, trackY, 6, trackH, 3);
          ctx.fillStyle =
            t.mode === "dark"
              ? sbActive
                ? "rgba(148, 163, 184, 0.18)"
                : "rgba(148, 163, 184, 0.10)"
              : sbActive
                ? "rgba(15, 23, 42, 0.14)"
                : "rgba(15, 23, 42, 0.08)";
          ctx.fill();

          traceRoundedRect(ctx, trackX, thumbY, 6, thumbH, 3);
          ctx.fillStyle =
            dragRef.current.mode === "scrollbar"
              ? t.selectionStroke
              : scrollbarHoveredRef.current
                ? withAlpha(t.selectionStroke, 0.78)
                : t.mode === "dark"
                  ? "rgba(148, 163, 184, 0.44)"
                  : "rgba(15, 23, 42, 0.32)";
          ctx.fill();

          scrollbarThumbRef.current = {
            x: trackX - 4,
            y: thumbY,
            w: 14,
            h: thumbH,
            trackY,
            trackH,
            maxScroll,
          };
        } else {
          scrollbarThumbRef.current = null;
        }

        // 11. Hover Tooltip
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
      },
      [emitThrottledSelection, getBasesPerRow, pointToBp]
    );

    const scheduleRender = useCallback(() => {
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(drawFrame);
      }
    }, [drawFrame]);

    useDevicePixelRatio(scheduleRender);
    useCanvasFontReady(scheduleRender);

    // Preserve top visible base coordinate across pane width & track height changes (H3)
    const syncAnchoredScroll = useCallback(
      (nextWidth: number, nextHeight: number, nextRowHeight: number) => {
        if (nextWidth <= 0 || nextHeight <= 0) return;
        const nextBpr = getBasesPerRow(nextWidth);
        const constructId = propsRef.current.construct.id;
        const prev = lastLayoutRef.current;
        if (
          prev &&
          prev.constructId === constructId &&
          (prev.basesPerRow !== nextBpr || prev.rowHeight !== nextRowHeight)
        ) {
          const sc = scrollRef.current;
          const anchored = recomputeAnchoredScrollTop(
            sc.scrollTop,
            prev.basesPerRow,
            prev.rowHeight,
            nextBpr,
            nextRowHeight,
            propsRef.current.seqLength,
            nextHeight
          );
          sc.scrollTop = anchored;
          sc.targetScrollTop = anchored;
          sc.glideActive = false;
        }
        lastLayoutRef.current = {
          constructId,
          basesPerRow: nextBpr,
          rowHeight: nextRowHeight,
        };
      },
      [getBasesPerRow]
    );

    useEffect(() => {
      syncAnchoredScroll(
        sizeRef.current.width,
        sizeRef.current.height,
        rowMetrics.rowHeight
      );
      scheduleRender();
    }, [
      construct,
      cutSites,
      alignments,
      alignedReads,
      selection,
      selectedFeatureId,
      themeMode,
      activeFontPreset,
      colorBlindSafe,
      tracks,
      basesPerRowProp,
      rowMetrics.rowHeight,
      syncAnchoredScroll,
      scheduleRender,
    ]);

    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;
      const update = () => {
        const rect = container.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          sizeRef.current = { width: rect.width, height: rect.height };
          syncAnchoredScroll(rect.width, rect.height, propsRef.current.rowMetrics.rowHeight);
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
        if (selectionEmitRafRef.current !== null) {
          cancelAnimationFrame(selectionEmitRafRef.current);
          selectionEmitRafRef.current = null;
        }
      };
    }, [scheduleRender, syncAnchoredScroll]);

    // Distance-clamped smooth scrollToPosition glide + 600ms target row/base highlight pulse
    const scrollToPosition = useCallback(
      (bp: number, behavior: "smooth" | "instant" = "smooth") => {
        const { width, height } = sizeRef.current;
        const basesPerRow = getBasesPerRow(width);
        const m = propsRef.current.rowMetrics;
        const totalRows =
          propsRef.current.seqLength <= 0
            ? 0
            : Math.ceil(propsRef.current.seqLength / basesPerRow);
        const maxScroll = Math.max(0, totalRows * m.rowHeight - height);
        const clamped = clampBp(bp, Math.max(1, propsRef.current.seqLength));
        const { row } = bpToRowCol(clamped, basesPerRow);
        const targetTop = Math.max(0, Math.min(maxScroll, row * m.rowHeight - height * 0.25));

        const sc = scrollRef.current;
        if (behavior === "instant" || prefersReducedMotion()) {
          sc.scrollTop = targetTop;
          sc.targetScrollTop = targetTop;
          sc.glideActive = false;
        } else {
          const delta = targetTop - sc.scrollTop;
          const warpThreshold = height * 2.5;
          let glideFrom = sc.scrollTop;
          if (Math.abs(delta) > warpThreshold) {
            glideFrom = Math.max(
              0,
              Math.min(maxScroll, targetTop - Math.sign(delta) * height * 2.2)
            );
            sc.scrollTop = glideFrom;
          }
          sc.targetScrollTop = targetTop;
          sc.glideActive = true;
          sc.glideStartTs = -1;
          sc.glideFrom = glideFrom;
          sc.glideTo = targetTop;
          sc.glideDurationMs = 260;
        }

        if (!prefersReducedMotion()) {
          pulseTargetRef.current = { bp: clamped, startTs: -1 };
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

    // Zero-lag macOS trackpad wheel scrolling + damped discrete mouse-wheel scrolling
    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const sc = scrollRef.current;
        sc.glideActive = false;

        const { width, height } = sizeRef.current;
        const basesPerRow = getBasesPerRow(width);
        const totalRows = Math.ceil(propsRef.current.seqLength / basesPerRow);
        const maxScroll = Math.max(0, totalRows * propsRef.current.rowMetrics.rowHeight - height);

        const w = wheelClassifierRef.current.classify(e);
        if (w.mode === "trackpad" || prefersReducedMotion()) {
          const next = Math.max(0, Math.min(maxScroll, sc.scrollTop + w.dy));
          sc.scrollTop = next;
          sc.targetScrollTop = next;
        } else {
          const deltaPx = e.deltaMode === 1 ? e.deltaY * 32 : w.dy;
          sc.targetScrollTop = Math.max(0, Math.min(maxScroll, sc.targetScrollTop + deltaPx));
        }
        scheduleRender();
      };
      canvas.addEventListener("wheel", onWheel, { passive: false });
      return () => canvas.removeEventListener("wheel", onWheel);
    }, [getBasesPerRow, scheduleRender]);

    const handlePointerDown = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (e.button === 2) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        canvas.setPointerCapture(e.pointerId);

        // Scrollbar thumb drag OR track-click jump!
        const thumb = scrollbarThumbRef.current;
        if (thumb && x >= thumb.x && x <= thumb.x + thumb.w) {
          scrollRef.current.glideActive = false;
          if (y >= thumb.y && y <= thumb.y + thumb.h) {
            dragRef.current = {
              mode: "scrollbar",
              anchorBp: 0,
              scrollbarStartY: y,
              scrollbarStartTop: scrollRef.current.scrollTop,
              lastPointerX: x,
              lastPointerY: y,
              moved: true,
            };
          } else {
            // Jump directly to clicked position along scrollbar track and start dragging
            const frac = Math.max(
              0,
              Math.min(1, (y - thumb.trackY - thumb.h / 2) / Math.max(1, thumb.trackH - thumb.h))
            );
            const nextTop = frac * thumb.maxScroll;
            scrollRef.current.scrollTop = nextTop;
            scrollRef.current.targetScrollTop = nextTop;
            dragRef.current = {
              mode: "scrollbar",
              anchorBp: 0,
              scrollbarStartY: y,
              scrollbarStartTop: nextTop,
              lastPointerX: x,
              lastPointerY: y,
              moved: true,
            };
            scheduleRender();
          }
          return;
        }

        // Ignore selection start inside left coordinate gutter
        if (x < propsRef.current.rowMetrics.gutterWidth - 4) {
          return;
        }

        const bp = pointToBp(x, y);
        dragRef.current = {
          mode: "select",
          anchorBp: bp,
          scrollbarStartY: y,
          scrollbarStartTop: scrollRef.current.scrollTop,
          lastPointerX: x,
          lastPointerY: y,
          moved: false,
        };
      },
      [pointToBp, scheduleRender]
    );

    const handlePointerMove = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const drag = dragRef.current;
        drag.lastPointerX = x;
        drag.lastPointerY = y;

        if (drag.mode === "scrollbar") {
          const thumb = scrollbarThumbRef.current;
          if (thumb) {
            const dy = y - drag.scrollbarStartY;
            const scrollDelta = (dy / Math.max(1, thumb.trackH - thumb.h)) * thumb.maxScroll;
            const clamped = Math.max(0, Math.min(thumb.maxScroll, drag.scrollbarStartTop + scrollDelta));
            scrollRef.current.targetScrollTop = clamped;
            scrollRef.current.scrollTop = clamped;
            scheduleRender();
          }
          return;
        }

        if (drag.mode === "select") {
          const bp = pointToBp(x, y);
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
            emitThrottledSelection(nextSel, false);
            scheduleRender();
          }
          return;
        }

        // Scrollbar hover check
        const thumb = scrollbarThumbRef.current;
        const overScrollbar = Boolean(thumb && x >= thumb.x && x <= thumb.x + thumb.w);
        if (overScrollbar !== scrollbarHoveredRef.current) {
          scrollbarHoveredRef.current = overScrollbar;
          scheduleRender();
        }
        if (overScrollbar) {
          canvas.style.cursor = "pointer";
          if (hoverRef.current !== null) {
            hoverRef.current = null;
            if (lastHoverBpRef.current !== null) {
              lastHoverBpRef.current = null;
              propsRef.current.onHoverPositionChange?.(null);
            }
            scheduleRender();
          }
          return;
        }

        // Prevent gutter hover false-positives (cursor left of sequence column)
        if (x < propsRef.current.rowMetrics.gutterWidth - 4) {
          canvas.style.cursor = "default";
          if (hoverRef.current !== null) {
            hoverRef.current = null;
            if (lastHoverBpRef.current !== null) {
              lastHoverBpRef.current = null;
              propsRef.current.onHoverPositionChange?.(null);
            }
            scheduleRender();
          }
          return;
        }

        // Idle hover over sequence / tracks
        const bp = pointToBp(x, y);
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
      [emitThrottledSelection, pointToBp, scheduleRender]
    );

    const handlePointerUp = useCallback(
      (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const drag = dragRef.current;

        if (drag.mode === "select" && drag.moved) {
          emitThrottledSelection(activeSelectionRef.current, true);
        } else if (drag.mode === "select" && !drag.moved) {
          const enz = hitTestRects(x, y, enzymeHitsRef.current, 1);
          const feat = hitTestRects(x, y, featureHitsRef.current, 1);
          const pr = hitTestRects(x, y, primerHitsRef.current, 2);

          if (enz) {
            propsRef.current.onCutSiteClick?.(enz.data);
          } else if (feat) {
            propsRef.current.onFeatureClick?.(feat.data);
            const len = propsRef.current.seqLength;
            if (propsRef.current.construct.topology === "circular") {
              const span = getFeatureCircularSpan(feat.data, len);
              if (span.length > 0) {
                const sel: SequenceSelection = {
                  start: span.start,
                  end: span.end,
                  wrapsOrigin: span.wrapsOrigin,
                };
                activeSelectionRef.current = sel;
                emitThrottledSelection(sel, true);
              }
            } else {
              const spans = getLinearFeatureSpans(feat.data, len);
              if (spans.length > 0) {
                const sel: SequenceSelection = {
                  start: spans[0].start,
                  end: spans[spans.length - 1].end,
                  wrapsOrigin: false,
                };
                activeSelectionRef.current = sel;
                emitThrottledSelection(sel, true);
              }
            }
          } else if (pr) {
            propsRef.current.onPrimerClick?.(pr.data);
          } else if (activeSelectionRef.current) {
            activeSelectionRef.current = null;
            emitThrottledSelection(null, true);
          }
        }

        drag.mode = "none";
        drag.moved = false;
        if (canvas.hasPointerCapture(e.pointerId)) {
          canvas.releasePointerCapture(e.pointerId);
        }
        scheduleRender();
      },
      [emitThrottledSelection, scheduleRender]
    );

    // Shared drag cancellation recovery across pointercancel, lostpointercapture, and blur (H4)
    const cancelActiveDrag = useCallback(
      (e?: React.PointerEvent<HTMLCanvasElement> | FocusEvent) => {
        const drag = dragRef.current;
        if (drag.mode === "none") return;
        const wasSelecting = drag.mode === "select" && drag.moved;
        drag.mode = "none";
        drag.moved = false;
        const canvas = canvasRef.current;
        if (
          canvas &&
          e &&
          "pointerId" in e &&
          typeof e.pointerId === "number" &&
          canvas.hasPointerCapture(e.pointerId)
        ) {
          try {
            canvas.releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }
        if (wasSelecting) {
          emitThrottledSelection(activeSelectionRef.current, true);
        }
        scheduleRender();
      },
      [emitThrottledSelection, scheduleRender]
    );

    useEffect(() => {
      const onBlur = () => cancelActiveDrag();
      window.addEventListener("blur", onBlur);
      return () => window.removeEventListener("blur", onBlur);
    }, [cancelActiveDrag]);

    const handlePointerLeave = useCallback(() => {
      if (dragRef.current.mode === "none") {
        const needsUpdate = hoverRef.current !== null || scrollbarHoveredRef.current;
        hoverRef.current = null;
        scrollbarHoveredRef.current = false;
        if (lastHoverBpRef.current !== null) {
          lastHoverBpRef.current = null;
          propsRef.current.onHoverPositionChange?.(null);
        }
        if (needsUpdate) {
          scheduleRender();
        }
      }
    }, [scheduleRender]);

    const handleContextMenu = useCallback(
      (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (!propsRef.current.onContextMenuCanvas) return;
        e.preventDefault();
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        if (x < propsRef.current.rowMetrics.gutterWidth - 4) {
          propsRef.current.onContextMenuCanvas(e, null);
          return;
        }
        const bp = pointToBp(x, y);
        const enz = hitTestRects(x, y, enzymeHitsRef.current, 1);
        const feat = hitTestRects(x, y, featureHitsRef.current, 1);
        const pr = hitTestRects(x, y, primerHitsRef.current, 2);
        propsRef.current.onContextMenuCanvas(e, {
          bp,
          site: enz?.data,
          feature: feat?.data,
          primer: pr?.data,
        });
      },
      [pointToBp]
    );

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLCanvasElement>) => {
        const { width, height } = sizeRef.current;
        const m = propsRef.current.rowMetrics;
        const basesPerRow = getBasesPerRow(width);
        const totalRows = Math.ceil(propsRef.current.seqLength / basesPerRow);
        const maxScroll = Math.max(0, totalRows * m.rowHeight - height);
        const sc = scrollRef.current;
        let delta = 0;

        if (e.key === "ArrowDown") delta = m.rowHeight;
        else if (e.key === "ArrowUp") delta = -m.rowHeight;
        else if (e.key === "PageDown") delta = Math.max(m.rowHeight, height * 0.85);
        else if (e.key === "PageUp") delta = -Math.max(m.rowHeight, height * 0.85);
        else if (e.key === "Home") {
          e.preventDefault();
          sc.glideActive = false;
          sc.targetScrollTop = 0;
          scheduleRender();
          return;
        } else if (e.key === "End") {
          e.preventDefault();
          sc.glideActive = false;
          sc.targetScrollTop = maxScroll;
          scheduleRender();
          return;
        } else {
          return;
        }

        e.preventDefault();
        sc.glideActive = false;
        sc.targetScrollTop = Math.max(0, Math.min(maxScroll, sc.targetScrollTop + delta));
        scheduleRender();
      },
      [getBasesPerRow, scheduleRender]
    );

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
          className="block h-full w-full touch-none"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={cancelActiveDrag}
          onLostPointerCapture={cancelActiveDrag}
          onPointerLeave={handlePointerLeave}
          onContextMenu={handleContextMenu}
          onKeyDown={handleKeyDown}
          aria-label={`Double-stranded DNA sequence viewer for ${construct.name}, ${construct.sequence.length.toLocaleString()} bp. Use arrow keys or Page Up and Page Down to scroll.`}
        />
      </div>
    );
  }
);
