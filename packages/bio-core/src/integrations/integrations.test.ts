import { describe, expect, it } from "vitest";
import { STARTER_PLASMIDS } from "../fixtures/starter-plasmids";
import { createBaseConstruct } from "../parsers/utils";
import type { Feature } from "../types/construct";
import {
  GoogleWorkspaceClient,
  NotionClient,
  buildCloningPlanNotionPayload,
  buildConstructNotionPayload,
  buildElnNotionPayload,
  createBioProposal,
  extractNotionId,
  markdownToNotionBlocks,
  normalizeNotionCodeLanguage,
  notionBlocksToMarkdown,
  refreshGoogleAccessToken,
  rowsToGoogleSheetsTsv,
  type HttpTransport,
} from "../index";
import { createDefaultFetchTransport } from "./http-helpers";
import { base64ToBytes } from "../parsers/utils";

describe("Notion Integration Hardening", () => {
  const baseConstruct = STARTER_PLASMIDS[0];

  it("never truncates >40 features or >30 primers and splits >99-row tables with continuation headings", () => {
    const features: Feature[] = Array.from({ length: 125 }, (_, i) => ({
      id: `feat-${i}`,
      name: `Feature_${i + 1}`,
      type: "misc_feature",
      strand: i % 2 === 0 ? 1 : -1,
      segments: [{ start: i * 10, end: i * 10 + 8 }],
      color: "#64748B",
    }));
    const primers = Array.from({ length: 110 }, (_, i) => ({
      id: `primer-${i}`,
      name: `Primer_${i + 1}`,
      sequence: "ATGGTGAGCAAGGGCGAGGA",
      strand: 1 as const,
      start: 0,
      end: 20,
      tm: 60.5,
    }));
    const bigConstruct = {
      ...baseConstruct,
      features,
      primers,
    };

    const payload = buildConstructNotionPayload(bigConstruct, { page_id: "page-1" });
    const tables = payload.children.filter((b) => b.type === "table");
    // 1 metadata table + 2 feature tables (99 + 26) + 2 primer tables (99 + 11) = 5 tables
    expect(tables).toHaveLength(5);

    const h3Texts = payload.children
      .filter((b) => b.type === "heading_3")
      .map((b) => {
        const h3 = b.heading_3 as { rich_text: Array<{ text: { content: string } }> };
        return h3.rich_text.map((r) => r.text.content).join("");
      });
    expect(h3Texts).toContain("Annotated Features (part 2)");
    expect(h3Texts).toContain("Bound Primers (part 2)");

    // Ensure every single table has <= 100 children (1 header + <= 99 data rows)
    for (const t of tables) {
      const tbl = t.table as { children: unknown[] };
      expect(tbl.children.length).toBeLessThanOrEqual(100);
    }

    // Verify feature #125 and primer #110 are present
    const serialized = JSON.stringify(payload.children);
    expect(serialized).toContain("Feature_125");
    expect(serialized).toContain("Primer_110");
  });

  it("splits long rich_text cleanly without splitting UTF-16 surrogate pairs or dropping sequences", () => {
    // Place a 2-unit emoji surrogate pair ('🧬') right across index 1989..1990
    const prefix = "A".repeat(1989);
    const longText = `${prefix}🧬${"T".repeat(2500)}`;

    const blocks = markdownToNotionBlocks(longText);
    expect(blocks).toHaveLength(1);
    const para = blocks[0].paragraph as { rich_text: Array<{ text: { content: string } }> };
    expect(para.rich_text.length).toBeGreaterThanOrEqual(3);

    // Every segment <= 1990 and NO lone/unpaired surrogates!
    for (const seg of para.rich_text) {
      const s = seg.text.content;
      expect(s.length).toBeLessThanOrEqual(1990);
      const first = s.charCodeAt(0);
      const last = s.charCodeAt(s.length - 1);
      expect(first >= 0xdc00 && first <= 0xdfff).toBe(false);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
    expect(para.rich_text.map((r) => r.text.content).join("")).toBe(longText);

    // Very long DNA code block (>100k bp) splits across multiple code blocks with zero loss
    const hugeDna = "ATGC".repeat(30_000); // 120,000 bp
    const codeResult = markdownToNotionBlocks("```dna\n" + hugeDna + "\n```");
    expect(codeResult.length).toBeGreaterThanOrEqual(2);
    const rejoined = codeResult
      .map((b) => {
        const c = b.code as { language: string; rich_text: Array<{ text: { content: string } }> };
        expect(c.language).toBe("plain text");
        return c.rich_text.map((r) => r.text.content).join("");
      })
      .join("");
    expect(rejoined).toBe(hugeDna);
  });

  it("maps bio fence languages, closes unclosed code fences, and parses ordered lists", () => {
    expect(normalizeNotionCodeLanguage("dna")).toBe("plain text");
    expect(normalizeNotionCodeLanguage("genbank")).toBe("plain text");
    expect(normalizeNotionCodeLanguage("ts")).toBe("typescript");
    expect(normalizeNotionCodeLanguage("python")).toBe("python");

    const blocks = markdownToNotionBlocks(
      "1. Miniprep colony\n2. Digest with BsaI\n```genbank\nLOCUS pUC19 2686 bp",
    );
    expect(blocks).toHaveLength(3);
    expect(blocks[0].type).toBe("numbered_list_item");
    expect(blocks[1].type).toBe("numbered_list_item");
    expect(blocks[2].type).toBe("code");
    const code = blocks[2].code as { language: string; rich_text: Array<{ text: { content: string } }> };
    expect(code.language).toBe("plain text");
    expect(code.rich_text[0].text.content).toBe("LOCUS pUC19 2686 bp");
  });

  it("resolves database title property dynamically and chunks >1,000 nested blocks + surfaces partial pushPage errors", async () => {
    let capturedPostProps: Record<string, unknown> | undefined;
    const patchCalls: number[] = [];

    const transport: HttpTransport = async (req) => {
      if (req.url.endsWith("/databases/db-custom-1")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            id: "db-custom-1",
            properties: {
              Status: { type: "select" },
              "Plasmid Name": { type: "title" },
            },
          }),
        };
      }
      if (req.url.endsWith("/pages") && req.method === "POST") {
        const body = JSON.parse(req.body ?? "{}") as { properties: Record<string, unknown> };
        capturedPostProps = body.properties;
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ id: "page-abc-123", url: "https://notion.so/pageabc123" }),
        };
      }
      if (req.url.includes("/blocks/page-abc-123/children") && req.method === "PATCH") {
        const body = JSON.parse(req.body ?? "{}") as { children: Array<Record<string, unknown>> };
        patchCalls.push(body.children.length);
        if (patchCalls.length === 2) {
          return { status: 500, ok: false, text: "Simulated Notion outage" };
        }
        return { status: 200, ok: true, text: JSON.stringify({ results: [] }) };
      }
      return { status: 200, ok: true, text: "{}" };
    };

    const client = new NotionClient("ntn_secret", transport, { maxRetries: 0 });
    // Build >2,000 nested blocks by having 2,000 features (21 tables of ~100 rows each = ~2,050 nested blocks -> 3 chunks: 1 POST + 2 PATCHes)
    const manyFeatures: Feature[] = Array.from({ length: 2000 }, (_, i) => ({
      id: `f-${i}`,
      name: `F${i}`,
      type: "misc_feature",
      strand: 1,
      segments: [{ start: i, end: i + 1 }],
      color: "#64748B",
    }));
    const payload = buildConstructNotionPayload(
      { ...baseConstruct, features: manyFeatures },
      { database_id: "db-custom-1" },
    );

    await expect(client.pushPage(payload)).rejects.toThrow(/page-abc-123.*notion\.so\/pageabc123/);
    expect(capturedPostProps).toHaveProperty("Plasmid Name");
    expect(capturedPostProps).not.toHaveProperty("Name");
    expect(patchCalls.length).toBe(2);
  });

  it("retries 429/503 with Retry-After, handles 204 & HTML errors, paginates searchTargets/pullPage, and parses nested tables/child_page", async () => {
    let meAttempts = 0;
    const transport: HttpTransport = async (req) => {
      if (req.url.endsWith("/users/me")) {
        meAttempts++;
        if (meAttempts === 1) {
          return {
            status: 429,
            ok: false,
            text: JSON.stringify({ message: "rate limited" }),
            headers: { "Retry-After": "0.01" },
          };
        }
        if (meAttempts === 2) {
          return { status: 503, ok: false, text: "upstream down" };
        }
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ name: "LabBot", bot: { workspace_name: "BioLab" } }),
        };
      }
      if (req.url.endsWith("/search")) {
        const body = JSON.parse(req.body ?? "{}") as { start_cursor?: string };
        if (!body.start_cursor) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              has_more: true,
              next_cursor: "cur-2",
              results: [
                {
                  id: "11111111-1111-1111-1111-111111111111",
                  object: "database",
                  url: "https://notion.so/db1",
                  title: [{ plain_text: "Plasmids" }],
                  properties: { Construct: { type: "title" } },
                },
              ],
            }),
          };
        }
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            has_more: false,
            results: [
              {
                id: "22222222-2222-2222-2222-222222222222",
                object: "page",
                url: "https://notion.so/p2",
                properties: { title: { type: "title", title: [{ plain_text: "ELN" }] } },
              },
            ],
          }),
        };
      }
      if (req.url.endsWith("/pages/12345678-90ab-cdef-1234-567890abcdef")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            id: "12345678-90ab-cdef-1234-567890abcdef",
            url: "https://notion.so/1234567890abcdef1234567890abcdef",
            properties: { title: { type: "title", title: [{ plain_text: "Pulled Protocol" }] } },
          }),
        };
      }
      if (req.url.includes("/blocks/12345678-90ab-cdef-1234-567890abcdef/children")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            has_more: false,
            results: [
              {
                id: "tbl-1",
                type: "table",
                has_children: true,
                table: { has_column_header: true },
              },
              {
                id: "sub-1",
                type: "child_page",
                has_children: true,
                child_page: { title: "Gel Images" },
              },
            ],
          }),
        };
      }
      if (req.url.includes("/blocks/tbl-1/children")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            has_more: false,
            results: [
              {
                type: "table_row",
                table_row: {
                  cells: [[{ plain_text: "Primer" }], [{ plain_text: "Sequence" }]],
                },
              },
              {
                type: "table_row",
                table_row: {
                  cells: [[{ plain_text: "F1" }], [{ plain_text: "ATGGTGAGCAAGGGCGAGGA" }]],
                },
              },
            ],
          }),
        };
      }
      return { status: 204, ok: true, text: "" };
    };

    const client = new NotionClient("ntn_test", transport, { maxRetries: 3, baseDelayMs: 5 });
    const conn = await client.testConnection();
    expect(conn.workspaceName).toBe("BioLab");
    expect(meAttempts).toBe(3);

    const targets = await client.searchTargets();
    expect(targets).toHaveLength(2);
    expect(targets[0].titlePropertyName).toBe("Construct");

    expect(extractNotionId("https://www.notion.so/My-Lab-1234567890abcdef1234567890abcdef?pvs=4")).toBe(
      "12345678-90ab-cdef-1234-567890abcdef",
    );

    const pulled = await client.pullPage("https://www.notion.so/My-Lab-1234567890abcdef1234567890abcdef?pvs=4");
    expect(pulled.title).toBe("Pulled Protocol");
    expect(pulled.markdown).toContain("| Primer | Sequence |");
    expect(pulled.markdown).toContain("| F1 | ATGGTGAGCAAGGGCGAGGA |");
    expect(pulled.markdown).toContain("Gel Images");

    const htmlClient = new NotionClient(
      "ntn_test",
      async () => ({
        status: 502,
        ok: false,
        text: "<html><head><title>Bad Gateway</title></head><body>Proxy error</body></html>",
      }),
      { maxRetries: 0 },
    );
    await expect(htmlClient.testConnection()).rejects.toThrow(/non-JSON HTML response.*Bad Gateway/);

    // Also test notionBlocksToMarkdown directly with nested list children
    const nestedMd = notionBlocksToMarkdown([
      {
        type: "bulleted_list_item",
        bulleted_list_item: { rich_text: [{ plain_text: "Step 1" }] },
        _children: [
          {
            type: "numbered_list_item",
            numbered_list_item: { rich_text: [{ plain_text: "Substep A" }] },
          },
        ],
      },
    ]);
    expect(nestedMd).toContain("- Step 1");
    expect(nestedMd).toContain("  1. Substep A");
  });

  it("uploads binary PNG maps via 2-step Notion File Upload API without byte corruption", async () => {
    const pngBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80, 0x42,
    ]);
    const calls: Array<{ url: string; method: string; contentType?: string; body?: string; bodyBase64?: string }> = [];

    const transport: HttpTransport = async (req) => {
      calls.push({
        url: req.url,
        method: req.method,
        contentType: req.headers["Content-Type"],
        body: req.body,
        bodyBase64: req.bodyBase64,
      });
      if (req.url.endsWith("/file_uploads") && req.method === "POST") {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ id: "fu-map-123", status: "pending" }),
        };
      }
      if (req.url.endsWith("/file_uploads/fu-map-123/send") && req.method === "POST") {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ id: "fu-map-123", status: "uploaded" }),
        };
      }
      return { status: 404, ok: false, text: "not found" };
    };

    const client = new NotionClient("ntn_upload_tok", transport, { maxRetries: 0 });
    await expect(client.uploadFile("empty.png", "image/png", new Uint8Array(0))).rejects.toThrow(
      /empty file/i,
    );

    const uploaded = await client.uploadFile('pUC19\r\n"map".png', "image/png", pngBytes);
    expect(uploaded).toEqual({ id: "fu-map-123", status: "uploaded" });
    expect(calls).toHaveLength(2);

    const initBody = JSON.parse(calls[0].body ?? "{}") as {
      mode: string;
      filename: string;
      content_type: string;
    };
    expect(initBody).toEqual({
      mode: "single_part",
      filename: "pUC19___map_.png",
      content_type: "image/png",
    });

    const sendCall = calls[1];
    expect(sendCall.body).toBeUndefined();
    expect(sendCall.bodyBase64).toBeTruthy();
    expect(sendCall.contentType).toMatch(/^multipart\/form-data; boundary=pstash_notion_/);

    const rawMultipart = base64ToBytes(sendCall.bodyBase64!);
    const headerMarker = new TextEncoder().encode("\r\n\r\n");
    let headerEnd = -1;
    for (let i = 0; i <= rawMultipart.length - headerMarker.length; i++) {
      if (
        rawMultipart[i] === headerMarker[0] &&
        rawMultipart[i + 1] === headerMarker[1] &&
        rawMultipart[i + 2] === headerMarker[2] &&
        rawMultipart[i + 3] === headerMarker[3]
      ) {
        headerEnd = i + 4;
        break;
      }
    }
    expect(headerEnd).toBeGreaterThan(0);
    const headerText = new TextDecoder().decode(rawMultipart.slice(0, headerEnd));
    expect(headerText).toContain('name="file"; filename="pUC19___map_.png"');
    expect(headerText).toContain("Content-Type: image/png");

    // Raw PNG bytes (including 0x00, 0xFF, 0xFE, 0x80) survive intact inside multipart body
    const extractedFileBytes = rawMultipart.slice(headerEnd, headerEnd + pngBytes.length);
    expect(Array.from(extractedFileBytes)).toEqual(Array.from(pngBytes));

    // Also verify createDefaultFetchTransport forwards bodyBase64 as raw Uint8Array to fetch
    const origFetch = globalThis.fetch;
    let capturedFetchBody: unknown;
    globalThis.fetch = (async (
      _url: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      capturedFetchBody = init?.body;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;
    try {
      const fetchTransport = createDefaultFetchTransport();
      await fetchTransport({
        url: "https://api.notion.com/v1/file_uploads/fu-1/send",
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=abc" },
        bodyBase64: Buffer.from(pngBytes).toString("base64"),
      });
      expect(capturedFetchBody).toBeInstanceOf(Uint8Array);
      expect(Array.from(capturedFetchBody as Uint8Array)).toEqual(Array.from(pngBytes));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("embeds uploaded map image block, clickable pstash:// deep link, verification badge, and lineage in Notion payloads", () => {
    const lineageConstruct = {
      ...baseConstruct,
      history: [
        {
          id: "hist-1",
          timestamp: "2026-12-17T00:00:00.000Z",
          operation: "golden_gate" as const,
          summary: "Assembled reporter",
          parentIds: ["p1", "p2"],
          parentNames: ["pUC19_Backbone", "eGFP_Insert"],
        },
      ],
    };

    const payload = buildConstructNotionPayload(
      lineageConstruct,
      { page_id: "page-1" },
      {
        uploadedMapFileId: "fu-img-99",
        embedViewerUrl: "https://pstash.org/viewer#embed=v1.abc",
        verification: {
          constructId: lineageConstruct.id,
          constructName: lineageConstruct.name,
          constructLength: lineageConstruct.sequence.length,
          verifiedAt: "2026-12-17T00:00:00.000Z",
          passed: true,
          status: "verified",
          coveragePercent: 100,
          coverageIntervals: [],
          alignments: [],
          variants: [],
          impactSummary: {
            missense: 0,
            nonsense: 0,
            frameshift: 0,
            inFrameIndel: 0,
            silent: 0,
            nonCoding: 0,
          },
          summary: "100% match",
        },
      },
    );

    const callout = payload.children[0] as {
      type: string;
      callout: { rich_text: Array<{ text: { content: string; link?: { url: string } } }> };
    };
    expect(callout.type).toBe("callout");
    const calloutLinks = callout.callout.rich_text
      .map((r) => r.text.link?.url)
      .filter((u): u is string => Boolean(u));
    expect(calloutLinks).toContain(
      `pstash://open?construct=${encodeURIComponent(lineageConstruct.name)}&view=split`,
    );
    expect(calloutLinks).toContain("https://pstash.org/viewer#embed=v1.abc");
    const calloutJoined = callout.callout.rich_text.map((r) => r.text.content).join("");
    expect(calloutJoined).toContain("Verified (100.0% cov)");
    expect(calloutJoined).toContain("pUC19_Backbone → eGFP_Insert");

    const imageBlock = payload.children[1] as {
      object: string;
      type: string;
      image: { type: string; file_upload: { id: string }; caption: Array<{ text: { content: string } }> };
    };
    expect(imageBlock.object).toBe("block");
    expect(imageBlock.type).toBe("image");
    expect(imageBlock.image.type).toBe("file_upload");
    expect(imageBlock.image.file_upload.id).toBe("fu-img-99");
    expect(imageBlock.image.caption[0].text.content).toContain(lineageConstruct.name);

    const proposal = createBioProposal({
      title: "Clone eGFP",
      rationale: "Golden Gate kit",
      source: "composer",
      beforeConstruct: null,
      afterConstruct: lineageConstruct,
    });
    const planPayload = buildCloningPlanNotionPayload(proposal, { page_id: "page-1" }, {
      uploadedMapFileId: "fu-plan-1",
    });
    expect(planPayload.children[1].type).toBe("image");
    expect(JSON.stringify(planPayload.children[0])).toContain("pstash://open?construct=");

    const elnPayload = buildElnNotionPayload("Experiment 12", "## Notes\nAll colonies clean.", { page_id: "page-1" }, {
      uploadedMapFileId: "fu-eln-1",
      deepLink: "pstash://open?note=Experiment+12&view=notebook",
    });
    expect(elnPayload.children[0].type).toBe("callout");
    expect(elnPayload.children[1].type).toBe("image");
    expect(JSON.stringify(elnPayload.children[0])).toContain("pstash://open?note=Experiment+12");
  });

  it("performs 2-way Notion database sync: dry-run preview, schema creation, row create with map PNG, in-place update without duplicates, idempotency, pull, and conflicts", async () => {
    const dbId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const dbPropertiesSchema: Record<string, Record<string, unknown>> = {
      Plasmid: { id: "title", type: "title", title: {} },
    };

    interface StoredDbPage {
      id: string;
      url: string;
      last_edited_time: string;
      properties: Record<string, unknown>;
      blocks: Array<Record<string, unknown>>;
    }

    const storedPages = new Map<string, StoredDbPage>();
    storedPages.set("row-remote-only", {
      id: "row-remote-only",
      url: "https://notion.so/rowremote",
      last_edited_time: "2026-12-17T10:00:00.000Z",
      properties: {
        Plasmid: { type: "title", title: [{ plain_text: "pNotionPulled" }] },
        "pStash ID": { type: "rich_text", rich_text: [{ plain_text: "notion-pulled-1" }] },
        "Length (bp)": { type: "number", number: 36 },
        Topology: { type: "select", select: { name: "linear" } },
        Verification: { type: "select", select: { name: "Verified" } },
        Markers: { type: "multi_select", multi_select: [{ name: "KanR" }] },
      },
      blocks: [
        {
          id: "blk-seq-1",
          type: "code",
          code: {
            language: "plain text",
            rich_text: [{ plain_text: "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTG" }],
          },
        },
        {
          id: "blk-note-1",
          type: "paragraph",
          paragraph: {
            rich_text: [{ plain_text: "Pulled directly from wet-lab Notion registry." }],
          },
        },
      ],
    });

    const methodLog: string[] = [];
    let pageCounter = 1;
    let uploadCounter = 1;

    const transport: HttpTransport = async (req) => {
      const urlPath = req.url.replace("https://api.notion.com/v1", "");
      methodLog.push(`${req.method} ${urlPath}`);

      if (urlPath === `/databases/${dbId}` && req.method === "GET") {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            id: dbId,
            title: [{ plain_text: "Lab Plasmid Registry" }],
            properties: dbPropertiesSchema,
          }),
        };
      }
      if (urlPath === `/databases/${dbId}` && req.method === "PATCH") {
        const patch = JSON.parse(req.body ?? "{}") as { properties: Record<string, Record<string, unknown>> };
        for (const [k, v] of Object.entries(patch.properties)) {
          const typeKey = Object.keys(v)[0];
          dbPropertiesSchema[k] = { type: typeKey, ...v };
        }
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ id: dbId, properties: dbPropertiesSchema }),
        };
      }
      if (urlPath === `/databases/${dbId}/query` && req.method === "POST") {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            has_more: false,
            results: Array.from(storedPages.values()).map((p) => ({
              id: p.id,
              url: p.url,
              last_edited_time: p.last_edited_time,
              properties: p.properties,
            })),
          }),
        };
      }
      if (urlPath === "/file_uploads" && req.method === "POST") {
        const id = `fu-${uploadCounter++}`;
        return { status: 200, ok: true, text: JSON.stringify({ id, status: "pending" }) };
      }
      if (urlPath.startsWith("/file_uploads/") && urlPath.endsWith("/send") && req.method === "POST") {
        const id = urlPath.split("/")[2];
        return { status: 200, ok: true, text: JSON.stringify({ id, status: "uploaded" }) };
      }
      if (urlPath === "/pages" && req.method === "POST") {
        const body = JSON.parse(req.body ?? "{}") as {
          properties: Record<string, unknown>;
          children?: Array<Record<string, unknown>>;
        };
        const id = `row-created-${pageCounter++}`;
        const url = `https://notion.so/${id}`;
        storedPages.set(id, {
          id,
          url,
          last_edited_time: "2026-12-17T10:05:00.000Z",
          properties: body.properties,
          blocks: body.children ?? [],
        });
        return { status: 200, ok: true, text: JSON.stringify({ id, url }) };
      }
      if (urlPath.startsWith("/pages/") && req.method === "PATCH") {
        const id = decodeURIComponent(urlPath.replace("/pages/", ""));
        const existing = storedPages.get(id);
        if (!existing) return { status: 404, ok: false, text: "missing page" };
        const body = JSON.parse(req.body ?? "{}") as { properties: Record<string, unknown> };
        existing.properties = { ...existing.properties, ...body.properties };
        return { status: 200, ok: true, text: JSON.stringify({ id, url: existing.url }) };
      }
      const cleanPath = urlPath.split("?")[0];
      if (cleanPath.startsWith("/blocks/") && cleanPath.endsWith("/children") && req.method === "GET") {
        const id = decodeURIComponent(cleanPath.split("/")[2]);
        const existing = storedPages.get(id);
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ has_more: false, results: existing?.blocks ?? [] }),
        };
      }
      if (cleanPath.startsWith("/blocks/") && cleanPath.endsWith("/children") && req.method === "PATCH") {
        const id = decodeURIComponent(cleanPath.split("/")[2]);
        const existing = storedPages.get(id);
        const body = JSON.parse(req.body ?? "{}") as { children: Array<Record<string, unknown>> };
        existing?.blocks.push(...body.children);
        return { status: 200, ok: true, text: JSON.stringify({ results: [] }) };
      }
      return { status: 404, ok: false, text: `Unhandled ${req.method} ${urlPath}` };
    };

    const client = new NotionClient("ntn_sync", transport, { maxRetries: 0 });
    const localConstruct = createBaseConstruct({
      id: "local-puc19",
      name: "pUC19_Local",
      sequence: baseConstruct.sequence,
      topology: "circular",
      updatedAt: "2026-12-17T09:00:00.000Z",
    });

    // 1. Dry-run preview does NOT mutate Notion DB or upload files
    const dryRes = await client.syncConstructsWithNotionDatabase({
      databaseId: dbId,
      constructs: [localConstruct],
      direction: "both",
      dryRun: true,
      createMissingColumns: true,
      renderMapPng: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.titlePropertyName).toBe("Plasmid");
    expect(dryRes.ensuredColumns).toContain("pStash ID");
    expect(dryRes.ensuredColumns).toContain("Deep Link");
    expect(dryRes.created).toBe(1);
    expect(dryRes.pulled).toBe(1);
    expect(dryRes.updated).toBe(0);
    expect(methodLog.some((m) => m.startsWith("PATCH ") || m.startsWith("POST /pages"))).toBe(false);
    expect(methodLog.some((m) => m.includes("file_uploads"))).toBe(false);

    // 2. Apply real 2-way sync (creates missing columns, creates local row w/ PNG map, pulls remote row)
    methodLog.length = 0;
    const applyRes = await client.syncConstructsWithNotionDatabase({
      databaseId: dbId,
      constructs: [localConstruct],
      direction: "both",
      dryRun: false,
      createMissingColumns: true,
      renderMapPng: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    expect(applyRes.dryRun).toBe(false);
    expect(applyRes.created).toBe(1);
    expect(applyRes.pulled).toBe(1);
    expect(applyRes.updated).toBe(0);
    expect(applyRes.ensuredColumns).toHaveLength(9);
    expect(applyRes.pulledConstructs).toHaveLength(1);
    expect(applyRes.pulledConstructs[0].id).toBe("notion-pulled-1");
    expect(applyRes.pulledConstructs[0].sequence).toBe("ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTG");
    expect(applyRes.pulledConstructs[0].description).toContain("Pulled directly");

    const createdRow = storedPages.get("row-created-1");
    expect(createdRow).toBeDefined();
    expect(createdRow!.blocks.some((b) => b.type === "image")).toBe(true);
    expect(storedPages.size).toBe(2);

    // 3. Re-sync with both constructs unchanged -> idempotent (0 created, 0 updated, 0 pulled)
    const syncedVault = [localConstruct, applyRes.pulledConstructs[0]];
    // Align remote row timestamps so it is not falsely treated as edited after sync
    const pulledRemoteRow = storedPages.get("row-remote-only")!;
    pulledRemoteRow.properties["Last Synced"] = { date: { start: new Date(Date.now() + 60_000).toISOString() } };
    pulledRemoteRow.properties["GC %"] = { number: Number(
      ((("ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTG".match(/[GC]/g)?.length ?? 0) / 36) * 100).toFixed(1),
    ) };
    pulledRemoteRow.properties["Deep Link"] = {
      url: "pstash://open?construct=pNotionPulled&view=split",
    };
    pulledRemoteRow.properties["Lineage"] = { rich_text: [] };

    methodLog.length = 0;
    const noopRes = await client.syncConstructsWithNotionDatabase({
      databaseId: dbId,
      constructs: syncedVault,
      direction: "both",
      dryRun: false,
    });
    expect(noopRes.created).toBe(0);
    expect(noopRes.updated).toBe(0);
    expect(noopRes.pulled).toBe(0);
    expect(methodLog.some((m) => m.includes("/pages"))).toBe(false);

    // 4. Modify localConstruct -> updates existing Notion row IN-PLACE via PATCH /pages/{id} with zero duplicates
    const editedLocal = {
      ...localConstruct,
      sequence: `${localConstruct.sequence}ACGTACGT`,
      metadata: {
        ...localConstruct.metadata,
        updatedAt: new Date(Date.now() + 120_000).toISOString(),
        inventory: { ...localConstruct.metadata.inventory, sequenceVerified: "verified" as const },
      },
    };
    methodLog.length = 0;
    const updateRes = await client.syncConstructsWithNotionDatabase({
      databaseId: dbId,
      constructs: [editedLocal, applyRes.pulledConstructs[0]],
      direction: "both",
      dryRun: false,
    });
    expect(updateRes.created).toBe(0);
    expect(updateRes.updated).toBe(1);
    expect(storedPages.size).toBe(2);
    expect(methodLog).toContain("PATCH /pages/row-created-1");
    expect(methodLog).not.toContain("POST /pages");

    // 5. Conflict detection when both remote and local changed after Last Synced
    createdRow!.last_edited_time = new Date(Date.now() + 300_000).toISOString();
    createdRow!.properties["Last Synced"] = { date: { start: new Date(Date.now() + 10_000).toISOString() } };
    const conflictLocal = {
      ...editedLocal,
      sequence: `${editedLocal.sequence}TTTT`,
      metadata: { ...editedLocal.metadata, updatedAt: new Date(Date.now() + 250_000).toISOString() },
    };
    const conflictSkip = await client.syncConstructsWithNotionDatabase({
      databaseId: dbId,
      constructs: [conflictLocal, applyRes.pulledConstructs[0]],
      direction: "both",
      conflictPolicy: "skip",
      dryRun: true,
    });
    expect(conflictSkip.conflicts).toBe(1);
    expect(conflictSkip.items.some((it) => it.action === "conflict")).toBe(true);

    // 6. Paginated /databases/{id}/query + conflictPolicy: "notion_wins"
    let sawStartCursor = false;
    const paginatedTransport: HttpTransport = async (req) => {
      const urlPath = req.url.replace("https://api.notion.com/v1", "").split("?")[0];
      if (urlPath === `/databases/${dbId}/query` && req.method === "POST") {
        const body = JSON.parse(req.body ?? "{}") as { start_cursor?: string };
        if (!body.start_cursor) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              has_more: true,
              next_cursor: "cur-db-2",
              results: [
                {
                  id: createdRow!.id,
                  url: createdRow!.url,
                  last_edited_time: createdRow!.last_edited_time,
                  properties: createdRow!.properties,
                },
              ],
            }),
          };
        }
        sawStartCursor = body.start_cursor === "cur-db-2";
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            has_more: false,
            results: [
              {
                id: pulledRemoteRow.id,
                url: pulledRemoteRow.url,
                last_edited_time: pulledRemoteRow.last_edited_time,
                properties: pulledRemoteRow.properties,
              },
            ],
          }),
        };
      }
      return transport(req);
    };
    const paginatedClient = new NotionClient("ntn_sync", paginatedTransport, { maxRetries: 0 });
    const notionWins = await paginatedClient.syncConstructsWithNotionDatabase({
      databaseId: dbId,
      constructs: [conflictLocal, applyRes.pulledConstructs[0]],
      direction: "both",
      conflictPolicy: "notion_wins",
      dryRun: true,
    });
    expect(sawStartCursor).toBe(true);
    expect(notionWins.conflicts).toBe(1);
    expect(notionWins.pulled).toBe(1);
  });
});

