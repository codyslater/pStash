import { describe, expect, it } from "vitest";
import { PET28A_EGFP_CONSTRUCT, PUC19_CONSTRUCT } from "../fixtures/starter-plasmids";
import { reverseComplement } from "../sequence/iupac";
import type { Construct } from "../types/construct";
import { type ExperimentResolver, parsePartRef, planExperimentOrders } from "./experiment-order";
import { type ExperimentOrderSpec, parseExperimentTable, parseInventorySnapshot } from "./vendor-orders";

function dna(n: number, seed = 7): string {
  let x = seed;
  let s = "";
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    s += "ACGT"[(x >> 16) & 3];
  }
  return s;
}
const library: Record<string, Construct> = { pUC19: PUC19_CONSTRUCT, "pET28a-eGFP": PET28A_EGFP_CONSTRUCT };
const resolver = (extra: Partial<ExperimentResolver> = {}): ExperimentResolver => ({
  loadConstruct: (ref) => {
    const c = library[ref];
    if (!c) throw new Error(`unknown construct "${ref}"`);
    return c;
  },
  ...extra,
});
const INSERT = `GAATTC${dna(330, 21)}AAGCTT`;
const pucFwd = PUC19_CONSTRUCT.sequence.slice(1000, 1025);
const pucRev = reverseComplement(PUC19_CONSTRUCT.sequence.slice(1500, 1525));
const fullSpec: ExperimentOrderSpec = {
  constructs: [
    { id: "SW1", strategy: "restriction_swap", backbone: "pUC19", insert: INSERT, enzymes: ["EcoRI", "HindIII"], verifyEnzymes: ["EcoRI", "HindIII"] },
    { id: "GB1", strategy: "gibson", backbone: "pUC19", insert: dna(600, 31), verifyEnzymes: ["EcoRI"] },
    { id: "GG1", strategy: "golden_gate", backbone: "pUC19", insert: dna(500, 33), enzymes: ["BsaI"] },
    { id: "PCR1", strategy: "pcr_amplicon", backbone: "pUC19", fwdPrimer: pucFwd, revPrimer: pucRev },
    { id: "PCR2", strategy: "pcr_amplicon", backbone: "pUC19", cdsFeature: "AmpR" },
    { id: "SDM1", strategy: "sdm", backbone: "pET28a-eGFP", cdsFeature: "eGFP", mutation: "Y66H" },
    { id: "DF1", strategy: "direct_fragment", insert: dna(420, 41) },
    { id: "CG1", strategy: "clonal_gene", insert: dna(700, 43), vector: "pExample", insertionSite: "GCTAGC" },
  ],
};

