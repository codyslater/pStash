/**
 * @pstash/lims-core — Domain Types & Relational Data Contracts
 *
 * Covers:
 * - Typed Bio-Registry Schemas & Entities (PLM, OLG, STR, CLN, PRT, ABY, SMP)
 * - Entity Lineage & Relational Links
 * - Spatial Lab Inventory (Room -> Freezer -> Rack/Shelf -> Box/Plate -> Container)
 * - Inventory Ledger & Aliquot/Transfer Operations
 * - Structured ELN (Notebooks, Entries, Mentions, Registration Tables, Assay Tables, Templates)
 * - Assay Results & Lab Automation / Printer Exporters
 */

import type { MoleculeType, Topology } from "@pstash/bio-core";

// ============================================================================
// 1. Typed Bio-Registry Schemas & Entities
// ============================================================================

export type SchemaFieldType =
  | "text"
  | "number"
  | "dropdown"
  | "boolean"
  | "date"
  | "entity_link"
  | "multi_link"
  | "sequence_ref";

export type BuiltinEntityPrefix =
  | "PLM"
  | "OLG"
  | "STR"
  | "CLN"
  | "PRT"
  | "ABY"
  | "SMP";

export interface SchemaFieldDefinition {
  key: string;
  label: string;
  type: SchemaFieldType;
  required?: boolean;
  description?: string;
  /** Allowed options when `type === "dropdown"`. */
  options?: string[];
  /** Target schema prefix filter when `type === "entity_link" | "multi_link"`. */
  targetSchemaPrefix?: string;
  /** Optional unit label (e.g. "bp", "ng/uL", "°C"). */
  unit?: string;
  defaultValue?: SchemaFieldValue;
}

export type SchemaFieldValue =
  | string
  | number
  | boolean
  | string[]
  | null
  | undefined;

