/**
 * Pure geometry, polar layout, track lane packing, radial label de-collision,
 * LOD culling, virtual row math, and hit-testing helpers for pStash canvases.
 *
 * All functions are pure and DOM-free so they can be unit-tested directly in Vitest.
 */

import type { Feature, FeatureSegment, Strand } from "@pstash/bio-core";

export const TWO_PI = Math.PI * 2;
export const HALF_PI = Math.PI / 2;

/**
 * Canonical 0-indexed half-open selection shared across CircularMapCanvas,
 * LinearMapCanvas, and SequenceCanvas.
 */
export interface SequenceSelection {
  /** 0-indexed inclusive start position. */
  start: number;
  /** 0-indexed exclusive end position (may be <= start when wrapping circular origin). */
  end: number;
  /** True when selection crosses coordinate 0 on a circular construct. */
  wrapsOrigin?: boolean;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface NormalizedRange {
  start: number;
  end: number;
  wrapsOrigin: boolean;
  length: number;
}

/**
 * Wraps any integer bp position into `[0, seqLength)`.
 */
export function wrapBp(bp: number, seqLength: number): number {
  if (seqLength <= 0) return 0;
  const r = bp % seqLength;
  return r < 0 ? r + seqLength : r;
}

/**
 * Clamps a bp coordinate into `[0, seqLength]`.
 */
export function clampBp(bp: number, seqLength: number): number {
  if (seqLength <= 0) return 0;
  return Math.max(0, Math.min(seqLength, Math.round(bp)));
}

/**
 * Converts a 0-indexed bp coordinate to a canvas radian angle.
 * 0 bp sits at 12 o'clock (-PI/2) and proceeds clockwise to 3*PI/2.
 */
export function bpToAngle(bp: number, seqLength: number): number {
  if (seqLength <= 0) return -HALF_PI;
  return -HALF_PI + (bp / seqLength) * TWO_PI;
}

/**
 * Converts a canvas radian angle (from `Math.atan2(y - cy, x - cx)`) back into
 * a 0-indexed bp coordinate in `[0, seqLength)`.
 */
export function angleToBp(angle: number, seqLength: number): number {
  if (seqLength <= 0) return 0;
  let normalized = (angle + HALF_PI) % TWO_PI;
  if (normalized < 0) normalized += TWO_PI;
  const bp = Math.round((normalized / TWO_PI) * seqLength);
  return bp >= seqLength ? 0 : bp;
}

/**
 * Converts polar coordinates `(radius, angle)` around `(cx, cy)` to Cartesian.
 */
export function polarToCartesian(
  cx: number,
  cy: number,
  radius: number,
  angle: number
): Point2D {
  return {
    x: cx + Math.cos(angle) * radius,
    y: cy + Math.sin(angle) * radius,
  };
}

/**
 * Normalizes a `[start, end)` range for circular or linear constructs.
 * Supports origin-wrapping selections when `circular === true` and
 * either `wrapsOrigin === true` or `start > end`.
 */
export function normalizeCircularRange(
  start: number,
  end: number,
  seqLength: number,
  circular = true,
  wrapsOriginHint?: boolean
): NormalizedRange {
  if (seqLength <= 0) {
    return { start: 0, end: 0, wrapsOrigin: false, length: 0 };
  }

  if (!circular) {
    const a = clampBp(Math.min(start, end), seqLength);
    const b = clampBp(Math.max(start, end), seqLength);
    return { start: a, end: b, wrapsOrigin: false, length: Math.max(0, b - a) };
  }

  // Full plasmid selection edge case: [0, seqLength)
  if (!wrapsOriginHint && start === 0 && end === seqLength) {
    return { start: 0, end: seqLength, wrapsOrigin: false, length: seqLength };
  }

  const normStart = wrapBp(Math.round(start), seqLength);
  // Preserve `end === seqLength` when not wrapping so [x, seqLength) stays non-wrapping
  const normEnd =
    end === seqLength && !wrapsOriginHint ? seqLength : wrapBp(Math.round(end), seqLength);

  if (normStart === normEnd) {
    if (wrapsOriginHint) {
      return { start: normStart, end: normEnd, wrapsOrigin: true, length: seqLength };
    }
    return { start: normStart, end: normEnd, wrapsOrigin: false, length: 0 };
  }

  const wraps = Boolean(wrapsOriginHint) || normStart > normEnd;
  if (wraps) {
    const length = seqLength - normStart + normEnd;
    return { start: normStart, end: normEnd, wrapsOrigin: true, length };
  }
  return {
    start: normStart,
    end: normEnd,
    wrapsOrigin: false,
    length: normEnd - normStart,
  };
}

/**
 * Computes the length (in bp) of a `SequenceSelection`.
 */
export function getSelectionLength(
  selection: SequenceSelection | null | undefined,
  seqLength: number,
  circular = true
): number {
  if (!selection || seqLength <= 0) return 0;
  return normalizeCircularRange(
    selection.start,
    selection.end,
    seqLength,
    circular,
    selection.wrapsOrigin
  ).length;
}

/**
 * Tests whether a 0-indexed bp position falls inside a `SequenceSelection`.
 */
export function isBpInSelection(
  bp: number,
  selection: SequenceSelection | null | undefined,
  seqLength: number,
  circular = true
): boolean {
  if (!selection || seqLength <= 0 || bp < 0 || bp >= seqLength) return false;
  const norm = normalizeCircularRange(
    selection.start,
    selection.end,
    seqLength,
    circular,
    selection.wrapsOrigin
  );
  if (norm.length === 0) return false;
  if (norm.length >= seqLength) return true;
  if (norm.wrapsOrigin) {
    return bp >= norm.start || bp < norm.end;
  }
  return bp >= norm.start && bp < norm.end;
}

/**
 * Normalizes a drag gesture from `anchorBp` to `currentBp` on a circular ring
 * by tracking cumulative signed angular delta (`cumulativeDeltaAngle`).
 * Positive delta sweeps clockwise (forward); negative sweeps counter-clockwise.
 */
export function circularDragToSelection(
  anchorBp: number,
  cumulativeDeltaAngle: number,
  seqLength: number
): SequenceSelection {
  if (seqLength <= 0) return { start: 0, end: 0, wrapsOrigin: false };
  const clampedDelta = Math.max(-TWO_PI, Math.min(TWO_PI, cumulativeDeltaAngle));
  const deltaBp = Math.round((clampedDelta / TWO_PI) * seqLength);

  if (Math.abs(deltaBp) >= seqLength) {
    return { start: 0, end: seqLength, wrapsOrigin: false };
  }

  const a = wrapBp(anchorBp, seqLength);
  if (deltaBp === 0) {
    return { start: a, end: Math.min(seqLength, a + 1), wrapsOrigin: false };
  }

  if (deltaBp > 0) {
    const rawEnd = a + deltaBp;
    if (rawEnd > seqLength) {
      return { start: a, end: rawEnd - seqLength, wrapsOrigin: true };
    }
    return { start: a, end: rawEnd, wrapsOrigin: false };
  } else {
    const rawStart = a + deltaBp;
    if (rawStart < 0) {
      if (a === 0) {
        return { start: rawStart + seqLength, end: seqLength, wrapsOrigin: false };
      }
      return { start: rawStart + seqLength, end: a, wrapsOrigin: true };
    }
    return { start: rawStart, end: a, wrapsOrigin: false };
  }
}

/**
 * Returns contiguous linear `[start, end)` spans for a feature, splitting
 * any circular origin-wrapping segment (`start > end`) into two linear spans.
 */
export function getLinearFeatureSpans(
  feature: Pick<Feature, "segments">,
  seqLength: number
): FeatureSegment[] {
  if (seqLength <= 0) return [];
  const spans: FeatureSegment[] = [];
  for (const seg of feature.segments) {
    const s = clampBp(seg.start, seqLength);
    const e = clampBp(seg.end, seqLength);
    if (seg.start > seg.end) {
      if (s < seqLength) spans.push({ start: s, end: seqLength });
      if (e > 0) spans.push({ start: 0, end: e });
    } else if (e > s) {
      spans.push({ start: s, end: e });
    }
  }
  return spans;
}

/**
 * Computes the overall circular arc `[start, end, wrapsOrigin]` of a feature.
 */
export function getFeatureCircularSpan(
  feature: Pick<Feature, "segments">,
  seqLength: number
): NormalizedRange {
  if (seqLength <= 0 || feature.segments.length === 0) {
    return { start: 0, end: 0, wrapsOrigin: false, length: 0 };
  }

  if (feature.segments.length === 1) {
    const seg = feature.segments[0];
    return normalizeCircularRange(seg.start, seg.end, seqLength, true);
  }

  for (const seg of feature.segments) {
    if (seg.start > seg.end) {
      return normalizeCircularRange(seg.start, seg.end, seqLength, true, true);
    }
  }

  const sortedSegs = [...feature.segments].sort((a, b) => a.start - b.start);
  const firstSorted = sortedSegs[0];
  const lastSorted = sortedSegs[sortedSegs.length - 1];
  const hasOriginTouch =
    firstSorted.start === 0 && lastSorted.end >= seqLength;

  if (hasOriginTouch) {
    let maxGap = 0;
    let gapIdx = -1;
    for (let i = 0; i < sortedSegs.length - 1; i++) {
      const gap = sortedSegs[i + 1].start - sortedSegs[i].end;
      if (gap > maxGap) {
        maxGap = gap;
        gapIdx = i;
      }
    }
    if (maxGap > 0 && gapIdx >= 0) {
      return normalizeCircularRange(
        sortedSegs[gapIdx + 1].start,
        sortedSegs[gapIdx].end,
        seqLength,
        true,
        true
      );
    }
  }

  let minStart = seqLength;
  let maxEnd = 0;
  for (const seg of sortedSegs) {
    minStart = Math.min(minStart, seg.start);
    maxEnd = Math.max(maxEnd, seg.end);
  }
  return normalizeCircularRange(minStart, maxEnd, seqLength, true, false);
}

// ---------------------------------------------------------------------------
// Track Lane Packing (Non-overlapping Interval Layout)
// ---------------------------------------------------------------------------

export interface PackableInterval<T = unknown> {
  id: string;
  start: number;
  end: number;
  wrapsOrigin?: boolean;
  priority?: number;
  data: T;
}

export interface PackedInterval<T = unknown> extends PackableInterval<T> {
  lane: number;
  length: number;
}

export interface LanePackingResult<T = unknown> {
  items: PackedInterval<T>[];
  laneCount: number;
}

/**
 * Tests whether two intervals overlap (optionally with circular wrap-around
 * and a minimum gap padding in bp).
 */
export function intervalsOverlap(
  aStart: number,
  aEnd: number,
  aWraps: boolean,
  bStart: number,
  bEnd: number,
  bWraps: boolean,
  seqLength: number,
  minGapBp = 0,
  circular = false
): boolean {
  const split = (s: number, e: number, w: boolean): Array<[number, number]> => {
    if (!circular) {
      return [[s - minGapBp, e + minGapBp]];
    }
    const padS = s - minGapBp;
    const padE = e + minGapBp;
    if (w) {
      return [
        [Math.max(0, padS), seqLength],
        [0, Math.min(seqLength, padE)],
      ];
    }
    const out: Array<[number, number]> = [];
    if (padS < 0) {
      out.push([0, Math.min(seqLength, padE)]);
      out.push([seqLength + padS, seqLength]);
    } else if (padE > seqLength) {
      out.push([padS, seqLength]);
      out.push([0, padE - seqLength]);
    } else {
      out.push([padS, padE]);
    }
    return out;
  };

  const aParts = split(aStart, aEnd, aWraps);
  const bParts = split(bStart, bEnd, bWraps);

  for (const [as, ae] of aParts) {
    for (const [bs, be] of bParts) {
      if (as < be && bs < ae) return true;
    }
  }
  return false;
}

/**
 * Packs intervals (features, primers, reads) into the minimum number of
 * non-overlapping horizontal or concentric circular lanes.
 * Longer / higher-priority items are placed in inner/top lanes first.
 */
export function packIntervalsIntoLanes<T>(
  intervals: PackableInterval<T>[],
  seqLength: number,
  options?: {
    circular?: boolean;
    minGapBp?: number;
    maxLanes?: number;
  }
): LanePackingResult<T> {
  if (intervals.length === 0) {
    return { items: [], laneCount: 0 };
  }

  const L = Math.max(1, seqLength);
  const circular = options?.circular ?? false;
  const minGapBp = Math.max(0, options?.minGapBp ?? 0);
  const maxLanes = Math.max(1, options?.maxLanes ?? 32);

  const normalized = intervals.map((item) => {
    const norm = normalizeCircularRange(
      item.start,
      item.end,
      L,
      circular,
      item.wrapsOrigin
    );
    return {
      ...item,
      start: norm.start,
      end: norm.end,
      wrapsOrigin: norm.wrapsOrigin,
      length: norm.length,
    };
  });

  // Track active lanes ordered by earliest headEnd and freed lanes ordered by lowest lane index (O(N log N))
  interface LaneState {
    lane: number;
    headEnd: number;
    tailBound: number;
  }
  const heapCompareHead = (a: LaneState, b: LaneState) => a.headEnd - b.headEnd;
  const heapCompareLane = (a: LaneState, b: LaneState) => a.lane - b.lane;
  const activeHeap: LaneState[] = [];
  const freeLaneHeap: LaneState[] = [];
  const laneStates: LaneState[] = [];

  const minHeapPush = (
    heap: LaneState[],
    node: LaneState,
    cmp: (a: LaneState, b: LaneState) => number,
  ) => {
    heap.push(node);
    let idx = heap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (cmp(heap[parent], heap[idx]) <= 0) break;
      const tmp = heap[parent];
      heap[parent] = heap[idx];
      heap[idx] = tmp;
      idx = parent;
    }
  };

