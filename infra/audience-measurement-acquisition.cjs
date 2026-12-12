"use strict";

// Candidate-only provider boundary.  It delegates validation and provider
// normalization to the deployed collector but never invokes its handler,
// state writer, public publisher, or legacy backfill commands.
const collector = require("./content-stats-collector.cjs");

/**
 * Acquire one complete report for the measurement store.
 *
 * The callback contract used by scripts/audience-measurements.mjs is:
 *   await acquireReport(scope, sliceKey, { env, fetch, now, context })
 * and the result is the canonical report object returned here.  Provider
 * credentials stay in env/AWS; selectors are copied and may not contain
 * credential fields.
 */
async function acquireReport(scopeOrCommand, sliceKey, options = {}) {
  if (scopeOrCommand && typeof scopeOrCommand === "object" && scopeOrCommand.scope) {
    return collector.acquireMeasurementReport(scopeOrCommand, sliceKey ?? {});
  }
  return collector.acquireMeasurementReport({ scope: scopeOrCommand, sliceKey }, options);
}

function createAcquirer(options = {}) {
  return (scope, sliceKey, invocation = {}) => acquireReport(scope, sliceKey, {
    ...options,
    ...invocation,
    context: { ...(options.context ?? {}), ...(invocation.context ?? {}) }
  });
}

module.exports = {
  acquireReport,
  acquireMeasurementReport: acquireReport,
  createAcquirer,
  createMeasurementAcquirer: createAcquirer
};
