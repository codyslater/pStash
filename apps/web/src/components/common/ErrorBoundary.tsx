import React from "react";
import { AlertTriangle, Download, RefreshCw, XCircle } from "lucide-react";

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  variant?: "root" | "panel";
  paneName?: string;
  isDark?: boolean;
  onRecoverCloseTab?: () => void;
  resetKey?: string | number | null;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  errorStack?: string;
}

function downloadRawWorkspaceBackup(): void {
  if (typeof window === "undefined") return;
  try {
    const payload = {
      exportedAt: new Date().toISOString(),
      source: "crackgene-error-recovery",
      workspaceRaw: window.localStorage.getItem("crackgene.workbench.v1"),
      prefsRaw: window.localStorage.getItem("crackgene.prefs.v1"),
      corruptedBackupRaw: window.localStorage.getItem("crackgene.corrupted_backup"),
      preResetBackupRaw: window.localStorage.getItem("crackgene.prereset_backup"),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `crackgene-recovery-backup-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    // Best-effort recovery export
  }
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error
        ? error.message || error.name
        : String(error ?? "Unexpected rendering error");
    const stack = error instanceof Error ? error.stack : undefined;
    return { hasError: true, errorMessage: message, errorStack: stack };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    // Log diagnostics without crashing error recovery
    if (typeof console !== "undefined") {
      console.error("[CrackGene ErrorBoundary]", error, info.componentStack);
    }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (
      this.state.hasError &&
      this.props.resetKey !== undefined &&
      prevProps.resetKey !== this.props.resetKey
    ) {
      this.setState({ hasError: false, errorMessage: "", errorStack: undefined });
    }
  }

  handleRetry = (): void => {
    this.setState({ hasError: false, errorMessage: "", errorStack: undefined });
  };

  handleRecoverCloseTab = (): void => {
    try {
      this.props.onRecoverCloseTab?.();
    } finally {
      this.setState({ hasError: false, errorMessage: "", errorStack: undefined });
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { variant = "panel", paneName, isDark = true, onRecoverCloseTab } = this.props;
    const isRoot = variant === "root";

    return (
      <div
        role="alert"
        className={`flex flex-col items-center justify-center p-6 text-center ${
          isRoot ? "h-screen w-screen" : "flex-1 min-h-0 w-full"
        } ${
          isDark
            ? "bg-[#0B0D12] text-slate-100"
            : "bg-slate-50 text-slate-900"
        }`}
      >
        <div
          className={`w-full max-w-md rounded-2xl border p-5 shadow-xl space-y-4 ${
            isDark
              ? "bg-[#12151E] border-rose-500/30"
              : "bg-white border-rose-200"
          }`}
        >
          <div className="flex items-start gap-3 text-left">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                isDark
                  ? "bg-rose-500/20 text-rose-400"
                  : "bg-rose-100 text-rose-700"
              }`}
            >
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">
                {paneName
                  ? `${paneName} encountered a rendering error`
                  : "CrackGene encountered a rendering error"}
              </h2>
              <p
                className={`text-xs mt-1 leading-relaxed ${
                  isDark ? "text-slate-300" : "text-slate-600"
                }`}
              >
                Your workspace data has not been deleted. You can retry, close the active tab, or download a raw JSON backup.
              </p>
            </div>
          </div>

          <div
            className={`rounded-lg border px-3 py-2 text-left font-mono text-[11px] break-words max-h-28 overflow-y-auto ${
              isDark
                ? "bg-[#0B0D12] border-white/10 text-rose-300"
                : "bg-rose-50/70 border-rose-200 text-rose-800"
            }`}
          >
            {this.state.errorMessage || "Unknown error"}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={downloadRawWorkspaceBackup}
              className={`h-8 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                isDark
                  ? "border-white/15 bg-white/[0.06] text-slate-200 hover:bg-white/10"
                  : "border-slate-300 bg-white text-slate-800 hover:bg-slate-100"
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              Download Raw Workspace JSON Backup
            </button>

            {onRecoverCloseTab && (
              <button
                type="button"
                onClick={this.handleRecoverCloseTab}
                className="h-8 px-3 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5" />
                Recover / Close Active Tab
              </button>
            )}

            <button
              type="button"
              onClick={this.handleRetry}
              className="h-8 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }
}
