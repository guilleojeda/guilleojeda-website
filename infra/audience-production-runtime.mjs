import reach from "./audience-content-reach.cjs";
import { acquireLiveArticleReachReports, buildArticleReachReports, buildLiveArticleReachRequest } from "./audience-article-reach-acquisition.mjs";
import { createHash } from "node:crypto";
import { publishAudienceMeasurements } from "./audience-measurements.cjs";
import { S3Client } from "@aws-sdk/client-s3";
import * as rds from "@aws-sdk/client-rds-data";

import { createNewsletterAcquirer, newsletterPublicScopes, newsletterPublicSliceKeys } from "./audience-newsletter-acquisition.mjs";
import { runCatalogStore } from "./audience-catalog-store.mjs";
import { runMeasurementStore } from "./audience-measurement-store.mjs";
import { AUDIENCE_REGION, resolveCollectorTarget, resolvePublicationTarget } from "./audience-target.mjs";


const AWS_OPTIONS = { region: AUDIENCE_REGION, maxAttempts: 1, ignoreConfiguredEndpointUrls: true };
const OPERATIONS = Object.freeze({
  BeginTransaction: rds.BeginTransactionCommand,
  BatchExecuteStatement: rds.BatchExecuteStatementCommand,
  ExecuteStatement: rds.ExecuteStatementCommand,
  CommitTransaction: rds.CommitTransactionCommand,
  RollbackTransaction: rds.RollbackTransactionCommand
});

