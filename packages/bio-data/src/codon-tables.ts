/**
 * Authentic Kazusa / CoCoPUTs codon usage tables for 6 expression hosts:
 * - ecoli (Escherichia coli K-12)
 * - human (Homo sapiens)
 * - mouse (Mus musculus)
 * - yeast (Saccharomyces cerevisiae)
 * - cho (Cricetulus griseus)
 * - insect (Spodoptera frugiperda, Sf9)
 *
 * All 64 DNA codons (T instead of U) are populated with frequency per thousand,
 * synonymous fraction (summing to 1.0 per amino acid), and relative adaptiveness
 * w_ij (fraction / max_fraction_for_aa, max 1.0 per amino acid) for CAI calculation.
 */

export type TargetOrganism =
  | "ecoli"
  | "human"
  | "mouse"
  | "yeast"
  | "cho"
  | "insect";

export interface CodonUsageEntry {
  codon: string;
  aminoAcid: string;
  perThousand: number;
  fraction: number;
  adaptiveness: number;
}

export interface CodonTable {
  organism: TargetOrganism;
  displayName: string;
  taxonomyId: number;
  geneticCode: number;
  entries: Record<string, CodonUsageEntry>;
}

/** Standard NCBI Genetic Code 1 (and Bacterial Code 11 for sense/stop codons). */
export const GENETIC_CODE_1: Record<string, string> = {
  TTT: "F", TTC: "F", TTA: "L", TTG: "L",
  CTT: "L", CTC: "L", CTA: "L", CTG: "L",
  ATT: "I", ATC: "I", ATA: "I", ATG: "M",
  GTT: "V", GTC: "V", GTA: "V", GTG: "V",
  TCT: "S", TCC: "S", TCA: "S", TCG: "S",
  CCT: "P", CCC: "P", CCA: "P", CCG: "P",
  ACT: "T", ACC: "T", ACA: "T", ACG: "T",
  GCT: "A", GCC: "A", GCA: "A", GCG: "A",
  TAT: "Y", TAC: "Y", TAA: "*", TAG: "*",
  CAT: "H", CAC: "H", CAA: "Q", CAG: "Q",
  AAT: "N", AAC: "N", AAA: "K", AAG: "K",
  GAT: "D", GAC: "D", GAA: "E", GAG: "E",
  TGT: "C", TGC: "C", TGA: "*", TGG: "W",
  CGT: "R", CGC: "R", CGA: "R", CGG: "R",
  AGT: "S", AGC: "S", AGA: "R", AGG: "R",
  GGT: "G", GGC: "G", GGA: "G", GGG: "G",
};

/** Reverse lookup from single-letter amino acid (or "*") to all synonymous codons. */
export const AA_TO_CODONS: Record<string, string[]> = (() => {
  const map: Record<string, string[]> = {};
  for (const [codon, aa] of Object.entries(GENETIC_CODE_1)) {
    if (!map[aa]) {
      map[aa] = [];
    }
    map[aa].push(codon);
  }
  return map;
})();

function buildCodonTable(
  organism: TargetOrganism,
  displayName: string,
  taxonomyId: number,
  geneticCode: number,
  perThousandRaw: Record<string, number>,
): CodonTable {
  const entries: Record<string, CodonUsageEntry> = {};
  const grandTotal = Object.values(perThousandRaw).reduce((a, b) => a + b, 0);
  const scale = grandTotal > 0 ? 1000 / grandTotal : 1;

  for (const [aa, codons] of Object.entries(AA_TO_CODONS)) {
    const sum = codons.reduce((acc, c) => acc + (perThousandRaw[c] ?? 0), 0);
    const fractions = codons.map((c) =>
      sum > 0 ? (perThousandRaw[c] ?? 0) / sum : 1 / codons.length,
    );
    const maxFraction = Math.max(...fractions);

    codons.forEach((codon, idx) => {
      const perThousand = Math.round((perThousandRaw[codon] ?? 0) * scale * 10) / 10;
      const fraction = fractions[idx];
      const adaptiveness = maxFraction > 0 ? fraction / maxFraction : 1;
      entries[codon] = {
        codon,
        aminoAcid: aa,
        perThousand,
        fraction,
        adaptiveness,
      };
    });
  }

  return {
    organism,
    displayName,
    taxonomyId,
    geneticCode,
    entries,
  };
}

