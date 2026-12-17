import { describe, expect, it } from "vitest";
import { REBASE_ENZYMES, getEnzyme } from "@pstash/bio-data";
import type { Construct, CrisprGuide, Feature } from "./types/construct";
import {
  GENETIC_CODES,
  IUPAC_DNA_CODES,
  deleteRange,
  extractFeatureSequence,
  insertSequence,
  replaceRange,
  reverseComplement,
  reverseComplementConstruct,
  rotateOrigin,
  translateCodon,
  translateDna,
  translateFeature,
  translateSixFrames,
} from "./sequence/index";
import {
  areOverhangsCompatible,
  findRestrictionSites,
  simulateDigest,
} from "./enzymes/index";
import { optimizeCodons } from "./codon/index";
import {
  cloneGibsonAssembly,
  cloneGoldenGate,
  domesticateSequence,
} from "./cloning/index";
import { verifyWholePlasmid } from "./alignment/index";
import {
  parseEmbl,
  parseFasta,
  parseGenBank,
  parseGff3,
  writeEmbl,
  writeFasta,
  writeGenBank,
  writeGff3,
} from "./parsers/index";

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ACGT = "ACGT";
const IUPAC = "ACGTRYSWKMBDHVN";

function randomSeq(rng: () => number, len: number, alphabet = ACGT): string {
  let out = "";
  for (let i = 0; i < len; i++) {
    out += alphabet[Math.floor(rng() * alphabet.length)];
  }
  return out;
}

function randomInt(rng: () => number, minInclusive: number, maxExclusive: number): number {
  return minInclusive + Math.floor(rng() * (maxExclusive - minInclusive));
}

function makeConstruct(
  overrides: Partial<Construct> & Pick<Construct, "sequence">,
): Construct {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    schemaVersion: "1.0.0",
    id: overrides.id ?? "fuzz-construct",
    name: overrides.name ?? "FuzzConstruct",
    topology: overrides.topology ?? "circular",
    moleculeType: overrides.moleculeType ?? "dsDNA",
    sequence: overrides.sequence,
    features: overrides.features ?? [],
    primers: overrides.primers ?? [],
    history: overrides.history ?? [],
    alignments: overrides.alignments ?? [],
    ...(overrides.crisprGuides !== undefined
      ? { crisprGuides: overrides.crisprGuides }
      : {}),
    metadata: overrides.metadata ?? {
      createdAt: now,
      updatedAt: now,
      sourceFormat: "pstash",
      methylation: { dam: false, dcm: false, cpg: false },
      tags: [],
    },
  };
}

function makeCdsDna(rng: () => number, numCodons: number, tableId = 1): string {
  const code = GENETIC_CODES[tableId] ?? GENETIC_CODES[1];
  const sense = Object.entries(code.codons)
    .filter(([, aa]) => aa !== "*")
    .map(([c]) => c);
  const stops = Array.from(code.stopCodons);
  const starts = Array.from(code.startCodons);
  const start =
    tableId === 4 || tableId === 11
      ? starts[Math.floor(rng() * starts.length)]
      : "ATG";
  let body = "";
  for (let i = 0; i < Math.max(1, numCodons - 2); i++) {
    body += sense[Math.floor(rng() * sense.length)];
  }
  const stop = stops[Math.floor(rng() * stops.length)];
  return start + body + stop;
}

function referenceTranslateCodon(codon: string, tableId: number): string {
  const code = GENETIC_CODES[tableId];
  const b0 = IUPAC_DNA_CODES[codon[0]];
  const b1 = IUPAC_DNA_CODES[codon[1]];
  const b2 = IUPAC_DNA_CODES[codon[2]];
  const set = new Set<string>();
  for (const a of b0) {
    for (const b of b1) {
      for (const c of b2) {
        set.add(code.codons[a + b + c]);
      }
    }
  }
  if (set.size === 1) return set.values().next().value!;
  if (set.size === 2) {
    if (set.has("D") && set.has("N")) return "B";
    if (set.has("E") && set.has("Q")) return "Z";
    if (set.has("I") && set.has("L")) return "J";
  }
  return "X";
}

