-- Milestone 3: original photos kept with previews, configurable permissions, receipts,
-- incoming invoices, schedule, project documents. Same rules as 001: row-level security on
-- every company table, an append-only audit log, and no DELETE for the app role.

-- Photos: the uploaded file is now kept exactly as taken; a compressed preview is stored beside it.
ALTER TABLE photos ADD COLUMN preview_key text;           -- NULL for photos uploaded before milestone 3

-- Per-company adjustments to role permissions, e.g. {"field":{"grant":["project.view.archived"]}}
ALTER TABLE companies ADD COLUMN role_permissions jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Lets child tables prove, in the database, that a project belongs to the same company.
ALTER TABLE projects ADD CONSTRAINT projects_id_company_uq UNIQUE (id, company_id);

CREATE TABLE receipts (
  id              uuid PRIMARY KEY,                    -- generated on the phone: retries are idempotent
  company_id      uuid NOT NULL REFERENCES companies(id),
  project_id      uuid,                                -- NULL = general overhead
  created_by      uuid NOT NULL REFERENCES users(id),
  vendor          text NOT NULL DEFAULT '',
  receipt_date    date,
  amount_cents    bigint CHECK (amount_cents >= 0),
  tax_cents       bigint CHECK (tax_cents >= 0),
  category        text NOT NULL DEFAULT 'Materials',
  payment_method  text NOT NULL DEFAULT 'Company card',
  notes           text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'needs_review' CHECK (status IN ('needs_review','reviewed')),
  reviewed_by     uuid REFERENCES users(id),
  reviewed_at     timestamptz,
  taken_at        timestamptz,
  storage_key     text NOT NULL,                       -- original, unchanged
  preview_key     text NOT NULL,
  thumb_key       text NOT NULL,
  content_type    text NOT NULL,
  bytes           bigint NOT NULL CHECK (bytes > 0),
  sha256          char(64) NOT NULL,
  extracted       jsonb,                               -- optional paid text reading (not enabled)
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  version         integer NOT NULL DEFAULT 1,
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id)
);
CREATE INDEX receipts_company_idx ON receipts(company_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX receipts_project_idx ON receipts(company_id, project_id) WHERE deleted_at IS NULL;

CREATE TABLE invoices (
  id              uuid PRIMARY KEY,                    -- generated in the browser: a double-click or retry never duplicates
  company_id      uuid NOT NULL REFERENCES companies(id),
  project_id      uuid,
  created_by      uuid NOT NULL REFERENCES users(id),
  vendor          text NOT NULL CHECK (length(vendor) BETWEEN 1 AND 140),
  invoice_number  text NOT NULL DEFAULT '',
  invoice_date    date,
  due_date        date,
  amount_cents    bigint NOT NULL CHECK (amount_cents >= 0),
  status          text NOT NULL DEFAULT 'received' CHECK (status IN ('received','approved','paid','disputed','void')),
  paid_date       date,
  notes           text NOT NULL DEFAULT '',
  file_key        text,
  file_name       text,
  file_type       text,
  file_bytes      bigint,
  file_sha256     char(64),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  version         integer NOT NULL DEFAULT 1,
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id)
);
CREATE INDEX invoices_company_idx ON invoices(company_id, status, due_date) WHERE deleted_at IS NULL;
-- The same vendor invoice number cannot be entered twice (a common and costly mistake).
CREATE UNIQUE INDEX invoices_no_duplicates ON invoices(company_id, lower(vendor), lower(invoice_number))
  WHERE invoice_number <> '' AND deleted_at IS NULL AND status <> 'void';

CREATE TABLE schedule_items (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES companies(id),
  project_id   uuid NOT NULL,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 140),
  start_date   date NOT NULL,
  end_date     date NOT NULL,
  crew         text NOT NULL DEFAULT '',
  assignee_id  uuid REFERENCES users(id),
  status       text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','done')),
  notes        text NOT NULL DEFAULT '',
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  version      integer NOT NULL DEFAULT 1,
  CHECK (end_date >= start_date),
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id)
);
CREATE INDEX schedule_company_idx ON schedule_items(company_id, start_date, end_date) WHERE deleted_at IS NULL;

