/**
 * Live WebSocket sync protocol shared by CLI, MCP server, Tauri desktop bridge,
 * and React web UI, plus semantic construct diff contracts.
 */

import type { Construct, Feature } from "./construct";
import type { DigestFragment } from "./enzymes";
import type { VerificationReport } from "./alignment";

export type SyncSourceClient = "mcp" | "cli" | "desktop" | "web";

export type SyncEvent =
  | {
      type: "construct.created";
      timestamp: string;
      source: SyncSourceClient;
      payload: {
        construct: Construct;
        filePath?: string;
        openInTab?: boolean;
      };
    }
  | {
      type: "construct.updated";
      timestamp: string;
      source: SyncSourceClient;
      payload: {
        construct: Construct;
        filePath?: string;
        summary?: string;
      };
    }
  | {
      type: "construct.deleted";
      timestamp: string;
      source: SyncSourceClient;
      payload: {
        constructId: string;
        filePath?: string;
      };
    }
  | {
      type: "construct.opened";
      timestamp: string;
      source: SyncSourceClient;
      payload: {
        constructId?: string;
        filePath: string;
        focusWindow?: boolean;
      };
    }
  | {
      type: "selection.changed";
      timestamp: string;
      source: SyncSourceClient;
      payload: {
        constructId: string;
        start: number;
        end: number;
      };
    }
  | {
      type: "digest.preview";
      timestamp: string;
      source: SyncSourceClient;
      payload: {
        constructId: string;
        enzymes: string[];
        fragments: DigestFragment[];
      };
    }
  | {
      type: "verification.completed";
      timestamp: string;
      source: SyncSourceClient;
      payload: {
        report: VerificationReport;
      };
    }
  | {
      type: "workspace.reloaded";
      timestamp: string;
      source: SyncSourceClient;
      payload: {
        vaultPath: string;
        constructIds: string[];
      };
    }
  | {
      type: "bridge.ping" | "bridge.pong";
      timestamp: string;
      source: SyncSourceClient;
      payload: {
        clientVersion?: string;
      };
    };

export interface SequenceDiffHunk {
  /** 0-indexed start position in construct A. */
  posA: number;
  /** 0-indexed start position in construct B. */
  posB: number;
  type: "substitution" | "insertion" | "deletion";
  seqA: string;
  seqB: string;
}

export interface AminoAcidDiffEntry {
  featureName: string;
  /** 1-indexed amino acid residue coordinate. */
  residueNumber: number;
  refAa: string;
  altAa: string;
  notation: string;
  kind: "silent" | "missense" | "nonsense" | "indel" | "frameshift";
}

export interface FeatureDiffEntry {
  status: "added" | "removed" | "modified";
  featureName: string;
  featureA?: Feature;
  featureB?: Feature;
  details?: string;
}

export interface ConstructDiffResult {
  constructA: {
    id: string;
    name: string;
    length: number;
    topology: "circular" | "linear";
  };
  constructB: {
    id: string;
    name: string;
    length: number;
    topology: "circular" | "linear";
  };
  identicalSequence: boolean;
  lengthDelta: number;
  identityPercent: number;
  /** Circular rotation offset applied to align B to A (0 if linear or unrotated). */
  circularOffset: number;
  sequenceDiffs: SequenceDiffHunk[];
  aminoAcidDiffs: AminoAcidDiffEntry[];
  featureDiffs: FeatureDiffEntry[];
  summary: string;
}
