import { describe, expect, it } from "vitest";
import { getEnzyme } from "@crackgene/bio-data";
import {
  PET28A_EGFP_CONSTRUCT,
  PUC19_CONSTRUCT,
  PX330_CAS9_CONSTRUCT,
} from "../fixtures/starter-plasmids";
import { rotateOrigin } from "../sequence/operations";
import {
  areOverhangsCompatible,
  canLigate,
  computeGelMigration,
  detectMethylationSites,
  findRestrictionSites,
  simulateAgaroseGel,
  simulateDigest,
} from "./index";

describe("enzymes/methylation", () => {
  it("detects Dam (GATC), Dcm (CCWGG), and CpG (CG) sites on linear and circular DNA", () => {
    const seq = "AAGATCAACCAGGAACCTGGCCGAA";
    const sites = detectMethylationSites(seq, "linear");
    expect(sites.filter((s) => s.type === "dam").map((s) => s.start)).toEqual([2]);
    expect(sites.filter((s) => s.type === "dcm").map((s) => s.start)).toEqual([8, 15]);
    expect(sites.filter((s) => s.type === "cpg").map((s) => s.start)).toEqual([21]);

    // Circular wrap-around Dam site ("TC" at start + "GA" at end = GATC)
    const wrapSeq = "TCAAAAAAAAGA";
    const wrapDam = detectMethylationSites(wrapSeq, "circular", ["dam"]);
    expect(wrapDam).toHaveLength(1);
    expect(wrapDam[0].start).toBe(10);
    expect(wrapDam[0].end).toBe(2);
    expect(wrapDam[0].wrapsOrigin).toBe(true);
  });

  it("blocks BclI and overlapping ClaI under Dam methylation, and unblocks in dam- constructs", () => {
    // BclI = TGATCA (always contains GATC)
    // ClaI #1 = AATCGATA (no overlapping GATC -> NOT blocked!)
    // ClaI #2 = GATCGATA (overlaps GATC on left -> BLOCKED by Dam!)
    // ClaI #3 = AATCGATC (overlaps GATC on right -> BLOCKED by Dam!)
    const testSeq = "AAAAAATGATCAAAAAAAATCGATAAAAAAGATCGATAAAAAATCGATCAAAA";
    const damPlusConstruct = {
      sequence: testSeq,
      topology: "linear" as const,
      metadata: { methylation: { dam: true, dcm: true, cpg: false } },
    };
    const damMinusConstruct = {
      sequence: testSeq,
      topology: "linear" as const,
      metadata: { methylation: { dam: false, dcm: false, cpg: false } },
    };

    const damPlusSites = findRestrictionSites(damPlusConstruct, {
      enzymeNames: ["BclI", "ClaI"],
      includeBlocked: true,
    });
    const bclPlus = damPlusSites.filter((s) => s.enzymeName === "BclI");
    expect(bclPlus).toHaveLength(1);
    expect(bclPlus[0].methylationBlocked).toBe(true);
    expect(bclPlus[0].methylationWarnings).toContain("dam");
    expect(bclPlus[0].totalCutsForEnzyme).toBe(0);

    const claPlus = damPlusSites.filter((s) => s.enzymeName === "ClaI");
    expect(claPlus).toHaveLength(3);
    expect(claPlus[0].methylationBlocked).toBe(false); // AATCGATA
    expect(claPlus[1].methylationBlocked).toBe(true); // GATCGATA
    expect(claPlus[2].methylationBlocked).toBe(true); // AATCGATC
    expect(claPlus[0].totalCutsForEnzyme).toBe(1);

    // Digesting with BclI in dam+ yields 1 uncut fragment; in dam- yields 2 fragments
    expect(simulateDigest(damPlusConstruct, ["BclI"])).toHaveLength(1);
    expect(simulateDigest(damMinusConstruct, ["BclI"])).toHaveLength(2);
    // Digesting with ClaI in dam+ cuts only the 1 unblocked site -> 2 fragments; in dam- cuts all 3 -> 4 fragments
    expect(simulateDigest(damPlusConstruct, ["ClaI"])).toHaveLength(2);
    expect(simulateDigest(damMinusConstruct, ["ClaI"])).toHaveLength(4);
  });
});

