import { describe, expect, it } from "vitest";
import {
  PUC19_CONSTRUCT,
  PET28A_EGFP_CONSTRUCT,
  optimizeCodons,
  translateFeature,
  translateDna,
  parseXmlPlist,
  migrateSnapGeneFiles,
  migrateBenchlingFiles,
  mergeMigrationBundle,
  createEmptyVaultState,
  createZipArchive,
  readZipEntries,
  inflateRaw,
  sanitizeZipEntryPath,
  parseAb1,
  parseScf,
  parseZtr,
  parseSnapGene,
  parseSnapGeneDetailed,
  writeSnapGene,
  parsePvault,
  writePvault,
  designMutagenesis,
  replaceRange,
  deleteRange,
  insertSequence,
  type Construct,
  type MigrationBundle,
} from "./index";
import { extractPart } from "./cloning/utils";

describe("Bio-Core Scientific Correctness, Parser Hardening & Security Regression Suite", () => {
  // ==========================================================================
  // 1. Codon Optimizer: Reverse-strand CDS, multi-segment CDS & protein inputs
  // ==========================================================================
  describe("Codon optimizer reverse-strand, multi-segment & protein handling", () => {
    it("optimizes reverse-strand AmpR on pUC19 while preserving 100% beta-lactamase protein identity", () => {
      const ampR = PUC19_CONSTRUCT.features.find((f) => f.name === "AmpR");
      expect(ampR).toBeDefined();
      expect(ampR!.strand).toBe(-1);

      const origProtein = translateFeature(PUC19_CONSTRUCT, ampR!);
      expect(origProtein.startsWith("MSIQHFRVALIPFFAAFCLPVFAHP")).toBe(true);

      const res = optimizeCodons(PUC19_CONSTRUCT, {
        organism: "human",
        cdsStart: ampR!.segments[0].start,
        cdsEnd: ampR!.segments[0].end,
        avoidEnzymes: ["BsaI", "BsmBI"],
        seed: 42,
      });

      expect(res.proteinIdentityVerified).toBe(true);
      expect(res.proteinSequence).toBe(origProtein);
      expect(res.updatedConstruct).toBeDefined();
      expect(res.codonsChanged).toBeGreaterThan(20);

      // Verify translation on the ACTUAL spliced construct's reverse-strand feature
      const updatedProtein = translateFeature(res.updatedConstruct!, ampR!);
      expect(updatedProtein).toBe(origProtein);

      // Verify sequence outside AmpR is untouched
      expect(res.updatedConstruct!.sequence.slice(0, ampR!.segments[0].start)).toBe(
        PUC19_CONSTRUCT.sequence.slice(0, ampR!.segments[0].start),
      );
      expect(res.updatedConstruct!.sequence.slice(ampR!.segments[0].end)).toBe(
        PUC19_CONSTRUCT.sequence.slice(ampR!.segments[0].end),
      );
    });

    it("preserves introns when optimizing a multi-segment reverse-strand CDS feature", () => {
      const exon1Fwd = "TTAGTGACCTGGCTGATCTGCTGC"; // 24 bp (8 codons on -1)
      const intron = "GTAAAAAAAAAAAAAAAAAAAAAG"; // 24 bp intron (must stay untouched!)
      const exon2Fwd = "GCCGCTGGTCTGGAACTTCAT"; // 21 bp (starts with ATG on -1: RC of CAT is ATG)
      const flank = "CCCCCCCCCCCCCCCCCCCCCCCC";
      const seq = flank + exon1Fwd + intron + exon2Fwd + flank;

      const multiExonConstruct: Construct = {
        ...PUC19_CONSTRUCT,
        id: "test-multi-exon",
        name: "MultiExonRev",
        topology: "linear",
        sequence: seq,
        features: [
          {
            id: "rev-spliced-cds",
            name: "RevSpliced",
            type: "CDS",
            segments: [
              { start: flank.length, end: flank.length + exon1Fwd.length },
              {
                start: flank.length + exon1Fwd.length + intron.length,
                end: flank.length + exon1Fwd.length + intron.length + exon2Fwd.length,
              },
            ],
            strand: -1,
            color: "#10B981",
          },
        ],
        primers: [],
        alignments: [],
      };

      const feat = multiExonConstruct.features[0];
      const origProt = translateFeature(multiExonConstruct, feat);
      expect(origProt.startsWith("M")).toBe(true);
      expect(origProt.endsWith("*")).toBe(true);

      const res = optimizeCodons(multiExonConstruct, {
        organism: "ecoli",
        cdsStart: feat.segments[0].start,
        cdsEnd: feat.segments[1].end,
        seed: 7,
      });

      expect(res.proteinIdentityVerified).toBe(true);
      expect(res.updatedConstruct).toBeDefined();
      expect(translateFeature(res.updatedConstruct!, feat)).toBe(origProt);

      // Intron must be 100% preserved!
      const intronStart = flank.length + exon1Fwd.length;
      expect(
        res.updatedConstruct!.sequence.slice(intronStart, intronStart + intron.length),
      ).toBe(intron);
    });

    it("cleanly back-translates protein Construct instead of treating amino acids as DNA codons", () => {
      // Include amino acid letters like A, C, G, T that look like DNA bases alongside M, V, S, K, E, L, F
      const proteinSeq = "MVSKGEELFTGVVPILVELDGDVNGHKFSVSGEGEGDATYGKLTLKFICTTGKLPVPWPTLVTTLTYGVQCFSRYPDHMKQHDFFKSAMPEGYVQERTIFFKDDGNYKTRAEVKFEGDTLVNRIELKGIDFKEDGNILGHKLEYNYNSHNVYIMADKQKNGIKVNFKIRHNIEDGSVQLADHYQQNTPIGDGPVLLPDNHYLSTQSALSKDPNEKRDHMVLLEFVTAAGITLGMDELYK*";
      const protConstruct: Construct = {
        ...PUC19_CONSTRUCT,
        id: "test-egfp-prot",
        name: "eGFP.prot",
        topology: "linear",
        moleculeType: "protein",
        sequence: proteinSeq,
        features: [],
        primers: [],
        alignments: [],
      };

      const res = optimizeCodons(protConstruct, {
        organism: "ecoli",
        avoidEnzymes: ["BsaI"],
        seed: 123,
      });

      expect(res.proteinIdentityVerified).toBe(true);
      expect(res.proteinSequence).toBe(proteinSeq);
      expect(res.optimizedSequence.length).toBe(proteinSeq.length * 3);
      expect(/^[ACGT]+$/.test(res.optimizedSequence)).toBe(true);
      expect(translateDna(res.optimizedSequence, { includeStopSymbol: true })).toBe(
        proteinSeq,
      );
      // Never splice DNA into a protein Construct
      expect(res.updatedConstruct).toBeUndefined();
      expect(res.warnings.some((w) => w.includes('moleculeType "protein"'))).toBe(true);
    });
  });

  // ==========================================================================
  // 2. XML .plist Infinite Loop Protection
  // ==========================================================================
  describe("Malformed XML plist termination", () => {
    it("rejects malformed XML plist <dict>garbage</dict> immediately (<50ms)", () => {
      const malformedInputs = [
        "<plist><dict>garbage</dict></plist>",
        "<plist><dict><key>ValidKey</key>garbage</dict></plist>",
        "<plist><dict><array>garbage</array></dict></plist>",
        "<plist><dict><string>unclosed",
        "<plist><dict></array></dict></plist>",
      ];

      for (const badXml of malformedInputs) {
        const t0 = performance.now();
        expect(() => parseXmlPlist(badXml)).toThrow(/Malformed XML plist/i);
        expect(performance.now() - t0).toBeLessThan(50);
      }
    });

    it("records a PARSE_ERROR diagnostic in SnapGene migrator for malformed XML plist without hanging", () => {
      const t0 = performance.now();
      const bundle = migrateSnapGeneFiles([
        {
          relativePath: "com.gslbiotech.SnapGene.plist",
          bytes: new TextEncoder().encode("<plist><dict>garbage</dict></plist>"),
        },
      ]);
      expect(performance.now() - t0).toBeLessThan(50);
      expect(bundle.diagnostics.some((d) => d.code === "PARSE_ERROR")).toBe(true);
    });
  });

  // ==========================================================================
  // 3. Binary Parser Hardening: ZTR, SCF, ABIF, ZIP CRC-32, ZIP-Slip, SnapGene
  // ==========================================================================
  describe("Binary parser bounds, CRC-32, decompression caps & ZIP-slip hardening", () => {
    it("rejects malformed .ztr with huge RLE uncompLen = 0xFFFFFFFF without OOM", () => {
      // 10-byte ZTR v1.2 header + BASE chunk with RLE filter (0x01) claiming 0xFFFFFFFF bytes
      const buf = new Uint8Array(10 + 4 + 4 + 4 + 7);
      const magic = [0xae, 0x5a, 0x54, 0x52, 0x0d, 0x0a, 0x1a, 0x0a];
      buf.set(magic, 0);
      buf[8] = 1;
      buf[9] = 2;
      // Chunk type "BASE"
      buf.set([0x42, 0x41, 0x53, 0x45], 10);
      const view = new DataView(buf.buffer);
      view.setUint32(14, 0, false); // metaLen = 0
      view.setUint32(18, 7, false); // dataLen = 7
      // Payload: [fmt=1 (RLE)][uncompLen=0xFFFFFFFF u32le][guardByte=0x00][data=0x41]
      buf[22] = 1;
      view.setUint32(23, 0xffffffff, true);
      buf[27] = 0x00;
      buf[28] = 0x41;

      const t0 = performance.now();
      expect(() => parseZtr(buf, "bomb.ztr")).toThrow(/exceeds maximum allowed size/i);
      expect(performance.now() - t0).toBeLessThan(50);
    });

    it("rejects malformed .scf with out-of-bounds numSamples / offsets cleanly", () => {
      const buf = new Uint8Array(128);
      buf.set([0x2e, 0x73, 0x63, 0x66], 0); // ".scf"
      const view = new DataView(buf.buffer);
      view.setUint32(4, 1_000_000, false); // numSamples
      view.setUint32(8, 128, false); // samplesOffset
      view.setUint32(12, 500, false); // numBases
      view.setUint32(24, 128, false); // basesOffset
      buf.set([0x33, 0x2e, 0x30, 0x30], 36); // "3.00"
      view.setUint32(40, 2, false); // sampleSize = 2

      expect(() => parseScf(buf, "truncated.scf")).toThrow(/exceeds file length/i);
    });

    it("rejects truncated .ab1 cleanly instead of returning silent empty sequence", () => {
      // Minimal ABIF header + 1 directory entry PBAS1 claiming 500 bytes at offset 200 (EOF is 62)
      const buf = new Uint8Array(34 + 28);
      buf.set([0x41, 0x42, 0x49, 0x46], 0); // "ABIF"
      const view = new DataView(buf.buffer);
      view.setUint16(4, 101, false); // version
      view.setUint32(18, 1, false); // numDirEntries = 1
      view.setUint32(26, 34, false); // dirOffset = 34

      // Directory entry at offset 34: tag "PBAS", tagNum 1, elemType 2, elemSize 1, numElems 500, dataSize 500, dataOffset 200
      buf.set([0x50, 0x42, 0x41, 0x53], 34);
      view.setUint32(38, 1, false);
      view.setUint16(42, 2, false);
      view.setUint16(44, 1, false);
      view.setUint32(46, 500, false);
      view.setUint32(50, 500, false);
      view.setUint32(54, 200, false);

      expect(() => parseAb1(buf, "truncated.ab1")).toThrow(/Truncated ABIF file/i);
    });

    it("detects tampered ZIP CRC-32 checksums on stored entries", () => {
      const zip = createZipArchive([
        { path: "hello.txt", data: "Hello pVault bioinformatics!" },
      ]);
      // Tamper with a payload byte right after the 30-byte local header + 9-byte filename
      const tampered = zip.slice();
      tampered[39] ^= 0xff;
      expect(() => readZipEntries(tampered)).toThrow(/CRC-32 mismatch/i);
    });

    it("enforces decompression output cap in inflateRaw", () => {
      // Stored RFC 1951 block of 100 bytes with maxOutputBytes = 32
      const rawBlock = new Uint8Array(5 + 100);
      rawBlock[0] = 0x01; // BFINAL=1, BTYPE=00
      rawBlock[1] = 100;
      rawBlock[2] = 0;
      rawBlock[3] = 100 ^ 0xff;
      rawBlock[4] = 0xff;
      expect(() => inflateRaw(rawBlock, 32)).toThrow(/exceeded maximum allowed size/i);
    });

    it("emits PARSE_ERROR diagnostic for corrupted Benchling ZIP without aborting migration", () => {
      const validFasta = new TextEncoder().encode(">ValidInsert\nATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACGGCGACGTAA\n");
      const corruptedZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xde, 0xad, 0xbe, 0xef]);

      const bundle = migrateBenchlingFiles([
        { relativePath: "corrupted_export.zip", bytes: corruptedZip },
        { relativePath: "plasmids/ValidInsert.fasta", bytes: validFasta },
      ]);

      expect(bundle.diagnostics.some((d) => d.code === "PARSE_ERROR" && d.file === "corrupted_export.zip")).toBe(true);
      expect(bundle.constructs.length).toBe(1);
      expect(bundle.constructs[0].construct.name).toBe("ValidInsert");
    });

    it("sanitizes ZIP-slip paths (../../outside_note_escape.html) in readZipEntries and Benchling migration", () => {
      expect(sanitizeZipEntryPath("../../outside_note_escape.html")).toBe(
        "outside_note_escape.html",
      );
      expect(sanitizeZipEntryPath("C:\\..\\..\\evil\\nested\\file.gb")).toBe(
        "evil/nested/file.gb",
      );
      expect(sanitizeZipEntryPath("/etc/passwd")).toBe("etc/passwd");

      const evilZip = createZipArchive([
        {
          path: "../../outside_note_escape.html",
          data: "<html><head><title>PwnedNote</title></head><body><h1>Escape Test</h1></body></html>",
        },
        {
          path: "folder/../../also_escaped/note2.html",
          data: "<html><body><h1>Note 2</h1></body></html>",
        },
      ]);

      const entries = readZipEntries(evilZip);
      expect(entries.every((e) => !e.path.includes("..") && !e.path.startsWith("/"))).toBe(true);

      const bundle = migrateBenchlingFiles([
        { relativePath: "benchling_export.zip", bytes: evilZip },
      ]);
      expect(bundle.labNotes.length).toBe(2);
      for (const note of bundle.labNotes) {
        expect(note.folder).not.toContain("..");
        expect(note.folder.startsWith("/")).toBe(false);
      }
      expect(bundle.labNotes[0].folder).toBe("");
    });

    it("rejects 19-byte cookie-only SnapGene .dna files cleanly", () => {
      const cookieOnly = new Uint8Array(19);
      cookieOnly[0] = 0x09;
      const view = new DataView(cookieOnly.buffer);
      view.setUint32(1, 14, false);
      cookieOnly.set(new TextEncoder().encode("SnapGene"), 5);
      view.setUint16(13, 1, false); // DNA
      view.setUint16(15, 14, false);
      view.setUint16(17, 4, false);

      expect(() => parseSnapGeneDetailed(cookieOnly, "empty.dna")).toThrow(
        /missing required sequence packet/i,
      );
      expect(() => parseSnapGene(cookieOnly, "empty.dna")).toThrow(
        /missing required sequence packet/i,
      );
    });

    it("preserves unknown 0x01 SnapGene packet verbatim and rejects writing protein construct as .dna", () => {
      // Build cookie + 0x01 packet + 0x00 packet
      const validDna = writeSnapGene(PUC19_CONSTRUCT);
      const pkt01Payload = new Uint8Array([0x01, 0xaa, 0xbb, 0xcc]);
      const pkt01 = new Uint8Array(5 + pkt01Payload.length);
      pkt01[0] = 0x01;
      new DataView(pkt01.buffer).setUint32(1, pkt01Payload.length, false);
      pkt01.set(pkt01Payload, 5);

      const with01 = new Uint8Array(validDna.length + pkt01.length);
      with01.set(validDna, 0);
      with01.set(pkt01, validDna.length);

      const parsed = parseSnapGeneDetailed(with01, "with01.dna");
      expect(
        parsed.construct.metadata.preservedSnapGenePackets?.some(
          (p) => p.packetType === 0x01,
        ),
      ).toBe(true);

      // Re-writing preserves 0x01 packet
      const rewritten = writeSnapGene(parsed.construct);
      const reparsed = parseSnapGeneDetailed(rewritten, "rewritten.dna");
      expect(reparsed.packetTypesSeen).toContain(0x01);

      // Protein construct writing rules
      const protConstruct: Construct = {
        ...PUC19_CONSTRUCT,
        id: "test-prot-sg",
        name: "MyProtein",
        topology: "linear",
        moleculeType: "protein",
        sequence: "MVSKGEELFT",
        features: [],
        primers: [],
        alignments: [],
      };
      expect(() => writeSnapGene(protConstruct, { format: "dna" })).toThrow(
        /Cannot write protein construct/i,
      );
      const protBytes = writeSnapGene(protConstruct);
      const parsedProt = parseSnapGeneDetailed(protBytes, "MyProtein.prot");
      expect(parsedProt.packetTypesSeen).toContain(0x15);
      expect(parsedProt.construct.moleculeType).toBe("protein");
      expect(parsedProt.construct.sequence).toBe("MVSKGEELFT");
    });
  });

  // ==========================================================================
  // 4. Native .pvault.json Strict Schema Validation
  // ==========================================================================
  describe("Strict .pvault.json nested schema validation", () => {
    it("rejects malformed features missing segments, invalid strand, or out-of-bounds coords", () => {
      const validJson = JSON.parse(writePvault(PUC19_CONSTRUCT));

      // Missing segments
      const missingSegs = structuredClone(validJson);
      missingSegs.features = [{ id: "f1", name: "BadFeat", type: "CDS", strand: 1, color: "#fff" }];
      expect(() => parsePvault(JSON.stringify(missingSegs))).toThrow(/non-empty segments array/i);

      // Empty segments
      const emptySegs = structuredClone(validJson);
      emptySegs.features = [{ id: "f1", name: "EmptySegs", type: "CDS", segments: [], strand: 1, color: "#fff" }];
      expect(() => parsePvault(JSON.stringify(emptySegs))).toThrow(/non-empty segments array/i);

      // Invalid strand
      const badStrand = structuredClone(validJson);
      badStrand.features = [
        { id: "f1", name: "BadStrand", type: "CDS", segments: [{ start: 0, end: 10 }], strand: 2, color: "#fff" },
      ];
      expect(() => parsePvault(JSON.stringify(badStrand))).toThrow(/invalid strand/i);

      // Out-of-bounds segment end
      const oobSeg = structuredClone(validJson);
      oobSeg.features = [
        { id: "f1", name: "Oob", type: "CDS", segments: [{ start: 0, end: 999999 }], strand: 1, color: "#fff" },
      ];
      expect(() => parsePvault(JSON.stringify(oobSeg))).toThrow(/exceeds sequence length/i);

      // Malformed primer strand
      const badPrimer = structuredClone(validJson);
      badPrimer.primers = [
        { id: "p1", name: "BadP", sequence: "ACGTACGTACGTACGTACGT", start: 0, end: 20, strand: 0 },
      ];
      expect(() => parsePvault(JSON.stringify(badPrimer))).toThrow(/strand must be 1 or -1/i);
    });
  });

  // ==========================================================================
  // 5. PCR/SDM Mutagenesis Guards & Reverse-Strand Codon Change
  // ==========================================================================
  describe("designMutagenesis guards & +1/-1 strand codon_change", () => {
    it("rejects NaN, non-finite, and out-of-bounds positions without wiping features", () => {
      expect(() =>
        designMutagenesis(PUC19_CONSTRUCT, {
          mode: "substitution",
          position: Number.NaN,
          newSequence: "AAA",
        }),
      ).toThrow(RangeError);

      expect(() =>
        designMutagenesis(PUC19_CONSTRUCT, {
          mode: "insertion",
          position: -5,
          newSequence: "GGG",
        }),
      ).toThrow(RangeError);

      expect(() =>
        designMutagenesis(PUC19_CONSTRUCT, {
          mode: "deletion",
          position: PUC19_CONSTRUCT.sequence.length + 10,
          length: 5,
        }),
      ).toThrow(RangeError);

      // Sequence operations also reject NaN directly
      expect(() => replaceRange(PUC19_CONSTRUCT, Number.NaN, 10, "AAA")).toThrow(RangeError);
      expect(() => deleteRange(PUC19_CONSTRUCT, 0, Number.NaN)).toThrow(RangeError);
      expect(() => insertSequence(PUC19_CONSTRUCT, Number.NaN, "AAA")).toThrow(RangeError);
    });

    it("rejects linear-template SDM within 20 bp of ends (preventing 0-nt reverse primers)", () => {
      const linearConstruct: Construct = {
        ...PUC19_CONSTRUCT,
        id: "linear-sdm-test",
        topology: "linear",
      };

      expect(() =>
        designMutagenesis(linearConstruct, {
          mode: "substitution",
          position: 0,
          newSequence: "AAA",
        }),
      ).toThrow(/at least 20 bp/i);

      expect(() =>
        designMutagenesis(linearConstruct, {
          mode: "substitution",
          position: linearConstruct.sequence.length - 10,
          newSequence: "AAA",
        }),
      ).toThrow(/at least 20 bp/i);

      // Middle of linear template succeeds with non-empty primers and circular-template warning
      const ok = designMutagenesis(linearConstruct, {
        mode: "substitution",
        position: 500,
        newSequence: "GGG",
      });
      expect(ok.primers[0].sequence.length).toBeGreaterThanOrEqual(18);
      expect(ok.primers[1].sequence.length).toBeGreaterThanOrEqual(18);
      expect(ok.warnings.some((w) => /circular/i.test(w))).toBe(true);
    });

    it("executes codon_change accurately on BOTH +1 strand (eGFP) and -1 strand (AmpR) CDS features", () => {
      // +1 strand: eGFP Y66H
      const fwdRes = designMutagenesis(PET28A_EGFP_CONSTRUCT, {
        mode: "codon_change",
        cdsFeatureName: "eGFP",
        aaMutation: "Y66H",
      });
      const egfpFeat = fwdRes.construct.features.find((f) => f.name === "eGFP")!;
      expect(translateFeature(fwdRes.construct, egfpFeat)[66]).toBe("H");

      // -1 strand: pUC19 AmpR S2A (residue 2 of MSIQHFRV... is S -> A)
      const revRes = designMutagenesis(PUC19_CONSTRUCT, {
        mode: "codon_change",
        cdsFeatureName: "AmpR",
        aaMutation: "S2A",
      });
      const ampR = revRes.construct.features.find((f) => f.name === "AmpR")!;
      const origAmpProt = translateFeature(PUC19_CONSTRUCT, ampR);
      const mutAmpProt = translateFeature(revRes.construct, ampR);
      expect(origAmpProt[1]).toBe("S");
      expect(mutAmpProt[1]).toBe("A");
      expect(mutAmpProt.slice(2)).toBe(origAmpProt.slice(2));
      expect(mutAmpProt[0]).toBe(origAmpProt[0]);

      // Reject no-op mutation (M1M) cleanly
      expect(() =>
        designMutagenesis(PUC19_CONSTRUCT, {
          mode: "codon_change",
          cdsFeatureName: "AmpR",
          aaMutation: "M1M",
        }),
      ).toThrow(/No-op codon mutation/i);
    });
  });

  // ==========================================================================
  // 6. High-Throughput Vault Merge Scaling (O(1) Map Lookup)
  // ==========================================================================
  describe("mergeMigrationBundle O(1) scaling and correctness", () => {
    it("merges 500 existing + 500 incoming constructs in milliseconds with exact conflict resolution", () => {
      const baseSeq = PUC19_CONSTRUCT.sequence;
      const existing = createEmptyVaultState();
      const incomingConstructs: MigrationBundle["constructs"] = [];

      const toDnaPrefix = (n: number): string =>
        n
          .toString(4)
          .padStart(10, "0")
          .replace(/[0-3]/g, (d) => "ACGT"[Number(d)]);

      for (let i = 0; i < 500; i++) {
        const uniqueSeq = toDnaPrefix(i) + baseSeq.slice(10);
        existing.constructs.push({
          ...PUC19_CONSTRUCT,
          id: `existing-${i}`,
          name: `Plasmid_${i}`,
          sequence: uniqueSeq,
        });
      }

      // 250 exact name conflicts + 250 brand new constructs
      for (let i = 0; i < 500; i++) {
        const isConflict = i < 250;
        const name = isConflict ? `Plasmid_${i}` : `NewPlasmid_${i}`;
        const seq = isConflict
          ? existing.constructs[i].sequence
          : toDnaPrefix(i + 10_000) + baseSeq.slice(10);
        incomingConstructs.push({
          folder: "imported",
          sourceFile: `${name}.dna`,
          originalFormat: "snapgene-dna",
          construct: {
            ...PUC19_CONSTRUCT,
            id: `incoming-${i}`,
            name,
            sequence: seq,
          },
        });
      }

      const bundle: MigrationBundle = {
        schemaVersion: "1.0.0",
        source: "snapgene",
        detectedAt: new Date().toISOString(),
        constructs: incomingConstructs,
        customFeatures: [],
        enzymeSets: [],
        oligos: [],
        crisprGuides: [],
        labNotes: [],
        diagnostics: [],
      };

      const t0 = performance.now();
      const skipRes = mergeMigrationBundle(existing, bundle, "skip");
      const elapsed = performance.now() - t0;

      expect(elapsed).toBeLessThan(250);
      expect(skipRes.summary.counts.constructs.skipped).toBe(250);
      expect(skipRes.summary.counts.constructs.imported).toBe(250);
      expect(skipRes.mergedState.constructs.length).toBe(750);

      const overwriteRes = mergeMigrationBundle(existing, bundle, "overwrite");
      expect(overwriteRes.summary.counts.constructs.overwritten).toBe(250);
      expect(overwriteRes.summary.counts.constructs.imported).toBe(250);
      expect(overwriteRes.mergedState.constructs.length).toBe(750);

      const renameRes = mergeMigrationBundle(existing, bundle, "rename");
      expect(renameRes.summary.counts.constructs.renamed).toBe(250);
      expect(renameRes.summary.counts.constructs.imported).toBe(500);
      expect(renameRes.mergedState.constructs.length).toBe(1000);
    });
  });

  // ==========================================================================
  // 7. Circular Origin-Wrapping Consistency Audit
  // ==========================================================================
  describe("Circular origin-wrapping consistency", () => {
    it("extractPart keeps wrapsOrigin consistent with sliceCircular when start === end", () => {
      const emptyPart = extractPart({
        construct: PUC19_CONSTRUCT,
        start: 400,
        end: 400,
      });
      expect(emptyPart.sequence).toBe("");
      expect(emptyPart.wrapsOrigin).toBe(false);

      const wrapPart = extractPart({
        construct: PUC19_CONSTRUCT,
        start: 2600,
        end: 100,
      });
      expect(wrapPart.wrapsOrigin).toBe(true);
      expect(wrapPart.sequence.length).toBe(PUC19_CONSTRUCT.sequence.length - 2600 + 100);
    });
  });
});
