/**
 * Gateway Recombination Cloning Engine (BP, LR, and MultiSite Gateway 2/3/4-fragment).
 *
 * Implements exact lambda-integrase site-specific recombination across canonical
 * attB × attP → attL + attR (BP Clonase) and attL × attR → attB + attP (LR Clonase)
 * including 7-bp overlap core crossover (`TTTATAC` and MultiSite B4/B3/B5 variants),
 * ccdB counter-selection verification, reading-frame & premature-stop checking across
 * attB scars, and automatic attB-tailed PCR primer generation.
 */

import type {
  CloningResult,
  JunctionPreview,
  PrimerOrderEntry,
} from "../types/cloning";
import type {
  Construct,
  Feature,
  HistorySourceSpan,
  Primer,
} from "../types/construct";
import type { ThermoParams } from "../types/thermo";
import { reverseComplement } from "../sequence/iupac";
import { translateDna } from "../sequence/translation";
import { designPcrPrimers } from "../thermodynamics/primer-design";
import { createHistoryNode, mergeHistories, pickProvenanceColor } from "./history";
import {
  buildAssembledConstruct,
  buildPrimerOrderEntry,
  makeUniqueId,
  remapFeaturesFromSpan,
  remapPrimersFromSpan,
} from "./utils";

/** Canonical Gateway att site sequences (5' -> 3' sense strand). */
export const GATEWAY_ATT_SITES = {
  attB1: "ACAAGTTTGTACAAAAAAGCAGGCT",
  attB2: "ACCACTTTGTACAAGAAAGCTGGGT",
  attB3: "ACAACTTTGTATAATAAAGTTG",
  attB4: "ACAACTTTGTATAGAAAAGTTG",
  attB5: "ACAACTTTGTATACAAAAGTTG",

  core1: "TTTGTACAAAAAAGC",
  core2: "TTTGTACAAGAAAGC",
  core3: "TTTGTATAATAAAGT",
  core4: "TTTGTATAGAAAAGT",
  core5: "TTTGTATACAAAAGT",

  attP1:
    "AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATGAGCAATGCTTTTTTATAATGCCAACTTTGTACAAAAAAGCTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATG",
  attP2:
    "AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATGAGCAATTAATTTTTTATAATGCCAACTTTGTACAAGAAAGCTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATG",
  attL1:
    "CAAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATGAGCAATGCTTTTTTATAATGCCAACTTTGTACAAAAAAGCAGGCT",
  attL2:
    "CAAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATGAGCAATTAATTTTTTATAATGCCAACTTTGTACAAGAAAGCTGGGT",
  attR1:
    "ACAAGTTTGTACAAAAAAGCTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATG",
  attR2:
    "ACCACTTTGTACAAGAAAGCTGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATG",
} as const;

export interface GatewaySiteMatch {
  siteName: string;
  start: number;
  end: number;
  strand: 1 | -1;
  coreOffset: number;
}

export interface GatewayBpOptions {
  insert: Construct;
  insertStart?: number;
  insertEnd?: number;
  donorVector: Construct;
  outputName?: string;
  addKozak?: boolean;
  maintainFrame?: boolean;
  thermo?: ThermoParams;
}

export interface GatewayLrOptions {
  entryClones: readonly Construct[];
  destinationVector: Construct;
  outputName?: string;
  thermo?: ThermoParams;
}

export interface GatewayCloningResult extends CloningResult {
  reaction: "BP" | "LR" | "MultiSite-LR";
  ccdBRemoved: boolean;
  inFrameAcrossScars: boolean;
  scarSites: Array<{ name: string; start: number; end: number; sequence: string }>;
}

