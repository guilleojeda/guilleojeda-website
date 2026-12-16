// Read selected reports as a set. Return only daily counts per language and
// counterpart. Paths, campaigns and raw records stay in the detail query.
import { summarizeQuantity } from "./audience-measurement.cjs";
import { confirmedOwnerPredicate, effectivePublicationLanguage } from "./audience-temporal-attribution.mjs";
const definitions = {
  traffic: ["daily_traffic", "d.views"],
  sessions: ["daily_sessions", "d.sessions", "NULL", "'unassigned'"],
  inbound: ["daily_arrival", "d.sessions", "d.from_surface_id"],
  outbound: ["daily_click", "d.clicks", "d.to_surface_id"],
  email: ["daily_email", "d.verified_clicks", "NULL", "s.lang"],
  emailActivity: ["daily_email", "d.verified_clicks", "NULL", "s.lang"],
  "verified-signups": ["signup_day", "d.value"],
  signups: ["signup_day", "d.value"],
  subscriptionSignups: ["signup_day", "d.value", "NULL", "COALESCE(NULLIF(d.language, 'unassigned'), s.lang)"]
};
const typedObservationKinds = new Set(["postStats", "subscriptionStock", "counterSnapshot"]);
const coverageRank = { complete: 0, partial: 1, unknown: 2 };
function mergeCoverage(left, right) {
  return (coverageRank[right] ?? 2) > (coverageRank[left] ?? 0) ? (right ?? "unknown") : (left ?? "complete");
}

function dailySql(kind, table) {
  const [name, value, peer = "NULL", lang = "d.language"] = definitions[kind] ?? [];
  if (!name) throw new Error(`Unsupported History aggregate kind: ${kind}`);
  const temporalLanguage = ["traffic", "inbound", "outbound"].includes(kind)
    ? effectivePublicationLanguage({ factAlias: "d", publicationAlias: "ap" }) : lang;
  const temporalOwner = confirmedOwnerPredicate({ pathAlias: "p", factAlias: "d", surfaceParam: "s.surface_id",
    publicationParam: "p.publication_id", factPath: kind === "inbound" ? "landing_path" : "path" });
  const temporalJoin = ["traffic", "inbound", "outbound"].includes(kind) ? `
    LEFT JOIN ${table("publication_path")} p ON ${temporalOwner}
    LEFT JOIN ${table("publication")} ap ON ap.id = p.publication_id` : "";
  const selection = `FROM ${table(name)} d JOIN selected s ON s.id = d.report_id
    ${temporalJoin}
    WHERE s.kind = '${kind}' AND d.day BETWEEN CAST(:first AS date) AND CAST(:last AS date)`;
  return `SELECT s.idx, d.day, ${temporalLanguage} AS lang, ${peer}::text AS peer, s.zone, SUM(${value}) AS amount,
      COUNT(*) FILTER (WHERE ${value} IS NULL) AS null_count, COUNT(*) AS selected_count, 'complete'::text AS observation_coverage
    ${selection} GROUP BY 1,2,3,4,5`;
}

// Both the overview and the paged report select the same snapshots. Period
// samples used by Forecast can share a report, but are not lifetime counters.
export function snapshotRule(kind) {
  const stock = kind === "subscriptionStock";
  const metric = stock ? "newsletter-subscribers" : kind === "postStats" ? "content-performance" : "article-views";
  const units = stock ? "('subscriptions', 'subscribers')" : "('views', 'article-views')";
  return {
    subject: stock ? "'stock'::text" : "COALESCE(o.publication_id, o.subject_key, o.id)",
    capture: stock ? "COALESCE(o.as_of, o.period_start::timestamptz, o.observed_at)" : "COALESCE(o.as_of, o.observed_at)",
    predicate: `o.metric = '${metric}' AND o.basis IN ('snapshot', 'cumulative') AND o.unit IN ${units}
      ${stock ? "" : "AND o.publication_id IS NOT NULL"}`
  };
}

