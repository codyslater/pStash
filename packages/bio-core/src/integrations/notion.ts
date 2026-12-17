/**
 * Notion Lab Notebook & Plasmid Registry Integration (`@pstash/bio-core`).
 *
 * Supports two modes:
 * 1. Live Notion REST API (`2022-06-28`) via pluggable `HttpTransport`
 *    (native Node fetch in MCP/CLI, Tauri Rust proxy in Desktop, mocked in tests):
 *    - Test token & workspace connection
 *    - Search shared Notion Pages & Databases (paginated, dynamic title property discovery)
 *    - Push Constructs (to Database or Page), ELN Lab Notes, Cloning Proposals, and Colony Triage Reports
 *      with automatic >100-block & >1,000-nested-block pagination chunking and >99-row table splitting
 *    - Pull Notion Lab Notebook pages back into pStash Markdown + auto-extract DNA/primers/Addgene IDs
 * 2. Zero-Auth Instant Mode:
 *    - Export crisp Notion-flavored Markdown (callouts, tables, checklists, code blocks) ready to paste
 */

import type {
  Construct,
  VerificationReport,
} from "../types/index";
import type { BioProposal } from "../ai/bio-compiler";
import type { WetLabTriageReport } from "../ai/wetlab-triage";
import { extractProtocolEntities, type ExtractedProtocolEntities } from "../ai/wetlab-triage";
import { buildPStashDeepLink, encodeEmbedConstructPayload } from "../export/deep-link";
import { bytesToBase64, concatBytes, createBaseConstruct, encodeUtf8, makeSlugId } from "../parsers/utils";
import { gcContent } from "../sequence/iupac";
import {
  createDefaultFetchTransport,
  executeHttpWithRetry,
  formatHttpApiError,
  parseJsonResponse,
} from "./http-helpers";

export interface ElnNoteInput {
  id?: string;
  title: string;
  content: string;
}

export const NOTION_API_BASE = "https://api.notion.com/v1";
export const NOTION_API_VERSION = "2022-06-28";

const NOTION_RICH_TEXT_SEGMENT_MAX = 1990;
const NOTION_RICH_TEXT_SEGMENTS_PER_BLOCK = 50; // <= 99,500 chars/block to stay well under Notion's 100-segment & 500KB limits
const NOTION_MAX_TABLE_DATA_ROWS = 99; // 1 header row + 99 data rows = 100 table_row children max
const NOTION_MAX_TOP_LEVEL_BLOCKS = 95; // Notion limit: 100
const NOTION_MAX_TOTAL_NESTED_BLOCKS = 900; // Notion limit: 1,000
const NOTION_MAX_CHUNK_APPROX_BYTES = 350_000;

export interface HttpTransportRequest {
  url: string;
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  headers: Record<string, string>;
  body?: string;
  bodyBase64?: string;
}

export interface NotionFileUploadResult {
  id: string;
  status: string;
}

export type NotionSyncDirection = "push" | "pull" | "both";
export type NotionSyncConflictPolicy = "local_wins" | "notion_wins" | "skip";

export type NotionDbSyncAction = "create" | "update" | "pull" | "conflict" | "unchanged";

export interface NotionDbSyncItem {
  action: NotionDbSyncAction;
  constructId: string;
  name: string;
  notionPageId?: string;
  notionPageUrl?: string;
  uploadedMapFileId?: string;
  deepLink?: string;
  reason?: string;
}

export interface SyncConstructsWithNotionDatabaseOptions {
  databaseId: string;
  constructs: ReadonlyArray<Construct>;
  verificationById?: Record<string, VerificationReport>;
  direction?: NotionSyncDirection;
  dryRun?: boolean;
  createMissingColumns?: boolean;
  conflictPolicy?: NotionSyncConflictPolicy;
  renderMapPng?: (construct: Construct) => Promise<Uint8Array | null | undefined>;
  embedViewerBaseUrl?: string;
  buildDeepLink?: (construct: Construct) => string;
}

export interface NotionDatabaseSyncResult {
  dryRun: boolean;
  databaseId: string;
  databaseTitle?: string;
  titlePropertyName: string;
  created: number;
  updated: number;
  pulled: number;
  conflicts: number;
  ensuredColumns: string[];
  items: NotionDbSyncItem[];
  pulledConstructs: Construct[];
}

export interface HttpTransportResponse {
  status: number;
  ok: boolean;
  text: string;
  headers?: Record<string, string>;
  bytesBase64?: string;
}

export type HttpTransport = (req: HttpTransportRequest) => Promise<HttpTransportResponse>;

export interface NotionTargetSummary {
  id: string;
  object: "page" | "database";
  title: string;
  url: string;
  lastEditedTime?: string;
  titlePropertyName?: string;
}

export interface NotionPagePushResult {
  id: string;
  url: string;
  title: string;
  blockCount: number;
}

export interface NotionPulledPage {
  id: string;
  title: string;
  url: string;
  markdown: string;
  extracted: ExtractedProtocolEntities;
}

export type NotionBlock = Record<string, unknown>;

export interface NotionPagePayload {
  parent: { page_id: string } | { database_id: string };
  title: string;
  iconEmoji?: string;
  properties: Record<string, unknown>;
  children: NotionBlock[];
}

export interface NotionClientOptions {
  maxRetries?: number;
  baseDelayMs?: number;
}

interface RichTextAnnotations {
  bold?: boolean;
  code?: boolean;
  italic?: boolean;
}

interface RichTextSegment {
  type: "text";
  text: { content: string; link?: { url: string } };
  annotations?: RichTextAnnotations;
}

/**
 * Compute an end index <= `start + maxLen` that never splits inside a UTF-16 surrogate pair.
 */
function safeCodePointEnd(str: string, start: number, maxLen: number): number {
  let end = Math.min(str.length, start + maxLen);
  if (end < str.length && end > start) {
    const prev = str.charCodeAt(end - 1);
    const next = str.charCodeAt(end);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      end -= 1;
    }
    if (end === start) {
      end = Math.min(str.length, start + 2);
    }
  }
  return end;
}

function richTextSegments(
  content: string,
  annotations?: RichTextAnnotations,
  maxSegments = NOTION_RICH_TEXT_SEGMENTS_PER_BLOCK,
  linkUrl?: string,
): RichTextSegment[] {
  const linkObj = linkUrl ? { link: { url: linkUrl } } : {};
  if (!content) {
    return [
      {
        type: "text",
        text: { content: "", ...linkObj },
        ...(annotations ? { annotations } : {}),
      },
    ];
  }
  const segments: RichTextSegment[] = [];
  let offset = 0;
  while (offset < content.length && segments.length < maxSegments) {
    const nextEnd = safeCodePointEnd(content, offset, NOTION_RICH_TEXT_SEGMENT_MAX);
    segments.push({
      type: "text",
      text: { content: content.slice(offset, nextEnd), ...linkObj },
      ...(annotations ? { annotations } : {}),
    });
    offset = nextEnd;
  }
  return segments;
}

function splitContentForBlocks(
  content: string,
  preferNewlineSplit = false,
  maxCharsPerBlock = NOTION_RICH_TEXT_SEGMENT_MAX * NOTION_RICH_TEXT_SEGMENTS_PER_BLOCK,
): string[] {
  if (content.length <= maxCharsPerBlock) {
    return [content];
  }
  const chunks: string[] = [];
  let offset = 0;
  while (offset < content.length) {
    let end = safeCodePointEnd(content, offset, maxCharsPerBlock);
    if (preferNewlineSplit && end < content.length) {
      const minSplit = offset + Math.floor(maxCharsPerBlock * 0.5);
      const lastNl = content.lastIndexOf("\n", end - 1);
      if (lastNl >= minSplit) {
        end = lastNl + 1;
      }
    }
    const piece = content.slice(offset, end);
    if (piece.length > 0) {
      chunks.push(preferNewlineSplit ? piece.replace(/\n$/, "") : piece);
    }
    offset = end;
  }
  return chunks.length > 0 ? chunks : [""];
}

function headingBlock(level: 1 | 2 | 3, text: string): NotionBlock {
  const key = `heading_${level}`;
  return {
    object: "block",
    type: key,
    [key]: { rich_text: richTextSegments(text, undefined, 20) },
  };
}

function paragraphBlocks(text: string): NotionBlock[] {
  return splitContentForBlocks(text, false).map((chunk) => ({
    object: "block",
    type: "paragraph",
    paragraph: { rich_text: richTextSegments(chunk) },
  }));
}

function bulletBlocks(text: string): NotionBlock[] {
  return splitContentForBlocks(text, false).map((chunk) => ({
    object: "block",
    type: "bulleted_list_item",
    bulleted_list_item: { rich_text: richTextSegments(chunk) },
  }));
}

function numberedListBlocks(text: string): NotionBlock[] {
  return splitContentForBlocks(text, false).map((chunk) => ({
    object: "block",
    type: "numbered_list_item",
    numbered_list_item: { rich_text: richTextSegments(chunk) },
  }));
}

function todoBlocks(text: string, checked = false): NotionBlock[] {
  const chunks = splitContentForBlocks(text, false);
  return chunks.map((chunk, idx) => ({
    object: "block",
    type: "to_do",
    to_do: { rich_text: richTextSegments(chunk), checked: idx === 0 ? checked : false },
  }));
}

function calloutBlocks(text: string, emoji = "🧬"): NotionBlock[] {
  return splitContentForBlocks(text, false).map((chunk) => ({
    object: "block",
    type: "callout",
    callout: {
      rich_text: richTextSegments(chunk),
      icon: { type: "emoji", emoji },
    },
  }));
}

