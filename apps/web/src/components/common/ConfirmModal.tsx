import React, { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import { useModalFocusTrap } from "./useModalFocusTrap";

export interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  description: string;
  details?: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  /** Optional phrase the user must type to unlock the destructive action (e.g. "RESET"). */
  requireTypedPhrase?: string;
  danger?: boolean;
  isDark?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  isOpen,
  title,
  description,
  details,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  requireTypedPhrase,
  danger = true,
  isDark = true,
  onConfirm,
  onCancel,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [typed, setTyped] = useState("");

  useEffect(() => {
    if (isOpen) setTyped("");
  }, [isOpen]);

  useModalFocusTrap(isOpen, containerRef, onCancel, {
    initialFocusRef: requireTypedPhrase ? inputRef : cancelRef,
  });

  if (!isOpen) return null;

  const phraseSatisfied =
    !requireTypedPhrase ||
    typed.trim().toUpperCase() === requireTypedPhrase.trim().toUpperCase();

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs cg-backdrop-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`w-full max-w-md rounded-2xl border shadow-2xl overflow-hidden cg-modal-in ${
          isDark
            ? "bg-[#12151E] border-white/[0.14] text-slate-100"
            : "bg-white border-slate-200 text-slate-900"
        }`}
      >
        <div
          className={`px-5 py-3.5 border-b flex items-center justify-between gap-2 ${
            isDark ? "border-white/[0.08]" : "border-slate-200"
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                danger
                  ? isDark
                    ? "bg-rose-500/20 text-rose-400"
                    : "bg-rose-100 text-rose-700"
                  : isDark
                    ? "bg-indigo-500/20 text-indigo-300"
                    : "bg-indigo-100 text-indigo-700"
              }`}
            >
              <AlertTriangle className="w-4 h-4" />
            </div>
            <h2 id={titleId} className="text-sm font-semibold truncate">
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className={`p-1.5 rounded-lg cursor-pointer ${
              isDark
                ? "text-slate-400 hover:text-slate-100 hover:bg-white/10"
                : "text-slate-500 hover:text-slate-900 hover:bg-slate-100"
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <p className={`text-xs leading-relaxed ${isDark ? "text-slate-300" : "text-slate-700"}`}>
            {description}
          </p>

          {details && details.length > 0 && (
            <ul
              className={`rounded-xl border px-3.5 py-2.5 space-y-1 text-[11px] list-disc pl-6 ${
                isDark
                  ? "bg-[#0B0D12] border-white/[0.08] text-slate-300"
                  : "bg-slate-50 border-slate-200 text-slate-700"
              }`}
            >
              {details.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}

          {requireTypedPhrase && (
            <div className="space-y-1.5 pt-1">
              <label
                htmlFor={`${titleId}-phrase`}
                className={`block text-[11px] font-medium ${
                  isDark ? "text-slate-300" : "text-slate-700"
                }`}
              >
                Type <code className="font-mono font-semibold">{requireTypedPhrase}</code> to confirm:
              </label>
              <input
                ref={inputRef}
                id={`${titleId}-phrase`}
                type="text"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && phraseSatisfied) {
                    e.preventDefault();
                    onConfirm();
                  }
                }}
                placeholder={requireTypedPhrase}
                autoComplete="off"
                className={`w-full h-9 px-3 rounded-lg border font-mono text-xs ${
                  isDark
                    ? "bg-[#0B0D12] border-white/15 text-slate-100 placeholder:text-slate-500"
                    : "bg-white border-slate-300 text-slate-900 placeholder:text-slate-400"
                }`}
              />
            </div>
          )}
        </div>

        <div
          className={`px-5 py-3 border-t flex items-center justify-end gap-2 ${
            isDark
              ? "bg-[#0E1118] border-white/[0.08]"
              : "bg-slate-50 border-slate-200"
          }`}
        >
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className={`h-8 px-3.5 rounded-lg border text-xs font-medium cursor-pointer ${
              isDark
                ? "border-white/15 bg-white/[0.05] text-slate-200 hover:bg-white/10"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
            }`}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={!phraseSatisfied}
            onClick={onConfirm}
            className={`h-8 px-4 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              danger
                ? "bg-rose-600 hover:bg-rose-500"
                : "bg-indigo-600 hover:bg-indigo-500"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