function observationSql(kind, table) {
  const { subject, capture, predicate } = snapshotRule(kind);
  const amount = "CASE WHEN o.correction_set THEN o.corrected_value ELSE o.original_value END";
  const language = "COALESCE(o.language, s.lang, 'unassigned')";
  // Each snapshot family is point-in-time evidence. Select one observation per
  // subject at the requested cutoff instead of adding successive captures.
  return `SELECT idx, day, lang, NULL::text AS peer, zone, amount, null_count, selected_count, observation_coverage
    FROM (
      SELECT s.idx, CAST(${capture} AT TIME ZONE s.zone AS date) AS day,
             ${language} AS lang, s.zone, ${amount} AS amount,
             CASE WHEN ${amount} IS NULL THEN 1 ELSE 0 END AS null_count, 1 AS selected_count,
             o.coverage AS observation_coverage,
             row_number() OVER (PARTITION BY s.idx, ${subject}
               ORDER BY ${capture} DESC, o.observed_at DESC, o.id DESC) AS rank
        FROM ${table("observation")} o JOIN selected s ON s.id = o.report_id
       WHERE s.kind = '${kind}' AND o.retired_at IS NULL AND ${predicate}
         AND ${capture} < CAST(:last AS timestamptz) + INTERVAL '1 day'
    ) selected_observations WHERE rank = 1`;
}

function add(a, b) {
  return b == null ? a ?? null : (a ?? 0) + b;
}