  const minHeapPop = (
    heap: LaneState[],
    cmp: (a: LaneState, b: LaneState) => number,
  ): LaneState | undefined => {
    if (heap.length === 0) return undefined;
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let idx = 0;
      const n = heap.length;
      while (true) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < n && cmp(heap[left], heap[smallest]) < 0) smallest = left;
        if (right < n && cmp(heap[right], heap[smallest]) < 0) smallest = right;
        if (smallest === idx) break;
        const tmp = heap[idx];
        heap[idx] = heap[smallest];
        heap[smallest] = tmp;
        idx = smallest;
      }
    }
    return top;
  };

  const packed: PackedInterval<T>[] = [];
  const wrapping: typeof normalized = [];
  const interior: typeof normalized = [];

  for (const item of normalized) {
    if (
      circular &&
      (item.wrapsOrigin || item.start - minGapBp < 0 || item.end + minGapBp > L)
    ) {
      wrapping.push(item);
    } else {
      interior.push(item);
    }
  }

  // Place origin/boundary-wrapping circular items first so tail bounds are established cleanly
  wrapping.sort((a, b) => {
    const prioDiff = (b.priority ?? 0) - (a.priority ?? 0);
    if (prioDiff !== 0) return prioDiff;
    const lenDiff = b.length - a.length;
    if (lenDiff !== 0) return lenDiff;
    return a.start - b.start;
  });

  const wrapPlaced: Array<Array<{ start: number; end: number; wrapsOrigin: boolean }>> = [];
  for (const item of wrapping) {
    let assignedLane = -1;
    for (let laneIdx = 0; laneIdx < wrapPlaced.length; laneIdx++) {
      const collides = wrapPlaced[laneIdx].some((ex) =>
        intervalsOverlap(
          item.start,
          item.end,
          item.wrapsOrigin,
          ex.start,
          ex.end,
          ex.wrapsOrigin,
          L,
          minGapBp,
          true
        )
      );
      if (!collides) {
        assignedLane = laneIdx;
        break;
      }
    }

    const padS = item.start - minGapBp;
    const padE = item.end + minGapBp;
    const headEnd = item.wrapsOrigin
      ? Math.min(L, padE)
      : padE > L
        ? Math.min(L, padE - L)
        : Math.min(L, padE);
    const tailBound = item.wrapsOrigin
      ? Math.max(0, padS)
      : padS < 0
        ? Math.max(0, L + padS)
        : Math.max(0, padS);

    if (assignedLane === -1) {
      if (laneStates.length < maxLanes) {
        assignedLane = laneStates.length;
        const st: LaneState = { lane: assignedLane, headEnd, tailBound };
        laneStates.push(st);
        wrapPlaced.push([]);
        minHeapPush(activeHeap, st, heapCompareHead);
      } else {
        assignedLane = maxLanes - 1;
        const st = laneStates[assignedLane];
        st.headEnd = Math.max(st.headEnd, headEnd);
        st.tailBound = Math.min(st.tailBound, tailBound);
      }
    } else {
      const st = laneStates[assignedLane];
      st.headEnd = Math.max(st.headEnd, headEnd);
      st.tailBound = Math.min(st.tailBound, tailBound);
    }
    wrapPlaced[assignedLane].push({
      start: item.start,
      end: item.end,
      wrapsOrigin: item.wrapsOrigin,
    });
    packed.push({ ...item, lane: assignedLane });
  }

  // Sweep non-wrapping intervals in ascending start order (O(N log N)), reusing lowest free lane index
  interior.sort((a, b) => {
    const startDiff = a.start - b.start;
    if (startDiff !== 0) return startDiff;
    const prioDiff = (b.priority ?? 0) - (a.priority ?? 0);
    if (prioDiff !== 0) return prioDiff;
    return b.length - a.length;
  });

  const deferred: LaneState[] = [];
  for (const item of interior) {
    const needStart = item.start - minGapBp;
    const needEnd = item.end + minGapBp;

    while (activeHeap.length > 0 && activeHeap[0].headEnd <= needStart) {
      const cand = minHeapPop(activeHeap, heapCompareHead)!;
      if (circular && needStart >= cand.tailBound) {
        continue;
      }
      minHeapPush(freeLaneHeap, cand, heapCompareLane);
    }

    let chosen: LaneState | undefined;
    while (freeLaneHeap.length > 0) {
      const cand = minHeapPop(freeLaneHeap, heapCompareLane)!;
      if (circular && needStart >= cand.tailBound) {
        continue;
      }
      if (circular && needEnd > cand.tailBound) {
        deferred.push(cand);
        continue;
      }
      chosen = cand;
      break;
    }

    while (deferred.length > 0) {
      minHeapPush(freeLaneHeap, deferred.pop()!, heapCompareLane);
    }

    if (chosen) {
      chosen.headEnd = needEnd;
      minHeapPush(activeHeap, chosen, heapCompareHead);
      packed.push({ ...item, lane: chosen.lane });
    } else if (laneStates.length < maxLanes) {
      const laneIdx = laneStates.length;
      const tailBound = circular ? L + needStart : Infinity;
      const st: LaneState = { lane: laneIdx, headEnd: needEnd, tailBound };
      laneStates.push(st);
      minHeapPush(activeHeap, st, heapCompareHead);
      packed.push({ ...item, lane: laneIdx });
    } else {
      const overflowIdx = maxLanes - 1;
      const st = laneStates[overflowIdx];
      st.headEnd = Math.max(st.headEnd, needEnd);
      packed.push({ ...item, lane: overflowIdx });
    }
  }

  return {
    items: packed,
    laneCount: laneStates.length,
  };
}

