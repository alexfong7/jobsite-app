-- Milestone 4: plans and storage allowances (configurable data, no billing), storage alerts,
-- per-person permission adjustments, and the inspection tracker with reusable templates.
-- Same rules as before: row-level security on every company table, append-only audit log,
-- no DELETE for the app role.

-- ── Plans and add-ons ────────────────────────────────────────────────────────────────────
-- A catalogue, not company data. Prices, user limits and allowances are rows, so they change
-- with an UPDATE, not a code change. Storage is in bytes (1 GB = 1,000,000,000 bytes).
CREATE TABLE plans (
  id             text PRIMARY KEY,
  name           text NOT NULL,
  price_cents    integer NOT NULL CHECK (price_cents >= 0),     -- per month
  max_users      integer NOT NULL CHECK (max_users >= 1),
  storage_bytes  bigint NOT NULL CHECK (storage_bytes > 0),
  active         boolean NOT NULL DEFAULT true,                 -- inactive plans are kept for existing companies
  sort           integer NOT NULL DEFAULT 0
);
CREATE TABLE storage_addons (
  id             text PRIMARY KEY,
  storage_bytes  bigint NOT NULL CHECK (storage_bytes > 0),
  price_cents    integer NOT NULL CHECK (price_cents >= 0),
  active         boolean NOT NULL DEFAULT true,
  sort           integer NOT NULL DEFAULT 0
);
-- Optional paid features. Core features are never listed here: they are in every plan.
CREATE TABLE feature_addons (
  id           text PRIMARY KEY,
  name         text NOT NULL,
  description  text NOT NULL,
  price_note   text NOT NULL DEFAULT 'Price to be decided',
  available    boolean NOT NULL DEFAULT false,                  -- false = shown as "coming later"
  sort         integer NOT NULL DEFAULT 0
);

INSERT INTO plans(id, name, price_cents, max_users, storage_bytes, sort) VALUES
  ('solo', 'Solo', 3500, 1, 50000000000, 1),
  ('team', 'Team', 6000, 5, 100000000000, 2);
INSERT INTO storage_addons(id, storage_bytes, price_cents, sort) VALUES
  ('extra_50',  50000000000,  300, 1),
  ('extra_100', 100000000000, 500, 2),
  ('extra_250', 250000000000, 1000, 3);
INSERT INTO feature_addons(id, name, description, sort) VALUES
  ('ai_receipts', 'Receipt reading', 'Reads vendor, date and total from receipt photos so nobody types them.', 1),
  ('premium_templates', 'Premium document templates', 'Ready-made forms and checklists beyond the free starting set.', 2);

-- Which plan a company is on. Billing is not connected: changing these is simulated in local
-- development and recorded in the audit log.
ALTER TABLE companies ADD COLUMN plan_id text NOT NULL DEFAULT 'team' REFERENCES plans(id);
ALTER TABLE companies ADD COLUMN storage_addons jsonb NOT NULL DEFAULT '{}'::jsonb;   -- {"extra_50": 2}
ALTER TABLE companies ADD COLUMN feature_addons text[] NOT NULL DEFAULT '{}';
-- Highest storage alert already sent (0, 80, 95 or 100). Lowered again when usage drops,
-- so crossing a line a second time alerts again.
ALTER TABLE companies ADD COLUMN storage_alert_level integer NOT NULL DEFAULT 0;

GRANT SELECT ON plans, storage_addons, feature_addons TO jobsite_app;

-- ── Per-person permission adjustments ───────────────────────────────────────────────────
-- {"grant":["invoice.view"],"revoke":["doc.view"]}, applied after the role's company settings.
ALTER TABLE memberships ADD COLUMN permissions jsonb NOT NULL DEFAULT '{}'::jsonb;

-- ── In-app notifications ────────────────────────────────────────────────────────────────
CREATE TABLE notifications (
  id            uuid PRIMARY KEY,
  company_id    uuid NOT NULL REFERENCES companies(id),
  kind          text NOT NULL,                      -- e.g. storage.80, storage.95, storage.100
  title         text NOT NULL,
  body          text NOT NULL DEFAULT '',
  permission    text NOT NULL,                      -- who sees it: people with this permission
  created_at    timestamptz NOT NULL DEFAULT now(),
  dismissed_at  timestamptz,
  dismissed_by  uuid REFERENCES users(id)
);
CREATE INDEX notifications_open_idx ON notifications(company_id, created_at DESC) WHERE dismissed_at IS NULL;

