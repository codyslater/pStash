/**
 * Notion Lab Notebook & Plasmid Registry Integration (`@pstash/bio-core`).
 *
 * Supports two modes:
 * 1. Live Notion REST API (`2022-06-28`) via pluggable `HttpTransport`
 *    (native Node fetch in MCP/CLI, Tauri Rust proxy in Desktop, mocked in tests):
 *    - Test token & workspace connection
 *    - Search shared Notion Pages & Databases
 *    - Push Constructs (to Database or Page), ELN Lab Notes, Cloning Proposals, and Colony Triage Reports
 *      with automatic >100-block pagination chunking
 *    - Pull Notion Lab Notebook pages back into pStash Markdown + auto-extract DNA/primers/Addgene IDs
 * 2. Zero-Auth Instant Mode:
 *    - Export crisp Notion-flavored Markdown (callouts, tables, checklists, code blocks) ready to paste
 */

import type {
  Construct,
  VerificationReport,
} from "../types/index";

export interface ElnNoteInput {
  id?: string;
  title: string;
  content: string;
}
import type { BioProposal } from "../ai/bio-compiler";
import type { WetLabTriageReport } from "../ai/wetlab-triage";
import { extractProtocolEntities, type ExtractedProtocolEntities } from "../ai/wetlab-triage";
import { gcContent } from "../sequence/iupac";

export const NOTION_API_BASE = "https://api.notion.com/v1";
export const NOTION_API_VERSION = "2022-06-28";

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
}

export type HttpTransport = (req: HttpTransportRequest) => Promise<HttpTransportResponse>;

