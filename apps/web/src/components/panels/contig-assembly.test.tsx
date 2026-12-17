import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  STARTER_PLASMIDS,
  assembleSangerContig,
  contigToConstruct,
  createBaseConstruct,
  type Ab1TraceData,
  type Feature,
} from "@pstash/bio-core";
import { VerificationPanel } from "./VerificationPanel";
import { ContigAssemblyView } from "./ContigAssemblyView";
import {
  extractFeatureExonDna,
  mapFeatureOffsetToConstructRange,
} from "./panelTheme";

const noop = () => {};

function makeTrace(
  fileName: string,
  sequence: string,
  qualScore = 40,
): Ab1TraceData {
  const n = sequence.length;
  const pts = n * 10;
  const traces = {
    A: new Array(pts).fill(0),
    C: new Array(pts).fill(0),
    G: new Array(pts).fill(0),
    T: new Array(pts).fill(0),
  };
  const peakLocations: number[] = [];
  for (let i = 0; i < n; i++) {
    const pk = 5 + i * 10;
    peakLocations.push(pk);
    const ch = sequence[i] as "A" | "C" | "G" | "T";
    if (ch in traces) {
      traces[ch][pk] = 900;
    }
  }
  return {
    fileName,
    sampleName: fileName.replace(/\.ab1$/i, ""),
    sequence,
    qualities: new Array(n).fill(qualScore),
    peakLocations,
    traces,
    channelOrder: ["G", "A", "T", "C"],
    trimStart: 0,
    trimEnd: n,
    meanQuality: qualScore,
  };
}