/** Escherichia coli K-12 (Kazusa / CoCoPUTs, per 1000 codons). */
const ECOLI_PER_THOUSAND: Record<string, number> = {
  TTT: 22.3, TTC: 16.6, TTA: 13.9, TTG: 13.7,
  CTT: 11.0, CTC: 11.1, CTA: 3.9,  CTG: 52.8,
  ATT: 30.4, ATC: 25.1, ATA: 4.3,  ATG: 27.9,
  GTT: 18.3, GTC: 15.3, GTA: 10.9, GTG: 26.4,
  TCT: 8.5,  TCC: 8.6,  TCA: 7.2,  TCG: 8.9,
  CCT: 7.0,  CCC: 5.5,  CCA: 8.4,  CCG: 23.3,
  ACT: 8.9,  ACC: 23.4, ACA: 7.1,  ACG: 14.4,
  GCT: 15.3, GCC: 25.6, GCA: 20.1, GCG: 33.7,
  TAT: 16.2, TAC: 12.2, TAA: 2.0,  TAG: 0.2,
  CAT: 12.9, CAC: 9.7,  CAA: 15.3, CAG: 28.9,
  AAT: 17.7, AAC: 21.7, AAA: 33.6, AAG: 10.3,
  GAT: 32.2, GAC: 19.1, GAA: 39.6, GAG: 17.8,
  TGT: 5.2,  TGC: 6.5,  TGA: 0.9,  TGG: 15.3,
  CGT: 20.9, CGC: 22.0, CGA: 3.6,  CGG: 5.4,
  AGT: 8.8,  AGC: 16.1, AGA: 2.1,  AGG: 1.2,
  GGT: 24.7, GGC: 29.6, GGA: 8.0,  GGG: 11.1,
};

/** Homo sapiens (Kazusa / CoCoPUTs, per 1000 codons). */
const HUMAN_PER_THOUSAND: Record<string, number> = {
  TTT: 17.6, TTC: 20.3, TTA: 7.7,  TTG: 12.9,
  CTT: 13.2, CTC: 19.6, CTA: 7.2,  CTG: 39.6,
  ATT: 16.0, ATC: 20.8, ATA: 7.5,  ATG: 22.0,
  GTT: 11.0, GTC: 14.5, GTA: 7.1,  GTG: 28.1,
  TCT: 15.2, TCC: 17.7, TCA: 12.2, TCG: 4.4,
  CCT: 17.5, CCC: 19.8, CCA: 16.9, CCG: 6.9,
  ACT: 13.1, ACC: 18.9, ACA: 15.1, ACG: 6.1,
  GCT: 18.4, GCC: 27.7, GCA: 15.8, GCG: 7.4,
  TAT: 12.2, TAC: 15.3, TAA: 1.0,  TAG: 0.8,
  CAT: 10.9, CAC: 15.1, CAA: 12.3, CAG: 34.2,
  AAT: 17.0, AAC: 19.1, AAA: 24.4, AAG: 31.9,
  GAT: 21.8, GAC: 25.1, GAA: 29.0, GAG: 39.6,
  TGT: 10.6, TGC: 12.6, TGA: 1.6,  TGG: 13.2,
  CGT: 4.5,  CGC: 10.4, CGA: 6.2,  CGG: 11.4,
  AGT: 12.1, AGC: 19.5, AGA: 12.2, AGG: 12.0,
  GGT: 10.8, GGC: 22.2, GGA: 16.5, GGG: 16.5,
};

