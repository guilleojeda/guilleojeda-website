import test from "node:test";
import assert from "node:assert/strict";
import { acquireReport } from "../infra/audience-measurement-acquisition.cjs";

const scope = {
  surfaceId: "personal-site", provider: "ga4", kind: "visitors", definitionVersion: 1, timeZone: "UTC",
  selector: { hostname: "guilleojeda.com", propertyId: "424203315", timeZone: "UTC", recordedSince: "2026-01-01" }
};

async function visitors(rows, metadata = {}) {
  const report = await acquireReport(scope, "2026-01", {
    env: {}, now: new Date("2026-01-10T12:00:00Z"), readGoogleAccessToken: async () => "fixture",
    fetch: async () => Response.json({
      dimensionHeaders: [{ name: "newVsReturning" }],
      metricHeaders: [{ name: "totalUsers", type: "TYPE_INTEGER" }],
      rowCount: rows.length, metadata: { timeZone: "UTC", ...metadata },
      rows: rows.map(([value, users]) => ({
        dimensionValues: [{ value }], metricValues: [{ value: String(users) }]
      }))
    })
  });
  return Object.fromEntries((report.observations ?? []).map(row => [row.metric, row.value]));
}

test("only a complete GA4 visitor window confirms zero for missing populations", async () => {
  assert.deepEqual(await visitors([["new", 8]]), { "ga4-new": 8, "ga4-returning": 0, "ga4-unassigned": 0 });
  assert.deepEqual(await visitors([]), { "ga4-new": 0, "ga4-returning": 0, "ga4-unassigned": 0 });
  assert.deepEqual(await visitors([["new", 8]], { subjectToThresholding: true }), { "ga4-new": 8 });
  assert.deepEqual(await visitors([], { samplingMetadatas: [{}] }), {});
});
