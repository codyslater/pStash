/**
 * Pure ELN utilities:
 * - Lossless YAML-frontmatter Markdown serialization & parsing (`serializeLabNoteMarkdown`, `parseLabNoteMarkdown`)
 * - Linear-time (ReDoS-free) bio-embed parser (`![[map:...]]`, `![[verify:...]]`, `![[gel:...]]`, `![[oligos:...]]`, `![[reaction:...]]`)
 * - dsDNA stoichiometry calculator (660 g/mol/bp -> ng -> µL + master mix / H2O fill)
 * - LIMS Registry & Freezer container location lookup (`PLM-*` / `OLG-*` / construct name)
 */

import type { Construct } from "@pstash/bio-core";
import type { BoxOrPlate, Container, LimsDatabase, RegistryEntity } from "@pstash/lims-core";
import { loadOrCreateLimsDb } from "../lims/LimsWorkspaceModal";
import type { LabNote } from "../vault/types";

export const DSDNA_BP_MOL_WEIGHT = 660;
export const SSDNA_NT_MOL_WEIGHT = 330;
export const MAX_BENCH_GEL_BROWSER_BYTES = 2 * 1024 * 1024;

const ALLOWED_RASTER_DATA_URL_RE =
  /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

export function isSafeRasterImageDataUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return ALLOWED_RASTER_DATA_URL_RE.test(url.trim());
}

export function isSafeVaultAssetPath(assetPath: string | null | undefined): boolean {
  if (!assetPath) return false;
  const trimmed = assetPath.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (isSafeRasterImageDataUrl(trimmed)) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
  if (/[\0\r\n<>]/.test(trimmed)) return false;
  const parts = trimmed.split(/[/\\]/);
  if (parts.some((p) => p === "..")) return false;
  return /\.(png|jpe?g|webp)$/i.test(trimmed);
}

export function buildNoteSlug(titleOrId: string): string {
  const cleaned = titleOrId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || "lab-note";
}

/**
 * Linear-time extractor for `[[@ConstructName]]` / `[[@PLM-0001]]` wikilinks.
 */
export function extractLinkedConstructNames(markdown: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  let cursor = 0;
  while (cursor < markdown.length) {
    const start = markdown.indexOf("[[@", cursor);
    if (start === -1) break;
    const end = markdown.indexOf("]]", start + 3);
    if (end === -1) break;
    const newlineIdx = markdown.indexOf("\n", start + 3);
    if (newlineIdx !== -1 && newlineIdx < end) {
      cursor = start + 3;
      continue;
    }
    const name = markdown.slice(start + 3, end).trim();
    if (name && !seen.has(name.toLowerCase())) {
      seen.add(name.toLowerCase());
      names.push(name);
    }
    cursor = end + 2;
  }
  return names;
}

function escapeYamlString(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1);
    let out = "";
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (ch === "\\" && i + 1 < inner.length) {
        const next = inner[i + 1];
        if (next === "n") {
          out += "\n";
          i++;
          continue;
        }
        if (next === "r") {
          out += "\r";
          i++;
          continue;
        }
        if (next === "t") {
          out += "\t";
          i++;
          continue;
        }
        if (next === '"' || next === "\\") {
          out += next;
          i++;
          continue;
        }
      }
      out += ch;
    }
    return out;
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseInlineYamlArray(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return [];
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < inner.length) {
        current += ch + inner[i + 1];
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ",") {
      const val = unquoteYamlValue(current);
      if (val) items.push(val);
      current = "";
    } else {
      current += ch;
    }
  }
  const tail = unquoteYamlValue(current);
  if (tail) items.push(tail);
  return items;
}

/**
 * Serialize a `LabNote` to Markdown with YAML frontmatter (`id`, `title`, `tags`, `updatedAt`).
 */
export function serializeLabNoteMarkdown(note: LabNote): string {
  const tags = Array.isArray(note.tags)
    ? note.tags.map((t) => t.trim()).filter(Boolean)
    : [];
  const fmLines = [
    "---",
    `id: ${escapeYamlString(note.id)}`,
    `title: ${escapeYamlString(note.title)}`,
    ...(tags.length === 0
      ? ["tags: []"]
      : ["tags:", ...tags.map((tag) => `  - ${escapeYamlString(tag)}`)]),
    `updatedAt: ${escapeYamlString(note.updatedAt)}`,
    "---",
  ];
  const body = (note.content ?? "").replace(/\r\n/g, "\n");
  if (!body) {
    return `${fmLines.join("\n")}\n`;
  }
  return `${fmLines.join("\n")}\n\n${body}`;
}

