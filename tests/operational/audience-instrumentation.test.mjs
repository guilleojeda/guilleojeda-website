import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogDataApi } from "../../scripts/audience-catalog.mjs";
import { instrumentationCoverage, instrumentationCoverageExpansionSql, instrumentationCoverageMatchSql, instrumentationCoverageSql } from "../../infra/audience-instrumentation.mjs";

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

async function sqlSetCoverage(dataApi, reports, selections) {
  const transactionId = (await dataApi("BeginTransaction", {})).transactionId;
  try {
    const parameters = [];
    const reportValues = reports.map(({ id, qualifications }, index) => {
      parameters.push({ name: `report_${index}`, value: { stringValue: id } },
        { name: `qualifications_${index}`, value: { stringValue: JSON.stringify(qualifications) } });
      return `(:report_${index}, CAST(:qualifications_${index} AS jsonb))`;
    }).join(",");
    const selectionValues = selections.map(({ reportId, path, day }, index) => {
      parameters.push({ name: `selected_report_${index}`, value: { stringValue: reportId } },
        { name: `selected_path_${index}`, value: { stringValue: path } },
        { name: `selected_day_${index}`, value: { stringValue: day } });
      return `(:selected_report_${index}, CAST(:selected_path_${index} AS text), CAST(:selected_day_${index} AS date))`;
    }).join(",");
    const expansion = instrumentationCoverageExpansionSql({ reportIdSql: "report.report_id", qualificationsSql: "report.qualifications",
      sourceFromSql: "reports report", prefix: "set_instrumentation_" });
    const match = instrumentationCoverageMatchSql({ candidateAlias: "candidate", pathSql: "selected.path", daySql: "selected.day" });
    const sql = `WITH reports(report_id, qualifications) AS (VALUES ${reportValues}),
      selected(report_id, path, day) AS (VALUES ${selectionValues}),
      ${expansion.ctes}, candidate_matches AS (
        SELECT selected.report_id, selected.path, selected.day, candidate.specificity, candidate.blocked, candidate.claim
        FROM selected JOIN ${expansion.candidates} candidate
          ON candidate.report_id = selected.report_id AND ${match}
      ), strengths AS (
        SELECT report_id, path, day, MAX(specificity) AS specificity
        FROM candidate_matches GROUP BY report_id, path, day
      )
      SELECT selected.report_id, selected.path, selected.day,
        COALESCE(bool_and(NOT candidate.blocked) FILTER (WHERE candidate.specificity = strengths.specificity), false) AS covered,
        COALESCE(bool_or(candidate.blocked) FILTER (WHERE candidate.specificity = strengths.specificity), false) AS vetoed,
        COALESCE(jsonb_agg(DISTINCT candidate.claim) FILTER (WHERE candidate.claim IS NOT NULL), '[]'::jsonb) AS qualifications
      FROM selected
      LEFT JOIN strengths ON strengths.report_id = selected.report_id AND strengths.path = selected.path AND strengths.day = selected.day
      LEFT JOIN candidate_matches candidate ON candidate.report_id = selected.report_id AND candidate.path = selected.path AND candidate.day = selected.day
      GROUP BY selected.report_id, selected.path, selected.day, strengths.specificity
      ORDER BY selected.report_id, selected.path, selected.day`;
    const result = await dataApi("ExecuteStatement", { transactionId, sql, parameters });
    return (result.records ?? []).map((row) => ({ reportId: cell(row[0]), path: cell(row[1]), day: cell(row[2]), covered: Boolean(cell(row[3])),
      vetoed: Boolean(cell(row[4])), qualifications: JSON.parse(cell(row[5]) ?? "[]") }));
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

test("set instrumentation expands each shared report once and matches the JS contract", { skip: !enabled, timeout: 600000 }, async () => {
  const dataApi = await createCatalogDataApi();
  const manyPaths = Array.from({ length: 80 }, (_, index) => `/many/${index}`);
  const claims = [
    { start: "2026-01-01", end: "2026-02-01", section: "/", reference: "broad-positive", exhaustive: true },
    { start: "2026-01-01", end: "2026-02-01", section: "/", reference: "broad-veto", exhaustive: false },
    { start: "2026-01-01", end: "2026-02-01", paths: ["/shared/equal"], reference: "equal-positive", exhaustive: true },
    { start: "2026-01-01", end: "2026-02-01", paths: ["/shared/equal"], reference: "equal-veto", exhaustive: false },
    { start: "2026-01-01", end: "2026-02-01", paths: manyPaths, reference: "many-paths", exhaustive: true },
    { start: "2026-01-01", end: "2026-02-01", section: "/shared/specific", reference: "specific-positive", exhaustive: true,
      exceptions: [{ section: "/shared/specific/blocked", start: "2026-01-15", end: "2026-01-20" }] },
  ];
  const selections = [
    { reportId: "shared-report", path: "/shared/equal", day: "2026-01-05" },
    { reportId: "shared-report", path: "/shared/specific", day: "2026-01-05" },
    { reportId: "shared-report", path: "/shared/specific/blocked", day: "2026-01-16" },
    { reportId: "shared-report", path: "/shared/specific/blocked", day: "2026-01-05" },
    { reportId: "shared-report", path: "/many/42", day: "2026-01-05" },
    { reportId: "shared-report", path: "/not-covered", day: "2026-01-05" },
  ];
  const actual = await sqlSetCoverage(dataApi, [{ id: "shared-report", qualifications: { instrumentation: claims } }], selections);
  assert.equal(actual.length, selections.length);
  for (const selection of selections) {
    const row = actual.find((candidate) => candidate.path === selection.path && candidate.day === selection.day);
    const expected = instrumentationCoverage({ instrumentation: claims }, selection.path, selection.day);
    assert.deepEqual({ covered: row.covered, vetoed: row.vetoed }, expected, `${selection.path} ${selection.day}`);
  }
  const references = (path, day) => actual.find((row) => row.path === path && row.day === day).qualifications.map((claim) => claim.reference).sort();
  assert.deepEqual(references("/shared/equal", "2026-01-05"), ["broad-positive", "broad-veto", "equal-positive", "equal-veto"]);
  assert.deepEqual(references("/shared/specific/blocked", "2026-01-16"), ["broad-positive", "broad-veto", "specific-positive"]);
  assert.deepEqual(references("/many/42", "2026-01-05"), ["broad-positive", "broad-veto", "many-paths"]);
});
