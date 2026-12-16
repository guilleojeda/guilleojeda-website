import { summarizeQuantity } from "./audience-measurement.cjs";

// A cross-site click and a destination session describe different events.
// Keep both measurements, but display the arrival first for comparable days.
function population(report) {
  return JSON.stringify([report.provider, report.definitionVersion, report.timeZone, report.selector]);
}

function rowWitness(row) {
  return {
    selectedCount: Number.isSafeInteger(row.selectedCount) && row.selectedCount >= 0 ? row.selectedCount : null,
    knownSum: Object.hasOwn(row, "knownSum") ? row.knownSum : null,
    hasNull: typeof row.hasNull === "boolean" ? row.hasNull : null,
    unassignedKnownSum: typeof row.unassignedKnownSum === "number" ? row.unassignedKnownSum : null,
    unassignedHasNull: typeof row.unassignedHasNull === "boolean" ? row.unassignedHasNull : null
  };
}

function quantityForRows(rows, coverage, unit, language, unassignedRows = []) {
  const witnesses = rows.map(rowWitness);
  const selectedCount = witnesses.every(({ selectedCount }) => Number.isSafeInteger(selectedCount))
    ? witnesses.reduce((sum, item) => sum + item.selectedCount, 0) : null;
  const known = witnesses.filter(({ knownSum }) => typeof knownSum === "number" && Number.isFinite(knownSum) && knownSum >= 0);
  const unassigned = unassignedRows.map(rowWitness);
  const classificationUncertain = rows.some((row) => row.classificationUncertain === true);
  return summarizeQuantity({
    selectedCount,
    knownSum: known.length ? known.reduce((sum, item) => sum + item.knownSum, 0) : null,
    hasNull: witnesses.every(({ hasNull }) => typeof hasNull === "boolean")
      ? witnesses.some(({ hasNull }) => hasNull) : null,
    unassignedKnownSum: unassigned.every(({ unassignedKnownSum }) => typeof unassignedKnownSum === "number")
      ? unassigned.reduce((sum, item) => sum + item.unassignedKnownSum, 0) : null,
    unassignedHasNull: unassigned.every(({ unassignedHasNull }) => typeof unassignedHasNull === "boolean")
      ? unassigned.some(({ unassignedHasNull }) => unassignedHasNull) || classificationUncertain : null,
    language, coverage, unit, absenceEntitled: false
  });
}

function observationFields(source, destination, metric, measure) {
  return {
    sourceId: source, destinationId: destination, metric: measure.report, unit: measure.unit,
    language: metric.language ?? measure.language ?? "all", population: measure.population ?? null,
    periodStart: measure.start ?? null, periodEnd: measure.end ?? null, timeZone: measure.timeZone ?? null,
    value: measure.value, quantityStatus: measure.quantityStatus, status: measure.status,
    coverage: measure.coverage, basis: measure.basis ?? "observed",
    reason: measure.reasons?.[0] ?? measure.reason ?? null, observedAt: measure.observedAt ?? null
  };
}

