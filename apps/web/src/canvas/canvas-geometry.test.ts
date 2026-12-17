import { describe, expect, it } from "vitest";
import {
  HALF_PI,
  TWO_PI,
  angleToBp,
  bpToAngle,
  bpToRowCol,
  circularDragToSelection,
  colToPixelX,
  complementBase,
  computeBasesPerRow,
  computeCircularLod,
  computeGcContent,
  computeGcProfile,
  computeLinearLod,
  computeVirtualRowMetrics,
  formatBp,
  getFeatureCircularSpan,
  getLinearFeatureSpans,
  getSelectionLength,
  hitTestCircularArcs,
  hitTestRects,
  intervalsOverlap,
  isBpInSelection,
  layoutRadialLabels,
  normalizeCircularRange,
  packIntervalsIntoLanes,
  pixelXToCol,
  polarToCartesian,
  recomputeAnchoredScrollTop,
  reverseComplement,
  rowColToBp,
  translateCodon,
} from "./geometry";
import {
  createWheelGestureClassifier,
  normalizeWheelDelta,
} from "./motion";
import {
  DARK_THEME,
  FONT_MONO,
  FONT_PRESETS,
  FONT_SANS,
  LIGHT_THEME,
  getCanvasFonts,
  getCanvasTheme,
  getContrastTextColor,
  getFeatureColor,
  getRelativeLuminance,
  hexToRgb,
  truncateTextWithEllipsis,
  withAlpha,
} from "./theme";

describe("polar coordinate & angle-to-bp math", () => {
  it("maps 0 bp to 12 o'clock (-PI/2) and proceeds clockwise", () => {
    expect(bpToAngle(0, 2686)).toBeCloseTo(-HALF_PI, 6);
    expect(bpToAngle(671.5, 2686)).toBeCloseTo(0, 6);
    expect(bpToAngle(1343, 2686)).toBeCloseTo(HALF_PI, 6);
    expect(bpToAngle(2014.5, 2686)).toBeCloseTo(Math.PI, 6);
  });

  it("round-trips bpToAngle -> angleToBp cleanly across the full plasmid", () => {
    const len = 2686;
    for (const bp of [0, 1, 120, 671, 1343, 2015, 2685]) {
      const a = bpToAngle(bp, len);
      expect(angleToBp(a, len)).toBe(bp);
    }
    // Full rotation wraps back to 0
    expect(angleToBp(-HALF_PI + TWO_PI, len)).toBe(0);
    // Negative angle just before 12 o'clock maps near end of plasmid
    expect(angleToBp(-HALF_PI - 0.01, len)).toBeGreaterThan(2670);
  });

  it("computes polarToCartesian accurately", () => {
    const top = polarToCartesian(100, 100, 50, -HALF_PI);
    expect(top.x).toBeCloseTo(100, 6);
    expect(top.y).toBeCloseTo(50, 6);
    const right = polarToCartesian(100, 100, 50, 0);
    expect(right.x).toBeCloseTo(150, 6);
    expect(right.y).toBeCloseTo(100, 6);
  });
});

