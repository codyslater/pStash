-- pVault Phase 4 & 5: Multi-Tenant CRDT Sync, Content-Addressed Blobs,
-- 21 CFR Part 11 Append-Only Audit Trail, and Electronic Signatures.
-- Target: PostgreSQL 16+

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- Helper context functions for Row-Level Security (RLS)
-- Callers set session context per transaction:
--   SET LOCAL app.org_id = '<uuid>';
--   SET LOCAL app.workspace_id = '<uuid>';
--   SET LOCAL app.user_id = '<uuid>';
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pvault_current_org_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.org_id', true), '')::UUID;
$$ LANGUAGE SQL STABLE;

CREATE OR REPLACE FUNCTION pvault_current_workspace_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.workspace_id', true), '')::UUID;
$$ LANGUAGE SQL STABLE;

CREATE OR REPLACE FUNCTION pvault_current_user_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::UUID;
$$ LANGUAGE SQL STABLE;

-- ---------------------------------------------------------------------------
-- Organizations & Workspaces
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  compliance_mode TEXT NOT NULL DEFAULT 'part11' CHECK (compliance_mode IN ('standard', 'part11')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, name)
);

-- ---------------------------------------------------------------------------
-- Users, Memberships (RBAC), and Scoped API Tokens
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  oidc_subject TEXT UNIQUE,
  password_hash TEXT,
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (
    role IN (
      'org_admin',
      'lab_admin',
      'scientist',
      'reviewer',
      'viewer',
      'external_collaborator'
    )
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  UNIQUE (organization_id, workspace_id, user_id)
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  scopes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- CRDT Documents & Sync Deltas
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS crdt_documents (
  id TEXT NOT NULL,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL CHECK (doc_type IN ('eln_entry', 'construct_metadata', 'construct_sequence')),
  title TEXT NOT NULL DEFAULT '',
  state_json JSONB NOT NULL DEFAULT '{}'::JSONB,
  vector_clock JSONB NOT NULL DEFAULT '{}'::JSONB,
  lock_state TEXT NOT NULL DEFAULT 'draft' CHECK (lock_state IN ('draft', 'in_review', 'witnessed', 'locked')),
  locked_at TIMESTAMPTZ,
  locked_by UUID REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, workspace_id, id)
);

CREATE TABLE IF NOT EXISTS sync_deltas (
  seq BIGSERIAL PRIMARY KEY,
  id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  actor_id UUID NOT NULL REFERENCES users(id),
  lamport_ts BIGINT NOT NULL,
  vector_clock JSONB NOT NULL,
  operations_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sync_deltas_tenant_seq
  ON sync_deltas (organization_id, workspace_id, seq);

CREATE INDEX IF NOT EXISTS idx_sync_deltas_doc
  ON sync_deltas (organization_id, workspace_id, doc_id, seq);

-- ---------------------------------------------------------------------------
-- Content-Addressed Blobs (.ab1, .fastq.gz, gel images, signed PDFs)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS blobs (
  sha256 CHAR(64) NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,
  byte_length BIGINT NOT NULL CHECK (byte_length >= 0),
  storage_backend TEXT NOT NULL CHECK (storage_backend IN ('local', 's3')),
  storage_key TEXT NOT NULL,
  original_filename TEXT,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, workspace_id, sha256)
);

