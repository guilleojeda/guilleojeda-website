import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { test } from "node:test";

// Operator-only; from this checkout, after the pause/cold-access plan step:
// RUN_AUDIENCE_AURORA_ACCEPTANCE=1 AWS_PARAM=postgres node --test --test-concurrency=1 tests/operational/audience-aurora.test.mjs
// AWS_PARAM optionally overrides the database name. Never print CLI credentials or secret values.
const run = promisify(execFile),
  enabled = process.env.RUN_AUDIENCE_AURORA_ACCEPTANCE === "1";
const account = "719535286359",
  region = "us-east-1",
  stackName = "guilleojeda-audience-aurora";

async function aws(...args) {
  try {
    const { stdout } = await run(
      "aws",
      [
        ...args,
        "--region",
        region,
        "--output",
        "json",
        "--cli-connect-timeout",
        "10",
        "--cli-read-timeout",
        "90",
      ],
      {
        encoding: "utf8",
        timeout: 95_000,
        maxBuffer: 1024 * 1024,
        env: {
          ...process.env,
          AWS_RETRY_MODE: "standard",
          AWS_MAX_ATTEMPTS: "1",
          AWS_PAGER: "",
          AWS_CLI_AUTO_PROMPT: "off",
        },
      },
    );
    return JSON.parse(stdout);
  } catch (error) {
    const code = /An error occurred \(([^)]+)\)/.exec(error.stderr ?? "")?.[1] ?? "AwsCliFailure";
    throw new Error(`${args.slice(0, 2).join(" ")} failed (${code})`);
  }
}
const value = (cell) =>
  !cell || cell.isNull
    ? null
    : (cell.stringValue ?? cell.longValue ?? cell.doubleValue ?? cell.booleanValue ?? null);

