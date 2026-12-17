import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import {
  type BatchSlot,
  type CloningResult,
  type GoldenGateEnzyme,
  type PolymeraseId,
  type TargetOrganism,
  cloneGibsonAssembly,
  cloneGoldenGate,
  cloneRestrictionLigation,
  designMutagenesis,
  exportPrimerOrder,
  runCombinatorialBatch,
  simulatePcr,
} from "@pstash/bio-core";
import { ansi, printError, printJson, renderTable } from "../formatters";
import {
  VALID_GOLDEN_GATE_ENZYMES,
  VALID_ORGANISMS,
  VALID_POLYMERASES,
  assertDnaConstruct,
  assertKnownEnzymes,
  assertOneOf,
  loadConstructFromArg,
  parseEnzymeList,
  parsePartSpec,
  parseStrictFloat,
  parseStrictInt,
  writeConstructToFile,
} from "../io-helpers";
import { syncConstructCreated } from "../sync-client";

async function finalizeCloningResult(
  result: CloningResult,
  opts: {
    output?: string;
    primersCsv?: string;
    protocol?: string;
    sync?: boolean;
    json?: boolean;
  },
  extraJson?: Record<string, unknown>,
): Promise<void> {
  let outputPath: string | undefined;
  let primersCsvPath: string | undefined;
  let protocolPath: string | undefined;

  if (opts.output) {
    outputPath = writeConstructToFile(result.construct, opts.output).absolutePath;
  }
  if (opts.primersCsv && result.primerOrders.length > 0) {
    primersCsvPath = path.resolve(opts.primersCsv);
    fs.mkdirSync(path.dirname(primersCsvPath), { recursive: true });
    fs.writeFileSync(primersCsvPath, exportPrimerOrder(result.primerOrders, "idt_bulk_csv"), "utf8");
  }
  if (opts.protocol) {
    protocolPath = path.resolve(opts.protocol);
    fs.mkdirSync(path.dirname(protocolPath), { recursive: true });
    fs.writeFileSync(protocolPath, result.protocolMarkdown, "utf8");
  }
  if (opts.sync) {
    await syncConstructCreated(result.construct, outputPath);
  }

  const payload = {
    ok: true,
    productName: result.construct.name,
    productId: result.construct.id,
    length: result.construct.sequence.length,
    topology: result.construct.topology,
    featureCount: result.construct.features.length,
    primers: result.primers,
    primerOrders: result.primerOrders,
    junctions: result.junctions,
    warnings: result.warnings,
    goldenGateReport: result.goldenGateReport,
    outputPath,
    primersCsvPath,
    protocolPath,
    ...extraJson,
  };

  if (opts.json) {
    printJson(payload);
    return;
  }

  console.log(
    `${ansi.boldGreen("Assembled")} ${ansi.bold(result.construct.name)} (${result.construct.sequence.length.toLocaleString()} bp, ${result.construct.topology})`,
  );
  if (result.goldenGateReport) {
    console.log(
      `Golden Gate (${result.goldenGateReport.enzyme}) Ligation Fidelity: ${ansi.boldCyan(`${(result.goldenGateReport.overallFidelity * 100).toFixed(1)}%`)}  |  Overhangs: ${result.goldenGateReport.overhangs.join(", ")}`,
    );
  }
  if (result.primers.length > 0) {
    console.log("");
    console.log(
      renderTable(
        [
          { header: "Primer" },
          { header: "Len", align: "right" },
          { header: "Tm °C", align: "right" },
          { header: "Sequence (5'→3')" },
        ],
        result.primers.map((p) => [
          p.name,
          String(p.sequence.length),
          p.tm !== undefined ? p.tm.toFixed(1) : "—",
          p.sequence,
        ]),
      ),
    );
  }
  if (result.warnings.length > 0) {
    console.log("");
    for (const w of result.warnings) {
      console.log(`  ${ansi.yellow("⚠")} ${w}`);
    }
  }
  if (outputPath) console.log(ansi.dim(`Construct → ${outputPath}`));
  if (primersCsvPath) console.log(ansi.dim(`Primers CSV → ${primersCsvPath}`));
  if (protocolPath) console.log(ansi.dim(`Protocol MD → ${protocolPath}`));
}

