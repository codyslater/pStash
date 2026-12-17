import { describe, expect, it } from "vitest";
import {
  PET28A_EGFP_CONSTRUCT,
  PUC19_CONSTRUCT,
} from "../fixtures/starter-plasmids";
import { simulateAgaroseGel } from "../enzymes/gel";
import type { PrimerOrderEntry } from "../types/cloning";
import {
  assignWellCoordinates,
  exportCircularMapSvg,
  exportGelSvg,
  exportLinearMapSvg,
  exportPrimerOrder,
  generateBenchProtocol,
} from "./index";

describe("Publication SVG Exporters (svg-map.ts)", () => {
  it("generates valid circular plasmid map SVG in light and dark themes with features, enzyme labels, and scale bar", () => {
    const lightSvg = exportCircularMapSvg(PUC19_CONSTRUCT, {
      theme: "light",
      enzymes: ["EcoRI", "HindIII", "BamHI", "PstI"],
    });

    expect(lightSvg.startsWith("<svg ")).toBe(true);
    expect(lightSvg.endsWith("</svg>")).toBe(true);
    expect(lightSvg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(lightSvg).toContain('data-theme="light"');
    expect(lightSvg).toContain("pUC19");
    expect(lightSvg).toContain("2,686 bp");
    expect(lightSvg).toContain("AmpR");
    expect(lightSvg).toContain("ori");
    expect(lightSvg).toContain("EcoRI");
    expect(lightSvg).toContain("HindIII");
    expect(lightSvg).toContain('class="scale-bar"');

    const darkSvg = exportCircularMapSvg(PUC19_CONSTRUCT, {
      theme: "dark",
      enzymes: ["EcoRI", "HindIII"],
    });
    expect(darkSvg).toContain('data-theme="dark"');
    expect(darkSvg).toContain("#0B1120");
    expect(darkSvg).toContain("pUC19");
  });

  it("generates valid linear construct map SVG with directional arrows, enzyme ticks, and themes", () => {
    const svg = exportLinearMapSvg(PET28A_EGFP_CONSTRUCT, {
      theme: "dark",
      enzymes: ["NdeI", "BamHI", "EcoRI", "XhoI"],
    });

    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg.endsWith("</svg>")).toBe(true);
    expect(svg).toContain('data-theme="dark"');
    expect(svg).toContain("pET28a-eGFP");
    expect(svg).toContain("6,052 bp");
    expect(svg).toContain("<polygon");
    expect(svg).toContain("eGFP");
    expect(svg).toContain("KanR");
    expect(svg).toContain("BamHI");
  });

  it("generates valid virtual agarose gel SVG in dark UV glow and light print themes", () => {
    const gel = simulateAgaroseGel(
      [
        { label: "pUC19 Uncut", kind: "undigested", construct: PUC19_CONSTRUCT },
        {
          label: "pUC19 PvuII",
          kind: "digest",
          construct: PUC19_CONSTRUCT,
          enzymes: ["PvuII"],
        },
        {
          label: "eGFP PCR",
          kind: "pcr",
          bandSizesBp: [720],
        },
      ],
      { agarosePercent: 1.0, voltageV: 100, runTimeMin: 45 },
    );

    const darkGel = exportGelSvg(gel, { theme: "dark", title: "Diagnostic Digest" });
    expect(darkGel.startsWith("<svg ")).toBe(true);
    expect(darkGel.endsWith("</svg>")).toBe(true);
    expect(darkGel).toContain('id="gel-glow"');
    expect(darkGel).toContain("Diagnostic Digest");
    expect(darkGel).toContain("pUC19 PvuII");
    expect(darkGel).toContain("1.0% agarose");

    const lightGel = exportGelSvg(gel, { theme: "light" });
    expect(lightGel).toContain('data-theme="light"');
    expect(lightGel).not.toContain('id="gel-glow"');
  });

  it("uses native/publication default fonts (no Inter/JetBrains Mono) and supports custom fontSans/fontMono", () => {
    const defaultSvg = exportCircularMapSvg(PUC19_CONSTRUCT, { theme: "light" });
    expect(defaultSvg).toContain("Helvetica Neue");
    expect(defaultSvg).toContain("SF Mono");
    expect(defaultSvg).not.toContain("Inter");
    expect(defaultSvg).not.toContain("JetBrains Mono");

    const customSvg = exportLinearMapSvg(PUC19_CONSTRUCT, {
      fontSans: '"IBM Plex Sans", sans-serif',
      fontMono: '"IBM Plex Mono", monospace',
    });
    expect(customSvg).toContain("IBM Plex Sans");
    expect(customSvg).toContain("IBM Plex Mono");
  });
});