export function findGatewaySite(
  seq: string,
  fullMotif: string,
  coreMotif: string,
  siteName: string,
): GatewaySiteMatch | null {
  const upper = seq.toUpperCase();
  const fullIdx = upper.indexOf(fullMotif);
  if (fullIdx >= 0) {
    return {
      siteName,
      start: fullIdx,
      end: fullIdx + fullMotif.length,
      strand: 1,
      coreOffset: Math.max(0, fullMotif.indexOf(coreMotif)),
    };
  }
  const rcFull = reverseComplement(fullMotif, false);
  const rcIdx = upper.indexOf(rcFull);
  if (rcIdx >= 0) {
    return {
      siteName,
      start: rcIdx,
      end: rcIdx + rcFull.length,
      strand: -1,
      coreOffset: Math.max(0, rcFull.indexOf(reverseComplement(coreMotif, false))),
    };
  }
  const coreIdx = upper.indexOf(coreMotif);
  if (coreIdx >= 0) {
    return {
      siteName,
      start: coreIdx,
      end: coreIdx + coreMotif.length,
      strand: 1,
      coreOffset: 0,
    };
  }
  const rcCore = reverseComplement(coreMotif, false);
  const rcCoreIdx = upper.indexOf(rcCore);
  if (rcCoreIdx >= 0) {
    return {
      siteName,
      start: rcCoreIdx,
      end: rcCoreIdx + rcCore.length,
      strand: -1,
      coreOffset: 0,
    };
  }
  return null;
}

export function designGatewayAttBPrimers(
  insert: Construct,
  start: number,
  end: number,
  options?: { addKozak?: boolean; thermo?: ThermoParams },
): {
  forward: PrimerOrderEntry;
  reverse: PrimerOrderEntry;
  ampliconSequence: string;
  attB1Tail: string;
  attB2Tail: string;
} {
  const seq = insert.sequence.toUpperCase().slice(start, end);
  const pcrPairs = designPcrPrimers(insert.sequence.toUpperCase(), start, end, {
    thermo: options?.thermo,
  });
  const bestPair = pcrPairs[0];
  const kozak = options?.addKozak ? "GCCACC" : "";
  const attB1Tail = `GGGG${GATEWAY_ATT_SITES.attB1}${kozak}`;
  const attB2Tail = `GGGG${GATEWAY_ATT_SITES.attB2}`;

  const fwdAnneal = bestPair?.forward.sequence ?? seq.slice(0, Math.min(20, seq.length));
  const revAnneal =
    bestPair?.reverse.sequence ??
    reverseComplement(seq.slice(Math.max(0, seq.length - 20)), false);

  const forward = buildPrimerOrderEntry(
    {
      name: `${insert.name}_attB1_F`,
      sequence: attB1Tail + fwdAnneal,
      notes: `Gateway BP attB1 forward primer (${insert.name} ${start + 1}..${end})`,
    },
    options?.thermo,
  );
  const reverse = buildPrimerOrderEntry(
    {
      name: `${insert.name}_attB2_R`,
      sequence: attB2Tail + revAnneal,
      notes: `Gateway BP attB2 reverse primer (${insert.name} ${start + 1}..${end})`,
    },
    options?.thermo,
  );

  const ampliconSequence = `${attB1Tail}${seq}${reverseComplement(attB2Tail, false)}`;
  return { forward, reverse, ampliconSequence, attB1Tail, attB2Tail };
}

