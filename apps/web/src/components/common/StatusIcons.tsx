import React from "react";
import { AlertOctagon, CheckCircle2, CircleDashed } from "lucide-react";
import type { VerificationStatus } from "@crackgene/bio-core";

export interface VerificationStatusIconProps {
  status: VerificationStatus;
  isDark?: boolean;
  size?: "xs" | "sm" | "md";
  showLabel?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<"xs" | "sm" | "md", string> = {
  xs: "w-3 h-3",
  sm: "w-3.5 h-3.5",
  md: "w-4 h-4",
};

/**
 * WCAG 1.4.1 Color-blind-safe verification status indicator.
 * Always pairs distinct geometric iconography (`CheckCircle2`, `AlertOctagon`, `CircleDashed`)
 * with semantic color and `aria-label` so Deuteranopia/Protanopia users never rely on dots alone.
 */
export const VerificationStatusIcon: React.FC<VerificationStatusIconProps> = ({
  status,
  isDark = true,
  size = "xs",
  showLabel = false,
  className = "",
}) => {
  const iconCls = `${SIZE_CLASSES[size]} shrink-0`;

  if (status === "verified") {
    return (
      <span
        role="img"
        aria-label="Sequence verified (0 mismatches)"
        title="Sequence verified (0 mismatches)"
        className={`inline-flex items-center gap-1 shrink-0 ${
          isDark ? "text-emerald-400" : "text-emerald-700"
        } ${className}`}
      >
        <CheckCircle2 className={iconCls} aria-hidden="true" />
        {showLabel && <span className="text-[11px] font-medium">Verified</span>}
      </span>
    );
  }

  if (status === "mismatches") {
    return (
      <span
        role="img"
        aria-label="Sequencing mismatches detected"
        title="Sequencing mismatches detected"
        className={`inline-flex items-center gap-1 shrink-0 ${
          isDark ? "text-rose-400" : "text-rose-700"
        } ${className}`}
      >
        <AlertOctagon className={iconCls} aria-hidden="true" />
        {showLabel && <span className="text-[11px] font-medium">Mismatches</span>}
      </span>
    );
  }

  return (
    <span
      role="img"
      aria-label="Unverified sequence"
      title="Unverified sequence"
      className={`inline-flex items-center gap-1 shrink-0 ${
        isDark ? "text-slate-400" : "text-slate-500"
      } ${className}`}
    >
      <CircleDashed className={iconCls} aria-hidden="true" />
      {showLabel && <span className="text-[11px] font-medium">Unverified</span>}
    </span>
  );
};
