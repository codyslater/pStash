import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import {
  type MigrationCategory,
  type MigrationConflictStrategy,
  type MigrationSource,
  mergeMigrationBundle,
  migrateFromFiles,
} from "@pstash/bio-core";
import { VaultManager, sanitizeRelativeSubpath } from "@pstash/mcp-server";
import { ansi, printError, printJson, renderTable } from "../formatters";
import { maybeConvertBinaryPlist, probeLocalInstallations } from "../migrate-paths";
import { syncMigrationCompleted } from "../sync-client";

function parseIncludeCategories(raw?: string): MigrationCategory[] | undefined {
  if (!raw || raw.trim().toLowerCase() === "all") return undefined;
  const mapping: Record<string, MigrationCategory> = {
    constructs: "constructs",
    features: "customFeatures",
    customfeatures: "customFeatures",
    enzymes: "enzymeSets",
    enzymesets: "enzymeSets",
    oligos: "oligos",
    primers: "oligos",
    prefs: "preferences",
    preferences: "preferences",
    crispr: "crisprGuides",
    crisprguides: "crisprGuides",
    notes: "labNotes",
    labnotes: "labNotes",
  };
  const out = new Set<MigrationCategory>();
  for (const part of raw.split(",")) {
    const key = part.trim().toLowerCase();
    if (!key) continue;
    const mapped = mapping[key];
    if (!mapped) {
      throw new Error(
        `Unknown --include category "${part}". Valid: constructs,features,enzymes,oligos,prefs,crispr,notes.`,
      );
    }
    out.add(mapped);
  }
  return Array.from(out);
}

