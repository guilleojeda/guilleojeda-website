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
