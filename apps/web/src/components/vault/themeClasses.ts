/**
 * Shared Tailwind utility tokens for Dark ("Modern Native Pro" obsidian vibrancy)
 * and Light (crisp publication slate) themes across the Left Collapsible Rail.
 */

export type RailTheme = "dark" | "light";

export interface RailThemeTokens {
  isDark: boolean;
  railBg: string;
  headerBg: string;
  cardBg: string;
  cardBgHover: string;
  cardBgActive: string;
  elevatedBg: string;
  border: string;
  borderSubtle: string;
  inputBg: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  segmentedTrack: string;
  segmentedActive: string;
  segmentedInactive: string;
  countBadge: string;
  countBadgeActive: string;
  buttonPrimary: string;
  buttonSecondary: string;
  buttonGhost: string;
  popoverBg: string;
  divider: string;
}

export function getRailTheme(theme: RailTheme): RailThemeTokens {
  const isDark = theme === "dark";

  if (isDark) {
    return {
      isDark: true,
      railBg: "bg-[#12151E]/95 backdrop-blur-xl text-slate-100 border-white/10",
      headerBg: "bg-[#0E1118]/80 border-white/10",
      cardBg: "bg-white/[0.02] border-white/[0.06]",
      cardBgHover: "hover:bg-white/[0.05] hover:border-white/15",
      cardBgActive: "bg-indigo-500/[0.13] border-indigo-400/40 shadow-[inset_2px_0_0_0_#818CF8]",
      elevatedBg: "bg-[#171B26] border-white/10",
      border: "border-white/10",
      borderSubtle: "border-white/[0.07]",
      inputBg:
        "bg-[#0B0D12]/80 border-white/10 text-slate-100 placeholder:text-slate-500 focus:border-indigo-400/60 focus:ring-1 focus:ring-indigo-400/30",
      textPrimary: "text-slate-100",
      textSecondary: "text-slate-300",
      textMuted: "text-slate-400",
      segmentedTrack: "bg-[#0B0D12]/80 border border-white/[0.08]",
      segmentedActive: "bg-[#1D2231] text-slate-50 shadow-sm ring-1 ring-white/10",
      segmentedInactive: "text-slate-400 hover:text-slate-200",
      countBadge: "bg-white/[0.07] text-slate-400",
      countBadgeActive: "bg-indigo-500/25 text-indigo-200",
      buttonPrimary:
        "bg-indigo-500 hover:bg-indigo-400 text-white shadow-sm shadow-indigo-950/50",
      buttonSecondary:
        "bg-white/[0.05] hover:bg-white/[0.10] text-slate-200 border border-white/10",
      buttonGhost: "text-slate-400 hover:text-slate-100 hover:bg-white/[0.07]",
      popoverBg: "bg-[#161A26]/98 backdrop-blur-xl border border-white/15 shadow-2xl shadow-black/60",
      divider: "divide-white/[0.06]",
    };
  }

  return {
    isDark: false,
    railBg: "bg-slate-50/90 backdrop-blur-xl text-slate-900 border-slate-200",
    headerBg: "bg-white/80 border-slate-200",
    cardBg: "bg-white/75 border-slate-200/80",
    cardBgHover: "hover:bg-white hover:border-slate-300/90",
    cardBgActive: "bg-indigo-50/90 border-indigo-300 shadow-[inset_2px_0_0_0_#4F46E5]",
    elevatedBg: "bg-white border-slate-200",
    border: "border-slate-200",
    borderSubtle: "border-slate-200/70",
    inputBg:
      "bg-white border-slate-200 text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/20",
    textPrimary: "text-slate-900",
    textSecondary: "text-slate-700",
    textMuted: "text-slate-500",
    segmentedTrack: "bg-slate-200/70 border border-slate-200",
    segmentedActive: "bg-white text-slate-900 shadow-sm ring-1 ring-slate-900/5",
    segmentedInactive: "text-slate-500 hover:text-slate-800",
    countBadge: "bg-slate-200/80 text-slate-600",
    countBadgeActive: "bg-indigo-100 text-indigo-700",
    buttonPrimary: "bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm",
    buttonSecondary:
      "bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 shadow-2xs",
    buttonGhost: "text-slate-500 hover:text-slate-900 hover:bg-slate-200/60",
    popoverBg: "bg-white/98 backdrop-blur-xl border border-slate-200 shadow-xl shadow-slate-900/10",
    divider: "divide-slate-200/70",
  };
}
