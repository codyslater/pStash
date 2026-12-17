/**
 * Google Workspace Integration for Wet Labs:
 * - Google Drive (My Drive + Shared Drives via REST API v3, lossless binary + text downloads, paginated listing)
 * - Google Sheets (Plasmid Inventory, Oligo Orders, Colony Triage -> create/append/read via Sheets API v4 + instant TSV)
 * - Google Docs (Protocols, ELN Reports, Cloning Kits -> rich HTML-to-Google-Doc conversion + two-way Docs pull w/ tables & lists)
 * - Google Slides (Lab Meeting Plasmid Summary deck creation via Slides API v1)
 *
 * Uses pluggable `HttpTransport` so it works identically in MCP/CLI (Node fetch),
 * Tauri Desktop (CORS-free native Rust proxy), and unit tests.
 */

import type {
  Construct,
  PrimerOrderEntry,
  VerificationReport,
} from "../types/index";
import type { FreezerOligoRef } from "../ai/composer";
import type { BioProposal } from "../ai/bio-compiler";
import type { WetLabTriageReport } from "../ai/wetlab-triage";
import { extractProtocolEntities, type ExtractedProtocolEntities } from "../ai/wetlab-triage";
import { serializeConstruct } from "../parsers/universal";
import { gcContent } from "../sequence/iupac";
import { base64ToBytes, bytesToBase64, decodeUtf8, encodeUtf8 } from "../parsers/utils";
import type { HttpTransport, HttpTransportResponse } from "./notion";
import {
  createDefaultFetchTransport,
  executeHttpWithRetry,
  formatHttpApiError,
  parseJsonResponse,
} from "./http-helpers";

export interface GoogleDriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface GoogleSheetSyncResult {
  spreadsheetId: string;
  spreadsheetUrl: string;
  updatedRows: number;
}

export interface GoogleDocSyncResult {
  documentId: string;
  url: string;
  title: string;
}

export interface GoogleSlideDeckResult {
  presentationId: string;
  url: string;
  title: string;
}

export interface PulledGoogleDoc {
  documentId: string;
  title: string;
  markdown: string;
  extracted: ExtractedProtocolEntities;
}

export interface GoogleTokenRefreshResult {
  accessToken: string;
  expiresIn?: number;
  expiresAt?: number;
  refreshToken?: string;
  scope?: string;
  tokenType?: string;
}

export interface GoogleWorkspaceClientOptions {
  /** Hook invoked on HTTP 401 to obtain a refreshed OAuth access token. */
  onUnauthorizedRefresh?: () => Promise<string | null | undefined>;
  maxRetries?: number;
  baseDelayMs?: number;
}

/**
 * Exchange a Google OAuth 2.0 `refresh_token` for a fresh access token via `oauth2.googleapis.com/token`.
 */
