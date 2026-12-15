// Read selected reports as a set. Return only daily counts per language and
// counterpart. Paths, campaigns and raw records stay in the detail query.
import { confirmedOwnerPredicate, effectivePublicationLanguage } from "./audience-temporal-attribution.mjs";

const definitions = {
  traffic: ["daily_traffic", "d.views"],
  sessions: ["daily_sessions", "d.sessions", "NULL", "'unassigned'"],
  inbound: ["daily_arrival", "d.sessions", "d.from_surface_id"],
  outbound: ["daily_click", "d.clicks", "d.to_surface_id"],
  email: ["daily_email", "d.verified_clicks", "NULL", "s.lang"],
  "verified-signups": ["signup_day", "d.value"],
  signups: ["signup_day", "d.value"]
};
const factFields = {
  postStats: "webViews", emailActivity: "verifiedClicks", subscriptionSignups: "newSubscriptions",
  subscriptionStock: "activeSubscriptions", counterSnapshot: "views"
};

function dailySql(kind, table) {
  const fact = factFields[kind];
  const [name, value, peer = "NULL", lang = "d.language"] = fact
    ? ["daily_fact", `NULLIF(d.payload->>'${fact}', '')::numeric`, "NULL", "coalesce(d.payload->>'language', s.lang)"]
    : definitions[kind];
  const stock = kind === "subscriptionStock" || kind === "counterSnapshot";
  const subject = kind === "counterSnapshot" ? ", d.payload->>'contentId'" : "";
  // The kind comes only from the fixed list above. All report IDs and
  // selection values travel as parameters, including for the stock lookup.
  const pathColumn = kind === "inbound" ? "d.landing_path" : "d.path";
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
  if (stock) {
    return `SELECT DISTINCT ON (s.idx${subject}) s.idx, d.day, ${temporalLanguage} AS lang,
        NULL::text AS peer, s.zone, ${value} AS amount, 0 AS null_count
      ${selection} ORDER BY s.idx${subject}, d.day DESC, d.fact_key DESC, d.report_id`;
  }
  return `SELECT s.idx, d.day, ${temporalLanguage} AS lang, ${peer}::text AS peer, s.zone, SUM(${value}) AS amount,
      COUNT(*) FILTER (WHERE ${value} IS NULL) AS null_count
    ${selection} GROUP BY 1,2,3,4,5`;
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
    if (!Object.hasOwn(definitions, kind) && !Object.hasOwn(factFields, kind)) continue;
    kinds.add(kind);
    data.set(group, { total: null, daily: new Map(), uncertainDays: new Set(), breakdown: {}, breakdownUncertain: new Set(), edges: [], classificationWitnesses: new Set(), unresolvedQuantity: false, quantityUncertain: false });
    for (const { id, timeZone, selector } of group.reports) {
    reports.push({ idx, id, kind, zone: timeZone, lang: selector?.language ?? "unassigned", surface_id: group.sourceId });
    }
  }
  await loadVisitors({ execute, transactionId, table, groups, range, language, instant }, data);
  if (!reports.length) return data;
  const branches = [...kinds].map((kind) => '(' + dailySql(kind, table) + ')').join(' UNION ALL ');
  // Data API puts a 64 KiB limit on each row and 1 MiB on the whole response.
  // Bound the encoded batches by bytes, including unusually long peer names.
  const sql = `WITH selected AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset(CAST(:selection AS jsonb))
      AS x(idx int, id text, kind text, zone text, lang text, surface_id text)
  ), totals AS (${branches}), packed AS (
    SELECT json_build_array(idx,day,lang,peer,zone,amount,null_count)::text AS row_text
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
      { name: "first", value: { stringValue: range.start } },
      { name: "last", value: { stringValue: range.end } },
      { name: "skip", value: { longValue: skip } }
    ]);
    for (const [block] of rows) {
      for (const [idx, date, lang, peer, timeZone, value, nullCount = 0] of JSON.parse(block)) {
        const group = groups[idx];
        const item = data.get(group);
        const uncertainUnassigned = lang === "unassigned" && (Number(nullCount) > 0 || value == null || Number(value) !== 0);
        const quantityUncertain = Number(nullCount) > 0 || value == null;
        const uncertainAmount = quantityUncertain && (value == null || Number(value) === 0);
        const selectedQuantityUncertain = quantityUncertain && (language === "all" || language === lang);
        if (uncertainUnassigned && peer != null) item.classificationWitnesses.add(JSON.stringify([String(peer), String(date).slice(0, 10)]));
        item.breakdown[lang] = add(item.breakdown[lang], value);
        if (uncertainAmount) item.breakdownUncertain.add(lang);
        if (uncertainUnassigned) item.unresolvedQuantity = true;
        if (selectedQuantityUncertain) item.quantityUncertain = true;
        if (selectedQuantityUncertain || (language !== "all" && language !== lang && uncertainUnassigned)) item.uncertainDays.add(date);
        if (language !== "all" && language !== lang && group.reportName !== "sessions") continue;
        item.total = add(item.total, value);
        item.daily.set(date, add(item.daily.get(date), uncertainAmount ? null : value));
        if (group.reportName === "inbound" || group.reportName === "outbound") {
          item.edges.push({ peer, date, language: lang, value, timeZone, quantityUncertain });
        }
      }
    }
    if (rows.length < 20) {
      for (const item of data.values()) {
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
      label, report: "visitors", value: null, unit: "users", coverage: "unknown", basis: "period",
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
    const item = { start, end, value: amount == null ? null : Number(amount), coverage, observedAt, timeZone };
    if (language === "all" && start === range.start && end === range.end) Object.assign(metric, item);
    if (item.value !== null && (!metric.latest || metric.latest.end < end)) metric.latest = item;
  }
}
