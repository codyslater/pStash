import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import {
  exportGelSvg,
  simulateAgaroseGel,
  simulateDigest,
} from "@pstash/bio-core";
import { ansi, printError, printJson, renderAsciiGel, renderTable } from "../formatters";
import {
  VALID_DNA_LADDERS,
  assertDnaConstruct,
  assertKnownEnzymes,
  assertOneOf,
  loadConstructFromArg,
  parseEnzymeList,
  parseStrictFloat,
} from "../io-helpers";

export function registerDigestCommand(program: Command): void {
  program
    .command("digest <file>")
    .description("Simulate restriction enzyme digest with optional virtual agarose gel")
    .requiredOption("-e, --enzymes <enzymes>", "Comma-separated restriction enzyme names (e.g. EcoRI,HindIII)")
    .option("--gel", "Render ASCII virtual agarose gel")
    .option("--agarose <percent>", "Agarose percentage (0.5 - 3.0)", "1.0")
    .option("--ladder <id>", "Ladder preset (neb_1kb_plus, neb_1kb, neb_100bp)", "neb_1kb_plus")
    .option("--svg <file>", "Export virtual gel as publication SVG")
    .option("--json", "Output strict JSON")
    .action(
      (
        file: string,
        opts: {
          enzymes: string;
          gel?: boolean;
          agarose: string;
          ladder: string;
          svg?: string;
          json?: boolean;
        },
      ) => {
        try {
          const { construct } = loadConstructFromArg(file);
          assertDnaConstruct(construct, "digest");
          const enzymes = parseEnzymeList(opts.enzymes);
          if (enzymes.length === 0) {
            throw new Error("Specify at least one restriction enzyme via -e / --enzymes.");
          }
          assertKnownEnzymes(enzymes);

          const agarosePercent = parseStrictFloat(opts.agarose, "--agarose", { min: 0.3, max: 5.0 });
          const ladderId = assertOneOf(opts.ladder, VALID_DNA_LADDERS, "--ladder", false);
          const fragments = simulateDigest(construct, enzymes);

          const gelSim =
            opts.gel || opts.svg
              ? simulateAgaroseGel(
                  [
                    {
                      label: enzymes.join("+"),
                      kind: "digest",
                      construct,
                      enzymes,
                      fragments,
                    },
                    {
                      label: "Uncut",
                      kind: "undigested",
                      construct,
                    },
                  ],
                  {
                    agarosePercent,
                    ladderId,
                    includeLadder: true,
                  },
                )
              : undefined;

          let svgPath: string | undefined;
          if (opts.svg && gelSim) {
            const svg = exportGelSvg(gelSim, { theme: "dark" });
            svgPath = path.resolve(opts.svg);
            fs.mkdirSync(path.dirname(svgPath), { recursive: true });
            fs.writeFileSync(svgPath, svg, "utf8");
          }

          const payload = {
            ok: true,
            constructName: construct.name,
            enzymes,
            fragmentCount: fragments.length,
            fragmentSizesBp: fragments.map((f) => f.length).sort((a, b) => b - a),
            fragments: fragments.map((f) => ({
              index: f.index,
              length: f.length,
              start: f.start,
              end: f.end,
              wrapsOrigin: f.wrapsOrigin,
              leftEnzyme: f.leftEnzyme,
              rightEnzyme: f.rightEnzyme,
              leftEnd: f.leftEnd,
              rightEnd: f.rightEnd,
              gcPercent: f.gcPercent,
            })),
            gel: gelSim,
            svgPath,
          };

          if (opts.json) {
            printJson(payload);
            return;
          }

          console.log(
            `${ansi.boldCyan(construct.name)} digested with ${ansi.bold(enzymes.join(" + "))} → ${ansi.bold(`${fragments.length} fragment(s)`)}`,
          );
          console.log(
            renderTable(
              [
                { header: "#", align: "right" },
                { header: "Size (bp)", align: "right" },
                { header: "Range", align: "right" },
                { header: "Left End" },
                { header: "Right End" },
                { header: "GC%", align: "right" },
              ],
              fragments.map((f) => [
                String(f.index + 1),
                f.length.toLocaleString(),
                `${f.start + 1}..${f.end}${f.wrapsOrigin ? "*" : ""}`,
                `${f.leftEnzyme ?? "end"} (${f.leftEnd.sequence || f.leftEnd.type})`,
                `${f.rightEnzyme ?? "end"} (${f.rightEnd.sequence || f.rightEnd.type})`,
                f.gcPercent !== undefined ? `${f.gcPercent.toFixed(1)}%` : "—",
              ]),
            ),
          );

          if (opts.gel && gelSim) {
            console.log("");
            console.log(renderAsciiGel(gelSim));
          }
          if (svgPath) {
            console.log(ansi.dim(`Gel SVG saved → ${svgPath}`));
          }
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );
}