describe("enzymes/digest", () => {
  it("computes exact pUC19 (2,686 bp) digests for EcoRI, EcoRI+HindIII, PvuII, and BsaI", () => {
    // 1. Unique EcoRI -> 1 linearized fragment of 2,686 bp with 5' AATT overhangs
    const ecoFrags = simulateDigest(PUC19_CONSTRUCT, ["EcoRI"]);
    expect(ecoFrags).toHaveLength(1);
    expect(ecoFrags[0].length).toBe(2686);
    expect(ecoFrags[0].leftEnd).toEqual({
      type: "5_prime",
      sequence: "AATT",
      length: 4,
      enzymeName: "EcoRI",
    });
    expect(ecoFrags[0].rightEnd).toEqual({
      type: "5_prime",
      sequence: "AATT",
      length: 4,
      enzymeName: "EcoRI",
    });

    // 2. EcoRI + HindIII -> exact 51 bp + 2,635 bp
    const ecoHindFrags = simulateDigest(PUC19_CONSTRUCT, ["EcoRI", "HindIII"]);
    expect(ecoHindFrags).toHaveLength(2);
    const ecoHindLengths = ecoHindFrags.map((f) => f.length).sort((a, b) => a - b);
    expect(ecoHindLengths).toEqual([51, 2635]);
    expect(ecoHindFrags.find((f) => f.length === 2635)!.wrapsOrigin).toBe(true);

    // 3. PvuII (blunt, 2 sites at 305 and 627) -> exact 322 bp + 2,364 bp
    const pvuFrags = simulateDigest(PUC19_CONSTRUCT, ["PvuII"]);
    expect(pvuFrags).toHaveLength(2);
    expect(pvuFrags.map((f) => f.length).sort((a, b) => a - b)).toEqual([322, 2364]);
    expect(pvuFrags[0].leftEnd.type).toBe("blunt");
    expect(pvuFrags[0].rightEnd.type).toBe("blunt");

    // 4. BsaI (Type IIS on minus strand at 1765, cuts upstream at topCut=1760, bottomCut=1764)
    const bsaSites = findRestrictionSites(PUC19_CONSTRUCT, { enzymeNames: ["BsaI"] });
    expect(bsaSites).toHaveLength(1);
    expect(bsaSites[0].recognitionStart).toBe(1765);
    expect(bsaSites[0].recognitionEnd).toBe(1771);
    expect(bsaSites[0].strand).toBe(-1);
    expect(bsaSites[0].topCut).toBe(1760);
    expect(bsaSites[0].bottomCut).toBe(1764);
    expect(bsaSites[0].overhang.type).toBe("5_prime");
    expect(bsaSites[0].overhang.length).toBe(4);
    expect(bsaSites[0].overhang.sequence).toBe(PUC19_CONSTRUCT.sequence.slice(1760, 1764));
    expect(bsaSites[0].totalCutsForEnzyme).toBe(1);

    // Linearized BsaI fragment has complementary non-palindromic left/right ends
    const bsaFrags = simulateDigest(PUC19_CONSTRUCT, ["BsaI"]);
    expect(bsaFrags).toHaveLength(1);
    expect(bsaFrags[0].length).toBe(2686);
    expect(areOverhangsCompatible(bsaFrags[0].rightEnd, bsaFrags[0].leftEnd)).toBe(true);
  });

  it("handles circular origin-wrapping restriction sites and Type IIS BbsI cassette on pX330", () => {
    // Rotate pUC19 origin directly inside EcoRI (pos 398 -> cuts GAATTC in half across origin!)
    const rotated = rotateOrigin(PUC19_CONSTRUCT, 398);
    const ecoSites = findRestrictionSites(rotated, { enzymeNames: ["EcoRI"] });
    expect(ecoSites).toHaveLength(1);
    expect(ecoSites[0].recognitionStart).toBe(2683);
    expect(ecoSites[0].recognitionEnd).toBe(3);
    expect(ecoSites[0].overhang.sequence).toBe("AATT");

    const ecoHindRotated = simulateDigest(rotated, ["EcoRI", "HindIII"]);
    expect(ecoHindRotated.map((f) => f.length).sort((a, b) => a - b)).toEqual([51, 2635]);

    // pX330 dual inverted BbsI sites (strand -1 at 8314, strand +1 at 8322)
    const bbsSites = findRestrictionSites(PX330_CAS9_CONSTRUCT, { enzymeNames: ["BbsI"] });
    expect(bbsSites).toHaveLength(2);
    expect(bbsSites.map((s) => s.strand).sort()).toEqual([-1, 1]);
    expect(bbsSites[0].totalCutsForEnzyme).toBe(2);

    // Unique cutters filter on pUC19 includes EcoRI, HindIII, BamHI, BsaI but excludes PvuII (2 cuts)
    const uniqueCutters = findRestrictionSites(PUC19_CONSTRUCT, {
      uniqueOnly: true,
      enzymeNames: ["EcoRI", "HindIII", "BamHI", "BsaI", "PvuII", "NotI"],
    });
    const uniqueNames = uniqueCutters.map((s) => s.enzymeName);
    expect(uniqueNames).toContain("EcoRI");
    expect(uniqueNames).toContain("HindIII");
    expect(uniqueNames).toContain("BamHI");
    expect(uniqueNames).toContain("BsaI");
    expect(uniqueNames).not.toContain("PvuII");
    expect(uniqueNames).not.toContain("NotI");
  });

  it("handles 0-cut uncut constructs and HF alias names cleanly", () => {
    const uncut = simulateDigest(PUC19_CONSTRUCT, ["NotI"]);
    expect(uncut).toHaveLength(1);
    expect(uncut[0].length).toBe(2686);
    expect(uncut[0].leftEnzyme).toBeUndefined();

    // EcoRI-HF alias resolves to EcoRI
    const hfSites = findRestrictionSites(PUC19_CONSTRUCT, { enzymeNames: ["EcoRI-HF"] });
    expect(hfSites).toHaveLength(1);
    expect(hfSites[0].recognitionStart).toBe(395);
  });

  it("scans all 583 REBASE enzymes across pUC19, handles Dcm/CpG blocking, nickases, and linear digests", () => {
    // Full 583-enzyme scan on pUC19
    const allPucSites = findRestrictionSites(PUC19_CONSTRUCT);
    expect(allPucSites.length).toBeGreaterThan(200);
    const uniquePucSites = findRestrictionSites(PUC19_CONSTRUCT, { uniqueOnly: true });
    expect(uniquePucSites.length).toBeGreaterThan(20);
    expect(uniquePucSites.every((s) => s.totalCutsForEnzyme === 1)).toBe(true);

    // Dcm blocking of EcoRII / StuI overlapping CCWGG, and CpG blocking of NotI
    const methConstruct = {
      sequence: "AAAAAGGCCTGGAAAAAGCGGCCGCAAAAA", // StuI (AGGCCT) overlaps CCTGG; NotI (GCGGCCGC) contains CG
      topology: "linear" as const,
      metadata: { methylation: { dam: true, dcm: true, cpg: true } },
    };
    const methSites = findRestrictionSites(methConstruct, {
      enzymeNames: ["StuI", "NotI"],
      includeBlocked: true,
    });
    const stuSite = methSites.find((s) => s.enzymeName === "StuI")!;
    const notSite = methSites.find((s) => s.enzymeName === "NotI")!;
    expect(stuSite.methylationBlocked).toBe(true);
    expect(stuSite.methylationWarnings).toContain("dcm");
    expect(notSite.methylationBlocked).toBe(true);
    expect(notSite.methylationWarnings).toContain("cpg");

    // Nicking enzymes are detected by findRestrictionSites, but do not cleave dsDNA in simulateDigest
    const nickConstruct = {
      sequence: "AAAAAAGCTCTTCAAAAAAAAA", // Nt.BspQI site
      topology: "circular" as const,
      metadata: { methylation: { dam: false, dcm: false, cpg: false } },
    };
    const nickSites = findRestrictionSites(nickConstruct, { enzymeNames: ["Nt.BspQI"] });
    expect(nickSites).toHaveLength(1);
    const nickDigest = simulateDigest(nickConstruct, ["Nt.BspQI"]);
    expect(nickDigest).toHaveLength(1);
    expect(nickDigest[0].leftEnzyme).toBeUndefined();

    // Linear construct digest: 2 EcoRI cuts -> 3 fragments summing to exact length
    const linearConstruct = {
      sequence: "AAAAAAAAAGAATTCBBBBBBBBBBGAATTCGGGGGGGGGG".replace(/B/g, "C"),
      topology: "linear" as const,
      metadata: { methylation: { dam: false, dcm: false, cpg: false } },
    };
    const linFrags = simulateDigest(linearConstruct, ["EcoRI"]);
    expect(linFrags).toHaveLength(3);
    expect(linFrags[0].leftEnd.type).toBe("blunt");
    expect(linFrags[0].rightEnd.sequence).toBe("AATT");
    expect(linFrags[1].leftEnd.sequence).toBe("AATT");
    expect(linFrags[1].rightEnd.sequence).toBe("AATT");
    expect(linFrags[2].rightEnd.type).toBe("blunt");
    expect(linFrags.reduce((s, f) => s + f.length, 0)).toBe(linearConstruct.sequence.length);

    // 3' overhang compatibility: PstI (CTGCA^G, 3' TGCA) + NsiI (ATGCA^T, 3' TGCA)
    const pstEnd = { type: "3_prime" as const, sequence: "TGCA", length: 4, enzymeName: "PstI" };
    const nsiEnd = { type: "3_prime" as const, sequence: "TGCA", length: 4, enzymeName: "NsiI" };
    const pstNsi = canLigate(pstEnd, nsiEnd, { resolveEnzyme: (n) => getEnzyme(n) });
    expect(pstNsi.compatible).toBe(true);
    expect(pstNsi.junctionType).toBe("sticky_3_prime");
    expect(pstNsi.destroysBothSites).toBe(true);
  });
});

