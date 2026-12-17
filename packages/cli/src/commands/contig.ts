import type { Command } from "commander";
import {
  type Ab1TraceData,
  type AssembledContig,
  type SangerContigReport,
  assembleSangerContig,
  contigToConstruct,
} from "@pstash/bio-core";
import {
  ansi,
  printError,
  printJson,
  renderTable,
  renderVerificationReport,
} from "../formatters";
import {
  assertDnaConstruct,
  assertOneOf,
  loadConstructFromArg,
  loadTraceFile,
  parseStrictFloat,
  parseStrictInt,
  writeConstructToFile,
} from "../io-helpers";
import { syncConstructCreated, syncVerificationCompleted } from "../sync-client";

function formatContigTopology(contig: AssembledContig): string {
  if (contig.topology === "circular") {
    return contig.isCircularClosed
      ? `circular (closed, ${contig.circularOverlapBp} bp overlap)`
      : "circular";
  }
  return "linear";
}

function renderContigReport(report: SangerContigReport, outputPath?: string): string {
  const lines: string[] = [];
  const ok =
    report.placedTraces > 0 &&
    report.primaryContig !== null &&
    (!report.referenceComparison || report.referenceComparison.passed);

  const badge = ok
    ? ansi.boldGreen("ASSEMBLED")
    : report.primaryContig === null || report.placedTraces === 0
      ? ansi.boldRed("FAILED · NO CONTIG")
      : ansi.boldYellow("ASSEMBLED · REF MISMATCH");

  lines.push(`${badge}  mode=${report.mode}  traces=${report.placedTraces}/${report.totalTraces} placed`);

  if (report.primaryContig) {
    const c = report.primaryContig;
    lines.push(
      `Contig: ${ansi.bold(c.name)}  |  Length: ${c.sequence.length.toLocaleString()} bp  |  Topology: ${formatContigTopology(c)}`,
    );
    lines.push(
      `Depth: ${c.meanDepth.toFixed(2)}x mean (${c.minDepth}x min)  |  Mean Q: Q${c.meanQuality.toFixed(1)}  |  Covered: ${c.coveredPercent.toFixed(1)}%  |  Gaps: ${c.gaps.length}  |  Conflicts: ${c.conflicts.length}`,
    );

    if (c.reads.length > 0) {
      lines.push("");
      lines.push(ansi.bold(`Placed Reads (${c.reads.length}):`));
      const readRows = c.reads.map((r) => [
        r.readName,
        r.strand === 1 ? "+" : "-",
        `${r.contigStart + 1}–${r.contigEnd}${r.wrapsOrigin ? " (wrap)" : ""}`,
        `${r.trimmedLength} bp`,
        `Q${r.meanQuality.toFixed(1)}`,
        `${r.identityToConsensus.toFixed(1)}%`,
      ]);
      lines.push(
        renderTable(
          [
            { header: "Read" },
            { header: "Strand" },
            { header: "Contig Span" },
            { header: "Trimmed", align: "right" },
            { header: "Mean Q", align: "right" },
            { header: "Identity", align: "right" },
          ],
          readRows,
        ),
      );
    }

    if (c.gaps.length > 0) {
      lines.push("");
      lines.push(
        `${ansi.boldYellow("Uncovered Gaps:")} ${c.gaps.map((g) => `${g.start + 1}–${g.end}`).join(", ")}`,
      );
    }

    if (c.conflicts.length > 0) {
      lines.push("");
      lines.push(ansi.boldYellow(`Base / Mixed-Peak Conflicts (${c.conflicts.length}):`));
      const conflictRows = c.conflicts.slice(0, 25).map((cf) => [
        `${cf.contigPos + 1}`,
        cf.reason,
        cf.consensusBase,
        cf.observations.map((o) => `${o.readName}:${o.base}(Q${o.quality})`).join(", "),
      ]);
      lines.push(
        renderTable(
          [
            { header: "Pos", align: "right" },
            { header: "Reason" },
            { header: "Consensus" },
            { header: "Observations" },
          ],
          conflictRows,
        ),
      );
    }
  }

  if (report.unplacedTraces.length > 0) {
    lines.push("");
    lines.push(ansi.boldYellow(`Unplaced Traces (${report.unplacedTraces.length}):`));
    for (const u of report.unplacedTraces) {
      lines.push(`  - ${u.readName} (${u.fileName}): ${u.reason}`);
    }
  }

  if (report.referenceComparison) {
    lines.push("");
    lines.push(renderVerificationReport(report.referenceComparison));
  }

  if (outputPath) {
    lines.push("");
    lines.push(`${ansi.boldGreen("Saved")} contig construct → ${ansi.bold(outputPath)}`);
  }

  lines.push("");
  lines.push(ansi.dim(report.summary));
  return lines.join("\n");
}

