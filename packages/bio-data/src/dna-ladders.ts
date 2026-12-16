/**
 * Commercial DNA molecular weight ladders for virtual agarose gel electrophoresis.
 * Band sizes and bright reference band weights match published vendor specifications.
 */

export interface LadderBand {
  sizeBp: number;
  weight: number;
  label?: string;
}

export interface DnaLadder {
  id: string;
  name: string;
  vendor: string;
  catalogNumber?: string;
  bands: LadderBand[];
}

export const DEFAULT_LADDER_ID = "neb_1kb_plus" as const;

export const DNA_LADDERS: Record<string, DnaLadder> = {
  neb_1kb_plus: {
    id: "neb_1kb_plus",
    name: "NEB 1 kb Plus DNA Ladder",
    vendor: "New England Biolabs",
    catalogNumber: "N0550",
    bands: [
      { sizeBp: 10000, weight: 1.0, label: "10.0 kb" },
      { sizeBp: 8000, weight: 1.0, label: "8.0 kb" },
      { sizeBp: 6000, weight: 1.0, label: "6.0 kb" },
      { sizeBp: 5000, weight: 1.0, label: "5.0 kb" },
      { sizeBp: 4000, weight: 1.0, label: "4.0 kb" },
      { sizeBp: 3000, weight: 2.8, label: "3.0 kb" },
      { sizeBp: 2000, weight: 1.0, label: "2.0 kb" },
      { sizeBp: 1500, weight: 1.0, label: "1.5 kb" },
      { sizeBp: 1200, weight: 1.0, label: "1.2 kb" },
      { sizeBp: 1000, weight: 2.5, label: "1.0 kb" },
      { sizeBp: 900, weight: 1.0 },
      { sizeBp: 800, weight: 1.0 },
      { sizeBp: 700, weight: 1.0 },
      { sizeBp: 600, weight: 1.0 },
      { sizeBp: 500, weight: 2.5, label: "500 bp" },
      { sizeBp: 400, weight: 1.0 },
      { sizeBp: 300, weight: 1.0 },
      { sizeBp: 200, weight: 1.0, label: "200 bp" },
      { sizeBp: 100, weight: 1.0, label: "100 bp" },
    ],
  },
  neb_1kb: {
    id: "neb_1kb",
    name: "NEB 1 kb DNA Ladder",
    vendor: "New England Biolabs",
    catalogNumber: "N3232",
    bands: [
      { sizeBp: 10000, weight: 1.0, label: "10.0 kb" },
      { sizeBp: 8000, weight: 1.0, label: "8.0 kb" },
      { sizeBp: 6000, weight: 1.0, label: "6.0 kb" },
      { sizeBp: 5000, weight: 1.0, label: "5.0 kb" },
      { sizeBp: 4000, weight: 1.0, label: "4.0 kb" },
      { sizeBp: 3000, weight: 3.0, label: "3.0 kb" },
      { sizeBp: 2000, weight: 1.0, label: "2.0 kb" },
      { sizeBp: 1500, weight: 1.0, label: "1.5 kb" },
      { sizeBp: 1000, weight: 1.2, label: "1.0 kb" },
      { sizeBp: 500, weight: 1.0, label: "500 bp" },
    ],
  },
  neb_100bp: {
    id: "neb_100bp",
    name: "NEB 100 bp DNA Ladder",
    vendor: "New England Biolabs",
    catalogNumber: "N3231",
    bands: [
      { sizeBp: 1517, weight: 1.0, label: "1,517 bp" },
      { sizeBp: 1200, weight: 1.0, label: "1,200 bp" },
      { sizeBp: 1000, weight: 2.5, label: "1,000 bp" },
      { sizeBp: 900, weight: 1.0 },
      { sizeBp: 800, weight: 1.0 },
      { sizeBp: 700, weight: 1.0 },
      { sizeBp: 600, weight: 1.0 },
      { sizeBp: 500, weight: 3.0, label: "500 bp" },
      { sizeBp: 400, weight: 1.0 },
      { sizeBp: 300, weight: 1.0 },
      { sizeBp: 200, weight: 1.0, label: "200 bp" },
      { sizeBp: 100, weight: 1.0, label: "100 bp" },
    ],
  },
  thermo_generuler_1kb_plus: {
    id: "thermo_generuler_1kb_plus",
    name: "Thermo Scientific GeneRuler 1 kb Plus",
    vendor: "Thermo Fisher Scientific",
    catalogNumber: "SM1331",
    bands: [
      { sizeBp: 20000, weight: 1.0, label: "20 kb" },
      { sizeBp: 10000, weight: 1.0, label: "10 kb" },
      { sizeBp: 7000, weight: 1.0, label: "7.0 kb" },
      { sizeBp: 5000, weight: 2.8, label: "5.0 kb" },
      { sizeBp: 4000, weight: 1.0, label: "4.0 kb" },
      { sizeBp: 3000, weight: 1.0, label: "3.0 kb" },
      { sizeBp: 2000, weight: 1.0, label: "2.0 kb" },
      { sizeBp: 1500, weight: 2.8, label: "1.5 kb" },
      { sizeBp: 1000, weight: 1.0, label: "1.0 kb" },
      { sizeBp: 700, weight: 1.0 },
      { sizeBp: 500, weight: 2.5, label: "500 bp" },
      { sizeBp: 400, weight: 1.0 },
      { sizeBp: 300, weight: 1.0 },
      { sizeBp: 200, weight: 1.0 },
      { sizeBp: 75, weight: 1.0, label: "75 bp" },
    ],
  },
  lambda_hindiii: {
    id: "lambda_hindiii",
    name: "Lambda DNA-HindIII Digest",
    vendor: "New England Biolabs",
    catalogNumber: "N3012",
    bands: [
      { sizeBp: 23130, weight: 1.5, label: "23.1 kb" },
      { sizeBp: 9416, weight: 1.2, label: "9.4 kb" },
      { sizeBp: 6557, weight: 1.1, label: "6.6 kb" },
      { sizeBp: 4361, weight: 1.0, label: "4.4 kb" },
      { sizeBp: 2322, weight: 1.0, label: "2.3 kb" },
      { sizeBp: 2027, weight: 1.0, label: "2.0 kb" },
      { sizeBp: 564, weight: 0.8, label: "564 bp" },
      { sizeBp: 125, weight: 0.6, label: "125 bp" },
    ],
  },
};

export const DNA_LADDER_LIST: DnaLadder[] = Object.values(DNA_LADDERS);

export function getDnaLadder(id: string): DnaLadder | undefined {
  return DNA_LADDERS[id];
}