describe("enzymes/overhangs", () => {
  it("validates BamHI + BglII overhang compatibility and detects destroyed parent sites", () => {
    const bamEnd = { type: "5_prime" as const, sequence: "GATC", length: 4, enzymeName: "BamHI" };
    const bglEnd = { type: "5_prime" as const, sequence: "GATC", length: 4, enzymeName: "BglII" };
    const ecoEnd = { type: "5_prime" as const, sequence: "AATT", length: 4, enzymeName: "EcoRI" };
    const pstEnd = { type: "3_prime" as const, sequence: "TGCA", length: 4, enzymeName: "PstI" };
    const bluntA = { type: "blunt" as const, sequence: "", length: 0, enzymeName: "EcoRV" };
    const bluntB = { type: "blunt" as const, sequence: "", length: 0, enzymeName: "SmaI" };

    expect(areOverhangsCompatible(bamEnd, bglEnd)).toBe(true);
    expect(areOverhangsCompatible(bamEnd, ecoEnd)).toBe(false);
    expect(areOverhangsCompatible(ecoEnd, pstEnd)).toBe(false);
    expect(areOverhangsCompatible(bluntA, bluntB)).toBe(true);

    const bamBglLigation = canLigate(bamEnd, bglEnd, {
      resolveEnzyme: (n) => getEnzyme(n),
    });
    expect(bamBglLigation.compatible).toBe(true);
    expect(bamBglLigation.junctionType).toBe("sticky_5_prime");
    expect(bamBglLigation.recreatesSiteA).toBe(false);
    expect(bamBglLigation.recreatesSiteB).toBe(false);
    expect(bamBglLigation.destroysBothSites).toBe(true);
    expect(bamBglLigation.scarSequence).toBe("GGATCT");

    const ecoSelfLigation = canLigate(ecoEnd, ecoEnd, {
      resolveEnzyme: (n) => getEnzyme(n),
    });
    expect(ecoSelfLigation.compatible).toBe(true);
    expect(ecoSelfLigation.recreatesSiteA).toBe(true);
    expect(ecoSelfLigation.destroysBothSites).toBe(false);
    expect(ecoSelfLigation.scarSequence).toBe("GAATTC");
  });
});

