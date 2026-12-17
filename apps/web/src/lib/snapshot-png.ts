/**
 * Offscreen HTML5 Canvas PNG rasterizer for pStash circular and linear construct maps.
 *
 * Converts deterministic `@pstash/bio-core` SVG plasmid maps into crisp 2x retina PNG
 * bytes (`Uint8Array`) suitable for Notion File Upload API embeds, clipboard, and exports.
 */

import {
  type Construct,
  type SvgTheme,
  exportCircularMapSvg,
  exportLinearMapSvg,
} from "@pstash/bio-core";

export interface RasterizeConstructMapPngOptions {
  /** Force circular or linear layout (defaults to `"auto"` using `construct.topology`). */
  mode?: "auto" | "circular" | "linear";
  /** Light or dark map palette (defaults to `"light"` for Notion documents). */
  theme?: SvgTheme;
  /** Logical SVG width in CSS pixels (before `scale`). */
  width?: number;
  /** Logical SVG height in CSS pixels (before `scale`). */
  height?: number;
  /** Retina pixel multiplier (defaults to `2`). */
  scale?: number;
  /** Explicit restriction enzymes to render on the map. */
  enzymes?: string[];
  /** Show restriction enzyme cut ticks and labels (default: `true`). */
  showEnzymes?: boolean;
  /** Maximum enzyme labels to render (default: 14 circular / 16 linear). */
  maxEnzymes?: number;
  /** Show scale bar (default: `true`). */
  showScaleBar?: boolean;
}

function parseSvgDimensions(
  svg: string,
  fallbackW: number,
  fallbackH: number,
): { width: number; height: number } {
  const widthMatch = /\bwidth="(\d+(?:\.\d+)?)"/i.exec(svg);
  const heightMatch = /\bheight="(\d+(?:\.\d+)?)"/i.exec(svg);
  if (widthMatch && heightMatch) {
    const w = Number(widthMatch[1]);
    const h = Number(heightMatch[1]);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      return { width: w, height: h };
    }
  }
  const vbMatch = /\bviewBox="0\s+0\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)"/i.exec(svg);
  if (vbMatch) {
    const w = Number(vbMatch[1]);
    const h = Number(vbMatch[2]);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      return { width: w, height: h };
    }
  }
  return { width: fallbackW, height: fallbackH };
}

/**
 * Render a construct's circular or linear SVG map onto a 2x offscreen HTML5 Canvas
 * and return lossless PNG bytes (`Uint8Array`).
 */
export async function rasterizeConstructMapPng(
  construct: Construct,
  opts: RasterizeConstructMapPngOptions = {},
): Promise<Uint8Array> {
  if (
    typeof document === "undefined" ||
    typeof Image === "undefined" ||
    typeof Blob === "undefined"
  ) {
    throw new Error("PNG map rasterization requires a browser DOM Canvas environment.");
  }

  const mode =
    opts.mode && opts.mode !== "auto"
      ? opts.mode
      : construct.topology === "circular"
        ? "circular"
        : "linear";
  const theme = opts.theme ?? "light";

  const svg =
    mode === "circular"
      ? exportCircularMapSvg(construct, {
          width: opts.width,
          height: opts.height,
          theme,
          enzymes: opts.enzymes,
          showEnzymes: opts.showEnzymes,
          maxEnzymes: opts.maxEnzymes,
          showScaleBar: opts.showScaleBar,
        })
      : exportLinearMapSvg(construct, {
          width: opts.width,
          height: opts.height,
          theme,
          enzymes: opts.enzymes,
          showEnzymes: opts.showEnzymes,
          maxEnzymes: opts.maxEnzymes,
          showScaleBar: opts.showScaleBar,
        });

  const dims = parseSvgDimensions(
    svg,
    opts.width ?? (mode === "circular" ? 840 : 920),
    opts.height ?? (mode === "circular" ? 720 : 320),
  );
  const scale = Math.max(1, Math.min(4, opts.scale ?? 2));

  const svgBlob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const canUseObjectUrl =
    typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  const objectUrl = canUseObjectUrl ? URL.createObjectURL(svgBlob) : null;
  const imgSrc =
    objectUrl ?? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () =>
        reject(
          new Error(`Failed to decode plasmid map SVG into Image for "${construct.name}".`),
        );
      img.src = imgSrc;
    });

    const logicalW = dims.width || img.naturalWidth || 840;
    const logicalH = dims.height || img.naturalHeight || 720;

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(logicalW * scale);
    canvas.height = Math.round(logicalH * scale);

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Could not acquire 2D canvas context for PNG rasterization.");
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, logicalW, logicalH);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error("Canvas toBlob('image/png') returned null."));
          return;
        }
        resolve(blob);
      }, "image/png");
    });

    return new Uint8Array(await pngBlob.arrayBuffer());
  } finally {
    if (objectUrl && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