describe("planExperimentOrders", () => {
  const plan = planExperimentOrders(fullSpec, resolver());

  it("handles all seven strategies with a product size from the cloning engines", () => {
    expect(plan.problems).toEqual([]);
    const by = Object.fromEntries(plan.constructs.map((c) => [c.constructId, c]));
    expect(by.SW1.productBp).toBe(2635 + (INSERT.length - 6)); // textbook EcoRI/HindIII backbone + insert between cut points
    expect(by.PCR1.productBp).toBe(525);
    expect(by.DF1.productBp).toBe(420);
    expect(by.CG1.productBp).toBe(700);
    for (const id of ["GB1", "GG1", "PCR2", "SDM1"]) expect(Number(by[id].productBp), id).toBeGreaterThan(0);
    expect(by.SDM1.productBp).toBe(PET28A_EGFP_CONSTRUCT.sequence.length);
    expect(by.SW1.digestBandsBp.reduce((a, b) => a + b, 0)).toBe(by.SW1.productBp);
  });

  it("runs full primer-pair thermodynamics on every PCR reaction, including auto-designed primers", () => {
    const ids = plan.pcrReactions.map((p) => p.constructId);
    expect(ids).toEqual(expect.arrayContaining(["PCR1", "PCR2", "SDM1"]));
    for (const p of plan.pcrReactions) {
      for (const v of [p.fwdTmC, p.revTmC, p.taC, p.fwdHairpinDg, p.fwdSelfDimerDg, p.revHairpinDg, p.revSelfDimerDg, p.heteroDimerDg]) {
        expect(Number.isFinite(v), `${p.constructId} metric`).toBe(true);
      }
      expect(p.fwdStatus).toBe("ORDER");
    }
    expect(plan.pcrReactions.find((p) => p.constructId === "PCR1")!.ampliconBp).toBe(525);
    expect(plan.pcrReactions.find((p) => p.constructId === "PCR2")!.fwdSeq.length).toBeGreaterThan(15);
  });

  it("routes items to vendor buckets and writes only non-empty, valid files", () => {
    const names = Object.keys(plan.files);
    for (const f of ["idt_oligos.csv", "idt_oligos.tsv", "twist_gene_fragments.csv", "twist_gene_fragments.fasta", "twist_limits_check.tsv", "twist_clonal_genes.csv", "twist_clonal_genes.fasta", "twist_clonal_manifest.tsv", "reused_items.tsv", "pcr_reactions.tsv", "cloning_summary.tsv", "expected_gel.svg", "order_summary.md"]) {
      expect(names, f).toContain(f);
    }
    expect(names).not.toContain("idt_oligo_plate.csv");
    expect(names).not.toContain("idt_gblocks.csv");
    expect(plan.files["twist_gene_fragments.csv"].split("\n")[0]).toBe("Name,Sequence");
    expect(plan.files["twist_gene_fragments.csv"]).toContain("SW1_insert");
    expect(plan.files["expected_gel.svg"].startsWith("<svg")).toBe(true);
    expect(plan.files["order_summary.md"]).toMatch(/Manual steps remaining before ordering/);
  });

  it("switches IDT tubes to a 96-well plate at the threshold", () => {
    const small = planExperimentOrders(fullSpec, resolver(), { plateThreshold: 3 });
    expect(Object.keys(small.files)).toContain("idt_oligo_plate.csv");
    expect(Object.keys(small.files)).not.toContain("idt_oligos.csv");
    expect(small.files["idt_oligo_plate.csv"].split("\n")[0]).toBe("Plate,Well Position,Name,Sequence,Scale,Purification");
  });

  it("orders nothing twice when the previous order sheets are supplied as inventory", () => {
    const sheets = [
      ...parseInventorySnapshot(plan.files["idt_oligos.csv"], "past_oligos.csv"),
      ...parseInventorySnapshot(plan.files["twist_gene_fragments.csv"], "past_fragments.csv"),
      ...parseInventorySnapshot(plan.files["twist_clonal_genes.csv"], "past_clonal.csv"),
    ];
    const again = planExperimentOrders(fullSpec, resolver({ inventory: sheets }));
    expect(again.problems).toEqual([]);
    expect(again.orderBlocks.every((b) => b.ordered === 0)).toBe(true);
    expect(Object.keys(again.files).filter((f) => /^(idt_|twist_)/.test(f))).toEqual([]);
    expect(again.reusedItems.filter((r) => r.status === "HAVE_IT").length).toBeGreaterThanOrEqual(sheets.length);
    expect(again.pcrReactions.every((p) => p.fwdStatus === "HAVE_IT" && p.revStatus === "HAVE_IT")).toBe(true);
  });

  it("shares a primer across constructs once and keeps every usedIn", () => {
    const spec: ExperimentOrderSpec = {
      constructs: [
        { id: "A", strategy: "pcr_amplicon", backbone: "pUC19", fwdPrimer: pucFwd, revPrimer: pucRev, fwdName: "shared_F", revName: "A_R" },
        { id: "B", strategy: "pcr_amplicon", backbone: "pUC19", fwdPrimer: pucFwd, revPrimer: reverseComplement(PUC19_CONSTRUCT.sequence.slice(1800, 1825)), fwdName: "shared_F2", revName: "B_R" },
      ],
    };
    const p = planExperimentOrders(spec, resolver());
    const csv = p.files["idt_oligos.csv"].trim().split("\n");
    expect(csv).toHaveLength(1 + 3); // 3 unique oligos, not 4
    expect(p.orderBlocks.find((b) => b.bucket === "idt_oligos")!.uniqueItems).toBe(3);
  });

  it("reports freezer oligos that could already amplify a template (REUSE_CANDIDATE)", () => {
    const freezer = [
      { id: "z1", name: "fz_fwd", sequence: PUC19_CONSTRUCT.sequence.slice(200, 225), kind: "oligo" as const, source: "freezer.csv" },
      { id: "z2", name: "fz_rev", sequence: reverseComplement(PUC19_CONSTRUCT.sequence.slice(900, 925)), kind: "oligo" as const, source: "freezer.csv" },
    ];
    const p = planExperimentOrders({ constructs: [fullSpec.constructs[3]] }, resolver({ oligos: freezer }));
    const rc = p.reusedItems.filter((r) => r.status === "REUSE_CANDIDATE");
    expect(rc.length).toBeGreaterThanOrEqual(1);
    expect(rc[0].name).toContain("fz_fwd");
    expect(rc[0].matchedName).toMatch(/amplicon 725 bp/);
  });

  it("fails closed: an out-of-range fragment blocks its bucket, writes no invalid row, and is reported", () => {
    const p = planExperimentOrders({ constructs: [{ id: "TOOSHORT", strategy: "direct_fragment", insert: dna(100, 5), vendor: "twist_gene_fragments" }, fullSpec.constructs[3]] }, resolver());
    expect(p.ok).toBe(false);
    expect(p.problems.join(" ")).toMatch(/outside the Twist gene fragment range/);
    expect(Object.keys(p.files)).not.toContain("twist_gene_fragments.csv");
    expect(p.constructs.find((c) => c.constructId === "TOOSHORT")!.qcStatus).toMatch(/BLOCKED/);
    expect(Object.keys(p.files)).toContain("idt_oligos.csv"); // the unaffected bucket is still produced
  });

  it("reports per-construct errors without aborting the batch", () => {
    const p = planExperimentOrders({ constructs: [{ id: "BAD", strategy: "restriction_swap", backbone: "missing", insert: INSERT, enzymes: ["EcoRI"] }, { id: "BAD2", strategy: "sdm", backbone: "pET28a-eGFP" }, fullSpec.constructs[3]] }, resolver());
    expect(p.constructs.filter((c) => c.qcStatus.startsWith("ERROR"))).toHaveLength(2);
    expect(p.pcrReactions).toHaveLength(1);
  });

  it("accepts part slice syntax in table cells", () => {
    expect(parsePartRef("pUC19:400-2200:rc")).toEqual({ name: "pUC19", start: 400, end: 2200, reverseComplement: true });
    expect(parsePartRef("pUC19")).toEqual({ name: "pUC19", start: undefined, end: undefined, reverseComplement: false });
    const p = planExperimentOrders(
      { constructs: [{ id: "S1", strategy: "gibson", backbone: "pUC19:1-2000", insert: "pET28a-eGFP:1500-2300" }] },
      resolver(),
    );
    expect(p.constructs[0].qcStatus).not.toMatch(/ERROR/);
    expect(p.constructs[0].productBp).toBeGreaterThan(0);
    const bad = planExperimentOrders({ constructs: [{ id: "S2", strategy: "pcr_amplicon", backbone: "pUC19:1-500", fwdPrimer: pucFwd, revPrimer: pucRev }] }, resolver());
    expect(bad.constructs[0].qcStatus).toMatch(/slice/);
  });

  it("puts Gibson and Golden Gate designed primer pairs on the PCR sheet with full QC", () => {
    const ids = plan.pcrReactions.map((r) => r.constructId);
    expect(ids.filter((i) => i === "GB1").length).toBeGreaterThanOrEqual(1);
    expect(ids.filter((i) => i === "GG1").length).toBeGreaterThanOrEqual(1);
    for (const r of plan.pcrReactions.filter((x) => x.constructId === "GB1" || x.constructId === "GG1")) {
      for (const v of [r.fwdTmC, r.revTmC, r.taC, r.fwdHairpinDg, r.revSelfDimerDg, r.heteroDimerDg]) expect(Number.isFinite(v)).toBe(true);
      expect(r.ampliconBp === "" || Number(r.ampliconBp) > 0).toBe(true);
      expect(r.fwdStatus).toBe("ORDER");
    }
    expect(plan.files["pcr_reactions.tsv"]).toContain("GB1");
    // every designed primer on the sheet is also in the IDT upload (no orphan rows)
    const idt = plan.files["idt_oligos.csv"];
    for (const r of plan.pcrReactions) expect(idt).toContain(r.fwdSeq);
  });

  it("designs primers for a numeric start-end range and honours insert_name", () => {
    const p = planExperimentOrders(
      { constructs: [{ id: "R1", strategy: "pcr_amplicon", backbone: "pUC19", insert: "500-1100" }, { id: "R2", strategy: "restriction_swap", backbone: "pUC19", insert: INSERT, insertName: "my_fragment", enzymes: ["EcoRI", "HindIII"], vendor: "twist_gene_fragments" }] },
      resolver(),
    );
    expect(p.problems).toEqual([]);
    expect(p.pcrReactions.find((r) => r.constructId === "R1")).toBeDefined();
    expect(Number(p.constructs[0].productBp)).toBeGreaterThanOrEqual(600);
    expect(p.files["twist_gene_fragments.csv"]).toContain("my_fragment,");
    const bad = planExperimentOrders({ constructs: [{ id: "R3", strategy: "pcr_amplicon", backbone: "pUC19", insert: "900-100" }] }, resolver());
    expect(bad.constructs[0].qcStatus).toMatch(/ERROR.*start < end/);
  });

  it("sizes the expected gel so the title, subtitle and lane headers have room", () => {
    const p = planExperimentOrders({ constructs: [fullSpec.constructs[0], fullSpec.constructs[1]] }, resolver());
    const width = Number(/<svg[^>]* width="(\d+)"/.exec(p.files["expected_gel.svg"])![1]);
    expect(width).toBe(Math.max(660, 140 + (2 + 1) * 145));
    const wide = planExperimentOrders({ constructs: fullSpec.constructs.filter((c) => c.verifyEnzymes) }, resolver());
    expect(Number(/<svg[^>]* width="(\d+)"/.exec(wide.files["expected_gel.svg"])![1])).toBeGreaterThanOrEqual(660);
  });

  it("plans from a spreadsheet table", () => {
    const table = `construct_id,strategy,backbone,insert,enzymes,verify_enzymes\nT1,restriction_swap,pUC19,${INSERT},EcoRI;HindIII,EcoRI;HindIII\nT2,direct_fragment,,${dna(350, 9)},,\n`;
    const p = planExperimentOrders(parseExperimentTable(table), resolver());
    expect(p.problems).toEqual([]);
    expect(p.constructs.map((c) => c.constructId)).toEqual(["T1", "T2"]);
    expect(p.files["twist_gene_fragments.csv"].trim().split("\n")).toHaveLength(1 + 2);
  });
});
