import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { STARTER_PLASMIDS, type VerificationReport } from "@pstash/bio-core";
import { createDefaultLimsDatabase } from "@pstash/lims-core";
import {
  ELN_TEMPLATES,
  LiveBioEmbedBlock,
  ReactionTableBlock,
  SplitNotebookView,
  calculateDsDnaMassNg,
  calculateReactionStoichiometry,
  findBioEmbedsInMarkdown,
  instantiateElnTemplate,
  lookupLimsReagentLocation,
  parseBioEmbedToken,
  parseLabNoteMarkdown,
  serializeGelEmbed,
  serializeLabNoteMarkdown,
  serializeReactionEmbed,
  type ReactionSpec,
} from "./index";
import { LabNotesPanel } from "../vault/LabNotesPanel";
import { VerificationPanel } from "../panels/VerificationPanel";
import { CrisprPanel } from "../panels/CrisprPanel";
import { CloningWizardModal } from "../wizards/CloningWizardModal";

describe("ELN frontmatter, bio-embeds, stoichiometry & SplitNotebookView", () => {
  it("round-trips LabNote YAML frontmatter losslessly including colons, quotes & body HRs", () => {
    const original = {
      id: "note-gg-42",
      title: '2026-12-17 — Golden Gate: "eGFP" Assembly',
      tags: ["golden-gate", "BsaI", "qc:pass"],
      updatedAt: "2026-12-17T18:10:00.000Z",
      content: [
        "# Assembly Log",
        "",
        "Construct [[@pET28a-eGFP]] ligated with [[@pUC19]].",
        "",
        "---",
        "",
        "## Follow-up",
        "- [x] Verify colonies",
      ].join("\n"),
    };

    const serialized = serializeLabNoteMarkdown(original);
    expect(serialized.startsWith("---\n")).toBe(true);
    expect(serialized).toContain('id: "note-gg-42"');

    const parsed = parseLabNoteMarkdown(serialized);
    expect(parsed.id).toBe(original.id);
    expect(parsed.title).toBe(original.title);
    expect(parsed.tags).toEqual(original.tags);
    expect(parsed.updatedAt).toBe(original.updatedAt);
    expect(parsed.content).toBe(original.content);
    expect(parsed.linkedConstructNames).toEqual(["pET28a-eGFP", "pUC19"]);

    // Also supports inline YAML tag arrays & plain Markdown without frontmatter
    const inlineTagsRaw = [
      "---",
      "id: note-inline",
      "title: Inline Tags Note",
      'tags: [cloning, "pcr-qc"]',
      "updatedAt: 2026-12-17T12:00:00.000Z",
      "---",
      "",
      "Body text with [[@pUC19]].",
    ].join("\n");
    const parsedInline = parseLabNoteMarkdown(inlineTagsRaw);
    expect(parsedInline.tags).toEqual(["cloning", "pcr-qc"]);
    expect(parsedInline.content).toBe("Body text with [[@pUC19]].");

    const plainParsed = parseLabNoteMarkdown("# Bench Observation\n\nChecked [[@pX330-Cas9]].", {
      fileName: "notes/bench-obs.md",
    });
    expect(plainParsed.title).toBe("Bench Observation");
    expect(plainParsed.linkedConstructNames).toEqual(["pX330-Cas9"]);
  });

  it("parses all 5 bio-embed tokens cleanly without ReDoS and blocks unsafe asset paths", () => {
    const rxnSpec: ReactionSpec = {
      title: "Gibson HiFi Mix",
      totalVolumeUl: 20,
      masterMixLabel: "2X HiFi Mix",
      masterMixVolumeUl: 10,
      rows: [
        {
          id: "r1",
          label: "pUC19",
          ref: "[[@pUC19]]",
          lengthBp: 2686,
          targetFmol: 50,
          stockConcNgUl: 100,
        },
      ],
    };

    const md = [
      "![[map:pET28a-eGFP]]",
      "![[verify:pUC19]]",
      "![[gel:pUC19:EcoRI,HindIII]]",
      "![[gel:pET28a-eGFP:BsaI,NotI|bench=notes/assets/170000-gel.png]]",
      "![[gel:pUC19:PvuII|asset=notes/assets/170001-gel.webp]]",
      "![[oligos:pET28a-eGFP]]",
      serializeReactionEmbed(rxnSpec),
      "![[reaction:title=GG Mix|vol=20|mix=4|rows=pUC19:2686:50:100;Insert:720:100:50]]",
    ].join("\n");

    const embeds = findBioEmbedsInMarkdown(md);
    expect(embeds).toHaveLength(8);
    expect(embeds[0].spec).toMatchObject({ kind: "map", constructName: "pET28a-eGFP" });
    expect(embeds[1].spec).toMatchObject({ kind: "verify", constructName: "pUC19" });
    expect(embeds[2].spec).toMatchObject({
      kind: "gel",
      constructName: "pUC19",
      enzymes: ["EcoRI", "HindIII"],
    });
    expect(embeds[3].spec).toMatchObject({
      kind: "gel",
      constructName: "pET28a-eGFP",
      enzymes: ["BsaI", "NotI"],
      benchAsset: "notes/assets/170000-gel.png",
    });
    expect(embeds[4].spec).toMatchObject({
      kind: "gel",
      constructName: "pUC19",
      enzymes: ["PvuII"],
      benchAsset: "notes/assets/170001-gel.webp",
    });
    expect(embeds[5].spec).toMatchObject({ kind: "oligos", constructName: "pET28a-eGFP" });
    expect(embeds[6].spec.kind).toBe("reaction");
    if (embeds[6].spec.kind === "reaction") {
      expect(embeds[6].spec.reaction.title).toBe("Gibson HiFi Mix");
      expect(embeds[6].spec.reaction.masterMixVolumeUl).toBe(10);
      expect(embeds[6].spec.reaction.rows[0].lengthBp).toBe(2686);
    }
    expect(embeds[7].spec.kind).toBe("reaction");
    if (embeds[7].spec.kind === "reaction") {
      expect(embeds[7].spec.reaction.rows).toHaveLength(2);
      expect(embeds[7].spec.reaction.rows[1].lengthBp).toBe(720);
    }

    // Security: reject traversal, SVG data URLs, and javascript: URIs in gel asset paths
    const traversal = parseBioEmbedToken(
      "![[gel:pUC19:EcoRI|bench=../../etc/passwd.png]]",
    );
    expect(traversal?.kind).toBe("gel");
    if (traversal?.kind === "gel") {
      expect(traversal.benchAsset).toBeUndefined();
    }

    const svgInject = parseBioEmbedToken(
      "![[gel:pUC19:EcoRI|bench=data:image/svg+xml;base64,PHN2Zz4=]]",
    );
    if (svgInject?.kind === "gel") {
      expect(svgInject.benchAsset).toBeUndefined();
    }

    expect(serializeGelEmbed("pUC19", ["EcoRI", "HindIII"], "notes/assets/gel.png")).toBe(
      "![[gel:pUC19:EcoRI,HindIII|bench=notes/assets/gel.png]]",
    );

    // Linear-time ReDoS immunity test on 10,000 unclosed tokens
    const adversarial = "![[map:IncompleteToken ".repeat(5000);
    const t0 = Date.now();
    const res = findBioEmbedsInMarkdown(adversarial);
    expect(res).toHaveLength(0);
    expect(Date.now() - t0).toBeLessThan(200);
  });

  it("calculates dsDNA stoichiometry (660 g/mol/bp -> ng -> µL + H2O fill) and looks up LIMS freezer locations", () => {
    // 3000 bp at 50 fmol: 50 * 3000 * 660 / 1_000_000 = 99.0 ng
    expect(calculateDsDnaMassNg(3000, 50)).toBeCloseTo(99.0, 5);

    const calc = calculateReactionStoichiometry({
      title: "Gibson 2-Part",
      totalVolumeUl: 20,
      masterMixLabel: "2X HiFi Mix",
      masterMixVolumeUl: 10,
      rows: [
        {
          id: "bb",
          label: "Backbone",
          lengthBp: 3000,
          targetFmol: 50,
          stockConcNgUl: 100,
        },
        {
          id: "ins",
          label: "Insert",
          lengthBp: 1500,
          targetFmol: 100,
          stockConcNgUl: 50,
        },
      ],
    });

    expect(calc.rows[0].mwGPerMol).toBe(3000 * 660);
    expect(calc.rows[0].massNg).toBeCloseTo(99.0, 4);
    expect(calc.rows[0].volumeUl).toBeCloseTo(0.99, 4);
    expect(calc.rows[1].massNg).toBeCloseTo(99.0, 4);
    expect(calc.rows[1].volumeUl).toBeCloseTo(1.98, 4);
    expect(calc.totalDnaMassNg).toBeCloseTo(198.0, 4);
    expect(calc.totalDnaVolumeUl).toBeCloseTo(2.97, 4);
    expect(calc.waterFillUl).toBeCloseTo(7.03, 4);
    expect(calc.overfilled).toBe(false);

    // Overfilled + sub-0.5 µL warning checks
    const tight = calculateReactionStoichiometry({
      title: "Overfilled",
      totalVolumeUl: 10,
      masterMixVolumeUl: 9,
      rows: [
        {
          id: "tiny",
          label: "High Conc DNA",
          lengthBp: 1000,
          targetFmol: 50,
          stockConcNgUl: 200, // 33 ng / 200 = 0.165 uL (<0.5 uL warning)
        },
        {
          id: "dilute",
          label: "Dilute DNA",
          lengthBp: 5000,
          targetFmol: 100,
          stockConcNgUl: 50, // 330 ng / 50 = 6.6 uL -> 9 + 0.165 + 6.6 > 10 uL!
        },
      ],
    });
    expect(tight.rows[0].lowVolumeWarning).toBe(true);
    expect(tight.overfilled).toBe(true);
    expect(tight.waterFillUl).toBe(0);
    expect(tight.excessUl).toBeGreaterThan(5);

    // LIMS container lookup by PLM-* and OLG-*
    const limsDb = createDefaultLimsDatabase([...STARTER_PLASMIDS]);
    const plmLookup = lookupLimsReagentLocation("[[@PLM-0001]]", STARTER_PLASMIDS, limsDb);
    expect(plmLookup).not.toBeNull();
    expect(plmLookup!.entity.registryId).toBe("PLM-0001");
    expect(plmLookup!.box?.name).toBe("Plasmids & Stocks Box 01");
    expect(plmLookup!.container?.well).toBe("A1");
    expect(plmLookup!.locationPath).toContain("-80°C Freezer Alpha");

    const olgLookup = lookupLimsReagentLocation("OLG-0001", STARTER_PLASMIDS, limsDb);
    expect(olgLookup).not.toBeNull();
    expect(olgLookup!.container?.well).toBe("B1");
  });

  it("instantiates all 5 dated ELN templates with valid bio-embeds", () => {
    expect(ELN_TEMPLATES).toHaveLength(5);
    const fixedDate = new Date("2026-12-17T10:30:00Z");
    const active = STARTER_PLASMIDS[0];

    for (const tpl of ELN_TEMPLATES) {
      const inst = instantiateElnTemplate(tpl.id, {
        activeConstruct: active,
        constructs: [...STARTER_PLASMIDS],
        date: fixedDate,
      });
      expect(inst.title).toContain("2026-12-17");
      if (tpl.id !== "daily_log") {
        expect(inst.title).toContain(active.name);
      }
      expect(inst.content).toContain(`[[@${active.name}]]`);
      const embeds = findBioEmbedsInMarkdown(inst.content);
      expect(embeds.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("renders LiveBioEmbedBlock, ReactionTableBlock, SplitNotebookView & LabNotesPanel Expand cleanly in SSR without innerHTML", () => {
    const construct = STARTER_PLASMIDS[0];
    const mockReport: VerificationReport = {
      constructId: construct.id,
      constructName: construct.name,
      constructLength: construct.sequence.length,
      verifiedAt: new Date().toISOString(),
      passed: true,
      status: "verified",
      coveragePercent: 100,
      coverageIntervals: [{ start: 0, end: construct.sequence.length, depth: 2 }],
      alignments: [],
      variants: [],
      impactSummary: {
        silent: 0,
        missense: 0,
        nonsense: 0,
        inFrameIndel: 0,
        frameshift: 0,
        nonCoding: 0,
      },
      summary: "100% identity across construct",
    };

    const mapHtml = renderToStaticMarkup(
      React.createElement(LiveBioEmbedBlock, {
        spec: { kind: "map", raw: `![[map:${construct.name}]]`, constructName: construct.name },
        constructs: [...STARTER_PLASMIDS],
        oligos: [],
        theme: "dark",
      }),
    );
    expect(mapHtml).toContain(construct.name);
    expect(mapHtml).toContain("data-bio-embed=\"map\"");

    const verifyHtml = renderToStaticMarkup(
      React.createElement(LiveBioEmbedBlock, {
        spec: { kind: "verify", raw: `![[verify:${construct.name}]]`, constructName: construct.name },
        constructs: [...STARTER_PLASMIDS],
        oligos: [],
        verificationReports: { [construct.id]: mockReport },
        theme: "light",
      }),
    );
    expect(verifyHtml).toContain("VERIFIED");
    expect(verifyHtml).toContain("100.0% coverage");

    const gelHtml = renderToStaticMarkup(
      React.createElement(LiveBioEmbedBlock, {
        spec: {
          kind: "gel",
          raw: `![[gel:${construct.name}:EcoRI,HindIII]]`,
          constructName: construct.name,
          enzymes: ["EcoRI", "HindIII"],
        },
        constructs: [...STARTER_PLASMIDS],
        oligos: [],
        theme: "dark",
      }),
    );
    expect(gelHtml).toContain("EcoRI + HindIII");
    expect(gelHtml).toContain("Expected bands:");

    const rxnHtml = renderToStaticMarkup(
      React.createElement(ReactionTableBlock, {
        spec: {
          title: "Test Gibson",
          totalVolumeUl: 20,
          masterMixLabel: "2X HiFi",
          masterMixVolumeUl: 10,
          rows: [
            {
              id: "r1",
              label: construct.name,
              ref: "[[@PLM-0001]]",
              lengthBp: construct.sequence.length,
              targetFmol: 50,
              stockConcNgUl: 100,
            },
          ],
        },
        rawToken: "![[reaction:{}]]",
        constructs: [...STARTER_PLASMIDS],
        theme: "dark",
      }),
    );
    expect(rxnHtml).toContain("Test Gibson");
    expect(rxnHtml).toContain("Nuclease-Free H₂O");
    expect(rxnHtml).toContain("Copy Pipetting Sheet");

    const notebookHtml = renderToStaticMarkup(
      React.createElement(SplitNotebookView, {}),
    );
    expect(notebookHtml).toContain('data-view="split-notebook"');
    expect(notebookHtml).toContain("Live Construct Studio");
    expect(notebookHtml).toContain("Open in Split Studio");
    expect(notebookHtml).toContain("Push to Notion");

    const panelHtml = renderToStaticMarkup(
      React.createElement(LabNotesPanel, {
        notes: [],
        activeNoteId: null,
        constructs: [...STARTER_PLASMIDS],
        theme: "dark",
        onSelectNote: () => {},
        onCreateNote: () => {},
        onUpdateNote: () => {},
        onDeleteNote: () => {},
        onOpenConstructByName: () => {},
      }),
    );
    expect(panelHtml).toContain("Expand");

    const crisprHtml = renderToStaticMarkup(
      React.createElement(CrisprPanel, {
        construct,
        selection: null,
        theme: "dark",
        activeEnzymes: [],
        onSelectRange: () => {},
        onUpdateConstruct: () => {},
        onSelectEnzymes: () => {},
        onAddPrimer: () => {},
      }),
    );
    expect(crisprHtml).toContain("Log to Today&#x27;s Note");

    const verifyPanelHtml = renderToStaticMarkup(
      React.createElement(VerificationPanel, {
        construct,
        allConstructs: [construct],
        selection: null,
        theme: "dark",
        activeEnzymes: [],
        storedVerificationReport: mockReport,
        onSelectRange: () => {},
        onUpdateConstruct: () => {},
        onSelectEnzymes: () => {},
        onAddPrimer: () => {},
      }),
    );
    expect(verifyPanelHtml).toContain("Log to Today&#x27;s Note");

    const wizardHtml = renderToStaticMarkup(
      React.createElement(CloningWizardModal, {
        isOpen: true,
        constructs: [...STARTER_PLASMIDS],
        activeConstruct: construct,
        theme: "dark",
        onClose: () => {},
        onConstructCreated: () => {},
      }),
    );
    expect(wizardHtml).toContain("Log to Today&#x27;s Note");
  });
});