/**
 * Parse YAML-frontmatter Markdown back into a `LabNote`.
 * Safely handles plain Markdown files without frontmatter as well as horizontal rules inside the body.
 */
export function parseLabNoteMarkdown(
  rawMarkdown: string,
  fallback?: {
    id?: string;
    title?: string;
    updatedAt?: string;
    fileName?: string;
  },
): LabNote {
  const normalized = rawMarkdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  let parsedId: string | undefined;
  let parsedTitle: string | undefined;
  let parsedUpdatedAt: string | undefined;
  let parsedTags: string[] = [];
  let body = normalized;

  if (lines.length >= 2 && lines[0].trim() === "---") {
    let closeIdx = -1;
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === "---") {
        closeIdx = i;
        break;
      }
    }

    if (closeIdx !== -1) {
      let inTagsList = false;
      for (let i = 1; i < closeIdx; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;

        if (inTagsList && trimmed.startsWith("- ")) {
          const item = unquoteYamlValue(trimmed.slice(2));
          if (item && !parsedTags.includes(item)) {
            parsedTags.push(item);
          }
          continue;
        }
        inTagsList = false;

        const colonIdx = line.indexOf(":");
        if (colonIdx === -1) continue;
        const key = line.slice(0, colonIdx).trim().toLowerCase();
        const rawVal = line.slice(colonIdx + 1).trim();

        if (key === "id") {
          const v = unquoteYamlValue(rawVal);
          if (v) parsedId = v;
        } else if (key === "title") {
          parsedTitle = unquoteYamlValue(rawVal);
        } else if (key === "updatedat" || key === "updated_at") {
          const v = unquoteYamlValue(rawVal);
          if (v) parsedUpdatedAt = v;
        } else if (key === "tags") {
          if (rawVal === "") {
            inTagsList = true;
          } else if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
            parsedTags = parseInlineYamlArray(rawVal);
          } else {
            const single = unquoteYamlValue(rawVal);
            if (single) parsedTags = [single];
          }
        }
      }

      const remaining = lines.slice(closeIdx + 1);
      if (remaining.length > 0 && remaining[0] === "") {
        remaining.shift();
      }
      body = remaining.join("\n");
    }
  }

  let headingTitle: string | undefined;
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("# ")) {
      headingTitle = trimmed.slice(2).trim();
      break;
    }
  }

  const baseFromFile = fallback?.fileName
    ? fallback.fileName.split(/[/\\]/).pop()?.replace(/\.md$/i, "")
    : undefined;
  const title =
    parsedTitle !== undefined && parsedTitle !== ""
      ? parsedTitle
      : fallback?.title || headingTitle || baseFromFile || "Untitled Lab Note";

  const id =
    parsedId ||
    fallback?.id ||
    `note-vault-${buildNoteSlug(baseFromFile || title)}`;

  const updatedAt =
    parsedUpdatedAt || fallback?.updatedAt || new Date().toISOString();

  return {
    id,
    title,
    content: body,
    tags: parsedTags,
    updatedAt,
    linkedConstructNames: extractLinkedConstructNames(body),
  };
}

// ============================================================================
// Reaction Stoichiometry Calculator & LIMS Container Lookup
// ============================================================================

export interface ReactionRowSpec {
  id: string;
  label: string;
  ref?: string;
  lengthBp: number;
  targetFmol: number;
  stockConcNgUl: number;
  moleculeType?: "dsDNA" | "ssDNA";
}

export interface ReactionSpec {
  title: string;
  totalVolumeUl: number;
  masterMixLabel?: string;
  masterMixVolumeUl?: number;
  rows: ReactionRowSpec[];
}

export interface CalculatedReactionRow {
  row: ReactionRowSpec;
  mwGPerMol: number;
  massNg: number;
  volumeUl: number;
  lowVolumeWarning: boolean;
  missingConcentration: boolean;
  missingLength: boolean;
}

