-- pStash LIMS Phase 3 Relational Schema
-- Compatible with SQLite 3.38+ and PostgreSQL 14+ (standard ANSI SQL types + JSON text columns)

CREATE TABLE IF NOT EXISTS entity_schemas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL UNIQUE,
  description TEXT,
  color TEXT NOT NULL DEFAULT '#6366F1',
  icon TEXT,
  fields_json TEXT NOT NULL,
  next_seq_number INTEGER NOT NULL DEFAULT 1,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS registry_entities (
  id TEXT PRIMARY KEY,
  registry_id TEXT NOT NULL UNIQUE,
  schema_id TEXT NOT NULL REFERENCES entity_schemas(id) ON DELETE RESTRICT,
  prefix TEXT NOT NULL,
  name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  description TEXT,
  status TEXT NOT NULL DEFAULT 'registered',
  fields_json TEXT NOT NULL DEFAULT '{}',
  sequence TEXT,
  topology TEXT,
  molecule_type TEXT,
  canonical_hash TEXT,
  construct_id TEXT,
  author TEXT NOT NULL DEFAULT 'Lab User',
  tags_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_registry_entities_schema ON registry_entities(schema_id);
CREATE INDEX IF NOT EXISTS idx_registry_entities_canonical_hash ON registry_entities(canonical_hash);
CREATE INDEX IF NOT EXISTS idx_registry_entities_registry_id ON registry_entities(registry_id);

CREATE TABLE IF NOT EXISTS entity_links (
  id TEXT PRIMARY KEY,
  source_entity_id TEXT NOT NULL REFERENCES registry_entities(id) ON DELETE CASCADE,
  target_entity_id TEXT NOT NULL REFERENCES registry_entities(id) ON DELETE CASCADE,
  relationship TEXT NOT NULL,
  field_key TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entity_links_source ON entity_links(source_entity_id);
CREATE INDEX IF NOT EXISTS idx_entity_links_target ON entity_links(target_entity_id);

CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES locations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL, -- 'room' | 'freezer' | 'rack' | 'shelf'
  temperature_c REAL,
  barcode TEXT UNIQUE,
  description TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_locations_parent ON locations(parent_id);

CREATE TABLE IF NOT EXISTS boxes_and_plates (
  id TEXT PRIMARY KEY,
  location_id TEXT NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  format TEXT NOT NULL, -- '9x9' | '10x10' | '96-well' | '384-well'
  rows_count INTEGER NOT NULL,
  cols_count INTEGER NOT NULL,
  barcode TEXT UNIQUE,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_boxes_location ON boxes_and_plates(location_id);

CREATE TABLE IF NOT EXISTS containers (
  id TEXT PRIMARY KEY,
  box_id TEXT NOT NULL REFERENCES boxes_and_plates(id) ON DELETE CASCADE,
  entity_id TEXT REFERENCES registry_entities(id) ON DELETE SET NULL,
  well TEXT NOT NULL,
  row_index INTEGER NOT NULL,
  col_index INTEGER NOT NULL,
  barcode TEXT NOT NULL UNIQUE,
  lot_number TEXT,
  volume_ul REAL NOT NULL DEFAULT 0,
  initial_volume_ul REAL NOT NULL DEFAULT 0,
  low_stock_threshold_ul REAL NOT NULL DEFAULT 10,
  concentration_ng_ul REAL,
  concentration_unit TEXT DEFAULT 'ng/uL',
  freeze_thaw_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'available', -- 'available' | 'checked_out' | 'empty' | 'discarded'
  checked_out_by TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(box_id, well)
);

CREATE INDEX IF NOT EXISTS idx_containers_box ON containers(box_id);
CREATE INDEX IF NOT EXISTS idx_containers_entity ON containers(entity_id);
CREATE INDEX IF NOT EXISTS idx_containers_barcode ON containers(barcode);

CREATE TABLE IF NOT EXISTS inventory_ledger (
  id TEXT PRIMARY KEY,
  container_id TEXT NOT NULL REFERENCES containers(id) ON DELETE CASCADE,
  action TEXT NOT NULL, -- 'deposit' | 'aliquot' | 'transfer' | 'checkout' | 'checkin' | 'adjust' | 'discard'
  delta_volume_ul REAL NOT NULL DEFAULT 0,
  volume_after_ul REAL NOT NULL DEFAULT 0,
  freeze_thaw_delta INTEGER NOT NULL DEFAULT 0,
  related_container_id TEXT REFERENCES containers(id) ON DELETE SET NULL,
  actor TEXT NOT NULL DEFAULT 'Lab User',
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ledger_container ON inventory_ledger(container_id);

CREATE TABLE IF NOT EXISTS notebooks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  project TEXT,
  description TEXT,
  owner TEXT NOT NULL DEFAULT 'Lab User',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS eln_entries (
  id TEXT PRIMARY KEY,
  notebook_id TEXT NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  entry_date TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT 'Lab User',
  status TEXT NOT NULL DEFAULT 'draft', -- 'draft' | 'in_progress' | 'signed' | 'archived'
  template_id TEXT,
  blocks_json TEXT NOT NULL DEFAULT '[]',
  mentioned_entity_ids_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  signed_at TEXT,
  signed_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_eln_entries_notebook ON eln_entries(notebook_id);

CREATE TABLE IF NOT EXISTS assay_results (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL REFERENCES registry_entities(id) ON DELETE CASCADE,
  eln_entry_id TEXT REFERENCES eln_entries(id) ON DELETE SET NULL,
  assay_name TEXT NOT NULL,
  assay_type TEXT NOT NULL, -- 'sanger_qc' | 'qpcr' | 'elisa' | 'flow' | 'western' | 'mic' | 'custom'
  passed INTEGER,
  metrics_json TEXT NOT NULL DEFAULT '{}',
  notes TEXT,
  recorded_by TEXT NOT NULL DEFAULT 'Lab User',
  recorded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assay_results_entity ON assay_results(entity_id);
CREATE INDEX IF NOT EXISTS idx_assay_results_eln ON assay_results(eln_entry_id);
