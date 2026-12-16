import type { Command } from "commander";
import { type TargetOrganism, optimizeCodons } from "@crackgene/bio-core";
import { ansi, printError, printJson } from "../formatters";
import {
  VALID_ORGANISMS,
  assertDnaConstruct,
  assertKnownEnzymes,
  assertOneOf,
  findFeatureByName,
  loadConstructFromArg,
  parseEnzymeList,
  parseStrictInt,
  writeConstructToFile,
} from "../io-helpers";
import { syncConstructUpdated } from "../sync-client";

export function registerCodonOptCommand(program: Command): void {
  program
    .command("codon-opt <file>")
    .description("Optimize a CDS for a target host organism while avoiding forbidden restriction sites")
    .requiredOption("--organism <host>", "Host organism: ecoli|human|mouse|yeast|cho|insect")
    .option("--avoid <enzymes>", "Comma-separated restriction enzymes to eliminate (e.g. BsaI,BsmBI)")
    .option("--avoid-motifs <motifs>", "Comma-separated custom DNA motifs to avoid")
    .option("--feature <name>", "CDS feature name inside the construct to optimize")
    .option("--start <bp>", "0-indexed CDS start coordinate")
    .option("--end <bp>", "0-indexed exclusive CDS end coordinate")
    .option("--seed <n>", "Deterministic PRNG seed")
    .option("-o, --output <out>", "Write updated construct to output file")
    .option("--sync", "Push updated construct to live CrackGene Desktop app")
    .option("--json", "Output strict JSON")
    .action(
      async (
        file: string,
        opts: {
          organism: TargetOrganism;
          avoid?: string;
          avoidMotifs?: string;
          feature?: string;
          start?: string;
          end?: string;
          seed?: string;
          output?: string;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          const { construct } = loadConstructFromArg(file);
          assertDnaConstruct(construct, "codon-opt");
          const organism = assertOneOf(opts.organism, VALID_ORGANISMS, "--organism") as TargetOrganism;
          let cdsStart =
            opts.start !== undefined ? parseStrictInt(opts.start, "--start", { min: 0 }) : undefined;
          let cdsEnd =
            opts.end !== undefined ? parseStrictInt(opts.end, "--end", { min: 0 }) : undefined;
          const seed =
            opts.seed !== undefined ? parseStrictInt(opts.seed, "--seed") : undefined;
          const avoidEnzymes = opts.avoid ? parseEnzymeList(opts.avoid) : undefined;
          if (avoidEnzymes && avoidEnzymes.length > 0) {
            assertKnownEnzymes(avoidEnzymes);
          }

          if ((cdsStart === undefined || cdsEnd === undefined) && opts.feature) {
            const feat = findFeatureByName(construct, opts.feature);
            if (!feat || feat.segments.length === 0) {
              throw new Error(`Feature "${opts.feature}" not found on "${construct.name}".`);
            }
            cdsStart = feat.segments[0].start;
            cdsEnd = feat.segments[feat.segments.length - 1].end;
          }

          const result = optimizeCodons(construct, {
            organism,
            avoidEnzymes,
            avoidMotifs: opts.avoidMotifs
              ? opts.avoidMotifs.split(/[,\s]+/).filter(Boolean)
              : undefined,
            cdsStart,
            cdsEnd,
            seed,
          });

          let outputPath: string | undefined;
          if (opts.output && result.updatedConstruct) {
            outputPath = writeConstructToFile(result.updatedConstruct, opts.output).absolutePath;
          }
          if (opts.sync && result.updatedConstruct) {
            await syncConstructUpdated(
              result.updatedConstruct,
              outputPath,
              `Codon-optimized for ${opts.organism}`,
            );
          }

          const payload = {
            ok: true,
            constructName: construct.name,
            organism: result.organism,
            proteinIdentityVerified: result.proteinIdentityVerified,
            originalCai: result.originalCai,
            optimizedCai: result.optimizedCai,
            originalGcPercent: result.originalGcPercent,
            optimizedGcPercent: result.optimizedGcPercent,
            codonsChanged: result.codonsChanged,
            remainingForbiddenSites: result.remainingForbiddenSites,
            optimizedSequenceLength: result.optimizedSequence.length,
            optimizedSequence: result.optimizedSequence,
            warnings: result.warnings,
            outputPath,
          };

          if (opts.json) {
            printJson(payload);
            return;
          }

          console.log(
            `${ansi.boldGreen("Codon Optimized")} ${construct.name} for ${ansi.bold(result.organism)}: CAI ${result.originalCai.toFixed(3)} → ${ansi.boldCyan(result.optimizedCai.toFixed(3))}  |  GC ${result.originalGcPercent.toFixed(1)}% → ${result.optimizedGcPercent.toFixed(1)}%  |  ${result.codonsChanged} codons changed`,
          );
          console.log(
            `Protein identity: ${result.proteinIdentityVerified ? ansi.boldGreen("100% VERIFIED") : ansi.boldRed("MISMATCH")}  |  Forbidden sites remaining: ${result.remainingForbiddenSites.length}`,
          );
          if (outputPath) console.log(ansi.dim(`Saved → ${outputPath}`));
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );
}
