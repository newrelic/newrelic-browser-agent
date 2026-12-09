/*
 * Default waits between attempts to verify a published asset, in milliseconds. A hard purge normally clears the CDN
 * within a second or two, but a change can take a little longer to be visible at every edge, so the waits grow.
 * Six attempts in total, about 75 seconds of waiting at most.
 */
export const DEFAULT_VERIFY_DELAYS_MS = [2000, 5000, 10000, 15000, 20000, 25000]

/**
 * @typedef {Object} AttemptResult
 * @property {boolean} ok Whether the check passed.
 * @property {string} [reason] Why the check failed. Reported if the final attempt fails.
 */

/**
 * @typedef {Object} RetryOutcome
 * @property {boolean} ok Whether any attempt passed.
 * @property {number} attempts How many attempts were made.
 * @property {string} [reason] The reason the last attempt failed. Not set when `ok` is true.
 */

/**
 * Runs a check until it passes or the waits run out. Unlike a plain fetch retry, a check that completes but reports
 * failure (for example, content that does not match yet) is tried again, since a CDN may keep serving stale content
 * for a short while after a purge. A check that throws counts as a failed attempt.
 * @param {() => Promise<AttemptResult>} attempt One try of the check.
 * @param {Object} [options]
 * @param {number[]} [options.delaysMs] Waits between attempts. One more attempt is made than there are waits.
 * @param {(ms: number) => Promise<void>} [options.sleep] Replaceable for tests.
 * @param {(attemptNumber: number, reason: string, delayMs: number) => void} [options.onRetry] Called before each wait.
 * @returns {Promise<RetryOutcome>}
 */
export async function retryUntilOk (attempt, { delaysMs = DEFAULT_VERIFY_DELAYS_MS, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), onRetry } = {}) {
  let reason
  for (let attemptNumber = 1; ; attemptNumber++) {
    try {
      const result = await attempt()
      if (result.ok) return { ok: true, attempts: attemptNumber }
      reason = result.reason
    } catch (error) {
      reason = String(error?.message ?? error)
    }
    if (attemptNumber > delaysMs.length) return { ok: false, attempts: attemptNumber, reason }
    const delayMs = delaysMs[attemptNumber - 1]
    onRetry?.(attemptNumber, reason, delayMs)
    await sleep(delayMs)
  }
}