describe("Pure-TS Differential & Property Fuzz Suite (1,100+ randomized cases)", () => {
  it("Category 1a: verifies all 3,375 IUPAC codons x 6 genetic tables (1,2,3,4,5,11) including Table 4 and B/Z/J", () => {
    // Verify NCBI Table 4 exact definition
    const t4 = GENETIC_CODES[4];
    expect(t4).toBeDefined();
    expect(t4.codons.TGA).toBe("W");
    expect(Array.from(t4.stopCodons).sort()).toEqual(["TAA", "TAG"]);
    expect(Array.from(t4.startCodons).sort()).toEqual([
      "ATA",
      "ATC",
      "ATG",
      "ATT",
      "CTG",
      "GTG",
      "TTA",
      "TTG",
    ]);

    // Exhaustive 3,375 x 6 = 20,250 IUPAC codon verification
    for (const tableId of [1, 2, 3, 4, 5, 11]) {
      for (let i = 0; i < IUPAC.length; i++) {
        for (let j = 0; j < IUPAC.length; j++) {
          for (let k = 0; k < IUPAC.length; k++) {
            const codon = IUPAC[i] + IUPAC[j] + IUPAC[k];
            expect(translateCodon(codon, tableId)).toBe(
              referenceTranslateCodon(codon, tableId),
            );
          }
        }
      }
    }

    // Spot-check B, Z, J across tables
    expect(translateDna("RAYSARMTCWTATGA", { table: 4 })).toBe("BZJJW");
    expect(translateDna("RAYSARMTCWTATGA", { table: 1 })).toBe("BZJJ*");
    expect(translateDna("RAYSARMTCWTATGA", { table: 2 })).toBe("BZJXW");
    expect(translateDna("TTATGAATATAA", { table: 4, convertStartCodonToM: true })).toBe("MWI*");
  });

  it("Category 1b: fuzzes 250 coordinate edits, circular CRISPR cutPosition wrapping, and Table 4 codon optimization", () => {
    const rng = createPrng(42001);

    // 100 randomized translation + RC + 6-frame checks
    for (let i = 0; i < 100; i++) {
      const table = [1, 2, 4, 11][i % 4];
      const len = randomInt(rng, 18, 96);
      const seq = randomSeq(rng, len, i % 3 === 0 ? IUPAC : ACGT);
      const rc = reverseComplement(seq, false);
      expect(reverseComplement(rc, false)).toBe(seq);

      const frame = (i % 3) as 0 | 1 | 2;
      const prot = translateDna(seq, { table, frame, includeStopSymbol: true });
      const six = translateSixFrames(seq, { table });
      expect(six.byFrame[(frame + 1) as 1 | 2 | 3]).toBe(prot);
      expect(six.byFrame[(-(frame + 1)) as -1 | -2 | -3]).toBe(
        translateDna(rc, { table, frame, includeStopSymbol: true }),
      );
    }

    // 100 randomized circular CRISPR coordinate invariants (deleteRange / replaceRange / rotateOrigin / RC)
    for (let i = 0; i < 100; i++) {
      const L = randomInt(rng, 60, 220);
      const seq = randomSeq(rng, L);
      const editLen = randomInt(rng, 4, 24);
      const editStart = L - editLen;
      const editEnd = L;
      const rep = randomSeq(rng, randomInt(rng, 0, 15));
      const guides: CrisprGuide[] = [
        {
          id: `g-${i}-suffix`,
          casEnzyme: "SpCas9",
          spacer: seq.slice(Math.max(0, editStart - 20), editStart).padEnd(20, "A"),
          pam: "AGG",
          strand: 1,
          start: Math.max(0, editStart - 15),
          end: L - 1,
          cutPosition: L - randomInt(rng, 1, Math.max(2, editLen)),
          onTargetScore: 55,
          specificityScore: 90,
          gcPercent: 50,
          hasPolyT: false,
        },
        {
          id: `g-${i}-front`,
          casEnzyme: "SpCas9",
          spacer: seq.slice(0, 20),
          pam: "TGG",
          strand: 1,
          start: 2,
          end: 22,
          cutPosition: 19,
          onTargetScore: 60,
          specificityScore: 90,
          gcPercent: 50,
          hasPolyT: false,
        },
      ];
      const circ = makeConstruct({ topology: "circular", sequence: seq, crisprGuides: guides });

      const delC = deleteRange(circ, editStart, editEnd);
      expect(delC.sequence.length).toBe(L - editLen);
      for (const g of delC.crisprGuides ?? []) {
        expect(g.cutPosition).toBeGreaterThanOrEqual(0);
        expect(g.cutPosition).toBeLessThan(delC.sequence.length);
      }

      const repC = replaceRange(circ, editStart, editEnd, rep);
      expect(repC.sequence.length).toBe(L - editLen + rep.length);
      for (const g of repC.crisprGuides ?? []) {
        expect(g.cutPosition).toBeGreaterThanOrEqual(0);
        expect(g.cutPosition).toBeLessThan(repC.sequence.length);
      }

      const shift = randomInt(rng, 1, L);
      const rot = rotateOrigin(circ, shift);
      for (const g of rot.crisprGuides ?? []) {
        expect(g.cutPosition).toBeGreaterThanOrEqual(0);
        expect(g.cutPosition).toBeLessThan(L);
      }
      const round = rotateOrigin(rot, L - shift);
      expect(round.sequence).toBe(seq);
      expect((round.crisprGuides ?? []).map((g) => g.cutPosition)).toEqual(
        guides.map((g) => g.cutPosition),
      );

      const rcTwice = reverseComplementConstruct(reverseComplementConstruct(circ));
      expect(rcTwice.sequence).toBe(seq);
      expect((rcTwice.crisprGuides ?? []).map((g) => g.cutPosition)).toEqual(
        guides.map((g) => g.cutPosition),
      );

      const ins = insertSequence(circ, randomInt(rng, 0, L + 1), "ACGTAC");
      expect(ins.sequence.length).toBe(L + 6);
    }

    // 50 Table 4 codon optimization invariants (with internal TGA = W and BsaI avoidance)
    for (let i = 0; i < 50; i++) {
      const baseCds = makeCdsDna(rng, randomInt(rng, 12, 30), 4);
      const cds = baseCds.slice(0, 6) + "TGAGGTCTC" + baseCds.slice(15);
      const feat: Feature = {
        id: `t4-${i}`,
        name: "MycoCds",
        type: "CDS",
        segments: [{ start: 6, end: 6 + cds.length }],
        strand: 1,
        color: "#22C55E",
        translationTable: 4,
      };
      const c = makeConstruct({
        topology: "linear",
        sequence: "AAAAAA" + cds + "TTTTTT",
        features: [feat],
      });
      const expectedProt = translateFeature(c, feat);
      expect(expectedProt.slice(0, -1)).not.toContain("*");

      const opt = optimizeCodons(c, {
        organism: (["ecoli", "human", "yeast"] as const)[i % 3],
        featureName: "MycoCds",
        avoidEnzymes: ["BsaI"],
        seed: i + 100,
      });
      expect(opt.proteinIdentityVerified).toBe(true);
      expect(opt.proteinSequence).toBe(expectedProt);
      expect(opt.remainingForbiddenSites).toHaveLength(0);
      expect(translateFeature(opt.updatedConstruct!, feat)).toBe(expectedProt);
    }
  });

  it("Category 2: fuzzes 250 restriction digest invariants (REBASE fixes, Type IIB dual cuts, 0-bp deduplication, linear end cuts)", () => {
    const rng = createPrng(42002);

    // Specific catalog invariants
    const rrui = getEnzyme("RruI")!;
    expect(rrui.recognitionSeq).toBe("TCGCGA");
    expect(rrui.topCutOffset).toBe(3);
    expect(rrui.bottomCutOffset).toBe(3);
    expect(rrui.isPalindromic).toBe(true);
    expect(rrui.isoschizomers).toContain("NruI");

    const sgei = getEnzyme("SgeI")!;
    expect(sgei.recognitionSeq).toBe("CNNG");
    expect(sgei.isPalindromic).toBe(false);
    expect(sgei.methylation.cpg).toBe("required");

    for (const [name, motif, expFrags] of [
      ["AjuI", "GAACCCCCCCTTGG", [35 - 7, 32, 35 - 11]],
      ["AloI", "GAACCCCCCCTCC", [35 - 7, 32, 35 - 12]],
      ["BplI", "GAGAAAAACTC", [35 - 8, 32, 35 - 13]],
    ] as const) {
      const enz = getEnzyme(name)!;
      expect(enz.upstreamTopCutOffset).toBeDefined();
      expect(enz.upstreamBottomCutOffset).toBeDefined();
      const seq = "A".repeat(35) + motif + "A".repeat(35);
      const sites = findRestrictionSites(makeConstruct({ topology: "linear", sequence: seq }), {
        enzymeNames: [name],
      });
      expect(sites).toHaveLength(2);
      const frags = simulateDigest(makeConstruct({ topology: "linear", sequence: seq }), [name]);
      expect(frags.map((f) => f.length)).toEqual(expFrags);
    }

    // Shared topCut never emits 0-bp fragments
    const fseHae = simulateDigest(
      makeConstruct({ topology: "linear", sequence: "A".repeat(15) + "GGCCGGCC" + "T".repeat(15) }),
      ["FseI", "HaeIII"],
    );
    expect(fseHae.every((f) => f.length > 0)).toBe(true);
    expect(fseHae.map((f) => f.length)).toEqual([17, 4, 17]);

    const ecoXmn = simulateDigest(
      makeConstruct({ topology: "linear", sequence: "A".repeat(15) + "GAAAGAATTC" + "T".repeat(15) }),
      ["EcoRI", "XmnI"],
    );
    expect(ecoXmn.every((f) => f.length > 0)).toBe(true);
    expect(ecoXmn.map((f) => f.length)).toEqual([20, 20]);

    // Linear edge cut past end never invents spurious 4-bp fragments
    expect(
      simulateDigest(
        makeConstruct({ topology: "linear", sequence: "G".repeat(30) + "AATT" }),
        ["TspEI"],
      ),
    ).toHaveLength(1);
    expect(
      simulateDigest(
        makeConstruct({ topology: "linear", sequence: "A".repeat(20) + "GGATG" + "C".repeat(13) }),
        ["FokI"],
      ),
    ).toHaveLength(1);

    // 250 randomized digest invariants across common/TypeIIS/TypeIIB enzymes
    const pool = REBASE_ENZYMES.filter(
      (e) =>
        e.enzymeClass !== "Nicking" &&
        e.enzymeClass !== "Homing" &&
        e.recognitionSeq.length >= 4 &&
        e.methylation.dam !== "required" &&
        e.methylation.cpg !== "required",
    ).map((e) => e.name);

    for (let i = 0; i < 250; i++) {
      const topology = i % 2 === 0 ? "circular" : "linear";
      const L = randomInt(rng, 200, 750);
      const seq = randomSeq(rng, L);
      const k = 1 + (i % 3);
      const enzymes: string[] = [];
      for (let j = 0; j < k; j++) {
        enzymes.push(pool[Math.floor(rng() * pool.length)]);
      }

      const c = makeConstruct({ topology, sequence: seq });
      const frags = simulateDigest(c, enzymes, { respectMethylation: false });
      expect(frags.length).toBeGreaterThanOrEqual(1);
      for (const f of frags) {
        expect(f.length).toBeGreaterThan(0);
        expect(f.sequence.length).toBe(f.length);
      }
      expect(frags.reduce((sum, f) => sum + f.length, 0)).toBe(L);

      if (topology === "linear") {
        expect(frags.map((f) => f.sequence).join("")).toBe(seq);
      } else {
        const joined = frags.map((f) => f.sequence).join("");
        expect((joined + joined).includes(seq)).toBe(true);
        if (frags.length > 1 || frags[0].leftEnzyme) {
          for (let j = 0; j < frags.length; j++) {
            const next = frags[(j + 1) % frags.length];
            // Only verify self-compatibility when no multi-enzyme collision altered one side's bottomCut independently
            if (frags[j].rightEnzyme === next.leftEnzyme) {
              expect(areOverhangsCompatible(frags[j].rightEnd, next.leftEnd)).toBe(true);
            }
          }
        }
      }
    }
  });

  it("Category 3: fuzzes 150 GenBank / EMBL / FASTA / GFF3 round-trips preserving sequence, topology, and translations", () => {
    const rng = createPrng(42003);

    for (let i = 0; i < 150; i++) {
      const topology = i % 2 === 0 ? "circular" : "linear";
      const L = randomInt(rng, 250, 700);
      let seq = randomSeq(rng, L);
      const cds1 = makeCdsDna(rng, 10, 1);
      const cds2 = makeCdsDna(rng, 9, 4);
      seq =
        seq.slice(0, 20) +
        cds1 +
        seq.slice(20 + cds1.length, 100) +
        reverseComplement(cds2, false) +
        seq.slice(100 + cds2.length);

      const features: Feature[] = [
        {
          id: `f1-${i}`,
          name: "Gene1",
          type: "CDS",
          segments: [{ start: 20, end: 20 + cds1.length }],
          strand: 1,
          color: "#3B82F6",
          translationTable: 1,
        },
        {
          id: `f2-${i}`,
          name: "Gene2",
          type: "CDS",
          segments: [{ start: 100, end: 100 + cds2.length }],
          strand: -1,
          color: "#22C55E",
          translationTable: 4,
        },
      ];
      if (topology === "circular" && i % 3 === 0) {
        features.push({
          id: `wrap-${i}`,
          name: "OriginSpan",
          type: "misc_feature",
          segments: [{ start: L - 15, end: 12 }],
          strand: 1,
          color: "#F59E0B",
        });
      }

      const c = makeConstruct({
        id: `rt-${i}`,
        name: `RoundTrip_${i}`,
        topology,
        sequence: seq,
        features,
      });

      const gb = parseGenBank(writeGenBank(c));
      expect(gb.sequence).toBe(seq);
      expect(gb.topology).toBe(topology);
      expect(gb.features).toHaveLength(features.length);
      expect(translateFeature(gb, gb.features.find((f) => f.name === "Gene2")!)).toBe(
        translateFeature(c, features[1]),
      );

      const embl = parseEmbl(writeEmbl(c));
      expect(embl.sequence).toBe(seq);
      expect(embl.topology).toBe(topology);
      expect(embl.features).toHaveLength(features.length);

      const fa = parseFasta(writeFasta(c));
      expect(fa).toHaveLength(1);
      expect(fa[0].sequence).toBe(seq);

      const gff = parseGff3(writeGff3(c));
      expect(gff.constructs).toHaveLength(1);
      expect(gff.constructs[0].sequence).toBe(seq);
      expect(gff.constructs[0].features).toHaveLength(features.length);
    }
  });

  it("Category 4: fuzzes 150 Golden Gate (edge Type IIS domestication + junction traps) and Gibson assemblies", () => {
    const rng = createPrng(42004);
    const ggMeta: Array<{ name: "BsaI" | "BsmBI" | "BbsI" | "Esp3I" | "SapI" | "PaqCI"; fwd: string; rev: string }> = [
      { name: "BsaI", fwd: "GGTCTC", rev: "GAGACC" },
      { name: "BsmBI", fwd: "CGTCTC", rev: "GAGACG" },
      { name: "BbsI", fwd: "GAAGAC", rev: "GTCTTC" },
      { name: "Esp3I", fwd: "CGTCTC", rev: "GAGACG" },
      { name: "SapI", fwd: "GCTCTTC", rev: "GAAGAGC" },
      { name: "PaqCI", fwd: "CACCTGC", rev: "GCAGGTG" },
    ];

    // Explicit regression: BbsI -1 strand (GTCTTC) at index 5..11 (rawTopCut = -1 < 0)
    const edgeBbsIns = makeConstruct({
      id: "bbs-edge",
      name: "Insert_1",
      topology: "linear",
      sequence: "AAAAAGTCTTCTTTT" + "ATGGCTGAAGTTCGTCTGGCGTTCAAATAA" + "CCCC",
      features: [
        {
          id: "f-bbs",
          name: "EdgeCDS",
          type: "CDS",
          segments: [{ start: 15, end: 45 }],
          strand: 1,
          color: "#06B6D4",
        },
      ],
    });
    const domDirect = domesticateSequence(edgeBbsIns, { enzyme: "BbsI" });
    expect(domDirect.sitesRemaining).toBe(0);
    expect(domDirect.domesticatedConstruct.sequence).not.toContain("GTCTTC");

    const edgeBb = makeConstruct({
      id: "bbs-bb",
      name: "BB",
      topology: "linear",
      sequence: randomSeq(rng, 220),
    });
    const edgeGg = cloneGoldenGate({
      backbone: { construct: edgeBb, label: "BB" },
      inserts: [{ construct: edgeBbsIns, label: "Insert_1" }],
      enzyme: "BbsI",
      autoDomesticate: true,
    });
    expect(edgeGg.goldenGateReport.internalSites).toHaveLength(0);
    expect(
      findRestrictionSites(edgeGg.construct, {
        enzymeNames: ["BbsI"],
        includeBlocked: true,
        methylationOverride: { dam: false, dcm: false, cpg: false },
      }),
    ).toHaveLength(0);

    // 100 randomized Golden Gate assemblies across all 6 enzymes with edge & internal sites
    for (let i = 0; i < 100; i++) {
      const m = ggMeta[i % ggMeta.length];
      let bbSeq = randomSeq(rng, randomInt(rng, 180, 300));
      bbSeq = bbSeq.slice(0, 30) + m.fwd + bbSeq.slice(30 + m.fwd.length);
      const bb = makeConstruct({ id: `bb-${i}`, name: "BB", topology: "linear", sequence: bbSeq });

      const tableId = i % 5 === 0 ? 4 : 1;
      const cds = makeCdsDna(rng, randomInt(rng, 12, 24), tableId);
      const prefix = i % 2 === 0 ? "AAAAA" + m.rev + "TTTT" : m.fwd.slice(2);
      const suffix = i % 2 === 1 ? "AAAA" + m.fwd + "CC" : "GGGG" + m.rev.slice(0, 4);
      const insSeq = prefix + cds + suffix;
      const insFeat: Feature = {
        id: `cds-${i}`,
        name: "GoI",
        type: "CDS",
        segments: [{ start: prefix.length, end: prefix.length + cds.length }],
        strand: 1,
        color: "#10B981",
        translationTable: tableId,
      };
      const ins = makeConstruct({
        id: `ins-${i}`,
        name: "Insert_1",
        topology: "linear",
        sequence: insSeq,
        features: [insFeat],
      });
      const expectedProt = translateFeature(ins, insFeat);

      const gg = cloneGoldenGate({
        backbone: { construct: bb, label: "BB" },
        inserts: [{ construct: ins, label: "Insert_1" }],
        enzyme: m.name,
        autoDomesticate: true,
      });

      expect(gg.goldenGateReport.internalSites).toHaveLength(0);
      expect(
        findRestrictionSites(gg.construct, {
          enzymeNames: [m.name],
          includeBlocked: true,
          methylationOverride: { dam: false, dcm: false, cpg: false },
        }),
      ).toHaveLength(0);
      const outFeat = gg.construct.features.find((f) => f.name === "GoI")!;
      expect(translateFeature(gg.construct, outFeat)).toBe(expectedProt);
    }

    // 50 randomized Gibson assemblies
    for (let i = 0; i < 50; i++) {
      const p1 = makeConstruct({ id: `gp1-${i}`, name: "P1", topology: "linear", sequence: randomSeq(rng, randomInt(rng, 120, 250)) });
      const p2 = makeConstruct({ id: `gp2-${i}`, name: "P2", topology: "linear", sequence: randomSeq(rng, randomInt(rng, 120, 250)) });
      const gib = cloneGibsonAssembly({
        parts: [
          { construct: p1, label: "P1" },
          { construct: p2, label: "P2" },
        ],
      });
      expect(gib.construct.topology).toBe("circular");
      expect(gib.junctions).toHaveLength(2);
      expect(gib.construct.sequence.length).toBeGreaterThan(200);
    }
  });

  it("Category 5: fuzzes 120 whole-plasmid verification trials including cat5_wpp_32, EndPocketSNP, and WT noise piles", () => {
    const rng = createPrng(42005);

    // Exact cat5_wpp_32 regression: L=916 circular, 7x pile, 2-bp GG insertion at 915 (4/4 at depth 4)
    const seq32 = randomSeq(rng, 916);
    const mut32 = seq32.slice(0, 915) + "GG" + seq32.slice(915);
    const reads32 = [
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `span-${i}`,
        sequence: mut32.slice(300) + mut32.slice(0, 300),
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        id: `body-${i}`,
        sequence: seq32.slice(10, 905),
      })),
    ];
    const rep32 = verifyWholePlasmid(
      makeConstruct({ id: "cat5_wpp_32", topology: "circular", sequence: seq32 }),
      reads32,
      { verificationMode: "read_pile" },
    );
    expect(rep32.passed).toBe(false);
    expect(rep32.status).toBe("mismatches");
    expect(rep32.variants.some((v) => v.type === "insertion" && v.readBase === "GG")).toBe(true);

    // 120 randomized verification cases
    for (let i = 0; i < 120; i++) {
      const L = randomInt(rng, 300, 850);
      const seq = randomSeq(rng, L);
      const kind = i % 4;

      if (kind === 0) {
        // EndPocketSNP (depth 2..4 end pocket <5% vs >=5x body) -> MUST fail as mismatches
        const pocketDepth = 2 + (i % 3);
        const trim = Math.max(8, Math.floor(L * 0.03));
        const snpPos = i % 2 === 0 ? L - Math.max(3, Math.floor(trim / 2)) : Math.max(3, Math.floor(trim / 2));
        const alt = ACGT.split("").find((b) => b !== seq[snpPos])!;
        const mut = seq.slice(0, snpPos) + alt + seq.slice(snpPos + 1);
        const reads = [
          ...Array.from({ length: pocketDepth }, (_, k) => ({ id: `pk-${k}`, sequence: mut })),
          ...Array.from({ length: 5 }, (_, k) => ({
            id: `bd-${k}`,
            sequence: i % 2 === 0 ? mut.slice(0, L - trim) : mut.slice(trim),
          })),
        ];
        const rep = verifyWholePlasmid(
          makeConstruct({ id: `ep-${i}`, topology: "linear", sequence: seq }),
          reads,
          { verificationMode: "read_pile" },
        );
        expect(rep.passed).toBe(false);
        expect(rep.status).toBe("mismatches");
        expect(rep.variants.some((v) => v.refPos === snpPos && v.readBase === alt)).toBe(true);
      } else if (kind === 1) {
        // WT >=5x pile with ~1% per-read sequencing noise -> MUST verify
        const reads = Array.from({ length: 6 }, (_, r) => {
          const chars = seq.split("");
          const errPos = (r * 41 + 17) % L;
          chars[errPos] = ACGT.split("").find((b) => b !== chars[errPos])!;
          const rot = (r * 59) % L;
          const rseq = chars.join("");
          const rotSeq = rseq.slice(rot) + rseq.slice(0, rot);
          return {
            id: `wt-${r}`,
            sequence: r % 2 === 1 ? reverseComplement(rotSeq, false) : rotSeq,
          };
        });
        const rep = verifyWholePlasmid(
          makeConstruct({ id: `wt-${i}`, topology: "circular", sequence: seq }),
          reads,
          { verificationMode: "read_pile" },
        );
        expect(rep.passed).toBe(true);
        expect(rep.status).toBe("verified");
        expect(rep.variants).toHaveLength(0);
      } else if (kind === 2) {
        // Rotated & RC circular consensus -> verified
        const rot = randomInt(rng, 1, L);
        const q = reverseComplement(seq.slice(rot) + seq.slice(0, rot), false);
        const rep = verifyWholePlasmid(
          makeConstruct({ id: `cons-ok-${i}`, topology: "circular", sequence: seq }),
          [{ id: "cons", sequence: q }],
        );
        expect(rep.passed).toBe(true);
        expect(rep.status).toBe("verified");
        expect(rep.consensusSequence).toBe(seq);
      } else {
        // Mutant rotated & RC consensus -> mismatches
        const mpos = randomInt(rng, 15, L - 15);
        const alt = ACGT.split("").find((b) => b !== seq[mpos])!;
        const mut = seq.slice(0, mpos) + alt + seq.slice(mpos + 1);
        const rot = randomInt(rng, 1, L);
        const q = reverseComplement(mut.slice(rot) + mut.slice(0, rot), false);
        const rep = verifyWholePlasmid(
          makeConstruct({ id: `cons-mut-${i}`, topology: "circular", sequence: seq }),
          [{ id: "cons-mut", sequence: q }],
        );
        expect(rep.passed).toBe(false);
        expect(rep.status).toBe("mismatches");
        expect(rep.variants.some((v) => v.refPos === mpos && v.readBase === alt)).toBe(true);
      }
    }
  });
});
