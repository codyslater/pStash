/**
 * pStash Canvas 2D Theme System ("Modern Native Pro" Dark & Publication Light).
 *
 * Centralizes semantic color tokens, Retina DPI scaling helpers, and drawing
 * primitives shared across all 5 scientific visualization canvases.
 */

import { useEffect, useState } from "react";
import type { BaseChannel, Feature, FeatureType } from "@pstash/bio-core";

export type CanvasThemeMode = "dark" | "light";

export type FontPreset = "native" | "plex" | "source" | "publication";

export type UiScale = "compact" | "default" | "large";

export interface UiScaleDefinition {
  id: UiScale;
  name: string;
  tagline: string;
  bodyPx: string;
  xtermFontSize: number;
}

export const UI_SCALE_ORDER: readonly UiScale[] = ["compact", "default", "large"];

export const UI_SCALE_PRESETS: Record<UiScale, UiScaleDefinition> = {
  compact: {
    id: "compact",
    name: "Compact",
    tagline: "Dense Lab",
    bodyPx: "11.5–12px",
    xtermFontSize: 12,
  },
  default: {
    id: "default",
    name: "Default",
    tagline: "macOS Pro",
    bodyPx: "12.5–13px",
    xtermFontSize: 13,
  },
  large: {
    id: "large",
    name: "Large",
    tagline: "Comfortable",
    bodyPx: "13.5–14px",
    xtermFontSize: 14.5,
  },
};

export const UI_SCALE_LIST: ReadonlyArray<UiScaleDefinition> = [
  UI_SCALE_PRESETS.compact,
  UI_SCALE_PRESETS.default,
  UI_SCALE_PRESETS.large,
];

export function resolveUiScale(raw?: string | null): UiScale {
  if (raw === "compact" || raw === "default" || raw === "large") {
    return raw;
  }
  return "default";
}

export function getUiScaleXtermFontSize(scale?: UiScale): number {
  return UI_SCALE_PRESETS[resolveUiScale(scale)].xtermFontSize;
}

export interface FontPresetDefinition {
  id: FontPreset;
  name: string;
  tagline: string;
  description: string;
  sans: string;
  mono: string;
  sansLabel: string;
  monoLabel: string;
}

const IS_MAC_PLATFORM =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
const IS_WIN_PLATFORM =
  typeof navigator !== "undefined" &&
  /Win/i.test(navigator.platform || navigator.userAgent || "");

export const FONT_PRESETS: Record<FontPreset, FontPresetDefinition> = {
  native: {
    id: "native",
    name: "Native Pro",
    tagline: "System Default",
    description: "SF Pro + SF Mono on macOS · Segoe UI + Cascadia on Windows",
    sans: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif',
    mono: '"SF Mono", ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace',
    sansLabel: IS_MAC_PLATFORM ? "SF Pro" : IS_WIN_PLATFORM ? "Segoe UI" : "System Sans",
    monoLabel: IS_MAC_PLATFORM ? "SF Mono" : IS_WIN_PLATFORM ? "Cascadia Mono" : "System Mono",
  },
  plex: {
    id: "plex",
    name: "IBM Plex",
    tagline: "Precision Lab",
    description: "Engineered neo-grotesque for dense molecular readouts",
    sans: '"IBM Plex Sans", -apple-system, BlinkMacSystemFont, sans-serif',
    mono: '"IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace',
    sansLabel: "IBM Plex Sans",
    monoLabel: "IBM Plex Mono",
  },
  source: {
    id: "source",
    name: "Adobe Source",
    tagline: "Editorial Clarity",
    description: "Open humanist sans paired with crisp Source Code Pro",
    sans: '"Source Sans 3", -apple-system, BlinkMacSystemFont, sans-serif',
    mono: '"Source Code Pro", ui-monospace, Menlo, Consolas, monospace',
    sansLabel: "Source Sans 3",
    monoLabel: "Source Code Pro",
  },
  publication: {
    id: "publication",
    name: "Publication",
    tagline: "Journal Figure",
    description: "Classic Helvetica Neue & Menlo tuned for manuscript figures",
    sans: '"Helvetica Neue", Helvetica, Arial, sans-serif',
    mono: 'Menlo, "SF Mono", Consolas, monospace',
    sansLabel: "Helvetica Neue",
    monoLabel: "Menlo",
  },
};

