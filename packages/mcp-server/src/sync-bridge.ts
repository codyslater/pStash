/**
 * Non-blocking optional WebSocket sync bridge connecting MCP / CLI to the
 * running pStash Desktop app (`ws://127.0.0.1:47821` by default).
 *
 * Design guarantees:
 * - Zero delay / silent failure when the desktop app is not running.
 * - Never throws or blocks tool execution.
 * - Configurable via `PSTASH_WS_URL` env var or constructor option.
 */

import WebSocket from "ws";
import type {
  BioProposal,
  CanvasCallout,
  Construct,
  MigrationMergeSummary,
  SyncEvent,
  SyncSourceClient,
  UiContextSnapshot,
  VerificationReport,
} from "@pstash/bio-core";

export const DEFAULT_WS_URL = "ws://127.0.0.1:47821";

export interface MigrationCompletedSyncEvent {
  type: "migration.completed";
  timestamp: string;
  source: SyncSourceClient;
  payload: {
    vaultPath: string;
    sourceSuite: string;
    summary: MigrationMergeSummary;
  };
}

export type ExtendedSyncEvent = SyncEvent | MigrationCompletedSyncEvent;

export interface SyncBridgeOptions {
  wsUrl?: string;
  source?: SyncSourceClient;
  enabled?: boolean;
  connectTimeoutMs?: number;
}

export class SyncBridge {
  readonly wsUrl: string;
  readonly source: SyncSourceClient;
  readonly enabled: boolean;
  readonly connectTimeoutMs: number;
  private readonly emittedEvents: ExtendedSyncEvent[] = [];

  constructor(options: SyncBridgeOptions = {}) {
    this.wsUrl = options.wsUrl ?? process.env.PSTASH_WS_URL ?? DEFAULT_WS_URL;
    this.source = options.source ?? "mcp";
    this.enabled = options.enabled ?? process.env.PSTASH_DISABLE_SYNC !== "1";
    this.connectTimeoutMs = options.connectTimeoutMs ?? 500;
  }

  /** Recent events emitted during this process (useful for diagnostics & testing). */
  getRecentEvents(): readonly ExtendedSyncEvent[] {
    return this.emittedEvents;
  }

  /**
   * Fire-and-forget non-blocking emit. Returns immediately without waiting for network I/O.
   */
  emitNonBlocking(event: ExtendedSyncEvent): void {
    this.recordEvent(event);
    if (!this.enabled) return;
    void this.deliverEvent(event).catch(() => {
      // Fail silently when desktop app is not running
    });
  }

  /**
   * Attempt to send a SyncEvent with a short bounded timeout.
   * Returns `true` if delivered, `false` if desktop app is unavailable. Never throws.
   */
  async sendEvent(event: ExtendedSyncEvent): Promise<boolean> {
    this.recordEvent(event);
    if (!this.enabled) return false;
    return this.deliverEvent(event);
  }

