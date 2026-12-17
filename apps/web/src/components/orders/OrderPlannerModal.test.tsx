import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PET28A_EGFP_CONSTRUCT, PUC19_CONSTRUCT, parseExperimentTable, reverseComplement, type Primer } from "@pstash/bio-core";
import { OrderPlannerModal, PlanResultsView } from "./OrderPlannerModal";
import {
  buildExport,
  constructFromRecord,
  oligoFromRecord,
  parseSequenceInput,
  previewSheet,
  runLimitCheck,
  runPlanner,
  sampleSpec,
} from "./orderPlannerLogic";
import { getLimsPalette } from "../lims/limsTheme";

const noop = () => {};
const constructs = [PUC19_CONSTRUCT, PET28A_EGFP_CONSTRUCT];
const fwd = PUC19_CONSTRUCT.sequence.slice(1000, 1025);
const rev = reverseComplement(PUC19_CONSTRUCT.sequence.slice(1500, 1525));
const freezer: Primer[] = [
  { id: "f1", name: "freezer_fwd", sequence: fwd, start: 0, end: 0, strand: 1 },
  { id: "f2", name: "freezer_rev", sequence: rev, start: 0, end: 0, strand: -1 },
];
function dna(n: number, seed: number): string {
  let x = seed;
  let s = "";
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    s += "ACGT"[(x >> 16) & 3];
  }
  return s;
}
const insert = `GAATTC${dna(330, 21)}AAGCTT`;
const table =
  "construct_id\tstrategy\tbackbone\tinsert\tenzymes\tverify_enzymes\tfwd_primer\trev_primer\n" +
  `T1\trestriction_swap\tpUC19\t${insert}\tEcoRI+HindIII\tEcoRI;HindIII\t\t\n` +
  `T2\tpcr_amplicon\tpUC19\t\t\t\t${fwd}\t${rev}\n` +
  `T3\tpcr_amplicon\tpUC19\t500-1100\t\t\t\t\n` +
  `T4\tdirect_fragment\t\t${dna(420, 41)}\t\t\t\t\n`;

function render(open = true, props: Partial<React.ComponentProps<typeof OrderPlannerModal>> = {}): string {
  return renderToStaticMarkup(
    <OrderPlannerModal isOpen={open} onClose={noop} theme="dark" constructs={constructs} oligos={freezer} onAddOligo={noop} onAddConstructs={noop} {...props} />,
  );
}

describe("OrderPlannerModal (static render)", () => {
  it("has no duplicate element ids and styles its file inputs", () => {
    const html = render();
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(html.match(/<datalist/g)?.length ?? 0).toBe(1);
    expect(html).toContain("file:rounded-md");
    expect(html).toContain("w-36");
  });

  it("renders nothing when closed and the offline banner, tabs and builder when open", () => {
    expect(render(false)).toBe("");
    const html = render();
    expect(html).toContain("IDT &amp; Twist Order Planner");
    expect(html).toContain("Offline deterministic planner");
    expect(html).toContain("2 constructs, 2 freezer oligos");
    expect(html).toContain("no vendor API calls or orders placed");
    for (const t of ["Experiment Planner", "Import Past Orders", "Export Vendor Sheet", "Limit Check (Twist &amp; IDT)"]) expect(html).toContain(t);
    for (const s of ["restriction_swap", "gibson", "golden_gate", "pcr_amplicon", "sdm", "direct_fragment", "clonal_gene"]) expect(html).toContain(`<option value="${s}"`);
    expect(html).toContain("Interactive Table Builder");
    expect(html).toContain("Load Sample Plan");
    expect(html).toContain("Attach Past Order Sheets");
    expect(html).toContain("Plan Orders");
    expect(render(true, { theme: "light" })).toContain("bg-white");
  });

  it("never injects markup: no dangerouslySetInnerHTML in the orders sources", () => {
    for (const f of ["OrderPlannerModal.tsx", "orderPlannerLogic.ts"]) {
      expect(fs.readFileSync(path.join(__dirname, f), "utf8")).not.toContain("dangerouslySetInnerHTML");
    }
  });
});

