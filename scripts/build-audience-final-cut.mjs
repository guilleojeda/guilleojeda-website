#!/usr/bin/env node

/*
 * Compose the final, read-only migration cut.
 *
 * The Git catalog artifact, the SQL measurement cut and the capture manifest
 * have different authorities.  Keeping them as named members of one artifact
 * makes that distinction inspectable and lets reconciliation compare all
 * three without trusting totals or a write receipt.  This module never calls
 * AWS, Aurora or S3.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  audienceCutDigest,
  buildCatalogMigrationPlan,
  buildAudienceCatalogConfig,
  normalizeAudienceCatalogCut,
  reconcileAudienceCatalogCut,
  stableAudienceCutValue,
  validateAudienceCutTarget
} from "./build-audience-catalog-cut.mjs";
import {
  buildMeasurementImportPlan,
  normalizeMeasurementCut,
  reconcileMeasurementCut
} from "./build-audience-measurement-cut.mjs";

const SENSITIVE_KEY = /(?:api.?key|secret|token|credential|password|private.?key)/iu;

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function object(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value;
}

function assertNoSensitiveKeys(value, path = "cut") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSensitiveKeys(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) throw new Error(`Sensitive key ${path}.${key} is not allowed`);
    assertNoSensitiveKeys(child, `${path}.${key}`);
  }
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`Unable to read ${label} at ${path}`, { cause: error });
  }
}

function hasNormalizedMeasurementCut(value) {
  return Boolean(value && typeof value === "object" && Array.isArray(value.reports) &&
    Array.isArray(value.observations) && value.schemaVersion === 1);
}

function compactMeasurementCut(value) {
  const result = clone(value);
  // `reports` is the canonical normalized input for reconciliation and import.
  // The other members below are raw witnesses or duplicate report arrays from
  // the capture normalizer; the capture manifest and top-level fingerprint
  // retain their provenance without carrying those copies into the final cut.
  delete result.historicalReports;
  delete result.current;
  delete result.publicWitness;
  delete result.capture;
  return result;
}

function normalizeCaptureMetadata(capture) {
  if (capture === undefined || capture === null) return null;
  const value = object(capture, "capture manifest");
  const result = {};
  for (const key of ["capturedAtUTC", "finishedAtUTC", "account", "region", "dashboardAnonymousStatus"]) {
    if (value[key] !== undefined) result[key] = clone(value[key]);
  }
  if (value.target !== undefined) result.target = clone(value.target);
  if (value.objects && typeof value.objects === "object" && !Array.isArray(value.objects)) {
    result.objects = Object.fromEntries(Object.entries(value.objects).sort(([left], [right]) => left.localeCompare(right))
      .map(([name, metadata]) => [name, clone(metadata)]));
  }
  if (Array.isArray(value.history)) result.history = clone(value.history);
  if (value.sourceFingerprints && typeof value.sourceFingerprints === "object" && !Array.isArray(value.sourceFingerprints)) {
    result.sourceFingerprints = Object.fromEntries(Object.entries(value.sourceFingerprints).sort(([left], [right]) => left.localeCompare(right))
      .map(([name, fingerprint]) => [name, clone(fingerprint)]));
  }
  assertNoSensitiveKeys(result);
  return result;
}

function captureComparable(value) {
  if (!value || typeof value !== "object") return value ?? null;
  const result = clone(value);
  delete result.capturedAtUTC;
  delete result.finishedAtUTC;
  return result;
}

function catalogConfigFrom(value) {
  if (!value || typeof value !== "object") return null;
  if (value.config && typeof value.config === "object") return value.config;
  if (/^[0-9a-f]{40}$/u.test(value.revision ?? "")) return value;
  return null;
}

function catalogSnapshotFrom(value) {
  if (value?.snapshot && typeof value.snapshot === "object") return value.snapshot;
  if (value?.catalog && typeof value.catalog === "object") return value.catalog;
  return value;
}

/**
 * Normalize the three authorities into one final cut.  `measurementCut` can
 * be an already normalized cut or the capture bundle accepted by the existing
 * measurement builder.
 */