export async function loadAggregates({ execute, transactionId, table, groups, range, language = range.language, instant }) {
  const data = new Map();
  const kinds = new Set();
  const reports = [];
  for (const [idx, group] of groups.entries()) {
    const kind = group.reportName;
    if (!Object.hasOwn(definitions, kind) && !typedObservationKinds.has(kind)) continue;
    kinds.add(kind);
    data.set(group, { total: null, daily: new Map(), dailyParts: new Map(), uncertainDays: new Set(), breakdown: {}, breakdownParts: new Map(), breakdownUncertain: new Set(), edges: [], classificationWitnesses: new Set(), unresolvedQuantity: false, quantityUncertain: false,
      observationCoverage: "complete",
      selectedCount: 0, knownSum: null, hasNull: false, unassignedKnownSum: 0, unassignedHasNull: false });
    for (const { id, timeZone, selector } of group.reports) {
    reports.push({ idx, id, kind, zone: timeZone, lang: selector?.language ?? "unassigned", surface_id: group.sourceId });
    }
  }
  await loadVisitors({ execute, transactionId, table, groups, range, language, instant }, data);
  if (!reports.length) return data;
  const branches = [...kinds].flatMap((kind) => typedObservationKinds.has(kind)
    ? [observationSql(kind, table)] : [dailySql(kind, table)])
    .map((branch) => '(' + branch + ')').join(' UNION ALL ');
  // Data API puts a 64 KiB limit on each row and 1 MiB on the whole response.
  // Bound the encoded batches by bytes, including unusually long peer names.
  const sql = `WITH selected AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset(CAST(:selection AS jsonb))
      AS x(idx int, id text, kind text, zone text, lang text, surface_id text)
  ), totals AS (${branches}), packed AS (
    SELECT json_build_array(idx,day,lang,peer,zone,amount,null_count,selected_count,observation_coverage)::text AS row_text
    FROM totals
  ), blocks AS (
    SELECT row_text, SUM(octet_length(row_text)+1) OVER (ORDER BY row_text ROWS UNBOUNDED PRECEDING) / 24000 AS block
    FROM packed
  )
  SELECT '[' || string_agg(row_text, ',') || ']' FROM blocks GROUP BY block ORDER BY block
  LIMIT 20 OFFSET :skip`;
  for (let skip = 0; ; skip += 20) {
    const rows = await execute(transactionId, sql, [
      { name: "selection", value: { stringValue: JSON.stringify(reports) } },
      ...([...kinds].some((kind) => !typedObservationKinds.has(kind)) ? [{ name: "first", value: { stringValue: range.start } }] : []),
      { name: "last", value: { stringValue: range.end } },
      { name: "skip", value: { longValue: skip } }
    ]);
    for (const [block] of rows) {
      for (const [idx, date, lang, peer, timeZone, value, nullCount = 0, selectedCount = 0, observationCoverage = "complete"] of JSON.parse(block)) {
        const group = groups[idx];
        const item = data.get(group);
        const count = Number(selectedCount) || 0;
        const numeric = value == null ? null : Number(value);
        const hasNull = Number(nullCount) > 0 || numeric === null;
        const uncertainUnassigned = lang === "unassigned" && (hasNull || numeric !== 0);
        const quantityUncertain = hasNull;
        const uncertainAmount = quantityUncertain && (value == null || Number(value) === 0);
        const selectedLanguage = language === "all" || language === lang || group.reportName === "sessions";
        const selectedQuantityUncertain = quantityUncertain && (selectedLanguage || (language === "es" || language === "en") && lang === "unassigned");
        if (selectedLanguage && typedObservationKinds.has(group.reportName)) item.observationCoverage = mergeCoverage(item.observationCoverage, observationCoverage);
        const partCoverage = typedObservationKinds.has(group.reportName) ? observationCoverage : "complete";
        if (selectedLanguage) {
          item.selectedCount += count;
          if (numeric !== null) item.knownSum = (item.knownSum ?? 0) + numeric;
          if (hasNull) item.hasNull = true;
        }
        if (lang === "unassigned") {
          if (numeric !== null) item.unassignedKnownSum += numeric;
          if (hasNull) item.unassignedHasNull = true;
        }
        if (uncertainUnassigned && peer != null) item.classificationWitnesses.add(JSON.stringify([String(peer), String(date).slice(0, 10)]));
        item.breakdown[lang] = add(item.breakdown[lang], value);
        const breakdownParts = item.breakdownParts.get(lang) ?? [];
        breakdownParts.push({ selectedCount: count, knownSum: numeric, hasNull,
          unassignedKnownSum: lang === "unassigned" ? numeric ?? 0 : 0,
          unassignedHasNull: lang === "unassigned" && hasNull, language: lang, coverage: partCoverage,
          unit: group.reportName === "traffic" ? "views" : group.reportName === "outbound" ? "clicks" : "sessions" });
        item.breakdownParts.set(lang, breakdownParts);
        if (uncertainAmount) item.breakdownUncertain.add(lang);
        if (uncertainUnassigned) item.unresolvedQuantity = true;
        if (selectedQuantityUncertain) item.quantityUncertain = true;
        if (selectedQuantityUncertain || (language !== "all" && language !== lang && uncertainUnassigned)) item.uncertainDays.add(date);
        const relevantUnassignedWitness = (language === "es" || language === "en") && lang === "unassigned" && (numeric > 0 || hasNull);
        if (language !== "all" && language !== lang && group.reportName !== "sessions" && !relevantUnassignedWitness) continue;
        if (relevantUnassignedWitness) {
          const parts = item.dailyParts.get(date) ?? [];
          parts.push({ selectedCount: 0, knownSum: null, hasNull, unassignedKnownSum: numeric ?? 0,
            unassignedHasNull: hasNull, language, coverage: partCoverage, unit: group.reportName === "traffic" ? "views" : group.reportName === "outbound" ? "clicks" : "sessions" });
          item.dailyParts.set(date, parts);
          continue;
        }
        item.total = add(item.total, value);
        item.daily.set(date, add(item.daily.get(date), uncertainAmount ? null : value));
        const parts = item.dailyParts.get(date) ?? [];
        parts.push({ selectedCount: count, knownSum: numeric, hasNull, unassignedKnownSum: lang === "unassigned" ? numeric ?? 0 : 0,
          unassignedHasNull: lang === "unassigned" && hasNull, language, coverage: partCoverage, unit: group.reportName === "traffic" ? "views" : group.reportName === "outbound" ? "clicks" : "sessions" });
        item.dailyParts.set(date, parts);
        if (group.reportName === "inbound" || group.reportName === "outbound") {
          // Keep raw witnesses with each edge row. The flow projector must
          // summarize a source/destination observation from these fields,
          // rather than infer certainty from a rendered value or parent
          // coverage.
          item.edges.push({ peer, date, language: lang, value, timeZone, quantityUncertain,
            selectedCount: count, knownSum: numeric, hasNull,
            unassignedKnownSum: lang === "unassigned" ? numeric ?? 0 : 0,
            unassignedHasNull: lang === "unassigned" && hasNull });
        }
      }
    }
    if (rows.length < 20) {
      for (const item of data.values()) {
        if (!(item.dailyParts instanceof Map)) continue;
        for (const lang of item.breakdownUncertain ?? []) {
          if (item.breakdown[lang] == null || Number(item.breakdown[lang]) === 0) item.breakdown[lang] = null;
        }
      }
      return data;
    }
  }
}

