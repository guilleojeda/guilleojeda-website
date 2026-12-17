import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  callerRoleMatches,
  resolveCatalogTarget,
  resolveCollectorTarget,
  resolveMigrationTarget,
  resolveMeasurementTarget,
  resolvePublicationTarget,
  resolveReaderTarget,
  validateAudienceTargetBinding,
} from "../infra/audience-target.mjs";
import { runAudienceMeasurements } from "../scripts/audience-measurements.mjs";

const arnBase = {
  AUDIENCE_CATALOG_CLUSTER_ARN:
    "arn:aws:rds:us-east-1:719535286359:cluster:guilleojeda-audience-aurora-prod",
};

function production(secret, extra = {}) {
  return {
    ...arnBase,
    AUDIENCE_TARGET: "production",
    AUDIENCE_CATALOG_DATABASE: "audience_production",
    AUDIENCE_CATALOG_SECRET_ARN:
      `arn:aws:secretsmanager:us-east-1:719535286359:secret:guilleojeda-audience/${secret}-abc123`,
    ...extra,
  };
}

test("production catalog and measurement targets bind distinct reviewed role secrets", () => {
  assert.equal(resolveCatalogTarget(production("operator")).roleSecretName, "operator");
  assert.equal(resolveMeasurementTarget(production("operator")).roleSecretName, "operator");
  assert.throws(() => resolveMeasurementTarget(production("collector")), { code: "AUDIENCE_ROLE_SECRET_INVALID" });
  assert.equal(resolveCollectorTarget(production("collector")).roleSecretName, "collector");
  assert.equal(resolveReaderTarget(production("reader")).roleSecretName, "reader");
});

test("operator target schemas are tied to the migration versions", () => {
  const roleArn = "arn:aws:iam::719535286359:role/guilleojeda-audience-operator";
  const env = production("operator", {
    AUDIENCE_ROLE_ARN: roleArn,
    AUDIENCE_SCHEMA_VERSION: "5",
    STATS_BUCKET: "guilleojeda-website-sitebucket-local",
    STATS_OUTPUT_KEY: "content-stats/v1/current.json",
  });
  const target = {
    environment: "production", account: "719535286359", region: "us-east-1",
    database: "audience_production", role: roleArn, schemaVersion: 5,
    bucket: env.STATS_BUCKET, key: env.STATS_OUTPUT_KEY,
  };
  assert.deepEqual(validateAudienceTargetBinding(target, { env, kind: "measurements" }), target);
  assert.deepEqual(validateAudienceTargetBinding(target, { env, kind: "catalog" }), target);
  assert.throws(() => resolveMeasurementTarget({ ...env, AUDIENCE_SCHEMA_VERSION: "4" }), { code: "AUDIENCE_SCHEMA_INVALID" });
  assert.throws(() => validateAudienceTargetBinding({ ...target, schemaVersion: 4 }, { env, kind: "measurements" }), { code: "AUDIENCE_SCHEMA_INVALID" });
  assert.throws(() => validateAudienceTargetBinding({ ...target, role: "offline-replay" }, { env, kind: "measurements" }), { code: "AUDIENCE_CUT_TARGET_MISMATCH" });
});

test("migration version constants match the checked-in SQL migrations", async () => {
  const catalogSql = await readFile(new URL("../infra/audience-catalog-store.sql", import.meta.url), "utf8");
  const measurementsSql = await readFile(new URL("../infra/audience-measurements.sql", import.meta.url), "utf8");
  assert.match(catalogSql, /VALUES \(4\)\s*\nON CONFLICT \(version\)/u);
  assert.match(measurementsSql, /VALUES \(5\)\s*\nON CONFLICT \(version\)/u);
});

test("measurement CLI does not mutate production without the migration marker", async () => {
  const env = production("operator");
  const dataApi = () => { throw new Error("data API must not be reached before target validation"); };
  await assert.rejects(runAudienceMeasurements({ action: "correct", observationId: "obs", operationId: "schema-guard", value: 1 }, { env, dataApi }), {
    code: "AUDIENCE_SCHEMA_INVALID",
  });
});

test("publication refuses candidate output settings for the production target", () => {
  const env = production("operator", { STATS_BUCKET: "guilleojeda-website-sitebucket-local", STATS_OUTPUT_KEY: "audience/candidate/v1/public/current.json" });
  assert.throws(() => resolvePublicationTarget(env), { code: "AUDIENCE_PUBLICATION_TARGET_INVALID" });
  assert.deepEqual(resolvePublicationTarget(production("operator", {
    STATS_BUCKET: "guilleojeda-website-sitebucket-local",
    STATS_OUTPUT_KEY: "content-stats/v1/current.json",
  })), {
    target: "production",
    bucket: "guilleojeda-website-sitebucket-local",
    key: "content-stats/v1/current.json",
    roleArn: null,
    roleSecretName: "operator",
  });
  assert.equal(resolvePublicationTarget(production("collector", {
    STATS_BUCKET: "guilleojeda-website-sitebucket-local",
    STATS_OUTPUT_KEY: "content-stats/v1/current.json",
  }), { kind: "collector" }).roleSecretName, "collector");
  assert.throws(() => resolvePublicationTarget(production("operator", {
    STATS_BUCKET: "guilleojeda-website-sitebucket-local",
    STATS_OUTPUT_KEY: "content-stats/v1/current.json",
    AUDIENCE_MEASUREMENTS_PUBLISH_BUCKET: "guilleojeda-website-audiencedatabucket-copy",
  })), { code: "AUDIENCE_PUBLICATION_TARGET_INVALID" });
});