-- ---------------------------------------------------------------------------
-- 21 CFR Part 11 Append-Only Cryptographic Audit Trail
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_events (
  seq BIGINT NOT NULL,
  id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  actor_id TEXT NOT NULL,
  timestamp_iso TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  reason_for_change TEXT NOT NULL CHECK (length(trim(reason_for_change)) > 0),
  prev_hash CHAR(64) NOT NULL CHECK (prev_hash ~ '^[a-f0-9]{64}$'),
  event_hash CHAR(64) NOT NULL CHECK (event_hash ~ '^[a-f0-9]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, workspace_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_audit_events_entity
  ON audit_events (organization_id, workspace_id, entity_type, entity_id, seq);

-- ---------------------------------------------------------------------------
-- Electronic Signatures & Archival Manifests
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS electronic_signatures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  doc_id TEXT NOT NULL,
  from_state TEXT NOT NULL CHECK (from_state IN ('draft', 'in_review', 'witnessed', 'locked')),
  to_state TEXT NOT NULL CHECK (to_state IN ('draft', 'in_review', 'witnessed', 'locked')),
  meaning TEXT NOT NULL CHECK (meaning IN ('Author', 'Reviewer', 'QA_Approver')),
  signer_id TEXT NOT NULL,
  signer_name TEXT NOT NULL,
  signer_email TEXT NOT NULL,
  step_up_method TEXT NOT NULL CHECK (step_up_method IN ('password', 'totp', 'webauthn', 'oidc_acr')),
  step_up_verified_at TIMESTAMPTZ NOT NULL,
  content_sha256 CHAR(64) NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  manifest_sha256 CHAR(64) NOT NULL CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
  manifest_json JSONB NOT NULL,
  tsa_token_json JSONB,
  prev_sig_hash CHAR(64) NOT NULL CHECK (prev_sig_hash ~ '^[a-f0-9]{64}$'),
  sig_hash CHAR(64) NOT NULL CHECK (sig_hash ~ '^[a-f0-9]{64}$'),
  signed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_esig_doc
  ON electronic_signatures (organization_id, workspace_id, doc_id, signed_at);

-- ---------------------------------------------------------------------------
-- Immutability & Append-Only Enforcement (21 CFR Part 11)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pvault_prevent_append_only_mutation() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION '21 CFR Part 11 violation: % is append-only; % is prohibited', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_events_immutable ON audit_events;
CREATE TRIGGER trg_audit_events_immutable
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION pvault_prevent_append_only_mutation();

DROP TRIGGER IF EXISTS trg_electronic_signatures_immutable ON electronic_signatures;
CREATE TRIGGER trg_electronic_signatures_immutable
  BEFORE UPDATE OR DELETE ON electronic_signatures
  FOR EACH ROW EXECUTE FUNCTION pvault_prevent_append_only_mutation();

DROP TRIGGER IF EXISTS trg_sync_deltas_immutable ON sync_deltas;
CREATE TRIGGER trg_sync_deltas_immutable
  BEFORE UPDATE OR DELETE ON sync_deltas
  FOR EACH ROW EXECUTE FUNCTION pvault_prevent_append_only_mutation();

CREATE OR REPLACE FUNCTION pvault_prevent_locked_doc_mutation() RETURNS TRIGGER AS $$
BEGIN
  IF OLD.lock_state = 'locked' THEN
    RAISE EXCEPTION '21 CFR Part 11 violation: document % is locked and cannot be modified', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_crdt_documents_locked ON crdt_documents;
CREATE TRIGGER trg_crdt_documents_locked
  BEFORE UPDATE OR DELETE ON crdt_documents
  FOR EACH ROW EXECUTE FUNCTION pvault_prevent_locked_doc_mutation();

REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON electronic_signatures FROM PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON sync_deltas FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Row-Level Security (RLS) Multi-Tenant Isolation Policies
-- ---------------------------------------------------------------------------
ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspaces FORCE ROW LEVEL SECURITY;

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;

ALTER TABLE api_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_tokens FORCE ROW LEVEL SECURITY;

ALTER TABLE crdt_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE crdt_documents FORCE ROW LEVEL SECURITY;

ALTER TABLE sync_deltas ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_deltas FORCE ROW LEVEL SECURITY;

ALTER TABLE blobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE blobs FORCE ROW LEVEL SECURITY;

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

ALTER TABLE electronic_signatures ENABLE ROW LEVEL SECURITY;
ALTER TABLE electronic_signatures FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pvault_workspaces_tenant ON workspaces;
CREATE POLICY pvault_workspaces_tenant ON workspaces
  USING (organization_id = pvault_current_org_id())
  WITH CHECK (organization_id = pvault_current_org_id());

DROP POLICY IF EXISTS pvault_memberships_tenant ON memberships;
CREATE POLICY pvault_memberships_tenant ON memberships
  USING (organization_id = pvault_current_org_id())
  WITH CHECK (organization_id = pvault_current_org_id());

DROP POLICY IF EXISTS pvault_api_tokens_tenant ON api_tokens;
CREATE POLICY pvault_api_tokens_tenant ON api_tokens
  USING (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  )
  WITH CHECK (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  );

DROP POLICY IF EXISTS pvault_crdt_documents_tenant ON crdt_documents;
CREATE POLICY pvault_crdt_documents_tenant ON crdt_documents
  USING (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  )
  WITH CHECK (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  );

DROP POLICY IF EXISTS pvault_sync_deltas_tenant ON sync_deltas;
CREATE POLICY pvault_sync_deltas_tenant ON sync_deltas
  USING (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  )
  WITH CHECK (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  );

DROP POLICY IF EXISTS pvault_blobs_tenant ON blobs;
CREATE POLICY pvault_blobs_tenant ON blobs
  USING (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  )
  WITH CHECK (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  );

DROP POLICY IF EXISTS pvault_audit_events_tenant ON audit_events;
CREATE POLICY pvault_audit_events_tenant ON audit_events
  USING (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  )
  WITH CHECK (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  );

DROP POLICY IF EXISTS pvault_electronic_signatures_tenant ON electronic_signatures;
CREATE POLICY pvault_electronic_signatures_tenant ON electronic_signatures
  USING (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  )
  WITH CHECK (
    organization_id = pvault_current_org_id()
    AND (pvault_current_workspace_id() IS NULL OR workspace_id = pvault_current_workspace_id())
  );