// GA4 counts users over the requested interval. Even two adjacent daily
// counts cannot determine the count for that pair of days.
async function loadVisitors({ execute, transactionId, table, groups, range, language, instant }, data) {
  const reports = [];
  const labels = ["ga4-new", "ga4-returning", "ga4-unassigned"];
  for (const [idx, group] of groups.entries()) {
    if (group.reportName !== "visitors") continue;
    for (const report of group.reports) reports.push({ idx, id: report.id, zone: report.timeZone });
    data.set(group, { total: null, daily: new Map(), visitors: labels.map(label => ({
      label, report: "visitors", value: null, quantityStatus: "unknown", status: "unknown", reason: "coverage-unknown",
      unit: "users", coverage: "unknown", basis: "period",
      language: null, timeZone: group.reports[0]?.timeZone, start: range.start, end: range.end,
      latest: null
    })) });
  }
  if (!reports.length) return;
  const rows = await execute(transactionId, `
    WITH windows AS (
      SELECT s.idx, o.metric, o.period_start, o.period_end - 1 AS last_day,
        CASE WHEN o.correction_set THEN o.corrected_value ELSE o.original_value END AS amount,
        o.coverage, o.observed_at, s.zone, o.id,
        o.period_start = CAST(:first AS date) AND o.period_end - 1 = CAST(:last AS date) AS exact
      FROM ${table("observation")} o JOIN jsonb_to_recordset(CAST(:selection AS jsonb))
        AS s(idx int, id text, zone text) ON s.id = o.report_id
      WHERE o.retired_at IS NULL AND o.period_start IS NOT NULL AND o.period_end IS NOT NULL
    )
    SELECT DISTINCT ON (idx, metric, exact)
      idx, metric, period_start, last_day, amount, coverage, observed_at, zone
    FROM windows
    ORDER BY idx, metric, exact DESC, last_day DESC, period_start, observed_at DESC, id`, [
    { name: "selection", value: { stringValue: JSON.stringify(reports) } },
    { name: "first", value: { stringValue: range.start } },
    { name: "last", value: { stringValue: range.end } }
  ]);
  for (const [idx, label, start, end, amount, coverage, timestamp, timeZone] of rows) {
    const metric = data.get(groups[idx]).visitors.find(item => item.label === label);
    if (!metric) continue;
    const observedAt = instant(timestamp);
    const rawValue = amount == null ? null : Number(amount);
    const quantity = summarizeQuantity({ selectedCount: 1, knownSum: rawValue, hasNull: rawValue === null,
      unassignedKnownSum: 0, unassignedHasNull: false, language: "all", coverage, unit: "users", absenceEntitled: false });
    const item = { start, end, value: quantity.value, quantityStatus: quantity.quantityStatus,
      status: quantity.quantityStatus, reason: quantity.reasons[0] ?? null, coverage, observedAt, timeZone };
    if (language === "all" && start === range.start && end === range.end) Object.assign(metric, item);
    if (item.value !== null && (!metric.latest || metric.latest.end < end)) metric.latest = item;
  }
}