function deepLinkCalloutBlock(params: {
  summaryText: string;
  emoji?: string;
  deepLink: string;
  embedViewerUrl?: string;
}): NotionBlock {
  const segments: RichTextSegment[] = [
    ...richTextSegments(params.summaryText, undefined, 25),
    ...richTextSegments(" · ", undefined, 1),
    ...richTextSegments(params.deepLink, { code: true }, 5, params.deepLink),
  ];
  if (params.embedViewerUrl) {
    segments.push(
      ...richTextSegments(" · ", undefined, 1),
      ...richTextSegments("Interactive Map", { bold: true }, 5, params.embedViewerUrl),
    );
  }
  return {
    object: "block",
    type: "callout",
    callout: {
      rich_text: segments.slice(0, NOTION_RICH_TEXT_SEGMENTS_PER_BLOCK),
      icon: { type: "emoji", emoji: params.emoji ?? "🧬" },
    },
  };
}

function notionImageBlock(fileUploadId: string, caption?: string): NotionBlock {
  return {
    object: "block",
    type: "image",
    image: {
      type: "file_upload",
      file_upload: { id: fileUploadId },
      ...(caption ? { caption: richTextSegments(caption, undefined, 10) } : {}),
    },
  };
}

function extractConstructLineage(construct: Construct): string[] {
  const seen = new Set<string>();
  const parents: string[] = [];
  for (const node of construct.history ?? []) {
    for (const name of node.parentNames ?? []) {
      const trimmed = name.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        parents.push(trimmed);
      }
    }
  }
  return parents;
}

function extractConstructMarkers(construct: Construct): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const pushMarker = (raw: string) => {
    const clean = raw.trim().replace(/,/g, ";").slice(0, 100);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  };
  for (const r of construct.metadata.inventory?.resistance ?? []) {
    pushMarker(r);
  }
  for (const f of construct.features) {
    if (f.type === "resistance" || f.type === "reporter") {
      pushMarker(f.name);
    }
  }
  return out;
}

function resolveVerificationStatusBadge(
  construct: Construct,
  verification?: VerificationReport | null,
): { badge: string; selectLabel: "Verified" | "Discrepancies" | "Unverified" } {
  if (verification) {
    return verification.passed
      ? {
          badge: `✅ Verified (${verification.coveragePercent.toFixed(1)}% cov)`,
          selectLabel: "Verified",
        }
      : {
          badge: `⚠️ Discrepancies (${verification.variants.length})`,
          selectLabel: "Discrepancies",
        };
  }
  const invStatus = construct.metadata.inventory?.sequenceVerified;
  if (invStatus === "verified") {
    return { badge: "✅ Verified", selectLabel: "Verified" };
  }
  if (invStatus === "mismatches") {
    return { badge: "⚠️ Discrepancies", selectLabel: "Discrepancies" };
  }
  return { badge: "Unverified", selectLabel: "Unverified" };
}

function generateMultipartBoundary(): string {
  const buf = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < buf.length; i++) {
      buf[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
  return `pstash_notion_${hex}`;
}

/**
 * Assemble an RFC 7578 `multipart/form-data` binary payload into a `Uint8Array` + base64
 * without corrupting binary bytes (PNG images, SnapGene `.dna`, `.ab1` chromatograms).
 */
export function buildMultipartFormDataBinary(params: {
  fieldName: string;
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}): { boundary: string; contentType: string; bodyBytes: Uint8Array; bodyBase64: string } {
  const boundary = generateMultipartBoundary();
  const safeField = params.fieldName.replace(/[\r\n"\\\x00-\x1f]/g, "_").trim() || "file";
  const safeFilename = params.filename.replace(/[\r\n"\\\x00-\x1f]/g, "_").trim() || "upload.bin";
  const safeMimeType =
    params.mimeType.replace(/[\r\n\x00-\x1f]/g, "").trim() || "application/octet-stream";

  const headerPart = encodeUtf8(
    `--${boundary}\r\nContent-Disposition: form-data; name="${safeField}"; filename="${safeFilename}"\r\nContent-Type: ${safeMimeType}\r\n\r\n`,
  );
  const footerPart = encodeUtf8(`\r\n--${boundary}--\r\n`);
  const bodyBytes = concatBytes([headerPart, params.bytes, footerPart]);
  return {
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
    bodyBytes,
    bodyBase64: bytesToBase64(bodyBytes),
  };
}

const NOTION_CODE_LANGUAGES = new Set([
  "abap",
  "arduino",
  "bash",
  "basic",
  "c",
  "clojure",
  "coffeescript",
  "c++",
  "c#",
  "css",
  "dart",
  "diff",
  "docker",
  "elixir",
  "elm",
  "erlang",
  "flow",
  "fortran",
  "f#",
  "gherkin",
  "glsl",
  "go",
  "graphql",
  "groovy",
  "haskell",
  "html",
  "java",
  "javascript",
  "json",
  "julia",
  "kotlin",
  "latex",
  "less",
  "lisp",
  "livescript",
  "lua",
  "makefile",
  "markdown",
  "markup",
  "matlab",
  "mermaid",
  "nix",
  "objective-c",
  "ocaml",
  "pascal",
  "perl",
  "php",
  "plain text",
  "powershell",
  "prolog",
  "protobuf",
  "python",
  "r",
  "reason",
  "ruby",
  "rust",
  "sass",
  "scala",
  "scheme",
  "scss",
  "shell",
  "sql",
  "swift",
  "typescript",
  "vb.net",
  "verilog",
  "vhdl",
  "visual basic",
  "webassembly",
  "xml",
  "yaml",
  "java/c/c++/c#",
]);

const CODE_LANGUAGE_ALIASES: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  py: "python",
  sh: "shell",
  zsh: "shell",
  yml: "yaml",
  md: "markdown",
  cpp: "c++",
  cxx: "c++",
  cs: "c#",
  csharp: "c#",
  rb: "ruby",
  rs: "rust",
  tex: "latex",
  dockerfile: "docker",
  dna: "plain text",
  rna: "plain text",
  protein: "plain text",
  genbank: "plain text",
  gb: "plain text",
  gbk: "plain text",
  ape: "plain text",
  fasta: "plain text",
  fa: "plain text",
  fastq: "plain text",
  fq: "plain text",
  embl: "plain text",
  gff: "plain text",
  gff3: "plain text",
  seq: "plain text",
  sequence: "plain text",
  text: "plain text",
  txt: "plain text",
  tsv: "plain text",
  csv: "plain text",
  "": "plain text",
};

export function normalizeNotionCodeLanguage(rawLanguage?: string): string {
  const normalized = (rawLanguage ?? "").trim().toLowerCase();
  if (normalized in CODE_LANGUAGE_ALIASES) {
    return CODE_LANGUAGE_ALIASES[normalized];
  }
  if (NOTION_CODE_LANGUAGES.has(normalized)) {
    return normalized;
  }
  return "plain text";
}

function codeBlocks(code: string, language = "plain text"): NotionBlock[] {
  const safeLang = normalizeNotionCodeLanguage(language);
  return splitContentForBlocks(code, true).map((chunk) => ({
    object: "block",
    type: "code",
    code: {
      rich_text: richTextSegments(chunk),
      language: safeLang,
    },
  }));
}

function dividerBlock(): NotionBlock {
  return { object: "block", type: "divider", divider: {} };
}

function singleTableBlock(headers: string[], rows: string[][], width: number): NotionBlock {
  const allRows = [headers, ...rows].map((cells) => ({
    object: "block",
    type: "table_row",
    table_row: {
      cells: Array.from({ length: width }, (_, i) => richTextSegments(cells[i] ?? "", undefined, 10)),
    },
  }));
  return {
    object: "block",
    type: "table",
    table: {
      table_width: width,
      has_column_header: true,
      has_row_header: false,
      children: allRows,
    },
  };
}

function tableBlocks(
  headers: string[],
  rows: string[][],
  continuationTitle?: string,
): NotionBlock[] {
  const width = Math.max(1, headers.length);
  if (rows.length === 0) {
    return [singleTableBlock(headers, [], width)];
  }
  const blocks: NotionBlock[] = [];
  const totalParts = Math.ceil(rows.length / NOTION_MAX_TABLE_DATA_ROWS);
  for (let part = 0; part < totalParts; part++) {
    const start = part * NOTION_MAX_TABLE_DATA_ROWS;
    const slice = rows.slice(start, start + NOTION_MAX_TABLE_DATA_ROWS);
    if (part > 0) {
      const subTitle = continuationTitle
        ? `${continuationTitle} (part ${part + 1})`
        : `Table (part ${part + 1})`;
      blocks.push(headingBlock(3, subTitle));
    }
    blocks.push(singleTableBlock(headers, slice, width));
  }
  return blocks;
}

/**
 * Convert standard Markdown (ELN notes, bench protocols, colony reports) into Notion API blocks.
 */
export function markdownToNotionBlocks(markdown: string): NotionBlock[] {
  const blocks: NotionBlock[] = [];
  const lines = markdown.split(/\r?\n/);
  let inCode = false;
  let codeLang = "plain text";
  let codeLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      if (!inCode) {
        inCode = true;
        codeLang = line.trim().slice(3).trim() || "plain text";
        codeLines = [];
      } else {
        inCode = false;
        blocks.push(...codeBlocks(codeLines.join("\n"), codeLang));
        codeLines = [];
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) continue;

    // Markdown table detection
    if (trimmed.startsWith("|") && i + 1 < lines.length && /^\|[\s:-]+\|/.test(lines[i + 1].trim())) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = parseRow(trimmed);
      const dataRows: string[][] = [];
      i += 2; // skip separator
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        dataRows.push(parseRow(lines[i]));
        i++;
      }
      i--; // step back for outer loop increment
      if (headers.length > 0) {
        blocks.push(...tableBlocks(headers, dataRows));
      }
      continue;
    }

    if (trimmed === "---" || trimmed === "***") {
      blocks.push(dividerBlock());
    } else if (trimmed.startsWith("### ")) {
      blocks.push(headingBlock(3, trimmed.slice(4)));
    } else if (trimmed.startsWith("## ")) {
      blocks.push(headingBlock(2, trimmed.slice(3)));
    } else if (trimmed.startsWith("# ")) {
      blocks.push(headingBlock(1, trimmed.slice(2)));
    } else if (/^-\s+\[([ xX])\]\s+/.test(trimmed)) {
      const checked = /^-\s+\[[xX]\]/.test(trimmed);
      blocks.push(...todoBlocks(trimmed.replace(/^-\s+\[[ xX]\]\s+/, ""), checked));
    } else if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      blocks.push(...bulletBlocks(trimmed.slice(2)));
    } else if (/^\d+\.\s+/.test(trimmed)) {
      blocks.push(...numberedListBlocks(trimmed.replace(/^\d+\.\s+/, "")));
    } else if (trimmed.startsWith("> ")) {
      blocks.push(...calloutBlocks(trimmed.slice(2), "💡"));
    } else {
      blocks.push(...paragraphBlocks(trimmed));
    }
  }

  // Close unclosed code fence cleanly at EOF
  if (inCode) {
    blocks.push(...codeBlocks(codeLines.join("\n"), codeLang));
  }

  return blocks;
}

