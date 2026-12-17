/**
 * @pstash/bio-core
 * Shared pure-TypeScript bioinformatics, file codec, thermodynamics, cloning,
 * sequencing verification, CRISPR, and export engine.
 */

export const BIO_CORE_VERSION = "0.1.6" as const;

export * from "./types/index";
export * from "./fixtures/starter-plasmids";
export * from "./sequence/index";
export * from "./enzymes/index";
export * from "./annotation/index";
export * from "./thermodynamics/index";
export * from "./codon/index";
export * from "./parsers/index";
export * from "./migration/index";
export * from "./cloning/index";
export * from "./alignment/index";
export * from "./crispr/index";
export * from "./export/index";
export * from "./ai/index";
export * from "./integrations/index";
export * from "./databases/index";
export * from "./rna/index";
export * from "./protein/index";
export * from "./assays/index";
export * from "./validation/self-test";

// Disambiguate `reverseComplement` (exported by both `./sequence/index` and `./parsers/utils`);
// expose the canonical IUPAC + RNA-aware implementation from `./sequence/index`.
export { reverseComplement } from "./sequence/index";
