#!/usr/bin/env tsx
/**
 * Reproducible Open Feature Pack Compiler (`scripts/build-feature-packs.ts`).
 *
 * Compiles built-in + optional external open-licensed datasets (FPbase JSON,
 * pLannotate / iGEM / Addgene TSV) into a deduplicated `.cgpack` JSON artifact.
 *
 * Usage:
 *   npx tsx scripts/build-feature-packs.ts --out dist/core-extended.cgpack.json [--fpbase fpbase.json] [--tsv features.tsv]
 */

import fs from "node:fs";
import path from "node:path";
import { COMMON_FEATURES, PROTEIN_FEATURE_TEMPLATES } from "../packages/bio-data/src/index";
import {
  buildFeaturePack,
  ingestFeatureTsv,
  ingestFpbaseJson,
} from "../packages/bio-core/src/annotation/feature-pack";

function parseArgs(argv: string[]) {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--") && argv[i + 1]) {
      args[argv[i].slice(2)] = argv[i + 1];
      i++;
    }
  }
  return args;
}

const opts = parseArgs(process.argv.slice(2));
const outPath = opts.out ?? path.resolve(process.cwd(), "packages/bio-data/dist/core.pvpack.json");

const dnaFeatures = COMMON_FEATURES.map((f) => ({
  ...f,
  sourceDb: "pStash-Core",
  license: "MIT" as const,
}));
const proteinFeatures = [...PROTEIN_FEATURE_TEMPLATES];

if (opts.tsv && fs.existsSync(opts.tsv)) {
  const tsvText = fs.readFileSync(opts.tsv, "utf8");
  dnaFeatures.push(...ingestFeatureTsv(tsvText, path.basename(opts.tsv)));
}

if (opts.fpbase && fs.existsSync(opts.fpbase)) {
  const raw = JSON.parse(fs.readFileSync(opts.fpbase, "utf8"));
  if (Array.isArray(raw)) {
    proteinFeatures.push(...ingestFpbaseJson(raw));
  }
}

const pack = buildFeaturePack({
  id: "pstash-open-pack",
  name: "pStash Open Feature Pack",
  version: "1.0.0",
  description: "Open-licensed DNA + 6-frame protein plasmid feature database.",
  license: "MIT",
  dnaFeatures,
  proteinFeatures,
});

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(pack, null, 2), "utf8");
console.log(
  `Built ${outPath}: ${pack.stats.dnaCount} DNA features, ${pack.stats.proteinCount} protein templates (${pack.stats.deduplicatedCount} deduplicated).`,
);
