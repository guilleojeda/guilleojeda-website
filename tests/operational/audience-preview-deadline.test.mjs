import assert from "node:assert/strict";
import { once } from "node:events";
import { request, Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RDSDataClient } from "@aws-sdk/client-rds-data";
import { STSClient } from "@aws-sdk/client-sts";
import { CALCULATION_VERSION } from "../../infra/audience-calculation-version.mjs";

// This exercises the real server, projectors and CLI client. Only AWS transport
// is simulated. Run separately because this consumes the actual 30 s budget.
test("the preview cancels a stalled projection and closes its transaction before the HTTP deadline",
  { timeout: 36_000 }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "history-preview-"));
    const fixture = join(dir, "public.json");
    const config = "a".repeat(40);
    await writeFile(fixture, JSON.stringify({ schemaVersion: 1, groups: { talks: {
      definitionVersion: 1, basis: "cumulative", collectedAt: "2026-12-12T12:00:00.000Z",
      scopeId: "b".repeat(64), sources: [{ id: "website-inventory", label: "Website inventory" }],
      counts: { all: 0, en: 0, es: 0 }
    } } }));
    const env = {
      AUDIENCE_CATALOG_DATABASE: "audience_catalog_test_deadline",
      AUDIENCE_CATALOG_CLUSTER_ARN: "arn:aws:rds:us-east-1:719535286359:cluster:guilleojeda-audience-aurora-local-test",
      AUDIENCE_CATALOG_SECRET_ARN: "arn:aws:secretsmanager:us-east-1:719535286359:secret:local-test",
      AUDIENCE_PREVIEW_PUBLIC_FIXTURE: fixture,
      AUDIENCE_PREVIEW_PORT: "8765"
    };
    const previous = new Map(Object.keys(env).map((key) => [key, process.env[key]]));
    let server;
    t.after(async () => {
      if (server?.listening) await new Promise((resolve) => server.close(resolve));
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await rm(dir, { recursive: true, force: true });
    });
    Object.assign(process.env, env);
    // Bind an ephemeral loopback port while preserving the preview's Host check.
    const listen = Server.prototype.listen;
    t.mock.method(Server.prototype, "listen", function (_port, host) {
      assert.equal(host, "127.0.0.1");
      server = this;
      return listen.call(this, 0, host);
    });
    t.mock.method(STSClient.prototype, "send", async () => ({ Account: "719535286359" }));
    const events = [];
    t.mock.method(RDSDataClient.prototype, "send", async (command, { abortSignal } = {}) => {
      const { sql, transactionId } = command.input;
      const name = command.constructor.name;
      if (name === "BeginTransactionCommand") return { transactionId: "reader" };
      if (name !== "ExecuteStatementCommand") {
        events.push([name, transactionId, Boolean(abortSignal?.aborted)]);
        return {};
      }
      if (sql.includes("catalog_state")) {
        return { records: [[{ stringValue: config }, { longValue: 17 }, { longValue: 8 },
          { stringValue: "2026-12-12T12:00:00.000Z" }]] };
      }
      if (!/\bfrom\s+\S+\.["]?publication["]?\s/i.test(sql)) return { records: [] };
      events.push(["blocked", transactionId]);
      await new Promise((_, reject) => {
        const abort = () => {
          events.push(["cancelled", transactionId]);
          reject(new DOMException("private projection details", "AbortError"));
        };
        if (!abortSignal) reject(new Error("missing abort signal"));
        else if (abortSignal.aborted) abort();
        else abortSignal.addEventListener("abort", abort, { once: true });
      });
    });
    await import("../../scripts/preview-audience-measurements.mjs");
    if (!server.listening) await once(server, "listening");
    const params = new URLSearchParams({ panel: "publication", dataRevision: "17",
      configRevision: config, calculationVersion: String(CALCULATION_VERSION) });
    const started = performance.now();
    const req = request({ hostname: "127.0.0.1", port: server.address().port,
      headers: { Host: "127.0.0.1:8765" }, path: "/api/audience?" + params,
      signal: AbortSignal.timeout(33_000) });
    const response = once(req, "response");
    req.end();
    const [res] = await response;
    let body = "";
    for await (const chunk of res) body += chunk;
    const elapsed = performance.now() - started;
    t.diagnostic(JSON.stringify({ status: res.statusCode, elapsedMs: elapsed, events }));
    assert.deepEqual(events, [["blocked", "reader"], ["cancelled", "reader"],
      ["RollbackTransactionCommand", "reader", false]]);
    assert.ok(elapsed < 30_000);
    assert.ok(res.statusCode >= 500 && res.statusCode < 600);
    assert.match(res.headers["cache-control"], /no-store/);
    assert.doesNotMatch(body, /private projection details|confirmedReach|up-to-date|database-resuming/i);
  });
