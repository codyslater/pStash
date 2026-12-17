import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  STARTER_PLASMIDS,
  type Construct,
  type Primer,
} from "@pstash/bio-core";
import { createDefaultLimsDatabase } from "@pstash/lims-core";
import {
  LeftSidebarRail,
  SUPPORTED_IMPORT_EXTENSIONS,
  extractLinkedConstructNames,
  formatBpLength,
  resolveVerificationStatus,
  type LabNote,
} from "./index";

const noop = () => {};

function makeFixtureConstructs(): Construct[] {
  return STARTER_PLASMIDS.map((c, idx) => ({
    ...c,
    metadata: {
      ...c.metadata,
      tags: idx === 0 ? ["cloning", "high-copy"] : ["expression"],
      inventory: {
        ...c.metadata.inventory,
        resistance: idx === 0 ? ["AmpR"] : ["KanR"],
        sequenceVerified:
          idx === 0 ? "verified" : idx === 1 ? "mismatches" : "unverified",
      },
    },
  }));
}

describe("vault helpers & LeftSidebarRail rendering", () => {
  it("extracts unique [[@ConstructName]] wikilinks cleanly", () => {
    const md = [
      "Cloned insert from [[@pET28a-eGFP]] into [[@pUC19]].",
      "Re-verified [[@pET28a-eGFP]] and [[@pX330-Cas9]] after miniprep.",
    ].join("\n");
    expect(extractLinkedConstructNames(md)).toEqual([
      "pET28a-eGFP",
      "pUC19",
      "pX330-Cas9",
    ]);
  });

  it("derives verification status from inventory or alignments fallback", () => {
    const base = STARTER_PLASMIDS[0];
    const unverified: Construct = {
      ...base,
      alignments: [],
      metadata: { ...base.metadata, inventory: {} },
    };
    expect(resolveVerificationStatus(unverified)).toBe("unverified");

    const fromPassingAlign: Construct = {
      ...unverified,
      alignments: [
        {
          id: "a1",
          readName: "read1.ab1",
          readFormat: "ab1",
          strand: 1,
          refStart: 0,
          refEnd: 500,
          alignedLength: 500,
          identityPercent: 100,
          variants: [],
          passed: true,
          createdAt: new Date().toISOString(),
        },
      ],
    };
    expect(resolveVerificationStatus(fromPassingAlign)).toBe("verified");
  });

  it("formats bp/nt/aa lengths accurately", () => {
    const puc19 = STARTER_PLASMIDS[0];
    expect(formatBpLength(puc19)).toBe(`${puc19.sequence.length.toLocaleString()} bp`);
    expect(SUPPORTED_IMPORT_EXTENSIONS).toContain(".dna");
    expect(SUPPORTED_IMPORT_EXTENSIONS).toContain(".pstash.json");
    expect(SUPPORTED_IMPORT_EXTENSIONS).toContain(".geneious");
    expect(SUPPORTED_IMPORT_EXTENSIONS).toContain(".ab1");
    expect(SUPPORTED_IMPORT_EXTENSIONS).toContain(".zip");
  });

  it("renders VaultExplorer in dark and light themes with constructs, badges, and migration CTA", () => {
    const constructs = makeFixtureConstructs();
    for (const theme of ["dark", "light"] as const) {
      const html = renderToStaticMarkup(
        <LeftSidebarRail
          activeTab="vault"
          onTabChange={noop}
          constructs={constructs}
          activeConstructId={constructs[0].id}
          oligos={[]}
          notes={[]}
          activeNoteId={null}
          theme={theme}
          onSelectConstruct={noop}
          onImportFiles={noop}
          onCreateConstruct={noop}
          onDeleteConstruct={noop}
          onExportConstruct={noop}
          onOpenMigrationWizard={noop}
          onAddOligo={noop}
          onDeleteOligo={noop}
          onSelectNote={noop}
          onCreateNote={noop}
          onUpdateNote={noop}
          onDeleteNote={noop}
          onOpenConstructByName={noop}
        />,
      );
      expect(html).toContain(constructs[0].name);
      expect(html).toContain(formatBpLength(constructs[0]));
      expect(html).toContain("AmpR");
      expect(html).toContain("Migrate from SnapGene / Benchling / ApE");
      expect(html).toContain("Filter constructs, tags, resistance...");
    }
  });

  it("renders OligoLibraryPanel with live Q5 Tm, GC%, dimer warning, and matching construct badge", () => {
    const constructs = makeFixtureConstructs();
    const anchorSeq = constructs[0].sequence.slice(20, 42);
    const oligos: Primer[] = [
      {
        id: "o1",
        name: "oCG_anchor_F",
        sequence: anchorSeq,
        start: 20,
        end: 42,
        strand: 1,
      },
      {
        id: "o2",
        name: "oCG_palindromic_dimer",
        sequence: "GCGCGCGCATATGCGCGCGC",
        start: 0,
        end: 20,
        strand: 1,
      },
    ];

    const html = renderToStaticMarkup(
      <LeftSidebarRail
        activeTab="oligos"
        onTabChange={noop}
        constructs={constructs}
        activeConstructId={constructs[0].id}
        oligos={oligos}
        notes={[]}
        activeNoteId={null}
        theme="dark"
        onSelectConstruct={noop}
        onImportFiles={noop}
        onCreateConstruct={noop}
        onDeleteConstruct={noop}
        onExportConstruct={noop}
        onOpenMigrationWizard={noop}
        onAddOligo={noop}
        onDeleteOligo={noop}
        onSelectNote={noop}
        onCreateNote={noop}
        onUpdateNote={noop}
        onDeleteNote={noop}
        onOpenConstructByName={noop}
      />,
    );

    expect(html).toContain("oCG_anchor_F");
    expect(html).toContain("Q5 ");
    expect(html).toContain("°C");
    expect(html).toContain(constructs[0].name);
    expect(html).toContain("3&#x27; Dimer");
  });

  it("renders LabNotesPanel Markdown preview with clickable [[@ConstructName]] plasmid pills", () => {
    const constructs = makeFixtureConstructs();
    const notes: LabNote[] = [
      {
        id: "n1",
        title: "Golden Gate Assembly Log",
        content: `## Summary\nAssembled [[@${constructs[0].name}]] and checked [[@${constructs[1].name}]] vs [[@MissingPlasmid]].`,
        tags: ["cloning", "eln"],
        updatedAt: new Date().toISOString(),
      },
    ];

    const html = renderToStaticMarkup(
      <LeftSidebarRail
        activeTab="notes"
        onTabChange={noop}
        constructs={constructs}
        activeConstructId={constructs[0].id}
        oligos={[]}
        notes={notes}
        activeNoteId="n1"
        theme="light"
        onSelectConstruct={noop}
        onImportFiles={noop}
        onCreateConstruct={noop}
        onDeleteConstruct={noop}
        onExportConstruct={noop}
        onOpenMigrationWizard={noop}
        onAddOligo={noop}
        onDeleteOligo={noop}
        onSelectNote={noop}
        onCreateNote={noop}
        onUpdateNote={noop}
        onDeleteNote={noop}
        onOpenConstructByName={noop}
      />,
    );

    expect(html).toContain("Golden Gate Assembly Log");
    expect(html).toContain(constructs[0].name);
    expect(html).toContain(formatBpLength(constructs[0]));
    expect(html).toContain(constructs[1].name);
    expect(html).toContain("MissingPlasmid");
    expect(html).toContain("Insert Plasmid");
  });

  it("allows only https:, http:, and mailto: schemes in LabNotesPanel markdown links", () => {
    const constructs = makeFixtureConstructs();
    const notes: LabNote[] = [
      {
        id: "n-links",
        title: "Link Validation",
        content:
          "[Addgene](https://www.addgene.org/42230/) · [Lab](http://example.org/proto) · [Email](mailto:pi@lab.org) · [XSS](javascript:alert(1)) · [Data](data:text/html,hi)",
        tags: [],
        updatedAt: new Date().toISOString(),
      },
    ];

    const html = renderToStaticMarkup(
      <LeftSidebarRail
        activeTab="notes"
        onTabChange={noop}
        constructs={constructs}
        activeConstructId={constructs[0].id}
        oligos={[]}
        notes={notes}
        activeNoteId="n-links"
        theme="dark"
        onSelectConstruct={noop}
        onImportFiles={noop}
        onCreateConstruct={noop}
        onDeleteConstruct={noop}
        onExportConstruct={noop}
        onOpenMigrationWizard={noop}
        onAddOligo={noop}
        onDeleteOligo={noop}
        onSelectNote={noop}
        onCreateNote={noop}
        onUpdateNote={noop}
        onDeleteNote={noop}
        onOpenConstructByName={noop}
      />,
    );

    expect(html).toContain('href="https://www.addgene.org/42230/"');
    expect(html).toContain('href="http://example.org/proto"');
    expect(html).toContain('href="mailto:pi@lab.org"');
    expect(html).not.toContain("href=\"javascript:");
    expect(html).not.toContain("href=\"data:");
  });

  it("renders LIMS Registry strain and primer pills alongside construct wikilinks in LabNotesPanel (Issue #1)", () => {
    const constructs = makeFixtureConstructs();
    const limsDb = createDefaultLimsDatabase(constructs);
    const registryEntities = limsDb.listEntities();
    const strain = registryEntities.find((e) => e.prefix === "STR");
    const oligo = registryEntities.find((e) => e.prefix === "OLG");
    expect(strain?.registryId).toBe("STR-0001");
    expect(oligo?.registryId).toBe("OLG-0001");

    const notes: LabNote[] = [
      {
        id: "n-lims",
        title: "Transformation & Colony PCR",
        content: `Transformed [[@${constructs[0].name}]] into [[@STR-0001]] and screened with [[@OLG-0001]].`,
        tags: ["transformation", "lims"],
        updatedAt: new Date().toISOString(),
      },
    ];

    const html = renderToStaticMarkup(
      <LeftSidebarRail
        activeTab="notes"
        onTabChange={noop}
        constructs={constructs}
        activeConstructId={constructs[0].id}
        oligos={[]}
        notes={notes}
        activeNoteId="n-lims"
        theme="dark"
        onSelectConstruct={noop}
        onImportFiles={noop}
        onCreateConstruct={noop}
        onDeleteConstruct={noop}
        onExportConstruct={noop}
        onOpenMigrationWizard={noop}
        onAddOligo={noop}
        onDeleteOligo={noop}
        onSelectNote={noop}
        onCreateNote={noop}
        onUpdateNote={noop}
        onDeleteNote={noop}
        onOpenConstructByName={noop}
        registryEntities={registryEntities}
        onOpenRegistryEntity={noop}
      />,
    );

    expect(html).toContain(constructs[0].name);
    expect(html).toContain("STR-0001");
    expect(html).toContain("NEB 5-alpha Competent E. coli");
    expect(html).toContain("OLG-0001");
    expect(html).toContain("M13-F (-20)");
    expect(html).toContain("in LIMS Registry");
    expect(html).toContain("Linked Constructs &amp; Registry");
  });
});