export function simulateGatewayBP(options: GatewayBpOptions): GatewayCloningResult {
  const { insert, donorVector } = options;
  const warnings: string[] = [];
  const primerOrders: PrimerOrderEntry[] = [];

  const insSeq = insert.sequence.toUpperCase();
  const donorSeq = donorVector.sequence.toUpperCase();

  const start = options.insertStart ?? 0;
  const end = options.insertEnd ?? insSeq.length;

  const attP1 = findGatewaySite(donorSeq, GATEWAY_ATT_SITES.attP1, GATEWAY_ATT_SITES.core1, "attP1");
  const attP2 = findGatewaySite(donorSeq, GATEWAY_ATT_SITES.attP2, GATEWAY_ATT_SITES.core2, "attP2");
  if (!attP1 || !attP2) {
    throw new Error(
      `Donor vector "${donorVector.name}" must contain canonical attP1 and attP2 recombination sites.`,
    );
  }

  const existingB1 = findGatewaySite(insSeq, GATEWAY_ATT_SITES.attB1, GATEWAY_ATT_SITES.core1, "attB1");
  const existingB2 = findGatewaySite(insSeq, GATEWAY_ATT_SITES.attB2, GATEWAY_ATT_SITES.core2, "attB2");

  let payloadSeq: string;
  let payloadStart = start;
  let payloadEnd = end;
  let kozakPrepended = false;
  if (existingB1 && existingB2 && existingB1.end < existingB2.start) {
    payloadStart = existingB1.end;
    payloadEnd = existingB2.start;
    payloadSeq = insSeq.slice(payloadStart, payloadEnd);
  } else {
    const designed = designGatewayAttBPrimers(insert, start, end, {
      addKozak: options.addKozak,
      thermo: options.thermo,
    });
    primerOrders.push(designed.forward, designed.reverse);
    kozakPrepended = Boolean(options.addKozak);
    payloadSeq = (kozakPrepended ? "GCCACC" : "") + insSeq.slice(start, end);
  }

  const leftCut = Math.min(attP1.start, attP2.start);
  const rightCut = Math.max(attP1.end, attP2.end);
  const backboneBefore = donorSeq.slice(0, leftCut);
  const backboneAfter = donorSeq.slice(rightCut);
  const excisedRegion = donorSeq.slice(leftCut, rightCut);
  const ccdBRemoved =
    excisedRegion.includes("ATGCAGTTTAAGGTTTACACCTAT") ||
    donorVector.features.some(
      (f) =>
        f.name.toLowerCase().includes("ccdb") &&
        f.segments.some((s) => s.start >= leftCut && s.end <= rightCut),
    );
  if (!ccdBRemoved) {
    warnings.push("No ccdB counter-selection cassette detected inside donor attP1..attP2 span.");
  }

  const attL1Seq = GATEWAY_ATT_SITES.attL1;
  const attL2RevSeq = reverseComplement(GATEWAY_ATT_SITES.attL2, false);

  const assembledSeq = backboneBefore + attL1Seq + payloadSeq + attL2RevSeq + backboneAfter;
  const attL1Start = backboneBefore.length;
  const payloadOffset = attL1Start + attL1Seq.length;
  const attL2Start = payloadOffset + payloadSeq.length;
  const afterOffset = attL2Start + attL2RevSeq.length;

  const features: Feature[] = [
    ...remapFeaturesFromSpan(donorVector, 0, leftCut, leftCut, false, false, 0, "donor1"),
    ...remapFeaturesFromSpan(
      donorVector,
      rightCut,
      donorSeq.length,
      donorSeq.length - rightCut,
      false,
      false,
      afterOffset,
      "donor2",
    ),
    ...remapFeaturesFromSpan(
      insert,
      payloadStart,
      payloadEnd,
      payloadEnd - payloadStart,
      false,
      false,
      payloadOffset + (kozakPrepended ? 6 : 0),
      "ins",
    ),
    {
      id: makeUniqueId("feat-attL1"),
      name: "attL1",
      type: "recombination_site",
      segments: [{ start: attL1Start, end: attL1Start + attL1Seq.length }],
      strand: 1,
      color: "#EC4899",
      notes: "Gateway BP recombination scar (attB1 × attP1)",
    },
    {
      id: makeUniqueId("feat-attL2"),
      name: "attL2",
      type: "recombination_site",
      segments: [{ start: attL2Start, end: attL2Start + attL2RevSeq.length }],
      strand: -1,
      color: "#EC4899",
      notes: "Gateway BP recombination scar (attB2 × attP2)",
    },
  ];

  const primers: Primer[] = [
    ...remapPrimersFromSpan(donorVector, 0, leftCut, leftCut, false, false, 0, "donor1"),
    ...remapPrimersFromSpan(
      donorVector,
      rightCut,
      donorSeq.length,
      donorSeq.length - rightCut,
      false,
      false,
      afterOffset,
      "donor2",
    ),
  ];

  const sourceSpans: HistorySourceSpan[] = [
    {
      parentId: donorVector.id,
      parentName: donorVector.name,
      parentStart: 0,
      parentEnd: leftCut,
      childStart: 0,
      childEnd: leftCut,
      color: pickProvenanceColor(0),
    },
    {
      parentId: insert.id,
      parentName: insert.name,
      parentStart: payloadStart,
      parentEnd: payloadEnd,
      childStart: payloadOffset,
      childEnd: attL2Start,
      color: pickProvenanceColor(1),
    },
    {
      parentId: donorVector.id,
      parentName: donorVector.name,
      parentStart: rightCut,
      parentEnd: donorSeq.length,
      childStart: afterOffset,
      childEnd: assembledSeq.length,
      color: pickProvenanceColor(0),
    },
  ];

  const outputName = options.outputName ?? `pENTR-${insert.name}`;
  const historyNode = createHistoryNode({
    operation: "gateway_recombination",
    summary: `Gateway BP Clonase: ${insert.name} + ${donorVector.name} → ${outputName}`,
    parentIds: [donorVector.id, insert.id],
    parentNames: [donorVector.name, insert.name],
    enzymesUsed: ["BP Clonase II"],
    primersUsed: primerOrders.map((p) => p.name),
    sourceSpans,
  });

  const construct = buildAssembledConstruct({
    name: outputName,
    description: `Gateway BP entry clone generated from ${insert.name} into ${donorVector.name}.`,
    sequence: assembledSeq,
    topology: "circular",
    features,
    primers,
    history: mergeHistories([donorVector, insert], historyNode),
    tags: ["gateway", "entry-clone", "BP-clonase"],
  });

  const junctions: JunctionPreview[] = [
    {
      index: 0,
      leftPartName: donorVector.name,
      rightPartName: insert.name,
      position: attL1Start,
      junctionSequence: attL1Seq.slice(-25),
      metricLabel: "attL1",
      inFrame: payloadSeq.length % 3 === 0,
      warnings: [],
    },
    {
      index: 1,
      leftPartName: insert.name,
      rightPartName: donorVector.name,
      position: attL2Start,
      junctionSequence: attL2RevSeq.slice(0, 25),
      metricLabel: "attL2",
      inFrame: payloadSeq.length % 3 === 0,
      warnings: [],
    },
  ];

  const protocolMarkdown = [
    `# Gateway BP Clonase II Protocol — ${outputName}`,
    "",
    `- **attB PCR product (${insert.name}):** 15–150 ng (50 fmol)`,
    `- **Donor vector (${donorVector.name}):** 150 ng (supercoiled)`,
    `- **TE buffer (pH 8.0):** to 8 µL`,
    `- **BP Clonase II enzyme mix:** 2 µL`,
    "",
    "1. Combine attB-flanked insert, donor vector, and TE to 8 µL.",
    "2. Add 2 µL BP Clonase II, vortex briefly, and incubate at **25°C for 1 hour**.",
    "3. Add 1 µL Proteinase K (2 µg/µL) and incubate at **37°C for 10 min**.",
    "4. Transform 1 µL into ccdB-sensitive *E. coli* (DH5α / OmniMAX) and plate on donor antibiotic.",
  ].join("\n");

  return {
    construct,
    primers,
    primerOrders,
    junctions,
    warnings,
    protocolMarkdown,
    reaction: "BP",
    ccdBRemoved,
    inFrameAcrossScars: payloadSeq.length % 3 === 0,
    scarSites: [
      { name: "attL1", start: attL1Start, end: attL1Start + attL1Seq.length, sequence: attL1Seq },
      { name: "attL2", start: attL2Start, end: attL2Start + attL2RevSeq.length, sequence: attL2RevSeq },
    ],
  };
}

