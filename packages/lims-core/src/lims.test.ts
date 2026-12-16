import { describe, expect, it } from "vitest";
import { reverseComplement, rotateOrigin } from "@pvault/bio-core";
import { PET28A_EGFP_CONSTRUCT, PUC19_CONSTRUCT } from "@pvault/bio-core/fixtures";
import {
  BUILTIN_PROTOCOL_TEMPLATES,
  DuplicateSequenceError,
  LimsDatabase,
  SchemaValidationError,
  boothMinimalRotation,
  canonicalSequenceHash,
  createDefaultLimsDatabase,
  exportEchoWorklistCsv,
  exportHamiltonWorklistCsv,
  exportInventoryCsv,
  exportOpentronsPython,
  generateZplLabels,
} from "./index";

function bruteForceMinimalRotation(s: string): string {
  if (s.length <= 1) return s;
  let best = s;
  for (let i = 1; i < s.length; i++) {
    const rot = s.slice(i) + s.slice(0, i);
    if (rot < best) best = rot;
  }
  return best;
}

describe("Canonical circular DNA hashing (Booth's algorithm)", () => {
  it("matches brute-force minimal rotation on edge and repetitive strings", () => {
    const samples = [
      "",
      "A",
      "ba",
      "aba",
      "ababab",
      "aaabaaac",
      "CGATCGATCGAT",
      "TTTTAAAACCCCGGGG",
      "GATCGATCAA",
    ];
    for (const s of samples) {
      expect(boothMinimalRotation(s)).toBe(bruteForceMinimalRotation(s));
    }
  });

  it("produces identical canonical hash for pUC19 rotated by 500 bp and reverse-complemented", () => {
    const baseHash = canonicalSequenceHash(PUC19_CONSTRUCT.sequence, "circular", "dsDNA");
    const rotated = rotateOrigin(PUC19_CONSTRUCT, 500);
    const rotatedHash = canonicalSequenceHash(rotated.sequence, "circular", "dsDNA");
    expect(rotatedHash).toBe(baseHash);

    const revCompSeq = reverseComplement(rotated.sequence, false);
    const revCompHash = canonicalSequenceHash(revCompSeq, "circular", "dsDNA");
    expect(revCompHash).toBe(baseHash);

    // Lowercase/whitespace formatting should also match
    const messy = revCompSeq.slice(0, 100).toLowerCase() + "\n " + revCompSeq.slice(100);
    expect(canonicalSequenceHash(messy, "circular", "dsDNA")).toBe(baseHash);

    // Single-base SNP must produce a distinct hash
    const mutated =
      (PUC19_CONSTRUCT.sequence[0] === "A" ? "G" : "A") +
      PUC19_CONSTRUCT.sequence.slice(1);
    expect(canonicalSequenceHash(mutated, "circular", "dsDNA")).not.toBe(baseHash);

    // Linear topology must differ from circular
    expect(canonicalSequenceHash(PUC19_CONSTRUCT.sequence, "linear", "dsDNA")).not.toBe(
      baseHash
    );
  });
});