CREATE TABLE documents (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES companies(id),
  project_id    uuid NOT NULL,
  title         text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  category      text NOT NULL DEFAULT 'Other',
  file_name     text NOT NULL,
  storage_key   text NOT NULL,
  content_type  text NOT NULL,
  bytes         bigint NOT NULL CHECK (bytes > 0),
  sha256        char(64) NOT NULL,
  created_by    uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id)
);
CREATE INDEX documents_project_idx ON documents(company_id, project_id, created_at DESC) WHERE deleted_at IS NULL;

-- Version numbers for every table that is edited by more than one person.
CREATE OR REPLACE FUNCTION touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  IF TG_TABLE_NAME IN ('projects','receipts','invoices','schedule_items') THEN NEW.version := OLD.version + 1; END IF;
  RETURN NEW;
END $$;

-- Audit: soft delete and restore are named as such on every table that has deleted_at.
CREATE OR REPLACE FUNCTION audit_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b jsonb; a jsonb; act text; cid uuid; eid text;
BEGIN
  a := to_jsonb(NEW);
  IF TG_OP = 'UPDATE' THEN b := to_jsonb(OLD); END IF;
  a := a - 'token_hash'; b := b - 'token_hash';
  act := lower(TG_OP);
  IF TG_TABLE_NAME = 'projects' AND TG_OP = 'UPDATE' AND (a->>'status') IS DISTINCT FROM (b->>'status') THEN
    act := CASE WHEN a->>'status' = 'archived' THEN 'archive' WHEN b->>'status' = 'archived' THEN 'restore' ELSE 'update' END;
  ELSIF TG_OP = 'UPDATE' AND a ? 'deleted_at' AND (a->>'deleted_at') IS DISTINCT FROM (b->>'deleted_at') THEN
    act := CASE WHEN a->>'deleted_at' IS NULL THEN 'restore' ELSE 'delete' END;
  ELSIF TG_TABLE_NAME = 'receipts' AND TG_OP = 'UPDATE' AND (a->>'status') = 'reviewed' AND (b->>'status') <> 'reviewed' THEN
    act := 'review';
  ELSIF TG_TABLE_NAME = 'invoices' AND TG_OP = 'UPDATE' AND (a->>'status') IS DISTINCT FROM (b->>'status') THEN
    act := 'status';
  END IF;
  cid := coalesce((a->>'company_id')::uuid, (a->>'id')::uuid);
  eid := coalesce(a->>'id', a->>'user_id');
  INSERT INTO audit_log(company_id, actor_id, entity, entity_id, action, before, after)
  VALUES (cid, app_user_id(), TG_TABLE_NAME, eid, act, b, a);
  RETURN NEW;
END $$;

CREATE TRIGGER receipts_touch BEFORE UPDATE ON receipts FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER invoices_touch BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER schedule_touch BEFORE UPDATE ON schedule_items FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER documents_touch BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER receipts_audit AFTER INSERT OR UPDATE ON receipts FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER invoices_audit AFTER INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER schedule_audit AFTER INSERT OR UPDATE ON schedule_items FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER documents_audit AFTER INSERT OR UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION audit_row();
-- Permission changes for a company are audited too.
CREATE TRIGGER companies_audit AFTER UPDATE ON companies FOR EACH ROW EXECUTE FUNCTION audit_row();

ALTER TABLE receipts       ENABLE ROW LEVEL SECURITY; ALTER TABLE receipts       FORCE ROW LEVEL SECURITY;
ALTER TABLE invoices       ENABLE ROW LEVEL SECURITY; ALTER TABLE invoices       FORCE ROW LEVEL SECURITY;
ALTER TABLE schedule_items ENABLE ROW LEVEL SECURITY; ALTER TABLE schedule_items FORCE ROW LEVEL SECURITY;
ALTER TABLE documents      ENABLE ROW LEVEL SECURITY; ALTER TABLE documents      FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON receipts       USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant ON invoices       USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant ON schedule_items USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant ON documents      USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());

GRANT SELECT, INSERT, UPDATE ON receipts, invoices, schedule_items, documents TO jobsite_app;