// ---------------------------------------------------------------------------
// Radial Label De-Collision Algorithm (Clean Elbow Leaders)
// ---------------------------------------------------------------------------

export interface RadialLabelInput<T = unknown> {
  id: string;
  text: string;
  subtext?: string;
  angle: number;
  anchorRadius: number;
  color: string;
  bold?: boolean;
  priority?: number;
  warning?: boolean;
  data?: T;
}

export interface PositionedRadialLabel<T = unknown> extends RadialLabelInput<T> {
  side: "left" | "right";
  anchor: Point2D;
  knee: Point2D;
  labelPoint: Point2D;
  y: number;
  x: number;
  align: "left" | "right";
}

export interface RadialLabelLayoutOptions {
  cx: number;
  cy: number;
  labelRadius: number;
  elbowLength?: number;
  minVerticalGap?: number;
  minY?: number;
  maxY?: number;
  maxLabels?: number;
}

/**
 * De-collides radial callout labels around a circular plasmid map into clean
 * left & right vertical columns with crisp two-segment elbow leader lines.
 * Guarantees `|y[i+1] - y[i]| >= minVerticalGap` on each side (or gracefully
 * compresses spacing if the vertical budget is smaller than count * gap).
 */
export function layoutRadialLabels<T>(
  inputs: RadialLabelInput<T>[],
  options: RadialLabelLayoutOptions
): PositionedRadialLabel<T>[] {
  if (inputs.length === 0) return [];

  const {
    cx,
    cy,
    labelRadius,
    elbowLength = 14,
    minVerticalGap = 16,
    minY = cy - labelRadius - 60,
    maxY = cy + labelRadius + 60,
    maxLabels = 64,
  } = options;

  // LOD priority culling if there are too many callouts
  let candidates = inputs;
  if (inputs.length > maxLabels) {
    candidates = [...inputs]
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
      .slice(0, maxLabels);
  }

  interface WorkingLabel {
    input: RadialLabelInput<T>;
    side: "left" | "right";
    semicircleOrder: number;
    anchor: Point2D;
    idealKnee: Point2D;
    y: number;
  }

  const leftSide: WorkingLabel[] = [];
  const rightSide: WorkingLabel[] = [];

  for (const input of candidates) {
    const cos = Math.cos(input.angle);
    const sin = Math.sin(input.angle);
    const side: "left" | "right" = cos >= -1e-6 ? "right" : "left";
    // Monotonic top-to-bottom ordering along each semicircle: -PI/2 (12 o'clock) -> +PI/2 (6 o'clock)
    // Right side: atan2(sin, cos) ascending in [-PI/2, PI/2]
    // Left side:  atan2(sin, -cos) ascending in [-PI/2, PI/2] (equivalent to angle descending in [PI/2, 3*PI/2])
    const semicircleOrder = Math.atan2(sin, Math.abs(cos));
    const anchor = {
      x: cx + cos * input.anchorRadius,
      y: cy + sin * input.anchorRadius,
    };
    const idealKnee = {
      x: cx + cos * labelRadius,
      y: cy + sin * labelRadius,
    };
    const entry: WorkingLabel = {
      input,
      side,
      semicircleOrder,
      anchor,
      idealKnee,
      y: idealKnee.y,
    };
    if (side === "right") {
      rightSide.push(entry);
    } else {
      leftSide.push(entry);
    }
  }

  const resolveColumn = (column: WorkingLabel[]): PositionedRadialLabel<T>[] => {
    if (column.length === 0) return [];

    const availableHeight = Math.max(minVerticalGap, maxY - minY);
    const maxPerSide = Math.max(1, Math.floor(availableHeight / minVerticalGap) + 1);

    let active = column;
    if (active.length > maxPerSide) {
      active = [...active]
        .sort((a, b) => (b.input.priority ?? 0) - (a.input.priority ?? 0))
        .slice(0, maxPerSide);
    }

    // Sort strictly by semicircle angle so leader lines never cross near 12 or 6 o'clock
    active.sort((a, b) => a.semicircleOrder - b.semicircleOrder);

    const gap = minVerticalGap;

    // Clamp initial positions inside bounds
    for (const item of active) {
      item.y = Math.max(minY, Math.min(maxY, item.y));
    }

    // Forward pass: push overlapping labels downward
    for (let i = 1; i < active.length; i++) {
      if (active[i].y - active[i - 1].y < gap) {
        active[i].y = active[i - 1].y + gap;
      }
    }

    // Overflow pushback from bottom bound
    const last = active[active.length - 1];
    if (last.y > maxY) {
      last.y = maxY;
      for (let i = active.length - 2; i >= 0; i--) {
        if (active[i + 1].y - active[i].y < gap) {
          active[i].y = active[i + 1].y - gap;
        }
      }
    }

    // Final top bound safety pass
    if (active[0].y < minY) {
      active[0].y = minY;
      for (let i = 1; i < active.length; i++) {
        if (active[i].y - active[i - 1].y < gap) {
          active[i].y = active[i - 1].y + gap;
        }
      }
    }

    return active.map((item) => {
      const dy = item.y - cy;
      const clampedDy = Math.max(-labelRadius * 0.98, Math.min(labelRadius * 0.98, dy));
      const arcX = Math.sqrt(Math.max(0, labelRadius * labelRadius - clampedDy * clampedDy));
      const sign = item.side === "right" ? 1 : -1;
      const kneeX = cx + sign * Math.max(arcX, labelRadius * 0.32);
      const knee: Point2D = { x: kneeX, y: item.y };
      const labelX = kneeX + sign * elbowLength;
      const labelPoint: Point2D = { x: labelX, y: item.y };

      return {
        ...item.input,
        side: item.side,
        anchor: item.anchor,
        knee,
        labelPoint,
        x: labelX,
        y: item.y,
        align: item.side === "right" ? "left" : "right",
      };
    });
  };

  return [...resolveColumn(rightSide), ...resolveColumn(leftSide)];
}

