-- Production-only privilege bootstrap. This file is intentionally not part of
-- either candidate/test migration. Applying it requires the reviewed migration
-- database credential and is safe to repeat after the complete schema exists.

CREATE SCHEMA IF NOT EXISTS audience_read;

DO $audience_roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'audience_production_catalog_operator') THEN
    CREATE ROLE audience_production_catalog_operator NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'audience_production_measurements_operator') THEN
    CREATE ROLE audience_production_measurements_operator NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'audience_production_measurements_collector') THEN
    CREATE ROLE audience_production_measurements_collector NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'audience_production_measurements_reader') THEN
    CREATE ROLE audience_production_measurements_reader NOLOGIN;
  END IF;
END
$audience_roles$;

-- The reader sees stable views only. It has no USAGE on the base schema and no
-- privileges on base tables, so a stale dashboard cannot mutate or enumerate
-- raw records through the Data API.
CREATE OR REPLACE VIEW audience_read.catalog_state AS SELECT * FROM audience_catalog.catalog_state;
CREATE OR REPLACE VIEW audience_read.config_revision_history AS SELECT * FROM audience_catalog.config_revision_history;
CREATE OR REPLACE VIEW audience_read.source_config AS SELECT * FROM audience_catalog.source_config;
CREATE OR REPLACE VIEW audience_read.config_reference AS SELECT * FROM audience_catalog.config_reference;
CREATE OR REPLACE VIEW audience_read.publication AS SELECT * FROM audience_catalog.publication;
CREATE OR REPLACE VIEW audience_read.publication_key AS SELECT * FROM audience_catalog.publication_key;
CREATE OR REPLACE VIEW audience_read.publication_path AS SELECT * FROM audience_catalog.publication_path;
CREATE OR REPLACE VIEW audience_read.publication_path_history AS SELECT * FROM audience_catalog.publication_path_history;
CREATE OR REPLACE VIEW audience_read.source_coverage AS SELECT * FROM audience_catalog.source_coverage;
CREATE OR REPLACE VIEW audience_read.operation_receipt AS SELECT * FROM audience_catalog.operation_receipt;
CREATE OR REPLACE VIEW audience_read.newsletter_promotion AS SELECT * FROM audience_catalog.newsletter_promotion;
CREATE OR REPLACE VIEW audience_read.surface AS SELECT * FROM audience_catalog.surface;
CREATE OR REPLACE VIEW audience_read.talk AS SELECT * FROM audience_catalog.talk;
CREATE OR REPLACE VIEW audience_read.delivery AS SELECT * FROM audience_catalog.delivery;
CREATE OR REPLACE VIEW audience_read.recording AS SELECT * FROM audience_catalog.recording;
CREATE OR REPLACE VIEW audience_read.book AS SELECT * FROM audience_catalog.book;
CREATE OR REPLACE VIEW audience_read.course AS SELECT * FROM audience_catalog.course;
CREATE OR REPLACE VIEW audience_read.report_scope AS SELECT * FROM audience_catalog.report_scope;
CREATE OR REPLACE VIEW audience_read.report AS SELECT * FROM audience_catalog.report;
CREATE OR REPLACE VIEW audience_read.report_attempt AS SELECT * FROM audience_catalog.report_attempt;
CREATE OR REPLACE VIEW audience_read.report_coverage AS SELECT * FROM audience_catalog.report_coverage;
CREATE OR REPLACE VIEW audience_read.daily_sessions AS SELECT * FROM audience_catalog.daily_sessions;
CREATE OR REPLACE VIEW audience_read.daily_traffic AS SELECT * FROM audience_catalog.daily_traffic;
CREATE OR REPLACE VIEW audience_read.daily_arrival AS SELECT * FROM audience_catalog.daily_arrival;
CREATE OR REPLACE VIEW audience_read.daily_click AS SELECT * FROM audience_catalog.daily_click;
CREATE OR REPLACE VIEW audience_read.daily_email AS SELECT * FROM audience_catalog.daily_email;
CREATE OR REPLACE VIEW audience_read.signup_day AS SELECT * FROM audience_catalog.signup_day;
CREATE OR REPLACE VIEW audience_read.signup_interval AS SELECT * FROM audience_catalog.signup_interval;
CREATE OR REPLACE VIEW audience_read.signup_status AS SELECT * FROM audience_catalog.signup_status;
CREATE OR REPLACE VIEW audience_read.signup_attribution AS SELECT * FROM audience_catalog.signup_attribution;
CREATE OR REPLACE VIEW audience_read.observation AS SELECT * FROM audience_catalog.observation;
CREATE OR REPLACE VIEW audience_read.attendance_delivery AS SELECT * FROM audience_catalog.attendance_delivery;
CREATE OR REPLACE VIEW audience_read.public_selection AS SELECT * FROM audience_catalog.public_selection;

GRANT USAGE ON SCHEMA audience_catalog TO audience_production_catalog_operator,
  audience_production_measurements_operator, audience_production_measurements_collector;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE audience_catalog.schema_migration,
  audience_catalog.catalog_state, audience_catalog.config_revision_history,
  audience_catalog.source_config, audience_catalog.config_reference,
  audience_catalog.publication, audience_catalog.publication_key,
  audience_catalog.publication_path, audience_catalog.publication_path_history,
  audience_catalog.source_coverage, audience_catalog.operation_receipt,
  audience_catalog.newsletter_promotion TO audience_production_catalog_operator;