describe("order planner end to end (real plan, rendered results)", () => {
  const plan = runPlanner({ spec: parseExperimentTable(table), constructs, oligos: freezer, sheets: [], plateThreshold: 24, polymerase: "q5" });
  const p = getLimsPalette("dark");
  const view = (tab: "files" | "reused" | "pcr" | "cloning") =>
    renderToStaticMarkup(<PlanResultsView plan={plan} resultTab={tab} onResultTab={noop} p={p} constructs={constructs} onAddConstructs={noop} />);

  it("plans every construct, subtracts the freezer oligos, and designs the rest", () => {
    expect(plan.problems).toEqual([]);
    const t2 = plan.pcrReactions.find((r) => r.constructId === "T2")!;
    expect(t2.fwdStatus).toBe("HAVE_IT");
    expect(t2.revStatus).toBe("HAVE_IT");
    expect(plan.pcrReactions.find((r) => r.constructId === "T3")!.fwdStatus).toBe("ORDER");
    expect(plan.reusedItems.filter((r) => r.status === "HAVE_IT").map((r) => r.name).sort()).toEqual(["T2_F", "T2_R"]);
  });

  it("shows grouped vendor sheets with copy and download controls", () => {
    const html = view("files");
    for (const f of ["idt_oligos.csv", "twist_gene_fragments.csv", "twist_limits_check.tsv", "pcr_reactions.tsv", "order_summary.md"]) expect(html).toContain(f);
    expect(html).toContain("Download All");
    expect(html).toContain("Copy");
    expect(html).toContain("Download");
    expect(html).not.toContain("expected_gel.svg"); // the gel is shown as an image on its own tab
  });

  it("shows reused stock, PCR thermodynamics and the cloning table", () => {
    const reused = view("reused");
    expect(reused).toContain("HAVE_IT");
    expect(reused).toContain("T2_F");
    const pcr = view("pcr");
    expect(pcr).toContain("Hairpin F/R");
    expect(pcr).toContain("T3");
    const cloning = view("cloning");
    expect(cloning).toContain("Cloning summary");
    expect(cloning).toContain("T1");
    expect(cloning).toContain("Add Assembled Constructs to Workspace");
  });

  it("renders the expected gel as a data-URI image, not as injected markup", () => {
    const html = view("cloning");
    const m = /<img src="(data:image\/svg\+xml;charset=utf-8,[^"]+)" alt="Expected diagnostic digest gel"/.exec(html);
    expect(m).not.toBeNull();
    expect(decodeURIComponent(m![1].split(",").slice(1).join(","))).toContain("<svg");
    expect(html).not.toContain("Expected digest gel (simulated)"); // the gel title only exists inside the encoded image
    expect(Object.values(plan.products).length).toBeGreaterThanOrEqual(4); // what "Add Assembled Constructs" hands to onAddConstructs
  });

  it("builds a runnable sample plan from the open workspace", () => {
    const spec = sampleSpec(constructs);
    const sample = runPlanner({ spec, constructs, oligos: [], sheets: [], plateThreshold: 24, polymerase: "q5" });
    expect(spec.constructs.length).toBeGreaterThanOrEqual(2);
    expect(sample.problems).toEqual([]);
    expect(spec.constructs.some((c) => (c.verifyEnzymes ?? []).length > 0)).toBe(true);
    expect(sample.files["expected_gel.svg"]).toContain("<svg"); // one click on Plan Orders also shows the gel
    expect(runPlanner({ spec: { constructs: [{ id: "X", strategy: "gibson", backbone: "nope", insert: dna(300, 1) }] }, constructs, oligos: [], sheets: [], plateThreshold: 24, polymerase: "q5" }).problems.join(" ")).toMatch(/not a construct in the open workspace/);
  });

  it("treats attached past order sheets as stock", () => {
    const again = runPlanner({
      spec: parseExperimentTable(table), constructs, oligos: freezer, plateThreshold: 24, polymerase: "q5",
      sheets: [
        ...previewSheet(plan.files["idt_oligos.csv"], "past_oligos.csv", [], []).map((r) => r.record),
        ...previewSheet(plan.files["twist_gene_fragments.csv"], "past_fragments.csv", [], []).map((r) => r.record),
      ],
    });
    expect(again.orderBlocks.every((b) => b.ordered === 0)).toBe(true);
    expect(Object.keys(again.files).some((f) => /^(idt_|twist_)/.test(f))).toBe(false);
  });
});

describe("import past orders (preview and dedupe)", () => {
  const sheet = `Name,Sequence\nnew_primer,${dna(24, 9)}\nfreezer_fwd_again,${fwd}\nnew_frag,${dna(400, 10)}\nplasmid_copy,${PUC19_CONSTRUCT.sequence}\n`;
  const rows = previewSheet(sheet, "past.csv", constructs, freezer);
  it("labels kind, length and whether the workspace already has it", () => {
    expect(rows.map((r) => [r.name, r.kind, r.inWorkspace])).toEqual([
      ["new_primer", "oligo", false],
      ["freezer_fwd_again", "oligo", true],
      ["new_frag", "fragment", false],
      ["plasmid_copy", "fragment", true],
    ]);
    expect(rows[0].length).toBe(24);
    expect(rows[2].snippet).toContain("…");
  });
  it("flags names that a spreadsheet would read as a formula so they are not imported", () => {
    const r = previewSheet(`Name,Sequence\n=cmd|calc,${dna(24, 3)}\n"=1+1",${dna(24, 4)}\n@SUM(A1),${dna(24, 5)}\nok_name,${dna(24, 6)}\n`, "x.csv", [], []);
    expect(r.map((x) => [x.name, x.unsafeName])).toEqual([["=cmd|calc", true], ['=1+1', true], ["@SUM(A1)", true], ["ok_name", false]]);
  });
  it("turns new records into a freezer oligo and a vault construct", () => {
    const o = oligoFromRecord(rows[0].record);
    expect(o).toMatchObject({ name: "new_primer", sequence: rows[0].record.sequence, strand: 1 });
    expect(o.notes).toContain("past.csv");
    const c = constructFromRecord(rows[2].record);
    expect(c.sequence).toBe(rows[2].record.sequence);
    expect(c.topology).toBe("linear");
    expect(oligoFromRecord(rows[0].record).id).not.toBe(o.id);
  });
});