// ---------------------------------------------------------------------------
// Level-of-Detail (LOD) Culling Helpers
// ---------------------------------------------------------------------------

export interface CircularLodConfig {
  majorTickStep: number;
  minorTickStep: number;
  maxEnzymeLabels: number;
  maxFeatureLabels: number;
  gcBins: number;
  showMinorTicks: boolean;
  minFeatureArcRad: number;
}

const NICE_STEPS = [
  10, 20, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000,
  50000, 100000,
];

export function pickNiceTickStep(spanBp: number, targetTickCount: number): number {
  if (spanBp <= 0) return 100;
  const raw = spanBp / Math.max(1, targetTickCount);
  for (const step of NICE_STEPS) {
    if (step >= raw) return step;
  }
  return Math.ceil(raw / 50000) * 50000;
}

export function computeCircularLod(
  seqLength: number,
  zoom: number,
  radiusPx: number
): CircularLodConfig {
  const circumference = TWO_PI * Math.max(40, radiusPx * zoom);
  const targetMajorTicks = Math.max(4, Math.min(24, Math.floor(circumference / 95)));
  const majorTickStep = pickNiceTickStep(seqLength, targetMajorTicks);
  const minorTickStep = Math.max(1, Math.floor(majorTickStep / 5));

  const maxEnzymeLabels =
    zoom >= 2.2 ? 48 : zoom >= 1.3 ? 32 : radiusPx < 130 ? 14 : 24;
  const maxFeatureLabels =
    zoom >= 2.0 ? 36 : radiusPx < 130 ? 12 : 22;
  const gcBins = Math.max(64, Math.min(360, Math.round(circumference / 4)));

  return {
    majorTickStep,
    minorTickStep,
    maxEnzymeLabels,
    maxFeatureLabels,
    gcBins,
    showMinorTicks: circumference >= 360,
    minFeatureArcRad: zoom >= 2 ? 0.004 : 0.008,
  };
}

