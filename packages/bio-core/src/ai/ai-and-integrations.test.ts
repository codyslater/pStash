import { describe, expect, it } from "vitest";
import {
  STARTER_PLASMIDS,
  GoogleWorkspaceClient,
  NotionClient,
  buildCloningPlanNotionPayload,
  buildColonyTriageSheetRows,
  buildConstructNotionPayload,
  buildGoogleDocHtml,
  buildOligoSheetRows,
  buildPlasmidSheetRows,
  composeCloningPlan,
  createBioProposal,
  diagnoseConstruct,
  executeSelectionIntent,
  exportConstructNotionMarkdown,
  extractProtocolEntities,
  markdownToNotionBlocks,
  rowsToGoogleSheetsTsv,
  triageLabDrop,
  verifyProposal,
  type Construct,
  type HttpTransport,
} from "../index";

describe("AI-Native Bio-Core Engine (Diagnostics, Bio-Compiler, Composer, Triage)", () => {
  const gfpConstruct = STARTER_PLASMIDS[0];
  const secondConstruct = STARTER_PLASMIDS[1] ?? STARTER_PLASMIDS[0];

  it("diagnoseConstruct catches frameshift, premature stop, internal BsaI, and circular duplicates", () => {
    // Craft a CDS containing a premature stop + BsaI site (GGTCTC) + non-divisible-by-3 length
    const badCds = "ATGGTGAGCAAGGGCGAGGGTCTCTAACTGAA"; // 32 bp (frameshift + BsaI + internal TAA)
    const testConstruct: Construct = {
      ...gfpConstruct,
      id: "diag-test-1",
      name: "pBadTest",
      sequence: badCds + "A".repeat(300),
      features: [
        {
          id: "f-bad",
          name: "BrokenCDS",
          type: "CDS",
          strand: 1,
          segments: [{ start: 0, end: badCds.length }],
          color: "#10B981",
        },
      ],
    };

    const dupRotated: Construct = {
      ...testConstruct,
      id: "diag-test-dup",
      name: "pBadTest_Rotated",
      sequence: testConstruct.sequence.slice(50) + testConstruct.sequence.slice(0, 50),
    };

    const summary = diagnoseConstruct(testConstruct, {
      vaultConstructs: [testConstruct, dupRotated],
    });

    const codes = summary.diagnostics.map((d) => d.code);
    expect(codes).toContain("CDS_FRAMESHIFT_LENGTH");
    expect(codes).toContain("CDS_PREMATURE_STOP");
    expect(codes).toContain("INTERNAL_TYPE_IIS_SITE");
    expect(codes).toContain("EXACT_VAULT_DUPLICATE");
    expect(summary.errors).toBeGreaterThanOrEqual(2);
    expect(summary.diagnostics.find((d) => d.code === "INTERNAL_TYPE_IIS_SITE")?.quickFix?.kind).toBe(
      "domesticate_silent",
    );
  });

  it("Bio-Compiler verifies silent edits and rejects frameshift/protein-breaking mutations with repairPrompt", () => {
    const cleanCds = "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCTCGATGCGCTAA";
    const before: Construct = {
      ...gfpConstruct,
      id: "bc-before",
      name: "pCompilerTest",
      sequence: cleanCds + "CCCCCCCCCC",
      features: [
        {
          id: "f-cds",
          name: "TestORF",
          type: "CDS",
          strand: 1,
          segments: [{ start: 0, end: cleanCds.length }],
          color: "#3B82F6",
        },
      ],
    };

    // Introduce 1-bp deletion inside CDS -> frameshift!
    const broken: Construct = {
      ...before,
      sequence: before.sequence.slice(0, 12) + before.sequence.slice(13),
      features: [
        {
          ...before.features[0],
          segments: [{ start: 0, end: cleanCds.length - 1 }],
        },
      ],
    };

    const failed = verifyProposal(before, broken, {
      preserveProteinIdentity: true,
      noNewFrameshiftsOrStops: true,
    });
    expect(failed.verdict).toBe("failed");
    expect(failed.repairPrompt).toBeTruthy();
    expect(failed.repairPrompt).toContain("Bio-Compiler rejected");

    // Inline silent domestication -> passes with 100% protein identity
    const domRes = executeSelectionIntent("domesticate BsaI", before, null);
    expect(domRes.kind).toBe("proposal");
    expect(domRes.proposal?.verification.verdict).toBe("verified");
    expect(domRes.proposal?.verification.summaryBadges).toContain("100% Protein Identity");
  });

  it("Inline AI executes tag insertion, primer design, and CRISPR design deterministically", () => {
    const tagRes = executeSelectionIntent("insert 6xHis-TEV tag", gfpConstruct, {
      start: 0,
      end: 30,
    });
    expect(tagRes.kind).toBe("proposal");
    expect(tagRes.proposal?.afterConstruct.sequence.length).toBe(gfpConstruct.sequence.length + 39);

    const pcrRes = executeSelectionIntent("design PCR primers", gfpConstruct, {
      start: 100,
      end: 600,
    });
    expect(pcrRes.kind).toBe("analysis");
    expect(pcrRes.primers?.length).toBe(2);

    const crisprRes = executeSelectionIntent("design SpCas9 CRISPR guides", gfpConstruct, {
      start: 100,
      end: 700,
    });
    expect(crisprRes.kind).toBe("analysis");
    expect((crisprRes.guides?.length ?? 0) > 0).toBe(true);
  });

  it("Cloning Composer generates a verified multi-step Gibson/Golden Gate cloning kit with diagnostic gel", () => {
    const result = composeCloningPlan({
      prompt: `Clone into ${gfpConstruct.name} via Gibson with N-term 6xHis-TEV`,
      vaultConstructs: [gfpConstruct, secondConstruct],
      activeConstructId: gfpConstruct.id,
      freezerOligos: [],
    });
    expect(result.ok).toBe(true);
    expect(result.proposal).toBeDefined();
    expect(result.proposal?.planSteps?.length).toBeGreaterThanOrEqual(3);
    expect(result.proposal?.afterConstruct.sequence.length).toBeGreaterThan(gfpConstruct.sequence.length);
  });

  it("Wet-Lab Drop Triage matches FASTA/protocol files against vault and extracts Addgene IDs & oligos", () => {
    const rotated =
      gfpConstruct.sequence.slice(250) + gfpConstruct.sequence.slice(0, 250);
    const report = triageLabDrop(
      [
        {
          fileName: "colony_01.fasta",
          text: `>colony_01_read\n${rotated}\n`,
        },
        {
          fileName: "gel_2026_12_16.png",
        },
        {
          fileName: "cloning_notes.md",
          text: "Ordered Addgene #52961 and Addgene #12260.\nF_primer\tATGGTGAGCAAGGGCGAGGAGCTGTT\nUse BsaI and EcoRI.",
        },
      ],
      [gfpConstruct, secondConstruct],
    );

    expect(report.colonies.length).toBe(1);
    expect(report.colonies[0].matchedConstructId).toBe(gfpConstruct.id);
    expect(report.colonies[0].verdict).toBe("clean");
    expect(report.gelImageNames).toEqual(["gel_2026_12_16.png"]);
    expect(report.extracted.addgeneIds).toEqual(["52961", "12260"]);
    expect(report.extracted.extractedOligos.length).toBe(1);
    expect(report.extracted.mentionedEnzymes).toContain("BsaI");
    expect(report.elnMarkdown).toContain("PASS (Clean)");

    const entities = extractProtocolEntities("Check Addgene #42230 with BsmBI");
    expect(entities.addgeneIds).toEqual(["42230"]);
    expect(entities.mentionedEnzymes).toContain("BsmBI");
  });
});