export interface NotionTargetSummary {
  id: string;
  object: "page" | "database";
  title: string;
  url: string;
  lastEditedTime?: string;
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

function richText(content: string, annotations?: { bold?: boolean; code?: boolean; italic?: boolean }) {
  // Notion limits each rich_text segment to 2,000 chars
  const safe = content.slice(0, 1990);
  return {
    type: "text",
    text: { content: safe },
    ...(annotations ? { annotations } : {}),
  };
}

function headingBlock(level: 1 | 2 | 3, text: string): NotionBlock {
  const key = `heading_${level}`;
  return {
    object: "block",
    type: key,
    [key]: { rich_text: [richText(text)] },
  };
}

function paragraphBlock(text: string): NotionBlock {
  return {
    object: "block",
    type: "paragraph",
    paragraph: { rich_text: [richText(text)] },
  };
}

function bulletBlock(text: string): NotionBlock {
  return {
    object: "block",
    type: "bulleted_list_item",
    bulleted_list_item: { rich_text: [richText(text)] },
  };
}

function todoBlock(text: string, checked = false): NotionBlock {
  return {
    object: "block",
    type: "to_do",
    to_do: { rich_text: [richText(text)], checked },
  };
}

function calloutBlock(text: string, emoji = "🧬"): NotionBlock {
  return {
    object: "block",
    type: "callout",
    callout: {
      rich_text: [richText(text)],
      icon: { type: "emoji", emoji },
    },
  };
}

function codeBlock(code: string, language = "plain text"): NotionBlock {
  return {
    object: "block",
    type: "code",
    code: {
      rich_text: [richText(code)],
      language,
    },
  };
}

function dividerBlock(): NotionBlock {
  return { object: "block", type: "divider", divider: {} };
}

function tableBlock(headers: string[], rows: string[][]): NotionBlock {
  const width = headers.length;
  const allRows = [headers, ...rows.slice(0, 40)].map((cells) => ({
    object: "block",
    type: "table_row",
    table_row: {
      cells: Array.from({ length: width }, (_, i) => [richText(cells[i] ?? "")]),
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
        blocks.push(codeBlock(codeLines.join("\n"), codeLang));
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
        blocks.push(tableBlock(headers, dataRows));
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
      blocks.push(todoBlock(trimmed.replace(/^-\s+\[[ xX]\]\s+/, ""), checked));
    } else if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      blocks.push(bulletBlock(trimmed.slice(2)));
    } else if (trimmed.startsWith("> ")) {
      blocks.push(calloutBlock(trimmed.slice(2), "💡"));
    } else {
      blocks.push(paragraphBlock(trimmed));
    }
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
    calloutBlock(
      `${construct.name} · ${construct.sequence.length.toLocaleString()} bp ${construct.topology} · GC ${gc.toFixed(1)}% · ${construct.features.length} features · ${verBadge}`,
      "🧬",
    ),
    headingBlock(2, "Construct Metadata"),
    tableBlock(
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
    ),
  ];

  if (construct.features.length > 0) {
    blocks.push(headingBlock(2, `Annotated Features (${construct.features.length})`));
    blocks.push(
      tableBlock(
        ["Feature", "Type", "Strand", "Range (bp)", "Length"],
        construct.features.slice(0, 40).map((f) => {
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
      ),
    );
  }

  if (construct.primers.length > 0) {
    blocks.push(headingBlock(2, `Bound Primers (${construct.primers.length})`));
    blocks.push(
      tableBlock(
        ["Name", "Sequence (5'→3')", "Length", "Tm"],
        construct.primers.slice(0, 30).map((p) => [
          p.name,
          p.sequence,
          `${p.sequence.length} nt`,
          p.tm ? `${p.tm.toFixed(1)} °C` : "—",
        ]),
      ),
    );
  }

  if (construct.description) {
    blocks.push(headingBlock(2, "Notes"));
    blocks.push(...markdownToNotionBlocks(construct.description));
  }

  const properties: Record<string, unknown> = {
    [titleProp]: { title: [richText(construct.name)] },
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
    calloutBlock(
      `${proposal.title} · Bio-Compiler: ${proposal.verification.verdict.toUpperCase()} (${proposal.verification.summaryBadges.join(" · ")})`,
      proposal.verification.verdict === "verified" ? "✅" : "⚠️",
    ),
    paragraphBlock(proposal.rationale),
  ];

  if (proposal.planSteps && proposal.planSteps.length > 0) {
    blocks.push(headingBlock(2, "Cloning Execution Plan"));
    for (const step of proposal.planSteps) {
      blocks.push(todoBlock(`${step.title} — ${step.detail}`, step.status === "completed"));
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
      tableBlock(
        ["Name", "Sequence (5'→3')", "Length", "Tm", "Scale"],
        proposal.primerOrders.map((p) => [
          p.name,
          p.sequence,
          `${p.length} nt`,
          p.tm ? `${p.tm.toFixed(1)} °C` : "—",
          p.scale,
        ]),
      ),
    );
  }

  if (proposal.diagnosticGel) {
    blocks.push(headingBlock(2, "Diagnostic Restriction Digest"));
    blocks.push(calloutBlock(proposal.diagnosticGel.note, "🧪"));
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
      [titleProp]: { title: [richText(proposal.title)] },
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
      [titleProp]: { title: [richText(title)] },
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

function notionBlocksToMarkdown(blocks: Array<Record<string, unknown>>): string {
  const lines: string[] = [];
  for (const block of blocks) {
    const type = String(block.type ?? "");
    const data = block[type] as
      | { rich_text?: Array<{ plain_text?: string }>; checked?: boolean; language?: string }
      | undefined;
    const text = (data?.rich_text ?? []).map((r) => r.plain_text ?? "").join("");
    if (type === "heading_1") lines.push(`# ${text}`);
    else if (type === "heading_2") lines.push(`## ${text}`);
    else if (type === "heading_3") lines.push(`### ${text}`);
    else if (type === "bulleted_list_item") lines.push(`- ${text}`);
    else if (type === "numbered_list_item") lines.push(`1. ${text}`);
    else if (type === "to_do") lines.push(`- [${data?.checked ? "x" : " "}] ${text}`);
    else if (type === "callout" || type === "quote") lines.push(`> ${text}`);
    else if (type === "code") lines.push(`\`\`\`${data?.language ?? ""}\n${text}\n\`\`\``);
    else if (type === "divider") lines.push("---");
    else if (text) lines.push(text);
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

  constructor(token: string, transport?: HttpTransport) {
    this.token = token.trim();
    this.transport = transport ?? defaultFetchTransport();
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
    const res = await this.transport({
      url: `${NOTION_API_BASE}${endpoint}`,
      method,
      headers: this.headers(),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      throw new Error(`Notion API ${res.status}: ${res.text.slice(0, 300)}`);
    }
    return JSON.parse(res.text) as T;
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
    const data = await this.requestJson<{ results?: Array<Record<string, unknown>> }>(
      "/search",
      "POST",
      {
        ...(query ? { query } : {}),
        page_size: 25,
        sort: { direction: "descending", timestamp: "last_edited_time" },
      },
    );
    return (data.results ?? []).map((item) => ({
      id: String(item.id ?? ""),
      object: item.object === "database" ? "database" : "page",
      title: extractNotionTitle(item),
      url: String(item.url ?? ""),
      lastEditedTime:
        typeof item.last_edited_time === "string" ? item.last_edited_time : undefined,
    }));
  }

  async pushPage(payload: NotionPagePayload): Promise<NotionPagePushResult> {
    const firstChunk = payload.children.slice(0, 95);
    const created = await this.requestJson<{ id: string; url?: string }>("/pages", "POST", {
      parent: payload.parent,
      ...(payload.iconEmoji ? { icon: { type: "emoji", emoji: payload.iconEmoji } } : {}),
      properties: payload.properties,
      children: firstChunk,
    });

    // Append any remaining blocks in chunks of 95 (Notion API limit is 100/request)
    for (let offset = 95; offset < payload.children.length; offset += 95) {
      const chunk = payload.children.slice(offset, offset + 95);
      await this.requestJson(`/blocks/${created.id}/children`, "PATCH", {
        children: chunk,
      });
    }

    return {
      id: created.id,
      url: created.url ?? `https://www.notion.so/${created.id.replace(/-/g, "")}`,
      title: payload.title,
      blockCount: payload.children.length,
    };
  }

  async pullPage(pageId: string): Promise<NotionPulledPage> {
    const cleanId = pageId.trim();
    const page = await this.requestJson<Record<string, unknown>>(`/pages/${cleanId}`, "GET");
    const children = await this.requestJson<{ results?: Array<Record<string, unknown>> }>(
      `/blocks/${cleanId}/children?page_size=100`,
      "GET",
    );
    const title = extractNotionTitle(page);
    const markdown = notionBlocksToMarkdown(children.results ?? []);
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
    const payload = buildElnNotionPayload(note.title, note.content, parent);
    return this.pushPage(payload);
  }

  async pushTriageReport(
    report: WetLabTriageReport,
    parent: { page_id: string } | { database_id: string },
  ): Promise<NotionPagePushResult> {
    const title = `Colony Verification Triage (${report.createdAt.slice(0, 10)}) — ${report.cleanCount}/${report.colonies.length} Clean`;
    const payload = buildElnNotionPayload(title, report.elnMarkdown, parent);
    return this.pushPage(payload);
  }
}