export interface ReactionCalculationResult {
  rows: CalculatedReactionRow[];
  totalDnaMassNg: number;
  totalDnaVolumeUl: number;
  masterMixVolumeUl: number;
  waterFillUl: number;
  totalVolumeUl: number;
  overfilled: boolean;
  excessUl: number;
}

/**
 * Compute dsDNA (660 g/mol/bp) or ssDNA (330 g/mol/nt) fragment mass in ng from fmol and length.
 *
 * Formula: mass(ng) = fmol * 1e-15 mol * (lengthBp * 660 g/mol) * 1e9 ng/g
 *                   = (fmol * lengthBp * 660) / 1_000_000
 */
export function calculateDsDnaMassNg(
  lengthBp: number,
  targetFmol: number,
  moleculeType: "dsDNA" | "ssDNA" = "dsDNA",
): number {
  if (!Number.isFinite(lengthBp) || !Number.isFinite(targetFmol) || lengthBp <= 0 || targetFmol <= 0) {
    return 0;
  }
  const bpWeight = moleculeType === "ssDNA" ? SSDNA_NT_MOL_WEIGHT : DSDNA_BP_MOL_WEIGHT;
  return (targetFmol * lengthBp * bpWeight) / 1_000_000;
}

/**
 * Compute reagent pipetting volumes (µL), Master Mix volume, and H2O fill to `totalVolumeUl`.
 */
export function calculateReactionStoichiometry(
  spec: ReactionSpec,
): ReactionCalculationResult {
  const totalVolumeUl = Math.max(0, Number.isFinite(spec.totalVolumeUl) ? spec.totalVolumeUl : 20);
  const masterMixVolumeUl = Math.max(
    0,
    Number.isFinite(spec.masterMixVolumeUl ?? 0) ? (spec.masterMixVolumeUl ?? 0) : 0,
  );

  let totalDnaMassNg = 0;
  let totalDnaVolumeUl = 0;

  const rows: CalculatedReactionRow[] = spec.rows.map((row) => {
    const lengthBp = Math.max(0, Number.isFinite(row.lengthBp) ? row.lengthBp : 0);
    const targetFmol = Math.max(0, Number.isFinite(row.targetFmol) ? row.targetFmol : 0);
    const stockConcNgUl = Math.max(
      0,
      Number.isFinite(row.stockConcNgUl) ? row.stockConcNgUl : 0,
    );
    const bpWeight = row.moleculeType === "ssDNA" ? SSDNA_NT_MOL_WEIGHT : DSDNA_BP_MOL_WEIGHT;
    const mwGPerMol = lengthBp * bpWeight;
    const massNg = calculateDsDnaMassNg(lengthBp, targetFmol, row.moleculeType ?? "dsDNA");
    const volumeUl = stockConcNgUl > 0 ? massNg / stockConcNgUl : 0;

    totalDnaMassNg += massNg;
    totalDnaVolumeUl += volumeUl;

    return {
      row,
      mwGPerMol,
      massNg,
      volumeUl,
      lowVolumeWarning: volumeUl > 0 && volumeUl < 0.5,
      missingConcentration: massNg > 0 && stockConcNgUl <= 0,
      missingLength: targetFmol > 0 && lengthBp <= 0,
    };
  });

  const usedUl = totalDnaVolumeUl + masterMixVolumeUl;
  const waterFillUl = Math.max(0, totalVolumeUl - usedUl);
  const overfilled = usedUl > totalVolumeUl + 1e-6;
  const excessUl = Math.max(0, usedUl - totalVolumeUl);

  return {
    rows,
    totalDnaMassNg,
    totalDnaVolumeUl,
    masterMixVolumeUl,
    waterFillUl,
    totalVolumeUl,
    overfilled,
    excessUl,
  };
}

export interface LimsReagentLookup {
  entity: RegistryEntity;
  container: Container | null;
  box: BoxOrPlate | null;
  locationPath: string;
  badgeText: string;
  stockConcNgUl?: number;
  concentrationUnit?: Container["concentrationUnit"];
  availableUl?: number;
  lengthBp?: number;
}

