/**
 * Dated ELN Notebook Templates for pStash Split Notebook.
 *
 * Includes:
 * 1. Golden Gate Assembly
 * 2. Gibson Assembly
 * 3. Sanger & Nanopore QC
 * 4. Cas9 / Cas13 CRISPR Screen
 * 5. Daily Lab Log
 */

import type { Construct } from "@pstash/bio-core";
import { serializeReactionEmbed, type ReactionSpec } from "./eln-utils";

export type ElnTemplateId =
  | "golden_gate"
  | "gibson"
  | "sequencing_qc"
  | "crispr_screen"
  | "daily_log";

export interface ElnTemplateDefinition {
  id: ElnTemplateId;
  name: string;
  description: string;
  badge: string;
  tags: string[];
}

export interface InstantiatedElnTemplate {
  title: string;
  content: string;
  tags: string[];
}

export function getLocalIsoDateString(date: Date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export const ELN_TEMPLATES: ReadonlyArray<ElnTemplateDefinition> = [
  {
    id: "golden_gate",
    name: "Golden Gate Assembly",
    description: "Type IIS BsaI/BsmBI reaction mix, live map, diagnostic digest & oligo table",
    badge: "Type IIS",
    tags: ["golden-gate", "cloning"],
  },
  {
    id: "gibson",
    name: "Gibson Assembly",
    description: "2X HiFi seamless overlap stoichiometry calculator, map & primer verification",
    badge: "HiFi",
    tags: ["gibson", "assembly"],
  },
  {
    id: "sequencing_qc",
    name: "Sanger & Nanopore QC",
    description: "Chromatogram / ONT coverage QC report, variant triage & colony notes",
    badge: "QC",
    tags: ["verification", "qc"],
  },
  {
    id: "crispr_screen",
    name: "Cas9 / Cas13 CRISPR Screen",
    description: "gRNA duplex oligo annealing, vector cloning & editing verification log",
    badge: "CRISPR",
    tags: ["crispr", "grna"],
  },
  {
    id: "daily_log",
    name: "Daily Lab Log",
    description: "Timestamped daily bench notebook with reaction scratchpad & tasks",
    badge: "Daily",
    tags: ["daily-log"],
  },
];

export function instantiateElnTemplate(
  templateId: ElnTemplateId,
  options: {
    activeConstruct?: Construct | null;
    constructs?: Construct[];
    date?: Date;
  } = {},
): InstantiatedElnTemplate {
  const dateStr = getLocalIsoDateString(options.date);
  const active = options.activeConstruct ?? options.constructs?.[0] ?? null;
  const primaryName = active?.name ?? "pET28a-eGFP";
  const primaryLen = active?.sequence.length ?? 6052;
  const secondary =
    options.constructs?.find((c) => c.id !== active?.id) ?? null;
  const insertName = secondary?.name ?? "Insert_Fragment";
  const insertLen = secondary ? Math.min(secondary.sequence.length, 1200) : 720;

  if (templateId === "golden_gate") {
    const rxn: ReactionSpec = {
      title: `Golden Gate BsaI Reaction (${primaryName})`,
      totalVolumeUl: 20,
      masterMixLabel: "10X T4 Buffer (2 µL) + BsaI-HFv2 (1 µL) + T4 Ligase (1 µL)",
      masterMixVolumeUl: 4,
      rows: [
        {
          id: "gg-backbone",
          label: `${primaryName} (Backbone)`,
          ref: `[[@${primaryName}]]`,
          lengthBp: primaryLen,
          targetFmol: 50,
          stockConcNgUl: 100,
        },
        {
          id: "gg-insert",
          label: `${insertName} (Insert 2:1)`,
          ref: secondary ? `[[@${secondary.name}]]` : undefined,
          lengthBp: insertLen,
          targetFmol: 100,
          stockConcNgUl: 50,
        },
      ],
    };

    return {
      title: `${dateStr} — Golden Gate Assembly (${primaryName})`,
      tags: ["golden-gate", "cloning", dateStr],
      content: `# Golden Gate Assembly — ${dateStr}

## Construct & Overhang Design
- **Destination Backbone:** [[@${primaryName}]] (${primaryLen.toLocaleString()} bp)
- **Insert Part:** ${secondary ? `[[@${secondary.name}]]` : `\`${insertName}\``} (${insertLen} bp)
- **Type IIS Enzyme:** \`BsaI-HFv2\` (37°C ↔ 16°C cycling, 30 cycles)

![[map:${primaryName}]]

## Reaction Setup (2:1 Insert:Backbone Molar Ratio)
${serializeReactionEmbed(rxn)}

## Thermocycler & Transformation Protocol
- [ ] Prepare reaction on ice; verify internal BsaI sites are domesticated.
- [ ] Cycle: **30×** (37°C for 5 min → 16°C for 5 min), then **60°C for 5 min** heat inactivation.
- [ ] Transform 2 µL into 50 µL competent *E. coli* ([[@STR-0001]]); plate on selective agar.

## Expected Diagnostic Digest & Primers
![[gel:${primaryName}:BsaI,EcoRI]]

![[oligos:${primaryName}]]
`,
    };
  }

  if (templateId === "gibson") {
    const rxn: ReactionSpec = {
      title: `Gibson / HiFi Assembly (${primaryName})`,
      totalVolumeUl: 20,
      masterMixLabel: "2X NEBuilder HiFi / Gibson Master Mix",
      masterMixVolumeUl: 10,
      rows: [
        {
          id: "gib-backbone",
          label: `${primaryName} (Linearized Vector)`,
          ref: `[[@${primaryName}]]`,
          lengthBp: primaryLen,
          targetFmol: 50,
          stockConcNgUl: 80,
        },
        {
          id: "gib-insert",
          label: `${insertName} (PCR Amplicon, 2:1)`,
          ref: secondary ? `[[@${secondary.name}]]` : undefined,
          lengthBp: insertLen,
          targetFmol: 100,
          stockConcNgUl: 40,
        },
      ],
    };

    return {
      title: `${dateStr} — Gibson Assembly (${primaryName})`,
      tags: ["gibson", "assembly", dateStr],
      content: `# Gibson / HiFi Seamless Assembly — ${dateStr}

## Assembly Overview
- **Vector Backbone:** [[@${primaryName}]] (${primaryLen.toLocaleString()} bp)
- **Insert Fragment:** ${secondary ? `[[@${secondary.name}]]` : `\`${insertName}\``}
- **Homology Overlaps:** 20–25 bp (Tm ≥ 48°C)

![[map:${primaryName}]]

## Equimolar Stoichiometry Calculator
${serializeReactionEmbed(rxn)}

## Bench Workflow
- [ ] DpnI digest PCR amplicons (37°C, 30 min) and column purify.
- [ ] Incubate HiFi assembly at **50°C for 15–30 min** (60 min for ≥4 fragments).
- [ ] Transform 2 µL into chemically competent *E. coli* and pick 4–8 colonies.

## Cloning Primers & Diagnostic Gel
![[oligos:${primaryName}]]

![[gel:${primaryName}:EcoRI,HindIII]]
`,
    };
  }

  if (templateId === "sequencing_qc") {
    return {
      title: `${dateStr} — Sanger & Nanopore QC (${primaryName})`,
      tags: ["verification", "qc", dateStr],
      content: `# Sanger & Whole-Plasmid Nanopore QC — ${dateStr}

## Sample Under Review
- **Reference Construct:** [[@${primaryName}]] (${primaryLen.toLocaleString()} bp)
- **Submission ID / Lot:** \`QC-${dateStr}\`

![[verify:${primaryName}]]

## Diagnostic Digest Cross-Check
![[gel:${primaryName}:EcoRI,HindIII]]

## Sequencing Primers Used
![[oligos:${primaryName}]]

## QC Sign-Off Checklist
- [ ] Confirm **100% coding sequence identity** (0 missense/nonsense/frameshift calls).
- [ ] Check Sanger chromatograms for heterozygous double peaks or indel onset.
- [ ] Verify whole-plasmid read depth ≥ 30× across origin and selection marker.
- [ ] Archive glycerol stock & update LIMS Freezer Inventory container status.
`,
    };
  }

  if (templateId === "crispr_screen") {
    const rxn: ReactionSpec = {
      title: "gRNA Duplex Phosphorylation & Annealing",
      totalVolumeUl: 10,
      masterMixLabel: "10X T4 Ligation Buffer (1 µL) + T4 PNK (0.5 µL)",
      masterMixVolumeUl: 1.5,
      rows: [
        {
          id: "grna-top",
          label: "Top gRNA Oligo (100 µM)",
          ref: "[[@OLG-0001]]",
          lengthBp: 25,
          targetFmol: 100000,
          stockConcNgUl: 800,
          moleculeType: "ssDNA",
        },
        {
          id: "grna-bot",
          label: "Bottom gRNA Oligo (100 µM)",
          ref: "[[@OLG-0002]]",
          lengthBp: 25,
          targetFmol: 100000,
          stockConcNgUl: 800,
          moleculeType: "ssDNA",
        },
      ],
    };

    return {
      title: `${dateStr} — Cas9 / Cas13 CRISPR Screen (${primaryName})`,
      tags: ["crispr", "grna", dateStr],
      content: `# Cas9 / Cas13 CRISPR Screen — ${dateStr}

## Target Construct & Vector
- **Target / Backbone:** [[@${primaryName}]] (${primaryLen.toLocaleString()} bp)
- **Nuclease / Vector:** \`SpCas9\` / \`pX330 (BbsI)\` or \`RfxCas13d\`

![[map:${primaryName}]]

## Oligo Duplex Annealing Reaction
${serializeReactionEmbed(rxn)}

## Guide Oligo Table & Target Verification
![[oligos:${primaryName}]]

![[verify:${primaryName}]]

## Screen & Editing Checklist
- [ ] Anneal oligos: 37°C 30 min → 95°C 5 min → ramp down to 25°C at 5°C/min.
- [ ] Dilute annealed duplex 1:200 and ligate into BbsI/BsmBI-digested vector.
- [ ] Validate gRNA insertion by U6-Fwd Sanger sequencing and check editing indel efficiency.
`,
    };
  }

  // daily_log
  const rxn: ReactionSpec = {
    title: `Bench Reaction Mix (${dateStr})`,
    totalVolumeUl: 20,
    masterMixLabel: "2X Master Mix",
    masterMixVolumeUl: 10,
    rows: [
      {
        id: "daily-dna-1",
        label: primaryName,
        ref: `[[@${primaryName}]]`,
        lengthBp: primaryLen,
        targetFmol: 50,
        stockConcNgUl: 100,
      },
    ],
  };

  return {
    title: `${dateStr} — Lab Notebook`,
    tags: ["daily-log", dateStr],
    content: `# ${dateStr} — Lab Notebook

## Active Constructs
- Primary construct: [[@${primaryName}]] (${primaryLen.toLocaleString()} bp)

![[map:${primaryName}]]

## Reaction Scratchpad
${serializeReactionEmbed(rxn)}

## Daily Bench Checklist
- [ ] Record miniprep concentrations & update LIMS container volumes.
- [ ] Attach gel photo or Sanger verification results below.
`,
  };
}
