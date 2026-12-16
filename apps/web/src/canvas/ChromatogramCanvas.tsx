/**
 * ChromatogramCanvas — 120fps Retina HTML5 Canvas 2D Sanger electropherogram renderer.
 *
 * Features:
 * - 4-dye fluorescence traces (`A` emerald, `C` blue, `G` amber/slate, `T` rose) aligned to PLOC2 peakLocations.
 * - Overlaid Phred quality histogram bars with Q20 (amber) and Q30 (emerald) reference threshold lines.
 * - Mott quality-trimmed region shading (`[0, trimStart)` & `[trimEnd, len)`).
 * - Reference sequence comparison row with crisp SNP / insertion / deletion callouts.
 * - Smooth horizontal zoom & pan, vertical signal gain control, and Jump-to-Mismatch controls.
 */

import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  Ab1TraceData,
  AlignmentResult,
  AlignmentVariant,
  BaseChannel,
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
import { computeFrameDtSec, damp } from "./motion";

/** Structural mixed-peak / heterozygous base marker rendered on the chromatogram. */
export interface ChromatogramMixedPeak {
  readPos: number;
  sampleIndex?: number;
  primaryBase: BaseChannel | string;
  secondaryBase: BaseChannel | string;
  iupacCode: string;
  secondaryRatio: number;
}

export interface ChromatogramCanvasProps {
  trace: Ab1TraceData;
  alignment?: AlignmentResult | null;
  variants?: AlignmentVariant[];
  mixedPeaks?: ChromatogramMixedPeak[];
  referenceSequence?: string;
  referenceOffset?: number;
  theme?: CanvasThemeMode;
  showQualityBars?: boolean;
  showTrimRegions?: boolean;
  showReferenceRow?: boolean;
  className?: string;
  onBaseClick?: (baseIndex: number, refPos?: number) => void;
  onVariantSelect?: (variant: AlignmentVariant) => void;
}

export interface ChromatogramCanvasHandle {
  scrollToBase: (baseIndex: number) => void;
  jumpToNextMismatch: () => AlignmentVariant | null;
  jumpToPrevMismatch: () => AlignmentVariant | null;
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;
}

interface TraceCamera {
  /** Leftmost trace sample index currently in view. */
  sampleStart: number;
  /** Trace sample points per CSS pixel (lower = more zoomed in). */
  samplesPerPx: number;
  targetSampleStart: number;
  targetSamplesPerPx: number;
  /** Vertical fluorescence amplitude multiplier. */
  gain: number;
}

const CHANNELS: BaseChannel[] = ["A", "C", "G", "T"];

export const ChromatogramCanvas = forwardRef<
  ChromatogramCanvasHandle,
  ChromatogramCanvasProps