export function simulateGatewayLR(options: GatewayLrOptions): GatewayCloningResult {
  const { entryClones, destinationVector } = options;
  if (entryClones.length === 0 || entryClones.length > 4) {
    throw new Error("Gateway LR requires between 1 and 4 entry clones.");
  }
  const warnings: string[] = [];
  const destSeq = destinationVector.sequence.toUpperCase();
  const isMultiSite = entryClones.length > 1;

  const attR1 = findGatewaySite(destSeq, GATEWAY_ATT_SITES.attR1, GATEWAY_ATT_SITES.core1, "attR1");
  const attR2 = findGatewaySite(destSeq, GATEWAY_ATT_SITES.attR2, GATEWAY_ATT_SITES.core2, "attR2");
  if (!attR1 || !attR2) {
    throw new Error(
      `Destination vector "${destinationVector.name}" must contain canonical attR1 and attR2 recombination sites.`,
    );
  }

  const leftCut = Math.min(attR1.start, attR2.start);
  const rightCut = Math.max(attR1.end, attR2.end);
  const backboneBefore = destSeq.slice(0, leftCut);
  const backboneAfter = destSeq.slice(rightCut);
  const excisedRegion = destSeq.slice(leftCut, rightCut);
  const ccdBRemoved =
    excisedRegion.includes("ATGCAGTTTAAGGTTTACACCTAT") ||
    destinationVector.features.some(
      (f) =>
        f.name.toLowerCase().includes("ccdb") &&
        f.segments.some((s) => s.start >= leftCut && s.end <= rightCut),
    );

  const extractedPayloads: Array<{
    clone: Construct;
    payload: string;
    start: number;
    end: number;
    reversed: boolean;
  }> = [];

  for (const clone of entryClones) {
    const seq = clone.sequence.toUpperCase();
    const l1 = findGatewaySite(seq, GATEWAY_ATT_SITES.attL1, GATEWAY_ATT_SITES.core1, "attL1");
    const l2 = findGatewaySite(seq, GATEWAY_ATT_SITES.attL2, GATEWAY_ATT_SITES.core2, "attL2");
    if (l1 && l2 && l1.end < l2.start) {
      extractedPayloads.push({
        clone,
        payload: seq.slice(l1.end, l2.start),
        start: l1.end,
        end: l2.start,
        reversed: false,
      });
    } else if (l1 && l2 && l2.end < l1.start) {
      extractedPayloads.push({
        clone,
        payload: reverseComplement(seq.slice(l2.end, l1.start), false),
        start: l2.end,
        end: l1.start,
        reversed: true,
      });
    } else {
      throw new Error(
        `Entry clone "${clone.name}" is missing canonical attL1/attL2 recombination sites.`,
      );
    }
  }

  const bridgeScars = [GATEWAY_ATT_SITES.attB4, GATEWAY_ATT_SITES.attB3, GATEWAY_ATT_SITES.attB5];
  const bridgeNames = ["attB4", "attB3", "attB5"];
  const attB1Seq = GATEWAY_ATT_SITES.attB1;
  const attB2RevSeq = reverseComplement(GATEWAY_ATT_SITES.attB2, false);

  let cursor = backboneBefore.length;
  let assembledSeq = backboneBefore;
  const features: Feature[] = [
    ...remapFeaturesFromSpan(destinationVector, 0, leftCut, leftCut, false, false, 0, "dest1"),
  ];
  const sourceSpans: HistorySourceSpan[] = [
    {
      parentId: destinationVector.id,
      parentName: destinationVector.name,
      parentStart: 0,
      parentEnd: leftCut,
      childStart: 0,
      childEnd: leftCut,
      color: pickProvenanceColor(0),
    },
  ];
  const scarSites: Array<{ name: string; start: number; end: number; sequence: string }> = [];
  const junctions: JunctionPreview[] = [];

  const attB1Start = cursor;
  assembledSeq += attB1Seq;
  scarSites.push({ name: "attB1", start: attB1Start, end: attB1Start + attB1Seq.length, sequence: attB1Seq });
  features.push({
    id: makeUniqueId("feat-attB1"),
    name: "attB1",
    type: "recombination_site",
    segments: [{ start: attB1Start, end: attB1Start + attB1Seq.length }],
    strand: 1,
    color: "#EC4899",
    notes: "Gateway LR attB1 scar (translates as TSLYKKAG in-frame)",
  });
  cursor += attB1Seq.length;

  let inFrameAcrossScars = true;
  for (let i = 0; i < extractedPayloads.length; i++) {
    const item = extractedPayloads[i];
    const pStart = cursor;
    assembledSeq += item.payload;
    cursor += item.payload.length;

    features.push(
      ...remapFeaturesFromSpan(
        item.clone,
        item.start,
        item.end,
        item.end - item.start,
        false,
        item.reversed,
        pStart,
        `ent${i + 1}`,
      ),
    );
    sourceSpans.push({
      parentId: item.clone.id,
      parentName: item.clone.name,
      parentStart: item.start,
      parentEnd: item.end,
      childStart: pStart,
      childEnd: cursor,
      ...(item.reversed ? { inverted: true } : {}),
      color: pickProvenanceColor(i + 1),
    });

    const frameSpanLen = i === 0 ? attB1Seq.length + item.payload.length : item.payload.length;
    if (frameSpanLen % 3 !== 0) {
      inFrameAcrossScars = false;
    }

    if (i === 0) {
      // Translate from index 0 of attB1 (25 bp: T S L Y K K A G + T) + payload so 2-bp-padded
      // N-terminal fusion clones (25 + 2 + 3k = 27 + 3k) are read in exact Gateway fusion frame.
      const junctionSeq = attB1Seq + item.payload.slice(0, 60);
      const junctionAa = translateDna(junctionSeq, { frame: 0 });
      const checkAa =
        item.payload.length <= 60 &&
        (attB1Seq.length + item.payload.length) % 3 === 0 &&
        junctionAa.endsWith("*")
          ? junctionAa.slice(0, -1)
          : junctionAa;
      if (checkAa.includes("*")) {
        inFrameAcrossScars = false;
        warnings.push(
          `Possible in-frame stop codon across attB1 -> ${item.clone.name} junction (${junctionAa.slice(0, 18)}). Verify N-terminal tag reading frame.`,
        );
      }
    }

    if (i < extractedPayloads.length - 1) {
      const bridgeSeq = bridgeScars[i % bridgeScars.length];
      const bridgeName = bridgeNames[i % bridgeNames.length];
      const bridgeStart = cursor;
      assembledSeq += bridgeSeq;
      scarSites.push({
        name: bridgeName,
        start: bridgeStart,
        end: bridgeStart + bridgeSeq.length,
        sequence: bridgeSeq,
      });
      features.push({
        id: makeUniqueId(`feat-${bridgeName}`),
        name: bridgeName,
        type: "recombination_site",
        segments: [{ start: bridgeStart, end: bridgeStart + bridgeSeq.length }],
        strand: 1,
        color: "#EC4899",
        notes: `MultiSite Gateway ${bridgeName} junction scar`,
      });
      junctions.push({
        index: i + 1,
        leftPartName: item.clone.name,
        rightPartName: extractedPayloads[i + 1].clone.name,
        position: bridgeStart,
        junctionSequence: bridgeSeq,
        metricLabel: bridgeName,
        inFrame: item.payload.length % 3 === 0,
        warnings: [],
      });
      cursor += bridgeSeq.length;
    }
  }

  const attB2Start = cursor;
  assembledSeq += attB2RevSeq;
  scarSites.push({
    name: "attB2",
    start: attB2Start,
    end: attB2Start + attB2RevSeq.length,
    sequence: attB2RevSeq,
  });
  features.push({
    id: makeUniqueId("feat-attB2"),
    name: "attB2",
    type: "recombination_site",
    segments: [{ start: attB2Start, end: attB2Start + attB2RevSeq.length }],
    strand: -1,
    color: "#EC4899",
    notes: "Gateway LR attB2 scar",
  });
  cursor += attB2RevSeq.length;

  const afterOffset = cursor;
  assembledSeq += backboneAfter;
  features.push(
    ...remapFeaturesFromSpan(
      destinationVector,
      rightCut,
      destSeq.length,
      destSeq.length - rightCut,
      false,
      false,
      afterOffset,
      "dest2",
    ),
  );
  sourceSpans.push({
    parentId: destinationVector.id,
    parentName: destinationVector.name,
    parentStart: rightCut,
    parentEnd: destSeq.length,
    childStart: afterOffset,
    childEnd: assembledSeq.length,
    color: pickProvenanceColor(0),
  });

  junctions.unshift({
    index: 0,
    leftPartName: destinationVector.name,
    rightPartName: entryClones[0].name,
    position: attB1Start,
    junctionSequence: attB1Seq,
    metricLabel: "attB1",
    inFrame: inFrameAcrossScars,
    warnings: [],
  });
  junctions.push({
    index: junctions.length,
    leftPartName: entryClones[entryClones.length - 1].name,
    rightPartName: destinationVector.name,
    position: attB2Start,
    junctionSequence: attB2RevSeq,
    metricLabel: "attB2",
    inFrame: inFrameAcrossScars,
    warnings: [],
  });

  const outputName =
    options.outputName ??
    `pEXP-${entryClones.map((c) => c.name.replace(/^pENTR-/, "")).join("_")}`;

  const historyNode = createHistoryNode({
    operation: "gateway_recombination",
    summary: `Gateway ${isMultiSite ? "MultiSite " : ""}LR Clonase: ${entryClones.map((c) => c.name).join(" + ")} → ${destinationVector.name}`,
    parentIds: [destinationVector.id, ...entryClones.map((c) => c.id)],
    parentNames: [destinationVector.name, ...entryClones.map((c) => c.name)],
    enzymesUsed: [isMultiSite ? "LR Clonase II Plus" : "LR Clonase II"],
    sourceSpans,
  });

  const primers: Primer[] = [
    ...remapPrimersFromSpan(destinationVector, 0, leftCut, leftCut, false, false, 0, "dest1"),
    ...remapPrimersFromSpan(
      destinationVector,
      rightCut,
      destSeq.length,
      destSeq.length - rightCut,
      false,
      false,
      afterOffset,
      "dest2",
    ),
  ];
  const construct = buildAssembledConstruct({
    name: outputName,
    description: `Gateway ${isMultiSite ? "MultiSite " : ""}LR expression clone in ${destinationVector.name}.`,
    sequence: assembledSeq,
    topology: "circular",
    features,
    primers,
    history: mergeHistories([destinationVector, ...entryClones], historyNode),
    tags: ["gateway", "expression-clone", isMultiSite ? "multisite-LR" : "LR-clonase"],
  });

  const protocolMarkdown = [
    `# Gateway ${isMultiSite ? "MultiSite " : ""}LR Clonase II Protocol — ${outputName}`,
    "",
    ...entryClones.map((c) => `- **Entry clone (${c.name}):** ${isMultiSite ? "10 fmol" : "50–150 ng"}`),
    `- **Destination vector (${destinationVector.name}):** 150 ng`,
    `- **${isMultiSite ? "LR Clonase II Plus" : "LR Clonase II"}:** 2 µL (total 10 µL in TE pH 8.0)`,
    "",
    `1. Incubate at **25°C for ${isMultiSite ? "16 hours (overnight)" : "1 hour"}**.`,
    "2. Terminate with 1 µL Proteinase K at **37°C for 10 min**.",
    "3. Transform into ccdB-sensitive *E. coli* and select on destination antibiotic.",
  ].join("\n");

  return {
    construct,
    primers,
    primerOrders: [],
    junctions,
    warnings,
    protocolMarkdown,
    reaction: isMultiSite ? "MultiSite-LR" : "LR",
    ccdBRemoved,
    inFrameAcrossScars,
    scarSites,
  };
}
