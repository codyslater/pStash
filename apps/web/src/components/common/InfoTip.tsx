import React, { useEffect, useId, useRef, useState } from "react";
import { HelpCircle } from "lucide-react";

export interface InfoTipProps {
  title: string;
  body: string;
  isDark?: boolean;
  className?: string;
}

/**
 * Compact accessible `?` explanation popover (click & hover, viewport-clamped)
 * for scientific metrics and advanced UI controls.
 */
export const InfoTip: React.FC<InfoTipProps> = ({
  title,
  body,
  isDark = true,
  className = "",
}) => {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const popW = 264;
    const popH = 110;
    const left = Math.min(
      window.innerWidth - popW - 12,
      Math.max(12, rect.left + rect.width / 2 - popW / 2),
    );
    const fitsBelow = rect.bottom + popH + 12 < window.innerHeight;
    const top = fitsBelow ? rect.bottom + 6 : Math.max(12, rect.top - popH - 6);
    setCoords({ top, left });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && triggerRef.current?.contains(target)) return;
      if (target?.closest(`[data-infotip-id="${popoverId}"]`)) return;
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [open, popoverId]);

  return (
    <span className={`inline-flex items-center ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Explain ${title}`}
        aria-expanded={open}
        aria-describedby={open ? popoverId : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onMouseEnter={() => {
          updatePosition();
          setOpen(true);
        }}
        onMouseLeave={() => setOpen(false)}
        className={`p-0.5 rounded-full transition-colors cursor-pointer ${
          isDark
            ? "text-slate-400 hover:text-cyan-300 hover:bg-white/10"
            : "text-slate-500 hover:text-indigo-700 hover:bg-slate-200/70"
        }`}
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>

      {open && coords && (
        <div
          id={popoverId}
          data-infotip-id={popoverId}
          role="tooltip"
          style={{ top: coords.top, left: coords.left }}
          className={`fixed z-[70] w-[264px] rounded-xl border p-2.5 text-left shadow-2xl pointer-events-none ${
            isDark
              ? "bg-[#161A26]/98 border-white/15 text-slate-200"
              : "bg-white border-slate-300 text-slate-800"
          }`}
        >
          <div className="text-[11px] font-semibold leading-snug">{title}</div>
          <p
            className={`mt-1 text-[11px] leading-relaxed ${
              isDark ? "text-slate-300" : "text-slate-600"
            }`}
          >
            {body}
          </p>
        </div>
      )}
    </span>
  );
};
