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
        "Guided multi-step Golden Gate assembly with Potapov overhang fidelity scoring and silent internal-site domestication.",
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
                `Design a validated ${enz} Golden Gate assembly in CrackGene:`,
                `- Backbone: ${backbone}`,
                `- Inserts (in order): ${inserts}`,
                `- Host organism for silent domestication: ${org}`,
                "",
                "Follow these deterministic steps using CrackGene MCP tools:",
                `1. Call \`construct_get\` on "${backbone}" and each insert (${inserts}) to inspect sequences, topology, and CDS features.`,
                `2. Call \`construct_find_restriction_sites\` with enzyme "${enz}" on each part to detect internal Type IIS sites.`,
                `3. For any insert containing internal ${enz} sites, run \`sequence_domesticate\` (organism: "${org}") and confirm \`proteinIdentityPreserved: true\`.`,
                `4. Call \`clone_golden_gate\` with autoDomesticate enabled to select optimal Potapov overhangs, design Q5-calibrated primers, and generate the assembled construct.`,
                "5. Verify the assembled product with `construct_simulate_digest` and report the Potapov fidelity %, primer order table, and saved construct path.",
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
                "Follow these deterministic steps using CrackGene MCP tools:",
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
}
