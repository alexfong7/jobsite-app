-- Milestone 2 schema: companies, people, roles, projects, photos, audit log.
-- Runs as the owner role. The app connects as jobsite_app, which owns nothing and cannot
-- bypass row-level security, so every tenant table is filtered by company in the database
-- itself, as a second lock behind the checks in application code.

CREATE EXTENSION IF NOT EXISTS citext;

-- Request context set by the API at the start of every transaction (SET LOCAL semantics).
CREATE FUNCTION app_company_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.company_id', true), '')::uuid $$;
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE TABLE companies (
  id          uuid PRIMARY KEY,
  name        text NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  kind        text NOT NULL CHECK (kind IN ('general_contractor','builder','subcontractor')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id             uuid PRIMARY KEY,
  email          citext NOT NULL UNIQUE,
  name           text NOT NULL,
  password_hash  text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  disabled_at    timestamptz
);

CREATE TABLE memberships (
  company_id  uuid NOT NULL REFERENCES companies(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  role        text NOT NULL CHECK (role IN ('owner','office','field')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  removed_at  timestamptz,
  PRIMARY KEY (company_id, user_id)
);

CREATE TABLE sessions (
  id            text PRIMARY KEY,           -- sha256 of the cookie token; the raw token is never stored
  user_id       uuid NOT NULL REFERENCES users(id),
  company_id    uuid NOT NULL REFERENCES companies(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  user_agent    text,
  ip            text
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE invites (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES companies(id),
  email        citext NOT NULL,
  role         text NOT NULL CHECK (role IN ('owner','office','field')),
  token_hash   text NOT NULL UNIQUE,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  revoked_at   timestamptz
);

CREATE TABLE projects (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES companies(id),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 140),
  address      text NOT NULL DEFAULT '',
  client       text NOT NULL DEFAULT '',
  type         text NOT NULL DEFAULT 'Remodel',
  phase        text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('pre','active','archived')),
  start_date   date,
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  archived_at  timestamptz,
  version      integer NOT NULL DEFAULT 1
);
CREATE INDEX projects_company_idx ON projects(company_id, status);

CREATE TABLE photos (
  id            uuid PRIMARY KEY,           -- generated on the phone: retries are idempotent
  company_id    uuid NOT NULL REFERENCES companies(id),
  project_id    uuid NOT NULL REFERENCES projects(id),
  created_by    uuid NOT NULL REFERENCES users(id),
  caption       text NOT NULL DEFAULT '',
  tag           text NOT NULL DEFAULT 'Other',
  taken_at      timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,                -- soft delete; restorable for 30 days
  storage_key   text NOT NULL,
  thumb_key     text NOT NULL,
  content_type  text NOT NULL,
  bytes         bigint NOT NULL CHECK (bytes > 0),
  sha256        char(64) NOT NULL,          -- fingerprint of the stored image, verified on upload
  width         integer,
  height        integer
);
CREATE INDEX photos_project_idx ON photos(company_id, project_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX photos_search_idx ON photos USING gin (to_tsvector('english', caption || ' ' || tag));

-- Append-only audit log. The app role may insert and read, never update or delete.
CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES companies(id),
  actor_id    uuid REFERENCES users(id),
  entity      text NOT NULL,
  entity_id   text NOT NULL,
  action      text NOT NULL,
  before      jsonb,
  after       jsonb,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_company_idx ON audit_log(company_id, at DESC);

-- Keep updated_at and version honest regardless of what the app sends.
CREATE FUNCTION touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  IF TG_TABLE_NAME = 'projects' THEN NEW.version := OLD.version + 1; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER projects_touch BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER photos_touch BEFORE UPDATE ON photos FOR EACH ROW EXECUTE FUNCTION touch_row();

-- Audit trigger: every insert/update on audited tables is recorded with the acting user.
CREATE FUNCTION audit_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b jsonb; a jsonb; act text; cid uuid; eid text;
BEGIN
  a := to_jsonb(NEW);
  IF TG_OP = 'UPDATE' THEN b := to_jsonb(OLD); END IF;
  -- never copy secrets into the log
  a := a - 'token_hash'; b := b - 'token_hash';
  act := lower(TG_OP);
  -- (compare through jsonb: plpgsql cannot reference a column the triggering table lacks)
  IF TG_TABLE_NAME = 'projects' AND TG_OP = 'UPDATE' AND (a->>'status') IS DISTINCT FROM (b->>'status') THEN
    act := CASE WHEN a->>'status' = 'archived' THEN 'archive' WHEN b->>'status' = 'archived' THEN 'restore' ELSE 'update' END;
  ELSIF TG_TABLE_NAME = 'photos' AND TG_OP = 'UPDATE' AND (a->>'deleted_at') IS DISTINCT FROM (b->>'deleted_at') THEN
    act := CASE WHEN a->>'deleted_at' IS NULL THEN 'restore' ELSE 'delete' END;
  END IF;
  cid := (a->>'company_id')::uuid;
  eid := coalesce(a->>'id', a->>'user_id');
  INSERT INTO audit_log(company_id, actor_id, entity, entity_id, action, before, after)
  VALUES (cid, app_user_id(), TG_TABLE_NAME, eid, act, b, a);
  RETURN NEW;
END $$;
CREATE TRIGGER projects_audit AFTER INSERT OR UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER photos_audit AFTER INSERT OR UPDATE ON photos FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER memberships_audit AFTER INSERT OR UPDATE ON memberships FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER invites_audit AFTER INSERT OR UPDATE ON invites FOR EACH ROW EXECUTE FUNCTION audit_row();

-- Row-level security -------------------------------------------------------
ALTER TABLE companies   ENABLE ROW LEVEL SECURITY; ALTER TABLE companies   FORCE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY; ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE invites     ENABLE ROW LEVEL SECURITY; ALTER TABLE invites     FORCE ROW LEVEL SECURITY;
ALTER TABLE projects    ENABLE ROW LEVEL SECURITY; ALTER TABLE projects    FORCE ROW LEVEL SECURITY;
ALTER TABLE photos      ENABLE ROW LEVEL SECURITY; ALTER TABLE photos      FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_log   ENABLE ROW LEVEL SECURITY; ALTER TABLE audit_log   FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant ON projects  USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant ON photos    USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant ON audit_log USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
-- A signed-in user can see their own memberships in any company (to sign in and switch companies).
CREATE POLICY tenant ON memberships USING (company_id = app_company_id() OR user_id = app_user_id())
  WITH CHECK (company_id = app_company_id());
CREATE POLICY tenant ON companies USING (id = app_company_id()
  OR EXISTS (SELECT 1 FROM memberships m WHERE m.company_id = companies.id AND m.user_id = app_user_id() AND m.removed_at IS NULL)
  OR EXISTS (SELECT 1 FROM invites i WHERE i.company_id = companies.id AND i.token_hash = nullif(current_setting('app.invite_token_hash', true), '')))
  WITH CHECK (id = app_company_id());
-- An invite is visible inside its company, or to whoever holds its token (to accept it).
CREATE POLICY tenant ON invites USING (company_id = app_company_id()
  OR token_hash = nullif(current_setting('app.invite_token_hash', true), ''))
  WITH CHECK (company_id = app_company_id());

-- Grants for the application role. No DELETE on business records: removal is a soft delete.
GRANT USAGE ON SCHEMA public TO jobsite_app;
GRANT SELECT, INSERT, UPDATE ON companies, users, memberships, invites, projects, photos TO jobsite_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO jobsite_app;
GRANT SELECT, INSERT ON audit_log TO jobsite_app;
GRANT USAGE ON SEQUENCE audit_log_id_seq TO jobsite_app;
