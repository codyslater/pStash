/**
 * Google Workspace Integration for Wet Labs:
 * - Google Drive (My Drive + Shared Drives via REST API v3, plus local Drive-for-Desktop sync helpers)
 * - Google Sheets (Plasmid Inventory, Oligo Orders, Colony Triage -> create/append/read via Sheets API v4 + instant TSV)
 * - Google Docs (Protocols, ELN Reports, Cloning Kits -> rich HTML-to-Google-Doc conversion + two-way Docs pull)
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
import { bytesToBase64 } from "../parsers/utils";
import type { HttpTransport } from "./notion";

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

function defaultFetchTransport(): HttpTransport {
  return async (req) => {
    const res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
    });
    const text = await res.text();
    return { status: res.status, ok: res.ok, text };
  };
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
 * Convert 2D rows to tab-separated values (pastes cleanly into Google Sheets cell A1).
 */
export function rowsToGoogleSheetsTsv(rows: ReadonlyArray<ReadonlyArray<string>>): string {
  return rows
    .map((r) => r.map((cell) => String(cell ?? "").replace(/[\t\r\n]+/g, " ")).join("\t"))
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
      for (const f of c.features.slice(0, 60)) {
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

function buildMultipartBody(
  metadata: Record<string, unknown>,
  contentMimeType: string,
  contentPayload: string,
  isBase64 = false,
): { boundary: string; body: string } {
  const boundary = `pstash_boundary_${Date.now().toString(36)}`;
  const lines = [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${contentMimeType}`,
    ...(isBase64 ? ["Content-Transfer-Encoding: base64"] : []),
    "",
    contentPayload,
    `--${boundary}--`,
  ];
  return { boundary, body: lines.join("\r\n") };
}

/**
 * Unified Google Workspace API Client (Drive v3 + Sheets v4 + Docs v1 + Slides v1).
 */
export class GoogleWorkspaceClient {
  private readonly accessToken: string;
  private readonly transport: HttpTransport;

  constructor(accessToken: string, transport?: HttpTransport) {
    this.accessToken = accessToken.trim();
    this.transport = transport ?? defaultFetchTransport();
  }

  private authHeaders(contentType?: string): Record<string, string> {
    return {
      Authorization: `Bearer ${this.accessToken}`,
      ...(contentType ? { "Content-Type": contentType } : {}),
    };
  }

  private async requestJson<T>(
    url: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    body?: string,
    contentType = "application/json",
  ): Promise<T> {
    const res = await this.transport({
      url,
      method,
      headers: this.authHeaders(body !== undefined ? contentType : undefined),
      body,
    });
    if (!res.ok) {
      throw new Error(`Google API ${res.status}: ${res.text.slice(0, 300)}`);
    }
    return JSON.parse(res.text) as T;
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

  /** List folders & bio sequence files in My Drive or Shared Drives. */
  async listDriveFiles(options: { folderId?: string; query?: string; pageSize?: number } = {}): Promise<GoogleDriveFileItem[]> {
    const clauses = ["trashed = false"];
    if (options.folderId) {
      clauses.push(`'${options.folderId.replace(/'/g, "")}' in parents`);
    }
    if (options.query) {
      clauses.push(`name contains '${options.query.replace(/'/g, "\\'")}'`);
    }
    const q = encodeURIComponent(clauses.join(" and "));
    const pageSize = options.pageSize ?? 25;
    const url =
      `https://www.googleapis.com/drive/v3/files?q=${q}` +
      `&pageSize=${pageSize}&supportsAllDrives=true&includeItemsFromAllDrives=true` +
      `&fields=files(id,name,mimeType,size,modifiedTime,webViewLink)&orderBy=modifiedTime desc`;
    const data = await this.requestJson<{ files?: GoogleDriveFileItem[] }>(url, "GET");
    return data.files ?? [];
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
    const safeName = construct.name.replace(/[^\w.-]+/g, "_");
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

  /** Download raw file content from Google Drive by file ID. */
  async downloadDriveFileText(fileId: string): Promise<string> {
    const res = await this.transport({
      url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      method: "GET",
      headers: this.authHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Google Drive download failed (${res.status}): ${res.text.slice(0, 200)}`);
    }
    return res.text;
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

  /** Pull an existing Google Doc back into pStash Markdown + auto-extract DNA/primers/Addgene IDs. */
  async pullGoogleDoc(documentId: string): Promise<PulledGoogleDoc> {
    const doc = await this.requestJson<{
      documentId?: string;
      title?: string;
      body?: {
        content?: Array<{
          paragraph?: { elements?: Array<{ textRun?: { content?: string } }> };
        }>;
      };
    }>(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}`, "GET");

    const textParts: string[] = [];
    for (const elem of doc.body?.content ?? []) {
      const runs = elem.paragraph?.elements ?? [];
      const line = runs.map((r) => r.textRun?.content ?? "").join("").trim();
      if (line) textParts.push(line);
    }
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
  ): Promise<GoogleSheetSyncResult> {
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

    const range = encodeURIComponent(`${sheetName}!A1`);
    await this.requestJson(
      `https://sheets.googleapis.com/v4/spreadsheets/${created.spreadsheetId}/values/${range}?valueInputOption=USER_ENTERED`,
      "PUT",
      JSON.stringify({ values: rows }),
    );

    return {
      spreadsheetId: created.spreadsheetId,
      spreadsheetUrl:
        created.spreadsheetUrl ??
        `https://docs.google.com/spreadsheets/d/${created.spreadsheetId}/edit`,
      updatedRows: rows.length,
    };
  }

  /** Append rows to an existing lab Google Sheet (e.g., master Plasmid Registry or Oligo Order sheet). */
  async appendGoogleSheetRows(
    spreadsheetId: string,
    range: string,
    rows: string[][],
  ): Promise<GoogleSheetSyncResult> {
    await this.requestJson(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      "POST",
      JSON.stringify({ values: rows }),
    );
    return {
      spreadsheetId,
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
      updatedRows: rows.length,
    };
  }

  /** Two-way read from an existing lab Google Sheet (e.g., import lab Oligo Library from Sheets). */
  async readGoogleSheetRows(spreadsheetId: string, range = "A1:Z200"): Promise<string[][]> {
    const data = await this.requestJson<{ values?: string[][] }>(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
      "GET",
    );
    return data.values ?? [];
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
    await this.requestJson(
      `https://slides.googleapis.com/v1/presentations/${pres.presentationId}:batchUpdate`,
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

    return {
      presentationId: pres.presentationId,
      title,
      url: `https://docs.google.com/presentation/d/${pres.presentationId}/edit`,
    };
  }
}
