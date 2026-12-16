/**
 * CrackGene Canvas 2D Theme System ("Modern Native Pro" Dark & Publication Light).
 *
 * Centralizes semantic color tokens, Retina DPI scaling helpers, and drawing
 * primitives shared across all 5 scientific visualization canvases.
 */

import type { BaseChannel, Feature, FeatureType } from "@crackgene/bio-core";

export type CanvasThemeMode = "dark" | "light";

export const FONT_SANS =
  '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

export const FONT_MONO =
  '"JetBrains Mono", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace';

export interface CanvasTheme {
  mode: CanvasThemeMode;
  bg: string;
  bgElevated: string;
  bgSubtle: string;
  surfaceGlass: string;
  border: string;
  borderStrong: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  ringTrack: string;
  ringBackbone: string;
  ringTick: string;
  ringTickMajor: string;
  selectionFill: string;
  selectionStroke: string;
  selectionHandle: string;
  hoverGlow: string;
  leaderLine: string;
  leaderLineMuted: string;
  enzymeUnique: string;
  enzymeMulti: string;
  enzymeBlocked: string;
  primerDefault: string;
  primerFlap: string;
  verificationOk: string;
  verificationWarn: string;
  verificationErr: string;
  verificationUncovered: string;
  gcHigh: string;
  gcLow: string;
  gcBaseline: string;
  crisprHigh: string;
  crisprMid: string;
  crisprLow: string;
  tooltipBg: string;
  tooltipBorder: string;
  tooltipText: string;
  tooltipMuted: string;
  bases: Record<BaseChannel | "U" | "N", string>;
  baseBg: Record<BaseChannel | "U" | "N", string>;
  codonStartBg: string;
  codonStartText: string;
  codonStopBg: string;
  codonStopText: string;
  codonBgEven: string;
  codonBgOdd: string;
  codonText: string;
  featurePalette: Record<string, string>;
}

const SEMANTIC_DARK_FEATURES: Record<string, string> = {
  promoter: "#F59E0B",
  enhancer: "#FBBF24",
  RBS: "#FB923C",
  operator: "#F97316",
  regulatory: "#F59E0B",
  CDS: "#6366F1",
  gene: "#06B6D4",
  exon: "#38BDF8",
  intron: "#64748B",
  reporter: "#22D3EE",
  tag: "#38BDF8",
  signal_peptide: "#818CF8",
  linker: "#94A3B8",
  resistance: "#10B981",
  rep_origin: "#A855F7",
  oriT: "#C084FC",
  terminator: "#F43F5E",
  polyA_signal: "#FB7185",
  primer_bind: "#14B8A6",
  gRNA: "#2DD4BF",
  sgRNA_scaffold: "#0EA5E9",
  MCS: "#E879F9",
  LTR: "#EC4899",
  recombination_site: "#A78BFA",
  protein_bind: "#FBBF24",
  misc_binding: "#94A3B8",
  ncRNA: "#06B6D4",
  misc_feature: "#64748B",
  source: "#475569",
};

const SEMANTIC_LIGHT_FEATURES: Record<string, string> = {
  promoter: "#D97706",
  enhancer: "#B45309",
  RBS: "#EA580C",
  operator: "#C2410C",
  regulatory: "#D97706",
  CDS: "#4F46E5",
  gene: "#0891B2",
  exon: "#0284C7",
  intron: "#64748B",
  reporter: "#0E7490",
  tag: "#0284C7",
  signal_peptide: "#4338CA",
  linker: "#475569",
  resistance: "#059669",
  rep_origin: "#7C3AED",
  oriT: "#9333EA",
  terminator: "#E11D48",
  polyA_signal: "#BE123C",
  primer_bind: "#0D9488",
  gRNA: "#0F766E",
  sgRNA_scaffold: "#0369A1",
  MCS: "#A21CAF",
  LTR: "#DB2777",
  recombination_site: "#6D28D9",
  protein_bind: "#B45309",
  misc_binding: "#475569",
  ncRNA: "#0891B2",
  misc_feature: "#475569",
  source: "#64748B",
};