describe("circular selection arc normalization & origin wrapping", () => {
  const len = 2686;

  it("normalizes standard non-wrapping ranges", () => {
    const norm = normalizeCircularRange(100, 500, len, true);
    expect(norm).toEqual({ start: 100, end: 500, wrapsOrigin: false, length: 400 });
    expect(getSelectionLength({ start: 100, end: 500 }, len, true)).toBe(400);
    expect(isBpInSelection(100, { start: 100, end: 500 }, len, true)).toBe(true);
    expect(isBpInSelection(499, { start: 100, end: 500 }, len, true)).toBe(true);
    expect(isBpInSelection(500, { start: 100, end: 500 }, len, true)).toBe(false);
  });

  it("normalizes circular origin-wrapping ranges (start > end)", () => {
    const norm = normalizeCircularRange(2500, 150, len, true);
    expect(norm).toEqual({
      start: 2500,
      end: 150,
      wrapsOrigin: true,
      length: 336, // (2686 - 2500) + 150
    });
    expect(isBpInSelection(2685, norm, len, true)).toBe(true);
    expect(isBpInSelection(0, norm, len, true)).toBe(true);
    expect(isBpInSelection(149, norm, len, true)).toBe(true);
    expect(isBpInSelection(150, norm, len, true)).toBe(false);
    expect(isBpInSelection(1000, norm, len, true)).toBe(false);
  });

  it("handles clockwise and counter-clockwise circular drags across origin 0", () => {
    // Clockwise drag from 2600 by +1/4 turn (~672 bp) wraps past 0
    const cw = circularDragToSelection(2600, HALF_PI, len);
    expect(cw.wrapsOrigin).toBe(true);
    expect(cw.start).toBe(2600);
    expect(cw.end).toBeCloseTo(586, -1);

    // Counter-clockwise drag from 100 by -1/4 turn wraps backwards past 0
    const ccw = circularDragToSelection(100, -HALF_PI, len);
    expect(ccw.wrapsOrigin).toBe(true);
    expect(ccw.end).toBe(100);
    expect(ccw.start).toBeGreaterThan(2000);

    // Counter-clockwise drag starting from bp 0 produces a clean non-wrapping [start, seqLength) range!
    const ccwFromZero = circularDragToSelection(0, -HALF_PI, len);
    expect(ccwFromZero.wrapsOrigin).toBe(false);
    expect(ccwFromZero.end).toBe(len);
    expect(ccwFromZero.start).toBeGreaterThan(1900);
    expect(ccwFromZero.start).toBeLessThan(len);
    expect(getSelectionLength(ccwFromZero, len, true)).toBe(len - ccwFromZero.start);
  });

  it("handles multi-segment origin-wrapping features for both circular and linear views", () => {
    const wrappingFeature = {
      segments: [
        { start: 2500, end: 2686 },
        { start: 0, end: 120 },
      ],
    };
    const circ = getFeatureCircularSpan(wrappingFeature, len);
    expect(circ.wrapsOrigin).toBe(true);
    expect(circ.start).toBe(2500);
    expect(circ.end).toBe(120);
    expect(circ.length).toBe(306);

    const linearSpans = getLinearFeatureSpans({ segments: [{ start: 2500, end: 120 }] }, len);
    expect(linearSpans).toEqual([
      { start: 2500, end: 2686 },
      { start: 0, end: 120 },
    ]);
  });
});

describe("track lane packing (linear & circular)", () => {
  it("packs overlapping linear features into non-overlapping lanes", () => {
    const result = packIntervalsIntoLanes(
      [
        { id: "a", start: 100, end: 900, data: "a" },
        { id: "b", start: 300, end: 700, data: "b" },
        { id: "c", start: 600, end: 1100, data: "c" },
        { id: "d", start: 1200, end: 1500, data: "d" },
      ],
      3000,
      { circular: false, minGapBp: 10 }
    );

    expect(result.laneCount).toBe(3);

    // Verify no two items in the same lane collide
    for (let lane = 0; lane < result.laneCount; lane++) {
      const inLane = result.items.filter((x) => x.lane === lane);
      for (let i = 0; i < inLane.length; i++) {
        for (let j = i + 1; j < inLane.length; j++) {
          expect(
            intervalsOverlap(
              inLane[i].start,
              inLane[i].end,
              false,
              inLane[j].start,
              inLane[j].end,
              false,
              3000,
              10,
              false
            )
          ).toBe(false);
        }
      }
    }
  });

  it("detects circular origin-wrapping collisions during lane packing", () => {
    const result = packIntervalsIntoLanes(
      [
        { id: "wrap", start: 2500, end: 200, wrapsOrigin: true, data: "wrap" },
        { id: "early", start: 50, end: 350, data: "early" },
        { id: "far", start: 1000, end: 1400, data: "far" },
      ],
      2686,
      { circular: true, minGapBp: 15 }
    );

    const wrapItem = result.items.find((x) => x.id === "wrap")!;
    const earlyItem = result.items.find((x) => x.id === "early")!;
    const farItem = result.items.find((x) => x.id === "far")!;

    expect(wrapItem.lane).not.toBe(earlyItem.lane);
    expect(farItem.lane).toBe(wrapItem.lane);
  });
});