>(function ChromatogramCanvas(
  {
    trace,
    alignment = null,
    variants: variantsProp,
    mixedPeaks = [],
    referenceSequence,
    referenceOffset = 0,
    theme: themeMode = "dark",
    showQualityBars = true,
    showTrimRegions = true,
    showReferenceRow = true,
    className = "",
    onBaseClick,
    onVariantSelect,
  },
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef({ width: 780, height: 280 });
  const rafIdRef = useRef<number | null>(null);
  const lastFrameTsRef = useRef<number>(0);

  const theme = useMemo(() => getCanvasTheme(themeMode), [themeMode]);

  const mixedPeakByReadIdx = useMemo(() => {
    const map = new Map<number, ChromatogramMixedPeak>();
    for (const mp of mixedPeaks) {
      map.set(mp.readPos, mp);
    }
    return map;
  }, [mixedPeaks]);

  // Compute trace length and robust 98th-percentile signal max for crisp auto-scaling
  const traceStats = useMemo(() => {
    let maxLen = 0;
    let peakVal = 1;
    for (const ch of CHANNELS) {
      const arr = trace.traces[ch] ?? [];
      maxLen = Math.max(maxLen, arr.length);
      for (let i = 0; i < arr.length; i += 2) {
        if (arr[i] > peakVal) peakVal = arr[i];
      }
    }
    return {
      totalSamples: Math.max(1, maxLen),
      maxIntensity: Math.max(100, peakVal),
    };
  }, [trace]);

  // Build base-index -> reference base & variant lookup map
  const { mismatchList, variantByReadIdx, refBaseByReadIdx } = useMemo(() => {
    const list: AlignmentVariant[] = [];
    const varMap = new Map<number, AlignmentVariant>();
    const refMap = new Map<number, string>();

    const sourceVariants = variantsProp ?? alignment?.variants ?? [];
    for (const v of sourceVariants) {
      list.push(v);
      varMap.set(v.readPos, v);
    }

    if (alignment && alignment.alignedRef && alignment.alignedRead) {
      let readCursor = alignment.readStart;
      for (let i = 0; i < alignment.alignedRead.length; i++) {
        const rb = alignment.alignedRead[i];
        const rf = alignment.alignedRef[i];
        if (rb !== "-") {
          refMap.set(readCursor, rf);
          if (rf !== rb && rf !== "-" && !varMap.has(readCursor)) {
            const synthetic: AlignmentVariant = {
              id: `diff-${readCursor}`,
              refPos: alignment.refStart + i,
              refEnd: alignment.refStart + i + 1,
              readPos: readCursor,
              refBase: rf,
              readBase: rb,
              type: "substitution",
              impact: "non_coding",
              quality: trace.qualities[readCursor],
            };
            list.push(synthetic);
            varMap.set(readCursor, synthetic);
          }
          readCursor++;
        }
      }
    } else if (referenceSequence) {
      for (let i = 0; i < trace.sequence.length; i++) {
        const refIdx = i + referenceOffset;
        if (refIdx >= 0 && refIdx < referenceSequence.length) {
          const rf = referenceSequence[refIdx].toUpperCase();
          const rb = trace.sequence[i].toUpperCase();
          refMap.set(i, rf);
          if (rf !== rb && !varMap.has(i)) {
            const synthetic: AlignmentVariant = {
              id: `refdiff-${i}`,
              refPos: refIdx,
              refEnd: refIdx + 1,
              readPos: i,
              refBase: rf,
              readBase: rb,
              type: "substitution",
              impact: "non_coding",
              quality: trace.qualities[i],
            };
            list.push(synthetic);
            varMap.set(i, synthetic);
          }
        }
      }
    }

    list.sort((a, b) => a.readPos - b.readPos);
    return {
      mismatchList: list,
      variantByReadIdx: varMap,
      refBaseByReadIdx: refMap,
    };
  }, [alignment, referenceOffset, referenceSequence, trace.qualities, trace.sequence, variantsProp]);

  // Only React state is the mismatch pill index counter (never touched during pan/zoom/hover)
  const [activeMismatchIdx, setActiveMismatchIdx] = useState(0);

  const cameraRef = useRef<TraceCamera>({
    sampleStart: 0,
    samplesPerPx: 0.75,
    targetSampleStart: 0,
    targetSamplesPerPx: 0.75,
    gain: 1,
  });

  // Initialize view at trimStart when trace changes
  useEffect(() => {
    const startPeak = trace.peakLocations[Math.max(0, trace.trimStart - 2)] ?? 0;
    cameraRef.current = {
      sampleStart: startPeak,
      samplesPerPx: 0.75,
      targetSampleStart: startPeak,
      targetSamplesPerPx: 0.75,
      gain: 1,
    };
    setActiveMismatchIdx(0);
  }, [trace]);

  const hoverRef = useRef<{ x: number; y: number; baseIndex: number | null; sample: number } | null>(
    null
  );
  const dragRef = useRef<{ active: boolean; startX: number; startSample: number; moved: boolean }>({
    active: false,
    startX: 0,
    startSample: 0,
    moved: false,
  });

  const propsRef = useRef({
    trace,
    theme,
    traceStats,
    mismatchList,
    variantByReadIdx,
    refBaseByReadIdx,
    mixedPeaks,
    mixedPeakByReadIdx,
    showQualityBars,
    showTrimRegions,
    showReferenceRow,
    onBaseClick,
    onVariantSelect,
  });

  propsRef.current = {
    trace,
    theme,
    traceStats,
    mismatchList,
    variantByReadIdx,
    refBaseByReadIdx,
    mixedPeaks,
    mixedPeakByReadIdx,
    showQualityBars,
    showTrimRegions,
    showReferenceRow,
    onBaseClick,
    onVariantSelect,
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
    const cam = cameraRef.current;
    const totalSamples = p.traceStats.totalSamples;

    const minSpp = 0.15;
    const maxSpp = Math.max(2, totalSamples / Math.max(100, width - 32));
    cam.targetSamplesPerPx = Math.max(minSpp, Math.min(maxSpp, cam.targetSamplesPerPx));
    const maxStart = Math.max(0, totalSamples - width * cam.targetSamplesPerPx * 0.6);
    cam.targetSampleStart = Math.max(0, Math.min(maxStart, cam.targetSampleStart));

    let needsAnotherFrame = false;
    if (
      Math.abs(cam.targetSampleStart - cam.sampleStart) > 0.3 ||
      Math.abs(cam.targetSamplesPerPx - cam.samplesPerPx) > 0.002
    ) {
      cam.sampleStart = damp(cam.sampleStart, cam.targetSampleStart, 15, dt);
      cam.samplesPerPx = damp(cam.samplesPerPx, cam.targetSamplesPerPx, 15, dt);
      if (
        Math.abs(cam.targetSampleStart - cam.sampleStart) > 0.3 ||
        Math.abs(cam.targetSamplesPerPx - cam.samplesPerPx) > 0.002
      ) {
        needsAnotherFrame = true;
      } else {
        cam.sampleStart = cam.targetSampleStart;
        cam.samplesPerPx = cam.targetSamplesPerPx;
      }
    } else {
      cam.sampleStart = cam.targetSampleStart;
      cam.samplesPerPx = cam.targetSamplesPerPx;
    }

    const sampleToX = (s: number) => (s - cam.sampleStart) / cam.samplesPerPx;
    const xToSample = (x: number) => cam.sampleStart + x * cam.samplesPerPx;

    // Clear canvas
    ctx.fillStyle = t.bg;
    ctx.fillRect(0, 0, width, height);

    const hasRef = p.showReferenceRow && p.refBaseByReadIdx.size > 0;
    const headerH = 22;
    const baseRowY = headerH + 6;
    const refRowY = baseRowY + 18;
    const traceTop = hasRef ? refRowY + 22 : baseRowY + 22;
    const traceBottom = height - 22;
    const traceH = Math.max(50, traceBottom - traceTop);

    const visSampleStart = Math.max(0, Math.floor(xToSample(0)) - 4);
    const visSampleEnd = Math.min(totalSamples - 1, Math.ceil(xToSample(width)) + 4);

    // 1. Trimmed low-quality region shading
    if (p.showTrimRegions && p.trace.peakLocations.length > 0) {
      const trimLeftSample =
        p.trace.trimStart > 0
          ? p.trace.peakLocations[Math.min(p.trace.peakLocations.length - 1, p.trace.trimStart)] ?? 0
          : 0;
      const trimRightSample =
        p.trace.trimEnd < p.trace.sequence.length
          ? p.trace.peakLocations[Math.max(0, p.trace.trimEnd - 1)] ?? totalSamples
          : totalSamples;

      ctx.save();
      ctx.fillStyle =
        t.mode === "dark" ? "rgba(148, 163, 184, 0.10)" : "rgba(15, 23, 42, 0.06)";

      if (trimLeftSample > 0) {
        const xEnd = sampleToX(trimLeftSample);
        if (xEnd > 0) {
          ctx.fillRect(0, traceTop, Math.min(width, xEnd), traceH);
          ctx.strokeStyle = withAlpha(t.verificationWarn, 0.55);
          ctx.lineWidth = 1.25;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(xEnd, headerH);
          ctx.lineTo(xEnd, traceBottom);
          ctx.stroke();
        }
      }

      if (trimRightSample < totalSamples) {
        const xStart = sampleToX(trimRightSample);
        if (xStart < width) {
          ctx.fillRect(Math.max(0, xStart), traceTop, width - Math.max(0, xStart), traceH);
          ctx.strokeStyle = withAlpha(t.verificationWarn, 0.55);
          ctx.lineWidth = 1.25;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(xStart, headerH);
          ctx.lineTo(xStart, traceBottom);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 2. Phred Quality Histogram Bars + Q20/Q30 Threshold Lines
    const peaks = p.trace.peakLocations;
    const quals = p.trace.qualities;
    const seq = p.trace.sequence;

    if (p.showQualityBars && peaks.length > 0) {
      ctx.save();
      const maxQ = 60;
      const qToY = (q: number) => traceBottom - (Math.min(maxQ, q) / maxQ) * (traceH * 0.92);

      // Q20 & Q30 horizontal dashed guides
      const q20Y = qToY(20);
      const q30Y = qToY(30);

      ctx.setLineDash([3, 4]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = withAlpha(t.verificationWarn, 0.42);
      ctx.beginPath();
      ctx.moveTo(0, q20Y);
      ctx.lineTo(width, q20Y);
      ctx.stroke();

      ctx.strokeStyle = withAlpha(t.verificationOk, 0.38);
      ctx.beginPath();
      ctx.moveTo(0, q30Y);
      ctx.lineTo(width, q30Y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Quality bar per visible peak
      for (let i = 0; i < peaks.length; i++) {
        const s = peaks[i];
        if (s < visSampleStart - 20 || s > visSampleEnd + 20) continue;
        const x = sampleToX(s);
        const prevS = i > 0 ? peaks[i - 1] : s - 10;
        const nextS = i < peaks.length - 1 ? peaks[i + 1] : s + 10;
        const barW = Math.max(2, ((nextS - prevS) * 0.42) / cam.samplesPerPx);
        const q = quals[i] ?? 0;
        const topY = qToY(q);
        const color =
          q >= 30 ? t.verificationOk : q >= 20 ? "#38BDF8" : t.verificationErr;

        ctx.fillStyle = withAlpha(color, t.mode === "dark" ? 0.14 : 0.12);
        ctx.fillRect(x - barW / 2, topY, barW, traceBottom - topY);
      }

      // Q20 / Q30 right-aligned micro-labels
      ctx.font = `500 9px ${FONT_MONO}`;
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillStyle = withAlpha(t.verificationWarn, 0.85);
      ctx.fillText("Q20", width - 8, q20Y - 2);
      ctx.fillStyle = withAlpha(t.verificationOk, 0.85);
      ctx.fillText("Q30", width - 8, q30Y - 2);
      ctx.restore();
    }

    // 3. 4-Dye Electropherogram Curves (A emerald, C blue, G amber/slate, T rose)
    const dyeColors: Record<BaseChannel, string> =
      t.mode === "dark"
        ? {
            A: "#10B981", // Emerald
            C: "#3B82F6", // Blue
            G: "#F59E0B", // Amber (crisp luminous on obsidian)
            T: "#F43F5E", // Rose
          }
        : {
            A: "#059669", // Emerald
            C: "#2563EB", // Blue
            G: "#334155", // Classic Sanger Slate-Black on white paper
            T: "#E11D48", // Rose
          };

    const yScale = (traceH * 0.88 * cam.gain) / p.traceStats.maxIntensity;
    const sampleStep = Math.max(1, Math.floor(cam.samplesPerPx * 0.75));

    ctx.save();
    // Clip to trace plot area so boosted vertical gain stays clean
    ctx.beginPath();
    ctx.rect(0, traceTop, width, traceH + 2);
    ctx.clip();

    for (const ch of CHANNELS) {
      const arr = p.trace.traces[ch];
      if (!arr || arr.length === 0) continue;

      ctx.beginPath();
      let started = false;
      for (let s = visSampleStart; s <= visSampleEnd && s < arr.length; s += sampleStep) {
        const x = sampleToX(s);
        const y = traceBottom - arr[s] * yScale;
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.strokeStyle = dyeColors[ch];
      ctx.lineWidth = t.mode === "dark" ? 1.65 : 1.5;
      ctx.lineJoin = "round";
      ctx.stroke();
    }
    ctx.restore();

    // Baseline divider
    ctx.strokeStyle = t.borderStrong;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, traceBottom);
    ctx.lineTo(width, traceBottom);
    ctx.stroke();

    // 4. Peak-Aligned Called Base Strip, Ruler Indices & Reference Comparison Row
    const pxPerBaseEstimate =
      peaks.length >= 2 ? (peaks[peaks.length - 1] - peaks[0]) / peaks.length / cam.samplesPerPx : 12;
    const showBaseChars = pxPerBaseEstimate >= 6.5;

    ctx.save();
    for (let i = 0; i < seq.length; i++) {
      const s = peaks[i];
      if (s === undefined || s < visSampleStart - 15 || s > visSampleEnd + 15) continue;
      const x = sampleToX(s);
      const base = seq[i].toUpperCase();
      const variant = p.variantByReadIdx.get(i);
      const refBase = p.refBaseByReadIdx.get(i);
      const isTrimmed = i < p.trace.trimStart || i >= p.trace.trimEnd;

      // Index tick every 10 bases
      if ((i + 1) % 10 === 0 || i === 0) {
        ctx.font = `500 9.5px ${FONT_MONO}`;
        ctx.fillStyle = t.textMuted;
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        ctx.fillText(String(i + 1), x, headerH - 3);
      }

      // Mismatch vertical highlight column
      const mixedPeak = p.mixedPeakByReadIdx.get(i);
      if (variant) {
        const vColor =
          variant.type === "deletion"
            ? t.verificationWarn
            : variant.type === "insertion"
              ? "#A855F7"
              : t.verificationErr;
        ctx.fillStyle = withAlpha(vColor, t.mode === "dark" ? 0.16 : 0.12);
        ctx.fillRect(x - Math.max(5, pxPerBaseEstimate / 2), baseRowY - 2, Math.max(10, pxPerBaseEstimate), traceBottom - baseRowY + 2);

        // Top callout pill indicator
        ctx.fillStyle = vColor;
        ctx.fillRect(x - 4, baseRowY - 3, 8, 2.5);
      }

      // Heterozygous / Mixed-Peak Amber Diamond Marker + IUPAC Code
      if (mixedPeak) {
        const amber = t.verificationWarn;
        if (!variant) {
          ctx.fillStyle = withAlpha(amber, t.mode === "dark" ? 0.1 : 0.08);
          ctx.fillRect(
            x - Math.max(4, pxPerBaseEstimate * 0.42),
            traceTop,
            Math.max(8, pxPerBaseEstimate * 0.84),
            traceBottom - traceTop
          );
        }
        const dy = traceTop + 7;
        const r = 4;
        ctx.beginPath();
        ctx.moveTo(x, dy - r);
        ctx.lineTo(x + r, dy);
        ctx.lineTo(x, dy + r);
        ctx.lineTo(x - r, dy);
        ctx.closePath();
        ctx.fillStyle = amber;
        ctx.fill();
        ctx.strokeStyle = t.bg;
        ctx.lineWidth = 1;
        ctx.stroke();

        if (showBaseChars) {
          ctx.font = `700 9px ${FONT_MONO}`;
          ctx.fillStyle = amber;
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillText(mixedPeak.iupacCode, x, dy + r + 1.5);
        }
      }

      if (showBaseChars) {
        ctx.font = `700 12px ${FONT_MONO}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const baseColor =
          dyeColors[base as BaseChannel] ?? t.bases.N;
        ctx.fillStyle = isTrimmed ? withAlpha(baseColor, 0.45) : baseColor;
        ctx.fillText(base, x, baseRowY + 8);

        if (hasRef && refBase) {
          const isDiff = refBase !== base;
          if (isDiff) {
            traceRoundedRect(ctx, x - 6.5, refRowY + 1, 13, 15, 3);
            ctx.fillStyle = t.verificationErr;
            ctx.fill();
            ctx.fillStyle = "#FFFFFF";
          } else {
            ctx.fillStyle = t.textMuted;
          }
          ctx.font = `${isDiff ? 700 : 500} 11px ${FONT_MONO}`;
          ctx.fillText(refBase, x, refRowY + 8.5);
        }
      }
    }

    // Row labels on left edge
    ctx.font = `600 9px ${FONT_MONO}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = t.surfaceGlass;
    ctx.fillRect(0, baseRowY - 1, 34, hasRef ? 38 : 19);
    ctx.fillStyle = t.textMuted;
    ctx.fillText("READ", 5, baseRowY + 8);
    if (hasRef) {
      ctx.fillText("REF", 5, refRowY + 8.5);
    }
    ctx.restore();

    // 5. Hover Crosshair & Tooltip
    const hover = hoverRef.current;
    if (hover && !dragRef.current.active) {
      ctx.save();
      ctx.strokeStyle = withAlpha(t.textMuted, 0.45);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hover.x, headerH);
      ctx.lineTo(hover.x, traceBottom);
      ctx.stroke();
      ctx.restore();

      if (hover.baseIndex !== null && hover.baseIndex < seq.length) {
        const bi = hover.baseIndex;
        const base = seq[bi];
        const q = quals[bi] ?? 0;
        const refB = p.refBaseByReadIdx.get(bi);
        const variant = p.variantByReadIdx.get(bi);
        const mp = p.mixedPeakByReadIdx.get(bi);
        const sampleIdx = peaks[bi] ?? Math.round(hover.sample);

        const lines = [
          `Called: ${base} · Phred Q${q} · Peak #${sampleIdx}`,
          `A:${p.trace.traces.A[sampleIdx] ?? 0} C:${p.trace.traces.C[sampleIdx] ?? 0} G:${p.trace.traces.G[sampleIdx] ?? 0} T:${p.trace.traces.T[sampleIdx] ?? 0}`,
        ];
        if (mp) {
          lines.unshift(
            `Mixed Peak: ${mp.primaryBase}/${mp.secondaryBase} (${mp.iupacCode}, ${Math.round(mp.secondaryRatio * 100)}%)`
          );
        }
        if (refB) {
          lines.unshift(
            variant
              ? `Mismatch: Ref ${refB} → Read ${base}${variant.aaChange ? ` (${variant.aaChange})` : ""}`
              : `Reference: ${refB} (match)`
          );
        }

        drawCanvasTooltip(
          ctx,
          t,
          width,
          height,
          hover.x,
          hover.y,
          `Base ${bi + 1} (${p.trace.sampleName || p.trace.fileName})`,
          lines,
          variant
            ? t.verificationErr
            : mp
              ? t.verificationWarn
              : dyeColors[base as BaseChannel] ?? t.bases.N
        );
      }
    }

    // 6. Bottom Minimap Scrubber Bar
    const scrubY = height - 12;
    const scrubW = Math.max(40, width - 24);
    traceRoundedRect(ctx, 12, scrubY, scrubW, 5, 2.5);
    ctx.fillStyle = t.bgSubtle;
    ctx.fill();

    const thumbStartFrac = cam.sampleStart / totalSamples;
    const thumbWidthFrac = Math.min(1, (width * cam.samplesPerPx) / totalSamples);
    traceRoundedRect(
      ctx,
      12 + thumbStartFrac * scrubW,
      scrubY,
      Math.max(18, thumbWidthFrac * scrubW),
      5,
      2.5
    );
    ctx.fillStyle = t.selectionStroke;
    ctx.fill();

    // Mark mixed peaks on bottom minimap scrubber in amber
    for (const mp of p.mixedPeaks) {
      const s = mp.sampleIndex ?? peaks[mp.readPos];
      if (s === undefined) continue;
      const mx = 12 + (s / totalSamples) * scrubW;
      ctx.fillStyle = t.verificationWarn;
      ctx.fillRect(mx - 1, scrubY - 1.5, 2, 8);
    }

    // Mark mismatches on bottom minimap scrubber
    for (const v of p.mismatchList) {
      const s = peaks[v.readPos];
      if (s === undefined) continue;
      const mx = 12 + (s / totalSamples) * scrubW;
      ctx.fillStyle = t.verificationErr;
      ctx.fillRect(mx - 1, scrubY - 2, 2.5, 9);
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

  useEffect(() => {
    scheduleRender();
  }, [
    trace,
    alignment,
    variantsProp,
    mixedPeaks,
    referenceSequence,
    referenceOffset,
    themeMode,
    showQualityBars,
    showTrimRegions,
    showReferenceRow,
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

  const scrollToBase = useCallback(
    (baseIndex: number) => {
      const peaks = propsRef.current.trace.peakLocations;
      const clamped = Math.max(0, Math.min(peaks.length - 1, baseIndex));
      const sample = peaks[clamped] ?? 0;
      const cam = cameraRef.current;
      cam.targetSampleStart = Math.max(0, sample - (sizeRef.current.width * cam.targetSamplesPerPx) * 0.45);
      scheduleRender();
    },
    [scheduleRender]
  );

  const jumpToMismatchAt = useCallback(
    (nextIndex: number): AlignmentVariant | null => {
      const list = propsRef.current.mismatchList;
      if (list.length === 0) return null;
      const wrapped = ((nextIndex % list.length) + list.length) % list.length;
      setActiveMismatchIdx(wrapped);
      const target = list[wrapped];
      scrollToBase(target.readPos);
      propsRef.current.onVariantSelect?.(target);
      return target;
    },
    [scrollToBase]
  );

  const zoomBy = useCallback(
    (factor: number, anchorX?: number) => {
      const cam = cameraRef.current;
      const ax = anchorX ?? sizeRef.current.width / 2;
      const anchorSample = cam.targetSampleStart + ax * cam.targetSamplesPerPx;
      const nextSpp = cam.targetSamplesPerPx / factor;
      cam.targetSamplesPerPx = nextSpp;
      cam.targetSampleStart = Math.max(0, anchorSample - ax * nextSpp);
      scheduleRender();
    },
    [scheduleRender]
  );

  const resetView = useCallback(() => {
    const startPeak =
      propsRef.current.trace.peakLocations[Math.max(0, propsRef.current.trace.trimStart - 2)] ?? 0;
    cameraRef.current.targetSampleStart = startPeak;
    cameraRef.current.targetSamplesPerPx = 0.75;
    cameraRef.current.gain = 1;
    scheduleRender();
  }, [scheduleRender]);

  const adjustGain = useCallback(
    (multiplier: number) => {
      cameraRef.current.gain = Math.max(0.35, Math.min(4, cameraRef.current.gain * multiplier));
      scheduleRender();
    },
    [scheduleRender]
  );

  useImperativeHandle(
    ref,
    () => ({
      scrollToBase,
      jumpToNextMismatch: () => jumpToMismatchAt(activeMismatchIdx + 1),
      jumpToPrevMismatch: () => jumpToMismatchAt(activeMismatchIdx - 1),
      zoomIn: () => zoomBy(1.35),
      zoomOut: () => zoomBy(1 / 1.35),
      resetView,
    }),
    [activeMismatchIdx, jumpToMismatchAt, resetView, scrollToBase, zoomBy]
  );

  // Wheel zoom & horizontal pan
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;

      if (e.ctrlKey || e.metaKey) {
        const factor = Math.exp(-e.deltaY * 0.008);
        zoomBy(factor, mx);
      } else {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        cameraRef.current.targetSampleStart += delta * cameraRef.current.targetSamplesPerPx * 1.1;
        scheduleRender();
      }
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [scheduleRender, zoomBy]);

  const findNearestBase = useCallback((sample: number): number | null => {
    const peaks = propsRef.current.trace.peakLocations;
    if (peaks.length === 0) return null;
    // Binary search for closest peak
    let lo = 0;
    let hi = peaks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (peaks[mid] < sample) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(peaks[lo - 1] - sample) < Math.abs(peaks[lo] - sample)) {
      return lo - 1;
    }
    return lo;
  }, []);

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    canvas.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      startX: x,
      startSample: cameraRef.current.targetSampleStart,
      moved: false,
    };
  }, []);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const drag = dragRef.current;

      if (drag.active) {
        const dx = x - drag.startX;
        if (Math.abs(dx) > 3) drag.moved = true;
        cameraRef.current.targetSampleStart =
          drag.startSample - dx * cameraRef.current.samplesPerPx;
        canvas.style.cursor = "grabbing";
        scheduleRender();
        return;
      }

      const sample = cameraRef.current.sampleStart + x * cameraRef.current.samplesPerPx;
      const baseIndex = findNearestBase(sample);
      hoverRef.current = { x, y, baseIndex, sample };
      canvas.style.cursor = "grab";
      scheduleRender();
    },
    [findNearestBase, scheduleRender]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const drag = dragRef.current;

      if (!drag.moved) {
        const sample = cameraRef.current.sampleStart + x * cameraRef.current.samplesPerPx;
        const baseIndex = findNearestBase(sample);
        if (baseIndex !== null) {
          const variant = propsRef.current.variantByReadIdx.get(baseIndex);
          propsRef.current.onBaseClick?.(baseIndex, variant?.refPos);
          if (variant) propsRef.current.onVariantSelect?.(variant);
        }
      }

      drag.active = false;
      drag.moved = false;
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
      scheduleRender();
    },
    [findNearestBase, scheduleRender]
  );

  const handlePointerLeave = useCallback(() => {
    if (!dragRef.current.active) {
      hoverRef.current = null;
      scheduleRender();
    }
  }, [scheduleRender]);

  const controlPillClass =
    themeMode === "light"
      ? "rounded-md border border-slate-200 bg-white/92 text-slate-700 shadow-xs"
      : "rounded-md border border-slate-700/70 bg-slate-900/90 text-slate-200 shadow-xs";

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
        aria-label={`Sanger chromatogram for ${trace.fileName}`}
      />

      {/* Top-Right Jump-to-Mismatch & Zoom/Gain Controls */}
      <div className="pointer-events-auto absolute top-2 right-2 flex items-center gap-1.5 text-[11px]">
        {mismatchList.length > 0 && (
          <div className={`flex items-center gap-1 px-1.5 py-0.5 font-mono ${controlPillClass}`}>
            <button
              type="button"
              onClick={() => jumpToMismatchAt(activeMismatchIdx - 1)}
              className="px-1 hover:text-rose-400"
              title="Previous mismatch"
              aria-label="Previous mismatch"
            >
              ◀
            </button>
            <span className="text-rose-400">
              Diff {Math.min(activeMismatchIdx + 1, mismatchList.length)}/{mismatchList.length}
            </span>
            <button
              type="button"
              onClick={() => jumpToMismatchAt(activeMismatchIdx + 1)}
              className="px-1 hover:text-rose-400"
              title="Next mismatch"
              aria-label="Next mismatch"
            >
              ▶
            </button>
          </div>
        )}

        <div className={`flex items-center gap-0.5 px-1 py-0.5 font-mono ${controlPillClass}`}>
          <button
            type="button"
            onClick={() => adjustGain(1.25)}
            className="px-1.5 hover:opacity-80"
            title="Increase signal amplitude"
            aria-label="Increase signal amplitude"
          >
            ↑
          </button>
          <button
            type="button"
            onClick={() => adjustGain(0.8)}
            className="px-1.5 hover:opacity-80"
            title="Decrease signal amplitude"
            aria-label="Decrease signal amplitude"
          >
            ↓
          </button>
          <span className="mx-0.5 opacity-30">|</span>
          <button
            type="button"
            onClick={() => zoomBy(1.35)}
            className="px-1.5 hover:opacity-80"
            title="Zoom in horizontally"
            aria-label="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => zoomBy(1 / 1.35)}
            className="px-1.5 hover:opacity-80"
            title="Zoom out horizontally"
            aria-label="Zoom out"
          >
            −
          </button>
        </div>
      </div>
    </div>
  );
});
