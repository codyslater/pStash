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
