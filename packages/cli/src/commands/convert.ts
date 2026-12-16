import type { Command } from "commander";
import { ansi, printError, printJson } from "../formatters";
import { loadConstructFromArg, writeConstructToFile } from "../io-helpers";

export function registerConvertCommand(program: Command): void {
  program
    .command("convert <input>")
    .description("Convert between SnapGene .dna, GenBank .gb/.ape, FASTA, EMBL, GFF3, .cgene.json, and SVG")
    .requiredOption("-o, --output <out>", "Output file path")
    .option("--format <fmt>", "Explicit output format: dna|gb|ape|fasta|embl|gff3|cgene|svg")
    .option("--theme <theme>", "SVG theme: dark|light", "light")
    .option("--map-type <type>", "SVG map layout: circular|linear")
    .option("--json", "Output strict JSON")
    .action(
      (
        input: string,
        opts: {
          output: string;
          format?: string;
          theme: "dark" | "light";
          mapType?: "circular" | "linear";
          json?: boolean;
        },
      ) => {
        try {
          const { construct } = loadConstructFromArg(input);
          const written = writeConstructToFile(construct, opts.output, {
            format: opts.format,
            theme: opts.theme,
            mapType: opts.mapType,
          });

          const payload = {
            ok: true,
            input,
            outputPath: written.absolutePath,
            format: written.format,
            constructName: construct.name,
            length: construct.sequence.length,
            topology: construct.topology,
            sizeBytes: written.sizeBytes,
          };

          if (opts.json) {
            printJson(payload);
            return;
          }

          console.log(
            `${ansi.boldGreen("Converted")} ${construct.name} (${construct.sequence.length} bp) → ${ansi.bold(written.absolutePath)} ${ansi.dim(`[${written.format}, ${written.sizeBytes} bytes]`)}`,
          );
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );
}
