/**
 * Shared live WebSocket client for CLI `--sync` and `pstash open` commands.
 * Connects to the running pStash Desktop app (`ws://127.0.0.1:47821` or `PSTASH_WS_URL`).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import type {
  Construct,
  MigrationMergeSummary,
  SyncEvent,
  VerificationReport,
} from "@pstash/bio-core";

export const DEFAULT_CLI_WS_URL = "ws://127.0.0.1:47821";

export interface WsBridgeRuntimeInfo {
  port: number;
  token: string;
  pid?: number;
}

export interface WsBridgeConnectionConfig {
  url: string;
  headers?: Record<string, string>;
}

export function getDefaultWsBridgeFilePath(): string {
  return path.join(os.homedir(), ".pstash", "ws-bridge.json");
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === "127.0.0.1" ||
    lower === "localhost" ||
    lower === "::1" ||
    lower === "[::1]"
  );
}

export function readWsBridgeRuntimeInfo(
  bridgeFilePath = process.env.PSTASH_WS_BRIDGE_FILE ?? getDefaultWsBridgeFilePath(),
): WsBridgeRuntimeInfo | null {
  try {
    const stat = fs.lstatSync(bridgeFilePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return null;
    }
    const raw = fs.readFileSync(bridgeFilePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    const port = record.port;
    const token = record.token;
    const pid = record.pid;
    if (
      typeof port !== "number" ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      typeof token !== "string" ||
      token.trim().length === 0
    ) {
      return null;
    }
    return {
      port,
      token: token.trim(),
      pid: typeof pid === "number" && Number.isInteger(pid) ? pid : undefined,
    };
  } catch {
    return null;
  }
}

export function resolveWsBridgeConnection(
  options: {
    wsUrl?: string;
    token?: string;
    bridgeFilePath?: string;
  } = {},
): WsBridgeConnectionConfig {
  const explicitWsUrl = options.wsUrl ?? process.env.PSTASH_WS_URL;
  const runtimeInfo = readWsBridgeRuntimeInfo(options.bridgeFilePath);
  const url =
    explicitWsUrl ??
    (runtimeInfo ? `ws://127.0.0.1:${runtimeInfo.port}` : DEFAULT_CLI_WS_URL);

  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }

  const hasQueryToken = Boolean(parsed?.searchParams.get("token")?.trim());
  const explicitToken = options.token?.trim() || process.env.PSTASH_WS_TOKEN?.trim() || "";

  let bearerToken: string | null = null;
  if (!hasQueryToken) {
    if (explicitToken.length > 0) {
      bearerToken = explicitToken;
    } else if (runtimeInfo && parsed && isLoopbackHost(parsed.hostname)) {
      const targetPort = parsed.port
        ? Number(parsed.port)
        : parsed.protocol === "wss:"
          ? 443
          : 80;
      if (targetPort === runtimeInfo.port) {
        bearerToken = runtimeInfo.token;
      }
    }
  }

  return bearerToken
    ? { url, headers: { Authorization: `Bearer ${bearerToken}` } }
    : { url };
}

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
  options: {
    wsUrl?: string;
    timeoutMs?: number;
    token?: string;
    bridgeFilePath?: string;
  } = {},
): Promise<boolean> {
  if (process.env.PSTASH_DISABLE_SYNC === "1") return false;
  const { url: wsUrl, headers } = resolveWsBridgeConnection(options);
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
      ws = new WebSocket(wsUrl, {
        handshakeTimeout: timeoutMs,
        ...(headers ? { headers } : {}),
      });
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