/** Mus musculus (Kazusa / CoCoPUTs, per 1000 codons). */
const MOUSE_PER_THOUSAND: Record<string, number> = {
  TTT: 17.2, TTC: 21.8, TTA: 6.7,  TTG: 13.4,
  CTT: 13.4, CTC: 20.2, CTA: 8.1,  CTG: 39.5,
  ATT: 15.4, ATC: 22.5, ATA: 7.4,  ATG: 22.8,
  GTT: 10.7, GTC: 15.4, GTA: 7.4,  GTG: 28.4,
  TCT: 16.2, TCC: 18.1, TCA: 11.8, TCG: 4.2,
  CCT: 18.4, CCC: 18.2, CCA: 17.3, CCG: 6.2,
  ACT: 13.7, ACC: 19.0, ACA: 16.0, ACG: 5.6,
  GCT: 20.0, GCC: 26.0, GCA: 15.8, GCG: 6.4,
  TAT: 12.2, TAC: 16.1, TAA: 0.8,  TAG: 0.6,
  CAT: 10.6, CAC: 15.3, CAA: 12.0, CAG: 34.1,
  AAT: 15.6, AAC: 20.3, AAA: 21.9, AAG: 33.6,
  GAT: 21.0, GAC: 26.0, GAA: 27.0, GAG: 39.4,
  TGT: 11.4, TGC: 12.3, TGA: 1.5,  TGG: 12.5,
  CGT: 4.7,  CGC: 9.4,  CGA: 6.6,  CGG: 10.2,
  AGT: 12.7, AGC: 19.7, AGA: 12.1, AGG: 12.2,
  GGT: 11.4, GGC: 21.2, GGA: 16.8, GGG: 15.2,
};

/** Saccharomyces cerevisiae (Kazusa / CoCoPUTs, per 1000 codons). */
const YEAST_PER_THOUSAND: Record<string, number> = {
  TTT: 26.1, TTC: 18.4, TTA: 26.2, TTG: 27.2,
  CTT: 12.3, CTC: 5.4,  CTA: 13.4, CTG: 10.5,
  ATT: 30.1, ATC: 17.2, ATA: 17.8, ATG: 20.9,
  GTT: 22.1, GTC: 11.8, GTA: 11.8, GTG: 10.8,
  TCT: 23.5, TCC: 14.2, TCA: 18.7, TCG: 8.6,
  CCT: 13.5, CCC: 6.8,  CCA: 18.3, CCG: 5.3,
  ACT: 20.3, ACC: 12.7, ACA: 17.8, ACG: 8.0,
  GCT: 21.2, GCC: 12.6, GCA: 16.2, GCG: 6.2,
  TAT: 18.8, TAC: 14.8, TAA: 1.1,  TAG: 0.5,
  CAT: 13.6, CAC: 7.8,  CAA: 27.3, CAG: 12.1,
  AAT: 35.7, AAC: 24.8, AAA: 41.9, AAG: 30.8,
  GAT: 37.6, GAC: 20.2, GAA: 45.6, GAG: 19.2,
  TGT: 8.1,  TGC: 4.8,  TGA: 0.7,  TGG: 10.4,
  CGT: 6.4,  CGC: 2.6,  CGA: 3.0,  CGG: 1.7,
  AGT: 14.2, AGC: 9.8,  AGA: 21.3, AGG: 9.2,
  GGT: 23.9, GGC: 9.8,  GGA: 10.9, GGG: 6.0,
};