export const FONT_PRESET_LIST: ReadonlyArray<FontPresetDefinition> = [
  FONT_PRESETS.native,
  FONT_PRESETS.plex,
  FONT_PRESETS.source,
  FONT_PRESETS.publication,
];

export function resolveFontPreset(raw?: string | null): FontPreset {
  if (raw === "plex" || raw === "source" || raw === "publication" || raw === "native") {
    return raw;
  }
  return "native";
}

export function getActiveFontPreset(): FontPreset {
  if (typeof document === "undefined") return "native";
  return resolveFontPreset(document.documentElement.dataset.fontPreset);
}

export function getCanvasFonts(preset?: FontPreset): {
  preset: FontPreset;
  fontSans: string;
  fontMono: string;
} {
  const resolved = resolveFontPreset(preset ?? getActiveFontPreset());
  const def = FONT_PRESETS[resolved];
  return {
    preset: resolved,
    fontSans: def.sans,
    fontMono: def.mono,
  };
}

export interface CanvasThemeOptions {
  colorBlindSafe?: boolean;
  fontPreset?: FontPreset;
}

export const FONT_SANS = FONT_PRESETS.native.sans;

export const FONT_MONO = FONT_PRESETS.native.mono;

export interface CanvasTheme {
  mode: CanvasThemeMode;
  colorBlindSafe: boolean;
  fontPreset: FontPreset;
  fontSans: string;
  fontMono: string;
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
  mismatchFill: string;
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
  /** Precomputed 0.85-opacity complement-strand colors (zero per-frame rgba string allocations). */
  basesComplement: Record<BaseChannel | "U" | "N", string>;
  baseBg: Record<BaseChannel | "U" | "N", string>;
  /** 4-dye Sanger electropherogram channel colors. */
  traceDyes: Record<BaseChannel, string>;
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

const CB_DARK_FEATURES: Record<string, string> = {
  promoter: "#E69F00", // Okabe-Ito Orange
  enhancer: "#F0E442", // Okabe-Ito Yellow
  RBS: "#D55E00", // Okabe-Ito Vermilion
  operator: "#D55E00",
  regulatory: "#E69F00",
  CDS: "#56B4E9", // Okabe-Ito Sky Blue
  gene: "#0072B2", // Okabe-Ito Blue
  exon: "#56B4E9",
  intron: "#8B9BB2",
  reporter: "#00D2A0", // High-contrast Bluish-Green
  tag: "#38BDF8",
  signal_peptide: "#56B4E9",
  linker: "#94A3B8",
  resistance: "#009E73", // Okabe-Ito Bluish-Green
  rep_origin: "#CC79A7", // Okabe-Ito Reddish-Purple
  oriT: "#CC79A7",
  terminator: "#D55E00",
  polyA_signal: "#D55E00",
  primer_bind: "#009E73",
  gRNA: "#00D2A0",
  sgRNA_scaffold: "#56B4E9",
  MCS: "#CC79A7",
  LTR: "#CC79A7",
  recombination_site: "#CC79A7",
  protein_bind: "#E69F00",
  misc_binding: "#94A3B8",
  ncRNA: "#56B4E9",
  misc_feature: "#8B9BB2",
  source: "#64748B",
};

const CB_LIGHT_FEATURES: Record<string, string> = {
  promoter: "#B45309", // Deep Okabe-Ito Amber
  enhancer: "#A16207",
  RBS: "#C84B00", // Deep Vermilion
  operator: "#C84B00",
  regulatory: "#B45309",
  CDS: "#0060B0", // Deep Okabe-Ito Blue
  gene: "#0072B2",
  exon: "#0284C7",
  intron: "#526071",
  reporter: "#007259", // Deep Bluish-Green
  tag: "#0369A1",
  signal_peptide: "#0060B0",
  linker: "#475569",
  resistance: "#007259",
  rep_origin: "#9D3B77", // Deep Reddish-Purple
  oriT: "#9D3B77",
  terminator: "#C84B00",
  polyA_signal: "#C84B00",
  primer_bind: "#007259",
  gRNA: "#007259",
  sgRNA_scaffold: "#0072B2",
  MCS: "#9D3B77",
  LTR: "#9D3B77",
  recombination_site: "#9D3B77",
  protein_bind: "#B45309",
  misc_binding: "#475569",
  ncRNA: "#0060B0",
  misc_feature: "#526071",
  source: "#526071",
};

const HEX_RGB_CACHE = new Map<string, { r: number; g: number; b: number }>();

/**
 * Parses a #RRGGBB or #RGB hex string into RGB channels (memoized).
 */
export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const cached = HEX_RGB_CACHE.get(hex);
  if (cached) return cached;