export interface LinearLodConfig {
  majorTickStep: number;
  minorTickStep: number;
  pxPerBp: number;
  maxEnzymeLabels: number;
  showInlineFeatureText: boolean;
}

export function computeLinearLod(
  visibleBp: number,
  widthPx: number
): LinearLodConfig {
  const safeSpan = Math.max(1, visibleBp);
  const safeW = Math.max(100, widthPx);
  const targetMajorTicks = Math.max(3, Math.floor(safeW / 110));
  const majorTickStep = pickNiceTickStep(safeSpan, targetMajorTicks);
  const minorTickStep = Math.max(1, Math.floor(majorTickStep / 5));
  const pxPerBp = safeW / safeSpan;

  return {
    majorTickStep,
    minorTickStep,
    pxPerBp,
    maxEnzymeLabels: Math.max(6, Math.floor(safeW / 54)),
    showInlineFeatureText: safeW >= 240,
  };
}

// ---------------------------------------------------------------------------
// Virtual Row Math (SequenceCanvas 100kb+ Viewport Virtualization)
// ---------------------------------------------------------------------------

export interface VirtualRowMetrics {
  totalRows: number;
  totalHeight: number;
  startRow: number;
  endRow: number;
  visibleBpStart: number;
  visibleBpEnd: number;
}

