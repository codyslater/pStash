import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { SyncBridge, resolveWsBridgeConnection } from "./sync-bridge";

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

function startAuthenticatedMcpWsServer(expectedToken: string): Promise<{
  wss: WebSocketServer;
  port: number;
  receivedAuthHeaders: Array<string | undefined>;
  receivedTypes: string[];
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    const receivedAuthHeaders: Array<string | undefined> = [];
    const receivedTypes: string[] = [];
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
        const parsed = JSON.parse(raw.toString("utf8")) as { type: string };
        receivedTypes.push(parsed.type);
        if (parsed.type === "ui.state.request") {
          ws.send(
            JSON.stringify({
              type: "ui.state.snapshot",
              timestamp: new Date().toISOString(),
              source: "desktop",
              payload: {
                activeConstructId: "c-puc19",
                activeConstructName: "pUC19",
                constructCount: 1,
                openTabIds: ["c-puc19"],
                selection: null,
                viewMode: "split",
                mapMode: "circular",
                rightInspectorTab: "features",
                pendingProposalCount: 0,
              },
            }),
          );
        }
      });
    });
    wss.once("listening", () => {
      const addr = wss.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        wss,
        port,
        receivedAuthHeaders,
        receivedTypes,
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

describe("MCP SyncBridge WS bridge auth", () => {
  it("auto-discovers ws-bridge.json dynamically for sendEvent and requestUiContext", async () => {
    const dir = createTempDir("pstash-mcp-ws-auth-");
    const bridgeFile = path.join(dir, "ws-bridge.json");
    const token = "mcp-bridge-token-xyz";
    const srv = await startAuthenticatedMcpWsServer(token);

    try {
      process.env.PSTASH_DISABLE_SYNC = "0";
      // Construct SyncBridge before ws-bridge.json is created (Desktop launched later)
      const bridge = new SyncBridge({
        bridgeFilePath: bridgeFile,
        connectTimeoutMs: 1000,
      });

      fs.writeFileSync(
        bridgeFile,
        JSON.stringify({ port: srv.port, token, pid: process.pid }),
        "utf8",
      );

      const sent = await bridge.sendEvent({
        type: "construct.opened",
        timestamp: new Date().toISOString(),
        source: "mcp",
        payload: { filePath: "/tmp/pUC19.dna", focusWindow: false },
      });
      expect(sent).toBe(true);

      const snap = await bridge.requestUiContext(1000);
      expect(snap?.activeConstructName).toBe("pUC19");
      expect(srv.receivedAuthHeaders).toEqual([`Bearer ${token}`, `Bearer ${token}`]);
      expect(srv.receivedTypes).toEqual(["construct.opened", "ui.state.request"]);
    } finally {
      await srv.close();
    }
  });

  it("attaches Bearer token for PSTASH_WS_URL matching bridge port and skips mismatched mock ports", () => {
    const dir = createTempDir("pstash-mcp-ws-match-");
    const bridgeFile = path.join(dir, "ws-bridge.json");
    fs.writeFileSync(
      bridgeFile,
      JSON.stringify({ port: 47821, token: "desktop-tok", pid: 4321 }),
      "utf8",
    );

    const matchConn = resolveWsBridgeConnection({
      wsUrl: "ws://localhost:47821",
      bridgeFilePath: bridgeFile,
    });
    expect(matchConn).toEqual({
      url: "ws://localhost:47821",
      headers: { Authorization: "Bearer desktop-tok" },
    });

    const mockConn = resolveWsBridgeConnection({
      wsUrl: "ws://127.0.0.1:61234",
      bridgeFilePath: bridgeFile,
    });
    expect(mockConn).toEqual({ url: "ws://127.0.0.1:61234" });

    process.env.PSTASH_WS_TOKEN = "explicit-mcp-ws-tok";
    const envTokConn = resolveWsBridgeConnection({
      wsUrl: "ws://127.0.0.1:61234",
      bridgeFilePath: bridgeFile,
    });
    expect(envTokConn).toEqual({
      url: "ws://127.0.0.1:61234",
      headers: { Authorization: "Bearer explicit-mcp-ws-tok" },
    });
  });
});