-- ── Inspections ─────────────────────────────────────────────────────────────────────────
CREATE TABLE inspections (
  id                 uuid PRIMARY KEY,
  company_id         uuid NOT NULL REFERENCES companies(id),
  project_id         uuid NOT NULL,
  position           integer NOT NULL,
  name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 140),
  kind               text NOT NULL DEFAULT 'required' CHECK (kind IN ('required','special','qc')),
  status             text NOT NULL DEFAULT 'not_scheduled'
                     CHECK (status IN ('not_scheduled','scheduled','passed','failed','partial','not_applicable')),
  scheduled_date     date,
  scheduled_window   text NOT NULL DEFAULT '',          -- e.g. "AM", "8–10 am"
  responsible_id     uuid REFERENCES users(id),
  inspector_name     text NOT NULL DEFAULT '',
  inspector_org      text NOT NULL DEFAULT '',          -- building department, special inspection agency, own QC
  inspector_contact  text NOT NULL DEFAULT '',
  reference          text NOT NULL DEFAULT '',          -- permit or request number
  notes              text NOT NULL DEFAULT '',
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz,
  version            integer NOT NULL DEFAULT 1,
  UNIQUE (id, company_id),
  FOREIGN KEY (project_id, company_id) REFERENCES projects(id, company_id)
);
CREATE INDEX inspections_project_idx ON inspections(company_id, project_id, position) WHERE deleted_at IS NULL;
CREATE INDEX inspections_date_idx ON inspections(company_id, scheduled_date) WHERE deleted_at IS NULL AND scheduled_date IS NOT NULL;

-- Every visit is kept: the first inspection and each reinspection, with its corrections.
CREATE TABLE inspection_results (
  id              uuid PRIMARY KEY,                      -- generated in the browser: retries never duplicate
  company_id      uuid NOT NULL REFERENCES companies(id),
  inspection_id   uuid NOT NULL,
  attempt         integer NOT NULL CHECK (attempt >= 1),
  inspected_on    date NOT NULL,
  result          text NOT NULL CHECK (result IN ('pass','fail','partial','cancelled')),
  inspector_name  text NOT NULL DEFAULT '',
  notes           text NOT NULL DEFAULT '',
  corrections     jsonb NOT NULL DEFAULT '[]'::jsonb,     -- [{"id","text","done"}]
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (inspection_id, attempt),
  FOREIGN KEY (inspection_id, company_id) REFERENCES inspections(id, company_id)
);

CREATE TABLE inspection_files (
  id             uuid PRIMARY KEY,
  company_id     uuid NOT NULL REFERENCES companies(id),
  inspection_id  uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('photo','report')),
  file_name      text NOT NULL,
  storage_key    text NOT NULL,                          -- original, unchanged
  preview_key    text,                                   -- images only
  content_type   text NOT NULL,
  bytes          bigint NOT NULL CHECK (bytes > 0),
  sha256         char(64) NOT NULL,
  created_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz,
  FOREIGN KEY (inspection_id, company_id) REFERENCES inspections(id, company_id)
);
CREATE INDEX inspection_files_idx ON inspection_files(company_id, inspection_id) WHERE deleted_at IS NULL;

-- A company's own saved checklists. The free starting templates live in code (shared package).
CREATE TABLE inspection_templates (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES companies(id),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description  text NOT NULL DEFAULT '',
  items        jsonb NOT NULL,                           -- [{"name","kind","notes"}]
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  version      integer NOT NULL DEFAULT 1
);

CREATE OR REPLACE FUNCTION touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  IF TG_TABLE_NAME IN ('projects','receipts','invoices','schedule_items','inspections','inspection_results','inspection_templates') THEN
    NEW.version := OLD.version + 1;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER inspections_touch BEFORE UPDATE ON inspections FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER inspection_results_touch BEFORE UPDATE ON inspection_results FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER inspection_files_touch BEFORE UPDATE ON inspection_files FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER inspection_templates_touch BEFORE UPDATE ON inspection_templates FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER inspections_audit AFTER INSERT OR UPDATE ON inspections FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER inspection_results_audit AFTER INSERT OR UPDATE ON inspection_results FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER inspection_files_audit AFTER INSERT OR UPDATE ON inspection_files FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER inspection_templates_audit AFTER INSERT OR UPDATE ON inspection_templates FOR EACH ROW EXECUTE FUNCTION audit_row();

ALTER TABLE notifications        ENABLE ROW LEVEL SECURITY; ALTER TABLE notifications        FORCE ROW LEVEL SECURITY;
ALTER TABLE inspections          ENABLE ROW LEVEL SECURITY; ALTER TABLE inspections          FORCE ROW LEVEL SECURITY;
ALTER TABLE inspection_results   ENABLE ROW LEVEL SECURITY; ALTER TABLE inspection_results   FORCE ROW LEVEL SECURITY;
ALTER TABLE inspection_files     ENABLE ROW LEVEL SECURITY; ALTER TABLE inspection_files     FORCE ROW LEVEL SECURITY;
ALTER TABLE inspection_templates ENABLE ROW LEVEL SECURITY; ALTER TABLE inspection_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON notifications        USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant ON inspections          USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant ON inspection_results   USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant ON inspection_files     USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant ON inspection_templates USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());

GRANT SELECT, INSERT, UPDATE ON notifications, inspections, inspection_results, inspection_files, inspection_templates TO jobsite_app;
