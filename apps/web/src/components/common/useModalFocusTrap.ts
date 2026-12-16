import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(", ");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true",
  );
}

export interface UseModalFocusTrapOptions {
  /** Optional element inside the modal to focus first instead of the first tabbable control. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Whether Escape closes the modal (defaults to true). */
  closeOnEscape?: boolean;
}

/**
 * WCAG 2.4.3 / 4.1.2 modal focus manager:
 * - Captures `document.activeElement` before opening
 * - Moves focus into the dialog (initialFocusRef or first focusable descendant)
 * - Traps `Tab` and `Shift+Tab` inside `containerRef`
 * - Calls `onClose()` on `Escape`
 * - Restores focus to the triggering element on close/unmount
 */
export function useModalFocusTrap(
  isOpen: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  options: UseModalFocusTrapOptions = {},
): void {
  const { initialFocusRef, closeOnEscape = true } = options;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen || typeof document === "undefined") return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    // Focus inside dialog on next frame so newly mounted inputs/buttons exist,
    // without stealing focus if the user already focused a control inside the dialog.
    const focusTimer = window.setTimeout(() => {
      const container = containerRef.current;
      if (!container) return;
      const active = document.activeElement;
      if (active && container.contains(active) && active !== container) {
        return;
      }
      const target =
        initialFocusRef?.current ??
        getFocusableElements(container)[0] ??
        container;
      if (target && typeof target.focus === "function") {
        target.focus({ preventScroll: true });
      }
    }, 10);

    const handleKeyDown = (e: KeyboardEvent) => {
      const container = containerRef.current;
      if (!container) return;

      if (closeOnEscape && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (e.key !== "Tab") return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (e.shiftKey) {
        if (!active || active === first || !container.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (!active || active === last || !container.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);

    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", handleKeyDown, true);
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, [isOpen, containerRef, initialFocusRef, closeOnEscape]);
}