export function cleanReferenceName(rawRef: string): string {
  let clean = rawRef.trim();
  if (clean.startsWith("[[@") && clean.endsWith("]]")) {
    clean = clean.slice(3, -2).trim();
  } else if (clean.startsWith("@")) {
    clean = clean.slice(1).trim();
  }
  return clean;
}

export function findConstructForRef(
  constructs: readonly Construct[],
  rawRef: string,
): Construct | undefined {
  const clean = cleanReferenceName(rawRef);
  if (!clean) return undefined;
  const lower = clean.toLowerCase();
  const exact = constructs.find(
    (c) => c.name.trim().toLowerCase() === lower || c.id.trim().toLowerCase() === lower,
  );
  if (exact) return exact;
  const stripped = lower.replace(/\.(dna|gb|gbk|ape|fa|fasta|pstash\.json)$/i, "");
  return constructs.find(
    (c) =>
      c.name
        .trim()
        .toLowerCase()
        .replace(/\.(dna|gb|gbk|ape|fa|fasta|pstash\.json)$/i, "") === stripped,
  );
}

/**
 * Look up a reagent in the local LIMS Bio-Registry by Registry ID (`PLM-*`, `OLG-*`),
 * alias, or construct name, surfacing its physical Freezer / Box / Well location and stock concentration.
 */
export function lookupLimsReagentLocation(
  rawRef: string,
  constructs: readonly Construct[] = [],
  limsDb?: LimsDatabase | null,
): LimsReagentLookup | null {
  const clean = cleanReferenceName(rawRef);
  if (!clean) return null;

  let db: LimsDatabase;
  try {
    db = limsDb ?? loadOrCreateLimsDb([...constructs]);
  } catch {
    return null;
  }

  const entities = db.listEntities().filter((e) => e.status !== "archived");
  const lower = clean.toLowerCase();
  const entity =
    db.getEntity(clean) ??
    entities.find((e) => e.registryId.toLowerCase() === lower) ??
    entities.find((e) => e.name.toLowerCase() === lower) ??
    entities.find((e) => e.aliases.some((a) => a.toLowerCase() === lower));

  if (!entity) return null;

  const containers = db.listContainers({ entityId: entity.id });
  const container =
    containers.find((c) => c.status === "available" && c.volumeUl > 0) ??
    containers.find((c) => c.status !== "discarded") ??
    containers[0] ??
    null;

  const box = container ? (db.getBox(container.boxId) ?? null) : null;
  const locationPath = box ? db.getLocationPath(box.locationId) : "";

  const badgeParts: string[] = [];
  if (box) badgeParts.push(box.name);
  if (container) badgeParts.push(container.well);
  const badgeText =
    badgeParts.length > 0
      ? badgeParts.join(" · ")
      : `${entity.registryId} (Unboxed)`;

  const linkedConstruct =
    (entity.constructId
      ? constructs.find((c) => c.id === entity.constructId)
      : undefined) ?? findConstructForRef(constructs, entity.name);

  const fieldSizeBp =
    typeof entity.fields?.size_bp === "number" && entity.fields.size_bp > 0
      ? entity.fields.size_bp
      : undefined;
  const lengthBp =
    linkedConstruct?.sequence.length ||
    entity.sequence?.length ||
    fieldSizeBp;

  return {
    entity,
    container,
    box,
    locationPath,
    badgeText,
    stockConcNgUl:
      container?.concentrationUnit === "ng/uL" ? container.concentrationNgUl : undefined,
    concentrationUnit: container?.concentrationUnit,
    availableUl: container?.volumeUl,
    lengthBp,
  };
}

// ============================================================================
// Bio-Embed Token Parsing & Serialization (Linear-time, Zero ReDoS)
// ============================================================================

export type BioEmbedSpec =
  | { kind: "map"; raw: string; constructName: string }
  | { kind: "verify"; raw: string; constructName: string }
  | {
      kind: "gel";
      raw: string;
      constructName: string;
      enzymes: string[];
      benchAsset?: string;
    }
  | { kind: "oligos"; raw: string; constructName: string }
  | { kind: "reaction"; raw: string; reaction: ReactionSpec };

export interface BioEmbedOccurrence {
  spec: BioEmbedSpec;
  start: number;
  end: number;
}

