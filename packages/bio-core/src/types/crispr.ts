/**
 * CRISPR guide RNA design, Cas enzyme models, and multi-organism codon optimization contracts.
 */

import type { Construct, CrisprGuide } from "./construct";

export type CasEnzymeType =
  | "SpCas9"
  | "SaCas9"
  | "Cas12a"
  | "SpRY"
  | "xCas9"
  | "RfxCas13d"
  | "LwaCas13a"
  | "PspCas13b";

export interface CasEnzymeSpec {
  id: CasEnzymeType;
  name: string;
  /** IUPAC PAM motif (5' -> 3'). */
  pam: string;
  /** Whether the PAM is downstream (3', e.g. SpCas9) or upstream (5', e.g. Cas12a) of the protospacer. */
  pamSide: "3_prime" | "5_prime";
  /** Standard protospacer length in nt (20 for SpCas9, 21 for SaCas9, 23 for Cas12a). */
  spacerLength: number;
  /** Cut offset relative to PAM boundary (e.g. -3 upstream of NGG for SpCas9). */
  cutOffsetFromPam: number;
  /** Default cloning vector overhang adapter pair (e.g. pX330 BbsI CACC/AAAC). */
  defaultCloningAdapters?: {
    vector: string;
    forwardPrefix: string;
    reversePrefix: string;
    prependGForU6: boolean;
  };
}

export interface CrisprOptions {
  casEnzyme?: CasEnzymeType;
  /** Optional 0-indexed half-open region to scan (defaults to full construct or specified feature). */
  targetStart?: number;
  targetEnd?: number;
  /** Optional feature name to restrict guide search to (e.g. "eGFP"). */
  targetFeatureName?: string;
  /** Minimum GC% filter (default: 20). */
  minGcPercent?: number;
  /** Maximum GC% filter (default: 80). */
  maxGcPercent?: number;
  /** Exclude guides containing Pol III TTTT termination sequences (default: true). */
  excludePolyT?: boolean;
  /** Evaluate CBE (C->T) and ABE (A->G) base-editing windows (positions 4-8). */
  includeBaseEditing?: boolean;
  /** Cloning vector preset for duplex oligo generation (default: "pX330_BbsI", or "pXR003_BbsI"/"pLentiRNAGuide_BsmBI"/"pC0043_BbsI" for Cas13). */
  cloningVector?:
    | "pX330_BbsI"
    | "lentiCRISPRv2_BsmBI"
    | "pXR003_BbsI"
    | "pLentiRNAGuide_BsmBI"
    | "pC0043_BbsI"
    | "none";
  /** Maximum ranked guides to return (default: 25). */
  maxGuides?: number;
}

export interface CrisprResult {
  constructId: string;
  casEnzyme: CasEnzymeType;
  targetStart: number;
  targetEnd: number;
  totalCandidatesScanned: number;
  guides: CrisprGuide[];
  warnings: string[];
}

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
  /** Frequency per thousand codons in host genome. */
  perThousand: number;
  /** Relative synonymous fraction (0.0 - 1.0, sums to 1.0 per amino acid). */
  fraction: number;
  /** Relative adaptiveness w_ij (fraction / max_fraction_for_aa) used for CAI. */
  adaptiveness: number;
}

export interface CodonTable {
  organism: TargetOrganism;
  displayName: string;
  taxonomyId: number;
  geneticCode: number;
  entries: Record<string, CodonUsageEntry>;
}

export interface CodonOptimizeOptions {
  organism: TargetOrganism;
  /** Restriction enzyme names whose recognition sites must be eliminated (e.g. ["BsaI", "BsmBI", "EcoRI"]). */
  avoidEnzymes?: string[];
  /** Custom forbidden DNA motifs to eliminate (e.g. ["TTTTTT", "AAAAAA"]). */
  avoidMotifs?: string[];
  /** Target local GC window bounds (default: 35% - 65% over 40 bp window). */
  minGcPercent?: number;
  maxGcPercent?: number;
  /** Maximum tolerated homopolymer run length (default: 5). */
  maxHomopolymer?: number;
  /** Optional 0-indexed CDS range on a Construct (if optimizing an embedded CDS rather than raw sequence). */
  cdsStart?: number;
  cdsEnd?: number;
  /** Optional explicit coding strand (`1` or `-1`) when optimizing a CDS on a Construct. Automatically inferred from matching CDS feature if omitted. */
  cdsStrand?: 1 | -1;
  /** Deterministic PRNG seed for reproducible weighted sampling. */
  seed?: number;
}

export interface CodonOptimizeResult {
  organism: TargetOrganism;
  originalSequence: string;
  optimizedSequence: string;
  proteinSequence: string;
  /** Guaranteed true iff translated protein matches 100% identically. */
  proteinIdentityVerified: boolean;
  /** Codon Adaptation Index (0.0 - 1.0) before and after optimization. */
  originalCai: number;
  optimizedCai: number;
  originalGcPercent: number;
  optimizedGcPercent: number;
  /** Number of synonymous codons changed. */
  codonsChanged: number;
  /** Number of forbidden restriction sites remaining (target: 0). */
  remainingForbiddenSites: Array<{
    motif: string;
    position: number;
  }>;
  /** Optional updated construct when optimizing a CDS within a Construct. */
  updatedConstruct?: Construct;
  warnings: string[];
}
