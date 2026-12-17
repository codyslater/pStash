/**
 * Prebuilt MCP prompts for wet-lab cloning and sequencing verification workflows.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export function registerVaultPrompts(server: McpServer): void {
  server.registerPrompt(
    "design_golden_gate_cloning",
    {
      title: "Design Golden Gate Cloning Workflow",
      description:
        "Guided multi-step Golden Gate assembly with overhang ligation fidelity scoring and silent internal-site domestication.",
      argsSchema: {
        backbone: z.string().describe("Backbone construct name or path in vault"),
        inserts: z.string().describe("Comma-separated insert construct names or paths"),
        enzyme: z
          .enum(["BsaI", "BsmBI", "BbsI", "Esp3I", "SapI", "PaqCI"])
          .optional()
          .describe("Type IIS restriction enzyme (default: BsaI)"),
        organism: z
          .enum(["ecoli", "human", "mouse", "yeast", "cho", "insect"])
          .optional()
          .describe("Host organism for silent domestication (default: ecoli)"),
      },
    },
    async ({ backbone, inserts, enzyme, organism }) => {
      const enz = enzyme ?? "BsaI";
      const org = organism ?? "ecoli";
      return {
        description: `Design a ${enz} Golden Gate assembly of ${inserts} into ${backbone}`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Design a validated ${enz} Golden Gate assembly in pStash:`,
                `- Backbone: ${backbone}`,
                `- Inserts (in order): ${inserts}`,
                `- Host organism for silent domestication: ${org}`,
                "",
                "Follow these deterministic steps using pStash MCP tools:",
                `1. Call \`construct_get\` on "${backbone}" and each insert (${inserts}) to inspect sequences, topology, and CDS features.`,
                `2. Call \`construct_find_restriction_sites\` with enzyme "${enz}" on each part to detect internal Type IIS sites.`,
                `3. For any insert containing internal ${enz} sites, run \`sequence_domesticate\` (organism: "${org}") and confirm \`proteinIdentityPreserved: true\`.`,
                `4. Call \`clone_golden_gate\` with autoDomesticate enabled to select optimal Golden Gate overhangs, design Q5-calibrated primers, and generate the assembled construct.`,
                "5. Verify the assembled product with `construct_simulate_digest` and report the ligation fidelity %, primer order table, and saved construct path.",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "verify_sequencing_run",
    {
      title: "Verify Sequencing Run (Sanger .ab1 / Nanopore)",
      description:
        "Verify a cloned plasmid against Sanger .ab1 traces or whole-plasmid Nanopore FASTQ/FASTA reads with CDS impact analysis.",
      argsSchema: {
        reference: z.string().describe("Reference plasmid construct name or path in vault"),
        reads: z.string().describe("Comma-separated paths to .ab1, .fastq, or .fasta read files"),
        mode: z
          .enum(["sanger", "whole_plasmid", "auto"])
          .optional()
          .describe("Sequencing verification mode (default: auto)"),
      },
    },
    async ({ reference, reads, mode }) => {
      const verifyMode = mode ?? "auto";
      return {
        description: `Verify ${reference} against sequencing reads (${reads})`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Verify plasmid construct "${reference}" against sequencing reads: ${reads} (mode: ${verifyMode}).`,
                "",
                "Follow these deterministic steps using pStash MCP tools:",
                `1. Call \`construct_get\` on "${reference}" to review annotated CDS features and construct length.`,
                "2. For `.ab1`/`.scf`/`.ztr` chromatogram files, call `verify_sanger_ab1`. For Plasmidsaurus `.fastq`/`.fasta` files, call `verify_whole_plasmid`.",
                "3. Inspect `passed`, `coveragePercent`, `impactSummary`, and every entry in `variants`.",
                "4. Summarize in plain wet-lab terms: PASS/FAIL verdict, coverage %, and any silent, missense, nonsense, or frameshift mutations inside coding features.",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );
  server.registerPrompt(
    "design_experiment_and_orders",
    {
      title: "Design an Experiment and Its IDT / Twist Orders",
      description:
        "Turn an experiment (several constructs, cloning and PCR steps) into a deduplicated, reuse-checked set of IDT and Twist upload files, a PCR table, a cloning summary and an expected gel. Every number comes from a tool call.",
      argsSchema: {
        goal: z.string().describe("What the experiment must produce, in plain words"),
        constructs: z
          .string()
          .optional()
          .describe("Optional construct table (CSV/TSV text) or a list of construct names to start from"),
        pastOrderSheets: z
          .string()
          .optional()
          .describe("Optional note on past IDT/Twist order sheets or freezer lists to count as already owned"),
      },
    },
    async ({ goal, constructs, pastOrderSheets }) => ({
      description: `Plan the constructs, reactions and vendor orders for: ${goal}`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Plan the experiment and its vendor orders: ${goal}`,
              constructs ? `Starting list: ${constructs}` : "",
              pastOrderSheets ? `Past order sheets / inventory to reuse: ${pastOrderSheets}` : "",
              "",
              "Rules: the tools do the arithmetic. Never write a sequence, size, Tm, Ta or count that did not come from a tool result, and cite the tool for each number you report. Nothing is ordered and no vendor is contacted: the output is upload files for a person to review and submit.",
              "",
              "Follow these steps using pStash MCP tools:",
              "1. Inspect what already exists: call `vault_list_constructs` for plasmids and fragments, and `lims_inventory_locate` for freezer items, before designing anything new. Call `construct_get` on every backbone or template you will use.",
              "2. Draft a structured construct list (one row per construct: id, strategy, backbone, insert, enzymes, primers or cds_feature, mutation, verify_enzymes). Strategies: restriction_swap, gibson, golden_gate, pcr_amplicon, sdm, direct_fragment, clonal_gene. Reference existing parts by vault name (slices like `pUC19:400-2200:rc` are allowed). Do not invent sequences: leave primers empty so the tools design them, and ask the user for any insert sequence you do not have.",
              "3. Call `order_plan_experiment` with that list (or a CSV/TSV `constructsTable`), `checkVaultInventory` on, and any past order sheets as `inventorySheets`. It computes the cloning products, primer-pair Tm/Ta and hairpin/dimer checks, expected digest bands and gel, and subtracts everything already owned (HAVE_IT), listing freezer oligos that could already amplify a template (REUSE_CANDIDATE).",
              "4. For any construct reported with an ERROR or BLOCKED status, or any FLAG/WARN, fix the input and call the tool again; report vendor-limit failures as they are. Use `order_export_vendor_sheet` for a single vendor format, and `construct_synthesis_screen` to inspect a synthesis problem.",
              "5. Write the files into the vault with `outputDir`. Report them grouped by vendor and order type: IDT tubes or 96-well plate, gBlocks, eBlocks, oPools; Twist gene fragments and clonal genes; plus the PCR reaction table, cloning summary, expected gel, reused items and the order summary checklist.",
              "6. State plainly what is calculated and what is not: these are simulations, the vendor portal makes the final acceptance decision, and every HAVE_IT or REUSE_CANDIDATE item should be confirmed in the freezer before anyone relies on it.",
            ]
              .filter((l, i, a) => l !== "" || a[i - 1] !== "")
              .join("\n"),
          },
        },
      ],
    }),
  );
}
