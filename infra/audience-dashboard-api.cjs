const { GetObjectCommand, PutObjectCommand, S3Client } = require("@aws-sdk/client-s3");
const { InvokeCommand, LambdaClient } = require("@aws-sdk/client-lambda");
const { createHash } = require("node:crypto");
const { isValidContentReachGroup, projectConfirmedContentReach } = require("./audience-content-reach.cjs");
const { isRealIsoDate, parsePersonalAnalyticsSelection, personalAnalyticsScopeFingerprint,
  validatePersonalHistory } = require("./personal-analytics.cjs");
const { MAX_OWNER_INPUTS_BYTES, ownerCatalog, sameOwnerInputs, validateOwnerInputs } = require("./audience-owner-inputs.cjs");

const s3 = new S3Client({});
const lambda = new LambdaClient({});
const SITE = "personal-site";
const DEFAULT_ZONE = "America/Argentina/Cordoba";
const MAX_MONTH_BYTES = 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 4 * MAX_MONTH_BYTES;
const KEY_CURRENT = "audience/v1/current.json";
const KEY_HISTORY = "audience/v1/history/personal-site/";
const KEY_INPUT = "_content-stats/inputs.json";
const KEY_PUBLIC = "content-stats/v1/current.json";
const KEY_OWNER_INPUTS = "audience/v1/inputs.json";
const DEFAULT_OWNER_INPUTS_KEY = KEY_OWNER_INPUTS;
const DEFAULT_INPUT_KEY = KEY_INPUT;
const DEFAULT_PUBLIC_KEY = KEY_PUBLIC;
const FAMILIES = ["traffic", "sessions", "inbound", "outbound"];
const LABELS = {
  [SITE]: "guilleojeda.com", "simple-aws": "Simple AWS", "cloudy-things": "Cloudy Things",
  "donde-aprendo-aws": "Dónde Aprendo AWS", "robot-runner": "Robot Runner", "builder-center": "AWS Builder Center",
  "linkedin-articles": "LinkedIn", caylent: "Caylent", "aws-for-engineers": "AWS for Engineers",
  "dev-community": "DEV Community", spainclouds: "SpainClouds", hackernoon: "HackerNoon",
  talks: "Charlas y grabaciones", books: "Libros y curso", search: "Buscadores",
  direct: "Tráfico directo", "unknown-referral": "Otros orígenes", "other-external": "Otros sitios"
};

function addDays(date, count) {
  return new Date(Date.parse(date + "T00:00:00Z") + count * 86400000).toISOString().slice(0, 10);
}

function dateInZone(now, timeZone) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function monthKeys(start, end) {
  const months = [];
  const date = new Date(start.slice(0, 7) + "-01T00:00:00Z");
  while (months.length <= 12) {
    const month = date.toISOString().slice(0, 7);
    months.push(month);
    if (month === end.slice(0, 7)) break;
    date.setUTCMonth(date.getUTCMonth() + 1);
  }
  return months;
}

function requestRange(event) {
  const query = event.queryStringParameters ?? {};
  const raw = new URLSearchParams(event.rawQueryString ?? "");
  if (Object.keys(query).some((key) => !["start", "end", "language"].includes(key)) ||
      [...raw.keys()].some((key) => raw.getAll(key).length !== 1 || !["start", "end", "language"].includes(key))) return null;
  const language = query.language ?? "all";
  const hasBounds = Object.hasOwn(query, "start") || Object.hasOwn(query, "end");
  if (!["all", "en", "es"].includes(language)) return null;
  if (!hasBounds) return { language };
  if (!isRealIsoDate(query.start) || !isRealIsoDate(query.end) || query.start > query.end ||
      monthKeys(query.start, query.end).length > 12) return null;
  return { start: query.start, end: query.end, language };
}

function envKey(name, fallback) {
  const value = process.env[name];
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function requestHeader(event, name) {
  const headers = event?.headers ?? {};
  const expected = name.toLowerCase();
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === expected);
  return entry?.[1];
}

function requestBody(event) {
  if (event?.body === undefined || event.body === null) return null;
  if (typeof event.body !== "string") return null;
  if (event.isBase64Encoded === true) {
    try { return Buffer.from(event.body, "base64").toString("utf8"); } catch { return null; }
  }
  return event.body;
}