GRANT USAGE, SELECT ON SEQUENCE audience_catalog.publication_path_id_seq,
  audience_catalog.publication_path_history_id_seq TO audience_production_catalog_operator;
REVOKE INSERT, UPDATE, DELETE ON TABLE audience_catalog.schema_migration FROM audience_production_catalog_operator;

-- The measurement operator owns corrections, retirements, selections and
-- publication-path edits. It can read catalog identity but cannot change the
-- Git configuration or editorial catalog.
GRANT SELECT ON ALL TABLES IN SCHEMA audience_catalog TO audience_production_measurements_operator;
GRANT INSERT, UPDATE, DELETE ON TABLE audience_catalog.catalog_state,
  audience_catalog.surface, audience_catalog.talk, audience_catalog.delivery,
  audience_catalog.recording, audience_catalog.book, audience_catalog.course,
  audience_catalog.report_scope, audience_catalog.report,
  audience_catalog.report_attempt, audience_catalog.report_coverage,
  audience_catalog.source_coverage,
  audience_catalog.daily_sessions, audience_catalog.daily_traffic,
  audience_catalog.daily_arrival, audience_catalog.daily_click,
  audience_catalog.daily_email, audience_catalog.signup_day,
  audience_catalog.signup_interval, audience_catalog.signup_status,
  audience_catalog.signup_attribution, audience_catalog.observation,
  audience_catalog.attendance_delivery, audience_catalog.public_selection,
  audience_catalog.publication_path, audience_catalog.publication_path_history,
  audience_catalog.operation_receipt TO audience_production_measurements_operator;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA audience_catalog TO audience_production_measurements_operator;

-- The scheduled collector can acquire and replace provider facts, but it has
-- no correction or public-selection privileges. Column-level UPDATE on
-- observations excludes the operator-owned correction fields; retired_at is
-- retained because a complete provider capture can withdraw its own gap.
GRANT SELECT ON ALL TABLES IN SCHEMA audience_catalog TO audience_production_measurements_collector;
GRANT INSERT, UPDATE ON TABLE audience_catalog.catalog_state,
  audience_catalog.surface, audience_catalog.talk, audience_catalog.delivery,
  audience_catalog.recording, audience_catalog.book, audience_catalog.course,
  audience_catalog.report_scope, audience_catalog.report,
  audience_catalog.report_attempt, audience_catalog.report_coverage,
  audience_catalog.source_coverage,
  audience_catalog.daily_sessions, audience_catalog.daily_traffic,
  audience_catalog.daily_arrival, audience_catalog.daily_click,
  audience_catalog.daily_email, audience_catalog.signup_day,
  audience_catalog.signup_interval, audience_catalog.signup_status,
  audience_catalog.signup_attribution, audience_catalog.attendance_delivery,
  audience_catalog.operation_receipt TO audience_production_measurements_collector;
-- Discovery is a catalog acquisition, not an editorial correction. It must
-- be able to reconcile provider publications and their stable/path keys while
-- remaining unable to edit correction fields or schema metadata.
GRANT INSERT (id, source_id, provider_id, origin_title, origin_language, origin_published_at,
  origin_url, channel, presence, policy, policy_reason, last_seen_selector)
  ON audience_catalog.publication TO audience_production_measurements_collector;
GRANT UPDATE (source_id, provider_id, origin_title, origin_language, origin_published_at,
  origin_url, channel, presence, policy, policy_reason, last_seen_selector, revision, updated_at)
  ON audience_catalog.publication TO audience_production_measurements_collector;
GRANT INSERT, UPDATE ON TABLE audience_catalog.publication_key,
  audience_catalog.publication_path, audience_catalog.source_coverage
  TO audience_production_measurements_collector;
GRANT INSERT ON TABLE audience_catalog.publication_path_history TO audience_production_measurements_collector;
GRANT DELETE ON TABLE audience_catalog.publication_path TO audience_production_measurements_collector;
GRANT DELETE ON TABLE audience_catalog.report_coverage,
  audience_catalog.daily_sessions, audience_catalog.daily_traffic,
  audience_catalog.daily_arrival, audience_catalog.daily_click,
  audience_catalog.daily_email, audience_catalog.signup_day,
  audience_catalog.signup_interval, audience_catalog.signup_status,
  audience_catalog.signup_attribution TO audience_production_measurements_collector;
GRANT INSERT ON TABLE audience_catalog.observation TO audience_production_measurements_collector;
GRANT UPDATE (report_id, subject_key, metric, publication_id, recording_id, book_id, course_id,
  language, basis, original_value, unit, period_start, period_end, as_of, observed_at,
  provenance, coverage, retired_at, revision) ON audience_catalog.observation
  TO audience_production_measurements_collector;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA audience_catalog TO audience_production_measurements_collector;

GRANT USAGE ON SCHEMA audience_read TO audience_production_measurements_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA audience_read TO audience_production_measurements_reader;
REVOKE ALL ON SCHEMA audience_catalog, audience_read FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA audience_catalog, audience_read FROM PUBLIC;
REVOKE ALL ON SCHEMA audience_catalog FROM audience_production_measurements_reader;
REVOKE ALL ON ALL TABLES IN SCHEMA audience_catalog FROM audience_production_measurements_reader;

ALTER DEFAULT PRIVILEGES IN SCHEMA audience_catalog
  REVOKE ALL ON TABLES FROM audience_production_measurements_reader, audience_production_measurements_collector;