describe("quick vendor export", () => {
  it("builds a Twist CSV with a limits report and fails closed on out-of-range or modified items", () => {
    const ok = buildExport("twist_fragments_csv", [{ name: "frag", sequence: dna(400, 3) }], {});
    expect(ok.error).toBeUndefined();
    expect(ok.files.map((f) => f.name)).toEqual(["twist_gene_fragments.csv", "twist_limits_check.tsv"]);
    expect(ok.files[0].content.split("\n")[0]).toBe("Name,Sequence");
    const short = buildExport("twist_fragments_csv", [{ name: "short", sequence: dna(100, 3) }], {});
    expect(short.files).toEqual([]);
    expect(short.error).toMatch(/outside the Twist gene fragment range/);
    const pool = buildExport("idt_opools_csv", [{ name: "m", sequence: `/5Phos/${dna(60, 4)}` }], { poolName: "p1" });
    expect(pool.files).toEqual([]);
    expect(pool.error).toMatch(/oPools do not accept/);
    expect(buildExport("idt_opools_csv", [{ name: "m", sequence: dna(60, 4) }], {}).error).toMatch(/Pool name is required/);
    expect(buildExport("idt_bulk_csv", [{ name: "=cmd|x", sequence: dna(30, 4) }], {}).error).toBeTruthy();
    expect(buildExport("idt_bulk_csv", [], {}).error).toMatch(/Select at least one/);
    for (const [f, n] of [["idt_bulk_tsv", 30], ["idt_plate_csv", 30], ["idt_gblocks_csv", 400], ["idt_eblocks_plate_csv", 400], ["twist_clonal_csv", 400], ["twist_fasta", 400]] as const) {
      const r = buildExport(f, [{ name: "x", sequence: dna(n, 5) }], {});
      expect(r.error, f).toBeUndefined();
      expect(r.files.length, f).toBeGreaterThan(0);
    }
  });
});

describe("offline limit screener", () => {
  it("checks Twist limits", () => {
    const r = runLimitCheck("twist", "gene_fragment", [{ name: "ok", sequence: dna(400, 9) }, { name: "short", sequence: dna(100, 9) }]);
    expect(r.rows.find((x) => x.name === "short")!.overall).toBe("FAIL");
    expect(r.rows.find((x) => x.name === "ok")!.windowGc).toMatch(/–/);
    expect(r.tsv.split("\n")[0]).toContain("avg_GC_pct");
  });
  it("checks IDT guidelines including oligo class and unreadable input", () => {
    const r = runLimitCheck("idt", "oligo", [{ name: "o60", sequence: dna(60, 2) }, { name: "o61", sequence: dna(61, 2) }, { name: "bad", sequence: "not dna!" }]);
    expect(r.rows.map((x) => x.oligoClass)).toEqual(["standard", "ultramer"]);
    expect(r.errors.join(" ")).toMatch(/bad/);
    const g = runLimitCheck("idt", "gblock", [{ name: "h", sequence: `${dna(200, 6)}AAAAAAAAAAAA${dna(200, 7)}` }]);
    expect(g.rows[0].overall).toBe("FLAG");
    expect(g.tsv).toContain("offline_published_guidelines");
    const op = runLimitCheck("idt", "opool", [{ name: "m", sequence: `/5Phos/${dna(60, 4)}` }]);
    expect(op.rows[0].overall).toBe("FAIL");
  });
  it("parses FASTA, CSV and raw lines", () => {
    expect(parseSequenceInput(">a\nACGTACGTAC\n>b\nGGGGCCCCAA\n").map((x) => x.name)).toEqual(["a", "b"]);
    expect(parseSequenceInput("ACGTACGTACGT\nTTTTGGGGAAAA").map((x) => x.name)).toEqual(["sequence_1", "sequence_2"]);
    expect(parseSequenceInput("")).toEqual([]);
  });
  it("renders the offline guideline note on the limit tab logic page", () => {
    expect(render()).not.toContain("live IDT Complexity Score"); // only on the Limit Check tab, which is not the default
  });
});