function parseJsonBody(event, { requireHash = true } = {}) {
  const body = requestBody(event);
  if (body === null || Buffer.byteLength(body, "utf8") > MAX_OWNER_INPUTS_BYTES) return null;
  const contentType = requestHeader(event, "content-type");
  if (typeof contentType !== "string" || !/^application\/json(?:\s*;|$)/i.test(contentType)) return null;
  if (requireHash) {
    const supplied = requestHeader(event, "x-amz-content-sha256");
    const expected = createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex");
    if (typeof supplied !== "string" || !/^[a-f0-9]{64}$/.test(supplied) || supplied !== expected) return null;
  }
  try {
    return { body, value: JSON.parse(body) };
  } catch {
    return null;
  }
}

function exactOrigin(event) {
  const origin = process.env.AUDIENCE_ORIGIN;
  return typeof origin === "string" && origin.length > 0 && requestHeader(event, "origin") === origin;
}

function completedRange(query, selection, now) {
  if (query.start) return query;
  const today = dateInZone(now, selection?.timeZone ?? DEFAULT_ZONE);
  const end = addDays(today, -3);
  return { start: addDays(end, -29), end, language: query.language };
}

async function readObject(bucket, key, byteLimit, abortSignal) {
  try {
    const item = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal });
    if (item.ContentLength > byteLimit) {
      item.Body?.destroy?.();
      return { status: "too-large" };
    }
    let source;
    if (typeof item.Body[Symbol.asyncIterator] === "function") {
      const chunks = [];
      let size = 0;
      for await (const chunk of item.Body) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > byteLimit) return { status: "too-large" };
        chunks.push(bytes);
      }
      source = Buffer.concat(chunks).toString("utf8");
    } else {
      source = await item.Body.transformToString();
      if (Buffer.byteLength(source) > byteLimit) return { status: "too-large" };
    }
    return {
      status: "read", value: JSON.parse(source), etag: item.ETag,
      modifiedAt: item.LastModified?.toISOString()
    };
  } catch (error) {
    return { status: error?.name === "NoSuchKey" || error?.Code === "NoSuchKey"
      ? "missing" : "unavailable" };
  }
}

function publishedSummary(object) {
  if (object.status !== "read" || object.value?.schemaVersion !== 1) return null;
  const contentReach = object.value.groups?.contentReach;
  if (!isValidContentReachGroup(contentReach)) return null;
  return { groups: { contentReach }, etag: object.etag, publishedAt: object.modifiedAt };
}

function comparePublication(input, current, published, now, { ownerInput, publishedBuilder } = {}) {
  let status = "unverified";
  const publishedAt = published?.publishedAt;
  const currentAt = current.value?.updatedAt;
  if (input.status === "read" && current.status === "read" && published) {
    try {
      const expected = projectConfirmedContentReach(input.value, current.value, published.groups.contentReach, now,
        { ownerInput, publishedBuilder });
      if (expected) status = expected.status;
    } catch {
      // Private comparison must not suppress the last confirmed public summary.
    }
  }
  return { status, currentAt, publishedAt };
}

function includedLanguage(language, range) {
  return range.language === "all" || language === range.language;
}

function includedDate(date, range) {
  return date >= range.start && date <= range.end;
}

function coverageStatus(coverage, totalDays) {
  if (coverage.size === 0) return "unknown";
  return coverage.size === totalDays && [...coverage.values()].every((status) => status === "complete")
    ? "complete" : "partial";
}

function reportFacts(months, kind, range) {
  const rows = [];
  const coverage = new Map();
  const receipt = [];
  for (const { month, object } of months) {
    if (object.status !== "read") {
      receipt.push({ month, status: object.status });
      continue;
    }
    const report = object.value.reports[kind];
    if (!report || report.status === "unknown") {
      receipt.push({ month, status: "unavailable" });
      continue;
    }
    const start = report.startDate < range.start ? range.start : report.startDate;
    const end = report.endDate > range.end ? range.end : report.endDate;
    const partialDays = new Set(report.partialDays ?? []);
    for (let day = start; day <= end; day = addDays(day, 1)) {
      coverage.set(day, partialDays.has(day) ? "partial" : report.status);
      if (day === end) break;
    }
    for (const row of report.rows) {
      if (includedDate(row.date, range) && coverage.has(row.date) && includedLanguage(row.language, range)) rows.push(row);
    }
    receipt.push({ month, status: report.status, startDate: report.startDate, endDate: report.endDate,
      observedAt: report.observedAt, partialDays: report.partialDays, qualifications: report.qualifications });
  }
  const days = (Date.parse(range.end) - Date.parse(range.start)) / 86400000 + 1;
  return {
    rows, days: coverage,
    status: coverageStatus(coverage, days), receipt
  };
}

