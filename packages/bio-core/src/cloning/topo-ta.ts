/**
 * TOPO & TA Cloning Engine (`topo_ta`, `zero_blunt`, `directional_topo`, `ta_ligation`).
 *
 * Simulates topoisomerase-mediated and T4-ligase TA/blunt cloning with:
 * - Automatic 3'-A overhang addition (Taq / A-tailing) for TOPO TA & T-vector ligation
 * - Automatic 5'-CACC directional tailing + GTGG vector overhang pairing for Directional TOPO
 * - Forward vs. Reverse orientation simulation
 * - Diagnostic restriction digest comparison (ranks enzymes whose gel band sizes
 *   cleanly distinguish Forward vs. Reverse insert orientation!)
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
import { simulateDigest } from "../enzymes/digest";
import { reverseComplement } from "../sequence/iupac";
import { designPcrPrimers } from "../thermodynamics/primer-design";
import { createHistoryNode, mergeHistories, pickProvenanceColor } from "./history";
import {
  buildAssembledConstruct,
  buildPrimerOrderEntry,
  remapFeaturesFromSpan,
  remapPrimersFromSpan,
} from "./utils";

export type TopoTaMode = "topo_ta" | "zero_blunt" | "directional_topo" | "ta_ligation";

export interface TopoTaOptions {
  mode: TopoTaMode;
  insert: Construct;
  insertStart?: number;
  insertEnd?: number;
  vector: Construct;
  insertionSite?: number;
  orientation?: "forward" | "reverse";
  outputName?: string;
  thermo?: ThermoParams;
}

export interface DiagnosticOrientationEnzyme {
  enzymeName: string;
  forwardBandsBp: number[];
  reverseBandsBp: number[];
  discriminationBp: number;
}

export interface TopoTaResult extends CloningResult {
  mode: TopoTaMode;
  orientation: "forward" | "reverse";
  diagnosticEnzymes: DiagnosticOrientationEnzyme[];
}

const COMMON_DIAGNOSTIC_ENZYMES = [
  "EcoRI",
  "BamHI",
  "HindIII",
  "XhoI",
  "NcoI",
  "NdeI",
  "PstI",
  "KpnI",
  "SacI",
  "SalI",
  "XbaI",
  "SpeI",
  "NotI",
  "BglII",
  "EcoRV",
  "PvuII",
  "ScaI",
  "ApaI",
];

function buildOrientedSequence(
  vecSeq: string,
  insSite: number,
  payload: string,
  mode: TopoTaMode,
  orientation: "forward" | "reverse",
): {
  assembled: string;
  insertOffset: number;
  insertLen: number;
  leftJunctionSeq: string;
  rightJunctionSeq: string;
} {
  const vecLeft = vecSeq.slice(0, insSite);
  const vecRight = vecSeq.slice(insSite);

  let oriented = orientation === "reverse" ? reverseComplement(payload, false) : payload;
  let leftJunctionSeq = "";
  let rightJunctionSeq = "";
  let leadPad = 0;

  if (mode === "topo_ta" || mode === "ta_ligation") {
    // Top strand (5'->3'): vector 3'-T overhang ligates to insert 5' end, and insert 3'-A overhang ligates to vector 5' end -> vecLeft + T + insert + A + vecRight
    leftJunctionSeq = "T";
    rightJunctionSeq = "A";
    oriented = `T${oriented}A`;
    leadPad = 1;
  } else if (mode === "directional_topo") {
    const hasCacc = oriented.startsWith("CACC");
    if (!hasCacc) {
      oriented = `CACC${oriented}`;
      leadPad = 4;
    }
    leftJunctionSeq = "CACC";
    rightJunctionSeq = "BLUNT";
  } else {
    leftJunctionSeq = "BLUNT";
    rightJunctionSeq = "BLUNT";
  }

  return {
    assembled: vecLeft + oriented + vecRight,
    insertOffset: vecLeft.length + leadPad,
    insertLen: payload.length,
    leftJunctionSeq,
    rightJunctionSeq,
  };
}

export function simulateTopoTaCloning(options: TopoTaOptions): TopoTaResult {
  const { mode, insert, vector } = options;
  const warnings: string[] = [];
  const insSeq = insert.sequence.toUpperCase();
  const vecSeq = vector.sequence.toUpperCase();

  const start = Math.max(0, options.insertStart ?? 0);
  const end = Math.min(insSeq.length, options.insertEnd ?? insSeq.length);
  const rawPayload = insSeq.slice(start, end);
  if (rawPayload.length < 6) {
    throw new Error("TOPO/TA insert sequence must be at least 6 bp.");
  }

  const orientation: "forward" | "reverse" =
    mode === "directional_topo" ? "forward" : (options.orientation ?? "forward");
  if (mode === "directional_topo" && options.orientation === "reverse") {
    warnings.push("Directional TOPO enforces 5'-CACC → forward orientation; using forward orientation.");
  }

  const mcsFeature = vector.features.find((f) => f.type === "MCS");
  const defaultSite = mcsFeature?.segments[0]
    ? Math.floor((mcsFeature.segments[0].start + mcsFeature.segments[0].end) / 2)
    : 0;
  const insSite = Math.max(0, Math.min(vecSeq.length, options.insertionSite ?? defaultSite));

  const built = buildOrientedSequence(vecSeq, insSite, rawPayload, mode, orientation);
  const afterOffset = insSite + (built.assembled.length - vecSeq.length);

  const pcrPairs = designPcrPrimers(insSeq, start, end, { thermo: options.thermo });
  const bestPair = pcrPairs[0];
  const fwdAnneal = bestPair?.forward.sequence ?? rawPayload.slice(0, Math.min(20, rawPayload.length));
  const revAnneal =
    bestPair?.reverse.sequence ??
    reverseComplement(rawPayload.slice(Math.max(0, rawPayload.length - 20)), false);
  const fwdTail = mode === "directional_topo" && !rawPayload.startsWith("CACC") ? "CACC" : "";

  const primerOrders: PrimerOrderEntry[] = [
    buildPrimerOrderEntry(
      {
        name: `${insert.name}_${mode}_F`,
        sequence: fwdTail + fwdAnneal,
        notes:
          mode === "directional_topo"
            ? "Directional TOPO forward primer with 5'-CACC overhang tail"
            : `${mode.toUpperCase()} forward PCR primer`,
      },
      options.thermo,
    ),
    buildPrimerOrderEntry(
      {
        name: `${insert.name}_${mode}_R`,
        sequence: revAnneal,
        notes: `${mode.toUpperCase()} reverse PCR primer`,
      },
      options.thermo,
    ),
  ];

  const isRev = orientation === "reverse";
  const features: Feature[] = [
    ...remapFeaturesFromSpan(vector, 0, insSite, insSite, false, false, 0, "vec1"),
    ...remapFeaturesFromSpan(
      insert,
      start,
      end,
      rawPayload.length,
      false,
      isRev,
      built.insertOffset,
      "ins",
    ),
    ...remapFeaturesFromSpan(
      vector,
      insSite,
      vecSeq.length,
      vecSeq.length - insSite,
      false,
      false,
      afterOffset,
      "vec2",
    ),
  ];

  const primers: Primer[] = [
    ...remapPrimersFromSpan(vector, 0, insSite, insSite, false, false, 0, "vec1"),
    ...remapPrimersFromSpan(
      vector,
      insSite,
      vecSeq.length,
      vecSeq.length - insSite,
      false,
      false,
      afterOffset,
      "vec2",
    ),
  ];

  const sourceSpans: HistorySourceSpan[] = [
    {
      parentId: vector.id,
      parentName: vector.name,
      parentStart: 0,
      parentEnd: insSite,
      childStart: 0,
      childEnd: insSite,
      color: pickProvenanceColor(0),
    },
    {
      parentId: insert.id,
      parentName: insert.name,
      parentStart: start,
      parentEnd: end,
      childStart: built.insertOffset,
      childEnd: built.insertOffset + rawPayload.length,
      inverted: isRev,
      color: pickProvenanceColor(1),
    },
    {
      parentId: vector.id,
      parentName: vector.name,
      parentStart: insSite,
      parentEnd: vecSeq.length,
      childStart: afterOffset,
      childEnd: built.assembled.length,
      color: pickProvenanceColor(0),
    },
  ];

  const modeLabel: Record<TopoTaMode, string> = {
    topo_ta: "TOPO TA",
    zero_blunt: "Zero Blunt TOPO",
    directional_topo: "Directional TOPO",
    ta_ligation: "TA Ligation",
  };

  const outputName =
    options.outputName ??
    `${vector.name}-${insert.name}_${orientation === "forward" ? "fwd" : "rev"}`;
  const historyNode = createHistoryNode({
    operation: "topo_cloning",
    summary: `${modeLabel[mode]} (${orientation}): ${insert.name} → ${vector.name}`,
    parentIds: [vector.id, insert.id],
    parentNames: [vector.name, insert.name],
    enzymesUsed: [mode === "ta_ligation" ? "T4 DNA Ligase" : "Vaccinia Topoisomerase I"],
    primersUsed: primerOrders.map((p) => p.name),
    sourceSpans,
  });

  const construct = buildAssembledConstruct({
    name: outputName,
    description: `${modeLabel[mode]} clone (${orientation} orientation) of ${insert.name} in ${vector.name}.`,
    sequence: built.assembled,
    topology: "circular",
    features,
    primers,
    history: mergeHistories([vector, insert], historyNode),
    tags: [mode, orientation],
  });

  const fwdBuild = buildOrientedSequence(vecSeq, insSite, rawPayload, mode, "forward");
  const revBuild = buildOrientedSequence(vecSeq, insSite, rawPayload, mode, "reverse");
  const fwdDummy: Construct = { ...construct, sequence: fwdBuild.assembled };
  const revDummy: Construct = { ...construct, sequence: revBuild.assembled };

  const diagnosticEnzymes: DiagnosticOrientationEnzyme[] = [];
  for (const enzName of COMMON_DIAGNOSTIC_ENZYMES) {
    try {
      const df = simulateDigest(fwdDummy, [enzName]);
      const dr = simulateDigest(revDummy, [enzName]);
      if (df.length < 2 || df.length > 6 || df.length !== dr.length) continue;
      const fwdBands = df.map((f) => f.length).sort((a, b) => b - a);
      const revBands = dr.map((f) => f.length).sort((a, b) => b - a);
      let maxDiff = 0;
      for (let i = 0; i < fwdBands.length; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(fwdBands[i] - revBands[i]));
      }
      if (maxDiff >= 100) {
        diagnosticEnzymes.push({
          enzymeName: enzName,
          forwardBandsBp: fwdBands,
          reverseBandsBp: revBands,
          discriminationBp: maxDiff,
        });
      }
    } catch {
      // ignore
    }
  }
  diagnosticEnzymes.sort((a, b) => b.discriminationBp - a.discriminationBp);

  const junctions: JunctionPreview[] = [
    {
      index: 0,
      leftPartName: vector.name,
      rightPartName: insert.name,
      position: insSite,
      junctionSequence: built.leftJunctionSeq,
      metricLabel: modeLabel[mode],
      warnings: [],
    },
    {
      index: 1,
      leftPartName: insert.name,
      rightPartName: vector.name,
      position: afterOffset,
      junctionSequence: built.rightJunctionSeq,
      metricLabel: modeLabel[mode],
      warnings: [],
    },
  ];

  const protocolMarkdown =
    mode === "ta_ligation"
      ? [
          `# TA Ligation Protocol — ${outputName}`,
          "",
          "1. **A-Tailing (if proofreading polymerase used):** Incubate purified PCR product with Taq + 0.2 mM dATP at 72°C for 15 min.",
          `2. **Ligation:** Mix 50 ng ${vector.name} T-vector + 3:1 molar insert + 1 µL 10× T4 buffer + 1 µL T4 DNA Ligase (10 µL total). Incubate 16°C 1 hr or 22°C 15 min.`,
          "3. **Transform:** Transform 2 µL into chemically competent *E. coli*.",
        ].join("\n")
      : [
          `# ${modeLabel[mode]} Cloning Protocol — ${outputName}`,
          "",
          `- **Fresh PCR product (${insert.name}):** 0.5–4 µL`,
          `- **Salt Solution (1.2 M NaCl / 0.06 M MgCl2):** 1 µL`,
          `- **TOPO Vector (${vector.name}):** 1 µL (water to 6 µL)`,
          "",
          "1. Mix gently and incubate **5 min at room temperature (22–23°C)**.",
          "2. Place on ice and transform 2 µL into One Shot TOP10 competent cells.",
        ].join("\n");

  return {
    construct,
    primers,
    primerOrders,
    junctions,
    warnings,
    protocolMarkdown,
    mode,
    orientation,
    diagnosticEnzymes: diagnosticEnzymes.slice(0, 6),
  };
}
