/**
 * Explicit-consent local OS installation prober for SnapGene, ApE, and Geneious Prime.
 * Only invoked when the user passes `--auto-detect` to `crackgene migrate`.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KnownAppPaths, type PlatformKey } from "@crackgene/bio-core";

const BPLIST_MAGIC = Buffer.from("bplist00", "ascii");

/**
 * On macOS, transparently convert binary `bplist00` `.plist` files to XML1
 * via `plutil -convert xml1 -o -` so pure-TS XML plist parsers can read real
 * SnapGene preference files without hitting `BINARY_PLIST_UNSUPPORTED`.
 */
export function maybeConvertBinaryPlist(
  bytes: Uint8Array,
  filePath?: string,
): Uint8Array {
  if (
    process.platform !== "darwin" ||
    bytes.length < BPLIST_MAGIC.length ||
    !Buffer.from(bytes.subarray(0, BPLIST_MAGIC.length)).equals(BPLIST_MAGIC)
  ) {
    return bytes;
  }

  try {
    if (filePath && fs.existsSync(filePath)) {
      const xmlOut = execFileSync("plutil", ["-convert", "xml1", "-o", "-", filePath], {
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (xmlOut.length > 0) {
        return new Uint8Array(xmlOut);
      }
    } else {
      const xmlOut = execFileSync("plutil", ["-convert", "xml1", "-o", "-", "-"], {
        input: Buffer.from(bytes),
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["pipe", "pipe", "ignore"],
      });
      if (xmlOut.length > 0) {
        return new Uint8Array(xmlOut);
      }
    }
  } catch {
    // Fallback to original bytes if plutil is unavailable or fails
  }
  return bytes;
}

export interface ProbedPathInfo {
  path: string;
  kind: "preferences" | "customFeatures" | "enzymeSets" | "primers" | "dataDir";
  description: string;
  exists: boolean;
  sizeBytes?: number;
}

export interface DetectedInstallation {
  source: "snapgene" | "ape" | "geneious";
  platform: PlatformKey;
  paths: ProbedPathInfo[];
}

function resolvePlatform(): PlatformKey {
  if (process.platform === "darwin" || process.platform === "win32") {
    return process.platform;
  }
  return "linux";
}

function expandPathTemplate(raw: string): string[] {
  const home = os.homedir();
  let expanded = raw
    .replace(/^~(?=[/\\]|$)/, home)
    .replace(/%APPDATA%/gi, process.env.APPDATA ?? path.join(home, "AppData", "Roaming"))
    .replace(/%USERPROFILE%/gi, process.env.USERPROFILE ?? home);

  // Handle simple wildcard directory like `~/Geneious * Data/`
  if (expanded.includes("*")) {
    const normalized = expanded.replace(/[\\/]+$/, "");
    const parentDir = path.dirname(normalized);
    const pattern = path.basename(normalized);
    const regex = new RegExp(
      `^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`,
      "i",
    );
    if (!fs.existsSync(parentDir)) return [];
    try {
      return fs
        .readdirSync(parentDir)
        .filter((name) => regex.test(name))
        .map((name) => path.join(parentDir, name));
    } catch {
      return [];
    }
  }

  return [path.resolve(expanded)];
}

export function probeLocalInstallations(
  source: "snapgene" | "ape" | "geneious" | "auto",
): DetectedInstallation[] {
  const platform = resolvePlatform();
  const sources: Array<"snapgene" | "ape" | "geneious"> =
    source === "auto" ? ["snapgene", "ape", "geneious"] : [source];

  return sources.map((src) => {
    const specs = KnownAppPaths[src][platform] ?? [];
    const paths: ProbedPathInfo[] = [];

    for (const spec of specs) {
      const candidates = expandPathTemplate(spec.path);
      if (candidates.length === 0) {
        paths.push({
          path: spec.path,
          kind: spec.kind,
          description: spec.description,
          exists: false,
        });
        continue;
      }

      for (const candidate of candidates) {
        let exists = false;
        let sizeBytes: number | undefined;
        try {
          if (fs.existsSync(candidate)) {
            exists = true;
            const st = fs.statSync(candidate);
            if (st.isFile()) sizeBytes = st.size;
          }
        } catch {
          exists = false;
        }
        paths.push({
          path: candidate,
          kind: spec.kind,
          description: spec.description,
          exists,
          sizeBytes,
        });
      }
    }

    return { source: src, platform, paths };
  });
}