function sumBy(rows, key, metric) {
  const totals = new Map();
  for (const row of rows) {
    const category = key(row);
    totals.set(category, (totals.get(category) ?? 0) + row[metric]);
  }
  return totals;
}

function directEdges(facts, range, inbound) {
  const edges = new Map();
  const unit = inbound ? "sessions" : "clicks";
  const field = inbound ? "sourceId" : "destinationId";
  for (const row of facts.rows) {
    const idFromRow = row[field] === "linkedin" ? "linkedin-articles" : row[field];
    const other = Object.hasOwn(LABELS, idFromRow) ? idFromRow : inbound ? "unknown-referral" : "other-external";
    const id = [other, row.language].join(":");
    if (!edges.has(id)) edges.set(id, {
      source: inbound ? other : SITE, destination: inbound ? SITE : other,
      value: 0, unit, language: row.language, basis: "observed",
      coverage: facts.status, start: range.start, end: range.end, observations: []
    });
    const edge = edges.get(id);
    edge.value += row[unit];
    if (inbound) {
      const entry = edge.observations.find((value) => value.medium === row.medium && value.campaign === row.campaign);
      if (entry) entry.value += row.sessions;
      else if (edge.observations.length < 20) edge.observations.push({ medium: row.medium, campaign: row.campaign, value: row.sessions });
    }
  }
  return [...edges.values()];
}

function indirectEdges(inbound, outbound, facts, range) {
  const sessions = facts.sessions.rows.reduce((sum, row) => sum + row.sessions, 0);
  const incoming = sumBy(inbound, ({ source }) => source, "value");
  const outgoing = sumBy(outbound, ({ destination }) => destination, "value");
  const incomingTotal = [...incoming.values()].reduce((sum, value) => sum + value, 0);
  const canEstimate = range.language === "all" && Number.isSafeInteger(sessions) && sessions > 0 &&
    incomingTotal <= sessions && [facts.inbound, facts.outbound, facts.sessions]
      .every(({ status }) => status === "complete");
  return [...incoming].flatMap(([source, incomingSessions]) => [...outgoing].map(([destination, clicks]) => {
    const available = canEstimate && Number.isSafeInteger(clicks);
    const rate = available ? clicks / sessions : null;
    return {
      source, destination, via: SITE, value: available ? incomingSessions * rate : null,
      unit: "clicks", basis: "estimated", language: range.language,
      start: range.start, end: range.end, status: available ? "estimated" : "unknown",
      denominator: facts.sessions.status === "complete" && range.language === "all" ? sessions : null, rate,
      assumption: available ? "site-average-clicks-per-session" : "missing-compatible-cohort"
    };
  }));
}

function dailySeries(facts, range) {
  const metrics = [
    ["views", facts.traffic, "views"],
    ["sessions", range.language === "all" ? facts.sessions : facts.inbound, "sessions"],
    ["clicks", facts.outbound, "clicks"]
  ].map(([key, report, unit]) => [key, report, sumBy(report.rows, ({ date }) => date, unit)]);
  const result = [];
  for (let date = range.start; date <= range.end; date = addDays(date, 1)) {
    const row = { date, coverage: {} };
    for (const [unit, report, sums] of metrics) {
      const coverage = report.days.get(date) ?? "unknown";
      row.coverage[unit] = coverage;
      row[unit] = sums.get(date) ?? (coverage === "complete" ? 0 : null);
    }
    result.push(row);
    if (date === range.end) break;
  }
  return result;
}

