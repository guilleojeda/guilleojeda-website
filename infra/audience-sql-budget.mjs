// Aborting Data API transport does not cancel PostgreSQL. Leave time for
// server cancellation, its response, and an acknowledged transaction close.
const OUTER_REQUEST_MS = 30_000;
const CLEANUP_RESERVE_MS = 2_000;
const TRANSPORT_RESERVE_MS = 1_000;
const SETUP_RESERVE_MS = 1_000;
const RESPONSE_RESERVE_MS = 250;
export const AUDIENCE_SQL_CLEANUP_RESERVE_MS = CLEANUP_RESERVE_MS;

export class AudienceSqlDeadline extends Error {
  constructor(message, cause) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "AudienceSqlDeadline";
  }
}

function ownedCancellation(error, signal) {
  // After headers, the SDK can report a body aborted by our signal as ECONNRESET.
  const bodyReset = error?.code === "ECONNRESET" && error?.$metadata?.httpStatusCode === 200;
  const cancellation = error?.name === "AbortError" || error?.name === "TimeoutError" || error === signal.reason || bodyReset;
  return signal.aborted && cancellation;
}

export function createAudienceSqlBudget({ dataApi, context = {}, queryBudgetMs = OUTER_REQUEST_MS } = {}) {
  if (typeof dataApi !== "function") throw new Error("dataApi is required");
  const started = performance.now();
  const callerRemaining = () => Number(context?.getRemainingTimeInMillis?.());
  const callerLimit = callerRemaining();
  const outerLimit = Math.min(OUTER_REQUEST_MS, Number.isFinite(callerLimit) ? Math.max(0, callerLimit) : OUTER_REQUEST_MS);
  const outerDeadline = started + outerLimit;
  const queryDeadline = started + Math.min(Math.max(0, queryBudgetMs), outerLimit);
  const queryController = new AbortController();
  const queryTimer = setTimeout(() => queryController.abort(), Math.max(1, queryDeadline - performance.now()));
  queryTimer.unref?.();

  const remaining = () => {
    const caller = callerRemaining();
    return Math.floor(Math.min(outerDeadline - performance.now(), Number.isFinite(caller) ? caller : Infinity));
  };
  const queryRemaining = () => Math.floor(Math.min(queryDeadline - performance.now(), remaining()));
  const fail = (message) => { throw new AudienceSqlDeadline(message); };
  const run = async (operation, input, available) => {
    if (available <= 0) fail("Audience SQL deadline reached");
    const abortSignal = AbortSignal.timeout(Math.max(1, Math.floor(available)));
    try {
      return await dataApi(operation, input, { abortSignal });
    } catch (error) {
      if (!ownedCancellation(error, abortSignal)) throw error;
      throw new AudienceSqlDeadline("Audience SQL transport deadline reached", error);
    }
  };
  const call = (operation, input) => {
    const available = Math.min(queryRemaining(), remaining() - CLEANUP_RESERVE_MS) - TRANSPORT_RESERVE_MS;
    return run(operation, input, available);
  };
  // Closing must remain possible after the work signal used by History and S3 expires.
  const close = (operation, input) => run(operation, input, remaining() - RESPONSE_RESERVE_MS);
  let configuredStatementTimeoutMs = 0;
  const safeReadRemaining = () => Math.min(
    queryRemaining(),
    remaining() - CLEANUP_RESERVE_MS
  ) - TRANSPORT_RESERVE_MS;
  const read = async (input) => {
    const safeRemaining = safeReadRemaining();
    if (configuredStatementTimeoutMs <= 0 || configuredStatementTimeoutMs > safeRemaining) {
      // A Data API round trip can exceed one second even on a warm cluster.
      // With ample time left, leave half for setup and subsequent reads. The
      // server timeout can then be reused without a SET before each query.
      const statementTimeout = safeRemaining - Math.max(SETUP_RESERVE_MS, Math.floor(safeRemaining / 2));
      if (statementTimeout <= 0) fail("Audience SQL deadline reached before statement setup");
      const setupInput = { ...input, sql: `SET LOCAL statement_timeout = ${Math.floor(statementTimeout)}`, parameters: [] };
      await run("ExecuteStatement", setupInput, statementTimeout + TRANSPORT_RESERVE_MS);
      configuredStatementTimeoutMs = Math.floor(statementTimeout);
      if (configuredStatementTimeoutMs > safeReadRemaining()) fail("Audience SQL deadline reached after statement setup");
    }
    if (configuredStatementTimeoutMs > safeReadRemaining()) fail("Audience SQL deadline reached before read");
    try {
      return await run("ExecuteStatement", input, configuredStatementTimeoutMs + TRANSPORT_RESERVE_MS);
    } catch (error) {
      if (error?.name === "StatementTimeoutException") {
        throw new AudienceSqlDeadline("Audience SQL statement deadline reached", error);
      }
      throw error;
    }
  };
  const dispose = () => clearTimeout(queryTimer);
  return { call, read, close, remaining, querySignal: queryController.signal, dispose };
}
