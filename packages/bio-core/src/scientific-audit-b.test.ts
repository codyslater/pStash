import { describe, expect, it } from "vitest";
import { CAS_ENZYMES, scoreDoenchRS2 } from "@pstash/bio-data";
import { PET28A_EGFP_CONSTRUCT, PUC19_CONSTRUCT } from "./fixtures/starter-plasmids";
import type { Construct, Feature } from "./types/construct";
import type { Ab1TraceData } from "./types/alignment";
import { reverseComplement } from "./sequence/iupac";
import { sliceCircular } from "./sequence/operations";
import { extractFeatureSequence, translateFeature } from "./sequence/translation";
import {
  analyzeHeteroDimer,
  calculateTm,
  normalizeOligoSequence,
  scanPrimerBindings,
} from "./thermodynamics";
import {
  computeSelfComplementarityScore,
  designCrisprGuides,
} from "./crispr";
import {
  computeMottTrim,
  concatBytes,
  crc32,
  encodeUtf8,
  formatGenBankLocation,
  gunzip,
  normalizeOneBasedRange,
  parseAb1,
  parseFastq,
  parseGenBank,
  parseGenBankLocation,
  parseGeneious,
  parseGff3,
  parseSnapGene,
  parseZtr,
  wrapZlibStored,
  writeGenBank,
  writeGff3,
  writeSnapGene,
} from "./parsers";
import {
  alignMultipleSequences,
  alignPairwise,
  classifyVariants,
  verifySangerTraces,
  verifyWholePlasmid,
} from "./alignment";
import {
  canonicalizeEnzymeList,
  mergeMigrationBundle,
  migrateBenchlingFiles,
} from "./migration";

function makeConstruct(overrides: Partial<Construct> & { sequence: string }): Construct {
  return {
    schemaVersion: "1.0.0",
    id: overrides.id ?? "test-construct",
    name: overrides.name ?? "TestConstruct",
    topology: overrides.topology ?? "circular",
    moleculeType: overrides.moleculeType ?? "dsDNA",
    sequence: overrides.sequence,
    features: overrides.features ?? [],
    primers: overrides.primers ?? [],
    history: overrides.history ?? [],
    alignments: overrides.alignments ?? [],
    crisprGuides: overrides.crisprGuides,
    metadata: overrides.metadata ?? {
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      methylation: { dam: false, dcm: false, cpg: false },
      tags: [],
    },
  };
}

/** Build a minimal stored-block single-member RFC 1952 gzip buffer (pure TS). */
function buildGzipMember(payload: Uint8Array, isBgzf = false): Uint8Array {
  // Raw RFC 1951 stored block(s)
  const blocks: Uint8Array[] = [];
  let off = 0;
  do {
    const chunkLen = Math.min(65535, payload.length - off);
    const isFinal = off + chunkLen >= payload.length ? 1 : 0;
    const hdr = new Uint8Array(5);
    hdr[0] = isFinal;
    hdr[1] = chunkLen & 0xff;
    hdr[2] = (chunkLen >> 8) & 0xff;
    const nlen = chunkLen ^ 0xffff;
    hdr[3] = nlen & 0xff;
    hdr[4] = (nlen >> 8) & 0xff;
    blocks.push(hdr);
    if (chunkLen > 0) blocks.push(payload.subarray(off, off + chunkLen));
    off += chunkLen;
  } while (off < payload.length);

  const deflateBody = concatBytes(blocks);
  const fextra = isBgzf
    ? new Uint8Array([0x06, 0x00, 0x42, 0x43, 0x02, 0x00, 0x00, 0x00])
    : new Uint8Array(0);
  const header = new Uint8Array(10);
  header[0] = 0x1f;
  header[1] = 0x8b;
  header[2] = 0x08;
  header[3] = isBgzf ? 0x04 : 0x00;
  header[9] = 0xff;

  const trailer = new Uint8Array(8);
  const tv = new DataView(trailer.buffer);
  tv.setUint32(0, crc32(payload), true);
  tv.setUint32(4, payload.length >>> 0, true);

  return concatBytes([header, fextra, deflateBody, trailer]);
}

