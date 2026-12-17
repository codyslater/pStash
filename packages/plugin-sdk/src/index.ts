/**
 * @pstash/plugin-sdk — Plugin & Bio-Pack Extension SDK for extending pStash with
 * custom restriction enzymes, proprietary feature packs, custom bench protocols, and exporters.
 */

import type { Construct, RestrictionEnzyme } from "@pstash/bio-core";

export interface PStashPluginFeatureTemplate {
  name: string;
  type: string;
  sequence: string;
  color?: string;
  notes?: string;
}

export interface PStashCustomExporter {
  id: string;
  label: string;
  extension: string;
  mimeType: string;
  serialize: (construct: Construct) => string | Uint8Array;
}

export interface PStashPluginManifest {
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  enzymes?: RestrictionEnzyme[];
  features?: PStashPluginFeatureTemplate[];
  exporters?: PStashCustomExporter[];
}

export interface RegisteredPluginSummary {
  id: string;
  name: string;
  version: string;
  enzymeCount: number;
  featureCount: number;
  exporterCount: number;
}

/**
 * Type-safe helper for authoring a pStash plugin manifest.
 */
export function definePStashPlugin(manifest: PStashPluginManifest): PStashPluginManifest {
  if (!manifest || typeof manifest !== "object") {
    throw new Error("pStash plugin manifest must be an object");
  }
  if (!manifest.id || typeof manifest.id !== "string" || !/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(manifest.id)) {
    throw new Error(`Invalid pStash plugin id "${manifest?.id}"`);
  }
  if (typeof manifest.name !== "string" || !manifest.name.trim()) {
    throw new Error("pStash plugin requires a non-empty name");
  }
  if (typeof manifest.version !== "string" || !manifest.version.trim()) {
    throw new Error("pStash plugin requires a non-empty version");
  }
  if (manifest.exporters) {
    const seenExporterIds = new Set<string>();
    for (const exporter of manifest.exporters) {
      if (!exporter || typeof exporter.id !== "string" || !exporter.id.trim()) {
        throw new Error("pStash plugin exporter requires a non-empty id");
      }
      if (seenExporterIds.has(exporter.id)) {
        throw new Error(`Duplicate pStash plugin exporter id "${exporter.id}"`);
      }
      seenExporterIds.add(exporter.id);
    }
  }
  return Object.freeze({ ...manifest });
}

/**
 * In-memory plugin registry managing loaded pStash plugins.
 */
export class PStashPluginRegistry {
  private readonly plugins = new Map<string, PStashPluginManifest>();

  register(manifest: PStashPluginManifest): RegisteredPluginSummary {
    const validated = definePStashPlugin(manifest);
    this.plugins.set(validated.id, validated);
    return {
      id: validated.id,
      name: validated.name,
      version: validated.version,
      enzymeCount: validated.enzymes?.length ?? 0,
      featureCount: validated.features?.length ?? 0,
      exporterCount: validated.exporters?.length ?? 0,
    };
  }

  unregister(pluginId: string): boolean {
    return this.plugins.delete(pluginId);
  }

  list(): RegisteredPluginSummary[] {
    return [...this.plugins.values()].map((p) => ({
      id: p.id,
      name: p.name,
      version: p.version,
      enzymeCount: p.enzymes?.length ?? 0,
      featureCount: p.features?.length ?? 0,
      exporterCount: p.exporters?.length ?? 0,
    }));
  }

  getAllCustomEnzymes(): RestrictionEnzyme[] {
    return [...this.plugins.values()].flatMap((p) => p.enzymes ?? []);
  }

  getAllCustomFeatures(): PStashPluginFeatureTemplate[] {
    return [...this.plugins.values()].flatMap((p) => p.features ?? []);
  }

  getExporter(exporterId: string): PStashCustomExporter | undefined {
    for (const p of this.plugins.values()) {
      const hit = p.exporters?.find((e) => e.id === exporterId);
      if (hit) return hit;
    }
    return undefined;
  }
}