export const DARK_THEME: CanvasTheme = {
  mode: "dark",
  bg: "#0B0D12",
  bgElevated: "#121621",
  bgSubtle: "#161B28",
  surfaceGlass: "rgba(18, 22, 33, 0.86)",
  border: "rgba(148, 163, 184, 0.16)",
  borderStrong: "rgba(148, 163, 184, 0.32)",
  textPrimary: "#F1F5F9",
  textSecondary: "#CBD5E1",
  textMuted: "#64748B",
  ringTrack: "rgba(148, 163, 184, 0.10)",
  ringBackbone: "rgba(203, 213, 225, 0.42)",
  ringTick: "rgba(148, 163, 184, 0.28)",
  ringTickMajor: "rgba(226, 232, 240, 0.58)",
  selectionFill: "rgba(99, 102, 241, 0.20)",
  selectionStroke: "#818CF8",
  selectionHandle: "#A5B4FC",
  hoverGlow: "rgba(255, 255, 255, 0.35)",
  leaderLine: "rgba(148, 163, 184, 0.42)",
  leaderLineMuted: "rgba(148, 163, 184, 0.22)",
  enzymeUnique: "#F8FAFC",
  enzymeMulti: "#94A3B8",
  enzymeBlocked: "#FB7185",
  primerDefault: "#14B8A6",
  primerFlap: "#5EEAD4",
  verificationOk: "#10B981",
  verificationWarn: "#F59E0B",
  verificationErr: "#F43F5E",
  verificationUncovered: "rgba(148, 163, 184, 0.18)",
  gcHigh: "rgba(6, 182, 212, 0.65)",
  gcLow: "rgba(245, 158, 11, 0.65)",
  gcBaseline: "rgba(148, 163, 184, 0.20)",
  crisprHigh: "#10B981",
  crisprMid: "#F59E0B",
  crisprLow: "#F43F5E",
  tooltipBg: "rgba(15, 19, 28, 0.94)",
  tooltipBorder: "rgba(148, 163, 184, 0.26)",
  tooltipText: "#F8FAFC",
  tooltipMuted: "#94A3B8",
  bases: {
    A: "#34D399", // Emerald
    C: "#60A5FA", // Blue
    G: "#FBBF24", // Amber
    T: "#FB7185", // Rose
    U: "#FB7185",
    N: "#94A3B8",
  },
  baseBg: {
    A: "rgba(16, 185, 129, 0.12)",
    C: "rgba(59, 130, 246, 0.12)",
    G: "rgba(245, 158, 11, 0.12)",
    T: "rgba(244, 63, 94, 0.12)",
    U: "rgba(244, 63, 94, 0.12)",
    N: "rgba(148, 163, 184, 0.10)",
  },
  codonStartBg: "rgba(16, 185, 129, 0.28)",
  codonStartText: "#6EE7B7",
  codonStopBg: "rgba(244, 63, 94, 0.28)",
  codonStopText: "#FDA4AF",
  codonBgEven: "rgba(99, 102, 241, 0.16)",
  codonBgOdd: "rgba(99, 102, 241, 0.08)",
  codonText: "#E2E8F0",
  featurePalette: SEMANTIC_DARK_FEATURES,
};

export const LIGHT_THEME: CanvasTheme = {
  mode: "light",
  bg: "#FFFFFF",
  bgElevated: "#F8FAFC",
  bgSubtle: "#F1F5F9",
  surfaceGlass: "rgba(255, 255, 255, 0.92)",
  border: "rgba(15, 23, 42, 0.12)",
  borderStrong: "rgba(15, 23, 42, 0.26)",
  textPrimary: "#0F172A",
  textSecondary: "#334155",
  textMuted: "#64748B",
  ringTrack: "rgba(15, 23, 42, 0.06)",
  ringBackbone: "rgba(15, 23, 42, 0.55)",
  ringTick: "rgba(15, 23, 42, 0.22)",
  ringTickMajor: "rgba(15, 23, 42, 0.65)",
  selectionFill: "rgba(79, 70, 229, 0.14)",
  selectionStroke: "#4F46E5",
  selectionHandle: "#3730A3",
  hoverGlow: "rgba(15, 23, 42, 0.20)",
  leaderLine: "rgba(51, 65, 85, 0.45)",
  leaderLineMuted: "rgba(100, 116, 139, 0.28)",
  enzymeUnique: "#0F172A",
  enzymeMulti: "#475569",
  enzymeBlocked: "#E11D48",
  primerDefault: "#0D9488",
  primerFlap: "#0F766E",
  verificationOk: "#059669",
  verificationWarn: "#D97706",
  verificationErr: "#E11D48",
  verificationUncovered: "rgba(15, 23, 42, 0.12)",
  gcHigh: "rgba(8, 145, 178, 0.72)",
  gcLow: "rgba(217, 119, 6, 0.72)",
  gcBaseline: "rgba(15, 23, 42, 0.16)",
  crisprHigh: "#059669",
  crisprMid: "#D97706",
  crisprLow: "#E11D48",
  tooltipBg: "rgba(15, 23, 42, 0.94)",
  tooltipBorder: "rgba(15, 23, 42, 0.20)",
  tooltipText: "#F8FAFC",
  tooltipMuted: "#CBD5E1",
  bases: {
    A: "#059669", // Deep Emerald
    C: "#2563EB", // Deep Blue
    G: "#B45309", // Deep Amber
    T: "#E11D48", // Deep Rose
    U: "#E11D48",
    N: "#64748B",
  },
  baseBg: {
    A: "rgba(5, 150, 105, 0.08)",
    C: "rgba(37, 99, 235, 0.08)",
    G: "rgba(180, 83, 9, 0.08)",
    T: "rgba(225, 29, 72, 0.08)",
    U: "rgba(225, 29, 72, 0.08)",
    N: "rgba(100, 116, 139, 0.08)",
  },
  codonStartBg: "rgba(5, 150, 105, 0.18)",
  codonStartText: "#047857",
  codonStopBg: "rgba(225, 29, 72, 0.18)",
  codonStopText: "#BE123C",
  codonBgEven: "rgba(79, 70, 229, 0.12)",
  codonBgOdd: "rgba(79, 70, 229, 0.06)",
  codonText: "#1E293B",
  featurePalette: SEMANTIC_LIGHT_FEATURES,
};