function graphNodes(publicObject, series, coverage, range) {
  const groups = publicObject.status === "read" ? publicObject.value?.groups : null;
  const reach = groups?.contentReach?.results?.find((row) => row.period === "total" && row.language === range.language);
  const searchRecords = range.language === "es" ? [] : Object.entries(groups?.articleSearchClicks?.records ?? {})
    .filter(([, row]) => row?.publication?.id === "simple-aws" && row.publication.language === "en" &&
      Number.isSafeInteger(row.clicks) && row.clicks >= 0 &&
      isRealIsoDate(row.startDate) && isRealIsoDate(row.endDate) && row.startDate <= row.endDate);
  const search = searchRecords.find(([, row]) => row.startDate === range.start && row.endDate === range.end)?.[1];
  const searchContext = search || searchRecords.find(([period]) => period === "30d")?.[1] || searchRecords[0]?.[1];
  const nodes = Object.entries(LABELS).map(([id, label]) => {
    const metrics = (reach?.contributions ?? []).filter((row) => row.sourceId === id)
      .map((row) => ({
        label: "Vistas de artículos", value: row.views, unit: "views", language: row.language,
        category: "consumption", coverage: row.views === null ? "unknown" : row.partial ? "partial" : "complete",
        start: row.startDate, end: row.endDate, observedAt: row.observedAt
      }));
    if (id === SITE) {
      for (const [name, unit, family] of [["Vistas del sitio", "views", "traffic"],
        ["Sesiones", "sessions", range.language === "all" ? "sessions" : "inbound"],
        ["Clics externos", "clicks", "outbound"]]) {
        const values = series.map((day) => day[unit]).filter(Number.isFinite);
        metrics.push({ label: name, value: values.length ? values.reduce((sum, value) => sum + value, 0) : null,
          unit, category: unit === "views" ? "consumption" : "traffic", coverage: coverage[family], ...range });
      }
    }
    if (id === "simple-aws" && range.language !== "es" && groups?.newsletter?.publication?.id === id &&
        groups.newsletter.publication.language === "en" && Number.isSafeInteger(groups.newsletter.subscribers) &&
        groups.newsletter.subscribers >= 0) {
      metrics.push({ label: "Suscripciones activas", value: groups.newsletter.subscribers, unit: "subscriptions",
        category: "growth", language: "en", coverage: "complete", observedAt: groups.newsletter.collectedAt });
    }
    if (id === "simple-aws" && searchContext) {
      metrics.push({ label: "Clics desde Google Search", value: searchContext.clicks, unit: "clicks",
        category: "traffic", language: "en", coverage: "complete", start: searchContext.startDate,
        end: searchContext.endDate, timeZone: searchContext.timeZone, observedAt: searchContext.collectedAt });
    }
    return { id, label, metrics };
  });
  return { nodes, searchClick: search ? {
    source: "search", destination: "simple-aws", value: search.clicks, unit: "clicks", language: "en",
    basis: "observed", coverage: "complete", start: range.start, end: range.end, report: "search-console",
    timeZone: search.timeZone, observedAt: search.collectedAt
  } : null };
}

function respond(statusCode, payload, method, metadata = {}) {
  const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (metadata.etag) headers.ETag = metadata.etag;
  if (metadata.modifiedAt) headers["Last-Modified"] = new Date(metadata.modifiedAt).toUTCString();
  if (statusCode === 405) headers.Allow = "GET, HEAD";
  return { statusCode, headers, body: method === "HEAD" ? "" : JSON.stringify(payload) };
}

function statusResponse(status, method) {
  if (status === "missing") return respond(404, { error: "not-found" }, method);
  if (status === "too-large") return respond(413, { error: "object-too-large" }, method);
  return respond(503, { error: "private-data-unavailable" }, method);
}

function ownerDescriptor(record) {
  if (record.status !== "read") return { status: record.status };
  return { status: "read", value: record.value };
}

function ownerConfiguration(input) {
  return {
    curated: input?.value?.curated,
    audienceReach: input?.value?.audienceReach
  };
}

async function readOwnerInput(bucket, key, protectedInput, abortSignal, { allowHistorical = true } = {}) {
  const record = await readObject(bucket, key, MAX_OWNER_INPUTS_BYTES, abortSignal);
  if (record.status !== "read") return record;
  try {
    validateOwnerInputs(record.value, { ...ownerConfiguration(protectedInput), allowHistorical }, new Date());
    return record;
  } catch {
    return { status: "unavailable" };
  }
}

function ownerPayload(owner, configuration) {
  return {
    input: owner.value,
    etag: owner.etag,
    catalog: ownerCatalog(configuration)
  };
}

function isPreconditionFailure(error) {
  return ["PreconditionFailed", "ConditionalRequestConflict"].includes(error?.name) ||
    ["PreconditionFailed", "ConditionalRequestConflict"].includes(error?.Code) ||
    [409, 412].includes(error?.$metadata?.httpStatusCode);
}