export async function refreshGoogleAccessToken(params: {
  clientId: string;
  refreshToken: string;
  clientSecret?: string;
  transport?: HttpTransport;
  maxRetries?: number;
  baseDelayMs?: number;
}): Promise<GoogleTokenRefreshResult> {
  const clientId = params.clientId.trim();
  const refreshToken = params.refreshToken.trim();
  if (!clientId) {
    throw new Error("Google OAuth Client ID is required to refresh an access token.");
  }
  if (!refreshToken) {
    throw new Error("No Google OAuth refresh token available. Re-authenticate via PKCE sign-in.");
  }

  const form = new URLSearchParams({
    client_id: clientId,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  if (params.clientSecret?.trim()) {
    form.set("client_secret", params.clientSecret.trim());
  }

  const transport = params.transport ?? createDefaultFetchTransport();
  const res = await executeHttpWithRetry(
    transport,
    {
      url: "https://oauth2.googleapis.com/token",
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    },
    {
      maxRetries: params.maxRetries ?? 2,
      baseDelayMs: params.baseDelayMs ?? 200,
    },
  );

  if (!res.ok) {
    throw new Error(
      `${formatHttpApiError("Google OAuth token refresh failed", res)} — re-authenticate in Settings → AI & Integrations.`,
    );
  }

  const parsed = parseJsonResponse<{
    access_token?: string;
    expires_in?: number;
    refresh_token?: string;
    scope?: string;
    token_type?: string;
  }>("Google OAuth", res);

  if (!parsed.access_token) {
    throw new Error("Google OAuth token refresh response missing access_token.");
  }

  const expiresIn = typeof parsed.expires_in === "number" ? parsed.expires_in : undefined;
  return {
    accessToken: parsed.access_token,
    expiresIn,
    expiresAt: expiresIn !== undefined ? Date.now() + expiresIn * 1000 : undefined,
    refreshToken: parsed.refresh_token,
    scope: parsed.scope,
    tokenType: parsed.token_type,
  };
}

/**
 * Neutralize spreadsheet formula-injection triggers (`=`, `+`, `-`, `@`, `\t`, `\r`)
 * while leaving valid negative numbers (e.g. `-12.5`) intact.
 */
function sanitizeFormulaTriggerCell(raw: string): string {
  if (!raw) return raw;
  const first = raw[0];
  if (first === "=" || first === "+" || first === "@" || first === "\t" || first === "\r") {
    return `'${raw}`;
  }
  if (first === "-" && !/^-\d+(?:\.\d+)?$/.test(raw.trim())) {
    return `'${raw}`;
  }
  return raw;
}

function quoteSheetName(name: string): string {
  const clean = name.trim() || "Sheet1";
  return `'${clean.replace(/'/g, "''")}'`;
}

function normalizeSheetRange(range: string): string {
  const bangIdx = range.indexOf("!");
  if (bangIdx === -1) return range;
  const sheetPart = range.slice(0, bangIdx).trim();
  const cellPart = range.slice(bangIdx + 1).trim();
  if (sheetPart.startsWith("'") && sheetPart.endsWith("'")) {
    return `${sheetPart}!${cellPart}`;
  }
  return `${quoteSheetName(sheetPart)}!${cellPart}`;
}

/**
 * Build Google Sheets rows for a Lab Plasmid Inventory table.
 */
export function buildPlasmidSheetRows(
  constructs: ReadonlyArray<Construct>,
  verificationById: Record<string, VerificationReport> = {},
): string[][] {
  const header = [
    "Construct ID",
    "Name",
    "Length (bp)",
    "Topology",
    "GC %",
    "Features",
    "Resistance / Markers",
    "Verification",
    "Updated",
    "pStash Link",
  ];
  const rows = constructs.map((c) => {
    const gc = c.moleculeType === "protein" ? "—" : gcContent(c.sequence).toFixed(1);
    const markers = c.features
      .filter((f) => f.type === "resistance" || f.type === "reporter")
      .map((f) => f.name)
      .slice(0, 4)
      .join(", ");
    const ver = verificationById[c.id];
    const verText = ver
      ? ver.passed
        ? `Verified (${ver.coveragePercent.toFixed(0)}%)`
        : `Discrepancies (${ver.variants.length})`
      : "Unverified";
    return [
      c.id,
      c.name,
      String(c.sequence.length),
      c.topology,
      gc,
      String(c.features.length),
      markers || "—",
      verText,
      c.metadata.updatedAt.slice(0, 10),
      `pstash://open?id=${encodeURIComponent(c.id)}`,
    ];
  });
  return [header, ...rows];
}

/**
 * Build Google Sheets rows for an Oligo Library or IDT Primer Order sheet.
 */
export function buildOligoSheetRows(
  entries: ReadonlyArray<PrimerOrderEntry | FreezerOligoRef>,
): string[][] {
  const header = [
    "Name",
    "Sequence (5'→3')",
    "Length (nt)",
    "Tm (°C)",
    "GC %",
    "Scale / Well",
    "Notes",
  ];
  const rows = entries.map((e) => {
    const seq = e.sequence.toUpperCase();
    const gc = gcContent(seq).toFixed(1);
    const tm = "tm" in e && typeof e.tm === "number" ? e.tm.toFixed(1) : "—";
    const scaleOrWell =
      "scale" in e
        ? `${e.scale}${e.wellPosition ? ` (${e.wellPosition})` : ""}`
        : "location" in e && e.location
          ? e.location
          : "25nm";
    const notes = "notes" in e && e.notes ? e.notes : "";
    return [e.name, seq, String(seq.length), tm, gc, scaleOrWell, notes];
  });
  return [header, ...rows];
}

/**
 * Build Google Sheets rows for a Colony Verification Triage matrix.
 */
export function buildColonyTriageSheetRows(report: WetLabTriageReport): string[][] {
  const header = [
    "File / Colony",
    "Type",
    "Matched Construct",
    "Verdict",
    "Coverage %",
    "Identity %",
    "Variants",
    "Notes",
  ];
  const rows = report.colonies.map((c) => [
    c.fileName,
    c.kind,
    c.matchedConstructName ?? "Unmatched",
    c.verdict.toUpperCase(),
    c.coveragePercent.toFixed(1),
    c.meanIdentityPercent.toFixed(1),
    String(c.variantCount),
    c.note,
  ]);
  return [header, ...rows];
}

/**
 * Convert 2D rows to tab-separated values (pastes cleanly into Google Sheets cell A1,
 * neutralized against formula injection).
 */
export function rowsToGoogleSheetsTsv(rows: ReadonlyArray<ReadonlyArray<string>>): string {
  return rows
    .map((r) =>
      r
        .map((cell) => sanitizeFormulaTriggerCell(String(cell ?? "").replace(/[\t\r\n]+/g, " ")))
        .join("\t"),
    )
    .join("\n");
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Render a construct, cloning proposal, or ELN report into clean HTML that Google Docs
 * natively converts into headings, styled tables, and monospace sequence blocks.
 */
export function buildGoogleDocHtml(options: {
  title: string;
  subtitle?: string;
  construct?: Construct;
  proposal?: BioProposal;
  markdownBody?: string;
}): string {
  const parts: string[] = [
    "<!DOCTYPE html><html><head><meta charset='utf-8'>",
    "<style>body{font-family:Arial,sans-serif;color:#111827;line-height:1.5;}",
    "h1{color:#0f172a;border-bottom:2px solid #2563eb;padding-bottom:6px;}",
    "h2{color:#1e293b;margin-top:20px;}",
    "table{border-collapse:collapse;width:100%;margin:10px 0;}",
    "th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left;font-size:12px;}",
    "th{background:#f1f5f9;font-weight:bold;}",
    "code{font-family:Menlo,Consolas,monospace;background:#f1f5f9;padding:1px 4px;border-radius:3px;}",
    ".callout{background:#eff6ff;border-left:4px solid #2563eb;padding:10px 12px;margin:12px 0;}</style></head><body>",
    `<h1>${escapeHtml(options.title)}</h1>`,
  ];

  if (options.subtitle) {
    parts.push(`<div class="callout">${escapeHtml(options.subtitle)}</div>`);
  }

  if (options.construct) {
    const c = options.construct;
    const gc = c.moleculeType === "protein" ? 0 : gcContent(c.sequence);
    parts.push(
      `<div class="callout"><strong>${escapeHtml(c.name)}</strong> · ${c.sequence.length.toLocaleString()} bp ${c.topology} · GC ${gc.toFixed(1)}% · ${c.features.length} features</div>`,
    );
    if (c.features.length > 0) {
      parts.push("<h2>Annotated Features</h2><table><tr><th>Name</th><th>Type</th><th>Strand</th><th>Range (bp)</th></tr>");
      for (const f of c.features) {
        const s = f.segments[0]?.start ?? 0;
        const e = f.segments[f.segments.length - 1]?.end ?? s;
        parts.push(
          `<tr><td>${escapeHtml(f.name)}</td><td>${escapeHtml(f.type)}</td><td>${f.strand === 1 ? "+" : "-"}</td><td>${s + 1}–${e}</td></tr>`,
        );
      }
      parts.push("</table>");
    }
  }

  if (options.proposal) {
    const p = options.proposal;
    parts.push(
      `<div class="callout"><strong>Bio-Compiler Verdict:</strong> ${escapeHtml(p.verification.verdict.toUpperCase())} (${escapeHtml(p.verification.summaryBadges.join(" · "))})<br/>${escapeHtml(p.rationale)}</div>`,
    );
    if (p.planSteps && p.planSteps.length > 0) {
      parts.push("<h2>Cloning Execution Plan</h2><ol>");
      for (const s of p.planSteps) {
        parts.push(`<li><strong>${escapeHtml(s.title)}:</strong> ${escapeHtml(s.detail)}</li>`);
      }
      parts.push("</ol>");
    }
    if (p.primerOrders && p.primerOrders.length > 0) {
      parts.push("<h2>Primer Order Sheet</h2><table><tr><th>Name</th><th>Sequence (5'→3')</th><th>Length</th><th>Tm</th></tr>");
      for (const o of p.primerOrders) {
        parts.push(
          `<tr><td>${escapeHtml(o.name)}</td><td><code>${escapeHtml(o.sequence)}</code></td><td>${o.length} nt</td><td>${o.tm ? `${o.tm.toFixed(1)} °C` : "—"}</td></tr>`,
        );
      }
      parts.push("</table>");
    }
    if (p.diagnosticGel) {
      parts.push(`<h2>Diagnostic Digest</h2><p>${escapeHtml(p.diagnosticGel.note)}</p>`);
    }
  }

  if (options.markdownBody) {
    parts.push("<h2>Lab Notes & Protocol</h2>");
    for (const line of options.markdownBody.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      if (t.startsWith("### ")) parts.push(`<h3>${escapeHtml(t.slice(4))}</h3>`);
      else if (t.startsWith("## ")) parts.push(`<h2>${escapeHtml(t.slice(3))}</h2>`);
      else if (t.startsWith("# ")) parts.push(`<h2>${escapeHtml(t.slice(2))}</h2>`);
      else if (t.startsWith("- ") || t.startsWith("* ")) parts.push(`<p>• ${escapeHtml(t.slice(2))}</p>`);
      else parts.push(`<p>${escapeHtml(t)}</p>`);
    }
  }

  parts.push("</body></html>");
  return parts.join("\n");
}

function generateCsprngHex(byteCount = 16): string {
  const buf = new Uint8Array(byteCount);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < byteCount; i++) {
      buf[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function generateSafeBoundary(partPayloads: readonly string[]): string {
  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = `pstash_boundary_${generateCsprngHex(16)}`;
    if (partPayloads.every((p) => !p.includes(candidate))) {
      return candidate;
    }
  }
  return `pstash_boundary_${generateCsprngHex(24)}_${Date.now().toString(36)}`;
}

function ensureUtf8ContentType(mimeType: string, isBase64: boolean): string {
  if (isBase64 || /;\s*charset=/i.test(mimeType)) {
    return mimeType;
  }
  if (
    mimeType.startsWith("text/") ||
    mimeType === "application/json" ||
    mimeType.endsWith("+json") ||
    mimeType.endsWith("+xml")
  ) {
    return `${mimeType}; charset=UTF-8`;
  }
  return mimeType;
}

function buildMultipartBody(
  metadata: Record<string, unknown>,
  contentMimeType: string,
  contentPayload: string,
  isBase64 = false,
): { boundary: string; body: string } {
  const metadataJson = JSON.stringify(metadata);
  const boundary = generateSafeBoundary([metadataJson, contentPayload]);
  const partMime = ensureUtf8ContentType(contentMimeType, isBase64);
  const lines = [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    metadataJson,
    `--${boundary}`,
    `Content-Type: ${partMime}`,
    ...(isBase64 ? ["Content-Transfer-Encoding: base64"] : []),
    "",
    contentPayload,
    `--${boundary}--`,
  ];
  return { boundary, body: lines.join("\r\n") };
}

function sanitizeDriveFilenamePreserveUnicode(rawName: string): string {
  // Remove filesystem/control hazards while preserving non-ASCII bio symbols (λ, α, β, CJK, accents)
  const cleaned = rawName
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^\.+|\.+$/g, "")
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 180) : "construct";
}

interface GoogleDocParagraphElement {
  textRun?: { content?: string };
}

interface GoogleDocStructuralElement {
  paragraph?: {
    elements?: GoogleDocParagraphElement[];
    paragraphStyle?: { namedStyleType?: string };
    bullet?: { listId?: string; nestingLevel?: number };
  };
  table?: {
    tableRows?: Array<{
      tableCells?: Array<{
        content?: GoogleDocStructuralElement[];
      }>;
    }>;
  };
}

interface GoogleDocListDef {
  listProperties?: {
    nestingLevels?: Array<{
      glyphType?: string;
      glyphFormat?: string;
    }>;
  };
}

const ORDERED_GLYPH_TYPES = new Set([
  "DECIMAL",
  "ZERO_DECIMAL",
  "UPPER_ALPHA",
  "ALPHA",
  "UPPER_ROMAN",
  "ROMAN",
]);

function extractGoogleDocStructuralBlocks(
  elements: GoogleDocStructuralElement[] | undefined,
  lists?: Record<string, GoogleDocListDef>,
): string[] {
  const blocks: string[] = [];
  for (const elem of elements ?? []) {
    if (elem.paragraph) {
      const runs = elem.paragraph.elements ?? [];
      const rawLine = runs.map((r) => r.textRun?.content ?? "").join("").replace(/\r?\n$/, "");
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      if (elem.paragraph.bullet) {
        const nesting = Math.max(0, elem.paragraph.bullet.nestingLevel ?? 0);
        const listId = elem.paragraph.bullet.listId ?? "";
        const glyphType =
          lists?.[listId]?.listProperties?.nestingLevels?.[nesting]?.glyphType ?? "";
        const isOrdered = ORDERED_GLYPH_TYPES.has(glyphType.toUpperCase());
        const indent = "  ".repeat(nesting);
        blocks.push(`${indent}${isOrdered ? "1." : "-"} ${trimmed}`);
        continue;
      }

      const style = elem.paragraph.paragraphStyle?.namedStyleType ?? "";
      if (style === "TITLE" || style === "HEADING_1") blocks.push(`# ${trimmed}`);
      else if (style === "HEADING_2") blocks.push(`## ${trimmed}`);
      else if (style === "HEADING_3") blocks.push(`### ${trimmed}`);
      else if (style.startsWith("HEADING_")) blocks.push(`#### ${trimmed}`);
      else blocks.push(trimmed);
      continue;
    }

    if (elem.table?.tableRows && elem.table.tableRows.length > 0) {
      const tableRows: string[][] = [];
      for (const row of elem.table.tableRows) {
        const cells = (row.tableCells ?? []).map((cell) => {
          const cellBlocks = extractGoogleDocStructuralBlocks(cell.content, lists);
          return cellBlocks.join(" ").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
        });
        if (cells.length > 0) {
          tableRows.push(cells);
        }
      }
      if (tableRows.length > 0) {
        const colCount = tableRows.reduce((m, r) => Math.max(m, r.length), 1);
        const pad = (r: string[]) => Array.from({ length: colCount }, (_, i) => r[i] ?? "");
        const header = pad(tableRows[0]);
        const mdRows = [
          `| ${header.join(" | ")} |`,
          `|${Array.from({ length: colCount }, () => "---").join("|")}|`,
          ...tableRows.slice(1).map((r) => `| ${pad(r).join(" | ")} |`),
        ];
        blocks.push(mdRows.join("\n"));
      }
    }
  }
  return blocks;
}

function parseBoundedRowRange(
  range: string,
): { sheetPrefix: string; startCol: string; endCol: string; startRow?: number; endRow?: number } | null {
  const bangIdx = range.indexOf("!");
  const sheetPrefix = bangIdx >= 0 ? `${quoteSheetName(range.slice(0, bangIdx).replace(/^'|'$/g, "").replace(/''/g, "'"))}!` : "";
  const cellRange = (bangIdx >= 0 ? range.slice(bangIdx + 1) : range).trim();
  if (!cellRange) {
    return { sheetPrefix, startCol: "A", endCol: "ZZ" };
  }
  const colRangeOnly = /^([A-Za-z]+):([A-Za-z]+)$/.exec(cellRange);
  if (colRangeOnly) {
    return {
      sheetPrefix,
      startCol: colRangeOnly[1].toUpperCase(),
      endCol: colRangeOnly[2].toUpperCase(),
    };
  }
  const openEnd = /^([A-Za-z]+)(\d+):([A-Za-z]+)$/.exec(cellRange);
  if (openEnd) {
    return {
      sheetPrefix,
      startCol: openEnd[1].toUpperCase(),
      startRow: Number.parseInt(openEnd[2], 10),
      endCol: openEnd[3].toUpperCase(),
    };
  }
  const bounded = /^([A-Za-z]+)(\d+):([A-Za-z]+)(\d+)$/.exec(cellRange);
  if (bounded) {
    return {
      sheetPrefix,
      startCol: bounded[1].toUpperCase(),
      startRow: Number.parseInt(bounded[2], 10),
      endCol: bounded[3].toUpperCase(),
      endRow: Number.parseInt(bounded[4], 10),
    };
  }
  // Bare sheet name with no cell coordinates (e.g. "Plasmids")
  if (bangIdx === -1 && !/\d/.test(cellRange) && !cellRange.includes(":")) {
    return {
      sheetPrefix: `${quoteSheetName(cellRange.replace(/^'|'$/g, "").replace(/''/g, "'"))}!`,
      startCol: "A",
      endCol: "ZZ",
    };
  }
  return null;
}

/**
 * Unified Google Workspace API Client (Drive v3 + Sheets v4 + Docs v1 + Slides v1).
 */
export class GoogleWorkspaceClient {
  private accessToken: string;
  private readonly transport: HttpTransport;
  private readonly options: GoogleWorkspaceClientOptions;

  constructor(
    accessToken: string,
    transport?: HttpTransport,
    options: GoogleWorkspaceClientOptions = {},
  ) {
    this.accessToken = accessToken.trim();
    this.transport = transport ?? createDefaultFetchTransport();
    this.options = options;
  }

  private authHeaders(contentType?: string): Record<string, string> {
    return {
      Authorization: `Bearer ${this.accessToken}`,
      ...(contentType ? { "Content-Type": contentType } : {}),
    };
  }

  private async executeRequest(
    url: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    body?: string,
    contentType = "application/json",
  ): Promise<HttpTransportResponse> {
    return executeHttpWithRetry(
      this.transport,
      {
        url,
        method,
        headers: this.authHeaders(body !== undefined ? contentType : undefined),
        body,
      },
      {
        maxRetries: this.options.maxRetries,
        baseDelayMs: this.options.baseDelayMs,
        onUnauthorized: this.options.onUnauthorizedRefresh
          ? async () => {
              const refreshed = await this.options.onUnauthorizedRefresh?.();
              if (!refreshed || !refreshed.trim()) {
                return null;
              }
              this.accessToken = refreshed.trim();
              return { Authorization: `Bearer ${this.accessToken}` };
            }
          : undefined,
      },
    );
  }

  private async requestJson<T>(
    url: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    body?: string,
    contentType = "application/json",
  ): Promise<T> {
    const res = await this.executeRequest(url, method, body, contentType);
    if (!res.ok) {
      if (res.status === 401) {
        throw new Error(
          `Google API 401 Unauthorized: Access token expired or revoked. Re-authenticate with Google Workspace in Settings → AI & Integrations. (${res.text.slice(0, 200)})`,
        );
      }
      throw new Error(formatHttpApiError("Google API", res));
    }
    return parseJsonResponse<T>("Google API", res);
  }

  /** Verify OAuth access token via Drive About endpoint. */
  async testConnection(): Promise<{ ok: boolean; displayName: string; emailAddress?: string }> {
    const data = await this.requestJson<{
      user?: { displayName?: string; emailAddress?: string };
    }>("https://www.googleapis.com/drive/v3/about?fields=user", "GET");
    return {
      ok: true,
      displayName: data.user?.displayName ?? "Google Workspace User",
      emailAddress: data.user?.emailAddress,
    };
  }

  /** List folders & bio sequence files in My Drive or Shared Drives (with pagination). */
  async listDriveFiles(
    options: { folderId?: string; query?: string; pageSize?: number; maxFiles?: number } = {},
  ): Promise<GoogleDriveFileItem[]> {
    const clauses = ["trashed = false"];
    if (options.folderId) {
      clauses.push(`'${options.folderId.replace(/'/g, "")}' in parents`);
    }
    if (options.query) {
      clauses.push(`name contains '${options.query.replace(/'/g, "\\'")}'`);
    }
    const q = encodeURIComponent(clauses.join(" and "));
    const maxFiles = Math.max(1, options.maxFiles ?? 500);
    const pageSize = Math.min(1000, Math.max(1, options.pageSize ?? 100));
    const collected: GoogleDriveFileItem[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < 25 && collected.length < maxFiles; page++) {
      const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
      const url =
        `https://www.googleapis.com/drive/v3/files?q=${q}` +
        `&pageSize=${Math.min(pageSize, maxFiles - collected.length)}` +
        `&supportsAllDrives=true&includeItemsFromAllDrives=true` +
        `&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink)&orderBy=modifiedTime desc${tokenParam}`;
      const data = await this.requestJson<{
        files?: GoogleDriveFileItem[];
        nextPageToken?: string;
      }>(url, "GET");

      for (const f of data.files ?? []) {
        collected.push(f);
        if (collected.length >= maxFiles) break;
      }
      if (!data.nextPageToken) break;
      pageToken = data.nextPageToken;
    }
    return collected;
  }

  /** Upload a construct (.pstash.json, .dna, .gb, .fasta) directly to Google Drive. */
  async uploadConstructToDrive(
    construct: Construct,
    options: { format?: "pstash" | "dna" | "genbank" | "fasta"; folderId?: string } = {},
  ): Promise<GoogleDriveFileItem> {
    const format = options.format ?? "pstash";
    const serialized = serializeConstruct(construct, format);
    const isBinary = serialized instanceof Uint8Array;
    const payload = isBinary ? bytesToBase64(serialized) : serialized;
    const ext =
      format === "pstash"
        ? "pstash.json"
        : format === "genbank"
          ? "gb"
          : format;
    const mimeType =
      format === "dna"
        ? "application/octet-stream"
        : format === "pstash"
          ? "application/json"
          : "text/plain";
    const safeName = sanitizeDriveFilenamePreserveUnicode(construct.name);
    const metadata: Record<string, unknown> = {
      name: `${safeName}.${ext}`,
      ...(options.folderId ? { parents: [options.folderId] } : {}),
    };
    const { boundary, body } = buildMultipartBody(
      metadata,
      mimeType,
      payload,
      isBinary,
    );
    return this.requestJson<GoogleDriveFileItem>(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,webViewLink",
      "POST",
      body,
      `multipart/related; boundary=${boundary}`,
    );
  }

  /** Download lossless raw binary file bytes from Google Drive (safe for .dna, .ab1, .zip, .scf, .ztr). */
  async downloadDriveFileBytes(fileId: string): Promise<Uint8Array> {
    const res = await this.executeRequest(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      "GET",
    );
    if (!res.ok) {
      if (res.status === 401) {
        throw new Error(
          `Google Drive download failed (401 Unauthorized): Access token expired or revoked. Re-authenticate in Settings → AI & Integrations.`,
        );
      }
      throw new Error(formatHttpApiError("Google Drive download failed", res));
    }
    if (res.bytesBase64 !== undefined) {
      return base64ToBytes(res.bytesBase64);
    }
    return encodeUtf8(res.text);
  }

  /** Download raw UTF-8 text content from Google Drive by file ID. */
  async downloadDriveFileText(fileId: string): Promise<string> {
    const res = await this.executeRequest(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      "GET",
    );
    if (!res.ok) {
      if (res.status === 401) {
        throw new Error(
          `Google Drive download failed (401 Unauthorized): Access token expired or revoked. Re-authenticate in Settings → AI & Integrations.`,
        );
      }
      throw new Error(formatHttpApiError("Google Drive download failed", res));
    }
    if (res.text) {
      return res.text;
    }
    if (res.bytesBase64 !== undefined) {
      return decodeUtf8(base64ToBytes(res.bytesBase64));
    }
    return "";
  }

  /** Create a formatted Google Doc directly from HTML (protocol, cloning plan, construct sheet, or ELN). */
  async createGoogleDoc(options: {
    title: string;
    html: string;
    folderId?: string;
  }): Promise<GoogleDocSyncResult> {
    const metadata: Record<string, unknown> = {
      name: options.title,
      mimeType: "application/vnd.google-apps.document",
      ...(options.folderId ? { parents: [options.folderId] } : {}),
    };
    const { boundary, body } = buildMultipartBody(metadata, "text/html", options.html, false);
    const created = await this.requestJson<{ id: string; webViewLink?: string; name?: string }>(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink",
      "POST",
      body,
      `multipart/related; boundary=${boundary}`,
    );
    return {
      documentId: created.id,
      title: created.name ?? options.title,
      url: created.webViewLink ?? `https://docs.google.com/document/d/${created.id}/edit`,
    };
  }

  /** Pull an existing Google Doc (paragraphs, headings, lists, and tables) into Markdown + auto-extract entities. */
  async pullGoogleDoc(documentId: string): Promise<PulledGoogleDoc> {
    const doc = await this.requestJson<{
      documentId?: string;
      title?: string;
      lists?: Record<string, GoogleDocListDef>;
      body?: {
        content?: GoogleDocStructuralElement[];
      };
    }>(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}`, "GET");

    const textParts = extractGoogleDocStructuralBlocks(doc.body?.content, doc.lists);
    const markdown = textParts.join("\n\n");
    return {
      documentId: doc.documentId ?? documentId,
      title: doc.title ?? "Google Doc",
      markdown,
      extracted: extractProtocolEntities(markdown),
    };
  }

  /** Create a new Google Sheet populated with plasmid inventory, oligo orders, or colony triage rows. */
  async createGoogleSheet(
    title: string,
    sheetName: string,
    rows: string[][],
    options: { valueInputOption?: "RAW" | "USER_ENTERED" } = {},
  ): Promise<GoogleSheetSyncResult> {
    const valueInputOption = options.valueInputOption ?? "RAW";
    const created = await this.requestJson<{
      spreadsheetId: string;
      spreadsheetUrl?: string;
    }>(
      "https://sheets.googleapis.com/v4/spreadsheets",
      "POST",
      JSON.stringify({
        properties: { title },
        sheets: [
          {
            properties: {
              title: sheetName,
              gridProperties: { frozenRowCount: 1 },
            },
          },
        ],
      }),
    );

    const spreadsheetUrl =
      created.spreadsheetUrl ??
      `https://docs.google.com/spreadsheets/d/${created.spreadsheetId}/edit`;

    if (rows.length > 0) {
      const safeRows =
        valueInputOption === "USER_ENTERED"
          ? rows.map((r) => r.map((cell) => sanitizeFormulaTriggerCell(String(cell ?? ""))))
          : rows;
      const range = encodeURIComponent(`${quoteSheetName(sheetName)}!A1`);
      try {
        await this.requestJson(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(created.spreadsheetId)}/values/${range}?valueInputOption=${valueInputOption}`,
          "PUT",
          JSON.stringify({ values: safeRows }),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Google Sheet partially created (spreadsheetId=${created.spreadsheetId}, url=${spreadsheetUrl}) while writing rows: ${msg}`,
        );
      }
    }

    return {
      spreadsheetId: created.spreadsheetId,
      spreadsheetUrl,
      updatedRows: rows.length,
    };
  }

  /** Append rows to an existing lab Google Sheet (skips empty payloads and defends against formula injection). */
  async appendGoogleSheetRows(
    spreadsheetId: string,
    range: string,
    rows: string[][],
    options: { valueInputOption?: "RAW" | "USER_ENTERED" } = {},
  ): Promise<GoogleSheetSyncResult> {
    const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
    if (rows.length === 0) {
      return {
        spreadsheetId,
        spreadsheetUrl,
        updatedRows: 0,
      };
    }

    const valueInputOption = options.valueInputOption ?? "RAW";
    const safeRows =
      valueInputOption === "USER_ENTERED"
        ? rows.map((r) => r.map((cell) => sanitizeFormulaTriggerCell(String(cell ?? ""))))
        : rows;
    const normalizedRange = normalizeSheetRange(range);

    await this.requestJson(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(normalizedRange)}:append?valueInputOption=${valueInputOption}&insertDataOption=INSERT_ROWS`,
      "POST",
      JSON.stringify({ values: safeRows }),
    );
    return {
      spreadsheetId,
      spreadsheetUrl,
      updatedRows: rows.length,
    };
  }

  /** Two-way read from an existing lab Google Sheet (with automatic chunked row pagination for unbounded/large sheets). */
  async readGoogleSheetRows(spreadsheetId: string, range = "A1:Z200"): Promise<string[][]> {
    const parsed = parseBoundedRowRange(range);
    const chunkSize = 1000;
    const needsPagination =
      parsed !== null &&
      (parsed.endRow === undefined || parsed.endRow - (parsed.startRow ?? 1) + 1 > chunkSize);

    if (!needsPagination || !parsed) {
      const normalized = normalizeSheetRange(range);
      const data = await this.requestJson<{ values?: string[][] }>(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(normalized)}`,
        "GET",
      );
      return data.values ?? [];
    }

    const allRows: string[][] = [];
    let currentStart = parsed.startRow ?? 1;
    const maxEnd = parsed.endRow ?? Number.POSITIVE_INFINITY;

    for (let page = 0; page < 50 && currentStart <= maxEnd; page++) {
      const currentEnd = Number.isFinite(maxEnd)
        ? Math.min(maxEnd, currentStart + chunkSize - 1)
        : currentStart + chunkSize - 1;
      const chunkRange = `${parsed.sheetPrefix}${parsed.startCol}${currentStart}:${parsed.endCol}${currentEnd}`;
      const data = await this.requestJson<{ values?: string[][] }>(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(chunkRange)}`,
        "GET",
      );
      const chunk = data.values ?? [];
      allRows.push(...chunk);
      if (chunk.length < chunkSize) {
        break;
      }
      currentStart = currentEnd + 1;
    }

    return allRows;
  }

  /** Create a Google Slides lab-meeting deck for a construct or cloning kit. */
  async createGoogleSlidesDeck(
    title: string,
    construct: Construct,
  ): Promise<GoogleSlideDeckResult> {
    const pres = await this.requestJson<{ presentationId: string }>(
      "https://slides.googleapis.com/v1/presentations",
      "POST",
      JSON.stringify({ title }),
    );
    const deckUrl = `https://docs.google.com/presentation/d/${pres.presentationId}/edit`;
    const gc = construct.moleculeType === "protein" ? 0 : gcContent(construct.sequence);
    const summaryText = [
      `${construct.name} (${construct.sequence.length.toLocaleString()} bp ${construct.topology}, GC ${gc.toFixed(1)}%)`,
      `Features (${construct.features.length}): ${construct.features
        .slice(0, 8)
        .map((f) => f.name)
        .join(", ")}`,
      `Primers: ${construct.primers.length}`,
      `Open in pStash: pstash://open?id=${construct.id}`,
    ].join("\n");

    const slideId = "pstash_summary_slide";
    const textBoxId = "pstash_summary_box";
    try {
      await this.requestJson(
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(pres.presentationId)}:batchUpdate`,
        "POST",
        JSON.stringify({
          requests: [
            { createSlide: { objectId: slideId, insertionIndex: 1 } },
            {
              createShape: {
                objectId: textBoxId,
                shapeType: "TEXT_BOX",
                elementProperties: {
                  pageObjectId: slideId,
                  size: {
                    width: { magnitude: 600, unit: "PT" },
                    height: { magnitude: 300, unit: "PT" },
                  },
                  transform: {
                    scaleX: 1,
                    scaleY: 1,
                    translateX: 60,
                    translateY: 60,
                    unit: "PT",
                  },
                },
              },
            },
            {
              insertText: {
                objectId: textBoxId,
                text: summaryText,
              },
            },
          ],
        }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Google Slides deck partially created (presentationId=${pres.presentationId}, url=${deckUrl}) while adding summary slide: ${msg}`,
      );
    }

    return {
      presentationId: pres.presentationId,
      title,
      url: deckUrl,
    };
  }
}