test("explicit target mixing is rejected before a caller can write", () => {
  assert.throws(() => resolveCatalogTarget(production("operator", { AUDIENCE_MEASUREMENTS_TARGET: "candidate" })), {
    code: "AUDIENCE_TARGET_MIXED",
  });
  assert.throws(() => resolveCatalogTarget({
    ...arnBase,
    AUDIENCE_TARGET: "production",
    AUDIENCE_CATALOG_DATABASE: "audience_candidate",
    AUDIENCE_CATALOG_SECRET_ARN: "arn:aws:secretsmanager:us-east-1:719535286359:secret:guilleojeda-audience/operator",
  }), { code: "AUDIENCE_TARGET_INVALID" });
});

test("assumed role and IAM role ARN representations are equivalent", () => {
  assert.equal(callerRoleMatches(
    "arn:aws:sts::719535286359:assumed-role/guilleojeda-audience-operator/session-1",
    "arn:aws:iam::719535286359:role/guilleojeda-audience-operator",
  ), true);
  assert.equal(callerRoleMatches(
    "arn:aws:sts::719535286359:assumed-role/other/session-1",
    "arn:aws:iam::719535286359:role/guilleojeda-audience-operator",
  ), false);
});

test("production role bootstrap is not part of candidate migrations", async () => {
  const calls = [];
  const dataApi = async (operation, input = {}) => {
    calls.push({ operation, input });
    if (operation === "BeginTransaction") return { transactionId: "tx" };
    if (operation === "ExecuteStatement" && input.sql?.includes("to_regclass")) return { records: [[{ booleanValue: false }]] };
    return { records: [] };
  };
  const candidate = {
    AUDIENCE_CATALOG_DATABASE: "audience_catalog_test_roles",
    AUDIENCE_CATALOG_CLUSTER_ARN: "arn:aws:rds:us-east-1:719535286359:cluster:guilleojeda-audience-aurora-test",
    AUDIENCE_CATALOG_SECRET_ARN: "arn:aws:secretsmanager:us-east-1:719535286359:secret:rds!cluster-test",
  };
  await runAudienceMeasurements({ action: "migrate" }, { dataApi, env: candidate });
  assert.equal(calls.some(({ input }) => input.sql?.includes("audience_production_measurements_reader")), false);

  calls.length = 0;
  const migration = production("operator", {
    AUDIENCE_CATALOG_SECRET_ARN: "arn:aws:secretsmanager:us-east-1:719535286359:secret:rds!cluster-production",
  });
  assert.equal(resolveMigrationTarget(migration).roleSecretName, "migration");
  await runAudienceMeasurements({ action: "migrate" }, { dataApi, env: migration });
  assert.equal(calls.some(({ input }) => input.sql?.includes("audience_production_measurements_reader")), true);
  assert.throws(() => resolveMigrationTarget(production("operator")), { code: "AUDIENCE_ROLE_SECRET_INVALID" });
});

test("production role names stay separate and collector discovery grants are explicit", async () => {
  const sql = await readFile(new URL("../infra/audience-production-roles.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE ROLE audience_production_catalog_operator NOLOGIN/u);
  assert.match(sql, /CREATE ROLE audience_production_measurements_operator NOLOGIN/u);
  assert.match(sql, /CREATE ROLE audience_production_measurements_collector NOLOGIN/u);
  assert.match(sql, /CREATE ROLE audience_production_measurements_reader NOLOGIN/u);
  assert.doesNotMatch(sql, /CREATE ROLE audience_(?:catalog_operator|measurements_operator|measurements_collector|measurements_reader)\s/u);
  assert.match(sql, /GRANT INSERT, UPDATE ON TABLE audience_catalog\.publication_key,\s+audience_catalog\.publication_path/u);
  assert.match(sql, /GRANT INSERT ON TABLE audience_catalog\.publication_path_history TO audience_production_measurements_collector/u);
  assert.match(sql, /GRANT UPDATE \(report_id, subject_key, metric, publication_id/u);
  assert.doesNotMatch(sql, /GRANT UPDATE ON TABLE audience_catalog\.observation/u);
});

test("a hosted rehearsal binds its SQL database, login and output to the same disposable copy", () => {
  const env = production("reader", {
    AUDIENCE_TARGET: "test", AUDIENCE_CATALOG_DATABASE: "audience_catalog_test_1234567890abcdef",
    STATS_BUCKET: "guilleojeda-website-audiencedatabucket-local",
    STATS_OUTPUT_KEY: "audience/rehearsal/1234567890abcdef/current.json",
    AUDIENCE_CATALOG_SECRET_ARN: "arn:aws:secretsmanager:us-east-1:719535286359:secret:guilleojeda-audience/rehearsal/1234567890abcdef/reader-abcdef"
  });
  assert.equal(resolveReaderTarget(env).target, "test");
  assert.equal(resolvePublicationTarget(env, { kind: "reader" }).key, env.STATS_OUTPUT_KEY);
  for (const change of [
    { STATS_BUCKET: "guilleojeda-website-sitebucket-local" },
    { STATS_OUTPUT_KEY: "content-stats/v1/current.json" },
    { AUDIENCE_CATALOG_DATABASE: "audience_catalog_test_1234567890abcdee" },
    { AUDIENCE_CATALOG_SECRET_ARN: production("reader").AUDIENCE_CATALOG_SECRET_ARN }
  ]) assert.throws(() => resolvePublicationTarget({ ...env, ...change }, { kind: "reader" }));
});