describe("Primer Order Exporters (primer-orders.ts)", () => {
  const sampleOrders: PrimerOrderEntry[] = [
    {
      name: "eGFP_BsaI_F",
      sequence: "TTACGGTCTCAGGAGATGGTGAGCAAGGGCGAG",
      length: 33,
      scale: "25nm",
      purification: "STD",
      tm: 63.4,
      gcPercent: 57.6,
      notes: "Golden Gate forward primer",
    },
    {
      name: "eGFP_BsaI_R",
      sequence: "TTACGGTCTCAAGTACTTGTACAGCTCGTCCAT",
      length: 33,
      scale: "25nm",
      purification: "STD",
      tm: 62.1,
      gcPercent: 48.5,
      notes: "Golden Gate reverse primer, 3' overhang TACT",
    },
  ];

  it("exports IDT Bulk TSV/CSV, IDT 96-well Plate CSV, Twist CSV, and GenScript CSV", () => {
    const idtTsv = exportPrimerOrder(sampleOrders, "idt_bulk_tsv");
    expect(idtTsv.split("\n")).toHaveLength(3);
    expect(idtTsv.split("\n")[0]).toBe("Name\tSequence\tScale\tPurification");
    expect(idtTsv).toContain("eGFP_BsaI_F\tTTACGGTCTCAGGAGATGGTGAGCAAGGGCGAG\t25nm\tSTD");

    const idtCsv = exportPrimerOrder(sampleOrders, "idt_bulk_csv");
    expect(idtCsv.split("\n")[0]).toBe("Name,Sequence,Scale,Purification");

    const idtPlate = exportPrimerOrder(sampleOrders, "idt_plate");
    expect(idtPlate.split("\n")[0]).toBe("Plate,Well Position,Name,Sequence,Scale,Purification");
    expect(idtPlate).toContain("Plate1,A1,eGFP_BsaI_F,");
    expect(idtPlate).toContain("Plate1,A2,eGFP_BsaI_R,");

    const twistCsv = exportPrimerOrder(sampleOrders, "twist_csv");
    expect(twistCsv.split("\n")[0]).toBe("Name,Sequence,Length,Scale,Purification,Notes");
    // Comma inside notes must be properly CSV-quoted
    expect(twistCsv).toContain('"Golden Gate reverse primer, 3\' overhang TACT"');

    const gsCsv = exportPrimerOrder(sampleOrders, "genscript_csv");
    expect(gsCsv.split("\n")[0]).toBe(
      "Primer Name,Sequence (5'-3'),Length,Scale,Purification,Tm (C),GC%",
    );
    expect(gsCsv).toContain("Desalted,63.4,57.6");
  });

  it("rolls over 96-well plate coordinates cleanly from H12 to Plate 2 A1", () => {
    const many: PrimerOrderEntry[] = Array.from({ length: 98 }, (_, i) => ({
      name: `Oligo_${i + 1}`,
      sequence: "ATGCGATCGATCGATCGATC",
      length: 20,
      scale: "25nm",
      purification: "STD",
    }));

    const plated = assignWellCoordinates(many);
    expect(plated[0]).toMatchObject({ plateNumber: 1, wellPosition: "A1" });
    expect(plated[11]).toMatchObject({ plateNumber: 1, wellPosition: "A12" });
    expect(plated[12]).toMatchObject({ plateNumber: 1, wellPosition: "B1" });
    expect(plated[95]).toMatchObject({ plateNumber: 1, wellPosition: "H12" });
    expect(plated[96]).toMatchObject({ plateNumber: 2, wellPosition: "A1" });
    expect(plated[97]).toMatchObject({ plateNumber: 2, wellPosition: "A2" });
  });
});

describe("Wet-Lab Bench Protocol Generator (protocol.ts)", () => {
  it("generates Q5 PCR Master Mix & thermocycler protocol in Markdown and HTML", () => {
    const md = generateBenchProtocol({
      kind: "pcr",
      productName: "eGFP_amplicon",
      polymerase: "q5",
      annealingTempC: 64.5,
      ampliconLengthBp: 720,
      reactionVolumeUl: 25,
      reactionCount: 4,
      primers: [
        { name: "eGFP_F", sequence: "ATGGTGAGCAAGGGCGAGGAG", tm: 63.2 },
        { name: "eGFP_R", sequence: "TTACTTGTACAGCTCGTCCATG", tm: 62.8 },
      ],
    });

    expect(md).toContain("Q5 High-Fidelity 2X Master Mix");
    expect(md).toContain("Master Mix (4x + 10%)");
    expect(md).toContain("64.5°C");
    expect(md).toContain("72°C");
    expect(md).toContain("eGFP_F");

    const html = generateBenchProtocol(
      {
        kind: "golden_gate",
        productName: "pET28a-GG-eGFP",
        enzymes: ["BsaI"],
        goldenGateFidelity: 0.992,
        parts: [
          { name: "pET28a", lengthBp: 5332 },
          { name: "eGFP", lengthBp: 720 },
        ],
      },
      { format: "html" },
    );

    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("<table>");
    expect(html).toContain("99.2%");
    expect(html).toContain("37°C");
    expect(html).toContain("16°C");
  });
});