function failure(code, message, cause) {
  const error = new Error(message ?? code, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validText(value) {
  return typeof value === "string" && value.trim() !== "";
}

function target(env) {
  const collector = resolveCollectorTarget(env);
  if (!collector) throw failure("AUDIENCE_DATABASE_CONFIGURATION_INVALID");
  return { database: collector.database, resourceArn: collector.resourceArn, secretArn: collector.secretArn };
}

function statementInput(destination, operation, params) {
  const input = { ...params, resourceArn: destination.resourceArn, secretArn: destination.secretArn };
  if (operation === "CommitTransaction" || operation === "RollbackTransaction") delete input.database;
  else input.database = destination.database;
  return input;
}

function isResumeError(error) {
  return error?.name === "DatabaseResumingException";
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Build the same Data API boundary used by the operator CLI. Lambda does not
 * need STS account discovery because its stack owns the exact ARNs, but it
 * still validates the account, region, database and credential shapes before
 * opening a request.
 */
export function createProductionDataApi(env = process.env, { client } = {}) {
  const destination = target(env);
  const dataClient = client ?? new rds.RDSDataClient(AWS_OPTIONS);
  return async function dataApi(operation, params = {}, { abortSignal } = {}) {
    const Command = OPERATIONS[operation];
    if (!Command) throw failure("AUDIENCE_DATABASE_OPERATION_INVALID");
    const input = statementInput(destination, operation, params);
    if (abortSignal) return dataClient.send(new Command(input), { abortSignal });
    const deadline = performance.now() + 90_000;
    let delay = 500;
    for (;;) {
      try {
        return await dataClient.send(new Command(input), { abortSignal: AbortSignal.timeout(30_000) });
      } catch (error) {
        if (!isResumeError(error) || performance.now() + delay >= deadline) throw error;
        await sleep(delay);
        delay = Math.min(delay * 2, 5_000);
      }
    }
  };
}

function measurementSettings(status) {
  const rows = status?.references?.measurement ?? [];
  const row = rows.find((item) => item?.id === "settings") ?? rows[0];
  const value = row?.payload ?? row;
  if (!isObject(value)) throw failure("AUDIENCE_MEASUREMENT_CONFIGURATION_INVALID");
  const selectors = isObject(value.selectors) ? value.selectors : value;
  return { ...value, ...selectors, selectors };
}

function scope(surfaceId, provider, kind, selector = {}, timeZone = "UTC") {
  return { surfaceId, provider, kind, definitionVersion: 1, timeZone, selector: structuredClone(selector) };
}

function ga4Scopes(surfaceId, selector) {
  if (!isObject(selector)) return [];
  const kinds = surfaceId === "personal-site"
    ? ["traffic", "sessions", "inbound", "outbound", "visitors"]
    : ["traffic", "sessions", "inbound", "outbound"];
  return kinds.map((kind) =>
    scope(surfaceId, "ga4", kind, selector, selector.timeZone));
}

function measurementScopes(settings, requestedSource = null, references = {}) {
  const selectors = settings.selectors ?? settings;
  const scopes = [];
  const add = (surface, value) => {
    if (requestedSource === null || requestedSource === surface) scopes.push(...ga4Scopes(surface, value));
  };
  add("personal-site", selectors.personalAnalytics);
  for (const surface of ["donde-aprendo-aws", "robot-runner", "simple-aws", "cloudy-things", "aws-for-engineers"]) {
    add(surface, selectors.audienceHistory?.[surface]?.ga4);
  }

  // These selectors feed the public statistics families. They are separate
  // report identities from the private history selectors even when both use
  // the same provider property.
  if ((requestedSource === null || requestedSource === "simple-aws") && isObject(selectors.analytics)) {
    scopes.push(scope("simple-aws", "ga4", "articleViews", selectors.analytics, selectors.analytics.timeZone));
  }
  if ((requestedSource === null || requestedSource === "donde-aprendo-aws") && isObject(selectors.directoryAnalytics)) {
    scopes.push(scope("donde-aprendo-aws", "ga4", "directoryViews", selectors.directoryAnalytics, selectors.directoryAnalytics.timeZone));
    if (selectors.directoryAnalytics.outboundClicks === true) {
      scopes.push(scope("donde-aprendo-aws", "ga4", "directoryOutboundClicks", selectors.directoryAnalytics, selectors.directoryAnalytics.timeZone));
    }
  }
  if ((requestedSource === null || requestedSource === "simple-aws") && isObject(selectors.searchConsole)) {
    scopes.push(scope("simple-aws", "search-console", "articleSearchClicks", selectors.searchConsole, "America/Los_Angeles"));
  }

  const history = selectors.audienceHistory ?? {};
  if ((requestedSource === null || requestedSource === "donde-aprendo-aws") && history["donde-aprendo-aws"]?.signups === true) {
    // Match the imported series so a refresh replaces the same month.
    scopes.push(scope("donde-aprendo-aws", "donde-aprendo-aws", "verified-signups", {
      source: "donde-aprendo-aws", report: "verified-signups"
    }));
  }
  if ((requestedSource === null || requestedSource === "robot-runner") && history["robot-runner"]?.product === true) {
    scopes.push(scope("robot-runner", "robot-api", "robot-product"));
  }
  if ((requestedSource === null || requestedSource === "simple-aws") && history["simple-aws"]?.beehiiv === true) {
    const newsletter = selectors.newsletter;
    if (isObject(newsletter)) {
      for (const kind of ["subscriptionStock", "emailActivity", "subscriptionSignups", "postStats"]) {
        scopes.push(scope("simple-aws", "beehiiv", kind,
          { publicationId: newsletter.publicationId, language: newsletter.language }, "UTC"));
      }
    }
  }
  if ((requestedSource === null || requestedSource === "cloudy-things") && history["cloudy-things"]?.hashnode === true) {
    const source = (settings.sources ?? []).find((item) => item?.id === "cloudy-things");
    scopes.push(scope("cloudy-things", "hashnode", "counterSnapshot", {
      authorName: source?.selector?.authorName ?? source?.authorName ?? "Guillermo Ojeda",
      language: source?.language ?? source?.selector?.language ?? "en"
    }));
  }
  if (requestedSource === null || requestedSource === "youtube") {
    const recordings = Array.isArray(settings.audienceReach?.recordings) ? settings.audienceReach.recordings
      : Array.isArray(references.recordings) ? references.recordings : [];
    if (recordings.length > 0) {
      scopes.push(scope("youtube", "youtube", "recordings", {
        videoIds: recordings.map((item) => item.videoId),
        recordings: recordings.map((item) => ({ videoId: item.videoId, language: item.language, scope: item.scope }))
      }));
    }
  }
  return scopes;
}

export function operationId(seed, action, kind, surface, sliceKey) {
  const digest = createHash("sha256").update(`${seed}\u0000${action}\u0000${surface}\u0000${kind}\u0000${sliceKey}`).digest("hex");
  return `collector-${action}-${digest.slice(0, 32)}`;
}

function monthAt(now) {
  return new Date(now).toISOString().slice(0, 7);
}

// A refresh early in the month still belongs to the previous reporting
// month. Revisit its last days as the provider closes the new month.
export function acquisitionMonths({ kind, timeZone = "UTC", months: postStatsMonths }, now, requestedMonth) {
  if (kind === "postStats") {
    if (requestedMonth) return [requestedMonth];
    if (Array.isArray(postStatsMonths)) {
      return postStatsMonths;
    }
    return [monthAt(now)];
  }
  const delay = ["traffic", "sessions", "inbound", "outbound", "visitors", "emailActivity"].includes(kind)
    ? 3 : ["subscriptionSignups", "verified-signups"].includes(kind) ? 1 : 0;
  if (!delay) {
    return requestedMonth && requestedMonth !== monthAt(now) ? [] : [monthAt(now)];
  }
  if (requestedMonth) return [requestedMonth];
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now);
  const { year, month, day } = Object.fromEntries(parts.map(part => [part.type, Number(part.value)]));
  const closed = new Date(Date.UTC(year, month - 1, day - delay));
  const months = [monthAt(closed)];
  if (closed.getUTCDate() <= 3) {
    closed.setUTCDate(0);
    months.unshift(monthAt(closed));
  }
  return months;
}

export async function publishProductionMeasurements({ dataApi, s3, bucket, key, now = new Date() }) {
  if (typeof dataApi !== "function" || !validText(bucket) || !validText(key)) throw failure("PUBLIC_PUBLISH_CONFIGURATION_INVALID");
  const result = await publishAudienceMeasurements({
    readSnapshot: () => import("./audience-measurement-projection.mjs").then(({ readConfirmedMeasurementSnapshot }) =>
      readConfirmedMeasurementSnapshot({ dataApi })),
    s3, bucket, key, now
  });
  return { status: "published", bucket, key, sha256: result.sha256, confirmed: result.confirmed };
}

async function loadStatus(dataApi) {
  return runCatalogStore({ action: "status" }, { dataApi });
}

export async function runProductionCollector({ action = "refresh", month, source, operationSeed = "scheduled", now = new Date(), env = process.env,
  dataApi = createProductionDataApi(env), s3 = new S3Client(AWS_OPTIONS), acquireCatalog, acquireMeasurement, acquireNewsletter, getAccessToken, acquireReach = acquireLiveArticleReachReports, fetch = globalThis.fetch,
  outputBucket = env.STATS_BUCKET, outputKey = env.STATS_OUTPUT_KEY ?? "content-stats/v1/current.json" } = {}) {
  if (!["refresh", "backfill", "publish"].includes(action)) throw failure("ACTION_INVALID");
  const publicationTarget = resolvePublicationTarget(env, { kind: "collector" });
  if (publicationTarget.bucket !== outputBucket || publicationTarget.key !== outputKey) throw failure("AUDIENCE_PUBLICATION_TARGET_INVALID");
  if (action === "publish") return publishProductionMeasurements({ dataApi, s3, bucket: outputBucket, key: outputKey, now });
  const status = await loadStatus(dataApi);
  const settings = measurementSettings(status);

  if (typeof acquireCatalog !== "function" || typeof acquireMeasurement !== "function") throw failure("AUDIENCE_RUNTIME_INVALID");
  const outcomes = { catalog: [], measurements: [] };
  const acquisitionCache = new Map();
  if (action === "refresh") {
    for (const item of status.sources ?? []) {
      if (item.acquisition !== "automatic") continue;
      try {
        const result = await runCatalogStore({ action: "discover", sourceId: item.id,
          operationId: operationId(operationSeed, "discover", "catalog", item.id, monthAt(now)) }, {
          dataApi, now: () => new Date(now), acquire: (selected) => acquireCatalog(selected, { fetch, now, cache: acquisitionCache })
        });
        outcomes.catalog.push({ source: item.id, status: "succeeded", ...result });
      } catch (error) {
        outcomes.catalog.push({ source: item.id, status: "failed", code: error?.code ?? "CATALOG_ACQUISITION_FAILED" });
      }
    }
  }
  const activeStatus = action === "refresh" ? await loadStatus(dataApi) : status;
  const activeSettings = action === "refresh" ? measurementSettings(activeStatus) : settings;
  const expectedConfigRevision = activeStatus.configRevision;
  const postStatsMonths = outcomes.catalog.find(item => item.source === "simple-aws")?.publicationMonths;
  const requests = measurementScopes(activeSettings, action === "backfill" ? source : null, activeStatus.references)
    .map(current => ({ current, keys: acquisitionMonths({ ...current, months: postStatsMonths }, now, month), acquire: acquireMeasurement }));
  if (action === "refresh" && activeSettings.newsletter) {
    const recordedSince = activeSettings.newsletterEngagementRecordedSince;
    const acquire = acquireNewsletter ?? createNewsletterAcquirer({ env, fetch, now, recordedSince });
    for (const current of newsletterPublicScopes(activeSettings.newsletter)) {
      if (current.kind.startsWith("newsletter-email-") && !activeSettings.newsletterEngagements) continue;
      requests.push({ current, keys: newsletterPublicSliceKeys(current.kind, now, { recordedSince }), acquire });
    }
  }
  if (action === "refresh" && (activeSettings.directoryAnalytics || activeSettings.audienceHistory?.["aws-for-engineers"]?.ga4)) {
    const catalog = await runCatalogStore({ action: "export" }, { dataApi });
    if (catalog.configRevision !== expectedConfigRevision) throw failure("CONFIG_REVISION_CHANGED");
    const publications = catalog.records.flatMap(record => record.publications);
    for (const [sourceId, selector, pathsFor] of [
      ["donde-aprendo-aws", activeSettings.directoryAnalytics, reach.reachPathsFromPublications],
      ["aws-for-engineers", reach.awsForEngineersAnalytics(activeSettings), reach.awsForEngineersReachPaths]
    ]) {
      if (!selector) continue;
      const paths = pathsFor(publications.filter(row => row.sourceId === sourceId));
      if (!paths.length) continue;
      for (const { period } of reach.supportedGoogleViewRanges(selector, now)) {
        const input = { sourceId, selector, paths, now, sliceKey: period };
        const { scope: current } = buildLiveArticleReachRequest(input);
        requests.push({ current, keys: [period], acquire: async () => {
          const provider = await acquireReach({ ...input, getAccessToken, fetch });
          if (!provider.group?.records?.[period]) throw failure(provider.failureCodes?.[period] ?? "ARTICLE_REACH_PROVIDER_FAILED");
          return buildArticleReachReports({ ...input, provider }).find(report => report.sliceKey === period);
        } });
      }
    }
  }
  for (const { current, keys, acquire } of requests) {
    for (const sliceKey of keys) {
      try {
        const result = await runMeasurementStore({ action: "acquire", scope: current, sliceKey,
          operationId: operationId(operationSeed, action, current.kind, current.surfaceId, sliceKey), expectedConfigRevision }, {
          dataApi, now: () => new Date(now), acquireReport: (scopeValue, monthValue, options) =>
            acquire(scopeValue, monthValue, { ...options, env, fetch, now, cache: acquisitionCache })
        });
        outcomes.measurements.push({ source: current.surfaceId, kind: current.kind, sliceKey, status: "succeeded", ...result });
      } catch (error) {
        outcomes.measurements.push({ source: current.surfaceId, kind: current.kind, sliceKey, status: "failed", code: error?.code ?? "MEASUREMENT_ACQUISITION_FAILED" });
      }
    }
  }
  const publication = await publishProductionMeasurements({ dataApi, s3, bucket: outputBucket, key: outputKey, now });
  return { status: "published", action, month: month ?? monthAt(now), catalog: outcomes.catalog, measurements: outcomes.measurements, publication };
}

export { measurementScopes, measurementSettings, target };
