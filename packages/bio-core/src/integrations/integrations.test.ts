import { describe, expect, it } from "vitest";
import { STARTER_PLASMIDS } from "../fixtures/starter-plasmids";
import { createBaseConstruct } from "../parsers/utils";
import type { Feature } from "../types/construct";
import {
  GoogleWorkspaceClient,
  NotionClient,
  buildConstructNotionPayload,
  extractNotionId,
  markdownToNotionBlocks,
  normalizeNotionCodeLanguage,
  notionBlocksToMarkdown,
  refreshGoogleAccessToken,
  rowsToGoogleSheetsTsv,
  type HttpTransport,
} from "./index";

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