function normalizeReactionSpec(raw: unknown): ReactionSpec | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const title =
    typeof obj.title === "string" && obj.title.trim()
      ? obj.title.trim()
      : "Reaction Setup";
  const totalVolumeUl =
    typeof obj.totalVolumeUl === "number" && Number.isFinite(obj.totalVolumeUl) && obj.totalVolumeUl > 0
      ? obj.totalVolumeUl
      : 20;
  const masterMixLabel =
    typeof obj.masterMixLabel === "string" ? obj.masterMixLabel.trim() : undefined;
  const masterMixVolumeUl =
    typeof obj.masterMixVolumeUl === "number" && Number.isFinite(obj.masterMixVolumeUl)
      ? Math.max(0, obj.masterMixVolumeUl)
      : undefined;

  const rawRows = Array.isArray(obj.rows) ? obj.rows : [];
  const rows: ReactionRowSpec[] = [];
  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i] as Record<string, unknown> | null;
    if (!r || typeof r !== "object") continue;
    const label =
      typeof r.label === "string" && r.label.trim()
        ? r.label.trim()
        : typeof r.ref === "string" && r.ref.trim()
          ? cleanReferenceName(r.ref)
          : `Fragment ${i + 1}`;
    rows.push({
      id: typeof r.id === "string" && r.id.trim() ? r.id.trim() : `rxn-row-${i + 1}`,
      label,
      ref: typeof r.ref === "string" && r.ref.trim() ? r.ref.trim() : undefined,
      lengthBp:
        typeof r.lengthBp === "number" && Number.isFinite(r.lengthBp)
          ? Math.max(0, r.lengthBp)
          : 0,
      targetFmol:
        typeof r.targetFmol === "number" && Number.isFinite(r.targetFmol)
          ? Math.max(0, r.targetFmol)
          : 50,
      stockConcNgUl:
        typeof r.stockConcNgUl === "number" && Number.isFinite(r.stockConcNgUl)
          ? Math.max(0, r.stockConcNgUl)
          : 50,
      moleculeType: r.moleculeType === "ssDNA" ? "ssDNA" : "dsDNA",
    });
  }

  return {
    title,
    totalVolumeUl,
    ...(masterMixLabel ? { masterMixLabel } : {}),
    ...(masterMixVolumeUl !== undefined ? { masterMixVolumeUl } : {}),
    rows,
  };
}

function parseCompactReactionSpec(body: string): ReactionSpec | null {
  // Format: "Title|totalVolUl|label:bp:fmol:ngUl;label2:bp:fmol:ngUl"
  // or key-value: "title=Gibson|vol=20|mix=10|mixLabel=2X HiFi|rows=pUC19:2686:50:100,Insert:720:100:50"
  const parts = body.split("|").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  if (parts.some((p) => p.includes("="))) {
    let title = "Reaction Setup";
    let totalVolumeUl = 20;
    let masterMixVolumeUl = 0;
    let masterMixLabel: string | undefined;
    const rows: ReactionRowSpec[] = [];

    for (const part of parts) {
      const eq = part.indexOf("=");
      if (eq === -1) continue;
      const k = part.slice(0, eq).trim().toLowerCase();
      const v = part.slice(eq + 1).trim();
      if (k === "title") title = v || title;
      else if (k === "vol" || k === "total" || k === "totalvolumeul") {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) totalVolumeUl = n;
      } else if (k === "mix" || k === "mastermix") {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0) masterMixVolumeUl = n;
      } else if (k === "mixlabel" || k === "mastermixlabel") {
        masterMixLabel = v || undefined;
      } else if (k === "rows" || k === "items") {
        const entries = v.split(/[;,]/).map((s) => s.trim()).filter(Boolean);
        entries.forEach((entry, idx) => {
          const [refOrLabel, bpStr, fmolStr, concStr] = entry.split(":").map((x) => x.trim());
          rows.push({
            id: `rxn-row-${idx + 1}`,
            label: cleanReferenceName(refOrLabel || `Part ${idx + 1}`),
            ref: refOrLabel || undefined,
            lengthBp: Number.isFinite(Number(bpStr)) ? Math.max(0, Number(bpStr)) : 0,
            targetFmol: Number.isFinite(Number(fmolStr)) ? Math.max(0, Number(fmolStr)) : 50,
            stockConcNgUl: Number.isFinite(Number(concStr)) ? Math.max(0, Number(concStr)) : 50,
          });
        });
      }
    }

    return {
      title,
      totalVolumeUl,
      ...(masterMixLabel ? { masterMixLabel } : {}),
      ...(masterMixVolumeUl > 0 ? { masterMixVolumeUl } : {}),
      rows,
    };
  }

  const title = parts[0] || "Reaction Setup";
  const maybeVol = parts.length >= 2 ? Number(parts[1]) : 20;
  const totalVolumeUl = Number.isFinite(maybeVol) && maybeVol > 0 ? maybeVol : 20;
  const rowSource = parts.length >= 3 ? parts.slice(2).join(";") : "";
  const rows: ReactionRowSpec[] = rowSource
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry, idx) => {
      const [refOrLabel, bpStr, fmolStr, concStr] = entry.split(":").map((x) => x.trim());
      return {
        id: `rxn-row-${idx + 1}`,
        label: cleanReferenceName(refOrLabel || `Part ${idx + 1}`),
        ref: refOrLabel || undefined,
        lengthBp: Number.isFinite(Number(bpStr)) ? Math.max(0, Number(bpStr)) : 0,
        targetFmol: Number.isFinite(Number(fmolStr)) ? Math.max(0, Number(fmolStr)) : 50,
        stockConcNgUl: Number.isFinite(Number(concStr)) ? Math.max(0, Number(concStr)) : 50,
      };
    });

  return {
    title,
    totalVolumeUl,
    rows,
  };
}