export interface ConstructNotionPayloadOptions {
  verification?: VerificationReport | null;
  titlePropertyName?: string;
  uploadedMapFileId?: string;
  deepLink?: string;
  embedViewerUrl?: string;
  extraProperties?: Record<string, unknown>;
}

export interface CloningPlanNotionPayloadOptions {
  titlePropertyName?: string;
  uploadedMapFileId?: string;
  deepLink?: string;
  embedViewerUrl?: string;
}

export interface ElnNotionPayloadOptions {
  titlePropertyName?: string;
  uploadedMapFileId?: string;
  deepLink?: string;
  embedViewerUrl?: string;
  verificationBadge?: string;
  parentNames?: string[];
}

/**
 * Build a Notion Page or Database row payload for a pStash Plasmid / Construct.
 */
export function buildConstructNotionPayload(
  construct: Construct,
  parent: { page_id: string } | { database_id: string },
  options: ConstructNotionPayloadOptions = {},
): NotionPagePayload {
  const gc = construct.moleculeType === "protein" ? 0 : gcContent(construct.sequence);
  const titleProp = options.titlePropertyName ?? ("database_id" in parent ? "Name" : "title");
  const { badge: verBadge } = resolveVerificationStatusBadge(construct, options.verification);
  const lineage = extractConstructLineage(construct);
  const deepLink =
    options.deepLink ??
    buildPStashDeepLink({
      construct: construct.name || construct.id,
      view: "split",
    });

  const summaryParts = [
    `${construct.name}`,
    `${construct.sequence.length.toLocaleString()} bp ${construct.topology}`,
    `GC ${gc.toFixed(1)}%`,
    `${construct.features.length} features`,
    verBadge,
  ];
  if (lineage.length > 0) {
    summaryParts.push(`Lineage: ${lineage.join(" → ")}`);
  }

  const blocks: NotionBlock[] = [
    deepLinkCalloutBlock({
      summaryText: summaryParts.join(" · "),
      emoji: "🧬",
      deepLink,
      embedViewerUrl: options.embedViewerUrl,
    }),
  ];

  if (options.uploadedMapFileId) {
    blocks.push(
      notionImageBlock(
        options.uploadedMapFileId,
        `${construct.name} (${construct.sequence.length.toLocaleString()} bp ${construct.topology}) plasmid map`,
      ),
    );
  }

  blocks.push(
    headingBlock(2, "Construct Metadata"),
    ...tableBlocks(
      ["Property", "Value"],
      [
        ["Construct ID", construct.id],
        ["Length", `${construct.sequence.length.toLocaleString()} bp`],
        ["Topology", construct.topology],
        ["Molecule Type", construct.moleculeType],
        ["GC Content", `${gc.toFixed(1)}%`],
        ["Sequencing Status", verBadge],
        ...(lineage.length > 0 ? [["Parent Lineage", lineage.join(" → ")]] : []),
        ["pStash Deep Link", deepLink],
      ],
      "Construct Metadata",
    ),
  );

  if (construct.features.length > 0) {
    blocks.push(headingBlock(2, `Annotated Features (${construct.features.length})`));
    blocks.push(
      ...tableBlocks(
        ["Feature", "Type", "Strand", "Range (bp)", "Length"],
        construct.features.map((f) => {
          const s = f.segments[0]?.start ?? 0;
          const e = f.segments[f.segments.length - 1]?.end ?? s;
          return [
            f.name,
            f.type,
            f.strand === 1 ? "+" : "-",
            `${s + 1}–${e}`,
            `${Math.max(0, e - s)} bp`,
          ];
        }),
        "Annotated Features",
      ),
    );
  }

  if (construct.primers.length > 0) {
    blocks.push(headingBlock(2, `Bound Primers (${construct.primers.length})`));
    blocks.push(
      ...tableBlocks(
        ["Name", "Sequence (5'→3')", "Length", "Tm"],
        construct.primers.map((p) => [
          p.name,
          p.sequence,
          `${p.sequence.length} nt`,
          p.tm ? `${p.tm.toFixed(1)} °C` : "—",
        ]),
        "Bound Primers",
      ),
    );
  }

  if (construct.description) {
    blocks.push(headingBlock(2, "Notes"));
    blocks.push(...markdownToNotionBlocks(construct.description));
  }

  const properties: Record<string, unknown> = {
    ...(options.extraProperties ?? {}),
    [titleProp]: { title: richTextSegments(construct.name, undefined, 10) },
  };

  return {
    parent,
    title: construct.name,
    iconEmoji: "🧬",
    properties,
    children: blocks,
  };
}

/**
 * Build a Notion Lab Notebook page payload for a Bio-Proposal / Cloning Plan Kit.
 */
export function buildCloningPlanNotionPayload(
  proposal: BioProposal,
  parent: { page_id: string } | { database_id: string },
  titlePropertyOrOptions?: string | CloningPlanNotionPayloadOptions,
): NotionPagePayload {
  const options: CloningPlanNotionPayloadOptions =
    typeof titlePropertyOrOptions === "string"
      ? { titlePropertyName: titlePropertyOrOptions }
      : titlePropertyOrOptions ?? {};
  const titleProp =
    options.titlePropertyName ?? ("database_id" in parent ? "Name" : "title");
  const lineage = extractConstructLineage(proposal.afterConstruct);
  const deepLink =
    options.deepLink ??
    buildPStashDeepLink({
      construct: proposal.afterConstruct.name || proposal.afterConstruct.id,
      view: "split",
    });

  const summaryParts = [
    proposal.title,
    `Bio-Compiler: ${proposal.verification.verdict.toUpperCase()} (${proposal.verification.summaryBadges.join(" · ")})`,
  ];
  if (lineage.length > 0) {
    summaryParts.push(`Lineage: ${lineage.join(" → ")}`);
  }

  const blocks: NotionBlock[] = [
    deepLinkCalloutBlock({
      summaryText: summaryParts.join(" · "),
      emoji: proposal.verification.verdict === "verified" ? "✅" : "⚠️",
      deepLink,
      embedViewerUrl: options.embedViewerUrl,
    }),
  ];

  if (options.uploadedMapFileId) {
    blocks.push(
      notionImageBlock(
        options.uploadedMapFileId,
        `${proposal.afterConstruct.name} (${proposal.afterConstruct.sequence.length.toLocaleString()} bp) map`,
      ),
    );
  }

  blocks.push(...paragraphBlocks(proposal.rationale));

  if (proposal.planSteps && proposal.planSteps.length > 0) {
    blocks.push(headingBlock(2, "Cloning Execution Plan"));
    for (const step of proposal.planSteps) {
      blocks.push(...todoBlocks(`${step.title} — ${step.detail}`, step.status === "completed"));
    }
  }

  if (proposal.primerOrders && proposal.primerOrders.length > 0) {
    blocks.push(
      headingBlock(
        2,
        `Primer Orders (${proposal.primerOrders.length}${proposal.estimatedOligoCostUsd ? ` · ~$${proposal.estimatedOligoCostUsd.toFixed(2)}` : ""})`,
      ),
    );
    blocks.push(
      ...tableBlocks(
        ["Name", "Sequence (5'→3')", "Length", "Tm", "Scale"],
        proposal.primerOrders.map((p) => [
          p.name,
          p.sequence,
          `${p.length} nt`,
          p.tm ? `${p.tm.toFixed(1)} °C` : "—",
          p.scale,
        ]),
        "Primer Orders",
      ),
    );
  }

  if (proposal.diagnosticGel) {
    blocks.push(headingBlock(2, "Diagnostic Restriction Digest"));
    blocks.push(...calloutBlocks(proposal.diagnosticGel.note, "🧪"));
  }

  if (proposal.protocolMarkdown) {
    blocks.push(headingBlock(2, "Bench Protocol"));
    blocks.push(...markdownToNotionBlocks(proposal.protocolMarkdown));
  }

  return {
    parent,
    title: proposal.title,
    iconEmoji: "🧪",
    properties: {
      [titleProp]: { title: richTextSegments(proposal.title, undefined, 10) },
    },
    children: blocks,
  };
}