/** Cricetulus griseus / CHO (Kazusa / CoCoPUTs, per 1000 codons). */
const CHO_PER_THOUSAND: Record<string, number> = {
  TTT: 18.1, TTC: 21.0, TTA: 6.8,  TTG: 13.7,
  CTT: 13.5, CTC: 19.7, CTA: 7.7,  CTG: 39.2,
  ATT: 16.5, ATC: 22.8, ATA: 7.0,  ATG: 22.7,
  GTT: 11.0, GTC: 15.2, GTA: 7.7,  GTG: 28.4,
  TCT: 16.0, TCC: 17.7, TCA: 11.5, TCG: 4.1,
  CCT: 18.0, CCC: 18.0, CCA: 16.9, CCG: 5.9,
  ACT: 13.7, ACC: 19.6, ACA: 15.8, ACG: 5.4,
  GCT: 20.5, GCC: 26.2, GCA: 16.2, GCG: 6.1,
  TAT: 12.4, TAC: 16.4, TAA: 0.8,  TAG: 0.6,
  CAT: 10.5, CAC: 14.2, CAA: 11.7, CAG: 33.4,
  AAT: 16.5, AAC: 20.4, AAA: 23.0, AAG: 35.1,
  GAT: 22.2, GAC: 26.6, GAA: 28.0, GAG: 40.3,
  TGT: 10.0, TGC: 11.6, TGA: 1.3,  TGG: 12.6,
  CGT: 5.0,  CGC: 9.4,  CGA: 6.8,  CGG: 10.1,
  AGT: 12.4, AGC: 18.9, AGA: 11.6, AGG: 11.4,
  GGT: 11.8, GGC: 21.6, GGA: 16.8, GGG: 14.7,
};

/** Spodoptera frugiperda / Sf9 insect cells (Kazusa / CoCoPUTs, per 1000 codons). */
const INSECT_PER_THOUSAND: Record<string, number> = {
  TTT: 15.9, TTC: 24.4, TTA: 11.6, TTG: 16.9,
  CTT: 14.3, CTC: 17.6, CTA: 8.8,  CTG: 23.7,
  ATT: 22.2, ATC: 27.6, ATA: 10.7, ATG: 23.8,
  GTT: 15.7, GTC: 17.9, GTA: 13.1, GTG: 23.4,
  TCT: 12.5, TCC: 15.3, TCA: 12.1, TCG: 8.8,
  CCT: 13.4, CCC: 15.4, CCA: 15.5, CCG: 11.6,
  ACT: 15.7, ACC: 21.6, ACA: 15.3, ACG: 10.7,
  GCT: 22.5, GCC: 26.7, GCA: 16.6, GCG: 12.4,
  TAT: 13.7, TAC: 21.2, TAA: 1.5,  TAG: 0.6,
  CAT: 9.9,  CAC: 14.1, CAA: 16.9, CAG: 22.1,
  AAT: 19.6, AAC: 26.1, AAA: 26.8, AAG: 36.1,
  GAT: 27.0, GAC: 27.7, GAA: 31.4, GAG: 32.1,
  TGT: 7.7,  TGC: 10.8, TGA: 0.8,  TGG: 11.9,
  CGT: 11.4, CGC: 12.7, CGA: 7.1,  CGG: 5.1,
  AGT: 10.7, AGC: 13.8, AGA: 12.7, AGG: 9.0,
  GGT: 18.8, GGC: 21.3, GGA: 17.7, GGG: 7.3,
};

export const CODON_TABLES: Record<TargetOrganism, CodonTable> = {
  ecoli: buildCodonTable(
    "ecoli",
    "Escherichia coli (K-12)",
    83333,
    11,
    ECOLI_PER_THOUSAND,
  ),
  human: buildCodonTable(
    "human",
    "Homo sapiens",
    9606,
    1,
    HUMAN_PER_THOUSAND,
  ),
  mouse: buildCodonTable(
    "mouse",
    "Mus musculus",
    10090,
    1,
    MOUSE_PER_THOUSAND,
  ),
  yeast: buildCodonTable(
    "yeast",
    "Saccharomyces cerevisiae",
    4932,
    1,
    YEAST_PER_THOUSAND,
  ),
  cho: buildCodonTable(
    "cho",
    "Cricetulus griseus (CHO)",
    10029,
    1,
    CHO_PER_THOUSAND,
  ),
  insect: buildCodonTable(
    "insect",
    "Spodoptera frugiperda (Sf9)",
    7108,
    1,
    INSECT_PER_THOUSAND,
  ),
};

export function getCodonTable(organism: TargetOrganism): CodonTable {
  return CODON_TABLES[organism];
}