async function handleOwnerInputs(event, method, bucket, protectedBucket, abortSignal) {
  const key = envKey("AUDIENCE_INPUTS_KEY", DEFAULT_OWNER_INPUTS_KEY);
  const protectedKey = envKey("AUDIENCE_INPUT_KEY", DEFAULT_INPUT_KEY);
  const protectedInput = await readObject(protectedBucket, protectedKey, MAX_SNAPSHOT_BYTES, abortSignal);
  if (protectedInput.status !== "read") return statusResponse(protectedInput.status, method);
  const owner = method === "GET" || method === "HEAD"
    ? await readOwnerInput(bucket, key, protectedInput, abortSignal)
    : { status: "missing" };

  if (method === "GET" || method === "HEAD") {
    if (owner.status !== "read") return statusResponse(owner.status, method);
    return respond(200, ownerPayload(owner, ownerConfiguration(protectedInput)), method, owner);
  }
  if (method !== "PUT") return respond(405, { error: "method-not-allowed" }, method);
  if (!exactOrigin(event)) return respond(403, { error: "origin-not-allowed" }, method);
  const parsed = parseJsonBody(event);
  if (!parsed || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
    return respond(400, { error: "invalid-json" }, method);
  }
  try {
    validateOwnerInputs(parsed.value, ownerConfiguration(protectedInput));
  } catch {
    return respond(400, { error: "invalid-owner-inputs" }, method);
  }

  const ifMatch = requestHeader(event, "if-match");
  const ifNoneMatch = requestHeader(event, "if-none-match");
  if ((ifMatch === undefined) === (ifNoneMatch === undefined)) {
    return respond(400, { error: "invalid-precondition" }, method);
  }
  if (ifNoneMatch !== undefined && ifNoneMatch !== "*") return respond(400, { error: "invalid-precondition" }, method);
  if (ifMatch !== undefined && (!/^"[^"\r\n]+"$/.test(ifMatch) || ifMatch.startsWith("W/"))) {
    return respond(400, { error: "invalid-precondition" }, method);
  }

  const putInput = {
    Bucket: bucket,
    Key: key,
    Body: parsed.body,
    ContentType: "application/json",
    ...(ifMatch === undefined ? { IfNoneMatch: "*" } : { IfMatch: ifMatch })
  };
  try {
    const result = await s3.send(new PutObjectCommand(putInput), { abortSignal });
    const etag = result?.ETag;
    if (typeof etag !== "string" || !/^"[^"\r\n]+"$/.test(etag)) throw new Error("Missing write ETag");
    return respond(200, ownerPayload({ value: parsed.value, etag }, ownerConfiguration(protectedInput)), method,
      { etag, modifiedAt: new Date().toISOString() });
  } catch (error) {
    if (isPreconditionFailure(error)) return respond(409, { error: "conflict" }, method);
    // A network/transport failure after S3 may have committed the object.  A
    // single exact readback confirms that result; it never retries the write.
    const readback = await readOwnerInput(bucket, key, protectedInput, abortSignal);
    if (readback.status === "read" && sameOwnerInputs(readback.value, parsed.value)) {
      return respond(200, ownerPayload(readback, ownerConfiguration(protectedInput)), method, readback);
    }
    if (readback.status === "read") return respond(409, { error: "write-not-confirmed" }, method);
    return respond(503, { error: "write-not-confirmed" }, method);
  }
}

async function handlePublish(event, method) {
  if (method !== "POST") return respond(405, { error: "method-not-allowed" }, method);
  if (!exactOrigin(event)) return respond(403, { error: "origin-not-allowed" }, method);
  const parsed = parseJsonBody(event);
  if (!parsed || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) ||
      Object.keys(parsed.value).length !== 0) return respond(400, { error: "invalid-publish-request" }, method);
  const functionName = process.env.AUDIENCE_COLLECTOR_ARN;
  if (typeof functionName !== "string" || functionName.length === 0) return respond(503, { error: "publisher-unavailable" }, method);
  try {
    const result = await lambda.send(new InvokeCommand({
      FunctionName: functionName,
      InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify({ action: "publish" }), "utf8")
    }));
    if (result?.StatusCode !== undefined && result.StatusCode !== 202) {
      return respond(503, { error: "publisher-unavailable" }, method);
    }
    return respond(202, { status: "accepted" }, method);
  } catch {
    return respond(503, { error: "publisher-unavailable" }, method);
  }
}