export function serializeReactionEmbed(spec: ReactionSpec): string {
  const clean: ReactionSpec = {
    title: spec.title.trim() || "Reaction Setup",
    totalVolumeUl: Number.isFinite(spec.totalVolumeUl) && spec.totalVolumeUl > 0
      ? Number(spec.totalVolumeUl)
      : 20,
    ...(spec.masterMixLabel?.trim() ? { masterMixLabel: spec.masterMixLabel.trim() } : {}),
    ...(spec.masterMixVolumeUl !== undefined && Number.isFinite(spec.masterMixVolumeUl)
      ? { masterMixVolumeUl: Math.max(0, Number(spec.masterMixVolumeUl)) }
      : {}),
    rows: spec.rows.map((r, idx) => ({
      id: r.id || `rxn-row-${idx + 1}`,
      label: r.label.trim() || `Part ${idx + 1}`,
      ...(r.ref?.trim() ? { ref: r.ref.trim() } : {}),
      lengthBp: Math.max(0, Math.round(r.lengthBp)),
      targetFmol: Math.max(0, Number(r.targetFmol)),
      stockConcNgUl: Math.max(0, Number(r.stockConcNgUl)),
      ...(r.moleculeType === "ssDNA" ? { moleculeType: "ssDNA" } : {}),
    })),
  };
  return `![[reaction:${JSON.stringify(clean)}]]`;
}

export function serializeGelEmbed(
  constructName: string,
  enzymes: readonly string[],
  benchAsset?: string,
): string {
  const enzPart = enzymes.map((e) => e.trim()).filter(Boolean).join(",");
  const base = enzPart ? `gel:${constructName.trim()}:${enzPart}` : `gel:${constructName.trim()}`;
  if (benchAsset && isSafeVaultAssetPath(benchAsset)) {
    return `![[${base}|bench=${benchAsset.trim()}]]`;
  }
  return `![[${base}]]`;
}

/**
 * Parse a single `![[...]]` bio-embed token (with or without outer `![[` / `]]`).
 */