test(
  "F1 Aurora Data API commit visibility and two-effect rollback",
  {
    skip: enabled ? false : "Set RUN_AUDIENCE_AURORA_ACCEPTANCE=1 for the operator run",
    timeout: 10 * 60 * 1000,
  },
  async (t) => {
    // Read-only preflight. Wrong account or absent resources stops before SQL.
    assert.equal((await aws("sts", "get-caller-identity")).Account, account);
    const stack = (await aws("cloudformation", "describe-stacks", "--stack-name", stackName)).Stacks?.[0];
    assert.ok(
      stack && ["CREATE_COMPLETE", "UPDATE_COMPLETE", "IMPORT_COMPLETE"].includes(stack.StackStatus),
      "Aurora stack must be stable; no SQL was sent",
    );
    const resources =
      (await aws("cloudformation", "list-stack-resources", "--stack-name", stackName))
        .StackResourceSummaries ?? [];
    const clusters = resources.filter(
      (r) =>
        r.ResourceType === "AWS::RDS::DBCluster" &&
        r.PhysicalResourceId &&
        r.ResourceStatus !== "DELETE_COMPLETE",
    );
    const instances = resources.filter(
      (r) =>
        r.ResourceType === "AWS::RDS::DBInstance" &&
        r.PhysicalResourceId &&
        r.ResourceStatus !== "DELETE_COMPLETE",
    );
    assert.equal(clusters.length, 1, "stack must identify exactly one DB cluster");
    assert.ok(instances.length, "stack has no DB instance; no SQL was sent");
    const clusterId = clusters[0].PhysicalResourceId;
    const cluster = (
      await aws("rds", "describe-db-clusters", "--db-cluster-identifier", clusterId)
    ).DBClusters?.find((r) => r.DBClusterIdentifier === clusterId);
    assert.ok(
      cluster &&
        cluster.Status === "available" &&
        cluster.Engine === "aurora-postgresql" &&
        cluster.HttpEndpointEnabled &&
        cluster.DBClusterArn &&
        cluster.MasterUserSecret?.SecretArn,
      "cluster must be available Aurora PostgreSQL with Data API and managed secret",
    );
    const writer = cluster.DBClusterMembers?.find((r) => r.IsClusterWriter === true)?.DBInstanceIdentifier;
    assert.ok(
      writer && instances.some((r) => r.PhysicalResourceId === writer),
      "stack does not own the RDS writer",
    );
    const instance = (
      await aws("rds", "describe-db-instances", "--db-instance-identifier", writer)
    ).DBInstances?.find((r) => r.DBInstanceIdentifier === writer);
    assert.ok(
      instance?.DBInstanceStatus === "available" && instance.DBInstanceClass === "db.serverless",
      "writer must be available Serverless v2",
    );

    const auth = ["--resource-arn", cluster.DBClusterArn, "--secret-arn", cluster.MasterUserSecret.SecretArn];
    const db = [...auth, "--database", process.env.AWS_PARAM?.trim() || "postgres"];
    const sql = (statement, parameters = [], tx) =>
      aws(
        "rds-data",
        "execute-statement",
        ...db,
        "--sql",
        statement,
        ...(parameters.length ? ["--parameters", JSON.stringify(parameters)] : []),
        ...(tx ? ["--transaction-id", tx] : []),
      );
    const finish = (kind, tx) => aws("rds-data", `${kind}-transaction`, ...auth, "--transaction-id", tx);
    const table = `f1_${randomUUID().replaceAll("-", "")}`,
      owner = `${table}_owned_ck`,
      relation = `public."${table}"`;
    const committed = "a",
      rolledBack = "b",
      open = new Set();
    let creationAttempted = false;

    const rows = async (markers, tx) => {
      const parameters = markers.map((marker, i) => ({ name: `m${i}`, value: { stringValue: marker } }));
      const slots = markers.map((_, i) => `:m${i}`).join(",");
      const result = await sql(
        `SELECT marker,effect FROM ${relation} WHERE marker IN (${slots}) ORDER BY marker`,
        parameters,
        tx,
      );
      return (result.records ?? []).map((row) => ({ marker: value(row[0]), effect: value(row[1]) }));
    };
    const exists = async () => {
      const result = await sql(`SELECT to_regclass('public.${table}')::text`);
      assert.equal(result.records?.length, 1, "relation check returned no data");
      return value(result.records[0][0]) !== null;
    };
    const hasOwner = async () =>
      value(
        (
          await sql(
            "SELECT EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid JOIN pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname='public' AND r.relname=:t AND c.conname=:o)",
            [
              { name: "t", value: { stringValue: table } },
              { name: "o", value: { stringValue: owner } },
            ],
          )
        ).records?.[0]?.[0],
      ) === true;
    const rollbackOpen = async () => {
      for (const tx of open) {
        try {
          await finish("rollback", tx);
          open.delete(tx);
        } catch {}
      }
      if (open.size) throw new Error(`could not confirm rollback of ${open.size} test transaction(s)`);
    };

    try {
      assert.equal(await exists(), false, "generated relation already exists; nothing was dropped");
      t.diagnostic(`Disposable relation ${relation} on writer ${writer}`);
      creationAttempted = true;
      await sql(
        `CREATE TABLE ${relation} (marker text PRIMARY KEY,effect text NOT NULL,CONSTRAINT "${owner}" CHECK(effect IN ('committed','rollback-insert','rollback-update')))`,
      );
      assert.equal(await hasOwner(), true, "unique ownership constraint was not created");

      const commitId = (await aws("rds-data", "begin-transaction", ...db)).transactionId;
      assert.ok(commitId);
      open.add(commitId);
      try {
        assert.equal(
          (
            await sql(
              `INSERT INTO ${relation}(marker,effect) VALUES(:m,'committed')`,
              [{ name: "m", value: { stringValue: committed } }],
              commitId,
            )
          ).numberOfRecordsUpdated,
          1,
        );
      } catch (error) {
        assert.deepEqual(
          await rows([committed], commitId),
          [{ marker: committed, effect: "committed" }],
          `write uncertain (${error.message}); insert was not repeated`,
        );
      }
      assert.deepEqual(await rows([committed]), [], "independent read saw an uncommitted insert");
      try {
        await finish("commit", commitId);
        open.delete(commitId);
      } catch (error) {
        assert.deepEqual(
          await rows([committed]).catch(() => []),
          [{ marker: committed, effect: "committed" }],
          `commit uncertain (${error.message}); no commit or insert was repeated`,
        );
        open.delete(commitId);
      }
      assert.deepEqual(
        await rows([committed]),
        [{ marker: committed, effect: "committed" }],
        "fresh operation did not read the committed marker",
      );

      const rollbackId = (await aws("rds-data", "begin-transaction", ...db)).transactionId;
      assert.ok(rollbackId);
      open.add(rollbackId);
      try {
        assert.equal(
          (
            await sql(
              `INSERT INTO ${relation}(marker,effect) VALUES(:m,'rollback-insert')`,
              [{ name: "m", value: { stringValue: rolledBack } }],
              rollbackId,
            )
          ).numberOfRecordsUpdated,
          1,
        );
      } catch (error) {
        assert.deepEqual(
          await rows([rolledBack], rollbackId),
          [{ marker: rolledBack, effect: "rollback-insert" }],
          `write uncertain (${error.message}); insert was not repeated`,
        );
      }
      try {
        assert.equal(
          (
            await sql(
              `UPDATE ${relation} SET effect='rollback-update' WHERE marker=:m AND effect='committed'`,
              [{ name: "m", value: { stringValue: committed } }],
              rollbackId,
            )
          ).numberOfRecordsUpdated,
          1,
        );
      } catch (error) {
        assert.deepEqual(
          await rows([committed, rolledBack], rollbackId),
          [
            { marker: committed, effect: "rollback-update" },
            { marker: rolledBack, effect: "rollback-insert" },
          ],
          `update uncertain (${error.message}); update was not repeated`,
        );
      }
      assert.deepEqual(
        await rows([committed, rolledBack], rollbackId),
        [
          { marker: committed, effect: "rollback-update" },
          { marker: rolledBack, effect: "rollback-insert" },
        ],
        "rollback transaction must contain both effects",
      );
      assert.deepEqual(
        await rows([committed, rolledBack]),
        [{ marker: committed, effect: "committed" }],
        "independent read saw an uncommitted rollback effect",
      );
      await finish("rollback", rollbackId);
      open.delete(rollbackId);
      assert.deepEqual(
        await rows([committed, rolledBack]),
        [{ marker: committed, effect: "committed" }],
        "fresh read did not confirm rollback",
      );
    } finally {
      let rollbackError;
      try {
        await rollbackOpen();
      } catch (error) {
        rollbackError = error;
      }
      if (rollbackError) {
        t.diagnostic(
          JSON.stringify({
            disposableRelation: `public.${table}`,
            cleanup: "blocked by open transaction; left untouched",
          }),
        );
        throw new Error("could not confirm transaction rollback; disposable relation left untouched");
      }
      if (creationAttempted) {
        let dropError;
        if (await exists()) {
          assert.equal(await hasOwner(), true, "unverified relation left untouched");
          try {
            await sql(`DROP TABLE ${relation}`);
          } catch (error) {
            dropError = error;
          }
        }
        const remains = await exists();
        const ownershipConfirmed = remains && (await hasOwner());
        t.diagnostic(JSON.stringify({ disposableRelation: `public.${table}`, remains, ownershipConfirmed }));
        if (dropError && remains)
          throw new Error(`drop outcome uncertain (${dropError.message}); synthetic relation remains`);
        assert.equal(remains, false, "disposable relation cleanup was not confirmed");
      }
    }
  },
);