async function handler(event) {
  const path = event?.rawPath;
  const method = event?.requestContext?.http?.method;
  const privateBucket = process.env.AUDIENCE_DATA_BUCKET;
  const siteBucket = process.env.STATS_BUCKET;
  const abortSignal = AbortSignal.timeout(20_000);
  if (path === "/api/audience/inputs") {
    if (!["GET", "HEAD", "PUT"].includes(method)) return respond(405, { error: "method-not-allowed" }, method);
    return handleOwnerInputs(event, method, privateBucket, siteBucket, abortSignal);
  }
  if (path === "/api/audience/publish") return handlePublish(event, method);
  if (path !== "/api/audience") return respond(404, { error: "route-not-found" }, method);
  if (method !== "GET" && method !== "HEAD") return respond(405, { error: "method-not-allowed" }, method);
  const query = requestRange(event);
  if (!query) return respond(400, { error: "invalid-date-range-or-language" }, method);

  const currentKey = envKey("AUDIENCE_CURRENT_KEY", KEY_CURRENT);
  const historyPrefix = envKey("AUDIENCE_HISTORY_PREFIX", KEY_HISTORY);
  const inputKey = envKey("AUDIENCE_INPUT_KEY", KEY_INPUT);
  const publicKey = envKey("AUDIENCE_PUBLIC_KEY", KEY_PUBLIC);
  if (method === "HEAD") {
    const current = await readObject(privateBucket, currentKey, MAX_SNAPSHOT_BYTES, abortSignal);
    return respond(200, null, method, current);
  }
  const [input, current, publicObject] = await Promise.all([
    readObject(siteBucket, inputKey, MAX_SNAPSHOT_BYTES, abortSignal),
    readObject(privateBucket, currentKey, MAX_SNAPSHOT_BYTES, abortSignal),
    readObject(siteBucket, publicKey, MAX_SNAPSHOT_BYTES, abortSignal)
  ]);

  const readsOwnerInputs = input.status === "read" && input.value?.schemaVersion === 14 &&
    input.value?.audienceReach !== undefined;
  const ownerInputRecord = readsOwnerInputs
    ? await readOwnerInput(privateBucket, envKey("AUDIENCE_INPUTS_KEY", DEFAULT_OWNER_INPUTS_KEY), input, abortSignal)
    : { status: "missing" };
  const ownerInput = readsOwnerInputs ? ownerDescriptor(ownerInputRecord) : undefined;

  let selection;
  try {
    selection = parsePersonalAnalyticsSelection(input.value?.personalAnalytics);
  } catch {
    // An absent or invalid selector gives no confirmed history scope.
  }
  const scopeId = selection && personalAnalyticsScopeFingerprint(selection);
  const now = new Date();
  const range = completedRange(query, selection, now);
  const keys = monthKeys(range.start, range.end);
  const months = [];
  for (let offset = 0; offset < keys.length; offset += 3) {
    const batch = await Promise.all(keys.slice(offset, offset + 3).map(async (month) => {
      const object = await readObject(privateBucket, historyPrefix + month + ".json", MAX_MONTH_BYTES, abortSignal);
      if (object.status === "read") {
        if (!scopeId || object.value?.scopeId !== scopeId) object.status = "incompatible";
        else if (object.value.timeZone !== selection.timeZone || !validatePersonalHistory(object.value, month)) object.status = "unavailable";
      }
      return { month, object };
    }));
    months.push(...batch);
  }
  const facts = Object.fromEntries(FAMILIES.map((kind) => [kind, reportFacts(months, kind, range)]));
  const coverage = Object.fromEntries(FAMILIES.map((kind) => [kind, facts[kind].status]));
  const inbound = directEdges(facts.inbound, range, true);
  const outbound = directEdges(facts.outbound, range, false);
  const series = dailySeries(facts, range);
  const { nodes, searchClick } = graphNodes(publicObject, series, coverage, range);
  const edges = [...inbound, ...outbound, ...(searchClick ? [searchClick] : [])];
  const publicSummary = publishedSummary(publicObject);
  const publishedBuilder = publicObject.status === "read" ? publicObject.value?.groups?.builderArticleViews : undefined;

  return respond(200, {
    range, coverage, series, graph: { nodes, edges, indirect: indirectEdges(inbound, outbound, facts, range) },
    publicSummary, publicComparison: comparePublication(input, current, publicSummary, now,
      { ownerInput, publishedBuilder }),
    versions: {
      input: { etag: input.etag, updatedAt: input.modifiedAt, status: input.status },
      ownerInputs: readsOwnerInputs
        ? { etag: ownerInputRecord.etag, updatedAt: ownerInputRecord.modifiedAt, status: ownerInputRecord.status }
        : undefined,
      current: { etag: current.etag, updatedAt: current.modifiedAt, status: current.status },
      months: months.map(({ month, object }) => ({ month, status: object.status, etag: object.etag, updatedAt: object.modifiedAt })),
      reports: Object.fromEntries(FAMILIES.map((kind) => [kind, facts[kind].receipt]))
    }
  }, method, current);
}

module.exports = { handler };