export interface EntitySchema {
  id: string;
  name: string;
  /** 2–6 uppercase characters used in auto-incremented IDs, e.g. PLM -> PLM-0001 */
  prefix: string;
  description?: string;
  color: string;
  icon?: string;
  fields: SchemaFieldDefinition[];
  nextSeqNumber: number;
  isBuiltin?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type EntityStatus = "draft" | "registered" | "verified" | "archived";

export interface RegistryEntity {
  /** Internal UUID / primary key. */
  id: string;
  /** Human-readable auto-incrementing registry ID (e.g. "PLM-0001"). */
  registryId: string;
  schemaId: string;
  prefix: string;
  name: string;
  aliases: string[];
  description?: string;
  status: EntityStatus;
  fields: Record<string, SchemaFieldValue>;
  /** Optional biological sequence attached to this entity. */
  sequence?: string;
  topology?: Topology;
  moleculeType?: MoleculeType;
  /** Booth's lexicographically minimal rotation canonical hash (DNA/RNA). */
  canonicalHash?: string;
  /** Optional linked Construct ID in the pStash workbench store. */
  constructId?: string;
  author: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

export type EntityLinkRelationship =
  | "derived_from"
  | "parent_vector"
  | "insert"
  | "primer_for"
  | "expressed_in"
  | "encodes"
  | "targets"
  | "sample_of"
  | "schema_field"
  | "custom";

export interface EntityLink {
  id: string;
  sourceEntityId: string;
  targetEntityId: string;
  relationship: EntityLinkRelationship;
  fieldKey?: string;
  notes?: string;
  createdAt: string;
}

export interface DuplicateSequenceMatch {
  canonicalHash: string;
  matchedEntity: RegistryEntity;
  matchKind: "exact_rotation" | "reverse_complement_rotation" | "exact_linear";
}

export interface RegisterEntityInput {
  schemaIdOrPrefix: string;
  name: string;
  aliases?: string[];
  description?: string;
  status?: EntityStatus;
  fields?: Record<string, SchemaFieldValue>;
  sequence?: string;
  topology?: Topology;
  moleculeType?: MoleculeType;
  constructId?: string;
  author?: string;
  tags?: string[];
  /** Set true to register despite a canonical sequence duplicate. */
  allowDuplicateSequence?: boolean;
  /** Optional explicit parent entity IDs for lineage links. */
  parentEntityIds?: string[];
}

// ============================================================================
// 2. Spatial Freezer / Plate Inventory & Containers
// ============================================================================

export type LocationKind = "room" | "freezer" | "rack" | "shelf";

export interface StorageLocation {
  id: string;
  parentId: string | null;
  name: string;
  kind: LocationKind;
  temperatureC?: number;
  barcode?: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

export type BoxOrPlateFormat = "9x9" | "10x10" | "96-well" | "384-well";

export interface BoxOrPlate {
  id: string;
  locationId: string;
  name: string;
  format: BoxOrPlateFormat;
  rows: number;
  cols: number;
  barcode?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export type ContainerStatus = "available" | "checked_out" | "empty" | "discarded";

export interface Container {
  id: string;
  boxId: string;
  entityId: string | null;
  /** Well label e.g. "A1", "H12", "I9". */
  well: string;
  /** 0-indexed row. */
  rowIndex: number;
  /** 0-indexed column. */
  colIndex: number;
  barcode: string;
  lotNumber?: string;
  volumeUl: number;
  initialVolumeUl: number;
  lowStockThresholdUl: number;
  concentrationNgUl?: number;
  concentrationUnit?: "ng/uL" | "uM" | "mg/mL" | "OD600" | "cells/mL";
  freezeThawCount: number;
  status: ContainerStatus;
  checkedOutBy?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export type InventoryActionType =
  | "deposit"
  | "aliquot"
  | "transfer"
  | "checkout"
  | "checkin"
  | "adjust"
  | "discard";

export interface InventoryLedgerEntry {
  id: string;
  containerId: string;
  action: InventoryActionType;
  deltaVolumeUl: number;
  volumeAfterUl: number;
  freezeThawDelta: number;
  relatedContainerId?: string;
  actor: string;
  notes?: string;
  createdAt: string;
}

export interface InventoryTransferInput {
  sourceContainerId: string;
  volumeUl: number;
  targetBoxId?: string;
  targetWell?: string;
  targetContainerId?: string;
  targetBarcode?: string;
  incrementFreezeThaw?: boolean;
  actor?: string;
  notes?: string;
}

export interface LowStockAlert {
  container: Container;
  box: BoxOrPlate;
  locationPath: string;
  entity?: RegistryEntity;
  volumeUl: number;
  thresholdUl: number;
}

// ============================================================================
// 3. Structured ELN & Assay Results
// ============================================================================

export type ElnEntryStatus = "draft" | "in_progress" | "signed" | "archived";

export interface ElnMentionRef {
  entityId: string;
  registryId: string;
  name: string;
  prefix: string;
}

export interface ElnParagraphBlock {
  id: string;
  type: "paragraph";
  /** Markdown/plain text with inline `@PLM-0001` registry mentions. */
  text: string;
  mentions?: ElnMentionRef[];
}

export interface ElnHeadingBlock {
  id: string;
  type: "heading";
  level: 1 | 2 | 3;
  text: string;
}

export interface ElnRegistrationRow {
  id: string;
  name: string;
  sequence?: string;
  topology?: Topology;
  moleculeType?: MoleculeType;
  fields: Record<string, SchemaFieldValue>;
  /** Populated after bulk registration runs. */
  registeredEntityId?: string;
  registeredRegistryId?: string;
  error?: string;
}

export interface ElnRegistrationTableBlock {
  id: string;
  type: "registration_table";
  title: string;
  schemaPrefix: string;
  columns: string[];
  rows: ElnRegistrationRow[];
  /** Optional target box for automatic container placement on bulk register. */
  targetBoxId?: string;
  defaultVolumeUl?: number;
  defaultConcentrationNgUl?: number;
}

export interface ElnAssayRow {
  id: string;
  /** Registry ID (e.g. "PLM-0001") or internal entity UUID. */
  entityRef: string;
  assayName: string;
  assayType: AssayType;
  passed: boolean | null;
  metrics: Record<string, string | number | boolean>;
  notes?: string;
  recordedResultId?: string;
}

export interface ElnAssayTableBlock {
  id: string;
  type: "assay_table";
  title: string;
  rows: ElnAssayRow[];
}

export interface ElnChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface ElnProtocolBlock {
  id: string;
  type: "protocol";
  templateId?: string;
  title: string;
  steps: ElnChecklistItem[];
}

export type ElnBlock =
  | ElnParagraphBlock
  | ElnHeadingBlock
  | ElnRegistrationTableBlock
  | ElnAssayTableBlock
  | ElnProtocolBlock;

export interface ElnProtocolTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  blocks: ElnBlock[];
}

export interface Notebook {
  id: string;
  title: string;
  project?: string;
  description?: string;
  owner: string;
  createdAt: string;
  updatedAt: string;
}

export interface ElnEntry {
  id: string;
  notebookId: string;
  title: string;
  entryDate: string;
  author: string;
  status: ElnEntryStatus;
  templateId?: string;
  blocks: ElnBlock[];
  mentionedEntityIds: string[];
  tags: string[];
  signedAt?: string;
  signedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export type AssayType =
  | "sanger_qc"
  | "qpcr"
  | "elisa"
  | "flow"
  | "western"
  | "mic"
  | "nanodrop"
  | "custom";

export interface AssayResult {
  id: string;
  entityId: string;
  elnEntryId?: string;
  assayName: string;
  assayType: AssayType;
  passed: boolean | null;
  metrics: Record<string, string | number | boolean>;
  notes?: string;
  recordedBy: string;
  recordedAt: string;
}

// ============================================================================
// 4. Lab Automation & Printer Export Types
// ============================================================================

export interface ZplLabelOptions {
  dpi?: 203 | 300;
  labelWidthDots?: number;
  labelHeightDots?: number;
  includeQr?: boolean;
  includeLinearBarcode?: boolean;
}

export interface LiquidTransferTask {
  sourcePlateName?: string;
  sourceBarcode?: string;
  sourceWell: string;
  destinationPlateName?: string;
  destinationBarcode?: string;
  destinationWell: string;
  volumeUl: number;
  sampleName?: string;
  registryId?: string;
}

export interface EchoWorklistOptions {
  /** Acoustic droplet resolution: Echo increments in 2.5 nL (converted from uL). */
  sourcePlateType?: string;
  destinationPlateType?: string;
  defaultSourcePlateName?: string;
  defaultDestinationPlateName?: string;
}

export interface OpentronsExportOptions {
  protocolName?: string;
  author?: string;
  apiLevel?: "2.16" | "2.19" | "2.20";
  robotType?: "OT-2" | "Flex";
  pipetteMount?: "left" | "right";
  pipetteName?: string;
  tiprackLoadName?: string;
  sourceLabware?: string;
  destinationLabware?: string;
  sourceSlot?: string;
  destinationSlot?: string;
  tiprackSlot?: string;
  mixAfter?: boolean;
}

export interface HamiltonWorklistOptions {
  liquidClass?: string;
  defaultSourceRack?: string;
  defaultDestinationRack?: string;
}

// ============================================================================
// 5. Relational Snapshot Serialization
// ============================================================================

export const LIMS_SNAPSHOT_VERSION = 1 as const;

export interface LimsSnapshot {
  version: typeof LIMS_SNAPSHOT_VERSION;
  exportedAt: string;
  schemas: EntitySchema[];
  entities: RegistryEntity[];
  entityLinks: EntityLink[];
  locations: StorageLocation[];
  boxes: BoxOrPlate[];
  containers: Container[];
  ledger: InventoryLedgerEntry[];
  notebooks: Notebook[];
  elnEntries: ElnEntry[];
  assayResults: AssayResult[];
}