/**
 * Build a Notion Lab Notebook page payload for an ELN Lab Note or Colony Triage Report.
 */
export function buildElnNotionPayload(
  title: string,
  markdownBody: string,
  parent: { page_id: string } | { database_id: string },
  titlePropertyOrOptions?: string | ElnNotionPayloadOptions,
): NotionPagePayload {
  const options: ElnNotionPayloadOptions =
    typeof titlePropertyOrOptions === "string"
      ? { titlePropertyName: titlePropertyOrOptions }
      : titlePropertyOrOptions ?? {};
  const titleProp =
    options.titlePropertyName ?? ("database_id" in parent ? "Name" : "title");
  const deepLink =
    options.deepLink ??
    buildPStashDeepLink({
      note: title,
      view: "notebook",
    });

  const summaryParts = [title];
  if (options.verificationBadge) {
    summaryParts.push(options.verificationBadge);
  }
  if (options.parentNames && options.parentNames.length > 0) {
    summaryParts.push(`Lineage: ${options.parentNames.join(" → ")}`);
  }

  const children: NotionBlock[] = [
    deepLinkCalloutBlock({
      summaryText: summaryParts.join(" · "),
      emoji: "📓",
      deepLink,
      embedViewerUrl: options.embedViewerUrl,
    }),
  ];
  if (options.uploadedMapFileId) {
    children.push(notionImageBlock(options.uploadedMapFileId, `${title} map`));
  }
  children.push(...markdownToNotionBlocks(markdownBody));

  return {
    parent,
    title,
    iconEmoji: "📓",
    properties: {
      [titleProp]: { title: richTextSegments(title, undefined, 10) },
    },
    children,
  };
}

/**
 * Zero-API-key instant Notion-flavored Markdown export for any construct.
 */
export function exportConstructNotionMarkdown(
  construct: Construct,
  verification?: VerificationReport | null,
): string {
  const gc = construct.moleculeType === "protein" ? 0 : gcContent(construct.sequence);
  const lines: string[] = [
    `# 🧬 ${construct.name}`,
    "",
    `> **pStash Construct** · ${construct.sequence.length.toLocaleString()} bp ${construct.topology} · GC ${gc.toFixed(1)}% · ${construct.features.length} features${verification ? ` · ${verification.passed ? "✅ Verified" : "⚠️ Discrepancies"}` : ""}`,
    "",
    "## Features",
    "",
    "| Feature | Type | Strand | Range | Length |",
    "|---|---|---|---|---|",
  ];
  for (const f of construct.features) {
    const s = f.segments[0]?.start ?? 0;
    const e = f.segments[f.segments.length - 1]?.end ?? s;
    lines.push(
      `| ${f.name} | ${f.type} | ${f.strand === 1 ? "+" : "-"} | ${s + 1}–${e} | ${Math.max(0, e - s)} bp |`,
    );
  }
  if (construct.primers.length > 0) {
    lines.push("", "## Primers", "", "| Name | Sequence (5'→3') | Length | Tm |", "|---|---|---|---|");
    for (const p of construct.primers) {
      lines.push(`| ${p.name} | \`${p.sequence}\` | ${p.sequence.length} nt | ${p.tm ? `${p.tm.toFixed(1)} °C` : "—"} |`);
    }
  }
  if (construct.description) {
    lines.push("", "## Notes", "", construct.description);
  }
  return lines.join("\n");
}

function normalizeNotionIdKey(id: string): string {
  return id.trim().toLowerCase().replace(/-/g, "");
}