describe("radial label de-collision", () => {
  it("separates 20 tightly clustered labels on both left and right sides with zero vertical overlap", () => {
    const inputs = [];
    // 10 clustered on the right near 3 o'clock, 10 clustered on the left near 9 o'clock
    for (let i = 0; i < 10; i++) {
      inputs.push({
        id: `R${i}`,
        text: `EcoR${i}`,
        angle: -0.15 + i * 0.03,
        anchorRadius: 150,
        color: "#F8FAFC",
        priority: 10 - i,
      });
      inputs.push({
        id: `L${i}`,
        text: `BamH${i}`,
        angle: Math.PI - 0.15 + i * 0.03,
        anchorRadius: 150,
        color: "#F8FAFC",
        priority: 10 - i,
      });
    }

    const minGap = 16;
    const laidOut = layoutRadialLabels(inputs, {
      cx: 320,
      cy: 260,
      labelRadius: 185,
      elbowLength: 14,
      minVerticalGap: minGap,
      minY: 20,
      maxY: 500,
    });

    expect(laidOut).toHaveLength(20);

    for (const side of ["right", "left"] as const) {
      const col = laidOut
        .filter((l) => l.side === side)
        .sort((a, b) => a.y - b.y);
      expect(col).toHaveLength(10);

      for (let i = 1; i < col.length; i++) {
        expect(col[i].y - col[i - 1].y).toBeGreaterThanOrEqual(minGap - 0.01);
      }
      expect(col[0].y).toBeGreaterThanOrEqual(20);
      expect(col[col.length - 1].y).toBeLessThanOrEqual(500);
    }
  });

  it("culls lower-priority labels when count exceeds maxLabels LOD budget", () => {
    const inputs = Array.from({ length: 40 }, (_, i) => ({
      id: `E${i}`,
      text: `Enz${i}`,
      angle: (i / 40) * TWO_PI,
      anchorRadius: 140,
      color: "#FFF",
      priority: i === 39 ? 999 : i,
    }));

    const out = layoutRadialLabels(inputs, {
      cx: 300,
      cy: 300,
      labelRadius: 170,
      maxLabels: 12,
    });

    expect(out).toHaveLength(12);
    expect(out.some((l) => l.id === "E39")).toBe(true);
  });

  it("caps each side independently to vertical budget so labels never crush below minVerticalGap", () => {
    // 40 labels all crammed on the right side in a tight 160px vertical window
    const inputs = Array.from({ length: 40 }, (_, i) => ({
      id: `R${i}`,
      text: `Site${i}`,
      angle: -HALF_PI + 0.05 + (i / 40) * (Math.PI - 0.1),
      anchorRadius: 120,
      color: "#FFF",
      priority: i === 20 ? 500 : i,
    }));

    const minGap = 16;
    const out = layoutRadialLabels(inputs, {
      cx: 300,
      cy: 200,
      labelRadius: 150,
      minVerticalGap: minGap,
      minY: 120,
      maxY: 280, // availableHeight = 160 -> maxPerSide = floor(160/16) + 1 = 11
      maxLabels: 64,
    });

    expect(out.length).toBeLessThanOrEqual(11);
    expect(out.some((l) => l.id === "R20")).toBe(true);

    const sorted = [...out].sort((a, b) => a.y - b.y);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].y - sorted[i - 1].y).toBeGreaterThanOrEqual(minGap - 0.01);
    }
  });

  it("orders left-side labels monotonically by semicircle angle near 12 & 6 o'clock so leaders never cross", () => {
    const inputs = [
      { id: "topLeft", text: "TopLeft", angle: -HALF_PI - 0.15, anchorRadius: 140, color: "#FFF", priority: 10 },
      { id: "midLeft", text: "MidLeft", angle: Math.PI, anchorRadius: 140, color: "#FFF", priority: 10 },
      { id: "botLeft", text: "BotLeft", angle: HALF_PI + 0.15, anchorRadius: 140, color: "#FFF", priority: 10 },
      { id: "nearTopLeft", text: "NearTop", angle: -HALF_PI - 0.04, anchorRadius: 140, color: "#FFF", priority: 10 },
    ];

    const out = layoutRadialLabels(inputs, {
      cx: 300,
      cy: 300,
      labelRadius: 170,
      minVerticalGap: 16,
      minY: 40,
      maxY: 560,
    });

    const byId = new Map(out.map((l) => [l.id, l]));
    expect(byId.get("nearTopLeft")!.y).toBeLessThan(byId.get("topLeft")!.y);
    expect(byId.get("topLeft")!.y).toBeLessThan(byId.get("midLeft")!.y);
    expect(byId.get("midLeft")!.y).toBeLessThan(byId.get("botLeft")!.y);
  });
});