describe("Google Workspace Integration Hardening", () => {
  it("downloads binary files losslessly via bytesBase64 without UTF-8 replacement corruption", async () => {
    const rawBinary = new Uint8Array([0x09, 0x00, 0x00, 0x00, 0x0e, 0xff, 0xfe, 0x80, 0x81, 0x41]);
    const b64 = Buffer.from(rawBinary).toString("base64");

    const client = new GoogleWorkspaceClient("ya29.tok", async () => ({
      status: 200,
      ok: true,
      text: "",
      bytesBase64: b64,
    }));

    const downloaded = await client.downloadDriveFileBytes("file-bin-1");
    expect(Array.from(downloaded)).toEqual(Array.from(rawBinary));
  });

  it("refreshes expired tokens on 401 and provides actionable error when refresh fails", async () => {
    let refreshedCount = 0;
    const transport: HttpTransport = async (req) => {
      if (req.url === "https://oauth2.googleapis.com/token") {
        refreshedCount++;
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            access_token: "ya29.fresh_token",
            expires_in: 3600,
          }),
        };
      }
      if (req.headers.Authorization === "Bearer ya29.expired") {
        return { status: 401, ok: false, text: JSON.stringify({ error: "invalid_token" }) };
      }
      if (req.headers.Authorization === "Bearer ya29.fresh_token") {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ user: { displayName: "Refreshed Scientist", emailAddress: "sci@lab.org" } }),
        };
      }
      return { status: 403, ok: false, text: "forbidden" };
    };

    const gws = new GoogleWorkspaceClient("ya29.expired", transport, {
      onUnauthorizedRefresh: async () => {
        const res = await refreshGoogleAccessToken({
          clientId: "client-123",
          refreshToken: "1//refresh-xyz",
          transport,
        });
        return res.accessToken;
      },
    });
    const info = await gws.testConnection();
    expect(refreshedCount).toBe(1);
    expect(info.emailAddress).toBe("sci@lab.org");

    const noRefreshGws = new GoogleWorkspaceClient(
      "ya29.dead",
      async () => ({ status: 401, ok: false, text: "unauthorized" }),
      { maxRetries: 0 },
    );
    await expect(noRefreshGws.testConnection()).rejects.toThrow(/Re-authenticate.*Settings/i);
  });

  it("uses charset=UTF-8 & CSPRNG boundaries, preserves Unicode filenames, quotes sheet names, blocks formula injection, skips empty appends, paginates Drive/Sheets, parses Docs tables/lists, and reports partial creations", async () => {
    const unicodeConstruct = createBaseConstruct({
      name: "λRed_α_플라스미드",
      sequence: "ATGCGATCGATCGATCGATCGTAA",
      topology: "circular",
    });

    const capturedRequests: Array<{ url: string; method: string; contentType?: string; body?: string }> = [];
    let failStep2 = false;

    const transport: HttpTransport = async (req) => {
      capturedRequests.push({
        url: req.url,
        method: req.method,
        contentType: req.headers["Content-Type"],
        body: req.body,
      });

      if (req.url.includes("/upload/drive/v3/files")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ id: "drive-u-1", name: `${unicodeConstruct.name}.pstash.json` }),
        };
      }
      if (req.url.includes("/drive/v3/files?") && req.method === "GET") {
        if (!req.url.includes("pageToken=next-p2")) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              nextPageToken: "next-p2",
              files: [{ id: "f1", name: "p1.dna", mimeType: "application/octet-stream" }],
            }),
          };
        }
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            files: [{ id: "f2", name: "p2.gb", mimeType: "text/plain" }],
          }),
        };
      }
      if (req.url.endsWith("/v4/spreadsheets") && req.method === "POST") {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            spreadsheetId: "sheet-xyz",
            spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-xyz/edit",
          }),
        };
      }
      if (req.url.includes("/v4/spreadsheets/sheet-xyz/values/") && req.method === "PUT") {
        if (failStep2) {
          return { status: 500, ok: false, text: "sheet write failed" };
        }
        return { status: 200, ok: true, text: JSON.stringify({ updatedRows: 2 }) };
      }
      if (req.url.includes("/v4/spreadsheets/sheet-big/values/") && req.method === "GET") {
        if (req.url.includes("A1%3AZ1000") || req.url.includes("A1:Z1000")) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              values: Array.from({ length: 1000 }, (_, i) => [`Row_${i + 1}`]),
            }),
          };
        }
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ values: [["Row_1001"], ["Row_1002"]] }),
        };
      }
      if (req.url.includes("/v1/documents/doc-rich")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            documentId: "doc-rich",
            title: "Rich Lab Doc",
            lists: {
              "list-ord": {
                listProperties: { nestingLevels: [{ glyphType: "DECIMAL" }] },
              },
              "list-bul": {
                listProperties: { nestingLevels: [{ glyphType: "GLYPH_TYPE_UNSPECIFIED" }] },
              },
            },
            body: {
              content: [
                {
                  paragraph: {
                    paragraphStyle: { namedStyleType: "HEADING_1" },
                    elements: [{ textRun: { content: "Gibson Protocol\n" } }],
                  },
                },
                {
                  paragraph: {
                    bullet: { listId: "list-ord", nestingLevel: 0 },
                    elements: [{ textRun: { content: "Mix fragments\n" } }],
                  },
                },
                {
                  paragraph: {
                    bullet: { listId: "list-bul", nestingLevel: 1 },
                    elements: [{ textRun: { content: "Addgene #52961\n" } }],
                  },
                },
                {
                  table: {
                    tableRows: [
                      {
                        tableCells: [
                          { content: [{ paragraph: { elements: [{ textRun: { content: "Primer" } }] } }] },
                          { content: [{ paragraph: { elements: [{ textRun: { content: "Seq" } }] } }] },
                        ],
                      },
                      {
                        tableCells: [
                          { content: [{ paragraph: { elements: [{ textRun: { content: "P1" } }] } }] },
                          { content: [{ paragraph: { elements: [{ textRun: { content: "ATGCGTACGTACGTACGTAC" } }] } }] },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          }),
        };
      }
      if (req.url.endsWith("/v1/presentations") && req.method === "POST") {
        return { status: 200, ok: true, text: JSON.stringify({ presentationId: "pres-999" }) };
      }
      if (req.url.includes("/v1/presentations/pres-999:batchUpdate")) {
        return { status: 500, ok: false, text: "batchUpdate failed" };
      }
      return { status: 200, ok: true, text: "{}" };
    };

    const gws = new GoogleWorkspaceClient("ya29.tok", transport, { maxRetries: 0 });

    // 1. Multipart UTF-8 + non-ASCII filename + safe boundary
    await gws.uploadConstructToDrive(unicodeConstruct, { format: "pstash" });
    const uploadReq = capturedRequests.find((r) => r.url.includes("/upload/drive/v3/files"));
    expect(uploadReq?.body).toContain("λRed_α_플라스미드.pstash.json");
    expect(uploadReq?.body).toContain("Content-Type: application/json; charset=UTF-8");

    // 2. Paginated listDriveFiles
    const driveFiles = await gws.listDriveFiles();
    expect(driveFiles.map((f) => f.id)).toEqual(["f1", "f2"]);

    // 3. Sheets quoted sheet name + default RAW valueInputOption + skip empty append
    await gws.createGoogleSheet("My Registry", "Lab's Plasmids", [["=IMPORTXML()", "-5.2"]]);
    const sheetPut = capturedRequests.find((r) => r.method === "PUT");
    expect(sheetPut?.url).toContain(encodeURIComponent("'Lab''s Plasmids'!A1"));
    expect(sheetPut?.url).toContain("valueInputOption=RAW");

    const reqCountBeforeEmptyAppend = capturedRequests.length;
    const emptyAppend = await gws.appendGoogleSheetRows("sheet-xyz", "My Sheet!A1", []);
    expect(emptyAppend.updatedRows).toBe(0);
    expect(capturedRequests.length).toBe(reqCountBeforeEmptyAppend);

    // 4. TSV formula neutralization
    const tsv = rowsToGoogleSheetsTsv([["=HYPERLINK()", "-1+1", "-12.5", "@cmd", "pUC19"]]);
    expect(tsv).toBe("'=HYPERLINK()\t'-1+1\t-12.5\t'@cmd\tpUC19");

    // 5. Paginated Sheets read (>1,000 rows)
    const bigRows = await gws.readGoogleSheetRows("sheet-big", "Plasmids!A:Z");
    expect(bigRows).toHaveLength(1002);

    // 6. Google Docs pull parses headings, ordered/unordered lists, and tables
    const doc = await gws.pullGoogleDoc("doc-rich");
    expect(doc.markdown).toContain("# Gibson Protocol");
    expect(doc.markdown).toContain("1. Mix fragments");
    expect(doc.markdown).toContain("  - Addgene #52961");
    expect(doc.markdown).toContain("| Primer | Seq |");
    expect(doc.markdown).toContain("| P1 | ATGCGTACGTACGTACGTAC |");
    expect(doc.extracted.addgeneIds).toEqual(["52961"]);

    // 7. Partial creation errors surface created ID/URL
    failStep2 = true;
    await expect(
      gws.createGoogleSheet("My Registry", "Plasmids", [["Col1"]]),
    ).rejects.toThrow(/sheet-xyz.*spreadsheets\/d\/sheet-xyz/);

    await expect(
      gws.createGoogleSlidesDeck("Deck", unicodeConstruct),
    ).rejects.toThrow(/pres-999.*presentation\/d\/pres-999/);
  });
});
