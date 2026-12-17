import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import {
  readWsBridgeRuntimeInfo,
  resolveWsBridgeConnection,
  sendCliSyncEvent,
} from "./sync-client";

const ENV_KEYS = [
  "PSTASH_DISABLE_SYNC",
  "PSTASH_WS_URL",
  "PSTASH_WS_TOKEN",
  "PSTASH_WS_BRIDGE_FILE",
] as const;

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function startAuthenticatedWsServer(expectedToken: string): Promise<{
  wss: WebSocketServer;
  port: number;
  receivedAuthHeaders: Array<string | undefined>;
  receivedEvents: Array<{ type: string }>;
  waitForEventCount: (count: number, timeoutMs?: number) => Promise<void>;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    const receivedAuthHeaders: Array<string | undefined> = [];
    const receivedEvents: Array<{ type: string }> = [];
    const listeners: Array<() => void> = [];
    const wss = new WebSocketServer({
      host: "127.0.0.1",
      port: 0,
      verifyClient: (info: { req: http.IncomingMessage }, done) => {
        const auth = info.req.headers.authorization;
        receivedAuthHeaders.push(auth);
        if (auth === `Bearer ${expectedToken}`) {
          done(true);
        } else {
          done(false, 401, "Unauthorized");
        }
      },
    });
    wss.on("connection", (ws) => {
      ws.on("message", (raw) => {
        receivedEvents.push(JSON.parse(raw.toString("utf8")) as { type: string });
        while (listeners.length > 0) {
          listeners.shift()?.();
        }
      });
    });
    const waitForEventCount = (count: number, timeoutMs = 1000): Promise<void> => {
      if (receivedEvents.length >= count) return Promise.resolve();
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error(`Timed out waiting for ${count} WS events`)), timeoutMs);
        const check = () => {
          if (receivedEvents.length >= count) {
            clearTimeout(timer);
            res();
          } else {
            listeners.push(check);
          }
        };
        listeners.push(check);
      });
    };
    wss.once("listening", () => {
      const addr = wss.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        wss,
        port,
        receivedAuthHeaders,
        receivedEvents,
        waitForEventCount,
        close: () => new Promise<void>((res) => wss.close(() => res())),
      });
    });
  });
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("CLI sync-client WS bridge auth", () => {
  it("discovers port and Bearer token from ws-bridge.json and authenticates", async () => {
    const dir = createTempDir("pstash-cli-ws-auth-");
    const bridgeFile = path.join(dir, "ws-bridge.json");
    const token = "cli-bridge-secret-token";
    const srv = await startAuthenticatedWsServer(token);

    try {
      fs.writeFileSync(
        bridgeFile,
        JSON.stringify({ port: srv.port, token, pid: process.pid }),
        "utf8",
      );

      process.env.PSTASH_DISABLE_SYNC = "0";
      const ok = await sendCliSyncEvent(
        {
          type: "construct.opened",
          timestamp: new Date().toISOString(),
          source: "cli",
          payload: { filePath: "/tmp/pUC19.dna", focusWindow: true },
        },
        { bridgeFilePath: bridgeFile, timeoutMs: 1000 },
      );

      expect(ok).toBe(true);
      await srv.waitForEventCount(1);
      expect(srv.receivedAuthHeaders).toEqual([`Bearer ${token}`]);
      expect(srv.receivedEvents.map((e) => e.type)).toEqual(["construct.opened"]);
    } finally {
      await srv.close();
    }
  });

  it("attaches bridge token only when target loopback port matches, and supports PSTASH_WS_TOKEN", () => {
    const dir = createTempDir("pstash-cli-ws-match-");
    const bridgeFile = path.join(dir, "ws-bridge.json");
    fs.writeFileSync(
      bridgeFile,
      JSON.stringify({ port: 47825, token: "tok-47825", pid: 1234 }),
      "utf8",
    );

    const matching = resolveWsBridgeConnection({
      wsUrl: "ws://127.0.0.1:47825",
      bridgeFilePath: bridgeFile,
    });
    expect(matching).toEqual({
      url: "ws://127.0.0.1:47825",
      headers: { Authorization: "Bearer tok-47825" },
    });

    const mismatchedPort = resolveWsBridgeConnection({
      wsUrl: "ws://127.0.0.1:59999",
      bridgeFilePath: bridgeFile,
    });
    expect(mismatchedPort).toEqual({ url: "ws://127.0.0.1:59999" });

    process.env.PSTASH_WS_TOKEN = "env-override-tok";
    const envTokenConn = resolveWsBridgeConnection({
      wsUrl: "ws://127.0.0.1:59999",
      bridgeFilePath: bridgeFile,
    });
    expect(envTokenConn).toEqual({
      url: "ws://127.0.0.1:59999",
      headers: { Authorization: "Bearer env-override-tok" },
    });

    const queryTokenConn = resolveWsBridgeConnection({
      wsUrl: "ws://127.0.0.1:47825?token=inline-tok",
      bridgeFilePath: bridgeFile,
    });
    expect(queryTokenConn).toEqual({ url: "ws://127.0.0.1:47825?token=inline-tok" });
  });

  it("ignores symlinked or malformed ws-bridge.json files", () => {
    const dir = createTempDir("pstash-cli-ws-sym-");
    const realFile = path.join(dir, "real.json");
    const linkFile = path.join(dir, "ws-bridge.json");
    fs.writeFileSync(realFile, JSON.stringify({ port: 47821, token: "secret" }), "utf8");
    try {
      fs.symlinkSync(realFile, linkFile);
      expect(readWsBridgeRuntimeInfo(linkFile)).toBeNull();
    } catch (err) {
      if (process.platform !== "win32") throw err;
    }

    const invalidFile = path.join(dir, "invalid.json");
    fs.writeFileSync(invalidFile, JSON.stringify({ port: "47821", token: "" }), "utf8");
    expect(readWsBridgeRuntimeInfo(invalidFile)).toBeNull();
  });
});
