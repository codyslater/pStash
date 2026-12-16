import type { Feature, FeatureType } from "@crackgene/bio-core";

export type PanelThemeMode = "dark" | "light";

export interface PanelPalette {
  isDark: boolean;
  root: string;
  surface: string;
  surfaceElevated: string;
  surfaceHover: string;
  border: string;
  borderSubtle: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  input: string;
  buttonSecondary: string;
  buttonPrimary: string;
  buttonGhost: string;
  chipInactive: string;
  chipActive: string;
  badgeNeutral: string;
  divider: string;
}

export function getPanelPalette(theme: PanelThemeMode): PanelPalette {
  const isDark = theme === "dark";
  if (isDark) {
    return {
      isDark: true,
      root: "bg-[#0B0D12] text-slate-100",
      surface: "bg-[#12151E]",
      surfaceElevated: "bg-[#1A1E2B]",
      surfaceHover: "hover:bg-white/[0.04]",
      border: "border-white/10",
      borderSubtle: "border-white/[0.06]",
      textPrimary: "text-slate-100",
      textSecondary: "text-slate-300",
      textMuted: "text-slate-400",
      input:
        "bg-[#0B0D12] border border-white/10 text-slate-100 placeholder:text-slate-500 focus:border-indigo-500/70 focus:outline-none focus:ring-1 focus:ring-indigo-500/40",
      buttonSecondary:
        "bg-[#1A1E2B] hover:bg-[#23283A] text-slate-200 border border-white/10 transition-colors",
      buttonPrimary:
        "bg-indigo-500 hover:bg-indigo-400 text-white border border-indigo-400/30 shadow-sm shadow-indigo-950/50 transition-colors",
      buttonGhost:
        "text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] transition-colors",
      chipInactive:
        "bg-white/[0.03] text-slate-400 border border-white/10 hover:bg-white/[0.07] hover:text-slate-200",
      chipActive:
        "bg-indigo-500/20 text-indigo-300 border border-indigo-400/40",
      badgeNeutral:
        "bg-white/[0.06] text-slate-300 border border-white/10",
      divider: "divide-white/[0.06]",
    };
  }
  return {
    isDark: false,
    root: "bg-white text-slate-900",
    surface: "bg-slate-50/80",
    surfaceElevated: "bg-white",
    surfaceHover: "hover:bg-slate-100/80",
    border: "border-slate-200",
    borderSubtle: "border-slate-100",
    textPrimary: "text-slate-900",
    textSecondary: "text-slate-700",
    textMuted: "text-slate-500",
    input:
      "bg-white border border-slate-200 text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500/30",
    buttonSecondary:
      "bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 shadow-2xs transition-colors",
    buttonPrimary:
      "bg-indigo-600 hover:bg-indigo-500 text-white border border-indigo-600 shadow-2xs transition-colors",
    buttonGhost:
      "text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors",
    chipInactive:
      "bg-white text-slate-600 border border-slate-200 hover:bg-slate-50 hover:text-slate-900",
    chipActive:
      "bg-indigo-50 text-indigo-700 border border-indigo-300",
    badgeNeutral:
      "bg-slate-100 text-slate-700 border border-slate-200",
    divider: "divide-slate-100",
  };
}

export const JEWEL_FEATURE_COLORS: Record<string, string> = {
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

export const ALL_FEATURE_TYPES: FeatureType[] = [
  "CDS",
  "promoter",
  "terminator",
  "rep_origin",
  "resistance",
  "reporter",
  "tag",
  "RBS",
  "enhancer",
  "polyA_signal",
  "gene",
  "primer_bind",
  "gRNA",
  "sgRNA_scaffold",
  "MCS",
  "operator",
  "signal_peptide",
  "linker",
  "LTR",
  "oriT",
  "recombination_site",
  "protein_bind",
  "regulatory",
  "exon",
  "intron",
  "ncRNA",
  "misc_binding",
  "misc_feature",
  "source",
];

export const FEATURE_SWATCHES = [
  "#6366F1",
  "#22D3EE",
  "#10B981",
  "#F59E0B",
  "#F43F5E",
  "#A855F7",
  "#14B8A6",
  "#EC4899",
  "#FB923C",
  "#64748B",
];

export function resolveFeatureColor(feature: Pick<Feature, "type" | "color">): string {
  if (feature.color && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(feature.color.trim())) {
    return feature.color.trim();
  }
  return JEWEL_FEATURE_COLORS[feature.type] ?? "#64748B";
}

export function getFeatureSpan(
  feature: Feature,
  seqLen: number
): { start: number; end: number; length: number; wrapsOrigin: boolean } {
  if (!feature.segments || feature.segments.length === 0) {
    return { start: 0, end: 0, length: 0, wrapsOrigin: false };
  }
  if (feature.segments.length === 1) {
    const seg = feature.segments[0];
    if (seg.start <= seg.end) {
      return {
        start: seg.start,
        end: seg.end,
        length: seg.end - seg.start,
        wrapsOrigin: false,
      };
    }
    return {
      start: seg.start,
      end: seg.end,
      length: Math.max(0, seqLen - seg.start + seg.end),
      wrapsOrigin: true,
    };
  }
  const first = feature.segments[0];
  const last = feature.segments[feature.segments.length - 1];
  const totalLen = feature.segments.reduce((acc, seg) => {
    if (seg.start <= seg.end) return acc + (seg.end - seg.start);
    return acc + Math.max(0, seqLen - seg.start + seg.end);
  }, 0);
  const wrapsOrigin = first.start > last.end || (first.end === seqLen && last.start === 0);
  return {
    start: first.start,
    end: last.end,
    length: totalLen,
    wrapsOrigin,
  };
}

export function formatBpCompact(bp: number): string {
  const n = Math.round(bp);
  if (n >= 1000) {
    return `${n.toLocaleString("en-US")} bp`;
  }
  return `${n} bp`;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== "undefined") {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    // Ignore
  }
  return false;
}

export function downloadTextFile(
  content: string,
  filename: string,
  mimeType = "text/plain;charset=utf-8"
): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function downloadDataUrl(dataUrl: string, filename: string): void {
  if (typeof document === "undefined") return;
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}