export function registerContigCommand(program: Command): void {
  program
    .command("contig <traces...>")
    .description(
      "Assemble overlapping Sanger .ab1/.scf/.ztr traces into circular or linear contigs (de novo OLC or reference-guided)",
    )
    .option("--mode <mode>", "Assembly mode: auto|reference_guided|de_novo", "auto")
    .option("--reference <file>", "Optional reference construct (supports file.gb#Name or starter)")
    .option("--name <name>", "Optional name for the primary assembled contig")
    .option("--min-overlap <n>", "Minimum overlap in bp for de novo OLC (>= 10)", "20")
    .option("--min-identity <pct>", "Minimum overlap percent identity (50-100)", "85")
    .option("--trim-cutoff <f>", "Mott quality trimming error probability cutoff (0-1)", "0.05")
    .option(
      "--transfer-features",
      "Transfer non-disrupted reference features onto assembled construct when --out is used",
    )
    .option("-o, --out <file>", "Write primary assembled contig construct (.pstash.json, .gb, .dna, .fasta)")
    .option("--sync", "Broadcast assembled construct / verification report to live pStash Desktop app")
    .option("--json", "Output strict JSON")
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  $ pstash contig read1.ab1 read2.ab1 read3.ab1 --out assembled.pstash.json --json",
        "  $ pstash contig fwd.ab1 rev.ab1 --reference pUC19 --mode reference_guided --transfer-features -o verified_contig.gb",
        "  $ pstash contig small_plasmid_wrap.ab1 --mode de_novo --json",
      ].join("\n"),
    )
    .action(
      async (
        traceArgs: string[],
        opts: {
          mode: string;
          reference?: string;
          name?: string;
          minOverlap: string;
          minIdentity: string;
          trimCutoff: string;
          transferFeatures?: boolean;
          out?: string;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          const mode = assertOneOf(
            opts.mode,
            ["auto", "reference_guided", "de_novo"] as const,
            "--mode",
          );
          if (mode === "reference_guided" && !opts.reference) {
            throw new Error('--reference is required when --mode is "reference_guided".');
          }
          if (opts.transferFeatures && !opts.reference) {
            throw new Error("--transfer-features requires --reference.");
          }

          const minOverlap = parseStrictInt(opts.minOverlap, "--min-overlap", { min: 10 });
          const minOverlapIdentity = parseStrictFloat(opts.minIdentity, "--min-identity", {
            min: 50,
            max: 100,
          });
          const errorProbCutoff = parseStrictFloat(opts.trimCutoff, "--trim-cutoff", {
            min: 0,
            max: 1,
          });

          const reference = opts.reference
            ? loadConstructFromArg(opts.reference).construct
            : undefined;
          if (reference) {
            assertDnaConstruct(reference, "contig");
          }

          const traces: Ab1TraceData[] = traceArgs.map(loadTraceFile);
          const report = assembleSangerContig(traces, {
            mode,
            reference,
            contigName: opts.name,
            minOverlap,
            minOverlapIdentity,
            errorProbCutoff,
          });

          let outputPath: string | undefined;
          let assembledConstruct;
          if (opts.out) {
            if (!report.primaryContig) {
              throw new Error(
                `Cannot write --out "${opts.out}": no contig could be assembled (${report.placedTraces}/${report.totalTraces} traces placed).`,
              );
            }
            assembledConstruct = contigToConstruct(report.primaryContig, {
              name: opts.name ?? report.primaryContig.name,
              transferFeaturesFrom: opts.transferFeatures ? reference : undefined,
              reference,
            });
            outputPath = writeConstructToFile(assembledConstruct, opts.out).absolutePath;
          }

          if (opts.sync) {
            if (assembledConstruct) {
              await syncConstructCreated(assembledConstruct, outputPath);
            }
            if (report.referenceComparison) {
              await syncVerificationCompleted(report.referenceComparison);
            }
          }

          const ok =
            report.placedTraces > 0 &&
            report.primaryContig !== null &&
            (!report.referenceComparison || report.referenceComparison.passed);

          const payload = {
            ok,
            ...report,
            ...(outputPath ? { outputPath } : {}),
          };

          if (opts.json) {
            printJson(payload);
          } else {
            console.log(renderContigReport(report, outputPath));
          }

          if (!ok) {
            process.exitCode = 1;
          }
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );
}
