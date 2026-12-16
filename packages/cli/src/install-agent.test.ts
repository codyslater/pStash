import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CLI_BIN = path.resolve(__dirname, "../dist/index.js");

function runCliJson<T = Record<string, unknown>>(args: string[]): T {
  const res = spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      NO_COLOR: "1",
      CRACKGENE_DISABLE_SYNC: "1",
    },
  });
  expect(res.status, `CLI stderr: ${res.stderr}\nstdout: ${res.stdout}`).toBe(0);
  return JSON.parse(res.stdout) as T;
}

describe("@crackgene/cli install-agent & mcp --http", () => {
  let tmpDir: string;
  let vaultDir: string;

  beforeAll(() => {
    if (!fs.existsSync(CLI_BIN)) {
      throw new Error(`Built CLI binary not found at ${CLI_BIN}. Run npm run build:cli first.`);
    }
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "crackgene-install-agent-test-"));
    vaultDir = path.join(tmpDir, "lab-vault");
    fs.mkdirSync(vaultDir, { recursive: true });
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("non-destructively merges JSON configs for claude-code, claude-desktop, claude-cowork, and antigravity while creating .bak backups", () => {
    const configDir = path.join(tmpDir, "json-configs");
    fs.mkdirSync(configDir, { recursive: true });

    // Pre-populate ~/.claude.json with unrelated server + top-level settings
    const claudeCodePath = path.join(configDir, ".claude.json");
    const originalClaudeCode = JSON.stringify(
      {
        theme: "dark",
        mcpServers: {
          "existing-postgres": {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-postgres"],
          },
        },
      },
      null,
      2,
    );
    fs.writeFileSync(claudeCodePath, originalClaudeCode, "utf8");

    const ccRes = runCliJson<{
      ok: boolean;
      results: Array<{
        target: string;
        configPath: string;
        backupPath: string;
        preservedServers: string[];
      }>;
    }>(["install-agent", "claude-code", "--config-dir", configDir, "--vault", vaultDir, "--json"]);

    expect(ccRes.ok).toBe(true);
    expect(ccRes.results[0].backupPath).toBe(`${claudeCodePath}.bak`);
    expect(ccRes.results[0].preservedServers).toEqual(["existing-postgres"]);
    expect(fs.readFileSync(`${claudeCodePath}.bak`, "utf8")).toBe(originalClaudeCode);

    const mergedClaude = JSON.parse(fs.readFileSync(claudeCodePath, "utf8")) as {
      theme: string;
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(mergedClaude.theme).toBe("dark");
    expect(mergedClaude.mcpServers["existing-postgres"]).toEqual({
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-postgres"],
    });
    expect(mergedClaude.mcpServers.crackgene.command).toBe("crackgene");
    expect(mergedClaude.mcpServers.crackgene.args).toEqual(["mcp", "--vault", vaultDir]);

    // Pre-populate claude_desktop_config.json and test claude-cowork alias
    const desktopPath = path.join(configDir, "claude_desktop_config.json");
    fs.writeFileSync(
      desktopPath,
      JSON.stringify({ mcpServers: { filesystem: { command: "fs-mcp", args: [] } } }, null, 2),
      "utf8",
    );

    const coworkRes = runCliJson<{
      ok: boolean;
      results: Array<{ target: string; preservedServers: string[]; backupPath: string }>;
    }>(["install-agent", "claude-cowork", "--config-dir", configDir, "--vault", vaultDir, "--json"]);
    expect(coworkRes.ok).toBe(true);
    expect(coworkRes.results[0].preservedServers).toEqual(["filesystem"]);
    expect(fs.existsSync(`${desktopPath}.bak`)).toBe(true);

    const mergedDesktop = JSON.parse(fs.readFileSync(desktopPath, "utf8")) as {
      mcpServers: Record<string, unknown>;
    };
    expect(mergedDesktop.mcpServers.filesystem).toBeDefined();
    expect(mergedDesktop.mcpServers.crackgene).toBeDefined();

    // Test antigravity creating a brand-new mcp_config.json when absent
    const agRes = runCliJson<{
      ok: boolean;
      results: Array<{ target: string; configPath: string; backupPath?: string }>;
    }>(["install-agent", "antigravity", "--config-dir", configDir, "--vault", vaultDir, "--json"]);
    expect(agRes.ok).toBe(true);
    expect(agRes.results[0].backupPath).toBeUndefined();
    const agConfig = JSON.parse(fs.readFileSync(agRes.results[0].configPath, "utf8")) as {
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(agConfig.mcpServers.crackgene.args).toEqual(["mcp", "--vault", vaultDir]);
  });

  it("non-destructively merges OpenAI Codex TOML config and stays idempotent on repeat runs", () => {
    const configDir = path.join(tmpDir, "toml-configs");
    fs.mkdirSync(configDir, { recursive: true });

    const codexPath = path.join(configDir, "config.toml");
    const originalToml = [
      "# User Codex configuration",
      'model = "o3"',
      "",
      "[mcp_servers.github]",
      'command = "github-mcp"',
      'args = ["serve"]',
      "",
      "[mcp_servers.github.env]",
      'GITHUB_TOKEN = "keep-me"',
      "",
    ].join("\n");
    fs.writeFileSync(codexPath, originalToml, "utf8");

    const first = runCliJson<{
      ok: boolean;
      results: Array<{ target: string; backupPath: string; preservedServers: string[] }>;
    }>(["install-agent", "codex", "--config-dir", configDir, "--vault", vaultDir, "--json"]);

    expect(first.ok).toBe(true);
    expect(first.results[0].backupPath).toBe(`${codexPath}.bak`);
    expect(first.results[0].preservedServers).toEqual(["github"]);
    expect(fs.readFileSync(`${codexPath}.bak`, "utf8")).toBe(originalToml);

    const updated = fs.readFileSync(codexPath, "utf8");
    expect(updated).toContain("# User Codex configuration");
    expect(updated).toContain('model = "o3"');
    expect(updated).toContain("[mcp_servers.github]");
    expect(updated).toContain('GITHUB_TOKEN = "keep-me"');
    expect(updated).toContain("[mcp_servers.crackgene]");
    expect(updated).toContain("[mcp_servers.crackgene.env]");
    expect(updated).toContain(JSON.stringify(vaultDir));

    // Second run with a new vault path replaces crackgene section without duplicating it
    const vault2 = path.join(tmpDir, "lab-vault-2");
    runCliJson(["install-agent", "codex", "--config-dir", configDir, "--vault", vault2, "--json"]);
    const updatedTwice = fs.readFileSync(codexPath, "utf8");
    const crackgeneMatches = updatedTwice.match(/\[mcp_servers\.crackgene\]/g) ?? [];
    expect(crackgeneMatches).toHaveLength(1);
    expect(updatedTwice).toContain("[mcp_servers.github]");
    expect(updatedTwice).toContain(JSON.stringify(vault2));
    expect(updatedTwice).not.toContain(JSON.stringify(vaultDir));
  });

  it("removes inline crackgene = { ... } under [mcp_servers] in Codex TOML without creating duplicate keys", () => {
    const configDir = path.join(tmpDir, "toml-inline-configs");
    fs.mkdirSync(configDir, { recursive: true });

    const codexPath = path.join(configDir, "config.toml");
    const inlineToml = [
      "[mcp_servers]",
      'github = { command = "github-mcp", args = ["serve"] }',
      'crackgene = { command = "old-crackgene", args = ["mcp"] }',
      'crackgene.timeout = 30',
      "",
    ].join("\n");
    fs.writeFileSync(codexPath, inlineToml, "utf8");

    const res = runCliJson<{
      ok: boolean;
      results: Array<{ target: string; preservedServers: string[] }>;
    }>(["install-agent", "codex", "--config-dir", configDir, "--vault", vaultDir, "--json"]);

    expect(res.ok).toBe(true);
    expect(res.results[0].preservedServers).toContain("github");

    const merged = fs.readFileSync(codexPath, "utf8");
    expect(merged).toContain('github = { command = "github-mcp", args = ["serve"] }');
    expect(merged).not.toContain('crackgene = {');
    expect(merged).not.toContain('crackgene.timeout');
    expect(merged.match(/\[mcp_servers\.crackgene\]/g)).toHaveLength(1);
  });

  it("supports chatgpt instructions and --dry-run for all targets without touching disk", () => {
    const dryDir = path.join(tmpDir, "dry-run-dir");

    const dryAll = runCliJson<{
      ok: boolean;
      dryRun: boolean;
      results: Array<{
        target: string;
        dryRun: boolean;
        instructions?: { startCommand: string; mcpEndpoint: string; tunnelCommands: string[] };
      }>;
    }>([
      "install-agent",
      "all",
      "--config-dir",
      dryDir,
      "--vault",
      vaultDir,
      "--dry-run",
      "--json",
    ]);

    expect(dryAll.ok).toBe(true);
    expect(dryAll.dryRun).toBe(true);
    expect(fs.existsSync(dryDir)).toBe(false);
    const chatgpt = dryAll.results.find((r) => r.target === "chatgpt");
    expect(chatgpt?.dryRun).toBe(true);
    expect(chatgpt?.instructions?.startCommand).toContain("crackgene mcp --http --port 47822");
    expect(chatgpt?.instructions?.mcpEndpoint).toBe("http://127.0.0.1:47822/mcp");
    expect(chatgpt?.instructions?.tunnelCommands.length).toBeGreaterThanOrEqual(1);
  });

  it("launches `crackgene mcp --http --port 0` and responds to /health", async () => {
    const child = spawn(
      process.execPath,
      [CLI_BIN, "mcp", "--http", "--port", "0", "--host", "127.0.0.1", "--vault", vaultDir],
      {
        env: {
          ...process.env,
          NO_COLOR: "1",
          CRACKGENE_DISABLE_SYNC: "1",
        },
      },
    );

    try {
      const healthUrl = await new Promise<string>((resolve, reject) => {
        let output = "";
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for crackgene mcp --http startup. Output:\n${output}`));
        }, 8000);

        child.stdout.on("data", (chunk) => {
          output += String(chunk);
          const match = /Health check:\s+(http:\/\/127\.0\.0\.1:\d+\/health)/.exec(output);
          if (match) {
            clearTimeout(timer);
            resolve(match[1]);
          }
        });
        child.stderr.on("data", (chunk) => {
          output += String(chunk);
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`crackgene mcp --http exited early (code=${code}). Output:\n${output}`));
        });
      });

      const res = await fetch(healthUrl);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { status: string; transport: string; tools: number };
      expect(body.status).toBe("ok");
      expect(body.transport).toBe("streamable-http");
      expect(body.tools).toBe(27);
    } finally {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    }
  });
});