function summarize(rows, group, coverage, unit, language = "all") {
  const measuredRows = rows.filter((row) => typeof row.value === "number" && Number.isFinite(row.value) && row.value >= 0);
  const quantity = quantityForRows(rows, coverage, unit, language, rows.filter(({ language: item }) => item === "unassigned"));
  if (quantity.value === null || !measuredRows.length) return null;
  const start = measuredRows.map(({ date }) => date).sort()[0];
  const end = measuredRows.map(({ date }) => date).sort().at(-1);
  const languages = {};
  const breakdownObservations = [];
  const byLanguage = new Map();
  for (const row of rows) {
    const list = byLanguage.get(row.language) ?? [];
    list.push(row);
    byLanguage.set(row.language, list);
  }
  for (const [itemLanguage, itemRows] of byLanguage) {
    const classified = itemLanguage === "en" || itemLanguage === "es";
    const itemQuantity = quantityForRows(itemRows, coverage, unit, classified ? itemLanguage : "all",
      classified ? rows.filter(({ language: candidate }) => candidate === "unassigned") : []);
    languages[itemLanguage] = itemQuantity.value;
    const itemDated = itemRows.filter((row) => typeof row.date === "string" && row.date.length > 0);
    const itemMeasured = itemRows.filter((row) => typeof row.value === "number" && Number.isFinite(row.value) && row.value >= 0);
    breakdownObservations.push({ language: itemLanguage, quantity: itemQuantity,
      start: itemDated.map(({ date }) => date).sort()[0] ?? null,
      end: itemDated.map(({ date }) => date).sort().at(-1) ?? null,
      timeZone: itemMeasured[0]?.timeZone ?? null });
  }
  const originObservations = [];
  const origins = new Map();
  for (const row of rows) {
    const list = origins.get(row.peer) ?? [];
    list.push(row);
    origins.set(row.peer, list);
  }
  for (const [peer, peerRows] of origins) {
    const peerQuantity = quantityForRows(peerRows, coverage, unit, language,
      peerRows.filter(({ language: item }) => item === "unassigned"));
    const peerDated = peerRows.filter((row) => typeof row.date === "string" && row.date.length > 0);
    const peerMeasured = peerRows.filter((row) => typeof row.value === "number" && Number.isFinite(row.value) && row.value >= 0);
    originObservations.push({ peer, quantity: peerQuantity,
      start: peerDated.map(({ date }) => date).sort()[0] ?? null,
      end: peerDated.map(({ date }) => date).sort().at(-1) ?? null,
      timeZone: peerMeasured[0]?.timeZone ?? null });
  }
  return { start, end, value: quantity.value, unit, coverage, status: quantity.quantityStatus,
    quantityStatus: quantity.quantityStatus, quantityUncertain: quantity.quantityStatus !== "complete", basis: "observed",
    timeZone: measuredRows[0].timeZone, language, population: population(group.reports[0]), report: group.reportName,
    breakdown: languages, breakdownObservations, originObservations, reasons: quantity.reasons };
}

function edgeObservation(source, destination, measure) {
  const observation = observationFields(source, destination, measure, measure);
  observation.breakdown = (measure.breakdownObservations ?? []).map(({ language, quantity, start, end, timeZone }) => ({
    ...observationFields(source, destination, { language }, { ...measure, ...quantity, start, end, timeZone }), language
  }));
  observation.origins = (measure.originObservations ?? []).map(({ peer, quantity, start, end, timeZone }) => ({
    peer, ...observationFields(source, destination, { language: measure.language }, { ...measure, ...quantity, start, end, timeZone })
  }));
  return observation;
}

function channels(groups, aggregates, resolve, coverageOf, language = "all", pathsOnly = false) {
  const sites = new Map();
  for (const group of groups) {
    const name = group.reportName;
    if (!["inbound", "outbound", "sessions"].includes(name)) continue;
    const site = sites.get(group.sourceId) ?? {};
    sites.set(group.sourceId, site);
    const data = aggregates.get(group);
    const classificationPeers = new Set([...data?.classificationWitnesses ?? []].map((key) => {
      const [peer] = JSON.parse(key);
      return resolve(peer);
    }));
    const peers = new Map();
    for (const row of data?.edges ?? []) {
      const peer = resolve(row.peer);
      if (!peer) continue;
      const rows = peers.get(peer) ?? [];
      rows.push({ ...row, classificationUncertain: !pathsOnly && language !== "all" && classificationPeers.has(peer) });
      peers.set(peer, rows);
    }
    const coverage = coverageOf(group);
    const measures = new Map();
    for (const [peer, rows] of peers) {
      const measure = summarize(rows, group, coverage, name === "inbound" ? "sessions" : "clicks", language);
      if (measure) measures.set(peer, { rows, measure });
    }
    site[name] = { group, coverage, status: data?.flowStatus ?? data?.status ?? coverage, completeZone: data?.completeZone,
      measures, total: data?.total ?? null, quantity: data?.quantity ?? null,
      identifiedQuantity: data?.identifiedQuantity ?? null, language };
  }
  return sites;
}