export function extractNotionId(pageIdOrUrl: string): string {
  const trimmed = pageIdOrUrl.trim();
  const hyphenatedUuid =
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(trimmed);
  if (hyphenatedUuid) {
    return hyphenatedUuid[1].toLowerCase();
  }
  // Match 32-hex Notion IDs (either raw or trailing in a Notion URL slug)
  const rawHex = /(?:^|[^0-9a-f])([0-9a-f]{32})(?:[?#].*)?$/i.exec(trimmed)
    ?? /^([0-9a-f]{32})$/i.exec(trimmed);
  if (rawHex) {
    const h = rawHex[1].toLowerCase();
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  return trimmed;
}

function extractNotionTitle(item: Record<string, unknown>): string {
  // Database title array
  if (Array.isArray(item.title)) {
    const t = richTextArrayToString(item.title).trim();
    if (t) return t;
  }
  // Page properties
  const props = item.properties as Record<string, { type?: string; title?: unknown }> | undefined;
  if (props) {
    for (const prop of Object.values(props)) {
      if (
        prop &&
        (prop.type === "title" || Array.isArray(prop.title)) &&
        Array.isArray(prop.title)
      ) {
        const t = richTextArrayToString(prop.title).trim();
        if (t) return t;
      }
    }
  }
  return "Untitled Notion Item";
}

function extractNotionTitlePropertyName(item: Record<string, unknown>): string | undefined {
  const props = item.properties as Record<string, { type?: string }> | undefined;
  if (!props || typeof props !== "object") return undefined;
  for (const [propName, prop] of Object.entries(props)) {
    if (prop?.type === "title") {
      return propName;
    }
  }
  return undefined;
}

function countBlocksRecursive(block: NotionBlock): number {
  const type = typeof block.type === "string" ? block.type : "";
  const inner = type ? (block[type] as { children?: NotionBlock[] } | undefined) : undefined;
  const children = Array.isArray(inner?.children)
    ? inner.children
    : Array.isArray(block.children)
      ? (block.children as NotionBlock[])
      : [];
  let count = 1;
  for (const child of children) {
    count += countBlocksRecursive(child);
  }
  return count;
}

function chunkNotionBlocks(blocks: NotionBlock[]): NotionBlock[][] {
  if (blocks.length === 0) return [];
  const chunks: NotionBlock[][] = [];
  let current: NotionBlock[] = [];
  let currentNested = 0;
  let currentApproxBytes = 0;

  for (const block of blocks) {
    const blockWeight = countBlocksRecursive(block);
    const blockBytes = JSON.stringify(block).length;
    if (
      current.length > 0 &&
      (current.length >= NOTION_MAX_TOP_LEVEL_BLOCKS ||
        currentNested + blockWeight > NOTION_MAX_TOTAL_NESTED_BLOCKS ||
        currentApproxBytes + blockBytes > NOTION_MAX_CHUNK_APPROX_BYTES)
    ) {
      chunks.push(current);
      current = [];
      currentNested = 0;
      currentApproxBytes = 0;
    }
    current.push(block);
    currentNested += blockWeight;
    currentApproxBytes += blockBytes;
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

function richTextArrayToString(richTextArr: unknown): string {
  if (!Array.isArray(richTextArr)) return "";
  return (richTextArr as Array<{ plain_text?: string; text?: { content?: string } }>)
    .map((r) => r.plain_text ?? r.text?.content ?? "")
    .join("");
}

function getAttachedBlockChildren(block: Record<string, unknown>): Array<Record<string, unknown>> {
  if (Array.isArray(block._children)) {
    return block._children as Array<Record<string, unknown>>;
  }
  const type = String(block.type ?? "");
  const data = type ? (block[type] as { children?: Array<Record<string, unknown>> } | undefined) : undefined;
  return Array.isArray(data?.children) ? data.children : [];
}

function renderNotionTableToMarkdown(
  childBlocks: Array<Record<string, unknown>>,
  hasColumnHeader = true,
): string {
  const rows: string[][] = [];
  for (const rowBlock of childBlocks) {
    if (rowBlock.type !== "table_row") continue;
    const rowData = rowBlock.table_row as { cells?: unknown[] } | undefined;
    const cells = Array.isArray(rowData?.cells)
      ? rowData.cells.map((cell) => richTextArrayToString(cell).replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim())
      : [];
    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  if (rows.length === 0) return "";
  const colCount = rows.reduce((max, r) => Math.max(max, r.length), 1);
  const padRow = (r: string[]) => Array.from({ length: colCount }, (_, i) => r[i] ?? "");
  const lines: string[] = [];
  const headerRow = hasColumnHeader ? padRow(rows[0]) : Array.from({ length: colCount }, (_, i) => `Col ${i + 1}`);
  lines.push(`| ${headerRow.join(" | ")} |`);
  lines.push(`|${Array.from({ length: colCount }, () => "---").join("|")}|`);
  const dataStart = hasColumnHeader ? 1 : 0;
  for (let i = dataStart; i < rows.length; i++) {
    lines.push(`| ${padRow(rows[i]).join(" | ")} |`);
  }
  return lines.join("\n");
}

export function notionBlocksToMarkdown(
  blocks: Array<Record<string, unknown>>,
  depth = 0,
): string {
  const lines: string[] = [];
  const indent = depth > 0 ? "  ".repeat(depth) : "";

  for (const block of blocks) {
    const type = String(block.type ?? "");
    const data = block[type] as
      | {
          rich_text?: Array<{ plain_text?: string; text?: { content?: string } }>;
          checked?: boolean;
          language?: string;
          title?: string;
          has_column_header?: boolean;
        }
      | undefined;
    const text = richTextArrayToString(data?.rich_text);
    const children = getAttachedBlockChildren(block);

    if (type === "table") {
      const tableMd = renderNotionTableToMarkdown(children, data?.has_column_header !== false);
      if (tableMd) {
        const indentedTable = indent
          ? tableMd.split("\n").map((l) => `${indent}${l}`).join("\n")
          : tableMd;
        lines.push(indentedTable);
      }
      continue;
    }

    if (type === "child_page") {
      const pageTitle = (data?.title ?? "").trim() || "Untitled Subpage";
      lines.push(`${indent}- 📄 **${pageTitle}**`);
      continue;
    }

    if (type === "child_database") {
      const dbTitle = (data?.title ?? "").trim() || "Untitled Database";
      lines.push(`${indent}- 🗃️ **${dbTitle}**`);
      continue;
    }

    if (type === "image") {
      const imgData = block.image as
        | {
            caption?: unknown;
            external?: { url?: string };
            file?: { url?: string };
            file_upload?: { id?: string };
          }
        | undefined;
      const caption = richTextArrayToString(imgData?.caption) || "Plasmid Map";
      const imgUrl =
        imgData?.external?.url ??
        imgData?.file?.url ??
        (imgData?.file_upload?.id ? `notion-file-upload://${imgData.file_upload.id}` : "");
      if (imgUrl) {
        lines.push(`${indent}![${caption}](${imgUrl})`);
      }
      continue;
    }

    if (type === "heading_1") lines.push(`${indent}# ${text}`);
    else if (type === "heading_2") lines.push(`${indent}## ${text}`);
    else if (type === "heading_3") lines.push(`${indent}### ${text}`);
    else if (type === "bulleted_list_item") lines.push(`${indent}- ${text}`);
    else if (type === "numbered_list_item") lines.push(`${indent}1. ${text}`);
    else if (type === "to_do") lines.push(`${indent}- [${data?.checked ? "x" : " "}] ${text}`);
    else if (type === "callout" || type === "quote") lines.push(`${indent}> ${text}`);
    else if (type === "code") lines.push(`\`\`\`${data?.language ?? ""}\n${text}\n\`\`\``);
    else if (type === "divider") lines.push(`${indent}---`);
    else if (text) lines.push(`${indent}${text}`);

    if (children.length > 0) {
      const childMd = notionBlocksToMarkdown(children, depth + 1);
      if (childMd) lines.push(childMd);
    }
  }
  return lines.join("\n\n");
}

/**
 * Live Notion API client supporting connection verification, target search,
 * chunked page publishing, and two-way ELN pull.
 */
export class NotionClient {
  private readonly token: string;
  private readonly transport: HttpTransport;
  private readonly options: NotionClientOptions;
  private readonly databaseTitlePropCache = new Map<string, string>();

  constructor(token: string, transport?: HttpTransport, options: NotionClientOptions = {}) {
    this.token = token.trim();
    this.transport = transport ?? createDefaultFetchTransport();
    this.options = options;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      "Notion-Version": NOTION_API_VERSION,
      "Content-Type": "application/json",
    };
  }

  private async requestJson<T>(
    endpoint: string,
    method: HttpTransportRequest["method"],
    body?: unknown,
  ): Promise<T> {
    const res = await executeHttpWithRetry(
      this.transport,
      {
        url: `${NOTION_API_BASE}${endpoint}`,
        method,
        headers: this.headers(),
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      {
        maxRetries: this.options.maxRetries,
        baseDelayMs: this.options.baseDelayMs,
      },
    );
    if (!res.ok) {
      throw new Error(formatHttpApiError("Notion API", res));
    }
    return parseJsonResponse<T>("Notion API", res);
  }

  async testConnection(): Promise<{ ok: boolean; botName: string; workspaceName?: string }> {
    const me = await this.requestJson<{
      name?: string;
      bot?: { workspace_name?: string };
    }>("/users/me", "GET");
    return {
      ok: true,
      botName: me.name ?? "pStash Notion Integration",
      workspaceName: me.bot?.workspace_name,
    };
  }

  async searchTargets(query = ""): Promise<NotionTargetSummary[]> {
    const targets: NotionTargetSummary[] = [];
    let nextCursor: string | undefined;
    const maxPages = 25;

    for (let page = 0; page < maxPages; page++) {
      const data = await this.requestJson<{
        results?: Array<Record<string, unknown>>;
        has_more?: boolean;
        next_cursor?: string | null;
      }>("/search", "POST", {
        ...(query ? { query } : {}),
        page_size: 100,
        ...(nextCursor ? { start_cursor: nextCursor } : {}),
        sort: { direction: "descending", timestamp: "last_edited_time" },
      });

      for (const item of data.results ?? []) {
        const id = String(item.id ?? "");
        const object = item.object === "database" ? "database" : "page";
        const titlePropertyName =
          object === "database" ? extractNotionTitlePropertyName(item) : undefined;
        if (titlePropertyName && id) {
          this.databaseTitlePropCache.set(normalizeNotionIdKey(id), titlePropertyName);
        }
        targets.push({
          id,
          object,
          title: extractNotionTitle(item),
          url: String(item.url ?? ""),
          lastEditedTime:
            typeof item.last_edited_time === "string" ? item.last_edited_time : undefined,
          ...(titlePropertyName ? { titlePropertyName } : {}),
        });
      }

      if (!data.has_more || !data.next_cursor) {
        break;
      }
      nextCursor = data.next_cursor;
    }

    return targets;
  }

  /**
   * Inspect a Notion database schema (or cached search result) to resolve the actual
   * property key whose `type === "title"` instead of hardcoding `"Name"`.
   */
  async resolveDatabaseTitleProperty(databaseId: string): Promise<string | undefined> {
    const cleanId = extractNotionId(databaseId);
    const cacheKey = normalizeNotionIdKey(cleanId);
    const cached = this.databaseTitlePropCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      const db = await this.requestJson<Record<string, unknown>>(
        `/databases/${encodeURIComponent(cleanId)}`,
        "GET",
      );
      const found = extractNotionTitlePropertyName(db);
      if (found) {
        this.databaseTitlePropCache.set(cacheKey, found);
        return found;
      }
    } catch {
      // Fall back cleanly if the transport/mock does not implement GET /databases/{id}
    }
    return undefined;
  }

  private normalizePayloadTitleProperty(
    payload: NotionPagePayload,
    resolvedTitleProp: string | undefined,
  ): NotionPagePayload {
    if (!resolvedTitleProp || resolvedTitleProp in payload.properties) {
      return payload;
    }
    const nextProps: Record<string, unknown> = {};
    let titleValue: unknown;
    for (const [k, v] of Object.entries(payload.properties)) {
      if (
        titleValue === undefined &&
        (k === "Name" || k === "title" || (typeof v === "object" && v !== null && "title" in v))
      ) {
        titleValue = v;
      } else {
        nextProps[k] = v;
      }
    }
    nextProps[resolvedTitleProp] = titleValue ?? { title: richTextSegments(payload.title, undefined, 10) };
    return {
      ...payload,
      properties: nextProps,
    };
  }

  async pushPage(payload: NotionPagePayload): Promise<NotionPagePushResult> {
    let effectivePayload = payload;
    if ("database_id" in payload.parent) {
      const dbTitleProp = await this.resolveDatabaseTitleProperty(payload.parent.database_id);
      if (dbTitleProp) {
        effectivePayload = this.normalizePayloadTitleProperty(payload, dbTitleProp);
      }
    }

    const chunks = chunkNotionBlocks(effectivePayload.children);
    const firstChunk = chunks[0] ?? [];
    const created = await this.requestJson<{ id: string; url?: string }>("/pages", "POST", {
      parent: effectivePayload.parent,
      ...(effectivePayload.iconEmoji
        ? { icon: { type: "emoji", emoji: effectivePayload.iconEmoji } }
        : {}),
      properties: effectivePayload.properties,
      children: firstChunk,
    });

    const createdUrl = created.url ?? `https://www.notion.so/${created.id.replace(/-/g, "")}`;

    // Append any remaining chunks cleanly within Notion's 100-block & 1,000-nested-block limits
    for (let i = 1; i < chunks.length; i++) {
      try {
        await this.requestJson(`/blocks/${encodeURIComponent(created.id)}/children`, "PATCH", {
          children: chunks[i],
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Notion page partially created (id=${created.id}, url=${createdUrl}) while appending block chunk ${i + 1}/${chunks.length}: ${msg}`,
        );
      }
    }

    return {
      id: created.id,
      url: createdUrl,
      title: effectivePayload.title,
      blockCount: effectivePayload.children.length,
    };
  }

  private async fetchBlockChildrenRecursive(
    blockId: string,
    depth = 0,
  ): Promise<Array<Record<string, unknown>>> {
    const cleanId = extractNotionId(blockId);
    const results: Array<Record<string, unknown>> = [];
    let nextCursor: string | undefined;
    const maxPages = 50;

    for (let page = 0; page < maxPages; page++) {
      const cursorParam = nextCursor ? `&start_cursor=${encodeURIComponent(nextCursor)}` : "";
      const data = await this.requestJson<{
        results?: Array<Record<string, unknown>>;
        has_more?: boolean;
        next_cursor?: string | null;
      }>(`/blocks/${encodeURIComponent(cleanId)}/children?page_size=100${cursorParam}`, "GET");

      const pageBlocks = data.results ?? [];
      for (const block of pageBlocks) {
        const type = String(block.type ?? "");
        const hasChildren = Boolean(block.has_children);
        const id = typeof block.id === "string" ? block.id : "";
        if (
          hasChildren &&
          id &&
          depth < 4 &&
          type !== "child_page" &&
          type !== "child_database"
        ) {
          const children = await this.fetchBlockChildrenRecursive(id, depth + 1);
          results.push({ ...block, _children: children });
        } else {
          results.push(block);
        }
      }

      if (!data.has_more || !data.next_cursor) {
        break;
      }
      nextCursor = data.next_cursor;
    }

    return results;
  }

  async pullPage(pageId: string): Promise<NotionPulledPage> {
    const cleanId = extractNotionId(pageId);
    const encodedId = encodeURIComponent(cleanId);
    const page = await this.requestJson<Record<string, unknown>>(`/pages/${encodedId}`, "GET");
    const blocks = await this.fetchBlockChildrenRecursive(cleanId, 0);
    const title = extractNotionTitle(page);
    const markdown = notionBlocksToMarkdown(blocks);
    return {
      id: String(page.id ?? cleanId),
      title,
      url: String(page.url ?? ""),
      markdown,
      extracted: extractProtocolEntities(markdown),
    };
  }

  async pushLabNote(
    note: ElnNoteInput,
    parent: { page_id: string } | { database_id: string },
  ): Promise<NotionPagePushResult> {
    const titleProp =
      "database_id" in parent
        ? (await this.resolveDatabaseTitleProperty(parent.database_id)) ?? "Name"
        : "title";
    const payload = buildElnNotionPayload(note.title, note.content, parent, titleProp);
    return this.pushPage(payload);
  }

  async pushTriageReport(
    report: WetLabTriageReport,
    parent: { page_id: string } | { database_id: string },
  ): Promise<NotionPagePushResult> {
    const title = `Colony Verification Triage (${report.createdAt.slice(0, 10)}) — ${report.cleanCount}/${report.colonies.length} Clean`;
    const titleProp =
      "database_id" in parent
        ? (await this.resolveDatabaseTitleProperty(parent.database_id)) ?? "Name"
        : "title";
    const payload = buildElnNotionPayload(title, report.elnMarkdown, parent, titleProp);
    return this.pushPage(payload);
  }

  /**
   * Upload binary bytes (e.g. rasterized PNG plasmid map) to Notion via the 2-step File Upload API:
   * 1) `POST /v1/file_uploads` (single_part metadata)
   * 2) `POST /v1/file_uploads/{id}/send` (multipart/form-data binary payload via `bodyBase64`)
   */
  async uploadFile(
    filename: string,
    mimeType: string,
    bytes: Uint8Array,
  ): Promise<NotionFileUploadResult> {
    if (!bytes || bytes.length === 0) {
      throw new Error("Cannot upload an empty file to Notion.");
    }
    const safeFilename = filename.replace(/[\r\n"\\\x00-\x1f]/g, "_").trim() || "plasmid-map.png";
    const safeMimeType = mimeType.replace(/[\r\n\x00-\x1f]/g, "").trim() || "application/octet-stream";

    const created = await this.requestJson<{ id?: string; status?: string }>(
      "/file_uploads",
      "POST",
      {
        mode: "single_part",
        filename: safeFilename,
        content_type: safeMimeType,
      },
    );
    if (!created.id) {
      throw new Error("Notion file_uploads API did not return a file upload id.");
    }

    const form = buildMultipartFormDataBinary({
      fieldName: "file",
      filename: safeFilename,
      mimeType: safeMimeType,
      bytes,
    });

    const sendRes = await executeHttpWithRetry(
      this.transport,
      {
        url: `${NOTION_API_BASE}/file_uploads/${encodeURIComponent(created.id)}/send`,
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Notion-Version": NOTION_API_VERSION,
          "Content-Type": form.contentType,
        },
        bodyBase64: form.bodyBase64,
      },
      {
        maxRetries: this.options.maxRetries,
        baseDelayMs: this.options.baseDelayMs,
      },
    );
    if (!sendRes.ok) {
      throw new Error(formatHttpApiError("Notion File Upload", sendRes));
    }
    const sent = parseJsonResponse<{ id?: string; status?: string }>("Notion File Upload", sendRes);
    return {
      id: sent.id ?? created.id,
      status: sent.status ?? created.status ?? "uploaded",
    };
  }

  /**
   * Two-way registry sync between pStash constructs and a Notion Plasmid Database:
   * - Inspects schema (`GET /databases/{id}`) and optionally adds missing typed columns (`PATCH /databases/{id}`)
   * - Queries existing rows (`POST /databases/{id}/query` paginated)
   * - Computes deterministic diff (`create`, `update`, `pull`, `conflict`, `unchanged`)
   * - Supports `dryRun: true` preview, in-place row updates (`PATCH /pages/{id}`), PNG map upload, and pulling new rows
   */
  async syncConstructsWithNotionDatabase(
    options: SyncConstructsWithNotionDatabaseOptions,
  ): Promise<NotionDatabaseSyncResult> {
    const cleanDbId = extractNotionId(options.databaseId);
    const direction: NotionSyncDirection = options.direction ?? "both";
    const dryRun = Boolean(options.dryRun);
    const createMissingColumns = options.createMissingColumns !== false;
    const conflictPolicy: NotionSyncConflictPolicy = options.conflictPolicy ?? "local_wins";

    const db = await this.requestJson<Record<string, unknown>>(
      `/databases/${encodeURIComponent(cleanDbId)}`,
      "GET",
    );
    const databaseTitle = extractNotionTitle(db);
    const titlePropertyName = extractNotionTitlePropertyName(db) ?? "Name";
    this.databaseTitlePropCache.set(normalizeNotionIdKey(cleanDbId), titlePropertyName);

    const rawSchemaProps = (
      db.properties && typeof db.properties === "object" ? db.properties : {}
    ) as Record<string, { type?: string }>;

    const resolveColKey = (
      schema: Record<string, { type?: string }>,
      canonical: string,
    ): string | undefined => {
      if (canonical in schema) return canonical;
      const lower = canonical.toLowerCase();
      for (const k of Object.keys(schema)) {
        if (k.trim().toLowerCase() === lower) {
          return k;
        }
      }
      return undefined;
    };

    const desiredColumnSchemas: Array<[string, Record<string, unknown>, string]> = [
      ["pStash ID", { rich_text: {} }, "rich_text"],
      ["Length (bp)", { number: { format: "number" } }, "number"],
      [
        "Topology",
        {
          select: {
            options: [
              { name: "circular", color: "purple" },
              { name: "linear", color: "blue" },
            ],
          },
        },
        "select",
      ],
      ["GC %", { number: { format: "number" } }, "number"],
      [
        "Verification",
        {
          select: {
            options: [
              { name: "Verified", color: "green" },
              { name: "Discrepancies", color: "red" },
              { name: "Unverified", color: "gray" },
            ],
          },
        },
        "select",
      ],
      ["Markers", { multi_select: {} }, "multi_select"],
      ["Deep Link", { url: {} }, "url"],
      ["Lineage", { rich_text: {} }, "rich_text"],
      ["Last Synced", { date: {} }, "date"],
    ];

    const effectiveSchema: Record<string, { type?: string }> = { ...rawSchemaProps };
    const colKeys = new Map<string, string>();
    const missingSchemaPatch: Record<string, unknown> = {};
    const ensuredColumns: string[] = [];

    for (const [canonical, schemaDef, defaultType] of desiredColumnSchemas) {
      const found = resolveColKey(effectiveSchema, canonical);
      if (found) {
        colKeys.set(canonical, found);
      } else if (createMissingColumns) {
        colKeys.set(canonical, canonical);
        missingSchemaPatch[canonical] = schemaDef;
        effectiveSchema[canonical] = { type: defaultType };
        ensuredColumns.push(canonical);
      }
    }

    if (ensuredColumns.length > 0 && !dryRun) {
      await this.requestJson(`/databases/${encodeURIComponent(cleanDbId)}`, "PATCH", {
        properties: missingSchemaPatch,
      });
    }

    // Query all existing rows (paginated)
    const rawRows: Array<Record<string, unknown>> = [];
    let nextCursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const queryData = await this.requestJson<{
        results?: Array<Record<string, unknown>>;
        has_more?: boolean;
        next_cursor?: string | null;
      }>(`/databases/${encodeURIComponent(cleanDbId)}/query`, "POST", {
        page_size: 100,
        ...(nextCursor ? { start_cursor: nextCursor } : {}),
      });
      rawRows.push(...(queryData.results ?? []));
      if (!queryData.has_more || !queryData.next_cursor) {
        break;
      }
      nextCursor = queryData.next_cursor;
    }

    interface ParsedDbRow {
      pageId: string;
      pageUrl: string;
      lastEditedTime?: string;
      title: string;
      pStashId: string;
      lengthBp: number | null;
      topology: string;
      gcPercent: number | null;
      verification: string;
      markers: string[];
      deepLink: string;
      lineage: string;
      lastSynced?: string;
      sequence?: string;
    }

    const readPropText = (props: Record<string, unknown>, key?: string): string => {
      if (!key) return "";
      const prop = props[key] as
        | {
            type?: string;
            rich_text?: unknown;
            title?: unknown;
            url?: string | null;
            select?: { name?: string } | null;
          }
        | undefined;
      if (!prop || typeof prop !== "object") return "";
      if (Array.isArray(prop.rich_text)) return richTextArrayToString(prop.rich_text).trim();
      if (Array.isArray(prop.title)) return richTextArrayToString(prop.title).trim();
      if (typeof prop.url === "string") return prop.url.trim();
      if (prop.select?.name) return prop.select.name.trim();
      return "";
    };

    const readPropNumber = (props: Record<string, unknown>, key?: string): number | null => {
      if (!key) return null;
      const prop = props[key] as { number?: number | null } | undefined;
      return typeof prop?.number === "number" && Number.isFinite(prop.number) ? prop.number : null;
    };

    const readPropMarkers = (props: Record<string, unknown>, key?: string): string[] => {
      if (!key) return [];
      const prop = props[key] as
        | { multi_select?: Array<{ name?: string }>; rich_text?: unknown }
        | undefined;
      if (Array.isArray(prop?.multi_select)) {
        return prop.multi_select
          .map((m) => (m.name ?? "").trim())
          .filter(Boolean);
      }
      if (Array.isArray(prop?.rich_text)) {
        return richTextArrayToString(prop.rich_text)
          .split(/[;,]/)
          .map((s) => s.trim())
          .filter(Boolean);
      }
      return [];
    };

    const readPropDate = (props: Record<string, unknown>, key?: string): string | undefined => {
      if (!key) return undefined;
      const prop = props[key] as { date?: { start?: string | null } | null } | undefined;
      const s = prop?.date?.start;
      return typeof s === "string" && s.trim() ? s.trim() : undefined;
    };

    const seqColKey = resolveColKey(effectiveSchema, "Sequence");

    const parsedRows: ParsedDbRow[] = rawRows.map((row) => {
      const props = (
        row.properties && typeof row.properties === "object" ? row.properties : {}
      ) as Record<string, unknown>;
      const pageId = String(row.id ?? "");
      const pageUrl =
        typeof row.url === "string" && row.url
          ? row.url
          : pageId
            ? `https://www.notion.so/${pageId.replace(/-/g, "")}`
            : "";
      return {
        pageId,
        pageUrl,
        lastEditedTime:
          typeof row.last_edited_time === "string" ? row.last_edited_time : undefined,
        title: extractNotionTitle(row),
        pStashId: readPropText(props, colKeys.get("pStash ID")),
        lengthBp: readPropNumber(props, colKeys.get("Length (bp)")),
        topology: readPropText(props, colKeys.get("Topology")).toLowerCase(),
        gcPercent: readPropNumber(props, colKeys.get("GC %")),
        verification: readPropText(props, colKeys.get("Verification")),
        markers: readPropMarkers(props, colKeys.get("Markers")),
        deepLink: readPropText(props, colKeys.get("Deep Link")),
        lineage: readPropText(props, colKeys.get("Lineage")),
        lastSynced: readPropDate(props, colKeys.get("Last Synced")),
        sequence: readPropText(props, seqColKey) || undefined,
      };
    });

    // Deterministic 1-to-1 matching: pStash ID first, then exact Name fallback
    const matchedRowByConstructIdx = new Map<number, ParsedDbRow>();
    const matchedConstructByRowIdx = new Map<number, Construct>();

    const rowIdxById = new Map<string, number>();
    parsedRows.forEach((r, idx) => {
      const idKey = r.pStashId.trim().toLowerCase();
      if (idKey && !rowIdxById.has(idKey)) {
        rowIdxById.set(idKey, idx);
      }
    });

    options.constructs.forEach((c, cIdx) => {
      const rIdx = rowIdxById.get(c.id.trim().toLowerCase());
      if (rIdx !== undefined && !matchedConstructByRowIdx.has(rIdx)) {
        matchedRowByConstructIdx.set(cIdx, parsedRows[rIdx]);
        matchedConstructByRowIdx.set(rIdx, c);
      }
    });

    const rowIdxByTitle = new Map<string, number>();
    parsedRows.forEach((r, idx) => {
      if (matchedConstructByRowIdx.has(idx)) return;
      const tKey = r.title.trim().toLowerCase();
      if (tKey && tKey !== "untitled notion item" && !rowIdxByTitle.has(tKey)) {
        rowIdxByTitle.set(tKey, idx);
      }
    });

    options.constructs.forEach((c, cIdx) => {
      if (matchedRowByConstructIdx.has(cIdx)) return;
      const rIdx = rowIdxByTitle.get(c.name.trim().toLowerCase());
      if (rIdx !== undefined && !matchedConstructByRowIdx.has(rIdx)) {
        matchedRowByConstructIdx.set(cIdx, parsedRows[rIdx]);
        matchedConstructByRowIdx.set(rIdx, c);
      }
    });

    const syncTimestampIso = new Date().toISOString();

    const buildRowProperties = (
      c: Construct,
      deepLink: string,
      includeTitle: boolean,
    ): {
      props: Record<string, unknown>;
      desiredGc: number;
      desiredVer: string;
      desiredMarkers: string[];
      desiredLineage: string;
    } => {
      const gc = c.moleculeType === "protein" ? 0 : Number(gcContent(c.sequence).toFixed(1));
      const { selectLabel: verLabel } = resolveVerificationStatusBadge(
        c,
        options.verificationById?.[c.id] ?? null,
      );
      const markers = extractConstructMarkers(c);
      const lineageText = extractConstructLineage(c).join(" → ");
      const props: Record<string, unknown> = {};

      if (includeTitle) {
        props[titlePropertyName] = { title: richTextSegments(c.name, undefined, 10) };
      }

      const setTextOrSelect = (canonical: string, val: string, linkUrl?: string) => {
        const key = colKeys.get(canonical);
        if (!key) return;
        const propType = effectiveSchema[key]?.type;
        if (propType === "url") {
          props[key] = { url: val || null };
        } else if (propType === "select") {
          props[key] = val ? { select: { name: val } } : { select: null };
        } else {
          props[key] = { rich_text: val ? richTextSegments(val, undefined, 5, linkUrl) : [] };
        }
      };

      const setNumber = (canonical: string, val: number) => {
        const key = colKeys.get(canonical);
        if (!key) return;
        props[key] = { number: val };
      };

      setTextOrSelect("pStash ID", c.id);
      setNumber("Length (bp)", c.sequence.length);
      setTextOrSelect("Topology", c.topology);
      setNumber("GC %", gc);
      setTextOrSelect("Verification", verLabel);

      const markersKey = colKeys.get("Markers");
      if (markersKey) {
        if (effectiveSchema[markersKey]?.type === "rich_text") {
          props[markersKey] = {
            rich_text: markers.length > 0 ? richTextSegments(markers.join(", "), undefined, 5) : [],
          };
        } else {
          props[markersKey] = { multi_select: markers.map((name) => ({ name })) };
        }
      }

      setTextOrSelect("Deep Link", deepLink, deepLink);
      setTextOrSelect("Lineage", lineageText);

      const lastSyncedKey = colKeys.get("Last Synced");
      if (lastSyncedKey) {
        props[lastSyncedKey] = { date: { start: syncTimestampIso } };
      }

      return {
        props,
        desiredGc: gc,
        desiredVer: verLabel,
        desiredMarkers: markers,
        desiredLineage: lineageText,
      };
    };

    const resolveConstructDeepLink = (c: Construct): string =>
      options.buildDeepLink
        ? options.buildDeepLink(c)
        : buildPStashDeepLink({ construct: c.name || c.id, view: "split" });

    const resolveEmbedViewerUrl = (c: Construct): string | undefined => {
      if (!options.embedViewerBaseUrl) return undefined;
      try {
        const token = encodeEmbedConstructPayload(c);
        const base = options.embedViewerBaseUrl.replace(/#.*$/, "");
        return `${base}#embed=${token}`;
      } catch {
        return undefined;
      }
    };

    const buildConstructFromNotionRow = async (
      row: ParsedDbRow,
      existing?: Construct,
    ): Promise<Construct> => {
      let blocks: Array<Record<string, unknown>> = [];
      if (!dryRun && row.pageId) {
        try {
          blocks = await this.fetchBlockChildrenRecursive(row.pageId, 0);
        } catch {
          blocks = [];
        }
      }
      let extractedSeq = (row.sequence ?? "").replace(/\s+/g, "").toUpperCase();
      if (!extractedSeq) {
        for (const b of blocks) {
          if (b.type === "code") {
            const codeData = b.code as { rich_text?: unknown } | undefined;
            const rawCode = richTextArrayToString(codeData?.rich_text)
              .replace(/^>[^\n]*\n?/, "")
              .replace(/\s+/g, "")
              .toUpperCase();
            if (/^[ACGTUNRYKMSWBDHV]{12,}$/.test(rawCode)) {
              extractedSeq = rawCode;
              break;
            }
          }
        }
      }
      const markdown = notionBlocksToMarkdown(blocks);
      const baseSeq = extractedSeq || existing?.sequence || "";
      const base = createBaseConstruct({
        id:
          existing?.id ||
          row.pStashId ||
          makeSlugId("notion", row.title || row.pageId.slice(0, 8)),
        name: row.title || existing?.name || "Untitled Notion Construct",
        description: markdown || existing?.description,
        sequence: baseSeq,
        topology:
          row.topology === "linear"
            ? "linear"
            : row.topology === "circular"
              ? "circular"
              : existing?.topology ?? "circular",
        moleculeType: existing?.moleculeType,
        createdAt: existing?.metadata.createdAt,
        updatedAt: row.lastEditedTime ?? syncTimestampIso,
        tags: Array.from(
          new Set(["notion-sync", ...(existing?.metadata.tags ?? []), ...row.markers]),
        ),
      });
      if (existing) {
        base.features = existing.features;
        base.primers = existing.primers;
        base.history = existing.history;
        base.alignments = existing.alignments;
      }
      const invStatus =
        row.verification.toLowerCase() === "verified"
          ? "verified"
          : row.verification.toLowerCase().includes("discrep") ||
              row.verification.toLowerCase().includes("mismatch")
            ? "mismatches"
            : "unverified";
      base.metadata.inventory = {
        ...(existing?.metadata.inventory ?? {}),
        sequenceVerified: invStatus,
        ...(row.markers.length > 0 ? { resistance: row.markers } : {}),
      };
      return base;
    };

    const items: NotionDbSyncItem[] = [];
    const pulledConstructs: Construct[] = [];
    let created = 0;
    let updated = 0;
    let pulled = 0;
    let conflicts = 0;

    // 1. Process local constructs (create or update matched Notion rows)
    for (let cIdx = 0; cIdx < options.constructs.length; cIdx++) {
      const c = options.constructs[cIdx];
      const matchedRow = matchedRowByConstructIdx.get(cIdx);
      const deepLink = resolveConstructDeepLink(c);
      const { props, desiredGc, desiredVer, desiredMarkers, desiredLineage } =
        buildRowProperties(c, deepLink, true);

      if (!matchedRow) {
        if (direction === "pull") {
          continue;
        }
        let notionPageId: string | undefined;
        let notionPageUrl: string | undefined;
        let uploadedMapFileId: string | undefined;

        if (!dryRun) {
          if (options.renderMapPng) {
            const pngBytes = await options.renderMapPng(c);
            if (pngBytes && pngBytes.length > 0) {
              const uploadRes = await this.uploadFile(
                `${c.name.replace(/[^a-zA-Z0-9._-]+/g, "_") || "plasmid"}-map.png`,
                "image/png",
                pngBytes,
              );
              uploadedMapFileId = uploadRes.id;
            }
          }
          const payload = buildConstructNotionPayload(c, { database_id: cleanDbId }, {
            verification: options.verificationById?.[c.id] ?? null,
            titlePropertyName,
            uploadedMapFileId,
            deepLink,
            embedViewerUrl: resolveEmbedViewerUrl(c),
            extraProperties: props,
          });
          const pushed = await this.pushPage(payload);
          notionPageId = pushed.id;
          notionPageUrl = pushed.url;
        }

        created++;
        items.push({
          action: "create",
          constructId: c.id,
          name: c.name,
          notionPageId,
          notionPageUrl,
          uploadedMapFileId,
          deepLink,
        });
        continue;
      }

      // Matched row exists: compare relevant columns (excluding Last Synced)
      const normMarkers = (arr: string[]) => [...arr].map((s) => s.trim()).sort().join("|");
      const propsDiffer =
        matchedRow.title !== c.name ||
        (colKeys.has("pStash ID") && matchedRow.pStashId !== c.id) ||
        (colKeys.has("Length (bp)") && matchedRow.lengthBp !== c.sequence.length) ||
        (colKeys.has("Topology") && matchedRow.topology !== c.topology) ||
        (colKeys.has("GC %") &&
          Math.abs((matchedRow.gcPercent ?? -1) - desiredGc) > 0.05) ||
        (colKeys.has("Verification") && matchedRow.verification !== desiredVer) ||
        (colKeys.has("Markers") &&
          normMarkers(matchedRow.markers) !== normMarkers(desiredMarkers)) ||
        (colKeys.has("Deep Link") && matchedRow.deepLink !== deepLink) ||
        (colKeys.has("Lineage") && matchedRow.lineage !== desiredLineage);

      const rowEditedMs = matchedRow.lastEditedTime ? Date.parse(matchedRow.lastEditedTime) : Number.NaN;
      const lastSyncedMs = matchedRow.lastSynced ? Date.parse(matchedRow.lastSynced) : Number.NaN;
      const localUpdatedMs = Date.parse(c.metadata.updatedAt);

      const notionEditedSinceSync =
        Number.isFinite(rowEditedMs) &&
        Number.isFinite(lastSyncedMs) &&
        rowEditedMs > lastSyncedMs + 2000;
      const localEditedSinceSync =
        Number.isFinite(localUpdatedMs) &&
        Number.isFinite(lastSyncedMs) &&
        localUpdatedMs > lastSyncedMs + 2000;
      const untrackedRemoteNewer =
        !Number.isFinite(lastSyncedMs) &&
        Number.isFinite(rowEditedMs) &&
        Number.isFinite(localUpdatedMs) &&
        rowEditedMs > localUpdatedMs + 2000 &&
        propsDiffer;

      const isConflict =
        direction === "both" &&
        ((notionEditedSinceSync && localEditedSinceSync && propsDiffer) || untrackedRemoteNewer);

      if (isConflict) {
        conflicts++;
        if (conflictPolicy === "skip") {
          items.push({
            action: "conflict",
            constructId: c.id,
            name: c.name,
            notionPageId: matchedRow.pageId,
            notionPageUrl: matchedRow.pageUrl,
            deepLink,
            reason: "Both local construct and Notion row changed since last sync (skipped)",
          });
          continue;
        }
        if (conflictPolicy === "notion_wins") {
          const pulledConstruct = await buildConstructFromNotionRow(matchedRow, c);
          pulledConstructs.push(pulledConstruct);
          pulled++;
          items.push({
            action: "pull",
            constructId: pulledConstruct.id,
            name: pulledConstruct.name,
            notionPageId: matchedRow.pageId,
            notionPageUrl: matchedRow.pageUrl,
            deepLink,
            reason: "Conflict resolved via notion_wins",
          });
          continue;
        }
      }

      if (
        !isConflict &&
        direction === "both" &&
        notionEditedSinceSync &&
        !localEditedSinceSync &&
        propsDiffer
      ) {
        const pulledConstruct = await buildConstructFromNotionRow(matchedRow, c);
        pulledConstructs.push(pulledConstruct);
        pulled++;
        items.push({
          action: "pull",
          constructId: pulledConstruct.id,
          name: pulledConstruct.name,
          notionPageId: matchedRow.pageId,
          notionPageUrl: matchedRow.pageUrl,
          deepLink,
          reason: "Notion row edited more recently than local construct",
        });
        continue;
      }

      if (propsDiffer && (direction === "push" || direction === "both")) {
        let uploadedMapFileId: string | undefined;
        if (!dryRun) {
          await this.requestJson(
            `/pages/${encodeURIComponent(matchedRow.pageId)}`,
            "PATCH",
            { properties: props },
          );
          if (options.renderMapPng) {
            const pngBytes = await options.renderMapPng(c);
            if (pngBytes && pngBytes.length > 0) {
              const uploadRes = await this.uploadFile(
                `${c.name.replace(/[^a-zA-Z0-9._-]+/g, "_") || "plasmid"}-map.png`,
                "image/png",
                pngBytes,
              );
              uploadedMapFileId = uploadRes.id;
              await this.requestJson(
                `/blocks/${encodeURIComponent(matchedRow.pageId)}/children`,
                "PATCH",
                {
                  children: [
                    notionImageBlock(
                      uploadedMapFileId,
                      `${c.name} (${c.sequence.length.toLocaleString()} bp ${c.topology}) plasmid map`,
                    ),
                  ],
                },
              );
            }
          }
        }
        updated++;
        items.push({
          action: isConflict ? "conflict" : "update",
          constructId: c.id,
          name: c.name,
          notionPageId: matchedRow.pageId,
          notionPageUrl: matchedRow.pageUrl,
          uploadedMapFileId,
          deepLink,
          ...(isConflict ? { reason: "Conflict resolved via local_wins" } : {}),
        });
      } else if (direction === "pull" && propsDiffer) {
        const pulledConstruct = await buildConstructFromNotionRow(matchedRow, c);
        pulledConstructs.push(pulledConstruct);
        pulled++;
        items.push({
          action: "pull",
          constructId: pulledConstruct.id,
          name: pulledConstruct.name,
          notionPageId: matchedRow.pageId,
          notionPageUrl: matchedRow.pageUrl,
          deepLink,
        });
      } else {
        items.push({
          action: "unchanged",
          constructId: c.id,
          name: c.name,
          notionPageId: matchedRow.pageId,
          notionPageUrl: matchedRow.pageUrl,
          deepLink,
        });
      }
    }

    // 2. Pull unmatched Notion rows when direction is "pull" or "both"
    if (direction === "pull" || direction === "both") {
      for (let rIdx = 0; rIdx < parsedRows.length; rIdx++) {
        if (matchedConstructByRowIdx.has(rIdx)) continue;
        const row = parsedRows[rIdx];
        const pulledConstruct = await buildConstructFromNotionRow(row);
        pulledConstructs.push(pulledConstruct);
        pulled++;
        items.push({
          action: "pull",
          constructId: pulledConstruct.id,
          name: pulledConstruct.name,
          notionPageId: row.pageId,
          notionPageUrl: row.pageUrl,
          deepLink: row.deepLink || resolveConstructDeepLink(pulledConstruct),
        });
      }
    }

    return {
      dryRun,
      databaseId: cleanDbId,
      databaseTitle,
      titlePropertyName,
      created,
      updated,
      pulled,
      conflicts,
      ensuredColumns,
      items,
      pulledConstructs,
    };
  }
}
