-- Audience catalog, phase 2.
-- Provider payloads stay outside the database. This schema stores identity,
-- editorial corrections, public projection, and acquisition coverage.

CREATE SCHEMA IF NOT EXISTS audience_catalog;

CREATE TABLE IF NOT EXISTS audience_catalog.schema_migration (
  version integer PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS audience_catalog.catalog_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  config_revision text,
  data_revision bigint NOT NULL DEFAULT 0,
  last_import jsonb,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS audience_catalog.config_revision_history (
  revision text PRIMARY KEY,
  previous_revision text,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO audience_catalog.catalog_state (singleton)
VALUES (true)
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS audience_catalog.source_config (
  source_id text PRIMARY KEY,
  acquisition text NOT NULL,
  language text,
  selector jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  ordinal integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS audience_catalog.config_reference (
  kind text NOT NULL,
  reference_id text NOT NULL,
  payload jsonb NOT NULL,
  active boolean NOT NULL DEFAULT true,
  ordinal integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (kind, reference_id)
);

CREATE TABLE IF NOT EXISTS audience_catalog.publication (
  id text PRIMARY KEY,
  source_id text NOT NULL REFERENCES audience_catalog.source_config(source_id),
  provider_id text,
  origin_title text NOT NULL,
  origin_language text,
  origin_published_at text,
  origin_url text,
  origin_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  channel text NOT NULL DEFAULT 'web',
  presence text NOT NULL DEFAULT 'present',
  policy text NOT NULL DEFAULT 'include',
  policy_reason text,
  last_seen_selector text,
  title_override_set boolean NOT NULL DEFAULT false,
  title_override text,
  title_override_by text,
  title_override_at timestamptz,
  language_override_set boolean NOT NULL DEFAULT false,
  language_override text,
  language_override_by text,
  language_override_at timestamptz,
  published_at_override_set boolean NOT NULL DEFAULT false,
  published_at_override text,
  published_at_override_by text,
  published_at_override_at timestamptz,
  url_override_set boolean NOT NULL DEFAULT false,
  url_override text,
  url_override_by text,
  url_override_at timestamptz,
  revision bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT publication_presence CHECK (presence IN ('present', 'absent')),
  CONSTRAINT publication_policy CHECK (policy IN ('include', 'exclude', 'automatic')),
  CONSTRAINT publication_language CHECK (origin_language IS NULL OR origin_language IN ('en', 'es')),
  CONSTRAINT publication_channel CHECK (channel IN ('web', 'email', 'both'))
);

CREATE UNIQUE INDEX IF NOT EXISTS publication_source_id
  ON audience_catalog.publication (source_id, id);

CREATE UNIQUE INDEX IF NOT EXISTS publication_source_provider
  ON audience_catalog.publication (source_id, provider_id)
  WHERE provider_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS audience_catalog.publication_key (
  source_id text NOT NULL REFERENCES audience_catalog.source_config(source_id),
  key_kind text NOT NULL,
  key_value text NOT NULL,
  publication_id text NOT NULL,
  is_current boolean NOT NULL DEFAULT false,
  PRIMARY KEY (source_id, key_kind, key_value),
  CONSTRAINT publication_key_same_source FOREIGN KEY (source_id, publication_id)
    REFERENCES audience_catalog.publication(source_id, id)
);

CREATE INDEX IF NOT EXISTS publication_key_publication
  ON audience_catalog.publication_key (publication_id);

CREATE TABLE IF NOT EXISTS audience_catalog.source_coverage (
  source_id text PRIMARY KEY REFERENCES audience_catalog.source_config(source_id),
  generation bigint NOT NULL DEFAULT 0,
  selector_fingerprint text,
  config_revision text,
  last_attempt jsonb,
  last_success jsonb,
  complete_for_active_selection boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS audience_catalog.operation_receipt (
  operation_id text PRIMARY KEY,
  action text NOT NULL,
  payload_hash text NOT NULL,
  result jsonb NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Keep rerunning this version safe when a disposable candidate was created
-- from an earlier phase-2 draft.
ALTER TABLE audience_catalog.catalog_state ADD COLUMN IF NOT EXISTS last_import jsonb;
ALTER TABLE audience_catalog.source_coverage ADD COLUMN IF NOT EXISTS generation bigint NOT NULL DEFAULT 0;
ALTER TABLE audience_catalog.publication ADD COLUMN IF NOT EXISTS last_seen_selector text;

INSERT INTO audience_catalog.schema_migration (version)
VALUES (1)
ON CONFLICT (version) DO NOTHING;