/**
 * Computes the optimal bases-per-row as a clean multiple of `groupSize` (10 bp).
 */
export function computeBasesPerRow(
  viewportWidth: number,
  charWidth: number,
  gutterWidth: number,
  rightPadding = 24,
  groupSize = 10,
  groupGapPx = 6
): number {
  const usable = Math.max(120, viewportWidth - gutterWidth - rightPadding);
  const groupPixelWidth = groupSize * charWidth + groupGapPx;
  const groups = Math.max(2, Math.floor((usable + groupGapPx) / groupPixelWidth));
  return Math.min(120, groups * groupSize);
}

/**
 * Preserves the top visible base coordinate and its fractional row offset whenever
 * `basesPerRow` or `rowHeight` changes (pane resize or track toggle), preventing large
 * coordinate jumps during layout changes (H3).
 */
export function recomputeAnchoredScrollTop(
  prevScrollTop: number,
  prevBasesPerRow: number,
  prevRowHeight: number,
  nextBasesPerRow: number,
  nextRowHeight: number,
  seqLength: number,
  viewportHeight: number
): number {
  const safePrevBpr = Math.max(1, prevBasesPerRow);
  const safeNextBpr = Math.max(1, nextBasesPerRow);
  const safePrevRowH = Math.max(1, prevRowHeight);
  const safeNextRowH = Math.max(1, nextRowHeight);
  if (seqLength <= 0 || prevScrollTop <= 0) return 0;

  const totalNextRows = Math.ceil(seqLength / safeNextBpr);
  const nextMaxScroll = Math.max(0, totalNextRows * safeNextRowH - Math.max(0, viewportHeight));
  if (safePrevBpr === safeNextBpr && safePrevRowH === safeNextRowH) {
    return Math.max(0, Math.min(nextMaxScroll, prevScrollTop));
  }

  const prevFloatRow = prevScrollTop / safePrevRowH;
  const prevWholeRow = Math.floor(prevFloatRow);
  const prevFrac = prevFloatRow - prevWholeRow;
  const anchorBp = Math.min(Math.max(0, seqLength - 1), prevWholeRow * safePrevBpr);
  const nextRow = Math.floor(anchorBp / safeNextBpr);
  const nextScroll = (nextRow + prevFrac) * safeNextRowH;
  return Math.max(0, Math.min(nextMaxScroll, nextScroll));
}

/**
 * Computes the exact slice of rows to render for a virtualized SequenceCanvas.
 */
export function computeVirtualRowMetrics(
  seqLength: number,
  basesPerRow: number,
  rowHeight: number,
  viewportHeight: number,
  scrollTop: number,
  overscanRows = 2
): VirtualRowMetrics {
  const safeBasesPerRow = Math.max(1, basesPerRow);
  const safeRowHeight = Math.max(1, rowHeight);
  const totalRows = seqLength <= 0 ? 0 : Math.ceil(seqLength / safeBasesPerRow);
  const totalHeight = totalRows * safeRowHeight;

  if (totalRows === 0) {
    return {
      totalRows: 0,
      totalHeight: 0,
      startRow: 0,
      endRow: -1,
      visibleBpStart: 0,
      visibleBpEnd: 0,
    };
  }

  const clampedScroll = Math.max(0, Math.min(scrollTop, Math.max(0, totalHeight - viewportHeight)));
  const rawStart = Math.floor(clampedScroll / safeRowHeight);
  const rawEnd = Math.floor((clampedScroll + Math.max(1, viewportHeight)) / safeRowHeight);

  const startRow = Math.max(0, rawStart - overscanRows);
  const endRow = Math.min(totalRows - 1, rawEnd + overscanRows);

  return {
    totalRows,
    totalHeight,
    startRow,
    endRow,
    visibleBpStart: startRow * safeBasesPerRow,
    visibleBpEnd: Math.min(seqLength, (endRow + 1) * safeBasesPerRow),
  };
}

export function bpToRowCol(
  bp: number,
  basesPerRow: number
): { row: number; col: number } {
  const safe = Math.max(1, basesPerRow);
  const clamped = Math.max(0, Math.floor(bp));
  return {
    row: Math.floor(clamped / safe),
    col: clamped % safe,
  };
}

export function rowColToBp(
  row: number,
  col: number,
  basesPerRow: number,
  seqLength: number
): number {
  if (seqLength <= 0) return 0;
  const bp = Math.max(0, row) * Math.max(1, basesPerRow) + Math.max(0, Math.min(basesPerRow - 1, col));
  return Math.min(seqLength - 1, bp);
}

/**
 * Returns the X pixel offset of a column index within a row, accounting for
 * 10-bp visual block spacing.
 */
export function colToPixelX(
  col: number,
  gutterWidth: number,
  charWidth: number,
  groupSize = 10,
  groupGapPx = 6
): number {
  const groupIndex = Math.floor(col / groupSize);
  return gutterWidth + col * charWidth + groupIndex * groupGapPx;
}

/**
 * Inverse of `colToPixelX`: maps a pointer X coordinate to a column index `[0, basesPerRow - 1]`.
 */