describe("enzymes/gel", () => {
  it("enforces strict migration monotonicity and models supercoiled/nicked circular DNA", () => {
    // Strictly monotonic: smaller fragments migrate further down the gel across 0.5% - 3.0% agarose
    const sizes = [10000, 6000, 3000, 1500, 1000, 500, 200, 100];
    for (const gelPct of [0.6, 1.0, 2.0, 2.5]) {
      const migrations = sizes.map((bp) => computeGelMigration(bp, gelPct));
      for (let i = 1; i < migrations.length; i++) {
        expect(migrations[i]).toBeGreaterThan(migrations[i - 1]);
      }
    }

    // Higher agarose % slows migration of the same DNA size
    expect(computeGelMigration(1000, 2.0)).toBeLessThan(computeGelMigration(1000, 0.8));

    // Full multi-lane gel simulation with auto-prepended NEB 1 kb Plus ladder
    const gel = simulateAgaroseGel(
      [
        { kind: "undigested", label: "pUC19 uncut", construct: PUC19_CONSTRUCT },
        { kind: "digest", label: "pUC19 EcoRI", construct: PUC19_CONSTRUCT, enzymes: ["EcoRI"] },
        {
          kind: "digest",
          label: "pUC19 PvuII",
          construct: PUC19_CONSTRUCT,
          enzymes: ["PvuII"],
        },
        { kind: "pcr", label: "eGFP PCR", bandSizesBp: [720] },
      ],
      { agarosePercent: 1.0, ladderId: "neb_1kb_plus" },
    );

    expect(gel.lanes).toHaveLength(5); // Ladder + 4 sample lanes
    expect(gel.lanes[0].kind).toBe("ladder");
    expect(gel.lanes[0].bands.some((b) => b.isReferenceBand)).toBe(true);

    // Undigested circular pUC19 shows both supercoiled (~0.72x, migrates faster) and nicked (~1.35x, migrates slower)
    const uncutLane = gel.lanes[1];
    expect(uncutLane.bands).toHaveLength(2);
    const scBand = uncutLane.bands.find((b) => b.conformation === "supercoiled")!;
    const ocBand = uncutLane.bands.find((b) => b.conformation === "nicked_circular")!;
    const linBand = gel.lanes[2].bands[0]; // Linearized 2686 bp EcoRI band
    expect(scBand.relativeMigration).toBeGreaterThan(linBand.relativeMigration);
    expect(ocBand.relativeMigration).toBeLessThan(linBand.relativeMigration);

    // PvuII lane has 2 bands (2364 bp brighter than 322 bp due to mass-proportional fluorescence)
    const pvuLane = gel.lanes[3];
    expect(pvuLane.bands).toHaveLength(2);
    const bigBand = pvuLane.bands.find((b) => b.sizeBp === 2364)!;
    const smallBand = pvuLane.bands.find((b) => b.sizeBp === 322)!;
    expect(bigBand.intensity).toBeGreaterThan(smallBand.intensity);
    expect(smallBand.relativeMigration).toBeGreaterThan(bigBand.relativeMigration);
  });

  it("handles pET28a-eGFP multi-enzyme gel simulation cleanly", () => {
    const gel = simulateAgaroseGel(
      [
        {
          kind: "digest",
          label: "pET28a-eGFP NdeI+BamHI",
          construct: PET28A_EGFP_CONSTRUCT,
          enzymes: ["NdeI", "BamHI"],
        },
      ],
      { agarosePercent: 1.2 },
    );
    expect(gel.lanes).toHaveLength(2);
    const digestBands = gel.lanes[1].bands;
    expect(digestBands.length).toBeGreaterThanOrEqual(2);
    const totalBp = digestBands.reduce((acc, b) => acc + b.sizeBp, 0);
    expect(totalBp).toBe(PET28A_EGFP_CONSTRUCT.sequence.length);
  });
});
