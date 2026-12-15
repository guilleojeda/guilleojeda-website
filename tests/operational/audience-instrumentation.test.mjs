import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogDataApi } from "../../scripts/audience-catalog.mjs";
import { instrumentationCoverage, instrumentationCoverageSql } from "../../infra/audience-instrumentation.mjs";

const enabled = process.env.RUN_AUDIENCE_MEASUREMENTS_ACCEPTANCE === "1";

function cell(value) {
  if (!value || value.isNull) return null;
  if (value.booleanValue !== undefined) return value.booleanValue;
  if (value.stringValue !== undefined) return value.stringValue;
  return value.longValue ?? value.doubleValue ?? null;
}

const cases = [
  { name: "section boundary", claims: { instrumentation: [{ start: "2026-01-01", end: "2026-02-01", section: "/blog", exhaustive: true }] }, path: "/blog/post", day: "2026-01-05", expected: { covered: true, vetoed: false } },
  { name: "section trailing slash and boundary", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "/blog/", exhaustive: true }], path: "/blogger/post", day: "2026-01-05", expected: { covered: false, vetoed: false } },
  { name: "exact paths only", claims: [{ start: "2026-01-01", end: "2026-02-01", paths: ["/blog/post"], exhaustive: true }], path: "/blog/post/deeper", day: "2026-01-05", expected: { covered: false, vetoed: false } },
  { name: "path trailing slash normalization", claims: [{ start: "2026-01-01", end: "2026-02-01", paths: ["/blog"], exhaustive: true }], path: "/blog/", day: "2026-01-05", expected: { covered: true, vetoed: false } },
  { name: "invalid section falls back to paths", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "", paths: ["/blog"], exhaustive: true }], path: "/blog", day: "2026-01-05", expected: { covered: true, vetoed: false } },
  { name: "invalid input path is unknown", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "/", exhaustive: true }], path: "blog", day: "2026-01-05", expected: { covered: false, vetoed: false } },
  { name: "exhaustive must be a JSON boolean", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "/blog", exhaustive: "true" }], path: "/blog", day: "2026-01-05", expected: { covered: false, vetoed: false } },
  { name: "missing exhaustive is neutral", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "/blog" }], path: "/blog", day: "2026-01-05", expected: { covered: false, vetoed: false } },
  { name: "exception inherits claim dates", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "/", exhaustive: true, exceptions: [{ path: "/blog/post" }] }], path: "/blog/post", day: "2026-01-05", expected: { covered: false, vetoed: true } },
  { name: "dated exception starts later", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "/", exhaustive: true, exceptions: [{ section: "/blog", start: "2026-01-10" }] }], path: "/blog/post", day: "2026-01-05", expected: { covered: true, vetoed: false } },
  { name: "specific positive beats broad veto", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "/", exhaustive: false }, { start: "2026-01-01", end: "2026-02-01", paths: ["/blog/post"], exhaustive: true }], path: "/blog/post", day: "2026-01-05", expected: { covered: true, vetoed: false } },
  { name: "specific exception beats broad positive", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "/", exhaustive: true, exceptions: [{ path: "/blog/post" }] }], path: "/blog/post", day: "2026-01-05", expected: { covered: false, vetoed: true } },
  { name: "path and section exceptions are a union", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "/", exhaustive: true, exceptions: [{ path: "/other", section: "/blog" }] }], path: "/blog/post", day: "2026-01-05", expected: { covered: false, vetoed: true } },
  { name: "parent section exception blocks exact claim", claims: [{ start: "2026-01-01", end: "2026-02-01", paths: ["/blog/a"], exhaustive: true, exceptions: [{ section: "/blog" }] }], path: "/blog/a", day: "2026-01-05", expected: { covered: false, vetoed: true } },
  { name: "equal specificity contradiction blocks", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "/blog", exhaustive: true }, { start: "2026-01-01", end: "2026-02-01", section: "/blog/", exhaustive: false }], path: "/blog/post", day: "2026-01-05", expected: { covered: false, vetoed: true } },
  { name: "unknown path", claims: { instrumentation: [{ start: "2026-01-01", end: "2026-02-01", section: "/other", exhaustive: true }] }, path: "/blog/post", day: "2026-01-05", expected: { covered: false, vetoed: false } },
  { name: "complete zero still needs instrumentation only", claims: [{ start: "2026-01-01", end: "2026-02-01", section: "/blog", exhaustive: true }], path: "/blog/zero", day: "2026-01-05", expected: { covered: true, vetoed: false } },
];

async function sqlCoverage(dataApi, claims, path, day) {
  const transactionId = (await dataApi("BeginTransaction", {})).transactionId;
  try {
    const body = instrumentationCoverageSql({
      qualificationsSql: "CAST(:qualifications AS jsonb)",
      pathSql: "CAST(:path AS text)",
      daySql: "CAST(:day AS date)",
    });
    const result = await dataApi("ExecuteStatement", {
      transactionId,
      sql: `SELECT covered, vetoed, qualifications FROM (${body}) instrumentation_coverage`,
      parameters: [
        { name: "qualifications", value: { stringValue: JSON.stringify(claims) } },
        { name: "path", value: { stringValue: path } },
        { name: "day", value: { stringValue: day } },
      ],
    });
    const row = result.records?.[0] ?? [];
    const rawQualifications = cell(row[2]);
    return { covered: Boolean(cell(row[0])), vetoed: Boolean(cell(row[1])),
      qualifications: rawQualifications ? JSON.parse(rawQualifications) : [] };
  } finally {
    await dataApi("CommitTransaction", { transactionId });
  }
}

test("instrumentation coverage contract matches JS and PostgreSQL", { skip: !enabled, timeout: 600000 }, async () => {
  const dataApi = await createCatalogDataApi();
  for (const item of cases) {
    const expected = instrumentationCoverage(item.claims, item.path, item.day);
    assert.deepEqual(expected, item.expected, `${item.name}: JS contract`);
    const actual = await sqlCoverage(dataApi, item.claims, item.path, item.day);
    assert.deepEqual({ covered: actual.covered, vetoed: actual.vetoed }, expected, `${item.name}: PostgreSQL contract`);
  }
});

test("instrumentation SQL keeps only applicable paths from a large report", { skip: !enabled, timeout: 600000 }, async () => {
  const dataApi = await createCatalogDataApi();
  const claims = { instrumentation: Array.from({ length: 141 }, (_, index) => ({
    start: "2026-01-01", end: "2026-02-01", paths: [`/articles/${index}`], reference: `claim-${index}`, exhaustive: true,
  })) };
  const expected = instrumentationCoverage(claims, "/articles/140", "2026-01-15");
  assert.deepEqual(expected, { covered: true, vetoed: false });
  const actual = await sqlCoverage(dataApi, claims, "/articles/140", "2026-01-15");
  assert.deepEqual({ covered: actual.covered, vetoed: actual.vetoed }, expected);
  assert.equal(actual.qualifications.length, 1, "one path receives one applicable claim, not all 141 report claims");
  assert.equal(actual.qualifications[0].reference, "claim-140");
});
