import { describe, expect, it } from "vitest";
import { foldRnaMfe } from "./folding";

describe("Phase A Fix M3.9 — RNA MFE Interior/Bulge/Multiloop Penalties (rna/folding.ts)", () => {
  it("folds GGGGAAAACCCCUUGGGGAAAACCCC into two independent hairpins at -12.8 kcal/mol rather than a single bridged loop", () => {
    const res = foldRnaMfe("GGGGAAAACCCCUUGGGGAAAACCCC");
    expect(res.dotBracket).toBe("((((....))))..((((....))))");
    expect(res.mfeKcalMol).toBeCloseTo(-12.8, 2);
    expect(res.pairs).toHaveLength(8);
    expect(res.maxStemLength).toBe(4);
  });

  it("rejects unphysical weak closing pairs over large asymmetric internal loops", () => {
    const res = foldRnaMfe("GGAAAAAAAGGGAAAACCCAAAACC");
    expect(res.dotBracket).toBe(".........(((....)))......");
    expect(res.mfeKcalMol).toBeCloseTo(-3.1, 2);
    expect(res.pairs).toHaveLength(3);
  });

  it("accurately folds genuine 1x1 internal loops, 1-nt bulges, and the RfxCas13d direct repeat stem-loop", () => {
    const int1x1 = foldRnaMfe("GGGGAGGGGAAAACCCCACCCC");
    expect(int1x1.dotBracket).toBe("((((.((((....)))).))))");
    expect(int1x1.mfeKcalMol).toBeCloseTo(-15.2, 2);

    const bulge1 = foldRnaMfe("GGGGAGGGAAAACCCCCCC");
    expect(bulge1.dotBracket).toBe("((((.(((....)))))))");
    expect(bulge1.mfeKcalMol).toBeCloseTo(-12.5, 2);

    const casRxDr = foldRnaMfe("AACCCCUACCAACUGGUCGGGGUUUGAAAC");
    expect(casRxDr.dotBracket).toBe("((((((.(((....))).))))))......");
    expect(casRxDr.mfeKcalMol).toBeCloseTo(-13.9, 2);
  });

  it("keeps baseline hairpin and unpaired tetraloop controls intact", () => {
    const open = foldRnaMfe("GAAAAC");
    expect(open.dotBracket).toBe("......");
    expect(open.mfeKcalMol).toBe(0);

    const hp6 = foldRnaMfe("GCGCGCAAAAGCGCGC");
    expect(hp6.dotBracket).toBe("((((((....))))))");
    expect(hp6.mfeKcalMol).toBeLessThan(-8);
  });
});