export function pixelXToCol(
  px: number,
  gutterWidth: number,
  charWidth: number,
  basesPerRow: number,
  groupSize = 10,
  groupGapPx = 6
): number {
  const rel = px - gutterWidth;
  if (rel <= 0) return 0;
  const groupPitch = groupSize * charWidth + groupGapPx;
  const groupIdx = Math.floor(rel / groupPitch);
  const withinGroup = rel - groupIdx * groupPitch;
  const colInGroup = Math.min(groupSize - 1, Math.floor(withinGroup / charWidth));
  return Math.max(0, Math.min(basesPerRow - 1, groupIdx * groupSize + colInGroup));
}

// ---------------------------------------------------------------------------
// Hit-Testing Helpers
// ---------------------------------------------------------------------------

export interface CircularArcHitTarget<T = unknown> {
  id: string;
  start: number;
  end: number;
  wrapsOrigin: boolean;
  innerRadius: number;
  outerRadius: number;
  /** Optional minimum angular sweep in radians to match rendered arc padding for tiny features/primers. */
  minSweepRad?: number;
  data: T;
}

/**
 * Hit-tests a pointer coordinate `(px, py)` against concentric circular feature arcs.
 */
export function hitTestCircularArcs<T>(
  px: number,
  py: number,
  cx: number,
  cy: number,
  seqLength: number,
  targets: CircularArcHitTarget<T>[],
  radiusPadding = 3
): CircularArcHitTarget<T> | null {
  if (seqLength <= 0 || targets.length === 0) return null;
  const dx = px - cx;
  const dy = py - cy;
  const dist = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx);
  const bp = angleToBp(angle, seqLength);

  // Iterate in reverse so topmost drawn elements win
  for (let i = targets.length - 1; i >= 0; i--) {
    const t = targets[i];
    if (dist < t.innerRadius - radiusPadding || dist > t.outerRadius + radiusPadding) {
      continue;
    }
    if (t.minSweepRad && t.minSweepRad > 0) {
      const norm = normalizeCircularRange(t.start, t.end, seqLength, true, t.wrapsOrigin);
      const actualSweep = (norm.length / seqLength) * TWO_PI;
      const effSweep = Math.max(actualSweep, t.minSweepRad);
      const startA = bpToAngle(norm.start, seqLength);
      let rel = (angle - startA) % TWO_PI;
      if (rel < 0) rel += TWO_PI;
      if (rel <= effSweep + 0.008 || rel >= TWO_PI - 0.008) {
        return t;
      }
      continue;
    }
    if (
      isBpInSelection(
        bp,
        { start: t.start, end: t.end, wrapsOrigin: t.wrapsOrigin },
        seqLength,
        true
      )
    ) {
      return t;
    }
  }
  return null;
}

export interface RectHitTarget<T = unknown> {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  data: T;
}

