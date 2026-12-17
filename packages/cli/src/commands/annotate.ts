import path from "node:path";
import type { Command } from "commander";
import { autoAnnotateConstruct } from "@pstash/bio-core";
import { ansi, printError, printJson, renderTable } from "../formatters";
import {
  assertNucleicConstruct,
  loadConstructFromArg,
  loadVaultCustomFeatures,
  normalizeCliFormat,
  parseStrictFloat,
  replaceFastaExtWithPstash,
  writeConstructToFile,
} from "../io-helpers";
import { syncConstructUpdated } from "../sync-client";

export function registerAnnotateCommand(program: Command): void {
  program
    .command("annotate <file>")
    .description("Auto-annotate a sequence construct against the curated pStash common-features DB and vault custom features")
    .option("--save", "Save annotated construct back to input file")
    .option("-o, --output <out>", "Save annotated construct to a new output path")
    .option("--vault <dir>", "Vault directory containing .pstash/custom-features.json")
    .option("--min-identity <n>", "Minimum match identity (0.5 - 1.0)", "0.95")
    .option("--min-coverage <n>", "Minimum template coverage (0.5 - 1.0)", "0.85")
    .option("--replace-existing", "Replace existing annotations instead of preserving them")
    .option("--sync", "Push updated construct to live pStash Desktop app")
    .option("--json", "Output strict JSON")
    .action(
      async (
        file: string,
        opts: {
          save?: boolean;
          output?: string;
          vault?: string;
          minIdentity: string;
          minCoverage: string;
          replaceExisting?: boolean;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          const { construct, filePath, sourceRecordIndex } = loadConstructFromArg(file);
          assertNucleicConstruct(construct, "annotate");

          if (opts.save && !opts.output && !filePath) {
            throw new Error(
              `Cannot use --save with virtual starter plasmid "${file}". Pass -o <output-file> to write a new file.`,
            );
          }

          const minIdentity = parseStrictFloat(opts.minIdentity, "--min-identity", {
            min: 0.5,
            max: 1.0,
          });
          const minCoverage = parseStrictFloat(opts.minCoverage, "--min-coverage", {
            min: 0.5,
            max: 1.0,
          });

          const loadedCustom = loadVaultCustomFeatures(
            opts.vault,
            filePath ? path.dirname(filePath) : process.cwd(),
          );
          const customFeatures = loadedCustom.features
            .filter((f) => f.moleculeType !== "protein")
            .map((f) => ({
              id: f.id,
              name: f.name,
              type: f.type,
              sequence: f.sequence,
              color: f.color,
              description: f.notes,
              strand: f.strand,
            }));

          const result = autoAnnotateConstruct(construct, {
            customFeatures: customFeatures.length > 0 ? customFeatures : undefined,
            minIdentity,
            minCoverage,
            preserveExisting: !opts.replaceExisting,
          });

          let savedPath: string | undefined;
          let warning: string | undefined;
          const targetOut = opts.output ?? (opts.save ? filePath : undefined);
          if (targetOut) {
            const targetFormat = normalizeCliFormat(undefined, targetOut);
            if (targetFormat === "fasta" && result.construct.features.length > 0) {
              const pstashOut = replaceFastaExtWithPstash(targetOut);
              savedPath = writeConstructToFile(result.construct, pstashOut, {
                format: "pstash",
              }).absolutePath;
              warning = `FASTA format cannot store annotations; saved annotated construct to "${savedPath}" instead and left "${path.resolve(targetOut)}" untouched.`;
            } else {
              const sameFile =
                filePath !== undefined && path.resolve(targetOut) === path.resolve(filePath);
              savedPath = writeConstructToFile(result.construct, targetOut, {
                sourceRecordIndex: sameFile ? sourceRecordIndex : undefined,
              }).absolutePath;
            }
          }
          if (opts.sync) {
            await syncConstructUpdated(
              result.construct,
              savedPath,
              `Auto-annotated ${result.newFeatures.length} features`,
            );
          }

          const payload = {
            ok: true,
            constructName: result.construct.name,
            newFeatureCount: result.newFeatures.length,
            totalFeatureCount: result.construct.features.length,
            newFeatures: result.newFeatures.map((f) => ({
              name: f.name,
              type: f.type,
              strand: f.strand,
              segments: f.segments,
              color: f.color,
            })),
            savedPath,
            ...(warning ? { warning } : {}),
          };

          if (opts.json) {
            printJson(payload);
            return;
          }

          console.log(
            `${ansi.boldGreen("Annotated")} ${result.construct.name}: ${ansi.bold(`${result.newFeatures.length} new`)} (${result.construct.features.length} total features)`,
          );
          if (result.newFeatures.length > 0) {
            console.log(
              renderTable(
                [
                  { header: "Feature" },
                  { header: "Type" },
                  { header: "Range", align: "right" },
                  { header: "Strand" },
                ],
                result.newFeatures.map((f) => [
                  f.name,
                  f.type,
                  `${(f.segments[0]?.start ?? 0) + 1}..${f.segments[f.segments.length - 1]?.end ?? 0}`,
                  f.strand === 1 ? "+" : f.strand === -1 ? "-" : ".",
                ]),
              ),
            );
          }
          if (warning) {
            console.log(ansi.yellow(`⚠ ${warning}`));
          }
          if (savedPath) {
            console.log(ansi.dim(`Saved → ${savedPath}`));
          }
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );
}