  private deliverEvent(event: ExtendedSyncEvent): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let ws: WebSocket | null = null;

      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ws) {
          try {
            if (ws.readyState === WebSocket.OPEN) {
              ws.close();
            } else if (ws.readyState === WebSocket.CONNECTING) {
              ws.terminate();
            }
          } catch {
            // ignore cleanup errors
          }
        }
        resolve(ok);
      };

      const timer = setTimeout(() => finish(false), this.connectTimeoutMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }

      try {
        ws = new WebSocket(this.wsUrl, {
          handshakeTimeout: this.connectTimeoutMs,
        });

        ws.once("open", () => {
          try {
            ws?.send(JSON.stringify(event), (err) => {
              finish(!err);
            });
          } catch {
            finish(false);
          }
        });

        ws.once("error", () => finish(false));
        ws.once("close", () => finish(false));
      } catch {
        finish(false);
      }
    });
  }

  emitConstructCreated(construct: Construct, filePath?: string, openInTab = true): void {
    this.emitNonBlocking({
      type: "construct.created",
      timestamp: new Date().toISOString(),
      source: this.source,
      payload: { construct, filePath, openInTab },
    });
  }

  emitConstructUpdated(construct: Construct, filePath?: string, summary?: string): void {
    this.emitNonBlocking({
      type: "construct.updated",
      timestamp: new Date().toISOString(),
      source: this.source,
      payload: { construct, filePath, summary },
    });
  }

  emitConstructOpened(filePath: string, constructId?: string, focusWindow = true): void {
    this.emitNonBlocking({
      type: "construct.opened",
      timestamp: new Date().toISOString(),
      source: this.source,
      payload: { constructId, filePath, focusWindow },
    });
  }

  emitVerificationCompleted(report: VerificationReport): void {
    this.emitNonBlocking({
      type: "verification.completed",
      timestamp: new Date().toISOString(),
      source: this.source,
      payload: { report },
    });
  }

  emitMigrationCompleted(
    vaultPath: string,
    sourceSuite: string,
    summary: MigrationMergeSummary,
  ): void {
    this.emitNonBlocking({
      type: "migration.completed",
      timestamp: new Date().toISOString(),
      source: this.source,
      payload: { vaultPath, sourceSuite, summary },
    });
  }

  emitUiFocus(payload: {
    constructId?: string;
    start?: number;
    end?: number;
    viewMode?: "map" | "split" | "sequence";
    inspectorTab?: string;
  }): void {
    this.emitNonBlocking({
      type: "ui.focus",
      timestamp: new Date().toISOString(),
      source: this.source,
      payload,
    });
  }

  emitUiCallout(callout: CanvasCallout): void {
    this.emitNonBlocking({
      type: "ui.callout",
      timestamp: new Date().toISOString(),
      source: this.source,
      payload: callout,
    });
  }

  emitProposalCreated(proposal: BioProposal): void {
    this.emitNonBlocking({
      type: "proposal.created",
      timestamp: new Date().toISOString(),
      source: this.source,
      payload: {
        proposal: proposal as unknown as Record<string, unknown>,
      },
    });
  }

  /**
   * Request live active canvas context (`UiContextSnapshot`) from the running pStash Desktop
   * loopback WebSocket hub (`ws://127.0.0.1:47821`). Returns `null` cleanly if desktop is closed.
   */
  requestUiContext(timeoutMs = 700): Promise<UiContextSnapshot | null> {
    if (!this.enabled) return Promise.resolve(null);
    return new Promise<UiContextSnapshot | null>((resolve) => {
      let settled = false;
      let ws: WebSocket | null = null;

      const finish = (snap: UiContextSnapshot | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ws) {
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
        resolve(snap);
      };

      const timer = setTimeout(() => finish(null), timeoutMs);
      if (typeof timer.unref === "function") timer.unref();

      try {
        ws = new WebSocket(this.wsUrl, { handshakeTimeout: Math.min(timeoutMs, 400) });
        ws.once("open", () => {
          const reqEvent: SyncEvent = {
            type: "ui.state.request",
            timestamp: new Date().toISOString(),
            source: this.source,
            payload: { requestId: `req-${Date.now().toString(36)}` },
          };
          ws?.send(JSON.stringify(reqEvent));
        });
        ws.on("message", (raw) => {
          try {
            const parsed = JSON.parse(String(raw)) as SyncEvent;
            if (parsed.type === "ui.state.snapshot") {
              finish(parsed.payload);
            }
          } catch {
            // ignore non-matching frames
          }
        });
        ws.once("error", () => finish(null));
        ws.once("close", () => finish(null));
      } catch {
        finish(null);
      }
    });
  }

  private recordEvent(event: ExtendedSyncEvent): void {
    this.emittedEvents.push(event);
    if (this.emittedEvents.length > 100) {
      this.emittedEvents.shift();
    }
  }
}