describe("v0.1.6 Hardening Regressions (M4.6, M4.7)", () => {
  it("M4.6: neutralizes leading formula triggers across CSV and TSV primer exports while keeping numeric columns clean", () => {
    const evilPrimers: PrimerOrderEntry[] = [
      {
        name: "=CMD|'/C calc'!A0",
        sequence: "ATGGTGAGCAAGGGCGAG",
        length: 18,
        scale: "25nm",
        purification: "STD",
        tm: 60.0,
        gcPercent: 61.1,
        notes: "-1+1, @SUM(A1)",
      },
      {
        name: "+1+1",
        sequence: "CGTACGTACGTACGTACG",
        length: 18,
        scale: "25nm",
        purification: "STD",
        notes: "\t=2+2",
      },
      {
        name: "@HYPERLINK",
        sequence: "GTAAAACGACGGCCAGT",
        length: 17,
        scale: "25nm",
        purification: "STD",
        notes: "\r=3+3",
      },
    ];

    const tsv = exportPrimerOrder(evilPrimers, "idt_bulk_tsv");
    const tsvLines = tsv.split("\n");
    expect(tsvLines[1].startsWith("'=CMD|'/C calc'!A0\t")).toBe(true);
    expect(tsvLines[2].startsWith("'+1+1\t")).toBe(true);
    expect(tsvLines[3].startsWith("'@HYPERLINK\t")).toBe(true);

    const idtCsv = exportPrimerOrder(evilPrimers, "idt_bulk_csv");
    expect(idtCsv).toContain("'=CMD|'/C calc'!A0,");
    expect(idtCsv).toContain("'+1+1,");
    expect(idtCsv).toContain("'@HYPERLINK,");

    const twistCsv = exportPrimerOrder(evilPrimers, "twist_csv");
    expect(twistCsv).toContain('"-1+1, @SUM(A1)"'.replace("-1+1", "'-1+1"));
    expect(twistCsv).toContain(",18,25 nmol,STD,");
    expect(twistCsv).toContain("'\t=2+2");
    expect(twistCsv).toContain("'\r=3+3");

    const gsCsv = exportPrimerOrder(evilPrimers, "genscript_csv");
    expect(gsCsv).toContain("'=CMD|'/C calc'!A0,ATGGTGAGCAAGGGCGAG,18,25 nmol,Desalted,60.0,61.1");
  });

  it("M4.7: renders zero-length caret features (start === end) as crisp radial carets occupying 1 bp without 360-degree track hogging", () => {
    const construct = {
      ...PUC19_CONSTRUCT,
      features: [
        {
          id: "f-left",
          name: "LeftRegion",
          type: "misc_feature" as const,
          segments: [{ start: 100, end: 400 }],
          strand: 1 as const,
          color: "#10B981",
        },
        {
          id: "f-caret",
          name: "Cas9Cut",
          type: "misc_feature" as const,
          segments: [{ start: 500, end: 500 }],
          strand: 0 as const,
          color: "#EF4444",
        },
        {
          id: "f-right",
          name: "RightRegion",
          type: "misc_feature" as const,
          segments: [{ start: 600, end: 900 }],
          strand: 1 as const,
          color: "#3B82F6",
        },
      ],
    };

    const svg = exportCircularMapSvg(construct, { showEnzymes: false });
    expect(svg).toContain('data-caret="true"');
    expect(svg).toContain("Cas9Cut (500^501)");
    expect(svg).not.toContain("(501..500)");

    // Non-overlapping LeftRegion, Cas9Cut caret [500, 501), and RightRegion all fit on track 0 -> same radial arc path radius
    const featurePaths = svg.match(/<path d="[^"]+"/g) ?? [];
    expect(featurePaths).toHaveLength(3);
    // Caret path is a closed triangle (M ... L ... L ... Z), never a degenerate empty path or 360-deg arc
    const caretMatch = svg.match(/<path d="([^"]+)" data-caret="true"/);
    expect(caretMatch).not.toBeNull();
    expect(caretMatch![1]).toMatch(/^M .+ L .+ L .+ Z$/);
    // All 3 non-overlapping features share track 0, so LeftRegion and RightRegion keep the inner track radius (no unnecessary track 1 bump)
    expect(svg).toContain("LeftRegion (101..400)");
    expect(svg).toContain("RightRegion (601..900)");
    // Extract outer radius on LeftRegion and RightRegion arcs to confirm both sit on track 0
    const leftArc = svg.match(/<path d="M [^"]+ A ([\d.]+) [\d.]+[^"]+"[^>]*><title>LeftRegion/);
    const rightArc = svg.match(/<path d="M [^"]+ A ([\d.]+) [\d.]+[^"]+"[^>]*><title>RightRegion/);
    expect(leftArc?.[1]).toBe(rightArc?.[1]);
  });
});
