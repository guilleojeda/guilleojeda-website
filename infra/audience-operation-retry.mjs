const UNCERTAIN_ERRORS = new Set([
  "AbortError", "ECONNRESET", "ETIMEDOUT", "EPIPE", "NetworkingError", "RequestAbortedError", "TimeoutError", "TransportUncertain"
]);

function uncertainCommitError(error) {
  return UNCERTAIN_ERRORS.has(error?.name) || UNCERTAIN_ERRORS.has(error?.code);
}

async function commitWithReceipt({ commit, readReceipt, command, hashValue }) {
  try {
    await commit();
    return undefined;
  } catch (error) {
    // Only the commit call is ambiguous. Provider and SQL errors before this
    // boundary must retain their ordinary failure semantics.
    if (!uncertainCommitError(error) || !command?.operationId || !hashValue) throw error;
    error.uncertainCommit = true;
    try {
      const replay = await readReceipt(command, hashValue);
      if (replay !== null && replay !== undefined) return replay;
    } catch { /* receipt visibility is also uncertain; the caller retries */ }
    throw error;
  }
}

export async function withOperationWrite({ begin, fn, commit, rollback, readReceipt, command = null, hashValue = null }) {
  for (let attempt = 0; ; attempt += 1) {
    const transactionId = await begin();
    try {
      const result = await fn(transactionId);
      const replay = await commitWithReceipt({
        commit: () => commit(transactionId), readReceipt, command, hashValue
      });
      return replay === undefined ? result : replay;
    } catch (error) {
      await rollback(transactionId);
      if (error?.uncertainCommit && attempt === 0) continue;
      throw error;
    }
  }
}
