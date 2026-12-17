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
  text: { content: string };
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
): RichTextSegment[] {
  if (!content) {
    return [
      {
        type: "text",
        text: { content: "" },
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
      text: { content: content.slice(offset, nextEnd) },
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

/**
 * Build a Notion Page or Database row payload for a pStash Plasmid / Construct.
 */
export function buildConstructNotionPayload(
  construct: Construct,
  parent: { page_id: string } | { database_id: string },
  options: {
    verification?: VerificationReport | null;
    titlePropertyName?: string;
  } = {},
): NotionPagePayload {
  const gc = construct.moleculeType === "protein" ? 0 : gcContent(construct.sequence);
  const titleProp = options.titlePropertyName ?? ("database_id" in parent ? "Name" : "title");
  const verBadge = options.verification
    ? options.verification.passed
      ? `Verified (${options.verification.coveragePercent.toFixed(1)}% cov)`
      : `Discrepancies (${options.verification.variants.length})`
    : "Unverified";

  const blocks: NotionBlock[] = [
    ...calloutBlocks(
      `${construct.name} · ${construct.sequence.length.toLocaleString()} bp ${construct.topology} · GC ${gc.toFixed(1)}% · ${construct.features.length} features · ${verBadge}`,
      "🧬",
    ),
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
        ["pStash Deep Link", `pstash://open?id=${encodeURIComponent(construct.id)}`],
      ],
      "Construct Metadata",
    ),
  ];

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
  titlePropertyName?: string,
): NotionPagePayload {
  const titleProp = titlePropertyName ?? ("database_id" in parent ? "Name" : "title");
  const blocks: NotionBlock[] = [
    ...calloutBlocks(
      `${proposal.title} · Bio-Compiler: ${proposal.verification.verdict.toUpperCase()} (${proposal.verification.summaryBadges.join(" · ")})`,
      proposal.verification.verdict === "verified" ? "✅" : "⚠️",
    ),
    ...paragraphBlocks(proposal.rationale),
  ];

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
  titlePropertyName?: string,
): NotionPagePayload {
  const titleProp = titlePropertyName ?? ("database_id" in parent ? "Name" : "title");
  return {
    parent,
    title,
    iconEmoji: "📓",
    properties: {
      [titleProp]: { title: richTextSegments(title, undefined, 10) },
    },
    children: markdownToNotionBlocks(markdownBody),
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
    const t = (item.title as Array<{ plain_text?: string }>)
      .map((r) => r.plain_text ?? "")
      .join("")
      .trim();
    if (t) return t;
  }
  // Page properties
  const props = item.properties as Record<string, { type?: string; title?: Array<{ plain_text?: string }> }> | undefined;
  if (props) {
    for (const prop of Object.values(props)) {
      if (prop?.type === "title" && Array.isArray(prop.title)) {
        const t = prop.title
          .map((r) => r.plain_text ?? "")
          .join("")
          .trim();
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
}