export function normalizeAudienceFinalCut(options = {}) {
  // Accept the serialized final-cut shape as well as the builder options. This
  // keeps reconciliation a pure read of the exact artifact emitted by the
  // command line tool.
  const {
    catalogArtifact: suppliedArtifact,
    catalogSnapshot: suppliedSnapshot,
    measurementCut: suppliedMeasurements,
    capture: suppliedCapture,
    target: suppliedTarget,
    environment
  } = options;
  const catalogArtifact = suppliedArtifact ?? options.catalog?.config;
  const catalogSnapshot = suppliedSnapshot ?? options.catalog?.snapshot;
  const measurementCut = suppliedMeasurements ?? options.measurements;
  const capture = suppliedCapture;
  const target = suppliedTarget;
  const checkedTarget = target === undefined ? null : validateAudienceCutTarget(target, { environment });
  const config = catalogConfigFrom(catalogArtifact);
  const snapshotInput = catalogSnapshot ?? (catalogArtifact?.snapshot ?? catalogArtifact?.catalog ?? catalogArtifact);
  const catalog = normalizeAudienceCatalogCut(catalogSnapshotFrom(snapshotInput));
  const measurements = measurementCut === undefined || measurementCut === null
    ? null
    : hasNormalizedMeasurementCut(measurementCut)
      ? compactMeasurementCut(measurementCut)
      : compactMeasurementCut(normalizeMeasurementCut(measurementCut));
  const result = {
    schemaVersion: 1,
    target: checkedTarget,
    git: {
      revision: config?.revision ?? null,
      previousRevision: config?.previousRevision ?? null
    },
    catalog: {
      config: clone(config),
      snapshot: catalog
    },
    measurements,
    capture: normalizeCaptureMetadata(capture)
  };
  assertNoSensitiveKeys(result);
  return result;
}

export function buildAudienceFinalCut(options = {}) {
  const normalized = normalizeAudienceFinalCut(options);
  if (!normalized.target) throw new Error("Final audience cut requires an explicit target");
  const result = { ...normalized, fingerprint: audienceCutDigest(normalized) };
  return result;
}

function difference(path, reason, expected, observed) {
  return { path, reason, expected, observed };
}

function compareFinalMetadata(expected, observed, differences) {
  for (const field of ["schemaVersion", "target", "git"]) {
    if (stableAudienceCutValue(expected[field]) !== stableAudienceCutValue(observed[field])) {
      differences.push(difference(field, `${field}-changed`, expected[field], observed[field]));
    }
  }
  if (stableAudienceCutValue(expected.catalog.config) !== stableAudienceCutValue(observed.catalog.config)) {
    differences.push(difference("catalog.config", "configuration-changed",
      audienceCutDigest(expected.catalog.config), audienceCutDigest(observed.catalog.config)));
  }
  const expectedCapture = captureComparable(expected.capture);
  const observedCapture = captureComparable(observed.capture);
  if (stableAudienceCutValue(expectedCapture) !== stableAudienceCutValue(observedCapture)) {
    differences.push(difference("capture", "capture-changed", expectedCapture, observedCapture));
  }
}

/**
 * Reconcile a candidate final cut against a second read.  Timestamps of the
 * two reads are intentionally ignored; object hashes, identities, report
 * rows, corrections and selections are not.
 */