describe("Scientific Correctness Audit — Part B Regression Suite", () => {
  // =========================================================================
  // 1. P0-6 & P2-4 & P2-5: Thermodynamics (Tm, normalize, 0-salt, mismatch bridge)
  // =========================================================================
  describe("P0-6, P2-4 & P2-5: Thermodynamics & Secondary Structure", () => {
    it("applies Molar Mg2+ units in Phusion von Ahsen salt correction (~+7.9°C shift from 0 to 1.5 mM Mg2+)", () => {
      const seq = "ATGGTGAGCAAGGGCGAGGA";
      const tmNoMg = calculateTm(seq, {
        polymerase: "phusion",
        monovalentMm: 50,
        mg2Mm: 0,
        dntpMm: 0.8,
      });
      const tmWithMg = calculateTm(seq, {
        polymerase: "phusion",
        monovalentMm: 50,
        mg2Mm: 1.5,
        dntpMm: 0.8,
      });
      const delta = tmWithMg.tm - tmNoMg.tm;
      // Exact von Ahsen Molar formula: 16.6 * log10((0.05 + 3.79*sqrt(0.0007)) / 0.05) = +7.93°C
      expect(delta).toBeGreaterThan(7.0);
      expect(delta).toBeLessThan(9.0);
    });

    it("strips digits, hyphens, whitespace, and non-DNA punctuation in normalizeOligoSequence", () => {
      expect(normalizeOligoSequence("5'-123 atg-c uuu 3'")).toBe("ATGCTTT");
      expect(normalizeOligoSequence("  GC-12-AT\t\n")).toBe("GCAT");
      const tmClean = calculateTm("ATGGTGAGCAAGGGCGAGGA");
      const tmDirty = calculateTm("5'-1 ATG-GTG AGC-AAG GGC-GAG GA-3'");
      expect(tmDirty.sequence).toBe(tmClean.sequence);
      expect(tmDirty.length).toBe(20);
      expect(tmDirty.tm).toBe(tmClean.tm);
    });

    it("guards 2-nt AT oligos at 0 mM salt from producing NaN or Infinity", () => {
      for (const tiny of ["AT", "TA", "AA", "CG"]) {
        const res = calculateTm(tiny, {
          polymerase: "basic",
          monovalentMm: 0,
          mg2Mm: 0,
          dntpMm: 0,
        });
        expect(Number.isFinite(res.tm)).toBe(true);
        expect(Number.isFinite(res.deltaG)).toBe(true);
        expect(Number.isFinite(res.deltaS)).toBe(true);
      }
    });

    it("evaluates 1-bp internal mismatch duplex bridge without double-counting internal terminal penalties", () => {
      // Two 5-bp GC stems separated by a 1-bp A-C mismatch -> 11-bp bridged heterodimer:
      // 5'-GCGCG A CGCGC-3' vs 3'-CGCGC C GCGCG-5'
      const fwd = "GCGCGACGCGC";
      const rev = "GCGCGCCGCGC";
      const singleStem = analyzeHeteroDimer("GCGCG", "CGCGC", { polymerase: "basic", temperatureC: 37 });
      const bridged = analyzeHeteroDimer(fwd, rev, { polymerase: "basic", temperatureC: 37 });
      // Bridged two-stem duplex (two 5-bp stems + 1.6 mismatch penalty) is much more stable than one 5-bp stem alone
      expect(bridged.deltaG).toBeLessThan(singleStem.deltaG - 4.0);
      expect(Number.isFinite(bridged.tm)).toBe(true);
    });
  });

  // =========================================================================
  // 2. P0-8 & P2-1: GenBank Parser / Writer
  // =========================================================================
  describe("P0-8 & P2-1: GenBank location parsing, wrapping, carets, and qualifiers", () => {
    it("preserves 5'->3' exon order for join(complement(high),complement(low))", () => {
      // Encode M(ATG) K(AAA) P(CCC) in exon 1 (coords 101..109) and G(GGT) F(TTT) *(TAA) in exon 2 (coords 11..19) on -1 strand
      const exon1Fwd = reverseComplement("ATGAAACCC", false); // GGGTTTCAT
      const exon2Fwd = reverseComplement("GGTTTTTAA", false); // TTAAAAACC
      const seq =
        "A".repeat(10) +
        exon2Fwd + // 0-based [10, 19) -> 1-based 11..19
        "C".repeat(81) +
        exon1Fwd + // 0-based [100, 109) -> 1-based 101..109
        "G".repeat(20);

      const gb = [
        `LOCUS       RevSpliced               ${seq.length} bp    ds-DNA  linear   SYN 01-JAN-2026`,
        "FEATURES             Location/Qualifiers",
        "     CDS             join(complement(101..109),complement(11..19))",
        '                     /label="RevExonCDS"',
        "ORIGIN",
        `        1 ${seq.toLowerCase()}`,
        "//",
      ].join("\n");

      const construct = parseGenBank(gb);
      const cds = construct.features[0];
      expect(cds.strand).toBe(-1);
      expect(cds.segments).toEqual([
        { start: 10, end: 19 },
        { start: 100, end: 109 },
      ]);
      expect(extractFeatureSequence(construct, cds)).toBe("ATGAAACCCGGTTTTTAA");
      expect(translateFeature(construct, cds)).toBe("MKPGF*");
    });

    it("writes circular wrapping segments as join(start..len,1..end) and roundtrips caret sites without +1 bp drift", () => {
      const seq = "ACGT".repeat(15); // 60 bp
      const c = makeConstruct({
        name: "WrapCaret",
        topology: "circular",
        sequence: seq,
        features: [
          {
            id: "f-wrap",
            name: "WrapCDS",
            type: "CDS",
            segments: [{ start: 50, end: 10 }],
            strand: 1,
            color: "#3B82F6",
          },
          {
            id: "f-caret",
            name: "CutSite",
            type: "misc_feature",
            segments: [{ start: 42, end: 42 }],
            strand: 1,
            color: "#10B981",
          },
        ],
      });

      expect(formatGenBankLocation([{ start: 50, end: 10 }], 1, 60, "circular")).toBe(
        "join(51..60,1..10)",
      );
      expect(formatGenBankLocation([{ start: 42, end: 42 }], 1, 60, "circular")).toBe("42^43");

      const gb1 = writeGenBank(c);
      expect(gb1).toContain("join(51..60,1..10)");
      expect(gb1).toContain("42^43");

      const parsed1 = parseGenBank(gb1);
      const wrap1 = parsed1.features.find((f) => f.name === "WrapCDS")!;
      expect(wrap1.segments).toEqual([
        { start: 50, end: 60 },
        { start: 0, end: 10 },
      ]);

      const caret1 = parsed1.features.find((f) => f.name === "CutSite")!;
      expect(caret1.segments).toEqual([{ start: 42, end: 42 }]);

      // Second roundtrip: zero drift!
      const gb2 = writeGenBank(parsed1);
      const parsed2 = parseGenBank(gb2);
      expect(parsed2.features.find((f) => f.name === "CutSite")!.segments).toEqual([
        { start: 42, end: 42 },
      ]);
      expect(parseGenBankLocation("42^43").segments).toEqual([{ start: 42, end: 42 }]);
    });

    it("handles empty /note=\"\", DNA locus named AA, and word-boundary qualifier wrapping cleanly", () => {
      const longUrl = "https://example.org/protocols/very_long_unbreakable_plasmid_identifier_2026_v1";
      const longNote = `Validated clone with ${longUrl} and clean sequencing across backbone`;
      const gb = [
        "LOCUS       AA                        40 bp    ds-DNA  linear   SYN 01-JAN-2026",
        "FEATURES             Location/Qualifiers",
        "     misc_feature    1..20",
        '                     /label="EmptyNoteFeat"',
        '                     /note=""',
        "                     /pseudo",
        "ORIGIN",
        "        1 atgcatgcatgcatgcatgcatgcatgcatgcatgcatgc",
        "//",
      ].join("\n");

      const parsed = parseGenBank(gb);
      expect(parsed.name).toBe("AA");
      expect(parsed.moleculeType).toBe("dsDNA");
      expect(parsed.features[0].qualifiers?.note).toEqual([""]);
      expect(parsed.features[0].qualifiers?.pseudo).toEqual(["true"]);

      // Long note roundtrip must NOT inject a space inside longUrl
      parsed.features[0].notes = longNote;
      parsed.features[0].qualifiers = { label: ["EmptyNoteFeat"], note: [longNote] };
      const reParsed = parseGenBank(writeGenBank(parsed));
      expect(reParsed.features[0].notes).toBe(longNote);
    });
  });

  // =========================================================================
  // 3. P0-9 & P2-10: SnapGene, GFF3, and Geneious
  // =========================================================================
  describe("P0-9 & P2-10: SnapGene, GFF3, and Geneious fidelity", () => {
    it("preserves circular wrapping features, wrapping primers, History DAG, and decodes packet 0x01 in SnapGene", () => {
      const seq = "ACGT".repeat(25); // 100 bp
      const c = makeConstruct({
        name: "SnapWrap",
        topology: "circular",
        sequence: seq,
        features: [
          {
            id: "f-wrap",
            name: "WrapFeat",
            type: "CDS",
            segments: [{ start: 90, end: 10 }],
            strand: 1,
            color: "#6366F1",
          },
        ],
        primers: [
          {
            id: "p-wrap",
            name: "WrapPrimer",
            sequence: seq.slice(90) + seq.slice(0, 10),
            start: 90,
            end: 10,
            strand: 1,
            color: "#14B8A6",
          },
        ],
        history: [
          {
            id: "sg-node-root",
            timestamp: "2026-01-01T00:00:00.000Z",
            operation: "import",
            summary: "Import pVector",
            parentIds: [],
          },
          {
            id: "sg-node-child",
            timestamp: "2026-01-02T00:00:00.000Z",
            operation: "restriction_ligation",
            summary: "Ligate insert into pVector",
            parentIds: ["sg-node-root"],
            parentNames: ["pVector"],
            enzymesUsed: ["EcoRI", "BamHI"],
          },
        ],
      });

      const parsed = parseSnapGene(writeSnapGene(c));
      expect(parsed.features[0].segments).toEqual([
        { start: 90, end: 100 },
        { start: 0, end: 10 },
      ]);
      expect(parsed.primers[0].start).toBe(90);
      expect(parsed.primers[0].end).toBe(10);

      // History DAG parent link preserved without duplicate parentNames
      const child = parsed.history.find((h) => h.id === "sg-node-child")!;
      expect(child).toBeDefined();
      expect(child.parentIds).toEqual(["sg-node-root"]);
      expect(child.parentNames).toEqual(["pVector"]);

      // Also verify nested SnapGene <InputSeq><Node name="Parent"/></InputSeq> doesn't duplicate parentNames
      const rawBytes = writeSnapGene(c);
      const nestedHistoryXml =
        '<HistoryTree><Node ID="2" name="Child" operation="Ligation">' +
        '<InputSeq><Node ID="1" name="ParentVec"/></InputSeq>' +
        "</Node></HistoryTree>";
      const makePacket = (type: number, payload: Uint8Array) => {
        const buf = new Uint8Array(5 + payload.length);
        buf[0] = type;
        new DataView(buf.buffer).setUint32(1, payload.length, false);
        buf.set(payload, 5);
        return buf;
      };
      // Build a SnapGene file using compressed DNA packet 0x01 (zlib) + nested history XML
      const cookie = rawBytes.subarray(0, 19);
      const dnaWithFlags = concatBytes([new Uint8Array([0x03]), encodeUtf8(seq)]);
      const pkt01 = makePacket(0x01, wrapZlibStored(dnaWithFlags));
      const pkt07 = makePacket(0x07, encodeUtf8(nestedHistoryXml));
      const parsed01 = parseSnapGene(concatBytes([cookie, pkt01, pkt07]));
      expect(parsed01.sequence).toBe(seq);
      expect(parsed01.topology).toBe("circular");
      const childNested = parsed01.history.find((h) => h.id === "sg-node-2")!;
      expect(childNested.parentNames).toEqual(["ParentVec"]);
    });

    it("roundtrips circular wrapping segments and computes authentic multi-exon CDS phases in GFF3", () => {
      const seq = "ATG" + "GCT".repeat(32) + "TAA"; // 102 bp
      const c = makeConstruct({
        name: "GffCirc",
        topology: "circular",
        sequence: seq,
        features: [
          {
            id: "wrap-feat",
            name: "WrapCDS",
            type: "CDS",
            segments: [{ start: 92, end: 10 }],
            strand: 1,
            color: "#3B82F6",
          },
          {
            id: "multi-exon-fwd",
            name: "MultiExonFwd",
            type: "CDS",
            // Lengths: 10 (phase 0), 11 (cum=10 -> phase 2), 9 (cum=21 -> phase 0)
            segments: [
              { start: 0, end: 10 },
              { start: 20, end: 31 },
              { start: 40, end: 49 },
            ],
            strand: 1,
            color: "#10B981",
          },
          {
            id: "multi-exon-rev",
            name: "MultiExonRev",
            type: "CDS",
            // On -1 strand: transcribed from last segment [60,70) (len 10, phase 0) -> [30,41) (cum 10 -> phase 2)
            segments: [
              { start: 30, end: 41 },
              { start: 60, end: 70 },
            ],
            strand: -1,
            color: "#F59E0B",
          },
        ],
      });

      const gff = writeGff3(c);
      const dataLines = gff.split("\n").filter((l) => l && !l.startsWith("#"));
      const wrapLine = dataLines.find((l) => l.includes("ID=wrap-feat"))!;
      expect(wrapLine.split("\t")[3]).toBe("93");
      expect(wrapLine.split("\t")[4]).toBe(String(10 + seq.length));

      const fwdPhases = dataLines
        .filter((l) => l.includes("ID=multi-exon-fwd"))
        .map((l) => l.split("\t")[7]);
      expect(fwdPhases).toEqual(["0", "2", "0"]);

      const revPhases = dataLines
        .filter((l) => l.includes("ID=multi-exon-rev"))
        .map((l) => l.split("\t")[7]);
      expect(revPhases).toEqual(["2", "0"]);

      const reparsed = parseGff3(gff).constructs[0];
      expect(reparsed.features.find((f) => f.id === "wrap-feat")!.segments).toEqual([
        { start: 92, end: seq.length },
        { start: 0, end: 10 },
      ]);
    });

    it("extracts reverse-strand (-1) and circular-wrapping Geneious primer sequences accurately", () => {
      const seq = "ATGCGTACGTTAGCTAGCTA" + "CCCCCCCCCC" + "GGTTAACCGGTT"; // 42 bp
      const xml = `<?xml version="1.0"?>
        <DefaultNucleotideSequenceDocument>
          <name>GeneiousPrimerTest</name>
          <isCircular>true</isCircular>
          <charSequence>${seq}</charSequence>
          <sequenceAnnotations>
            <annotation>
              <name>RevPrimer</name>
              <type>primer_bind</type>
              <intervals>
                <interval>
                  <minimumIndex>1</minimumIndex>
                  <maximumIndex>12</maximumIndex>
                  <direction>rightToLeft</direction>
                </interval>
              </intervals>
            </annotation>
            <annotation>
              <name>WrapFwdPrimer</name>
              <type>primer_bind</type>
              <intervals>
                <interval>
                  <minimumIndex>35</minimumIndex>
                  <maximumIndex>6</maximumIndex>
                  <direction>leftToRight</direction>
                </interval>
              </intervals>
            </annotation>
          </sequenceAnnotations>
        </DefaultNucleotideSequenceDocument>`;

      const parsed = parseGeneious(xml)[0];
      const revP = parsed.primers.find((p) => p.name === "RevPrimer")!;
      expect(revP.strand).toBe(-1);
      expect(revP.sequence).toBe(reverseComplement(seq.slice(0, 12), false));

      const wrapP = parsed.primers.find((p) => p.name === "WrapFwdPrimer")!;
      expect(wrapP.sequence).toBe(seq.slice(34) + seq.slice(0, 6));
      expect(wrapP.start).toBe(34);
      expect(wrapP.end).toBe(6);
    });
  });

  // =========================================================================
  // 4. P0-10: Variant Classifier (-1 strand multi-AA del & boundary-spanning del)
  // =========================================================================
  describe("P0-10: Variant Classifier", () => {
    it("reports K2_P3del (not P3_G4del) for a -1 strand 2-AA deletion", () => {
      // Coding 5'->3': M1(ATG) K2(AAA) P3(CCC) G4(GGT) F5(TTT) *6(TAA)
      const coding = "ATGAAACCCGGTTTTTAA";
      const fwdSeq = "TTTT" + reverseComplement(coding, false) + "AAAA"; // CDS at [4, 22)
      const c = makeConstruct({
        name: "RevDelTest",
        topology: "linear",
        sequence: fwdSeq,
        features: [
          {
            id: "rev-cds",
            name: "RevGene",
            type: "CDS",
            segments: [{ start: 4, end: 22 }],
            strand: -1,
            color: "#6366F1",
          },
        ],
      });

      // On -1 strand: M1 is [19,22), K2 is [16,19), P3 is [13,16), G4 is [10,13)
      // Delete K2_P3 -> forward [13, 19) (6 bp)
      const [classified] = classifyVariants(c, [
        {
          id: "v1",
          refPos: 13,
          refEnd: 19,
          readPos: 13,
          refBase: fwdSeq.slice(13, 19),
          readBase: "",
          type: "deletion",
          impact: "non_coding",
        },
      ]);

      expect(classified.impact).toBe("in_frame_indel");
      expect(classified.featureName).toBe("RevGene");
      expect(classified.aaChange).toBe("K2_P3del");
    });

    it("classifies a deletion starting upstream of a CDS and deleting the start codon as frameshift (not non_coding)", () => {
      const seq = "CCCCCCCCCC" + "ATGAAACCCGGTTTTTAA" + "GGGGGG"; // CDS at [10, 28)
      const c = makeConstruct({
        name: "BoundaryDel",
        topology: "linear",
        sequence: seq,
        features: [
          {
            id: "cds-1",
            name: "TargetCDS",
            type: "CDS",
            segments: [{ start: 10, end: 28 }],
            strand: 1,
            color: "#6366F1",
          },
        ],
      });

      // Delete [8, 17): 2 bp upstream + 7 bp inside CDS (including ATG start codon)
      const [classified] = classifyVariants(c, [
        {
          id: "v-bound",
          refPos: 8,
          refEnd: 17,
          readPos: 8,
          refBase: seq.slice(8, 17),
          readBase: "",
          type: "deletion",
          impact: "non_coding",
        },
      ]);

      expect(classified.impact).toBe("frameshift");
      expect(classified.featureName).toBe("TargetCDS");
      expect(classified.aaChange).toBe("M1fs");
    });
  });

  // =========================================================================
  // 5. P0-11 & P2-12: Nanopore Verification
  // =========================================================================
  describe("P0-11 & P2-12: Nanopore & Whole-Plasmid Verification", () => {
    it("excludes bases 0..2 from consensusSequence on an origin-wrapping circular deletion in read-pile mode", () => {
      const refSeq = PUC19_CONSTRUCT.sequence.slice(0, 600);
      const ref = makeConstruct({
        name: "MiniCirc",
        topology: "circular",
        sequence: refSeq,
      });
      // Delete 6 bp spanning origin: [597..600) + [0..3) -> expected consensus is refSeq.slice(3, 597) (594 bp)
      const mutatedCirc = refSeq.slice(3, 597);
      // 8 overlapping reads covering the whole circle including the origin junction
      const reads = Array.from({ length: 8 }, (_, i) => {
        const rot = (i * 67) % mutatedCirc.length;
        return {
          id: `ont-wrap-del-${i}`,
          sequence: mutatedCirc.slice(rot) + mutatedCirc.slice(0, rot),
        };
      });

      const report = verifyWholePlasmid(ref, reads, {
        verificationMode: "read_pile",
        minDepth: 4,
        minAlleleFraction: 0.4,
      });

      expect(report.status).toBe("mismatches");
      expect(report.variants.some((v) => v.type === "deletion" && v.refBase.length === 6)).toBe(true);
      expect(report.consensusSequence.length).toBe(refSeq.length - 6);
      // Circularly identical to mutatedCirc (exact deletion length, bases across origin properly masked!)
      expect((report.consensusSequence + report.consensusSequence).includes(mutatedCirc)).toBe(true);
    });

    it("refuses to verify uncallable depth < minDepth, and keeps reference base when rare alt noise fails minAlleleFraction", () => {
      const refSeq = PUC19_CONSTRUCT.sequence.slice(0, 400);
      const ref = makeConstruct({
        name: "SubThreshold",
        topology: "circular",
        sequence: refSeq,
      });
      const altBase = refSeq[100] === "A" ? "G" : "A";
      const mutSeq = refSeq.slice(0, 100) + altBase + refSeq.slice(101);
      // 3 alt reads + 1 ref read = depth 4 < explicit minDepth 5 -> MUST be insufficient_coverage (never falsely verified!)
      const lowDepthReads = [
        { id: "r1", sequence: mutSeq },
        { id: "r2", sequence: mutSeq },
        { id: "r3", sequence: mutSeq },
        { id: "r4", sequence: refSeq },
      ];

      const lowDepthReport = verifyWholePlasmid(ref, lowDepthReads, {
        verificationMode: "read_pile",
        minDepth: 5,
        minAlleleFraction: 0.4,
      });

      expect(lowDepthReport.status).toBe("insufficient_coverage");
      expect(lowDepthReport.passed).toBe(false);
      expect(lowDepthReport.variants).toHaveLength(0);

      // 1 rare sequencing-noise read + 5 WT reads = depth 6 >= minDepth 5, alt fraction 16.7% < 40%
      const noisyReads = [
        { id: "r1", sequence: mutSeq },
        { id: "r2", sequence: refSeq },
        { id: "r3", sequence: refSeq },
        { id: "r4", sequence: refSeq },
        { id: "r5", sequence: refSeq },
        { id: "r6", sequence: refSeq },
      ];
      const noisyReport = verifyWholePlasmid(ref, noisyReads, {
        verificationMode: "read_pile",
        minDepth: 5,
        minAlleleFraction: 0.4,
      });
      expect(noisyReport.status).toBe("verified");
      expect(noisyReport.variants).toHaveLength(0);
      expect(noisyReport.consensusSequence).toBe(refSeq);
    });

    it("rotates assembled circular consensus accurately to refPos=0 even with upstream indels", () => {
      const refSeq = PUC19_CONSTRUCT.sequence.slice(0, 1200);
      const ref = makeConstruct({
        name: "IndelRot",
        topology: "circular",
        sequence: refSeq,
      });
      // Insert 7 bp at position 150 (upstream of most anchors) and rotate consensus by 500 bp
      const mutated = refSeq.slice(0, 150) + "GCTAGCA" + refSeq.slice(150);
      const rotated = mutated.slice(500) + mutated.slice(0, 500);

      const report = verifyWholePlasmid(ref, [{ id: "asm-indel", sequence: rotated }], {
        verificationMode: "consensus",
      });

      expect(report.consensusSequence).toBe(mutated);
      expect(report.variants).toHaveLength(1);
      expect(report.variants[0]).toMatchObject({
        type: "insertion",
        refPos: 150,
        readBase: "GCTAGCA",
      });
    });

    it("clusters noisy multi-bp ONT insertions of the same length so true insertions are not lost", () => {
      const refSeq = PUC19_CONSTRUCT.sequence.slice(0, 400);
      const ref = makeConstruct({
        name: "NoisyIns",
        topology: "circular",
        sequence: refSeq,
      });
      // Choose insertion flanking bases distinct from refSeq[199] and refSeq[200] so all reads anchor at pos 200
      const flankAvoid = new Set([refSeq[199], refSeq[200]]);
      const edge = ["A", "C", "G", "T"].find((b) => !flankAvoid.has(b))!;
      // 6 reads carrying a 6-bp insertion at pos 200, split across 3 noisy variants (max single string = 3/8 = 37.5% < 50% threshold!)
      const core1 = `${edge}GTTC${edge}`;
      const core2 = `${edge}GTTA${edge}`;
      const core3 = `${edge}GTAC${edge}`;
      const insVariants = [core1, core1, core1, core2, core2, core3];
      const reads = [
        ...insVariants.map((ins, i) => ({
          id: `ins-${i}`,
          sequence: refSeq.slice(0, 200) + ins + refSeq.slice(200),
        })),
        { id: "wt-1", sequence: refSeq },
        { id: "wt-2", sequence: refSeq },
      ];

      const report = verifyWholePlasmid(ref, reads, {
        verificationMode: "read_pile",
        minDepth: 5,
        minAlleleFraction: 0.5,
      });

      expect(report.variants.some((v) => v.type === "insertion" && v.readBase === core1)).toBe(
        true,
      );
    });
  });

  // =========================================================================
  // 6. P0-12, P1-14 & P2-8: CRISPR Models & Designer
  // =========================================================================
  describe("P0-12, P1-14 & P2-8: CRISPR Cas12a window, SaCas9 adapters/scaffold, and Doench RS2 guards", () => {
    it("uses baseEditingWindow [8, 13] for Cas12a and [4, 8] for SpCas9", () => {
      expect(CAS_ENZYMES.Cas12a.baseEditingWindow).toEqual([8, 13]);
      expect(CAS_ENZYMES.SpCas9.baseEditingWindow).toEqual([4, 8]);
      expect(CAS_ENZYMES.SaCas9.baseEditingWindow).toEqual([4, 8]);

      const res = designCrisprGuides(PET28A_EGFP_CONSTRUCT, {
        casEnzyme: "Cas12a",
        targetFeatureName: "eGFP",
        includeBaseEditing: true,
        maxGuides: 15,
      });
      expect(res.guides.length).toBeGreaterThan(0);
      const allHits = res.guides.flatMap((g) => g.baseEditingHits ?? []);
      expect(allHits.length).toBeGreaterThan(0);
      for (const hit of allHits) {
        expect(hit.spacerPosition).toBeGreaterThanOrEqual(8);
        expect(hit.spacerPosition).toBeLessThanOrEqual(13);
      }
    });

    it("uses SaCas9 default pX601_BsaI cloning adapters and SaCas9 scaffold handle", () => {
      const res = designCrisprGuides(PET28A_EGFP_CONSTRUCT, {
        casEnzyme: "SaCas9",
        targetFeatureName: "eGFP",
        maxGuides: 5,
      });
      expect(res.guides.length).toBeGreaterThan(0);
      expect(res.guides[0].cloningOligos?.vector).toBe("pX601_BsaI");

      // Spacer containing RC of SaCas9 scaffold segment ("GTTTCCAGAGTACTAAAAC") triggers scaffold penalty for SaCas9
      const saConflict = "ATGCTGTTTCCAGAGTACTAA";
      expect(computeSelfComplementarityScore(saConflict, "SaCas9")).toBeGreaterThan(0);
    });

    it("returns 0 from scoreDoenchRS2 for empty, wrong-length, invalid, or all-N inputs", () => {
      expect(scoreDoenchRS2("")).toBe(0);
      expect(scoreDoenchRS2("N".repeat(30))).toBe(0);
      expect(scoreDoenchRS2("ACGT".repeat(5))).toBe(0); // 20 nt != 30
      expect(scoreDoenchRS2("AAAA" + "N".repeat(20) + "AGGTTT")).toBe(0);
      expect(scoreDoenchRS2("AAAA" + "ACGT".repeat(5) + "AGG123")).toBe(0);
    });

    it("reports true wrapping span for multi-segment origin-wrapping target feature", () => {
      const seq = PUC19_CONSTRUCT.sequence;
      const len = seq.length;
      const wrapFeature: Feature = {
        id: "wrap-target",
        name: "OriginSpan",
        type: "CDS",
        segments: [
          { start: len - 80, end: len },
          { start: 0, end: 80 },
        ],
        strand: 1,
        color: "#6366F1",
      };
      const c: Construct = {
        ...PUC19_CONSTRUCT,
        features: [...PUC19_CONSTRUCT.features, wrapFeature],
      };
      const res = designCrisprGuides(c, {
        casEnzyme: "SpCas9",
        targetFeatureName: "OriginSpan",
        maxGuides: 10,
      });
      expect(res.targetStart).toBe(len - 80);
      expect(res.targetEnd).toBe(80);
    });
  });

  // =========================================================================
  // 7. P1-3: Pairwise Circular Aligner & Ambiguous Reference Bases
  // =========================================================================
  describe("P1-3: Pairwise circular origin clamping & ambiguous reference bases", () => {
    it("aligns a circular read starting slightly before origin 0 without clamping at 0", () => {
      const ref = PET28A_EGFP_CONSTRUCT.sequence;
      const len = ref.length;
      // Read starts 8 bp before origin 0 and spans 300 bp past origin 0, with a 12-bp deletion near start
      // so the modal seed diagonal is positive (+4) despite the read crossing origin 0!
      const raw = sliceCircular(ref, len - 8, 300, "circular");
      const withDel = raw.slice(0, 15) + raw.slice(27); // 12-bp deletion -> shifts downstream seeds to diag = +4

      const aln = alignPairwise(ref, withDel, {
        mode: "semi_global",
        autoOrient: false,
        circularReference: true,
      });

      expect(aln.wrapsOrigin).toBe(true);
      expect(aln.refStart).toBe(len - 8);
      expect(aln.refEnd).toBe(300);
      expect(aln.variants.some((v) => v.type === "deletion" && v.refBase.length === 12)).toBe(true);
    });

    it("classifies non-ACGT reference base N aligned to read base A as ambiguous, not substitution", () => {
      const ref = "ACGTACGTACNGTACGTACG";
      const read = "ACGTACGTACAGTACGTACG";
      const aln = alignPairwise(ref, read, {
        mode: "global",
        autoOrient: false,
      });
      expect(aln.variants).toHaveLength(1);
      expect(aln.variants[0]).toMatchObject({
        refPos: 10,
        refBase: "N",
        readBase: "A",
        type: "ambiguous",
      });
    });
  });

  // =========================================================================
  // 8. P1-4: Sanger Mott Trim, Mixed Peaks, and Deletion Coverage
  // =========================================================================
  describe("P1-4: Mott trim consistency, mixed-peak trim/traceId, and deletion coverage", () => {
    it("returns { trimStart: 0, trimEnd: 0 } in computeMottTrim when all bases are low quality", () => {
      const res = computeMottTrim(new Array<number>(50).fill(5), 20);
      expect(res.trimStart).toBe(0);
      expect(res.trimEnd).toBe(0);
    });

    it("uses freshly computed trim for detectMixedPeaks, attaches traceId, and marks all deleted bases unverified", () => {
      const refSeq = PET28A_EGFP_CONSTRUCT.sequence.slice(5130, 5430); // 300 bp
      const ref = makeConstruct({
        name: "SangerCovTest",
        topology: "linear",
        sequence: refSeq,
      });

      // Build trace with 20 bp low-Q 5' garbage containing a fake mixed peak at pos 5,
      // followed by 280 bp high-Q sequence carrying a 10-bp deletion at [100..110) and a real mixed peak at pos 60
      const coreWithDel = refSeq.slice(0, 100) + refSeq.slice(110, 300); // 290 bp
      const lowQPrefix = "A".repeat(20);
      const seq = lowQPrefix + coreWithDel;
      const quals = [
        ...new Array<number>(20).fill(4),
        ...new Array<number>(coreWithDel.length).fill(45),
      ];
      const numSamples = seq.length * 10 + 20;
      const traces = {
        A: new Array<number>(numSamples).fill(10),
        C: new Array<number>(numSamples).fill(10),
        G: new Array<number>(numSamples).fill(10),
        T: new Array<number>(numSamples).fill(10),
      };
      const peakLocations = seq.split("").map((_, i) => i * 10 + 5);
      for (let i = 0; i < seq.length; i++) {
        const b = seq[i] as "A" | "C" | "G" | "T";
        traces[b][peakLocations[i]] = 1000;
      }
      // Mixed peak inside trimmed low-Q 5' prefix (pos 5) -> MUST be excluded!
      traces.G[peakLocations[5]] = 800;
      // Mixed peak inside high-Q core (pos 60) -> MUST be detected with traceId!
      const coreBase60 = seq[60] as "A" | "C" | "G" | "T";
      const altCh = coreBase60 === "A" ? "G" : "A";
      traces[altCh][peakLocations[60]] = 600;

      const trace: Ab1TraceData = {
        fileName: "cloneA.ab1",
        sampleName: "CloneA_Fwd",
        sequence: seq,
        qualities: quals,
        peakLocations,
        traces,
        channelOrder: ["G", "A", "T", "C"],
        // Intentionally stale trim covering the entire trace (including pos 5!)
        trimStart: 0,
        trimEnd: seq.length,
        meanQuality: 40,
      };

      const report = verifySangerTraces(ref, [trace]);
      // Mixed peak at pos 5 was in Mott-trimmed prefix -> excluded; pos 60 kept with traceId
      expect(report.mixedPeaks?.peaks.some((p) => p.readPos === 5)).toBe(false);
      const peak60 = report.mixedPeaks?.peaks.find((p) => p.readPos === 60);
      expect(peak60).toBeDefined();
      expect(peak60?.traceId).toBe("CloneA_Fwd");

      // All 10 deleted bases [100..110) must be excluded from verifiedPercent (290/300 = 96.67%, NOT 299/300 = 99.67%)
      expect(report.verifiedPercent).toBeCloseTo((290 / 300) * 100, 1);
    });
  });

  // =========================================================================
  // 9. P1-5: FASTQ Phred+33 High-Q & Multi-Member Gzip / BGZF
  // =========================================================================
  describe("P1-5: FASTQ Phred detection & multi-member Gzip/BGZF", () => {
    it("classifies high-Q ONT/HiFi Phred+33 reads (Q35-Q50, ASCII 68-83) as Phred+33, not Phred+64", () => {
      const qStr = "DDDDDDDDSSSSSSSS"; // ASCII 68 (Q35) and 83 (Q50) in Phred+33
      const fq = `@ont_hiq\n${"ACGT".repeat(4)}\n+\n${qStr}\n`;
      const reads = parseFastq(fq);
      expect(reads[0].qualities.slice(0, 8)).toEqual(new Array(8).fill(35));
      expect(reads[0].qualities.slice(8)).toEqual(new Array(8).fill(50));

      // Still detects true legacy Illumina Phred+64 (ASCII 64..104 -> maxCode > 93)
      const q64 = "hhhhhhhhbbbbbbbb"; // ASCII 104 (Q40) and 98 (Q34) in Phred+64
      const fq64 = `@illumina_old\n${"ACGT".repeat(4)}\n+\n${q64}\n`;
      const reads64 = parseFastq(fq64);
      expect(reads64[0].qualities[0]).toBe(40);
      expect(reads64[0].qualities[8]).toBe(34);
    });

    it("decompresses multi-member gzip / BGZF streams completely without truncating after member 1", () => {
      const part1 = encodeUtf8("@read1\nACGTACGT\n+\nIIIIIIII\n");
      const part2 = encodeUtf8("@read2\nTGCATGCA\n+\nHHHHHHHH\n");
      const eofEmpty = new Uint8Array(0);
      const bgzf = concatBytes([
        buildGzipMember(part1, true),
        buildGzipMember(part2, true),
        buildGzipMember(eofEmpty, true),
      ]);

      const out = gunzip(bgzf);
      expect(out.length).toBe(part1.length + part2.length);

      const reads = parseFastq(bgzf);
      expect(reads).toHaveLength(2);
      expect(reads[0].id).toBe("read1");
      expect(reads[1].id).toBe("read2");
    });
  });

  // =========================================================================
  // 10. P1-6: ZTR v1.2 Alignment & ABIF PLOC Uint16 / Lockstep Filtering
  // =========================================================================
  describe("P1-6: ZTR v1.2 BPOS/SMP4 padding & ABIF PLOC Uint16 + lockstep filtering", () => {
    it("decodes authentic ZTR v1.2 3-byte BPOS and 1-byte SMP4 padding accurately", () => {
      const makeChunk = (type: string, data: Uint8Array) => {
        const hdr = new Uint8Array(12);
        const dv = new DataView(hdr.buffer);
        hdr.set(encodeUtf8(type), 0);
        dv.setUint32(4, 0, false);
        dv.setUint32(8, data.length, false);
        return concatBytes([hdr, data]);
      };
      const ztrHeader = new Uint8Array([0xae, 0x5a, 0x54, 0x52, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
      const baseChunk = makeChunk("BASE", concatBytes([new Uint8Array([0, 0]), encodeUtf8("ACGT")]));

      // ZTR v1.2 BPOS: [0x00 raw][3B pad][u32be * 4]
      const peaks = [12, 24, 36, 48];
      const bposPayload = new Uint8Array(1 + 3 + peaks.length * 4);
      const bpv = new DataView(bposPayload.buffer);
      for (let i = 0; i < peaks.length; i++) bpv.setUint32(4 + i * 4, peaks[i], false);
      const bposChunk = makeChunk("BPOS", bposPayload);

      // ZTR v1.2 SMP4: [0x00 raw][1B pad][4 channels * 2 samples u16be]
      const smpPayload = new Uint8Array(1 + 1 + 4 * 2 * 2);
      const sv = new DataView(smpPayload.buffer);
      const vals = [100, 200, 300, 400, 500, 600, 700, 800];
      for (let i = 0; i < vals.length; i++) sv.setUint16(2 + i * 2, vals[i], false);
      const smpChunk = makeChunk("SMP4", smpPayload);

      const parsed = parseZtr(concatBytes([ztrHeader, baseChunk, bposChunk, smpChunk]));
      expect(parsed.sequence).toBe("ACGT");
      expect(parsed.peakLocations).toEqual([12, 24, 36, 48]);
      expect(parsed.traces.A).toEqual([100, 200]);
      expect(parsed.traces.C).toEqual([300, 400]);
      expect(parsed.traces.G).toEqual([500, 600]);
      expect(parsed.traces.T).toEqual([700, 800]);
    });

    it("reads ABIF PLOC > 32767 as Uint16 and filters PBAS2/PCON/PLOC in lockstep", () => {
      // Raw PBAS2 has a space at index 2 ("AC GT") with corresponding PCON & PLOC (>32767!)
      const rawSeq = "AC GT";
      const rawQuals = [40, 42, 0, 44, 46];
      const rawPeaks = [100, 200, 250, 40000, 55000];

      const encodeU16BE = (arr: number[]) => {
        const buf = new Uint8Array(arr.length * 2);
        const dv = new DataView(buf.buffer);
        for (let i = 0; i < arr.length; i++) dv.setUint16(i * 2, arr[i], false);
        return buf;
      };

      const specs = [
        { tag: "FWO_", num: 1, elemType: 2, elemSize: 1, numElems: 4, data: encodeUtf8("GATC") },
        { tag: "PBAS", num: 2, elemType: 2, elemSize: 1, numElems: rawSeq.length, data: encodeUtf8(rawSeq) },
        { tag: "PCON", num: 2, elemType: 1, elemSize: 1, numElems: rawQuals.length, data: new Uint8Array(rawQuals) },
        { tag: "PLOC", num: 2, elemType: 4, elemSize: 2, numElems: rawPeaks.length, data: encodeU16BE(rawPeaks) },
      ];

      let dataOffset = 128;
      const chunks: Uint8Array[] = [];
      const offsets: number[] = [];
      for (const s of specs) {
        if (s.data.length <= 4) {
          offsets.push(0);
        } else {
          offsets.push(dataOffset);
          chunks.push(s.data);
          dataOffset += s.data.length;
        }
      }
      const dirBytes = new Uint8Array(specs.length * 28);
      const dv = new DataView(dirBytes.buffer);
      for (let i = 0; i < specs.length; i++) {
        const s = specs[i];
        const off = i * 28;
        dirBytes.set(encodeUtf8(s.tag), off);
        dv.setUint32(off + 4, s.num, false);
        dv.setUint16(off + 8, s.elemType, false);
        dv.setUint16(off + 10, s.elemSize, false);
        dv.setUint32(off + 12, s.numElems, false);
        dv.setUint32(off + 16, s.data.length, false);
        if (s.data.length <= 4) dirBytes.set(s.data, off + 20);
        else dv.setUint32(off + 20, offsets[i], false);
      }
      const hdr = new Uint8Array(128);
      const hv = new DataView(hdr.buffer);
      hdr.set(encodeUtf8("ABIF"), 0);
      hv.setUint16(4, 101, false);
      hdr.set(encodeUtf8("tdir"), 6);
      hv.setUint32(18, specs.length, false);
      hv.setUint32(26, dataOffset, false);

      const parsed = parseAb1(concatBytes([hdr, ...chunks, dirBytes]));
      expect(parsed.sequence).toBe("ACGT");
      expect(parsed.qualities).toEqual([40, 42, 44, 46]);
      expect(parsed.peakLocations).toEqual([100, 200, 40000, 55000]);
    });
  });

  // =========================================================================
  // 11. P1-11: Freezer Primer Scanning
  // =========================================================================
  describe("P1-11: Primer scanning 5' tail absorption & circular 3' orientation", () => {
    it("does not absorb a short 5' RE tail with 1-2 mismatches into annealingSequence", () => {
      const tpl = PET28A_EGFP_CONSTRUCT.sequence;
      const anneal = tpl.slice(5130, 5150);
      // Craft a 6-bp 5' tail that differs from tpl[5124..5130) at only 2 positions (no 4-bp anchor 5' of mismatch)
      const upstream = tpl.slice(5124, 5130);
      const flip = (b: string) => (b === "A" ? "C" : "A");
      const shortReTail =
        upstream[0] + flip(upstream[1]) + upstream[2] + upstream[3] + upstream[4] + flip(upstream[5]);

      const res = scanPrimerBindings(PET28A_EGFP_CONSTRUCT, [
        {
          id: "re-tail",
          name: "ShortRE_Fwd",
          sequence: shortReTail + anneal,
          start: 0,
          end: 0,
          strand: 1,
        },
      ]);

      expect(res.hits).toHaveLength(1);
      expect(res.hits[0].tailLength).toBe(6);
      expect(res.hits[0].annealingSequence).toBe(anneal);
      expect(res.hits[0].mismatches).toBe(0);
    });

    it("rejects spurious circular amplicons from overlapping primers whose 3' ends cross past each other", () => {
      const seq = PUC19_CONSTRUCT.sequence;
      const tail25 = "TTTTTTTTTTGGGGGGGGGGAAAAA";
      // Fwd binds [200, 220) (3' at 220); Rev binds [205, 225) (3' at 205) -> overlapping, fwd 3' > rev 3'
      const fwdSeq = tail25 + seq.slice(200, 220);
      const revSeq = tail25 + reverseComplement(seq.slice(205, 225), false);

      const res = scanPrimerBindings(
        PUC19_CONSTRUCT,
        [
          { id: "ov-f", name: "Overlap_Fwd", sequence: fwdSeq, start: 0, end: 0, strand: 1 },
          { id: "ov-r", name: "Overlap_Rev", sequence: revSeq, start: 0, end: 0, strand: -1 },
        ],
        { minAmpliconBp: 50, maxAmpliconBp: 200 },
      );

      expect(res.amplicons).toHaveLength(0);
    });
  });

  // =========================================================================
  // 12. P1-13: Protein MSA (BLOSUM62, no DNA IUPAC rules)
  // =========================================================================
  describe("P1-13: Protein MSA uses BLOSUM62 instead of DNA IUPAC alignment", () => {
    it("aligns proteins without converting U->T or treating Trp (W) as matching Ala (A)", () => {
      // Proteins containing W (Trp) and U (Sec): if routed through DNA alignPairwise,
      // U becomes T and W matches A/T! With BLOSUM62, W aligns to W and U stays U.
      const res = alignMultipleSequences(
        [
          { id: "p1", sequence: "MKWUAVWGL" },
          { id: "p2", sequence: "MKWUAVWGL" },
          { id: "p3", sequence: "MKWAAAWGL" },
        ],
        { alphabet: "protein" },
      );

      expect(res.sequences[0].alignedSequence).toBe("MKWUAVWGL");
      expect(res.sequences[1].alignedSequence).toBe("MKWUAVWGL");
      expect(res.sequences[0].alignedSequence).toContain("U");
      expect(res.identityMatrix[0][1]).toBe(100);
      // p1 vs p3 differs at 2/9 positions (U->A, V->A) -> 77.78% identity (NOT inflated by W==A!)
      expect(res.identityMatrix[0][2]).toBeCloseTo((7 / 9) * 100, 1);

      // Verify W aligns with W rather than A in a shifted motif
      const shifted = alignMultipleSequences(
        [
          { id: "a", sequence: "AAAWCCC" },
          { id: "b", sequence: "AAWCCC" },
        ],
        { alphabet: "protein" },
      );
      const wIdxA = shifted.sequences[0].alignedSequence.indexOf("W");
      const wIdxB = shifted.sequences[1].alignedSequence.indexOf("W");
      expect(wIdxA).toBe(wIdxB);
    });
  });

  // =========================================================================
  // 13. P1-15 & P2-9: Range Normalization & Migration Fidelity
  // =========================================================================
  describe("P1-15 & P2-9: normalizeOneBasedRange and Migration fixes", () => {
    it("swaps reversed linear 1-based range before converting to 0-based half-open ([49, 100))", () => {
      expect(normalizeOneBasedRange(100, 50, 200, false)).toEqual([{ start: 49, end: 100 }]);
      expect(normalizeOneBasedRange(50, 100, 200, false)).toEqual([{ start: 49, end: 100 }]);
    });

    it("maps both aar1 and AarI consistently to PaqCI", () => {
      const res = canonicalizeEnzymeList(["aar1", "AarI", "BsaI-HFv2"]);
      expect(res.enzymes).toEqual(["PaqCI", "BsaI"]);
      expect(res.unresolvedEnzymes).toEqual([]);
    });

    it("deep-clones history, alignments, crisprGuides, and feature qualifiers in mergeMigrationBundle", () => {
      const existingConstruct = makeConstruct({
        id: "c-deep",
        name: "DeepCloneCheck",
        sequence: "ACGT".repeat(10),
        features: [
          {
            id: "f1",
            name: "F1",
            type: "CDS",
            segments: [{ start: 0, end: 12 }],
            strand: 1,
            color: "#3B82F6",
            qualifiers: { note: ["orig-note"] },
          },
        ],
        history: [
          {
            id: "h1",
            timestamp: "2026-01-01T00:00:00.000Z",
            operation: "import",
            summary: "orig",
            parentIds: ["p0"],
            enzymesUsed: ["EcoRI"],
          },
        ],
        alignments: [
          {
            id: "a1",
            readName: "r1",
            readFormat: "ab1",
            strand: 1,
            refStart: 0,
            refEnd: 10,
            alignedLength: 10,
            identityPercent: 90,
            variants: [
              {
                id: "v1",
                refPos: 2,
                refEnd: 3,
                readPos: 2,
                refBase: "G",
                readBase: "A",
                type: "substitution",
                impact: "missense",
              },
            ],
            passed: false,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        crisprGuides: [
          {
            id: "g1",
            spacer: "A".repeat(20),
            pam: "AGG",
            casEnzyme: "SpCas9",
            start: 0,
            end: 20,
            strand: 1,
            cutPosition: 17,
            onTargetScore: 70,
            specificityScore: 95,
            gcPercent: 50,
            hasPolyT: false,
            baseEditingHits: [
              {
                editor: "ABE",
                spacerPosition: 5,
                constructPosition: 4,
                refBase: "A",
                editedBase: "G",
              },
            ],
          },
        ],
      });

      const existingState = {
        constructs: [existingConstruct],
        customFeatures: [],
        enzymeSets: [],
        oligos: [],
        crisprGuides: [],
        labNotes: [],
      };
      const emptyBundle = {
        schemaVersion: "1.0.0" as const,
        source: "benchling" as const,
        detectedAt: "2026-01-01T00:00:00.000Z",
        constructs: [],
        customFeatures: [],
        enzymeSets: [],
        oligos: [],
        crisprGuides: [],
        labNotes: [],
        diagnostics: [],
      };

      const merged = mergeMigrationBundle(existingState, emptyBundle);
      const cloned = merged.mergedState.constructs[0];
      cloned.features[0].qualifiers!.note.push("mutated");
      cloned.history[0].parentIds.push("p-mut");
      cloned.alignments[0].variants[0].readBase = "T";
      cloned.crisprGuides![0].baseEditingHits![0].editedBase = "C";

      expect(existingConstruct.features[0].qualifiers!.note).toEqual(["orig-note"]);
      expect(existingConstruct.history[0].parentIds).toEqual(["p0"]);
      expect(existingConstruct.alignments[0].variants[0].readBase).toBe("A");
      expect(existingConstruct.crisprGuides![0].baseEditingHits![0].editedBase).toBe("G");
    });

    it("never nests [[@...]] links when a shorter construct name appears inside a longer one", () => {
      const fastaLong = ">pET28a(v2)\nACGTACGTACGTACGTACGT\n";
      const fastaShort = ">v2\nTGCATGCATGCATGCATGCA\n";
      const noteMd = "# Exp\nCloned pET28a(v2) and compared against v2 alone.\n";

      const bundle = migrateBenchlingFiles([
        { relativePath: "plasmids/pET28a_v2.fasta", bytes: encodeUtf8(fastaLong) },
        { relativePath: "plasmids/v2.fasta", bytes: encodeUtf8(fastaShort) },
        { relativePath: "notes/exp.md", bytes: encodeUtf8(noteMd) },
      ]);

      expect(bundle.labNotes).toHaveLength(1);
      expect(bundle.labNotes[0].markdown).toContain("[[@pET28a(v2)]]");
      expect(bundle.labNotes[0].markdown).toContain("against [[@v2]] alone.");
      expect(bundle.labNotes[0].markdown).not.toContain("[[@pET28a([[@v2]])]]");
    });
  });
});
