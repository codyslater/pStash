import React, { useId, useRef } from "react";
import { Keyboard, X } from "lucide-react";
import { formatShortcut } from "./platform";
import { useModalFocusTrap } from "./useModalFocusTrap";

export interface ShortcutsModalProps {
  isOpen: boolean;
  isDark?: boolean;
  onClose: () => void;
}

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({
  isOpen,
  isDark = true,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useModalFocusTrap(isOpen, containerRef, onClose);

  if (!isOpen) return null;

  const groups: Array<{
    title: string;
    items: Array<{ keys: string; desc: string }>;
  }> = [
    {
      title: "Navigation & Search",
      items: [
        { keys: formatShortcut("K", { mod: true }), desc: "Open Command Palette (jump, actions, NCBI/Addgene)" },
        { keys: formatShortcut("F", { mod: true }), desc: "Find in active construct (DNA, RevComp, Protein, Feature)" },
        { keys: formatShortcut("`", { ctrl: true }), desc: "Toggle Bio Console REPL & Shell PTY" },
        { keys: `?  or  ${formatShortcut("/", { mod: true })}`, desc: "Show Keyboard Shortcuts & Gestures" },
        { keys: "Esc", desc: "Close active modal / popover or clear selection" },
      ],
    },
    {
      title: "View & Layout",
      items: [
        { keys: formatShortcut("\\", { mod: true }), desc: "Toggle Split View (Map + Sequence)" },
        { keys: formatShortcut("1", { alt: true, shift: true }), desc: "Map-Only View" },
        { keys: formatShortcut("2", { alt: true, shift: true }), desc: "Split View (Map + Sequence)" },
        { keys: formatShortcut("3", { alt: true, shift: true }), desc: "Sequence-Only View" },
        { keys: formatShortcut("N", { mod: true, shift: true }), desc: "Toggle Full-Canvas Split Notebook (ELN)" },
        { keys: formatShortcut("B", { mod: true }), desc: "Toggle Left Vault Sidebar" },
        { keys: formatShortcut("B", { mod: true, shift: true }), desc: "Toggle Right Inspector Panel" },
        {
          keys: `${formatShortcut("+", { mod: true })} / ${formatShortcut("-", { mod: true })} / ${formatShortcut("0", { mod: true })}`,
          desc: "Increase, decrease, or reset UI text size",
        },
      ],
    },
    {
      title: "Editing & Selection",
      items: [
        { keys: formatShortcut("Z", { mod: true }), desc: "Undo construct edit" },
        { keys: `${formatShortcut("Z", { mod: true, shift: true })}  /  Ctrl+Y`, desc: "Redo construct edit" },
        { keys: formatShortcut("C", { alt: true, shift: true }), desc: "Copy Reverse Complement of selection" },
        { keys: "Double-click Tab", desc: "Rename construct inline" },
        { keys: "Right-click", desc: "Context menu on Map, Sequence, Tabs & Vault cards" },
      ],
    },
    {
      title: "Canvas Gestures & ELN",
      items: [
        { keys: "Pinch / Scroll", desc: "Zoom plasmid map or scroll sequence canvas" },
        { keys: "Shift + Drag", desc: "Pan zoomed circular map" },
        { keys: "Double-click Divider", desc: "Reset Map/Sequence or Sidebar width to default" },
        { keys: "[[@PlasmidName]]", desc: "Live clickable plasmid wikilink inside Lab Notes" },
        { keys: "+ / - / 0", desc: "Zoom in, zoom out, or reset focused Circular Map" },
      ],
    },
  ];

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs cg-backdrop-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`w-full max-w-2xl max-h-[85vh] rounded-2xl border shadow-2xl flex flex-col overflow-hidden cg-modal-in ${
          isDark
            ? "bg-[#12151E] border-white/[0.14] text-slate-100"
            : "bg-white border-slate-200 text-slate-900"
        }`}
      >
        <div
          className={`px-5 py-3.5 border-b flex items-center justify-between shrink-0 ${
            isDark ? "border-white/[0.08]" : "border-slate-200"
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                isDark
                  ? "bg-indigo-500/20 text-indigo-300"
                  : "bg-indigo-100 text-indigo-700"
              }`}
            >
              <Keyboard className="w-4 h-4" />
            </div>
            <div>
              <h2 id={titleId} className="text-sm font-semibold">
                Keyboard Shortcuts &amp; Canvas Gestures
              </h2>
              <p className={`text-[11px] ${isDark ? "text-slate-400" : "text-slate-600"}`}>
                Fast keyboard navigation for cloning, sequence editing, and verification
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Keyboard Shortcuts dialog"
            className={`p-1.5 rounded-lg cursor-pointer ${
              isDark
                ? "text-slate-400 hover:text-slate-100 hover:bg-white/10"
                : "text-slate-500 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
          {groups.map((group) => (
            <div
              key={group.title}
              className={`rounded-xl border p-3.5 space-y-2 ${
                isDark
                  ? "bg-[#0B0D12]/80 border-white/[0.08]"
                  : "bg-slate-50 border-slate-200"
              }`}
            >
              <h3
                className={`text-[11px] font-semibold uppercase tracking-wider ${
                  isDark ? "text-cyan-300" : "text-indigo-700"
                }`}
              >
                {group.title}
              </h3>
              <ul className="space-y-1.5">
                {group.items.map((item) => (
                  <li
                    key={item.desc}
                    className="flex items-start justify-between gap-3 text-xs"
                  >
                    <span className={isDark ? "text-slate-300" : "text-slate-700"}>
                      {item.desc}
                    </span>
                    <kbd
                      className={`px-1.5 py-0.5 rounded font-mono text-[11px] shrink-0 border ${
                        isDark
                          ? "bg-[#1A1E2B] border-white/15 text-slate-200"
                          : "bg-white border-slate-300 text-slate-800"
                      }`}
                    >
                      {item.keys}
                    </kbd>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
