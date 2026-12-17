import assert from "node:assert/strict";
import test from "node:test";
import { runCatalog } from "../scripts/audience-catalog.mjs";

test("catalog migrations pass the RDS-managed cluster secret and guarded target to Data API", async () => {
  const env = {
    AUDIENCE_CATALOG_DATABASE: "audience_catalog_test_example",
    AUDIENCE_CATALOG_CLUSTER_ARN: "arn:aws:rds:us-east-1:719535286359:cluster:guilleojeda-audience-aurora-test",
    AUDIENCE_CATALOG_SECRET_ARN: "arn:aws:secretsmanager:us-east-1:719535286359:secret:rds!cluster-test-abc123"
  };
  const dataApi = (operation, input) => {
    assert.equal(operation, "BeginTransaction");
    assert.equal(input.database, env.AUDIENCE_CATALOG_DATABASE);
    assert.equal(input.secretArn, env.AUDIENCE_CATALOG_SECRET_ARN);
    assert.equal(input.resourceArn, env.AUDIENCE_CATALOG_CLUSTER_ARN);
    throw Object.assign(new Error("boundary reached"), { code: "BOUNDARY_REACHED" });
  };
  await assert.rejects(runCatalog({ action: "migrate" }, { env, dataApi }), { code: "BOUNDARY_REACHED" });
  await assert.rejects(runCatalog({ action: "migrate" }, { env: { ...env, AUDIENCE_CATALOG_DATABASE: "postgres" }, dataApi }),
    { code: "CATALOG_TARGET_INVALID" });
});

test("production catalog writes require the post-measurement migration marker", async () => {
  const env = {
    AUDIENCE_TARGET: "production",
    AUDIENCE_CATALOG_DATABASE: "audience_production",
    AUDIENCE_CATALOG_CLUSTER_ARN: "arn:aws:rds:us-east-1:719535286359:cluster:guilleojeda-audience-aurora-prod",
    AUDIENCE_CATALOG_SECRET_ARN: "arn:aws:secretsmanager:us-east-1:719535286359:secret:guilleojeda-audience/operator",
  };
  const dataApi = () => { throw new Error("data API must not be reached before target validation"); };
  const artifact = { revision: "a".repeat(40), previousRevision: null, sources: [], references: {
    talks: [], deliveries: [], recordings: [], books: [], courses: [], activities: [], assumptions: [], effort: []
  } };
  await assert.rejects(runCatalog({ action: "config", operationId: "production-schema-guard", artifact }, { env, dataApi }), { code: "AUDIENCE_SCHEMA_INVALID" });
  await assert.rejects(runCatalog({ action: "config", operationId: "production-schema-guard", artifact }, {
    env: { ...env, AUDIENCE_SCHEMA_VERSION: "5", AUDIENCE_ROLE_ARN: "arn:aws:iam::719535286359:role/guilleojeda-audience-operator",
      STATS_BUCKET: "guilleojeda-website-sitebucket-local", STATS_OUTPUT_KEY: "content-stats/v1/current.json" },
    dataApi: (operation) => { throw Object.assign(new Error(operation), { code: "BOUNDARY_REACHED" }); },
  }), { code: "BOUNDARY_REACHED" });
});
