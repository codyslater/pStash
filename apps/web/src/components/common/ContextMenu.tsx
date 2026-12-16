import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export interface ContextMenuProps {
  isOpen: boolean;
  x: number;
  y: number;
  items: ContextMenuItem[];
  isDark?: boolean;
  ariaLabel?: string;
  onClose: () => void;
}

/**
 * Lightweight viewport-clamped keyboard-accessible context menu (`role="menu"`).
 */
export const ContextMenu: React.FC<ContextMenuProps> = ({
  isOpen,
  x,
  y,
  items,
  isDark = true,
  ariaLabel = "Context actions",
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [activeIdx, setActiveIdx] = useState(0);

  const enabledIndices = items
    .map((item, idx) => (!item.disabled ? idx : -1))
    .filter((i) => i >= 0);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const el = menuRef.current;
    const w = el?.offsetWidth ?? 210;
    const h = el?.offsetHeight ?? Math.min(340, items.length * 32 + 12);
    const maxL = typeof window !== "undefined" ? window.innerWidth - w - 8 : x;
    const maxT = typeof window !== "undefined" ? window.innerHeight - h - 8 : y;
    setPos({
      left: Math.max(8, Math.min(x, maxL)),
      top: Math.max(8, Math.min(y, maxT)),
    });
    setActiveIdx(enabledIndices[0] ?? 0);
  }, [isOpen, x, y, items.length]);

  useEffect(() => {
    if (!isOpen) return;
    const menuEl = menuRef.current;
    menuEl?.focus({ preventScroll: true });

    const onPointerDown = (e: MouseEvent) => {
      if (menuEl && !menuEl.contains(e.target as Node)) {
        onClose();
      }
    };
    const onScroll = () => onClose();
    const onResize = () => onClose();

    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [isOpen, onClose]);

  if (!isOpen || items.length === 0) return null;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (enabledIndices.length === 0) return;

    const currentPos = enabledIndices.indexOf(activeIdx);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = enabledIndices[(currentPos + 1) % enabledIndices.length];
      setActiveIdx(next);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev =
        enabledIndices[(currentPos - 1 + enabledIndices.length) % enabledIndices.length];
      setActiveIdx(prev);
    } else if (e.key === "Home") {
      e.preventDefault();
      setActiveIdx(enabledIndices[0]);
    } else if (e.key === "End") {
      e.preventDefault();
      setActiveIdx(enabledIndices[enabledIndices.length - 1]);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const item = items[activeIdx];
      if (item && !item.disabled) {
        onClose();
        item.onSelect();
      }
    }
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      style={{ left: pos.left, top: pos.top }}
      className={`fixed z-[80] min-w-[204px] max-w-[270px] rounded-xl border p-1 shadow-2xl backdrop-blur-xl cg-modal-in ${
        isDark
          ? "bg-[#161A26]/98 border-white/15 text-slate-100"
          : "bg-white/98 border-slate-200 text-slate-900"
      }`}
    >
      {items.map((item, idx) => {
        const isActive = idx === activeIdx && !item.disabled;
        return (
          <React.Fragment key={item.id}>
            {item.separatorBefore && idx > 0 && (
              <div
                role="separator"
                className={`my-1 h-px ${isDark ? "bg-white/10" : "bg-slate-200"}`}
              />
            )}
            <button
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onMouseEnter={() => {
                if (!item.disabled) setActiveIdx(idx);
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (item.disabled) return;
                onClose();
                item.onSelect();
              }}
              className={`w-full px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center justify-between gap-2 text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                item.danger
                  ? isActive
                    ? isDark
                      ? "bg-rose-500/20 text-rose-200"
                      : "bg-rose-50 text-rose-700"
                    : isDark
                      ? "text-rose-300"
                      : "text-rose-700"
                  : isActive
                    ? isDark
                      ? "bg-indigo-500/25 text-white"
                      : "bg-indigo-50 text-indigo-800"
                    : isDark
                      ? "text-slate-200"
                      : "text-slate-700"
              }`}
            >
              <span className="flex items-center gap-2 min-w-0 truncate">
                {item.icon && (
                  <span className="w-3.5 h-3.5 shrink-0 flex items-center justify-center">
                    {item.icon}
                  </span>
                )}
                <span className="truncate">{item.label}</span>
              </span>
              {item.shortcut && (
                <kbd
                  className={`text-[11px] font-mono shrink-0 ${
                    isDark ? "text-slate-400" : "text-slate-500"
                  }`}
                >
                  {item.shortcut}
                </kbd>
              )}
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
};
