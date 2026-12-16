import type { Command } from "commander";
import { type CasEnzymeType, designCrisprGuides, isCas13Enzyme } from "@pstash/bio-core";
import { ansi, printError, printJson, renderTable } from "../formatters";
import {
  assertDnaConstruct,
  assertOneOf,
  loadConstructFromArg,
  parseStrictInt,
} from "../io-helpers";

function normalizeCasName(raw: string): CasEnzymeType {
  switch (raw.toLowerCase()) {
    case "spcas9":
    case "cas9":
      return "SpCas9";
    case "sacas9":
      return "SaCas9";
    case "cas12a":
    case "cpf1":
      return "Cas12a";
    case "spry":
      return "SpRY";
    case "xcas9":
      return "xCas9";
    case "rfxcas13d":
    case "casrx":
    case "cas13d":
      return "RfxCas13d";
    case "lwacas13a":
    case "cas13a":
      return "LwaCas13a";
    case "pspcas13b":
    case "cas13b":
      return "PspCas13b";
    default:
      throw new Error(
        `Unsupported Cas enzyme "${raw}". Expected SpCas9|SaCas9|Cas12a|SpRY|xCas9|RfxCas13d|LwaCas13a|PspCas13b.`,
      );
  }
}

export function registerCrisprCommand(program: Command): void {
  program
    .command("crispr <file>")
    .description("Design ranked CRISPR gRNAs (DNA Cas9/Cas12a or RNA-targeting Cas13d/13a/13b) and cloning oligos")
    .option("--cas <enzyme>", "Cas enzyme: SpCas9|SaCas9|Cas12a|SpRY|xCas9|RfxCas13d|LwaCas13a|PspCas13b")
    .option("--enzyme <enzyme>", "Alias for --cas")
    .option("--feature <name>", "Restrict scan to a named feature (e.g. eGFP)")
    .option("--start <bp>", "0-indexed start coordinate")
    .option("--end <bp>", "0-indexed exclusive end coordinate")
    .option("--top <n>", "Maximum number of ranked guides to return", "10")
    .option("--vector <preset>", "Cloning oligo preset: pX330_BbsI|lentiCRISPRv2_BsmBI|pXR003_BbsI|pLentiRNAGuide_BsmBI|none")
    .option("--allow-polyt", "Include guides containing Pol III TTTT tracts")
    .option("--json", "Output strict JSON")
    .action(
      (
        file: string,
        opts: {
          cas?: string;
          enzyme?: string;
          feature?: string;
          start?: string;
          end?: string;
          top: string;
          vector?: "pX330_BbsI" | "lentiCRISPRv2_BsmBI" | "pXR003_BbsI" | "pLentiRNAGuide_BsmBI" | "none";
          allowPolyt?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          const { construct } = loadConstructFromArg(file);
          const casEnzyme = normalizeCasName(opts.enzyme ?? opts.cas ?? "SpCas9");
          if (isCas13Enzyme(casEnzyme)) {
            if (construct.moleculeType === "protein") {
              throw new Error(`crispr (${casEnzyme}) requires a DNA or RNA construct, not protein.`);
            }
          } else {
            assertDnaConstruct(construct, "crispr");
          }
          const defaultVector = isCas13Enzyme(casEnzyme)
            ? casEnzyme === "PspCas13b"
              ? "pLentiRNAGuide_BsmBI"
              : "pXR003_BbsI"
            : "pX330_BbsI";
          const cloningVector = assertOneOf(
            opts.vector ?? defaultVector,
            ["pX330_BbsI", "lentiCRISPRv2_BsmBI", "pXR003_BbsI", "pLentiRNAGuide_BsmBI", "none"] as const,
            "--vector",
          );
          const targetStart =
            opts.start !== undefined ? parseStrictInt(opts.start, "--start", { min: 0 }) : undefined;
          const targetEnd =
            opts.end !== undefined ? parseStrictInt(opts.end, "--end", { min: 0 }) : undefined;
          const maxGuides = parseStrictInt(opts.top, "--top", { min: 1, max: 200 });
          const result = designCrisprGuides(construct, {
            casEnzyme,
            targetFeatureName: opts.feature,
            targetStart,
            targetEnd,
            maxGuides,
            cloningVector,
            excludePolyT: !opts.allowPolyt,
            includeBaseEditing: true,
          });

          const payload = { ok: true, ...result };
          if (opts.json) {
            printJson(payload);
            return;
          }

          console.log(
            `${ansi.boldCyan("CRISPR Guides")} (${casEnzyme}) on ${construct.name} [${result.targetStart + 1}..${result.targetEnd}] · scanned ${result.totalCandidatesScanned} candidates`,
          );
          if (result.guides.length === 0) {
            console.log(ansi.yellow("No matching guides found."));
            return;
          }
          console.log(
            renderTable(
              [
                { header: "#", align: "right" },
                { header: "Spacer (5'→3')" },
                { header: "PAM" },
                { header: "Cut", align: "right" },
                { header: "Str" },
                { header: "On-Tgt", align: "right" },
                { header: "Spec", align: "right" },
                { header: "GC%", align: "right" },
              ],
              result.guides.map((g, i) => [
                String(i + 1),
                g.spacer,
                ansi.yellow(g.pam),
                String(g.cutPosition + 1),
                g.strand === 1 ? "+" : "-",
                g.onTargetScore.toFixed(1),
                g.specificityScore.toFixed(1),
                `${g.gcPercent.toFixed(0)}%`,
              ]),
            ),
          );
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );
}
