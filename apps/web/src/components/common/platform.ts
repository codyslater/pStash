/**
 * Centralized platform detection & shortcut label formatting.
 */

export type PlatformKey = "darwin" | "win32" | "linux";

export function detectPlatform(): PlatformKey {
  if (typeof navigator === "undefined") return "darwin";
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const raw = (uaData?.platform || navigator.platform || navigator.userAgent || "").toLowerCase();
  if (raw.includes("mac") || raw.includes("darwin")) return "darwin";
  if (raw.includes("win")) return "win32";
  return "linux";
}

export function isMacPlatform(): boolean {
  return detectPlatform() === "darwin";
}

export function isTauriEnvironment(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export type TauriInvokeFn = <T = unknown>(
  cmd: string,
  args?: Record<string, unknown>,
) => Promise<T>;

export function getTauriInvoke(): TauriInvokeFn | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    __TAURI__?: { core?: { invoke?: TauriInvokeFn } };
    __TAURI_INTERNALS__?: { invoke?: TauriInvokeFn };
  };
  return win.__TAURI__?.core?.invoke ?? win.__TAURI_INTERNALS__?.invoke ?? null;
}

/**
 * Format a keyboard shortcut using platform-native modifier glyphs (`⌘`/`⌥`/`⇧` on macOS,
 * `Ctrl+`/`Alt+`/`Shift+` on Windows & Linux).
 */
export function formatShortcut(
  key: string,
  mods: { mod?: boolean; shift?: boolean; alt?: boolean; ctrl?: boolean } = {},
): string {
  const mac = isMacPlatform();
  const parts: string[] = [];
  if (mods.ctrl) parts.push(mac ? "⌃" : "Ctrl");
  if (mods.alt) parts.push(mac ? "⌥" : "Alt");
  if (mods.shift) parts.push(mac ? "⇧" : "Shift");
  if (mods.mod) parts.push(mac ? "⌘" : "Ctrl");
  parts.push(key);
  return mac ? parts.join("") : parts.join("+");
}