export function hitTestRects<T>(
  px: number,
  py: number,
  targets: RectHitTarget<T>[],
  padding = 2
): RectHitTarget<T> | null {
  for (let i = targets.length - 1; i >= 0; i--) {
    const r = targets[i];
    if (
      px >= r.x - padding &&
      px <= r.x + r.width + padding &&
      py >= r.y - padding &&
      py <= r.y + r.height + padding
    ) {
      return r;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Lightweight Pure Sequence & Biology Display Helpers
// ---------------------------------------------------------------------------

const COMPLEMENT_MAP: Record<string, string> = {
  A: "T",
  T: "A",
  U: "A",
  C: "G",
  G: "C",
  R: "Y",
  Y: "R",
  S: "S",
  W: "W",
  K: "M",
  M: "K",
  B: "V",
  V: "B",
  D: "H",
  H: "D",
  N: "N",
};

export function complementBase(base: string): string {
  const upper = base.toUpperCase();
  return COMPLEMENT_MAP[upper] ?? upper;
}

export function reverseComplement(seq: string): string {
  let out = "";
  for (let i = seq.length - 1; i >= 0; i--) {
    out += complementBase(seq[i]);
  }
  return out;
}

export function computeGcContent(sequence: string): number {
  if (!sequence || sequence.length === 0) return 0;
  let gc = 0;
  let valid = 0;
  for (let i = 0; i < sequence.length; i++) {
    const ch = sequence[i].toUpperCase();
    if (ch === "G" || ch === "C") {
      gc++;
      valid++;
    } else if (ch === "A" || ch === "T" || ch === "U") {
      valid++;
    }
  }
  return valid === 0 ? 0 : (gc / valid) * 100;
}

/**
 * Computes a smoothed radial/linear GC% profile across `bins` windows.
 * Returns values in `[0, 1]`.
 */
export function computeGcProfile(sequence: string, bins: number): number[] {
  const n = Math.max(1, bins);
  if (!sequence || sequence.length === 0) {
    return new Array<number>(n).fill(0.5);
  }
  const len = sequence.length;
  const out = new Array<number>(n);
  const windowSize = Math.max(1, Math.ceil(len / n));

  for (let i = 0; i < n; i++) {
    const center = Math.floor(((i + 0.5) / n) * len);
    const half = Math.max(1, Math.floor(windowSize / 2));
    let gc = 0;
    let total = 0;
    for (let offset = -half; offset <= half; offset++) {
      const idx = (center + offset + len) % len;
      const ch = sequence[idx].toUpperCase();
      if (ch === "G" || ch === "C") {
        gc++;
        total++;
      } else if (ch === "A" || ch === "T" || ch === "U") {
        total++;
      }
    }
    out[i] = total === 0 ? 0.5 : gc / total;
  }
  return out;
}

const CODON_TABLE_STANDARD: Record<string, [string, string]> = {
  TTT: ["F", "Phe"], TTC: ["F", "Phe"], TTA: ["L", "Leu"], TTG: ["L", "Leu"],
  CTT: ["L", "Leu"], CTC: ["L", "Leu"], CTA: ["L", "Leu"], CTG: ["L", "Leu"],
  ATT: ["I", "Ile"], ATC: ["I", "Ile"], ATA: ["I", "Ile"], ATG: ["M", "Met"],
  GTT: ["V", "Val"], GTC: ["V", "Val"], GTA: ["V", "Val"], GTG: ["V", "Val"],
  TCT: ["S", "Ser"], TCC: ["S", "Ser"], TCA: ["S", "Ser"], TCG: ["S", "Ser"],
  CCT: ["P", "Pro"], CCC: ["P", "Pro"], CCA: ["P", "Pro"], CCG: ["P", "Pro"],
  ACT: ["T", "Thr"], ACC: ["T", "Thr"], ACA: ["T", "Thr"], ACG: ["T", "Thr"],
  GCT: ["A", "Ala"], GCC: ["A", "Ala"], GCA: ["A", "Ala"], GCG: ["A", "Ala"],
  TAT: ["Y", "Tyr"], TAC: ["Y", "Tyr"], TAA: ["*", "***"], TAG: ["*", "***"],
  CAT: ["H", "His"], CAC: ["H", "His"], CAA: ["Q", "Gln"], CAG: ["Q", "Gln"],
  AAT: ["N", "Asn"], AAC: ["N", "Asn"], AAA: ["K", "Lys"], AAG: ["K", "Lys"],
  GAT: ["D", "Asp"], GAC: ["D", "Asp"], GAA: ["E", "Glu"], GAG: ["E", "Glu"],
  TGT: ["C", "Cys"], TGC: ["C", "Cys"], TGA: ["*", "***"], TGG: ["W", "Trp"],
  CGT: ["R", "Arg"], CGC: ["R", "Arg"], CGA: ["R", "Arg"], CGG: ["R", "Arg"],
  AGT: ["S", "Ser"], AGC: ["S", "Ser"], AGA: ["R", "Arg"], AGG: ["R", "Arg"],
  GGT: ["G", "Gly"], GGC: ["G", "Gly"], GGA: ["G", "Gly"], GGG: ["G", "Gly"],
};

export interface CodonTranslation {
  one: string;
  three: string;
  isStart: boolean;
  isStop: boolean;
}

export function translateCodon(codon: string): CodonTranslation {
  const upper = codon.toUpperCase().replace(/U/g, "T");
  const hit = CODON_TABLE_STANDARD[upper];
  if (!hit) {
    return { one: "X", three: "Xaa", isStart: false, isStop: false };
  }
  return {
    one: hit[0],
    three: hit[1],
    isStart: upper === "ATG",
    isStop: hit[0] === "*",
  };
}

/**
 * Formats base-pair lengths cleanly (`2,686 bp`, `10 kb`, `500 bp`).
 */
export function formatBp(bp: number, compact = false): string {
  const rounded = Math.round(bp);
  if (compact && rounded >= 1000) {
    const kb = rounded / 1000;
    return Number.isInteger(kb) ? `${kb} kb` : `${kb.toFixed(1)} kb`;
  }
  return `${rounded.toLocaleString("en-US")} bp`;
}

/**
 * Helper to draw a curved directional arrow polygon along a circular track.
 * Supports clockwise (`strand === 1`), counter-clockwise (`strand === -1`),
 * and undirected (`strand === 0`) arcs.
 */
export function traceCurvedArrowArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  innerRadius: number,
  outerRadius: number,
  startAngle: number,
  endAngle: number,
  strand: Strand
): void {
  const sweep = endAngle - startAngle;
  if (sweep <= 0.0001) return;

  const midRadius = (innerRadius + outerRadius) / 2;
  const thickness = Math.max(2, outerRadius - innerRadius);
  const maxHeadRad = Math.min(sweep * 0.42, (thickness * 1.15) / Math.max(10, midRadius));
  const flare = Math.min(2.2, thickness * 0.16);

  ctx.beginPath();

  if (strand === 0 || sweep < 0.012) {
    ctx.arc(cx, cy, outerRadius, startAngle, endAngle, false);
    ctx.arc(cx, cy, innerRadius, endAngle, startAngle, true);
    ctx.closePath();
    return;
  }

  if (strand === 1) {
    // Clockwise 5' -> 3' arrowhead at endAngle
    const bodyEnd = endAngle - maxHeadRad;
    ctx.arc(cx, cy, outerRadius, startAngle, bodyEnd, false);
    const outerFlare = polarToCartesian(cx, cy, outerRadius + flare, bodyEnd);
    const tip = polarToCartesian(cx, cy, midRadius, endAngle);
    const innerFlare = polarToCartesian(cx, cy, Math.max(1, innerRadius - flare), bodyEnd);
    ctx.lineTo(outerFlare.x, outerFlare.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.lineTo(innerFlare.x, innerFlare.y);
    ctx.arc(cx, cy, innerRadius, bodyEnd, startAngle, true);
    ctx.closePath();
  } else {
    // Counter-clockwise 5' -> 3' arrowhead at startAngle
    const bodyStart = startAngle + maxHeadRad;
    const tip = polarToCartesian(cx, cy, midRadius, startAngle);
    const outerFlare = polarToCartesian(cx, cy, outerRadius + flare, bodyStart);
    const innerFlare = polarToCartesian(cx, cy, Math.max(1, innerRadius - flare), bodyStart);
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(outerFlare.x, outerFlare.y);
    ctx.arc(cx, cy, outerRadius, bodyStart, endAngle, false);
    ctx.arc(cx, cy, innerRadius, endAngle, bodyStart, true);
    ctx.lineTo(innerFlare.x, innerFlare.y);
    ctx.closePath();
  }
}
