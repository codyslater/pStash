import type { Command } from "commander";
import {
  type Ab1TraceData,
  type NanoporeReadInput,
  type VerificationReport,
  verifySangerTraces,
  verifyWholePlasmid,
} from "@crackgene/bio-core";
import { printError, printJson, renderVerificationReport } from "../formatters";
import { loadConstructFromArg, loadReadsFromFile, loadTraceFile } from "../io-helpers";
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
    .option("--min-coverage <pct>", "Minimum coverage percent to pass", "95")
    .option("--min-allele-fraction <f>", "Minimum allele fraction for read-pile variant calling", "0.35")
    .option("--min-depth <n>", "Minimum read depth for read-pile variant calling", "5")
    .option("--sync", "Broadcast verification report to live CrackGene Desktop app")
    .option("--json", "Output strict JSON")
    .action(
      async (
        refArg: string,
        readArgs: string[],
        opts: {
          ab1?: boolean;
          fastq?: boolean;
          minCoverage: string;
          minAlleleFraction: string;
          minDepth: string;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          const { construct } = loadConstructFromArg(refArg);
          const isTraceMode =
            opts.ab1 || (!opts.fastq && readArgs.every((f) => TRACE_EXT_RE.test(f)));

          let report: VerificationReport;
          let mode: "sanger" | "whole_plasmid";

          if (isTraceMode) {
            mode = "sanger";
            const traces: Ab1TraceData[] = readArgs.map(loadTraceFile);
            report = verifySangerTraces(construct, traces, {
              minCoveragePercent:
                opts.minCoverage !== "95" ? Number.parseFloat(opts.minCoverage) : undefined,
            });
          } else {
            mode = "whole_plasmid";
            const reads: NanoporeReadInput[] = [];
            for (const f of readArgs) {
              reads.push(...loadReadsFromFile(f));
            }
            const fullReport = verifyWholePlasmid(construct, reads, {
              minCoveragePercent: Number.parseFloat(opts.minCoverage) || 95,
              minAlleleFraction: Number.parseFloat(opts.minAlleleFraction) || 0.35,
              minDepth: Number.parseInt(opts.minDepth, 10) || 5,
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