export function registerCloneCommand(program: Command): void {
  const clone = program
    .command("clone")
    .description("In-silico cloning: gibson, goldengate, restriction, pcr, sdm, batch")
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  $ pstash clone goldengate pUC19:400-2200 insert.gb -e BsaI -o product.dna --json",
        "  $ pstash clone gibson pUC19:0-1800 insert.fa:rc --overlap 25 -o gibson.pstash.json",
        "  $ pstash clone restriction pUC19 insert.gb -e EcoRI,HindIII -o ligated.dna",
        "  $ pstash clone sdm pET28a-eGFP --feature eGFP --mutation Y66H -o pET28a-eBFP.dna",
        "  $ pstash clone batch pUC19:400-2200 --slot gene=gfp.gb,rfp.gb -o ./out --primers-csv plate.csv",
      ].join("\n"),
    );

  // 1. clone gibson
  clone
    .command("gibson <parts...>")
    .description("Seamless Gibson / NEBuilder HiFi assembly across 2+ parts (spec: file[:start-end][:rc])")
    .option("--overlap <bp>", "Overlap length in bp", "25")
    .option("--target-tm <c>", "Target overlap Tm (°C)", "52")
    .option("--linear", "Produce a linear assembly instead of circular")
    .option("--polymerase <pol>", "Polymerase: q5|phusion|taq|basic", "q5")
    .option("--name <name>", "Product construct name")
    .option("-o, --output <out>", "Save assembled construct")
    .option("--primers-csv <file>", "Write IDT primer order CSV")
    .option("--protocol <file>", "Write Markdown bench protocol")
    .option("--sync", "Push product to live pStash Desktop app")
    .option("--json", "Output strict JSON")
    .action(
      async (
        partSpecs: string[],
        opts: {
          overlap: string;
          targetTm: string;
          linear?: boolean;
          polymerase: PolymeraseId;
          name?: string;
          output?: string;
          primersCsv?: string;
          protocol?: string;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          if (partSpecs.length < 2) {
            throw new Error("Gibson assembly requires at least 2 parts.");
          }
          const parts = partSpecs.map(parsePartSpec);
          for (const part of parts) {
            assertDnaConstruct(part.construct, "clone gibson");
          }
          const overlapLength = parseStrictInt(opts.overlap, "--overlap", { min: 15, max: 60 });
          const targetOverlapTm = parseStrictFloat(opts.targetTm, "--target-tm", { min: 30, max: 85 });
          const polymerase = assertOneOf(opts.polymerase, VALID_POLYMERASES, "--polymerase") as PolymeraseId;
          const result = cloneGibsonAssembly({
            parts,
            overlapLength,
            targetOverlapTm,
            outputTopology: opts.linear ? "linear" : "circular",
            thermo: { polymerase },
            productName: opts.name,
          });
          await finalizeCloningResult(result, opts);
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );

  // 2. clone goldengate
  clone
    .command("goldengate <backbone> <inserts...>")
    .description("Type IIS Golden Gate assembly with overhang ligation fidelity scoring & optional domestication")
    .option("-e, --enzyme <enz>", "Type IIS enzyme: BsaI|BsmBI|BbsI|Esp3I|SapI|PaqCI", "BsaI")
    .option("--overhangs <list>", "Comma-separated explicit 4-bp (or 3-bp) overhangs")
    .option("--no-domesticate", "Disable automatic silent domestication of internal sites")
    .option("--organism <host>", "Host organism for domestication", "ecoli")
    .option("--polymerase <pol>", "Polymerase: q5|phusion|taq|basic", "q5")
    .option("--name <name>", "Product construct name")
    .option("-o, --output <out>", "Save assembled construct")
    .option("--primers-csv <file>", "Write IDT primer order CSV")
    .option("--protocol <file>", "Write Markdown bench protocol")
    .option("--sync", "Push product to live pStash Desktop app")
    .option("--json", "Output strict JSON")
    .action(
      async (
        backboneSpec: string,
        insertSpecs: string[],
        opts: {
          enzyme: GoldenGateEnzyme;
          overhangs?: string;
          domesticate: boolean;
          organism: TargetOrganism;
          polymerase: PolymeraseId;
          name?: string;
          output?: string;
          primersCsv?: string;
          protocol?: string;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          const backbone = parsePartSpec(backboneSpec);
          assertDnaConstruct(backbone.construct, "clone goldengate");
          const inserts = insertSpecs.map(parsePartSpec);
          for (const ins of inserts) {
            assertDnaConstruct(ins.construct, "clone goldengate");
          }
          const enzyme = assertOneOf(
            opts.enzyme,
            VALID_GOLDEN_GATE_ENZYMES,
            "--enzyme",
          ) as GoldenGateEnzyme;
          const organism = assertOneOf(opts.organism, VALID_ORGANISMS, "--organism") as TargetOrganism;
          const polymerase = assertOneOf(opts.polymerase, VALID_POLYMERASES, "--polymerase") as PolymeraseId;
          const overhangs = opts.overhangs
            ? opts.overhangs.split(/[,\s]+/).filter(Boolean)
            : undefined;
          const result = cloneGoldenGate({
            backbone,
            inserts,
            enzyme,
            overhangs,
            autoDomesticate: opts.domesticate,
            organism,
            thermo: { polymerase },
            productName: opts.name,
          });
          await finalizeCloningResult(result, opts);
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );

  // 3. clone restriction
  clone
    .command("restriction <vector> <inserts...>")
    .description("Restriction digest and directional/non-directional ligation")
    .requiredOption("-e, --enzymes <list>", "Comma-separated vector restriction enzymes (e.g. EcoRI,HindIII)")
    .option("--insert-enzymes <list>", "Comma-separated insert enzymes (defaults to --enzymes)")
    .option("--cip", "Vector is dephosphorylated (CIP/rSAP)")
    .option("--name <name>", "Product construct name")
    .option("-o, --output <out>", "Save assembled construct")
    .option("--protocol <file>", "Write Markdown bench protocol")
    .option("--sync", "Push product to live pStash Desktop app")
    .option("--json", "Output strict JSON")
    .action(
      async (
        vectorSpec: string,
        insertSpecs: string[],
        opts: {
          enzymes: string;
          insertEnzymes?: string;
          cip?: boolean;
          name?: string;
          output?: string;
          protocol?: string;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          const vector = loadConstructFromArg(vectorSpec).construct;
          assertDnaConstruct(vector, "clone restriction");
          const inserts = insertSpecs.map(parsePartSpec);
          for (const ins of inserts) {
            assertDnaConstruct(ins.construct, "clone restriction");
          }
          const vectorEnzymes = parseEnzymeList(opts.enzymes);
          if (vectorEnzymes.length === 0) {
            throw new Error("Specify at least one vector restriction enzyme via -e / --enzymes.");
          }
          assertKnownEnzymes(vectorEnzymes);
          const insertEnzymes = opts.insertEnzymes
            ? parseEnzymeList(opts.insertEnzymes)
            : undefined;
          if (insertEnzymes && insertEnzymes.length > 0) {
            assertKnownEnzymes(insertEnzymes);
          }
          const result = cloneRestrictionLigation({
            vector,
            inserts,
            vectorEnzymes,
            insertEnzymes,
            dephosphorylateVector: Boolean(opts.cip),
            productName: opts.name,
          });
          await finalizeCloningResult(result, opts);
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );

  // 4. clone pcr
  clone
    .command("pcr <template>")
    .description("In-silico PCR amplification with explicit primers")
    .requiredOption("--fwd <seq>", "Forward primer sequence (5'->3')")
    .requiredOption("--rev <seq>", "Reverse primer sequence (5'->3')")
    .option("--polymerase <pol>", "Polymerase: q5|phusion|taq|basic", "q5")
    .option("--name <name>", "Amplicon product name")
    .option("-o, --output <out>", "Save PCR amplicon construct")
    .option("--primers-csv <file>", "Write IDT primer order CSV")
    .option("--protocol <file>", "Write Markdown bench protocol")
    .option("--sync", "Push product to live pStash Desktop app")
    .option("--json", "Output strict JSON")
    .action(
      async (
        templateFile: string,
        opts: {
          fwd: string;
          rev: string;
          polymerase: PolymeraseId;
          name?: string;
          output?: string;
          primersCsv?: string;
          protocol?: string;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          const template = loadConstructFromArg(templateFile).construct;
          assertDnaConstruct(template, "clone pcr");
          const polymerase = assertOneOf(opts.polymerase, VALID_POLYMERASES, "--polymerase") as PolymeraseId;
          const result = simulatePcr(template, opts.fwd, opts.rev, {
            thermo: { polymerase },
            productName: opts.name,
          });
          await finalizeCloningResult(result, opts, {
            recommendedTa: result.recommendedTa,
            forwardTm: result.forwardTm,
            reverseTm: result.reverseTm,
            ampliconLength: result.ampliconLength,
          });
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );

  // 5. clone sdm
  clone
    .command("sdm <template>")
    .description("Site-directed mutagenesis (Q5 back-to-back or QuikChange), including AA notation like Y66H")
    .option("--mode <mode>", "substitution|insertion|deletion|codon_change")
    .option("--feature <cds>", "CDS feature name for codon_change (e.g. eGFP)")
    .option("--mutation <aa>", "Amino-acid mutation notation (e.g. Y66H)")
    .option("--position <bp>", "0-indexed nucleotide position")
    .option("--length <bp>", "Length to substitute or delete")
    .option("--seq <dna>", "New or inserted DNA sequence")
    .option("--strategy <strat>", "q5_back_to_back|quikchange_overlapping", "q5_back_to_back")
    .option("--organism <host>", "Host organism for codon selection", "ecoli")
    .option("--polymerase <pol>", "Polymerase: q5|phusion|taq|basic", "q5")
    .option("--name <name>", "Mutated construct name")
    .option("-o, --output <out>", "Save mutated construct")
    .option("--primers-csv <file>", "Write IDT primer order CSV")
    .option("--protocol <file>", "Write Markdown bench protocol")
    .option("--sync", "Push product to live pStash Desktop app")
    .option("--json", "Output strict JSON")
    .action(
      async (
        templateFile: string,
        opts: {
          mode?: "substitution" | "insertion" | "deletion" | "codon_change";
          feature?: string;
          mutation?: string;
          position?: string;
          length?: string;
          seq?: string;
          strategy: "q5_back_to_back" | "quikchange_overlapping";
          organism: TargetOrganism;
          polymerase: PolymeraseId;
          name?: string;
          output?: string;
          primersCsv?: string;
          protocol?: string;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          const template = loadConstructFromArg(templateFile).construct;
          assertDnaConstruct(template, "clone sdm");
          const mode = opts.mode
            ? assertOneOf(
                opts.mode,
                ["substitution", "insertion", "deletion", "codon_change"] as const,
                "--mode",
              )
            : opts.mutation
              ? "codon_change"
              : "substitution";
          const strategy = assertOneOf(
            opts.strategy,
            ["q5_back_to_back", "quikchange_overlapping"] as const,
            "--strategy",
          );
          const organism = assertOneOf(opts.organism, VALID_ORGANISMS, "--organism") as TargetOrganism;
          const polymerase = assertOneOf(opts.polymerase, VALID_POLYMERASES, "--polymerase") as PolymeraseId;
          const position =
            opts.position !== undefined
              ? parseStrictInt(opts.position, "--position", { min: 0 })
              : undefined;
          const length =
            opts.length !== undefined
              ? parseStrictInt(opts.length, "--length", { min: 1 })
              : undefined;
          const result = designMutagenesis(template, {
            mode,
            cdsFeatureName: opts.feature,
            aaMutation: opts.mutation,
            position,
            length,
            newSequence: opts.seq,
            strategy,
            organism,
            thermo: { polymerase },
            productName: opts.name,
          });
          await finalizeCloningResult(result, opts, {
            strategy: result.strategy,
            mutationSummary: result.mutationSummary,
            codonChange: result.codonChange,
            recommendedTa: result.recommendedTa,
            forwardTm: result.forwardTm,
            reverseTm: result.reverseTm,
          });
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );

  // 6. clone batch
  clone
    .command("batch <backbone>")
    .description("Combinatorial batch assembly across --slot name=part1,part2 entries")
    .option("--method <m>", "Assembly method: golden_gate|gibson", "golden_gate")
    .option(
      "--slot <spec>",
      "Slot definition `slotName=partA,partB` (repeatable)",
      (val: string, acc: string[]) => {
        acc.push(val);
        return acc;
      },
      [] as string[],
    )
    .option("-e, --enzyme <enz>", "Golden Gate enzyme", "BsaI")
    .option("--overlap <bp>", "Gibson overlap length", "25")
    .option("--organism <host>", "Host organism", "ecoli")
    .option("--prefix <name>", "Construct name prefix")
    .option("-o, --output <dir>", "Output directory for generated constructs")
    .option("--primers-csv <file>", "Write deduplicated 96-well plate primer CSV")
    .option("--sync", "Push first construct to live pStash Desktop app")
    .option("--json", "Output strict JSON")
    .action(
      async (
        backboneSpec: string,
        opts: {
          method: "golden_gate" | "gibson";
          slot: string[];
          enzyme: GoldenGateEnzyme;
          overlap: string;
          organism: TargetOrganism;
          prefix?: string;
          output?: string;
          primersCsv?: string;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          if (opts.slot.length === 0) {
            throw new Error("Provide at least one --slot `name=part1,part2` specification.");
          }
          const method = assertOneOf(opts.method, ["golden_gate", "gibson"] as const, "--method");
          const enzyme = assertOneOf(
            opts.enzyme,
            VALID_GOLDEN_GATE_ENZYMES,
            "--enzyme",
          ) as GoldenGateEnzyme;
          const organism = assertOneOf(opts.organism, VALID_ORGANISMS, "--organism") as TargetOrganism;
          const overlapLength = parseStrictInt(opts.overlap, "--overlap", { min: 15, max: 60 });
          const backbone = parsePartSpec(backboneSpec);
          assertDnaConstruct(backbone.construct, "clone batch");
          const slots: BatchSlot[] = opts.slot.map((raw, idx) => {
            const eqIdx = raw.indexOf("=");
            const slotName = eqIdx > 0 ? raw.slice(0, eqIdx).trim() : `slot${idx + 1}`;
            const partListRaw = eqIdx > 0 ? raw.slice(eqIdx + 1) : raw;
            const partSpecs = partListRaw.split(",").map((s) => s.trim()).filter(Boolean);
            const parts = partSpecs.map(parsePartSpec);
            for (const part of parts) {
              assertDnaConstruct(part.construct, "clone batch");
            }
            return { slotName, parts };
          });

          const result = runCombinatorialBatch({
            method,
            backbone,
            slots,
            goldenGateEnzyme: enzyme,
            overlapLength,
            organism,
            namePrefix: opts.prefix,
          });

          const writtenFiles: string[] = [];
          if (opts.output) {
            const outDir = path.resolve(opts.output);
            fs.mkdirSync(outDir, { recursive: true });
            const usedFilenames = new Set<string>();
            for (const c of result.constructs) {
              const base =
                c.name
                  .replace(/[^a-zA-Z0-9._-]+/g, "_")
                  .replace(/^[._]+|[._]+$/g, "") || "construct";
              let candidate = `${base}.pstash.json`;
              let suffix = 2;
              while (usedFilenames.has(candidate.toLowerCase())) {
                candidate = `${base}_${suffix++}.pstash.json`;
              }
              usedFilenames.add(candidate.toLowerCase());
              const written = writeConstructToFile(c, path.join(outDir, candidate));
              writtenFiles.push(written.absolutePath);
            }
          }

          let primersCsvPath: string | undefined;
          if (opts.primersCsv) {
            primersCsvPath = path.resolve(opts.primersCsv);
            fs.mkdirSync(path.dirname(primersCsvPath), { recursive: true });
            fs.writeFileSync(primersCsvPath, result.plateMapCsv, "utf8");
          }

          if (opts.sync && result.constructs[0]) {
            await syncConstructCreated(result.constructs[0], writtenFiles[0]);
          }

          const payload = {
            ok: true,
            method: opts.method,
            totalCombinations: result.totalCombinations,
            meanFidelity: result.meanFidelity,
            deduplicatedPrimerCount: result.deduplicatedPrimers.length,
            constructs: result.constructs.map((c) => ({
              id: c.id,
              name: c.name,
              length: c.sequence.length,
            })),
            writtenFiles,
            primersCsvPath,
            warnings: result.warnings,
          };

          if (opts.json) {
            printJson(payload);
            return;
          }

          console.log(
            `${ansi.boldGreen("Combinatorial Batch:")} generated ${ansi.bold(String(result.totalCombinations))} construct(s), ${result.deduplicatedPrimers.length} deduplicated primers${
              result.meanFidelity !== undefined
                ? ` · mean fidelity ${(result.meanFidelity * 100).toFixed(1)}%`
                : ""
            }`,
          );
          if (writtenFiles.length > 0) console.log(ansi.dim(`Constructs → ${opts.output}`));
          if (primersCsvPath) console.log(ansi.dim(`96-well Plate CSV → ${primersCsvPath}`));
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );
}