export function reconcileAudienceFinalCut(expected, observed) {
  const left = normalizeAudienceFinalCut(expected);
  const right = normalizeAudienceFinalCut(observed);
  const differences = [];
  for (const [label, supplied, normalized] of [["expected", expected, left], ["observed", observed, right]]) {
    if (typeof supplied?.fingerprint === "string" && supplied.fingerprint !== audienceCutDigest(normalized)) {
      differences.push(difference(`fingerprint.${label}`, "fingerprint-invalid", supplied.fingerprint, audienceCutDigest(normalized)));
    }
  }
  compareFinalMetadata(left, right, differences);

  const catalogResult = reconcileAudienceCatalogCut(left.catalog.snapshot, right.catalog.snapshot);
  for (const item of catalogResult.differences) differences.push({ ...item, path: `catalog.${item.path}` });

  if (left.measurements === null || right.measurements === null) {
    if (left.measurements !== right.measurements) {
      differences.push(difference("measurements", "measurement-cut-presence-changed", left.measurements, right.measurements));
    }
  } else {
    const measurementResult = reconcileMeasurementCut(left.measurements, right.measurements);
    for (const item of measurementResult.differences) differences.push({ ...item, path: `measurements.${item.path}` });
  }
  return {
    ok: differences.length === 0,
    differences,
    expected: { catalog: catalogResult.expected, measurements: left.measurements?.coverage ?? null },
    observed: { catalog: catalogResult.observed, measurements: right.measurements?.coverage ?? null }
  };
}

/** Build idempotent catalog and measurement commands from one final cut. */
export function buildAudienceMigrationPlan({ finalCut, artifact, operationPrefix = "audience-cut", expectedConfigRevision, batchSize = 100 } = {}) {
  const cut = finalCut?.catalog?.snapshot ? finalCut : normalizeAudienceFinalCut({
    catalogArtifact: artifact,
    catalogSnapshot: finalCut?.catalog ?? finalCut,
    measurementCut: finalCut?.measurements ?? null,
    capture: finalCut?.capture ?? null,
    target: finalCut?.target ?? null
  });
  const config = artifact ?? cut.catalog.config;
  if (!config) throw new Error("Audience migration requires a catalog configuration artifact");
  const catalogPlan = buildCatalogMigrationPlan({ artifact: config, catalog: cut.catalog.snapshot,
    expectedConfigRevision, operationPrefix });
  const measurements = cut.measurements
    ? buildMeasurementImportPlan(cut.measurements, { expectedConfigRevision: config.revision,
      batchSize, operationPrefix: `${operationPrefix}-measurements` })
    : null;
  return { target: clone(cut.target), fingerprint: cut.fingerprint ?? audienceCutDigest(cut), catalog: catalogPlan, measurements };
}

function arg(argv, name) {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  if (!argv[index + 1]) throw new Error(`${name} requires a value`);
  return argv[index + 1];
}

function main(argv) {
  const expectedPath = arg(argv, "--reconcile");
  if (expectedPath) {
    const observedPath = arg(argv, "--observed");
    if (!observedPath) throw new Error("--reconcile requires --observed");
    const result = reconcileAudienceFinalCut(readJson(resolve(expectedPath), "expected cut"),
      readJson(resolve(observedPath), "observed cut"));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.ok) process.exitCode = 2;
    return;
  }
  const artifactPath = arg(argv, "--catalog-artifact");
  const catalogPath = arg(argv, "--catalog");
  const measurementPath = arg(argv, "--measurements");
  const capturePath = arg(argv, "--capture");
  const targetPath = arg(argv, "--target");
  const outputPath = arg(argv, "--output");
  if (!artifactPath || !catalogPath || !targetPath) {
    throw new Error("--catalog-artifact, --catalog and --target are required");
  }
  const cut = buildAudienceFinalCut({
    catalogArtifact: readJson(resolve(artifactPath), "catalog artifact"),
    catalogSnapshot: readJson(resolve(catalogPath), "catalog snapshot"),
    measurementCut: measurementPath ? readJson(resolve(measurementPath), "measurement cut") : null,
    capture: capturePath ? readJson(resolve(capturePath), "capture manifest") : null,
    target: readJson(resolve(targetPath), "cut target")
  });
  const serialized = `${JSON.stringify(cut, null, 2)}\n`;
  if (outputPath) writeFileSync(resolve(outputPath), serialized, { mode: 0o600 });
  else process.stdout.write(serialized);
  process.stderr.write(`${JSON.stringify({ fingerprint: cut.fingerprint, catalog: cut.catalog.snapshot.counts,
    measurements: cut.measurements?.coverage ?? null })}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (error) {
    process.stderr.write(`${error?.message ?? error}\n`);
    process.exitCode = 1;
  }
}
