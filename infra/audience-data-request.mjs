import { setTimeout as sleep } from "node:timers/promises";

// Interactive readers own their deadlines. Once a transaction exists, its
// caller owns rollback and receipt recovery, including an uncertain commit.
export async function sendDataRequest(client, command, abortSignal) {
  if (abortSignal) return client.send(command, { abortSignal });
  const deadline = performance.now() + 90_000;
  let delay = 500;
  for (;;) {
    const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
    try {
      return await client.send(command, { abortSignal: AbortSignal.timeout(Math.min(30_000, remaining)) });
    } catch (error) {
      const rejected = ["DatabaseResumingException", "ThrottlingException", "TooManyRequestsException"].includes(error?.name);
      if (!rejected || command.input.transactionId || performance.now() + delay >= deadline) throw error;
      await sleep(delay);
      delay = Math.min(delay * 2, 5_000);
    }
  }
}
