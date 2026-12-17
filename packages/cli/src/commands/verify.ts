import type { Command } from "commander";
import {
  type Ab1TraceData,
  type NanoporeReadInput,
  type VerificationReport,
  verifySangerTraces,
  verifyWholePlasmid,
} from "@pstash/bio-core";
import { printError, printJson, renderVerificationReport } from "../formatters";
import {
  assertDnaConstruct,
  assertOneOf,
  loadConstructFromArg,
  loadReadsFromFile,
  loadTraceFile,
  parseStrictFloat,
  parseStrictInt,
} from "../io-helpers";
import { syncVerificationCompleted } from "../sync-client";

const TRACE_EXT_RE = /\.(ab1|abi|abd|abf|fsa|scf|ztr)$/i;

export function registerVerifyCommand(program: Command): void {
  program
    .command("verify <reference> <reads...>")
    .description(
      "Verify a construct against Sanger .ab1 traces or Nanopore/Plasmidsaurus .fastq/.fasta reads (exits 0 if verified, 1 if mutations/failures)",
    )
    .option("--ab1", "Force Sanger chromatogram trace mode (.ab1/.scf/.ztr)")
    .option("--fastq", "Force whole-plasmid Nanopore/FASTA mode (.fastq/.fasta)")
    .option("--mode <mode>", "Whole-plasmid verification mode: auto|consensus|read_pile", "auto")
    .option("--min-coverage <pct>", "Minimum coverage percent to pass (0-100; default 95 for whole-plasmid)")
    .option("--min-allele-fraction <f>", "Minimum allele fraction for read-pile variant calling", "0.35")
    .option("--min-depth <n>", "Minimum read depth for read-pile variant calling (default: adaptive up to 5)")
    .option("--sync", "Broadcast verification report to live pStash Desktop app")
    .option("--json", "Output strict JSON")
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  $ pstash verify pET28a-eGFP clone1_fwd.ab1 clone1_rev.ab1 --json",
        "  $ pstash verify pUC19 plasmidsaurus_consensus.fasta --min-coverage 95 --json",
        "  $ pstash verify pUC19 nanopore_reads.fastq.gz --fastq --min-depth 10",
      ].join("\n"),
    )
    .action(
      async (
        refArg: string,
        readArgs: string[],
        opts: {
          ab1?: boolean;
          fastq?: boolean;
          mode: string;
          minCoverage?: string;
          minAlleleFraction: string;
          minDepth?: string;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          if (opts.ab1 && opts.fastq) {
            throw new Error("Cannot pass both --ab1 and --fastq simultaneously. Choose one mode.");
          }
          const verificationMode = assertOneOf(
            opts.mode,
            ["auto", "consensus", "read_pile"] as const,
            "--mode",
          );

          const { construct } = loadConstructFromArg(refArg);
          assertDnaConstruct(construct, "verify");

          const traceFlags = readArgs.map((f) => TRACE_EXT_RE.test(f));
          const hasTraces = traceFlags.some(Boolean);
          const hasNonTraces = traceFlags.some((isTrace) => !isTrace);

          if (!opts.ab1 && !opts.fastq && hasTraces && hasNonTraces) {
            throw new Error(
              "Mixed Sanger trace (.ab1/.scf/.ztr) and FASTQ/FASTA read files cannot be verified in a single run. Verify traces and Nanopore reads separately.",
            );
          }
          if (opts.fastq && hasTraces) {
            throw new Error(
              "Binary chromatogram file(s) (.ab1/.scf/.ztr) cannot be parsed in --fastq mode. Use --ab1 instead.",
            );
          }

          const isTraceMode = Boolean(opts.ab1) || (!opts.fastq && hasTraces);
          const parsedMinCoverage =
            opts.minCoverage !== undefined
              ? parseStrictFloat(opts.minCoverage, "--min-coverage", { min: 0, max: 100 })
              : undefined;

          let report: VerificationReport;
          let mode: "sanger" | "whole_plasmid";

          if (isTraceMode) {
            mode = "sanger";
            const traces: Ab1TraceData[] = readArgs.map(loadTraceFile);
            report = verifySangerTraces(construct, traces, {
              minCoveragePercent: parsedMinCoverage,
            });
          } else {
            mode = "whole_plasmid";
            const minAlleleFraction = parseStrictFloat(
              opts.minAlleleFraction,
              "--min-allele-fraction",
              { min: 0, max: 1 },
            );
            const minDepth =
              opts.minDepth !== undefined
                ? parseStrictInt(opts.minDepth, "--min-depth", { min: 1 })
                : undefined;
            const reads: NanoporeReadInput[] = [];
            for (const f of readArgs) {
              reads.push(...loadReadsFromFile(f));
            }
            const fullReport = verifyWholePlasmid(construct, reads, {
              minCoveragePercent: parsedMinCoverage ?? 95,
              minAlleleFraction,
              minDepth,
              verificationMode,
            });
            report = {
              constructId: fullReport.constructId,
              constructName: fullReport.constructName,
              constructLength: fullReport.constructLength,
              verifiedAt: fullReport.verifiedAt,
              passed: fullReport.passed,
              status: fullReport.status,
              coveragePercent: fullReport.coveragePercent,
              coverageIntervals: fullReport.coverageIntervals,
              alignments: fullReport.alignments,
              variants: fullReport.variants,
              impactSummary: fullReport.impactSummary,
              summary: fullReport.summary,
            };
          }

          if (opts.sync) {
            await syncVerificationCompleted(report);
          }

          const payload = {
            ok: report.passed,
            mode,
            ...report,
          };

          if (opts.json) {
            printJson(payload);
          } else {
            console.log(renderVerificationReport(report));
          }

          if (!report.passed) {
            process.exitCode = 1;
          }
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );
}