export function registerMigrateCommand(program: Command): void {
  program
    .command("migrate [paths...]")
    .description(
      "Migrate constructs, custom features, enzyme sets, oligos, preferences, and notes from SnapGene, Benchling, ApE, or Geneious into a pStash vault",
    )
    .option("--from <source>", "Source suite: snapgene|benchling|ape|geneious|auto", "auto")
    .option("--auto-detect", "Probe local OS installation directories for SnapGene/ApE/Geneious settings")
    .option("--vault <dir>", "Destination pStash vault directory", ".")
    .option(
      "--include <list>",
      "Comma-separated subset: constructs,features,enzymes,oligos,prefs,crispr,notes",
      "all",
    )
    .option("--conflict <policy>", "Duplicate handling: skip|rename|overwrite", "skip")
    .option("--keep-original", "Copy original source sequence files into vault originals/ folder")
    .option("--extract-primers", "Also harvest embedded primers from imported constructs into oligos.json")
    .option("--dry-run", "Preview counts & diagnostics without writing files")
    .option("--sync", "Broadcast migration.completed event to live pStash Desktop app")
    .option("--json", "Output strict JSON MigrationReport")
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  $ pstash migrate --from snapgene --auto-detect --vault ~/LabVault --dry-run",
        "  $ pstash migrate --from benchling ~/Downloads/export.zip --vault ~/LabVault --conflict skip",
        "  $ pstash migrate --from ape --auto-detect ~/ApE_Plasmids --vault ~/LabVault --keep-original",
      ].join("\n"),
    )
    .action(
      async (
        inputPaths: string[],
        opts: {
          from: string;
          autoDetect?: boolean;
          vault: string;
          include: string;
          conflict: string;
          keepOriginal?: boolean;
          extractPrimers?: boolean;
          dryRun?: boolean;
          sync?: boolean;
          json?: boolean;
        },
      ) => {
        try {
          const validSources = new Set(["snapgene", "benchling", "ape", "geneious", "auto"]);
          const source = opts.from.toLowerCase() as MigrationSource;
          if (!validSources.has(source)) {
            printError(
              `Invalid --from source "${opts.from}". Expected snapgene|benchling|ape|geneious|auto.`,
              opts.json,
            );
            process.exitCode = 2;
            return;
          }

          const validConflicts = new Set(["skip", "rename", "overwrite"]);
          const conflictStrategy = opts.conflict.toLowerCase() as MigrationConflictStrategy;
          if (!validConflicts.has(conflictStrategy)) {
            printError(
              `Invalid --conflict policy "${opts.conflict}". Expected skip|rename|overwrite.`,
              opts.json,
            );
            process.exitCode = 2;
            return;
          }

          const include = parseIncludeCategories(opts.include);
          const allPaths = [...inputPaths];

          if (opts.autoDetect) {
            if (source === "benchling") {
              if (!opts.json) {
                console.log(
                  ansi.yellow(
                    "Note: Benchling is cloud-hosted; pass an exported Benchling ZIP or folder path.",
                  ),
                );
              }
            } else {
              const detected = probeLocalInstallations(source);
              for (const inst of detected) {
                for (const p of inst.paths) {
                  if (p.exists && !allPaths.includes(p.path)) {
                    allPaths.push(p.path);
                  }
                }
              }
            }
          }

          if (allPaths.length === 0) {
            printError(
              "No input paths provided and no local installations detected. Pass one or more files, folders, or ZIP archives.",
              opts.json,
            );
            process.exitCode = 1;
            return;
          }

          const vault = new VaultManager(path.resolve(opts.vault), { allowExternalPaths: true });
          const { entries: rawEntries, scannedPaths, missingPaths } = vault.collectMigrationFiles(allPaths);

          // On macOS, transparently convert binary bplist00 `.plist` files to XML1 via `plutil`
          const entries = rawEntries.map((entry, idx) => {
            if (entry.relativePath.toLowerCase().endsWith(".plist")) {
              return {
                ...entry,
                bytes: maybeConvertBinaryPlist(entry.bytes, scannedPaths[idx]),
              };
            }
            return entry;
          });

          if (entries.length === 0) {
            printError(
              missingPaths.length > 0
                ? `Missing paths: ${missingPaths.join(", ")}`
                : "Zero readable files found in provided migration paths.",
              opts.json,
              { missingPaths, scannedPaths },
            );
            process.exitCode = 1;
            return;
          }

          const bundle = migrateFromFiles(entries, {
            source,
            extractEmbeddedPrimers: Boolean(opts.extractPrimers),
          });

          const existingState = vault.loadExistingVaultState();
          const merged = mergeMigrationBundle(existingState, bundle, conflictStrategy, {
            dryRun: Boolean(opts.dryRun),
            include,
          });

          if (!opts.dryRun) {
            const folderMap = new Map<string, string>();
            for (const item of bundle.constructs) {
              if (item.folder) folderMap.set(item.construct.id, item.folder);
            }
            vault.applyMergedVaultState(merged.mergedState, folderMap);

            if (opts.keepOriginal) {
              const usedDestPaths = new Set<string>();
              for (const entry of rawEntries) {
                const safeRel = sanitizeRelativeSubpath(entry.relativePath, "original file path");
                if (!safeRel) continue;
                let dest = vault.resolvePath(path.posix.join("originals", safeRel), false);
                if (usedDestPaths.has(dest) || fs.existsSync(dest)) {
                  const parsed = path.posix.parse(safeRel);
                  let suffix = 1;
                  while (true) {
                    const nextName = `${parsed.name}-${suffix}${parsed.ext}`;
                    const candidateRel = parsed.dir
                      ? path.posix.join(parsed.dir, nextName)
                      : nextName;
                    dest = vault.resolvePath(path.posix.join("originals", candidateRel), false);
                    if (!usedDestPaths.has(dest) && !fs.existsSync(dest)) {
                      break;
                    }
                    suffix += 1;
                  }
                }
                usedDestPaths.add(dest);
                fs.mkdirSync(path.dirname(dest), { recursive: true });
                fs.writeFileSync(dest, entry.bytes);
              }
            }

            if (opts.sync) {
              await syncMigrationCompleted(vault.rootDir, bundle.source, merged.summary);
            }
          }

          const hasFatalErrors = merged.diagnostics.some((d) => d.level === "error");
          const payload = {
            ok: !hasFatalErrors,
            dryRun: Boolean(opts.dryRun),
            source: bundle.source,
            vaultPath: vault.rootDir,
            scannedPaths,
            missingPaths,
            counts: merged.summary.counts,
            renamedItems: merged.summary.renamedItems,
            diagnostics: merged.diagnostics,
          };

          if (opts.json) {
            printJson(payload);
            if (hasFatalErrors) process.exitCode = 1;
            return;
          }

          console.log(
            `${opts.dryRun ? ansi.boldYellow("Migration Preview (dry-run)") : ansi.boldGreen("Migration Complete")} · source: ${ansi.bold(bundle.source)} → ${ansi.dim(vault.rootDir)}`,
          );
          const c = merged.summary.counts;
          console.log(
            renderTable(
              [
                { header: "Category" },
                { header: "Imported", align: "right" },
                { header: "Skipped", align: "right" },
                { header: "Renamed", align: "right" },
                { header: "Overwritten", align: "right" },
              ],
              [
                [
                  "Constructs",
                  String(c.constructs.imported),
                  String(c.constructs.skipped),
                  String(c.constructs.renamed),
                  String(c.constructs.overwritten),
                ],
                [
                  "Custom Features",
                  String(c.customFeatures.imported),
                  String(c.customFeatures.skipped),
                  String(c.customFeatures.renamed),
                  String(c.customFeatures.overwritten),
                ],
                [
                  "Enzyme Sets",
                  String(c.enzymeSets.imported),
                  String(c.enzymeSets.skipped),
                  String(c.enzymeSets.renamed),
                  String(c.enzymeSets.overwritten),
                ],
                [
                  "Oligos / Primers",
                  String(c.oligos.imported),
                  String(c.oligos.skipped),
                  String(c.oligos.renamed),
                  String(c.oligos.overwritten),
                ],
                [
                  "CRISPR Guides",
                  String(c.crisprGuides.imported),
                  String(c.crisprGuides.skipped),
                  String(c.crisprGuides.renamed),
                  String(c.crisprGuides.overwritten),
                ],
                [
                  "Lab Notes",
                  String(c.labNotes.imported),
                  String(c.labNotes.skipped),
                  String(c.labNotes.renamed),
                  String(c.labNotes.overwritten),
                ],
              ],
            ),
          );
          console.log(
            `Preferences applied: ${c.preferences.applied ? ansi.green("yes") : ansi.dim("no")}`,
          );
          if (merged.diagnostics.length > 0) {
            console.log("");
            for (const d of merged.diagnostics.slice(0, 20)) {
              const tag =
                d.level === "error"
                  ? ansi.boldRed("[ERROR]")
                  : d.level === "warning"
                    ? ansi.yellow("[WARN]")
                    : ansi.dim("[INFO]");
              console.log(`  ${tag} ${d.file}: ${d.message}`);
            }
          }
          if (hasFatalErrors) process.exitCode = 1;
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err), opts.json);
          process.exitCode = 1;
        }
      },
    );
}