describe("virtual row math for 100kb+ SequenceCanvas", () => {
  it("computes clean multiples of 10 bases per row", () => {
    const bpr = computeBasesPerRow(820, 9.2, 72, 24, 10, 8);
    expect(bpr % 10).toBe(0);
    expect(bpr).toBeGreaterThanOrEqual(50);
    expect(bpr).toBeLessThanOrEqual(120);
  });

  it("virtualizes a 150,000 bp construct into only a tiny visible row slice", () => {
    const seqLen = 150_000;
    const basesPerRow = 60;
    const rowHeight = 120;
    const viewportHeight = 600;
    const scrollTop = 100_000;

    const metrics = computeVirtualRowMetrics(
      seqLen,
      basesPerRow,
      rowHeight,
      viewportHeight,
      scrollTop,
      2
    );

    expect(metrics.totalRows).toBe(2500);
    expect(metrics.totalHeight).toBe(300_000);
    // Only ~10 rows rendered instead of 2,500!
    expect(metrics.endRow - metrics.startRow + 1).toBeLessThanOrEqual(12);
    expect(metrics.visibleBpStart).toBe(metrics.startRow * basesPerRow);
    expect(metrics.visibleBpEnd).toBeLessThanOrEqual(seqLen);
  });

  it("round-trips bpToRowCol / rowColToBp and colToPixelX / pixelXToCol", () => {
    const basesPerRow = 60;
    for (const bp of [0, 9, 10, 59, 60, 1234, 99999]) {
      const { row, col } = bpToRowCol(bp, basesPerRow);
      expect(rowColToBp(row, col, basesPerRow, 100_000)).toBe(bp);
    }

    for (let col = 0; col < basesPerRow; col++) {
      const x = colToPixelX(col, 70, 9.2, 10, 8);
      expect(pixelXToCol(x + 4, 70, 9.2, basesPerRow, 10, 8)).toBe(col);
    }
  });
});