export function getCanvasTheme(mode: CanvasThemeMode = "dark"): CanvasTheme {
  return mode === "light" ? LIGHT_THEME : DARK_THEME;
}

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * Resolves a feature's semantic display color, honoring explicit custom hex colors
 * while falling back to the CrackGene jewel-toned semantic palette.
 */
export function getFeatureColor(
  feature: Pick<Feature, "type" | "color">,
  theme: CanvasTheme
): string {
  if (feature.color && HEX_COLOR_RE.test(feature.color.trim())) {
    return feature.color.trim();
  }
  const byType = theme.featurePalette[feature.type as FeatureType];
  return byType ?? theme.featurePalette.misc_feature;
}

/**
 * Parses a #RRGGBB or #RGB hex string into RGB channels.
 */
export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace("#", "").trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return { r, g, b };
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return { r, g, b };
    }
  }
  return { r: 99, g: 102, b: 241 };
}

/**
 * Converts a hex color into an rgba() string with the requested alpha.
 */
export function withAlpha(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  const clamped = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${clamped.toFixed(3)})`;
}

/**
 * Returns high-contrast foreground text color (#FFFFFF or #0F172A) for a fill color.
 */
export function getContrastTextColor(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.6 ? "#0F172A" : "#FFFFFF";
}

/**
 * Configures an HTML5 Canvas element for crisp Retina (devicePixelRatio) rendering.
 * Returns the 2D context scaled to CSS pixel coordinates.
 */
export function setupRetinaCanvas(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number
): CanvasRenderingContext2D | null {
  const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 3) : 1;
  const targetW = Math.max(1, Math.floor(cssWidth * dpr));
  const targetH = Math.max(1, Math.floor(cssHeight * dpr));

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/**
 * Traces a rounded rectangle path cleanly across all Canvas 2D environments.
 */
export function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Renders a crisp floating canvas HUD tooltip with zero React re-renders.
 */
export function drawCanvasTooltip(
  ctx: CanvasRenderingContext2D,
  theme: CanvasTheme,
  viewportWidth: number,
  viewportHeight: number,
  anchorX: number,
  anchorY: number,
  title: string,
  lines: string[],
  accentColor?: string
): void {
  ctx.save();
  const padX = 11;
  const padY = 8;
  const lineH = 16;
  const titleH = 18;

  ctx.font = `600 12px ${FONT_SANS}`;
  let maxW = ctx.measureText(title).width + (accentColor ? 14 : 0);

  ctx.font = `400 11px ${FONT_MONO}`;
  for (const line of lines) {
    maxW = Math.max(maxW, ctx.measureText(line).width);
  }

  const boxW = Math.min(Math.max(120, maxW + padX * 2), Math.max(160, viewportWidth - 20));
  const boxH = padY * 2 + titleH + lines.length * lineH + (lines.length > 0 ? 3 : 0);

  let x = anchorX + 14;
  let y = anchorY - boxH - 10;
  if (x + boxW > viewportWidth - 10) {
    x = anchorX - boxW - 14;
  }
  if (x < 10) x = 10;
  if (y < 10) {
    y = anchorY + 18;
  }
  if (y + boxH > viewportHeight - 10) {
    y = Math.max(10, viewportHeight - boxH - 10);
  }

  // Subtle elevation shadow
  ctx.shadowColor = "rgba(0, 0, 0, 0.32)";
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;
  traceRoundedRect(ctx, x, y, boxW, boxH, 8);
  ctx.fillStyle = theme.tooltipBg;
  ctx.fill();

  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.strokeStyle = theme.tooltipBorder;
  ctx.lineWidth = 1;
  ctx.stroke();

  let cursorX = x + padX;
  const titleY = y + padY + 12;
  if (accentColor) {
    ctx.beginPath();
    ctx.arc(cursorX + 4, titleY - 4, 4, 0, Math.PI * 2);
    ctx.fillStyle = accentColor;
    ctx.fill();
    cursorX += 13;
  }

  ctx.font = `600 12px ${FONT_SANS}`;
  ctx.fillStyle = theme.tooltipText;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(title, cursorX, titleY, boxW - padX * 2 - (accentColor ? 13 : 0));

  ctx.font = `400 11px ${FONT_MONO}`;
  ctx.fillStyle = theme.tooltipMuted;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(
      lines[i],
      x + padX,
      y + padY + titleH + 3 + (i + 1) * lineH - 3,
      boxW - padX * 2
    );
  }
  ctx.restore();
}