function direct(sites) {
  const edges = [];
  const arrivals = new Map();
  const key = row => JSON.stringify([row.date, row.language, row.timeZone]);
  for (const [destination, site] of sites) {
    if (!site.inbound) continue;
    const bySource = new Map();
    arrivals.set(destination, bySource);
    for (const [source, { rows, measure }] of site.inbound.measures) {
      const edge = { source, destination, observations: [edgeObservation(source, destination, measure)] };
      edges.push(edge);
      bySource.set(source, { edge, days: new Set(rows.map(key)), measure, primary: edge.observations[0] });
    }
  }
  for (const [source, site] of sites) {
    if (!site.outbound) continue;
    const { group, coverage, measures, language } = site.outbound;
    for (const [destination, { rows }] of measures) {
      const arrival = arrivals.get(destination)?.get(source);
      const overlap = [];
      const separate = [];
      const inbound = sites.get(destination)?.inbound;
      for (const row of rows) {
        // A complete day can have no sessions for this source. Only extend
        // an observed connection in the same language and local time zone.
        const comparable = arrival && Object.hasOwn(arrival.measure.breakdown, row.language)
          && arrival.measure.timeZone === row.timeZone && inbound.completeZone.get(row.date) === row.timeZone;
        if (arrival?.days.has(key(row)) || comparable) {
          overlap.push(row);
        } else separate.push(row);
      }
      if (overlap.length) {
        const measure = summarize(overlap, group, coverage, "clicks", language);
        if (measure) arrival.edge.observations.push(edgeObservation(source, destination, measure));
      }
      if (separate.length) {
        const measure = summarize(separate, group, coverage, "clicks", language);
        if (measure) edges.push({ source, destination, observations: [edgeObservation(source, destination, measure)] });
      }
    }
  }
  return edges;
}

// Compute the denominator and compatibility once per intermediary, never
// per triple or per day. Restrict the join to the selected surface first.
function selectedPaths(sites, selected, range) {
  const rows = [];
  for (const [via, { inbound, outbound, sessions }] of sites) {
    if (!inbound || !outbound) continue;
    const bilingual = range.language === "all";
    const base = bilingual ? sessions : inbound;
    const denominator = base?.total ?? null;
    const inputs = [inbound, outbound, base].filter(Boolean);
    const scopes = new Set(inputs.flatMap(item => item.group.reports.map(population)));
    let reason;
    if (scopes.size !== 1) reason = "incompatible-scope";
    else if (!base || inputs.some(item => item.coverage !== "complete") ||
        (bilingual ? base.status !== "complete" : base.identifiedQuantity?.quantityStatus !== "complete")) {
      reason = "missing-compatible-cohort";
    }
    else if (!(denominator > 0)) reason = "missing-positive-denominator";
    for (const [source, left] of inbound.measures) {
      if (selected !== source && selected !== via && !outbound.measures.has(selected)) continue;
      const destinations = selected === source || selected === via
        ? outbound.measures : [[selected, outbound.measures.get(selected)]];
      for (const [destination, right] of destinations) {
        if (source === destination || source === via || destination === via) continue;
        const incoming = left.measure.value;
        const outgoing = right.measure.value;
        const pairReason = reason ?? (left.measure.status !== "complete" || right.measure.status !== "complete" ? "missing-compatible-cohort" : null);
        rows.push({ source, via, destination, incoming, outgoing, denominator,
          denominatorBasis: bilingual ? "sessions" : "inbound", arrivals: inbound.total,
          ...(pairReason === "missing-compatible-cohort" ? {} : range), timeZone: left.measure.timeZone, basis: "estimated", unit: "clicks",
          coverage: pairReason ? "partial" : "complete", reason: pairReason,
          value: pairReason ? null : incoming * outgoing / denominator });
      }
    }
  }
  const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1;
  return rows.sort((a, b) => compare(a.source, b.source) || compare(a.via, b.via) || compare(a.destination, b.destination));
}

export function historyFlow(groups, aggregates, range, coverageOf, resolve, selected) {
  const sites = channels(groups, aggregates, resolve, coverageOf, range.language, Boolean(selected));
  return selected ? { paths: selectedPaths(sites, selected, range), edges: [] } : { edges: direct(sites), paths: [] };
}
