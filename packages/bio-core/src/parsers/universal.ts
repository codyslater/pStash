/**
 * Unified construct parser & serializer router across all pVault-supported formats.
 */

import type { Construct } from "../types/construct";
import { parsePvault, writePvault } from "./pvault";
import { collectionRowsToConstructs, parseCollectionTable } from "./csv-tables";
import { detectFormat } from "./detect";
import { parseEmbl, writeEmbl } from "./embl";
import { parseFasta, writeFasta } from "./fasta";
import { parseFastq } from "./fastq";
import { parseGenBankMulti, writeGenBank } from "./genbank";
import { parseGff3, writeGff3 } from "./gff3";
import {
  parseClustal,
  parseGcg,
  parseGeneious,
  parseRawSequence,
  parseSbol,
  parseVectorNti,
  parseXdna,
} from "./legacy-formats";
import { parseSnapGene, writeSnapGene } from "./snapgene";
import { createBaseConstruct, toUint8Array } from "./utils";

export type ExportFormat =
  | "pvault"
  | "dna"
  | "rna"
  | "prot"
  | "genbank"
  | "ape"
  | "fasta"
  | "embl"
  | "gff3";

export class UnsupportedProprietaryFormatError extends Error {
  readonly software: string;
  readonly extension: string;
  readonly guidance: string;

  constructor(software: string, extension: string, guidance: string) {
    super(`Unsupported proprietary format (${software} ${extension}): ${guidance}`);
    this.name = "UnsupportedProprietaryFormatError";
    this.software = software;
    this.extension = extension;
    this.guidance = guidance;
  }
}

/**
 * Parse any supported sequence format into one or more canonical `Construct` objects.
 * Auto-detects format by magic bytes first, then headers, then filename extension.
 */
export function parseMultipleConstructs(
  input: Uint8Array | ArrayBuffer | string,
  filename?: string
): Construct[] {
  const detected = detectFormat(input, filename);

  switch (detected.format) {
    case "pvault":
      return [parsePvault(input)];

    case "snapgene-dna":
    case "snapgene-rna":
    case "snapgene-prot":
    case "snapgene-ftrs":
      return [parseSnapGene(toUint8Array(input), filename)];

    case "genbank":
    case "ape":
      return parseGenBankMulti(input, filename);

    case "vector-nti":
      return [parseVectorNti(input, filename)];

    case "fasta":
      return parseFasta(input, filename);

    case "embl":
    case "uniprot":
      return [parseEmbl(input, filename)];

    case "gff3":
      return parseGff3(input, filename).constructs;

    case "xdna":
      return [parseXdna(toUint8Array(input), filename)];

    case "geneious":
      return parseGeneious(input, filename);

    case "sbol":
      return parseSbol(input, filename);

    case "gcg":
      return [parseGcg(input, filename)];

    case "clustal":
      return parseClustal(input, filename).constructs;

    case "fastq":
    case "fastq-gz":
      return parseFastq(input).map((read) =>
        createBaseConstruct({
          name: read.id,
          description: read.description,
          sequence: read.sequence,
          topology: "linear",
          moleculeType: "dsDNA",
          tags: ["fastq"],
        })
      );

    case "csv-collection": {
      const rows = parseCollectionTable(input);
      const constructs = collectionRowsToConstructs(rows);
      if (constructs.length === 0) {
        throw new Error("CSV collection contains no sequence column");
      }
      return constructs;
    }

    case "raw-text":
      return [parseRawSequence(input, filename)];

    case "ab1":
    case "scf":
    case "ztr":
      throw new Error(
        `Chromatogram trace (${detected.format}) should be parsed with parseTrace() / parseAb1() / parseScf() / parseZtr().`
      );

    case "unsupported-proprietary":
      throw new UnsupportedProprietaryFormatError(
        detected.software ?? "Proprietary Software",
        detected.extension ?? "",
        detected.guidance ??
          "Export as GenBank (.gb) or FASTA (.fasta) and drag into pVault."
      );

    default:
      throw new Error(
        `Unable to recognize sequence format${filename ? ` for "${filename}"` : ""}`
      );
  }
}

/** Parse any supported sequence format into a single canonical `Construct`. */
export function parseConstruct(
  input: Uint8Array | ArrayBuffer | string,
  filename?: string
): Construct {
  const results = parseMultipleConstructs(input, filename);
  if (results.length === 0) {
    throw new Error(`No construct parsed${filename ? ` from "${filename}"` : ""}`);
  }
  return results[0];
}

/**
 * Serialize a canonical `Construct` to any Tier 1 writable format.
 * Returns `Uint8Array` for binary formats (`dna`, `rna`, `prot`) and `string` for text formats.
 */
export function serializeConstruct(
  construct: Construct,
  format: ExportFormat
): Uint8Array | string {
  switch (format) {
    case "pvault":
      return writePvault(construct);
    case "dna":
      return writeSnapGene(construct, { format: "dna" });
    case "rna":
      return writeSnapGene(construct, { format: "rna" });
    case "prot":
      return writeSnapGene(construct, { format: "prot" });
    case "genbank":
      return writeGenBank(construct, { apeColors: false });
    case "ape":
      return writeGenBank(construct, { apeColors: true });
    case "fasta":
      return writeFasta(construct);
    case "embl":
      return writeEmbl(construct);
    case "gff3":
      return writeGff3(construct, { includeFasta: true });
    default: {
      const exhaustive: never = format;
      throw new Error(`Unsupported export format: ${String(exhaustive)}`);
    }
  }
}