  const clean = hex.replace("#", "").trim();
  let result: { r: number; g: number; b: number } = { r: 99, g: 102, b: 241 };
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      result = { r, g, b };
    }
  } else if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      result = { r, g, b };
    }
  }

  if (HEX_RGB_CACHE.size > 512) {
    HEX_RGB_CACHE.clear();
  }
  HEX_RGB_CACHE.set(hex, result);
  return result;
}

/**
 * Converts a hex color into an rgba() string with the requested alpha.
 */
export function withAlpha(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  const clamped = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${clamped.toFixed(3)})`;
}

function precomputeComplementBases(
  bases: Record<BaseChannel | "U" | "N", string>,
  alpha = 0.85
): Record<BaseChannel | "U" | "N", string> {
  return {
    A: withAlpha(bases.A, alpha),
    C: withAlpha(bases.C, alpha),
    G: withAlpha(bases.G, alpha),
    T: withAlpha(bases.T, alpha),
    U: withAlpha(bases.U, alpha),
    N: withAlpha(bases.N, alpha),
  };
}

const DARK_BASES: Record<BaseChannel | "U" | "N", string> = {
  A: "#34D399", // Emerald
  C: "#60A5FA", // Blue
  G: "#FBBF24", // Amber
  T: "#FB7185", // Rose
  U: "#FB7185",
  N: "#94A3B8",
};

const LIGHT_BASES: Record<BaseChannel | "U" | "N", string> = {
  A: "#046C4E", // Deep Emerald (>=5.1:1 on white & light selection)
  C: "#1D4ED8", // Deep Blue (>=5.9:1 on white & light selection)
  G: "#92400E", // Deep Amber (>=6.0:1 on white & light selection)
  T: "#BE123C", // Deep Rose (>=5.3:1 on white & light selection)
  U: "#BE123C",
  N: "#475569",
};

// Dedicated opaque complement-strand colors so light-mode contrast stays >=4.5:1 even under selection (M8)
const LIGHT_BASES_COMPLEMENT: Record<BaseChannel | "U" | "N", string> = {
  A: "#065F46",
  C: "#1E40AF",
  G: "#78350F",
  T: "#9F1239",
  U: "#9F1239",
  N: "#475569",
};

const CB_DARK_BASES: Record<BaseChannel | "U" | "N", string> = {
  A: "#00D2A0", // Bluish-green (Deut/Prot ΔE > 22)
  C: "#56B4E9", // Sky blue
  G: "#E2E8F0", // Classic ABI light-neutral
  T: "#F97316", // Vermilion-orange
  U: "#F97316",
  N: "#94A3B8",
};

const CB_LIGHT_BASES: Record<BaseChannel | "U" | "N", string> = {
  A: "#007259", // Deep bluish-green (>=4.9:1 on white & light selection)
  C: "#0060B0", // Deep Okabe-Ito blue (>=5.4:1 on white & light selection)
  G: "#334155", // Classic Sanger slate
  T: "#AE3F00", // Deep vermilion-orange (>=5.0:1 on white & light selection)
  U: "#AE3F00",
  N: "#475569",
};

const CB_LIGHT_BASES_COMPLEMENT: Record<BaseChannel | "U" | "N", string> = {
  A: "#005C47",
  C: "#004D8F",
  G: "#334155",
  T: "#9A3400",
  U: "#9A3400",
  N: "#475569",
};

export const DARK_THEME: CanvasTheme = {
  mode: "dark",
  colorBlindSafe: false,
  fontPreset: "native",
  fontSans: FONT_PRESETS.native.sans,
  fontMono: FONT_PRESETS.native.mono,
  bg: "#0B0D12",
  bgElevated: "#12151E",
  bgSubtle: "#161B28",
  surfaceGlass: "rgba(18, 21, 30, 0.88)",
  border: "rgba(255, 255, 255, 0.08)",
  borderStrong: "rgba(148, 163, 184, 0.30)",
  textPrimary: "#F1F5F9",
  textSecondary: "#CBD5E1",
  textMuted: "#8B9BB2",
  ringTrack: "rgba(148, 163, 184, 0.10)",
  ringBackbone: "rgba(203, 213, 225, 0.46)",
  ringTick: "rgba(148, 163, 184, 0.28)",
  ringTickMajor: "rgba(226, 232, 240, 0.62)",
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
  mismatchFill: "#E11D48",
  gcHigh: "rgba(6, 182, 212, 0.65)",
  gcLow: "rgba(245, 158, 11, 0.65)",
  gcBaseline: "rgba(148, 163, 184, 0.22)",
  crisprHigh: "#10B981",
  crisprMid: "#F59E0B",
  crisprLow: "#F43F5E",
  tooltipBg: "rgba(15, 19, 28, 0.95)",
  tooltipBorder: "rgba(148, 163, 184, 0.26)",
  tooltipText: "#F8FAFC",
  tooltipMuted: "#94A3B8",
  bases: DARK_BASES,
  basesComplement: precomputeComplementBases(DARK_BASES, 0.85),
  baseBg: {
    A: "rgba(16, 185, 129, 0.12)",
    C: "rgba(59, 130, 246, 0.12)",
    G: "rgba(245, 158, 11, 0.12)",
    T: "rgba(244, 63, 94, 0.12)",
    U: "rgba(244, 63, 94, 0.12)",
    N: "rgba(148, 163, 184, 0.10)",
  },
  traceDyes: {
    A: "#10B981",
    C: "#3B82F6",
    G: "#F59E0B",
    T: "#F43F5E",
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
  colorBlindSafe: false,
  fontPreset: "native",
  fontSans: FONT_PRESETS.native.sans,
  fontMono: FONT_PRESETS.native.mono,
  bg: "#FFFFFF",
  bgElevated: "#F8FAFC",
  bgSubtle: "#F1F5F9",
  surfaceGlass: "rgba(255, 255, 255, 0.94)",
  border: "rgba(15, 23, 42, 0.12)",
  borderStrong: "rgba(15, 23, 42, 0.26)",
  textPrimary: "#0F172A",
  textSecondary: "#334155",
  textMuted: "#526071",
  ringTrack: "rgba(15, 23, 42, 0.06)",
  ringBackbone: "rgba(30, 41, 59, 0.72)",
  ringTick: "rgba(15, 23, 42, 0.24)",
  ringTickMajor: "rgba(15, 23, 42, 0.70)",
  selectionFill: "rgba(79, 70, 229, 0.12)",
  selectionStroke: "#4F46E5",
  selectionHandle: "#3730A3",
  hoverGlow: "rgba(15, 23, 42, 0.20)",
  leaderLine: "rgba(51, 65, 85, 0.45)",
  leaderLineMuted: "rgba(82, 96, 113, 0.30)",
  enzymeUnique: "#0F172A",
  enzymeMulti: "#475569",
  enzymeBlocked: "#E11D48",
  primerDefault: "#0D9488",
  primerFlap: "#0F766E",
  verificationOk: "#059669",
  verificationWarn: "#D97706",
  verificationErr: "#E11D48",
  verificationUncovered: "rgba(15, 23, 42, 0.12)",
  mismatchFill: "#E11D48",
  gcHigh: "rgba(8, 145, 178, 0.72)",
  gcLow: "rgba(217, 119, 6, 0.72)",
  gcBaseline: "rgba(15, 23, 42, 0.16)",
  crisprHigh: "#059669",
  crisprMid: "#D97706",
  crisprLow: "#E11D48",
  tooltipBg: "rgba(15, 23, 42, 0.95)",
  tooltipBorder: "rgba(15, 23, 42, 0.22)",
  tooltipText: "#F8FAFC",
  tooltipMuted: "#CBD5E1",
  bases: LIGHT_BASES,
  basesComplement: LIGHT_BASES_COMPLEMENT,
  baseBg: {
    A: "rgba(4, 120, 87, 0.08)",
    C: "rgba(37, 99, 235, 0.08)",
    G: "rgba(180, 83, 9, 0.08)",
    T: "rgba(225, 29, 72, 0.08)",
    U: "rgba(225, 29, 72, 0.08)",
    N: "rgba(82, 96, 113, 0.08)",
  },
  traceDyes: {
    A: "#047857",
    C: "#2563EB",
    G: "#334155",
    T: "#E11D48",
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

export const DARK_CB_THEME: CanvasTheme = {
  ...DARK_THEME,
  colorBlindSafe: true,
  enzymeBlocked: "#F97316",
  verificationOk: "#56B4E9",
  verificationWarn: "#E69F00",
  verificationErr: "#F97316",
  mismatchFill: "#C84B00",
  crisprHigh: "#56B4E9",
  crisprMid: "#E69F00",
  crisprLow: "#F97316",
  bases: CB_DARK_BASES,
  basesComplement: precomputeComplementBases(CB_DARK_BASES, 0.85),
  baseBg: {
    A: "rgba(0, 210, 160, 0.12)",
    C: "rgba(86, 180, 233, 0.12)",
    G: "rgba(226, 232, 240, 0.10)",
    T: "rgba(249, 115, 22, 0.13)",
    U: "rgba(249, 115, 22, 0.13)",
    N: "rgba(148, 163, 184, 0.10)",
  },
  traceDyes: {
    A: "#00D2A0",
    C: "#56B4E9",
    G: "#E2E8F0",
    T: "#F97316",
  },
  codonStartBg: "rgba(86, 180, 233, 0.28)",
  codonStartText: "#7DD3FC",
  codonStopBg: "rgba(249, 115, 22, 0.28)",
  codonStopText: "#FDBA74",
  featurePalette: CB_DARK_FEATURES,
};

export const LIGHT_CB_THEME: CanvasTheme = {
  ...LIGHT_THEME,
  colorBlindSafe: true,
  enzymeBlocked: "#C84B00",
  verificationOk: "#0072B2",
  verificationWarn: "#B45309",
  verificationErr: "#C84B00",
  mismatchFill: "#C84B00",
  crisprHigh: "#0072B2",
  crisprMid: "#B45309",
  crisprLow: "#C84B00",
  bases: CB_LIGHT_BASES,
  basesComplement: CB_LIGHT_BASES_COMPLEMENT,
  baseBg: {
    A: "rgba(0, 114, 89, 0.09)",
    C: "rgba(0, 96, 176, 0.09)",
    G: "rgba(51, 65, 85, 0.08)",
    T: "rgba(200, 75, 0, 0.09)",
    U: "rgba(200, 75, 0, 0.09)",
    N: "rgba(82, 96, 113, 0.08)",
  },
  traceDyes: {
    A: "#007259",
    C: "#0060B0",
    G: "#334155",
    T: "#C84B00",
  },
  codonStartBg: "rgba(0, 114, 178, 0.18)",
  codonStartText: "#0060B0",
  codonStopBg: "rgba(200, 75, 0, 0.18)",
  codonStopText: "#9A3412",
  featurePalette: CB_LIGHT_FEATURES,
};

const CANVAS_THEME_CACHE = new Map<string, CanvasTheme>();

export function getCanvasTheme(
  mode: CanvasThemeMode = "dark",
  options?: CanvasThemeOptions
): CanvasTheme {
  const cb = Boolean(options?.colorBlindSafe);
  const preset = resolveFontPreset(options?.fontPreset ?? getActiveFontPreset());
  const base =
    mode === "light"
      ? cb
        ? LIGHT_CB_THEME
        : LIGHT_THEME
      : cb
        ? DARK_CB_THEME
        : DARK_THEME;
  if (preset === "native") {
    return base;
  }
  const key = `${mode}:${cb ? 1 : 0}:${preset}`;
  const cached = CANVAS_THEME_CACHE.get(key);
  if (cached) return cached;
  const def = FONT_PRESETS[preset];
  const derived: CanvasTheme = {
    ...base,
    fontPreset: preset,
    fontSans: def.sans,
    fontMono: def.mono,
  };
  CANVAS_THEME_CACHE.set(key, derived);
  return derived;
}

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * Resolves a feature's semantic display color, honoring explicit custom hex colors
 * while falling back to the pStash jewel-toned semantic palette (or Okabe-Ito
 * palette when colorBlindSafe mode is enabled).
 */
export function getFeatureColor(
  feature: Pick<Feature, "type" | "color">,
  theme: CanvasTheme,
  options?: CanvasThemeOptions
): string {
  const cb = options?.colorBlindSafe ?? theme.colorBlindSafe;
  if (cb) {
    const palette = theme.mode === "light" ? CB_LIGHT_FEATURES : CB_DARK_FEATURES;
    return palette[feature.type as FeatureType] ?? palette.misc_feature;
  }
  if (feature.color && HEX_COLOR_RE.test(feature.color.trim())) {
    return feature.color.trim();
  }
  const byType = theme.featurePalette[feature.type as FeatureType];
  return byType ?? theme.featurePalette.misc_feature;
}

function srgbToLinear(channel255: number): number {
  const c = channel255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Computes WCAG 2.1 sRGB relative luminance in [0, 1].
 */
export function getRelativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return (
    0.2126 * srgbToLinear(r) +
    0.7152 * srgbToLinear(g) +
    0.0722 * srgbToLinear(b)
  );
}

const DARK_INK_LUMINANCE = getRelativeLuminance("#0F172A");

/**
 * Returns the higher-contrast foreground text color (#FFFFFF or #0F172A) for a fill color
 * using true WCAG 2.1 sRGB relative luminance contrast ratios.
 */
export function getContrastTextColor(hex: string): string {
  const lum = getRelativeLuminance(hex);
  const contrastWhite = 1.05 / (lum + 0.05);
  const contrastDark = (lum + 0.05) / (DARK_INK_LUMINANCE + 0.05);
  return contrastDark >= contrastWhite ? "#0F172A" : "#FFFFFF";
}

/**
 * Truncates text cleanly with an ellipsis (`…`) to fit within `maxWidth` CSS pixels
 * without horizontally squashing glyphs.
 */
export function truncateTextWithEllipsis(
  ctx: Pick<CanvasRenderingContext2D, "measureText">,
  text: string,
  maxWidth: number
): string {
  if (!text || maxWidth <= 0) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  const ellipsisW = ctx.measureText(ellipsis).width;
  if (ellipsisW > maxWidth) return "";

  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  if (lo <= 0) return ellipsis;
  return `${text.slice(0, lo).trimEnd()}${ellipsis}`;
}

/**
 * Snaps 1px hairline coordinates to half-pixels on 1× non-Retina displays for crisp strokes.
 */
export function snapHairline(coord: number, dpr?: number): number {
  const ratio =
    dpr ?? (typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
  return ratio <= 1.01 ? Math.round(coord) + 0.5 : coord;
}

/**
 * Configures an HTML5 Canvas element for crisp Retina (devicePixelRatio) rendering,
 * avoiding fractional-width bilinear blurring with exact targetW/cssWidth scaling.
 */
export function setupRetinaCanvas(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number,
  options?: { dpr?: number; alpha?: boolean }
): CanvasRenderingContext2D | null {
  const dpr =
    options?.dpr ??
    (typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 3) : 1);
  const safeW = Math.max(1, cssWidth);
  const safeH = Math.max(1, cssHeight);
  const targetW = Math.max(1, Math.round(safeW * dpr));
  const targetH = Math.max(1, Math.round(safeH * dpr));

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d", { alpha: options?.alpha ?? false });
  if (!ctx) return null;

  ctx.setTransform(targetW / safeW, 0, 0, targetH / safeH, 0, 0);
  return ctx;
}

/**
 * React hook that tracks `window.devicePixelRatio` across multi-monitor Retina ↔ 1×
 * transitions and triggers a re-render / callback immediately when DPR changes.
 */
export function useDevicePixelRatio(onChange?: (dpr: number) => void): number {
  const [dpr, setDpr] = useState<number>(() =>
    typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 3) : 1
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    let mql: MediaQueryList | null = null;
    const handleChange = () => {
      const next = Math.min(window.devicePixelRatio || 1, 3);
      setDpr(next);
      onChange?.(next);
      subscribe();
    };
    const subscribe = () => {
      if (mql) {
        mql.removeEventListener?.("change", handleChange);
      }
      const cur = window.devicePixelRatio || 1;
      mql = window.matchMedia(`(resolution: ${cur}dppx)`);
      mql.addEventListener?.("change", handleChange);
    };
    subscribe();
    return () => {
      if (mql) {
        mql.removeEventListener?.("change", handleChange);
      }
    };
  }, [onChange]);

  return dpr;
}

/**
 * React hook that tracks the active font preset (either an explicit prop override
 * or `document.documentElement.dataset.fontPreset`) and notifies Canvas 2D renderers
 * immediately when the user switches Typography in Settings or when offline font
 * faces finish decoding (`document.fonts.ready` / `loadingdone`).
 */
export function useCanvasFontPreset(
  override?: FontPreset,
  onFontsChange?: () => void
): FontPreset {
  const [preset, setPreset] = useState<FontPreset>(() =>
    override ? resolveFontPreset(override) : getActiveFontPreset()
  );

  useEffect(() => {
    if (override) {
      const next = resolveFontPreset(override);
      setPreset(next);
      onFontsChange?.();
    } else {
      setPreset(getActiveFontPreset());
    }
  }, [override, onFontsChange]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    let observer: MutationObserver | null = null;

    if (!override && typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(() => {
        const next = getActiveFontPreset();
        setPreset((prev) => (prev === next ? prev : next));
        onFontsChange?.();
      });
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-font-preset"],
      });
    }

    let cancelled = false;
    const fontSet = onFontsChange ? document.fonts : undefined;
    const handleFontsLoaded = () => {
      if (!cancelled) onFontsChange?.();
    };
    if (fontSet) {
      void fontSet.ready.then(handleFontsLoaded);
      fontSet.addEventListener?.("loadingdone", handleFontsLoaded);
    }

    return () => {
      cancelled = true;
      observer?.disconnect();
      fontSet?.removeEventListener?.("loadingdone", handleFontsLoaded);
    };
  }, [override, onFontsChange]);

  return override ? resolveFontPreset(override) : preset;
}

/**
 * Triggers a Canvas 2D redraw callback whenever offline `@fontsource` web fonts
 * finish loading/decoding (`document.fonts.ready` & `loadingdone`).
 */
export function useCanvasFontReady(onFontsReady: () => void): void {
  useEffect(() => {
    if (typeof document === "undefined" || !document.fonts) return;
    let cancelled = false;
    const fontSet = document.fonts;
    const handleReady = () => {
      if (!cancelled) onFontsReady();
    };
    void fontSet.ready.then(handleReady);
    fontSet.addEventListener?.("loadingdone", handleReady);
    return () => {
      cancelled = true;
      fontSet.removeEventListener?.("loadingdone", handleReady);
    };
  }, [onFontsReady]);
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

  ctx.font = `600 12px ${theme.fontSans}`;
  let maxW = ctx.measureText(title).width + (accentColor ? 14 : 0);

  ctx.font = `400 11px ${theme.fontMono}`;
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

  ctx.font = `600 12px ${theme.fontSans}`;
  ctx.fillStyle = theme.tooltipText;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  const maxTitleW = boxW - padX * 2 - (accentColor ? 13 : 0);
  ctx.fillText(truncateTextWithEllipsis(ctx, title, maxTitleW), cursorX, titleY);

  ctx.font = `400 11px ${theme.fontMono}`;
  ctx.fillStyle = theme.tooltipMuted;
  const maxLineW = boxW - padX * 2;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(
      truncateTextWithEllipsis(ctx, lines[i], maxLineW),
      x + padX,
      y + padY + titleH + 3 + (i + 1) * lineH - 3
    );
  }
  ctx.restore();
}