export function parseBioEmbedToken(rawToken: string): BioEmbedSpec | null {
  const trimmed = rawToken.trim();
  const isWrapped = trimmed.startsWith("![[") && trimmed.endsWith("]]");
  const raw = isWrapped ? trimmed : `![[${trimmed}]]`;
  const inner = isWrapped ? trimmed.slice(3, -2).trim() : trimmed;
  if (!inner) return null;

  const firstColon = inner.indexOf(":");
  if (firstColon === -1) return null;
  const kind = inner.slice(0, firstColon).trim().toLowerCase();
  const rest = inner.slice(firstColon + 1).trim();
  if (!rest) return null;

  if (kind === "map") {
    return { kind: "map", raw, constructName: cleanReferenceName(rest) };
  }
  if (kind === "verify") {
    return { kind: "verify", raw, constructName: cleanReferenceName(rest) };
  }
  if (kind === "oligos") {
    return { kind: "oligos", raw, constructName: cleanReferenceName(rest) };
  }
  if (kind === "gel") {
    const pipeParts = rest.split("|");
    const mainPart = pipeParts[0].trim();
    const colonInMain = mainPart.indexOf(":");
    const constructName =
      colonInMain === -1
        ? cleanReferenceName(mainPart)
        : cleanReferenceName(mainPart.slice(0, colonInMain));
    if (!constructName) return null;

    const enzymesRaw = colonInMain === -1 ? "" : mainPart.slice(colonInMain + 1);
    const enzymes = enzymesRaw
      .split(/[,+;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    let benchAsset: string | undefined;
    for (let i = 1; i < pipeParts.length; i++) {
      const opt = pipeParts[i].trim();
      const eq = opt.indexOf("=");
      if (eq === -1) continue;
      const k = opt.slice(0, eq).trim().toLowerCase();
      let v = opt.slice(eq + 1).trim();
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1).trim();
      }
      if ((k === "bench" || k === "asset") && isSafeVaultAssetPath(v)) {
        benchAsset = v;
      }
    }

    return {
      kind: "gel",
      raw,
      constructName,
      enzymes,
      ...(benchAsset ? { benchAsset } : {}),
    };
  }

  if (kind === "reaction") {
    if (rest.startsWith("{")) {
      try {
        const parsed = JSON.parse(rest) as unknown;
        const normalized = normalizeReactionSpec(parsed);
        if (normalized) {
          return { kind: "reaction", raw, reaction: normalized };
        }
      } catch {
        return null;
      }
    }
    const compact = parseCompactReactionSpec(rest);
    if (compact) {
      return { kind: "reaction", raw, reaction: compact };
    }
    return null;
  }

  return null;
}

function findClosingJsonBrace(text: string, openBraceIdx: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  const maxEnd = Math.min(text.length, openBraceIdx + 64_000);
  for (let i = openBraceIdx; i < maxEnd; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inString) {
      if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Scan Markdown for all valid `![[...]]` bio-embed tokens in linear time (ReDoS-immune).
 */
export function findBioEmbedsInMarkdown(markdown: string): BioEmbedOccurrence[] {
  const results: BioEmbedOccurrence[] = [];
  let cursor = 0;

  while (cursor < markdown.length) {
    const start = markdown.indexOf("![[", cursor);
    if (start === -1) break;

    const innerStart = start + 3;
    let endClose = -1;

    if (markdown.startsWith("reaction:", innerStart)) {
      let jsonStart = innerStart + 9;
      while (
        jsonStart < markdown.length &&
        (markdown[jsonStart] === " " || markdown[jsonStart] === "\t")
      ) {
        jsonStart++;
      }
      if (markdown[jsonStart] === "{") {
        const braceEnd = findClosingJsonBrace(markdown, jsonStart);
        if (braceEnd !== -1) {
          let closeIdx = braceEnd + 1;
          while (
            closeIdx < markdown.length &&
            (markdown[closeIdx] === " " || markdown[closeIdx] === "\t")
          ) {
            closeIdx++;
          }
          if (markdown.startsWith("]]", closeIdx)) {
            endClose = closeIdx;
          }
        }
      }
    }

    if (endClose === -1) {
      const candidate = markdown.indexOf("]]", innerStart);
      if (candidate === -1) break;
      const nl = markdown.indexOf("\n", innerStart);
      if (nl !== -1 && nl < candidate) {
        cursor = innerStart;
        continue;
      }
      endClose = candidate;
    }

    const rawToken = markdown.slice(start, endClose + 2);
    const spec = parseBioEmbedToken(rawToken);
    if (spec) {
      results.push({ spec, start, end: endClose + 2 });
    }
    cursor = endClose + 2;
  }

  return results;
}