describe("Typed Bio-Registry, Custom Schemas, Deduplication & Lineage", () => {
  it("auto-increments registry IDs and validates custom schema fields", () => {
    const db = new LimsDatabase();

    const vectorSchema = db.createSchema({
      name: "Viral Vector",
      prefix: "VEC",
      color: "#06B6D4",
      fields: [
        {
          key: "serotype",
          label: "Serotype",
          type: "dropdown",
          required: true,
          options: ["AAV2", "AAV9", "Lentivirus-VSVG"],
        },
        { key: "titer_vg_ml", label: "Titer", type: "number", unit: "vg/mL" },
        { key: "helper_free", label: "Helper-Free", type: "boolean", defaultValue: true },
        { key: "production_date", label: "Production Date", type: "date" },
        { key: "backbone_plasmid", label: "Backbone", type: "entity_link", targetSchemaPrefix: "PLM" },
      ],
    });

    expect(vectorSchema.prefix).toBe("VEC");

    const plm = db.registerConstruct(PUC19_CONSTRUCT);
    expect(plm.registryId).toBe("PLM-0001");

    // Validation failure on invalid dropdown & missing required field
    expect(() =>
      db.registerEntity({
        schemaIdOrPrefix: "VEC",
        name: "Bad Vector",
        fields: { serotype: "AAV-Invalid" },
      })
    ).toThrow(SchemaValidationError);

    const vec1 = db.registerEntity({
      schemaIdOrPrefix: "VEC",
      name: "AAV9-CAG-GFP",
      fields: {
        serotype: "AAV9",
        titer_vg_ml: 1.4e13,
        production_date: "2026-12-10",
        backbone_plasmid: plm.registryId,
      },
    });

    expect(vec1.registryId).toBe("VEC-0001");
    expect(vec1.fields.helper_free).toBe(true);
    expect(vec1.fields.backbone_plasmid).toBe(plm.id);

    const lineage = db.getLineage(vec1.id);
    expect(lineage.parents).toHaveLength(1);
    expect(lineage.parents[0].entity.registryId).toBe("PLM-0001");

    const plmLineage = db.getLineage("PLM-0001");
    expect(plmLineage.children).toHaveLength(1);
    expect(plmLineage.children[0].entity.registryId).toBe("VEC-0001");
  });

  it("blocks registering rotated or reverse-complemented duplicate plasmids unless allowed", () => {
    const db = new LimsDatabase();
    const first = db.registerConstruct(PET28A_EGFP_CONSTRUCT);
    expect(first.registryId).toBe("PLM-0001");

    const rotated = rotateOrigin(PET28A_EGFP_CONSTRUCT, 500);
    const revCompRotated = reverseComplement(rotated.sequence, false);

    let caught: unknown;
    try {
      db.registerEntity({
        schemaIdOrPrefix: "PLM",
        name: "pET28a-eGFP-duplicate-rc",
        sequence: revCompRotated,
        topology: "circular",
        moleculeType: "dsDNA",
        fields: { resistance: "Kanamycin" },
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(DuplicateSequenceError);
    const dupErr = caught as DuplicateSequenceError;
    expect(dupErr.match.matchedEntity.registryId).toBe("PLM-0001");
    expect(dupErr.match.matchKind).toBe("reverse_complement_rotation");

    // Explicit override succeeds
    const copy = db.registerEntity({
      schemaIdOrPrefix: "PLM",
      name: "pET28a-eGFP-lot2",
      sequence: revCompRotated,
      topology: "circular",
      moleculeType: "dsDNA",
      allowDuplicateSequence: true,
      fields: { resistance: "Kanamycin" },
    });
    expect(copy.registryId).toBe("PLM-0002");
  });
});

describe("Spatial Freezer / Plate Inventory, Aliquots & Low-Stock Alerts", () => {
  it("tracks locations, 9x9/96-well placement, volume transfers, freeze-thaws, and alerts", () => {
    const db = new LimsDatabase();
    const plm = db.registerConstruct(PUC19_CONSTRUCT);

    const room = db.createLocation({ name: "Lab 204", kind: "room" });
    const freezer = db.createLocation({
      parentId: room.id,
      name: "-80 Freezer B",
      kind: "freezer",
      temperatureC: -80,
    });
    const rack = db.createLocation({
      parentId: freezer.id,
      name: "Rack 3",
      kind: "rack",
      temperatureC: -80,
    });

    expect(db.getLocationPath(rack.id)).toBe("Lab 204 / -80 Freezer B / Rack 3");

    const cryoBox = db.createBoxOrPlate({
      locationId: rack.id,
      name: "Cryo Box A",
      format: "9x9",
    });
    const plate96 = db.createBoxOrPlate({
      locationId: freezer.id,
      name: "Cherry-Pick Plate 1",
      format: "96-well",
    });

    const masterTube = db.placeContainer({
      boxId: cryoBox.id,
      well: "A1",
      entityId: plm.id,
      volumeUl: 50,
      lowStockThresholdUl: 15,
      concentrationNgUl: 320,
      barcode: "PV-MASTER-01",
    });

    // Collision guard
    expect(() =>
      db.placeContainer({
        boxId: cryoBox.id,
        well: "A1",
        entityId: plm.id,
        volumeUl: 20,
      })
    ).toThrow(/already occupied/);

    // Transfer 40 uL to 96-well plate well B3 -> leaves 10 uL (triggers low-stock alert <= 15 uL)
    const { source, destination } = db.transferVolume({
      sourceContainerId: masterTube.id,
      volumeUl: 40,
      targetBoxId: plate96.id,
      targetWell: "B3",
      actor: "Dr. Chen",
    });

    expect(source.volumeUl).toBe(10);
    expect(source.freezeThawCount).toBe(1);
    expect(destination?.well).toBe("B3");
    expect(destination?.volumeUl).toBe(40);
    expect(destination?.entityId).toBe(plm.id);

    // Checkout & checkin with additional volume use
    db.checkoutContainer(destination!.id, "Dr. Chen");
    const checkedIn = db.checkinContainer(destination!.id, {
      volumeUsedUl: 15,
      actor: "Dr. Chen",
    });
    expect(checkedIn.volumeUl).toBe(25);
    expect(checkedIn.freezeThawCount).toBe(1);
    expect(checkedIn.status).toBe("available");

    const alerts = db.getLowStockAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0].container.barcode).toBe("PV-MASTER-01");
    expect(alerts[0].locationPath).toBe("Lab 204 / -80 Freezer B / Rack 3");

    // Audit ledger captured deposit + transfer
    const sourceLedger = db.getLedger(masterTube.id);
    expect(sourceLedger.map((l) => l.action)).toEqual(["deposit", "transfer"]);
  });
});

describe("ZPL Barcode Labels & Liquid-Handler Worklist Exporters", () => {
  it("generates ZPL II labels, Echo nL CSV, Opentrons OT-2/Flex Python, and Hamilton CSV", () => {
    const db = createDefaultLimsDatabase([PUC19_CONSTRUCT, PET28A_EGFP_CONSTRUCT]);
    const containers = db.listContainers();
    const resolveCtx = (c: (typeof containers)[number]) => {
      const box = db.getBox(c.boxId);
      const entity = c.entityId ? db.getEntity(c.entityId) : undefined;
      return {
        box,
        entity,
        locationPath: box ? db.getLocationPath(box.locationId) : undefined,
      };
    };

    const zpl = generateZplLabels(containers.slice(0, 2), resolveCtx, {
      dpi: 300,
      includeQr: true,
      includeLinearBarcode: true,
    });
    expect(zpl).toContain("^XA");
    expect(zpl).toContain("^BQN,2,4^FDQA,");
    expect(zpl).toContain("PLM-0001");
    expect(zpl).toContain("^XZ");

    const csv = exportInventoryCsv(containers, resolveCtx);
    expect(csv.split("\n").length).toBe(containers.length + 1);
    expect(csv).toContain("PLM-0001");

    const tasks = [
      {
        sourcePlateName: "Source_384",
        sourceBarcode: "SRC-001",
        sourceWell: "A1",
        destinationPlateName: "Dest_96",
        destinationBarcode: "DST-001",
        destinationWell: "C4",
        volumeUl: 0.125, // 125 nL
        registryId: "PLM-0001",
        sampleName: "pUC19",
      },
      {
        sourcePlateName: "Source_384",
        sourceBarcode: "SRC-001",
        sourceWell: "A2",
        destinationPlateName: "Dest_96",
        destinationBarcode: "DST-001",
        destinationWell: "C5",
        volumeUl: 2.5,
        registryId: "PLM-0002",
        sampleName: "pET28a-eGFP",
      },
    ];

    const echoCsv = exportEchoWorklistCsv(tasks);
    expect(echoCsv).toContain("Source Plate Name,Source Plate Barcode");
    expect(echoCsv).toContain(",A1,Dest_96,DST-001,384LDV_Plus,C4,125,pUC19,PLM-0001");
    expect(echoCsv).toContain(",A2,Dest_96,DST-001,384LDV_Plus,C5,2500,pET28a-eGFP,PLM-0002");

    const ot2Py = exportOpentronsPython(tasks, { robotType: "OT-2" });
    expect(ot2Py).toContain("from opentrons import protocol_api");
    expect(ot2Py).toContain('"robotType": "OT-2"');
    expect(ot2Py).toContain('pipette.transfer(0.13, source_plate["A1"], dest_plate["C4"]');

    const flexPy = exportOpentronsPython(tasks, { robotType: "Flex" });
    expect(flexPy).toContain('"robotType": "Flex"');
    expect(flexPy).toContain("flex_1channel_50");

    const hamCsv = exportHamiltonWorklistCsv(tasks);
    expect(hamCsv).toContain("SourceRack,SourceBarcode,SourcePosition");
    expect(hamCsv).toContain("HighVolumeFilter_Water_DispenseSurface,PLM-0001,pUC19");
  });
});

describe("Structured ELN, @Mentions, Bulk Registration, Assay Linking & Snapshot Persistence", () => {
  it("parses @mentions, bulk-registers ELN table rows with box placement, links assays, and roundtrips JSON", () => {
    const db = new LimsDatabase();
    const plm1 = db.registerConstruct(PUC19_CONSTRUCT);

    const room = db.createLocation({ name: "Lab 1", kind: "room" });
    const cryoBox = db.createBoxOrPlate({
      locationId: room.id,
      name: "ELN Output Box",
      format: "9x9",
    });

    const nb = db.createNotebook({ title: "CRISPR Screen Notebook", project: "Cas9" });
    const entry = db.createElnEntry({
      notebookId: nb.id,
      title: "Gibson Cloning Batch 12",
      templateId: BUILTIN_PROTOCOL_TEMPLATES[1].id,
      blocks: [
        {
          id: "p_1",
          type: "paragraph",
          text: `Cloned inserts into @${plm1.registryId} backbone.`,
        },
        {
          id: "reg_tbl",
          type: "registration_table",
          title: "New Constructs",
          schemaPrefix: "PLM",
          columns: ["resistance", "origin", "promoter"],
          targetBoxId: cryoBox.id,
          defaultVolumeUl: 40,
          defaultConcentrationNgUl: 180,
          rows: [
            {
              id: "r1",
              name: "pCMV-mNeonGreen",
              sequence: "ATGGTGAGCAAGGGCGAGGAGGATAACATGGCCATCATCAAGGAGTTCATGCGCTTCAAG",
              topology: "circular",
              moleculeType: "dsDNA",
              fields: { resistance: "Kanamycin", origin: "ColE1 / pUC", promoter: "CMV" },
            },
            {
              id: "r2",
              name: "pCMV-mNeonGreen-dup-rotated",
              sequence: "AGGAGGATAACATGGCCATCATCAAGGAGTTCATGCGCTTCAAGATGGTGAGCAAGGGCG",
              topology: "circular",
              moleculeType: "dsDNA",
              fields: { resistance: "Kanamycin", origin: "ColE1 / pUC", promoter: "CMV" },
            },
          ],
        },
        {
          id: "asy_tbl",
          type: "assay_table",
          title: "Sanger QC",
          rows: [
            {
              id: "ar1",
              entityRef: "PLM-0002",
              assayName: "Sanger Sequencing",
              assayType: "sanger_qc",
              passed: true,
              metrics: { identity_pct: 100, q_score: 54 },
            },
          ],
        },
      ],
    });

    // Mention extracted for @PLM-0001
    expect(entry.mentionedEntityIds).toContain(plm1.id);

    // Bulk register: row 1 succeeds as PLM-0002 & placed in A1; row 2 blocked as rotated duplicate!
    const bulkResult = db.bulkRegisterFromElnTable(entry.id, "reg_tbl");
    expect(bulkResult.registered).toHaveLength(1);
    expect(bulkResult.registered[0].registryId).toBe("PLM-0002");
    expect(bulkResult.containers).toHaveLength(1);
    expect(bulkResult.containers[0].well).toBe("A1");
    expect(bulkResult.errors).toHaveLength(1);
    expect(bulkResult.errors[0].message).toContain("Duplicate sequence detected");

    // Sync assay table
    const assaySync = db.syncAssayTableFromEln(entry.id, "asy_tbl");
    expect(assaySync.recorded).toHaveLength(1);
    expect(db.listAssayResultsForEntity("PLM-0002")).toHaveLength(1);

    // Sign locks blocks
    const signed = db.signElnEntry(entry.id, "PI Reviewer");
    expect(signed.status).toBe("signed");
    expect(() => db.updateElnEntry(entry.id, { blocks: [] })).toThrow(/Signed ELN entries are locked/);

    // JSON snapshot roundtrip
    const json = db.toJSON();
    const restored = LimsDatabase.fromJSON(json);
    expect(restored.getEntity("PLM-0002")?.name).toBe("pCMV-mNeonGreen");
    expect(restored.listContainers({ boxId: cryoBox.id })).toHaveLength(1);
    expect(restored.listAssayResultsForEntity("PLM-0002")).toHaveLength(1);
  });
});