describe("VerificationPanel, ContigAssemblyView & exon coordinate helpers", () => {
  it("renders Verify | Make Contig switcher and preserves existing Verify controls cleanly", () => {
    const construct = STARTER_PLASMIDS[0];
    const html = renderToStaticMarkup(
      <VerificationPanel
        construct={construct}
        allConstructs={[construct]}
        selection={null}
        theme="dark"
        activeEnzymes={[]}
        verifySubMode="verify"
        onSelectRange={noop}
        onUpdateConstruct={noop}
        onSelectEnzymes={noop}
        onAddPrimer={noop}
      />,
    );

    expect(html).toContain("Verify");
    expect(html).toContain("Make Contig");
    expect(html).toContain("Sequence Verification");
    expect(html).toContain("Demo Sanger (w/ SNP)");
    expect(html).toContain("Demo Plasmidsaurus ONT");
  });

  it("renders VerificationPanel safely in standalone Make Contig mode when construct is null", () => {
    const html = renderToStaticMarkup(
      <VerificationPanel
        construct={null}
        allConstructs={[]}
        selection={null}
        theme="light"
        activeEnzymes={[]}
        verifySubMode="contig"
        pendingContigTraces={[makeTrace("Standalone_01.ab1", "ATGCGTACGTAGCTAGCTAGCTAGC")]}
        onSelectRange={noop}
        onUpdateConstruct={noop}
        onSelectEnzymes={noop}
        onAddPrimer={noop}
      />,
    );

    expect(html).toContain("Make Contig");
    expect(html).toContain("Standalone_01.ab1");
    expect(html).toContain("De Novo");
  });

  it("renders ContigAssemblyView with Demo Circular Contig & assembles reference-guided circular reads", () => {
    const construct = createBaseConstruct({
      id: "mini-circ",
      name: "MiniCirc",
      sequence:
        "ATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACGGCGACGTAAACGGCCACAAGTTCAGCGTGTCCGGCGAGGGCGAGGGCGATGCCACCTACGGCAAGCTGACCCTGAAGTTCATCTGCACCACCGGCAAGCTGCCCGTGCCCTGGCCCACCCTCGTGACCACCCTGACCTACGGCGTGCAGTGCTTCAGCCGCTACCCCGACCACATGAAGCAGCACGACTTCTTCAAGTCCGCCATGCCCGAAGGCTACGTCCAGGAGCGCACCATCTTCTTCAAGGACGACGGCAACTACAAGACCCGCGCCGAGGTGAAGTTCGAGGGCGACACCCTGGTGAACCGCATCGAGCTGAAGGGCATCGACTTCAAGGAGGACGGCAACATCCTGGGGCACAAGCTGGAGTACAACTACAACAGCCACAACGTCTATATCATGGCCGACAAGCAGAAGAACGGCATCAAGGTGAACTTCAAGATCCGCCACAACATCGAGGACGGCAGCGTQL".replace(/[^ACGT]/g, "A"),
      topology: "circular",
      moleculeType: "dsDNA",
    });

    const n = construct.sequence.length;
    const t1 = makeTrace("F1_ori.ab1", construct.sequence.slice(n - 60) + construct.sequence.slice(0, 120));
    const t2 = makeTrace("F2_mid.ab1", construct.sequence.slice(90, 290));
    const t3 = makeTrace("F3_end.ab1", construct.sequence.slice(240, n) + construct.sequence.slice(0, 40));

    const html = renderToStaticMarkup(
      <ContigAssemblyView
        construct={construct}
        theme="dark"
        pendingContigTraces={[t1, t2, t3]}
        onSelectRange={noop}
        onCreateConstruct={noop}
      />,
    );

    expect(html).toContain("Demo Circular Contig");
    expect(html).toContain("Compare to Active Plasmid");
    expect(html).toContain("Open Contig as Construct");

    // Verify exact @pstash/bio-core contig pipeline used inside ContigAssemblyView
    const report = assembleSangerContig([t1, t2, t3], {
      mode: "reference_guided",
      reference: construct,
      errorProbCutoff: 0.05,
      minOverlap: 20,
    });
    expect(report.contigs.length).toBeGreaterThanOrEqual(1);
    const primary = report.contigs[0];
    expect(primary.reads.length).toBe(3);
    expect(primary.isCircularClosed).toBe(true);

    const converted = contigToConstruct(primary, {
      name: `${construct.name}_contig`,
      transferFeaturesFrom: construct,
    });
    expect(converted.sequence.length).toBeGreaterThan(200);
    expect(converted.topology).toBe("circular");
  });

  it("extractFeatureExonDna & mapFeatureOffsetToConstructRange handle multi-exon -1 strand & origin wrapping cleanly", () => {
    // 20 bp circular plasmid: exon1=[2,6) ("AAAA"), intron=[6,10) ("CCCC"), exon2=[10,14) ("GGGG")
    const seq = "TTAAAACCCCGGGGTTTTTT";
    const revMultiExon: Feature = {
      id: "cds-rev",
      name: "RevSplit",
      type: "CDS",
      strand: -1,
      segments: [
        { start: 2, end: 6 },
        { start: 10, end: 14 },
      ],
      color: "#6366f1",
    };

    // Forward concatenated exons = "AAAAGGGG"; reverseComplement("AAAAGGGG") = "CCCCTTTT"
    expect(extractFeatureExonDna(seq, revMultiExon, "circular", "dsDNA")).toBe("CCCCTTTT");

    // Offset [0, 3) on reverse-strand spliced CDS corresponds to last 3 bases of exon2 -> genomic [11, 14)
    const r0 = mapFeatureOffsetToConstructRange(revMultiExon, 0, 3, seq.length, "circular");
    expect(r0).toEqual({ start: 11, end: 14, wrapsOrigin: false });

    // Origin-wrapping single segment [17, 3) on circular construct -> length 6
    const wrapFeat: Feature = {
      id: "wrap",
      name: "WrapOri",
      type: "CDS",
      strand: 1,
      segments: [{ start: 17, end: 3 }],
      color: "#6366f1",
    };
    const rWrap = mapFeatureOffsetToConstructRange(wrapFeat, 1, 5, seq.length, "circular");
    expect(rWrap).toEqual({ start: 18, end: 2, wrapsOrigin: true });
  });
});