describe("Notion & Google Workspace Integrations", () => {
  const gfpConstruct = STARTER_PLASMIDS[0];

  it("Notion builders & NotionClient push chunked blocks and pull ELN pages cleanly", async () => {
    const blocks = markdownToNotionBlocks(
      "# Experiment 42\n- [x] Run Golden Gate\n> 99.4% fidelity\n| A | B |\n|---|---|\n| 1 | 2 |\n```dna\nATGCGT\n```",
    );
    expect(blocks.length).toBe(5);

    const payload = buildConstructNotionPayload(gfpConstruct, { database_id: "db-123" });
    expect(payload.children.length).toBeGreaterThanOrEqual(3);

    const proposal = createBioProposal({
      title: "Test Proposal",
      rationale: "Verified edit",
      source: "composer",
      beforeConstruct: null,
      afterConstruct: gfpConstruct,
    });
    const planPayload = buildCloningPlanNotionPayload(proposal, { page_id: "page-1" });
    expect(planPayload.title).toBe("Test Proposal");

    const md = exportConstructNotionMarkdown(gfpConstruct);
    expect(md).toContain(gfpConstruct.name);

    const calls: string[] = [];
    const mockTransport: HttpTransport = async (req) => {
      calls.push(`${req.method} ${req.url}`);
      if (req.url.endsWith("/users/me")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ name: "pStash Bot", bot: { workspace_name: "Lee Lab" } }),
        };
      }
      if (req.url.endsWith("/pages")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ id: "page-999", url: "https://notion.so/page999" }),
        };
      }
      if (req.url.includes("/pages/page-999") && !req.url.includes("children")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            id: "page-999",
            url: "https://notion.so/page999",
            properties: { title: { type: "title", title: [{ plain_text: "Lab Notebook #7" }] } },
          }),
        };
      }
      if (req.url.includes("/blocks/page-999/children")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            results: [
              {
                type: "paragraph",
                paragraph: {
                  rich_text: [{ plain_text: "Clone Addgene #52961 with ATGGTGAGCAAGGGCGAGGAGCTG" }],
                },
              },
            ],
          }),
        };
      }
      return { status: 200, ok: true, text: JSON.stringify({ results: [] }) };
    };

    const notion = new NotionClient("secret_test_token", mockTransport);
    const conn = await notion.testConnection();
    expect(conn.workspaceName).toBe("Lee Lab");

    const pushed = await notion.pushPage(payload);
    expect(pushed.id).toBe("page-999");

    const pulled = await notion.pullPage("page-999");
    expect(pulled.title).toBe("Lab Notebook #7");
    expect(pulled.extracted.addgeneIds).toEqual(["52961"]);
    expect(pulled.extracted.extractedOligos.length).toBe(1);
    expect(calls.length).toBeGreaterThanOrEqual(4);
  });

  it("Google Workspace builders & client handle Drive, Docs, Sheets, and Slides", async () => {
    const plasmidRows = buildPlasmidSheetRows([gfpConstruct]);
    expect(plasmidRows.length).toBe(2);
    expect(rowsToGoogleSheetsTsv(plasmidRows)).toContain(gfpConstruct.name);

    const oligoRows = buildOligoSheetRows([
      {
        name: "GFP_F",
        sequence: "ATGGTGAGCAAGGGCGAGGAG",
        length: 21,
        scale: "25nm",
        purification: "STD",
        tm: 62.5,
      },
    ]);
    expect(oligoRows.length).toBe(2);

    const triageRows = buildColonyTriageSheetRows({
      createdAt: "2026-12-16T00:00:00Z",
      totalFiles: 1,
      colonies: [],
      extracted: { addgeneIds: [], extractedOligos: [], mentionedEnzymes: [] },
      gelImageNames: [],
      cleanCount: 0,
      mutantCount: 0,
      elnMarkdown: "",
    });
    expect(triageRows[0][0]).toBe("File / Colony");

    const docHtml = buildGoogleDocHtml({
      title: "Cloning Plan",
      construct: gfpConstruct,
      markdownBody: "# Protocol\n- Step 1",
    });
    expect(docHtml).toContain("<h1>Cloning Plan</h1>");

    const mockTransport: HttpTransport = async (req) => {
      if (req.url.includes("/drive/v3/about")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ user: { displayName: "James Lee", emailAddress: "james@lab.org" } }),
        };
      }
      if (req.url.includes("/upload/drive/v3/files")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            id: "gdrive-file-1",
            name: "test.pstash.json",
            mimeType: "application/json",
            webViewLink: "https://drive.google.com/file/d/gdrive-file-1/view",
          }),
        };
      }
      if (req.url.includes("/v4/spreadsheets") && req.method === "POST") {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            spreadsheetId: "sheet-1",
            spreadsheetUrl: "https://docs.google.com/spreadsheets/d/sheet-1/edit",
          }),
        };
      }
      if (req.url.includes("/v4/spreadsheets") && req.method === "PUT") {
        return { status: 200, ok: true, text: JSON.stringify({ updatedRows: 2 }) };
      }
      if (req.url.includes("/v1/documents/doc-1")) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            documentId: "doc-1",
            title: "Lab Protocol",
            body: {
              content: [
                {
                  paragraph: {
                    elements: [{ textRun: { content: "Use Addgene #99999 and primer ATGCGTACGTACGTACGTAC" } }],
                  },
                },
              ],
            },
          }),
        };
      }
      if (req.url.includes("/v1/presentations")) {
        return { status: 200, ok: true, text: JSON.stringify({ presentationId: "slide-1" }) };
      }
      return { status: 200, ok: true, text: JSON.stringify({ files: [] }) };
    };

    const gws = new GoogleWorkspaceClient("ya29.test-token", mockTransport);
    const user = await gws.testConnection();
    expect(user.displayName).toBe("James Lee");

    const uploaded = await gws.uploadConstructToDrive(gfpConstruct, { format: "pstash" });
    expect(uploaded.id).toBe("gdrive-file-1");

    const doc = await gws.createGoogleDoc({ title: "Lab Protocol", html: docHtml });
    expect(doc.documentId).toBe("gdrive-file-1");

    const pulledDoc = await gws.pullGoogleDoc("doc-1");
    expect(pulledDoc.extracted.addgeneIds).toEqual(["99999"]);

    const sheet = await gws.createGoogleSheet("Plasmid Registry", "Plasmids", plasmidRows);
    expect(sheet.spreadsheetId).toBe("sheet-1");

    const slides = await gws.createGoogleSlidesDeck("Lab Meeting", gfpConstruct);
    expect(slides.presentationId).toBe("slide-1");
  });
});