describe("LOD culling, hit-testing, and sequence helpers", () => {
  it("scales circular and linear LOD ticks smoothly for 2.7 kb vs 200 kb constructs", () => {
    const small = computeCircularLod(2686, 1, 160);
    const huge = computeCircularLod(200_000, 1, 160);
    expect(huge.majorTickStep).toBeGreaterThan(small.majorTickStep);

    const zoomedIn = computeLinearLod(500, 800);
    const zoomedOut = computeLinearLod(50_000, 800);
    expect(zoomedOut.majorTickStep).toBeGreaterThan(zoomedIn.majorTickStep);
  });

  it("hit-tests circular arcs including origin-wrapping features", () => {
    const targets = [
      {
        id: "wrap-origin",
        start: 2500,
        end: 150,
        wrapsOrigin: true,
        innerRadius: 140,
        outerRadius: 160,
        data: "OriginFeat",
      },
    ];
    // Point at 12 o'clock (0 bp) at radius 150 should hit
    const hit = hitTestCircularArcs(200, 50, 200, 200, 2686, targets);
    expect(hit?.data).toBe("OriginFeat");

    // Point at 6 o'clock (1343 bp) should miss
    const miss = hitTestCircularArcs(200, 350, 200, 200, 2686, targets);
    expect(miss).toBeNull();
  });

  it("hit-tests rectangular targets returning topmost match", () => {
    const rects = [
      { id: "back", x: 10, y: 10, width: 100, height: 20, data: "back" },
      { id: "front", x: 50, y: 10, width: 40, height: 20, data: "front" },
    ];
    expect(hitTestRects(60, 15, rects)?.data).toBe("front");
    expect(hitTestRects(20, 15, rects)?.data).toBe("back");
    expect(hitTestRects(200, 200, rects)).toBeNull();
  });

  it("translates start/stop/standard codons and computes GC & complements", () => {
    expect(complementBase("A")).toBe("T");
    expect(complementBase("G")).toBe("C");
    expect(reverseComplement("ATGC")).toBe("GCAT");

    expect(translateCodon("ATG")).toEqual({
      one: "M",
      three: "Met",
      isStart: true,
      isStop: false,
    });
    expect(translateCodon("TAA")).toEqual({
      one: "*",
      three: "***",
      isStart: false,
      isStop: true,
    });
    expect(computeGcContent("GGCCAA")).toBeCloseTo(66.6667, 2);
    expect(computeGcProfile("GGCCAATT", 8)).toHaveLength(8);
    expect(formatBp(2686)).toBe("2,686 bp");
    expect(formatBp(3000, true)).toBe("3 kb");
  });

  it("resolves theme semantic colors cleanly for Dark & Light modes", () => {
    expect(getFeatureColor({ type: "promoter", color: "" }, DARK_THEME)).toBe("#F59E0B");
    expect(getFeatureColor({ type: "resistance", color: "" }, DARK_THEME)).toBe("#10B981");
    expect(getFeatureColor({ type: "rep_origin", color: "" }, DARK_THEME)).toBe("#A855F7");
    expect(getFeatureColor({ type: "CDS", color: "#06B6D4" }, LIGHT_THEME)).toBe("#06B6D4");
    expect(withAlpha("#6366F1", 0.5)).toBe("rgba(99, 102, 241, 0.500)");

    // Precomputed complement bases & aligned tokens
    expect(DARK_THEME.bgElevated).toBe("#12151E");
    expect(DARK_THEME.textMuted).toBe("#8B9BB2");
    expect(LIGHT_THEME.textMuted).toBe("#526071");
    expect(LIGHT_THEME.bases.A).toBe("#046C4E");
    expect(DARK_THEME.mismatchFill).toBe("#E11D48");
    expect(DARK_THEME.basesComplement.A).toContain("0.850");
    expect(LIGHT_THEME.basesComplement.A).toBe("#065F46");

    // Color-blind-safe Okabe-Ito themes
    const darkCb = getCanvasTheme("dark", { colorBlindSafe: true });
    const lightCb = getCanvasTheme("light", { colorBlindSafe: true });
    expect(darkCb.colorBlindSafe).toBe(true);
    expect(darkCb.traceDyes.A).toBe("#00D2A0");
    expect(darkCb.traceDyes.T).toBe("#F97316");
    expect(lightCb.traceDyes.A).toBe("#007259");
    expect(lightCb.traceDyes.T).toBe("#C84B00");
    expect(getFeatureColor({ type: "CDS", color: "#FF0000" }, darkCb)).toBe("#56B4E9");

    // Memoized hexToRgb returns identical cached reference
    expect(hexToRgb("#10B981")).toBe(hexToRgb("#10B981"));

    // Dynamic typography presets (Native Pro default, zero Inter/JetBrains Mono)
    expect(FONT_SANS).toContain("SF Pro Text");
    expect(FONT_MONO).toContain("SF Mono");
    expect(FONT_SANS).not.toContain("Inter");
    expect(FONT_MONO).not.toContain("JetBrains Mono");
    expect(Object.keys(FONT_PRESETS)).toEqual(["native", "plex", "source", "publication"]);

    const plexFonts = getCanvasFonts("plex");
    expect(plexFonts.fontSans).toContain("IBM Plex Sans");
    expect(plexFonts.fontMono).toContain("IBM Plex Mono");

    const sourceTheme = getCanvasTheme("dark", { fontPreset: "source" });
    expect(sourceTheme.fontPreset).toBe("source");
    expect(sourceTheme.fontSans).toContain("Source Sans 3");
    expect(sourceTheme.fontMono).toContain("Source Code Pro");

    const pubTheme = getCanvasTheme("light", { fontPreset: "publication" });
    expect(pubTheme.fontPreset).toBe("publication");
    expect(pubTheme.fontSans).toContain("Helvetica Neue");
    expect(pubTheme.fontMono).toContain("Menlo");
  });

  it("computes true WCAG 2.1 sRGB relative luminance in getContrastTextColor()", () => {
    expect(getRelativeLuminance("#FFFFFF")).toBeCloseTo(1, 4);
    expect(getRelativeLuminance("#000000")).toBeCloseTo(0, 4);

    // Bright mid-saturation fills that old linear formula got wrong (now yield crisp #0F172A!)
    expect(getContrastTextColor("#10B981")).toBe("#0F172A"); // Emerald (7.04:1 vs 2.54:1)
    expect(getContrastTextColor("#14B8A6")).toBe("#0F172A"); // Teal
    expect(getContrastTextColor("#F97316")).toBe("#0F172A"); // Orange
    expect(getContrastTextColor("#D97706")).toBe("#0F172A"); // Amber
    expect(getContrastTextColor("#F43F5E")).toBe("#0F172A"); // Rose-500 (4.86:1 vs 3.67:1)

    // Deep saturated fills yield crisp #FFFFFF
    expect(getContrastTextColor("#4F46E5")).toBe("#FFFFFF"); // Indigo-600
    expect(getContrastTextColor("#6366F1")).toBe("#FFFFFF"); // Indigo-500
    expect(getContrastTextColor("#E11D48")).toBe("#FFFFFF"); // Rose-600 (4.70:1)
    expect(getContrastTextColor("#0F172A")).toBe("#FFFFFF"); // Dark slate
  });

  it("truncates long labels cleanly with ellipsis without squashing", () => {
    // Mock fixed-width 8px/char CanvasRenderingContext2D.measureText
    const mockCtx = {
      measureText: (str: string) => ({ width: str.length * 8 } as TextMetrics),
    };
    expect(truncateTextWithEllipsis(mockCtx, "eGFP", 100)).toBe("eGFP");
    expect(truncateTextWithEllipsis(mockCtx, "Thrombin cleavage site", 80)).toBe("Thrombin…");
    expect(truncateTextWithEllipsis(mockCtx, "6xHis-eGFP", 48)).toBe("6xHis…");
    expect(truncateTextWithEllipsis(mockCtx, "Hello", 4)).toBe("");
    expect(truncateTextWithEllipsis(mockCtx, "", 40)).toBe("");
  });

  it("hit-tests tiny circular features using minSweepRad angular padding", () => {
    const targets = [
      {
        id: "tiny-rbs",
        start: 0,
        end: 6, // 6 bp on 10,000 bp = 0.0037 rad, but drawn with 0.014 rad minSweepRad
        wrapsOrigin: false,
        innerRadius: 140,
        outerRadius: 155,
        minSweepRad: 0.014,
        data: "RBS",
      },
    ];
    // Point at angle -PI/2 + 0.010 rad (past exact 6bp, inside 0.014 rad rendered arc!)
    const pt = polarToCartesian(200, 200, 148, -HALF_PI + 0.01);
    const hit = hitTestCircularArcs(pt.x, pt.y, 200, 200, 10_000, targets);
    expect(hit?.data).toBe("RBS");
  });

  it("preserves visible base coordinate across sequence pane width & track height resizes (H3)", () => {
    // Reproduce 391px (20 bp/row) -> 392px (30 bp/row) boundary at row 100 (bp 2,000 / 1-based 2,001)
    const seqLen = 10_000;
    const rowH = 100;
    const prevScrollTop = 100 * rowH; // row 100 -> bp 2,000
    const nextScrollTop = recomputeAnchoredScrollTop(
      prevScrollTop,
      20,
      rowH,
      30,
      rowH,
      seqLen,
      500
    );
    const nextRow = Math.floor(nextScrollTop / rowH);
    const rowStartBp = nextRow * 30;
    const rowEndBp = rowStartBp + 30;
    expect(2000).toBeGreaterThanOrEqual(rowStartBp);
    expect(2000).toBeLessThan(rowEndBp);

    // Fractional row offset & track height change preserve vertical phase
    const trackChanged = recomputeAnchoredScrollTop(
      100.5 * 100,
      20,
      100,
      20,
      140,
      seqLen,
      500
    );
    expect(trackChanged).toBeCloseTo(100.5 * 140, 3);
  });

  it("locks wheel gesture classification per burst and normalizes deltaMode (M2)", () => {
    expect(normalizeWheelDelta({ deltaX: 0, deltaY: 3, deltaMode: 1 })).toEqual({
      dx: 0,
      dy: 48,
    });
    expect(normalizeWheelDelta({ deltaX: 0, deltaY: 1, deltaMode: 2 })).toEqual({
      dx: 0,
      dy: 480,
    });

    const classifier = createWheelGestureClassifier(160);
    // Trackpad flick starts small (12px), then accelerates past 40px within same burst -> stays trackpad!
    const first = classifier.classify(
      { deltaX: 0, deltaY: 12, deltaMode: 0, ctrlKey: false, metaKey: false },
      1000
    );
    const fast = classifier.classify(
      { deltaX: 0, deltaY: 64, deltaMode: 0, ctrlKey: false, metaKey: false },
      1030
    );
    expect(first.mode).toBe("trackpad");
    expect(fast.mode).toBe("trackpad");

    // After 200ms idle, a discrete mouse wheel notch (deltaY=100) classifies as discrete
    const notch = classifier.classify(
      { deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, metaKey: false },
      1300
    );
    expect(notch.mode).toBe("discrete");
  });

  it("guarantees >=4.5:1 WCAG AA contrast for light-mode bases & complement under selection (M8)", () => {
    const contrastRatio = (fgHex: string, bgHex: string) => {
      const l1 = getRelativeLuminance(fgHex);
      const l2 = getRelativeLuminance(bgHex);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const lightSelectionBg = "#EAE9FC"; // rgba(79, 70, 229, 0.12) over #FFFFFF
    const themes = [
      getCanvasTheme("light", { colorBlindSafe: false }),
      getCanvasTheme("light", { colorBlindSafe: true }),
    ];
    for (const theme of themes) {
      for (const ch of ["A", "C", "G", "T", "U", "N"] as const) {
        expect(contrastRatio(theme.bases[ch], "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.bases[ch], lightSelectionBg)).toBeGreaterThanOrEqual(4.5);
        expect(theme.basesComplement[ch]).toMatch(/^#[0-9A-Fa-f]{6}$/);
        expect(contrastRatio(theme.basesComplement[ch], "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.basesComplement[ch], lightSelectionBg)).toBeGreaterThanOrEqual(
          4.5
        );
      }
    }
  });

  it("handles out-of-order origin-touching segments in getFeatureCircularSpan", () => {
    const feat = {
      id: "ori-wrap-feat",
      name: "WrapCDS",
      type: "CDS" as const,
      strand: 1 as const,
      segments: [
        { start: 0, end: 120 },
        { start: 2500, end: 2686 },
      ],
      color: "#6366f1",
    };
    const span = getFeatureCircularSpan(feat, 2686);
    expect(span.wrapsOrigin).toBe(true);
    expect(span.start).toBe(2500);
    expect(span.end).toBe(120);
    expect(span.length).toBe(306);
  });

  it("packs large batches cleanly with O(N log N) sweep-line and zero lane collisions under minGapBp", () => {
    const seqLen = 10000;
    const intervals = Array.from({ length: 1500 }, (_, i) => {
      const start = (i * 37) % (seqLen - 60);
      return {
        id: `iv-${i}`,
        data: i,
        start,
        end: start + 25 + (i % 15),
        priority: i % 3,
      };
    });

    const t0 = performance.now();
    const res = packIntervalsIntoLanes(intervals, seqLen, {
      circular: false,
      minGapBp: 5,
      maxLanes: 64,
    });
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(200);
    expect(res.items.length).toBe(1500);

    // Group non-overflow lanes and assert pairwise zero collisions under intervalsOverlap(minGapBp)
    const byLane = new Map<number, typeof res.items>();
    for (const item of res.items) {
      if (item.lane >= 63) continue; // cap bucket allowed to overlap
      const arr = byLane.get(item.lane) ?? [];
      arr.push(item);
      byLane.set(item.lane, arr);
    }
    for (const laneItems of byLane.values()) {
      laneItems.sort((a, b) => a.start - b.start);
      for (let i = 1; i < laneItems.length; i++) {
        const prev = laneItems[i - 1];
        const curr = laneItems[i];
        expect(
          intervalsOverlap(
            prev.start,
            prev.end,
            prev.wrapsOrigin ?? false,
            curr.start,
            curr.end,
            curr.wrapsOrigin ?? false,
            seqLen,
            5,
          ),
        ).toBe(false);
      }
    }
  });

  it("respects circular origin wrapping & boundary minGapBp padding and maxLanes capping", () => {
    const seqLen = 1000;
    const res = packIntervalsIntoLanes(
      [
        { id: "near-start", data: "a", start: 2, end: 40 },
        { id: "near-end", data: "b", start: 965, end: 998 },
        { id: "wraps-origin", data: "c", start: 950, end: 50, wrapsOrigin: true },
        { id: "separate", data: "d", start: 200, end: 280 },
      ],
      seqLen,
      { circular: true, minGapBp: 10, maxLanes: 8 },
    );

    const byId = new Map(res.items.map((x) => [x.id, x]));
    // near-start & near-end are within 10bp across origin (dist = 4bp) -> cannot share lane
    expect(byId.get("near-start")!.lane).not.toBe(byId.get("near-end")!.lane);
    // wraps-origin overlaps both near-start and near-end -> distinct third lane
    expect(byId.get("wraps-origin")!.lane).not.toBe(byId.get("near-start")!.lane);
    expect(byId.get("wraps-origin")!.lane).not.toBe(byId.get("near-end")!.lane);
    // distant [200, 280) shares lane 0 cleanly
    expect(byId.get("separate")!.lane).toBe(0);

    // Overflow capping respects maxLanes
    const capped = packIntervalsIntoLanes(
      [
        { id: "o1", data: 1, start: 10, end: 100 },
        { id: "o2", data: 2, start: 10, end: 100 },
        { id: "o3", data: 3, start: 10, end: 100 },
        { id: "o4", data: 4, start: 10, end: 100 },
      ],
      seqLen,
      { circular: false, minGapBp: 0, maxLanes: 2 },
    );
    expect(capped.laneCount).toBeLessThanOrEqual(2);
    expect(capped.items.every((x) => x.lane < 2)).toBe(true);
  });
});
