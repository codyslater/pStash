/**
 * Shared live WebSocket client for CLI `--sync` and `crackgene open` commands.
 * Connects to the running CrackGene Desktop app (`ws://127.0.0.1:47821` or `CRACKGENE_WS_URL`).
 */

import WebSocket from "ws";
import type {
  Construct,
  MigrationMergeSummary,
  SyncEvent,
  VerificationReport,
} from "@crackgene/bio-core";

export const DEFAULT_CLI_WS_URL = "ws://127.0.0.1:47821";

export interface MigrationCompletedEvent {
  type: "migration.completed";
  timestamp: string;
  source: "cli";
  payload: {
    vaultPath: string;
    sourceSuite: string;
    summary: MigrationMergeSummary;
  };
}

export type CliSyncEvent = SyncEvent | MigrationCompletedEvent;

export async function sendCliSyncEvent(
  event: CliSyncEvent,
  options: { wsUrl?: string; timeoutMs?: number } = {},
): Promise<boolean> {
  if (process.env.CRACKGENE_DISABLE_SYNC === "1") return false;
  const wsUrl = options.wsUrl ?? process.env.CRACKGENE_WS_URL ?? DEFAULT_CLI_WS_URL;
  const timeoutMs = options.timeoutMs ?? 300;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;

    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ws) {
        try {
          if (ws.readyState === WebSocket.OPEN) ws.close();
          else if (ws.readyState === WebSocket.CONNECTING) ws.terminate();
        } catch {
          // ignore
        }
      }
      resolve(ok);
    };

    const timer = setTimeout(() => finish(false), timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    try {
      ws = new WebSocket(wsUrl, { handshakeTimeout: timeoutMs });
      ws.once("open", () => {
        try {
          ws?.send(JSON.stringify(event), (err) => finish(!err));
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

export async function syncConstructCreated(
  construct: Construct,
  filePath?: string,
  wsUrl?: string,
): Promise<boolean> {
  return sendCliSyncEvent(
    {
      type: "construct.created",
      timestamp: new Date().toISOString(),
      source: "cli",
      payload: { construct, filePath, openInTab: true },
    },
    { wsUrl },
  );
}

export async function syncConstructUpdated(
  construct: Construct,
  filePath?: string,
  summary?: string,
  wsUrl?: string,
): Promise<boolean> {
  return sendCliSyncEvent(
    {
      type: "construct.updated",
      timestamp: new Date().toISOString(),
      source: "cli",
      payload: { construct, filePath, summary },
    },
    { wsUrl },
  );
}

export async function syncConstructOpened(
  filePath: string,
  constructId?: string,
  wsUrl?: string,
): Promise<boolean> {
  return sendCliSyncEvent(
    {
      type: "construct.opened",
      timestamp: new Date().toISOString(),
      source: "cli",
      payload: { constructId, filePath, focusWindow: true },
    },
    { wsUrl },
  );
}

export async function syncVerificationCompleted(
  report: VerificationReport,
  wsUrl?: string,
): Promise<boolean> {
  return sendCliSyncEvent(
    {
      type: "verification.completed",
      timestamp: new Date().toISOString(),
      source: "cli",
      payload: { report },
    },
    { wsUrl },
  );
}

export async function syncMigrationCompleted(
  vaultPath: string,
  sourceSuite: string,
  summary: MigrationMergeSummary,
  wsUrl?: string,
): Promise<boolean> {
  return sendCliSyncEvent(
    {
      type: "migration.completed",
      timestamp: new Date().toISOString(),
      source: "cli",
      payload: { vaultPath, sourceSuite, summary },
    },
    { wsUrl },
  );
}
