// A cross-site click and a destination session describe different events.
// Keep both measurements, but display the arrival first for comparable days.
function population(report) {
  return JSON.stringify([report.provider, report.definitionVersion, report.timeZone, report.selector]);
}

function summarize(rows, group, coverage, unit) {
  const measuredRows = rows.filter((row) => row.value != null && !(row.quantityUncertain && Number(row.value) === 0));
  const languages = {};
  const origins = new Map();
  let value = 0;
  // A null row is an uncertainty witness even when an older caller did not
  // carry the explicit flag. Keep that witness alongside known values after
  // canonical peer grouping.
  const quantityUncertain = rows.some((row) => row.quantityUncertain || row.value == null || row.classificationUncertain);
  const hasPositiveSubtotal = measuredRows.some((row) => Number(row.value) > 0);
  if (!measuredRows.length || quantityUncertain && !hasPositiveSubtotal) return null;
  let start;
  let end;
  for (const row of measuredRows) {
    start = !start || row.date < start ? row.date : start;
    end = !end || row.date > end ? row.date : end;
    value += row.value;
    languages[row.language] = (languages[row.language] ?? 0) + row.value;
    origins.set(row.peer, (origins.get(row.peer) ?? 0) + row.value);
  }
  return { start, end, value, unit, coverage, status: quantityUncertain ? "partial" : coverage, quantityUncertain, basis: "observed", timeZone: measuredRows[0].timeZone,
    report: group.reportName, breakdown: languages,
    origins: Array.from(origins, ([peer, value]) => ({ peer, value })).sort((a, b) => a.peer.localeCompare(b.peer)) };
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
      const measure = summarize(rows, group, coverage, name === "inbound" ? "sessions" : "clicks");
      if (measure) measures.set(peer, { rows, measure });
    }
    site[name] = { group, coverage, status: data?.flowStatus ?? data?.status ?? coverage, completeZone: data?.completeZone, measures, total: data?.total ?? null };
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
      const edge = { source, destination, ...measure, observations: [measure] };
      edges.push(edge);
      bySource.set(source, { edge, days: new Set(rows.map(key)), measure });
    }
  }
  for (const [source, site] of sites) {
    if (!site.outbound) continue;
    const { group, coverage, measures } = site.outbound;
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
          for (const item of [arrival.edge, arrival.measure]) {
            if (row.date < item.start) item.start = row.date;
            if (row.date > item.end) item.end = row.date;
          }
        } else separate.push(row);
      }
      if (overlap.length) {
        const measure = summarize(overlap, group, coverage, "clicks");
        if (measure) arrival.edge.observations.push(measure);
      }
      if (separate.length) {
        const measure = summarize(separate, group, coverage, "clicks");
        if (measure) edges.push({ source, destination, ...measure, observations: [measure] });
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
    else if (!base || inputs.some(item => item.coverage !== "complete") || base.status !== "complete") reason = "missing-compatible-cohort";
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
