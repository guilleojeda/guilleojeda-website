import assert from "node:assert/strict";
import test from "node:test";
import { historyFlow } from "../infra/audience-history-flow.mjs";

const range = { language: "all" };
const coverage = () => "complete";
const resolve = (peer) => peer === "peer-id" || peer === "peer.example" ? "canonical-peer" : peer;
const group = (sourceId, reportName) => ({ sourceId, reportName,
  reports: [{ provider: "ga4", definitionVersion: 1, timeZone: "UTC", selector: {} }] });
const row = (peer, date, value, quantityUncertain, language = "es") => ({ peer, date, language,
  timeZone: "UTC", value, quantityUncertain });
const aggregate = (total, status, edges, classificationWitnesses = []) => ({ total, status, flowStatus: status, completeZone: new Map(), edges,
  classificationWitnesses: new Set(classificationWitnesses.map((item) => JSON.stringify(item))) });

test("zero plus null does not create a measured inbound arrow", () => {
  const destination = group("destination", "inbound");
  const graph = historyFlow([destination], new Map([[destination, aggregate(null, "unknown", [
    row("peer-id", "2026-01-01", 0, false), row("peer.example", "2026-01-02", null, true)
  ])]]), range, coverage, resolve);
  assert.equal(graph.edges.length, 0);
});

test("zero plus null outbound does not displace a complete arrival or click measure", () => {
  const destination = group("destination", "inbound");
  const source = group("canonical-peer", "outbound");
  const graph = historyFlow([destination, source], new Map([
    [destination, aggregate(4, "complete", [row("peer-id", "2026-01-01", 4, false)])],
    [source, aggregate(null, "unknown", [row("destination", "2026-01-01", 0, false), row("destination", "2026-01-02", null, true)])]
  ]), range, coverage, resolve);
  const arrival = graph.edges.find((edge) => edge.source === "canonical-peer" && edge.destination === "destination");
  assert.equal(arrival?.value, 4);
  assert.equal(arrival?.unit, "sessions");
  assert.equal(arrival?.observations.some(({ unit }) => unit === "clicks"), false);
});

test("positive partial arrival remains primary while complete clicks stay separate", () => {
  const destination = group("destination", "inbound");
  const source = group("canonical-peer", "outbound");
  const graph = historyFlow([destination, source], new Map([
    [destination, aggregate(11, "partial", [
      row("peer-id", "2026-01-01", 7, false), row("peer.example", "2026-01-02", null, true), row("search", "2026-01-01", 4, false)
    ])],
    [source, aggregate(9, "complete", [row("destination", "2026-01-02", 9, false)])]
  ]), range, coverage, resolve);
  const primary = graph.edges.find((edge) => edge.source === "canonical-peer" && edge.destination === "destination" && edge.unit === "sessions");
  assert.equal(primary?.value, 7);
  assert.equal(primary?.unit, "sessions");
  assert.equal(primary?.status, "partial");
  const primaryObservation = primary?.observations.find(({ unit }) => unit === "sessions");
  assert.deepEqual({ start: primaryObservation?.start, end: primaryObservation?.end },
    { start: primary?.start, end: primary?.end }, "the primary observation retains the displayed interval after overlap");
  assert.deepEqual(primary?.observations.filter(({ unit }) => unit === "clicks").map(({ value, unit, status }) => ({ value, unit, status })), [
    { value: 9, unit: "clicks", status: "complete" }
  ]);
  const healthyEdge = graph.edges.find((edge) => edge.source === "search" && edge.destination === "destination");
  assert.equal(healthyEdge?.value, 4);
  assert.equal(healthyEdge?.status, "complete");
});

test("same-peer unassigned classification marks direct ES zero or subtotal without tainting another peer", () => {
  const destination = group("destination", "inbound");
  const zeroGraph = historyFlow([destination], new Map([[destination, aggregate(0, "complete", [
    row("peer-id", "2026-01-01", 0, false), row("search", "2026-01-01", 4, false)
  ], [["peer.example", "2026-01-02"]])]]), { language: "es" }, coverage, resolve);
  assert.equal(zeroGraph.edges.some(({ source }) => source === "canonical-peer"), false);
  assert.equal(zeroGraph.edges.find(({ source }) => source === "search")?.status, "complete");

  const positiveGraph = historyFlow([destination], new Map([[destination, aggregate(3, "complete", [
    row("peer-id", "2026-01-01", 3, false), row("search", "2026-01-01", 4, false)
  ], [["peer.example", "2026-01-02"]])]]), { language: "es" }, coverage, resolve);
  const positive = positiveGraph.edges.find(({ source }) => source === "canonical-peer");
  assert.deepEqual({ value: positive?.value, status: positive?.status, quantityUncertain: positive?.quantityUncertain },
    { value: 3, status: "partial", quantityUncertain: true });
  assert.equal(positiveGraph.edges.find(({ source }) => source === "search")?.status, "complete");

  const siteInbound = group("site", "inbound");
  const site = group("site", "outbound");
  const sessions = group("site", "sessions");
  const pathGraph = historyFlow([siteInbound, site, sessions], new Map([
    [siteInbound, aggregate(7, "complete", [
      row("peer-id", "2026-01-01", 3, false), row("search", "2026-01-01", 4, false)
    ], [["peer.example", "2026-01-02"]])],
    [site, aggregate(5, "complete", [row("meetup", "2026-01-01", 5, false)])],
    [sessions, aggregate(20, "complete", [])]
  ]), { language: "es" }, coverage, resolve, "site");
  assert.deepEqual({ value: pathGraph.paths[0]?.value, coverage: pathGraph.paths[0]?.coverage },
    { value: 3 * 5 / 7, coverage: "complete" });

  const zeroPath = historyFlow([siteInbound, site, sessions], new Map([
    [siteInbound, aggregate(4, "complete", [
      row("peer-id", "2026-01-01", 0, false), row("search", "2026-01-01", 4, false)
    ], [["peer.example", "2026-01-02"]])],
    [site, aggregate(5, "complete", [row("meetup", "2026-01-01", 5, false)])],
    [sessions, aggregate(20, "complete", [])]
  ]), { language: "es" }, coverage, resolve, "site");
  assert.deepEqual({ value: zeroPath.paths[0]?.value, coverage: zeroPath.paths[0]?.coverage },
    { value: 0, coverage: "complete" });
});
