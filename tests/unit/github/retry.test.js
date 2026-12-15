import { retryUntilOk, DEFAULT_VERIFY_DELAYS_MS } from '../../../.github/actions/shared-utils/retry'

let sleep

beforeEach(() => {
  sleep = jest.fn().mockResolvedValue(undefined)
})

describe('retryUntilOk', () => {
  test('passes on the first attempt without waiting', async () => {
    const attempt = jest.fn().mockResolvedValue({ ok: true })

    expect(await retryUntilOk(attempt, { delaysMs: [10, 20], sleep })).toEqual({ ok: true, attempts: 1 })
    expect(attempt).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  test('tries again when the check completes but reports failure, such as stale content', async () => {
    const attempt = jest.fn()
      .mockResolvedValueOnce({ ok: false, reason: 'stale' })
      .mockResolvedValueOnce({ ok: true })

    expect(await retryUntilOk(attempt, { delaysMs: [10, 20], sleep })).toEqual({ ok: true, attempts: 2 })
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep).toHaveBeenCalledWith(10)
  })

  test('waits the configured delays in order', async () => {
    const attempt = jest.fn()
      .mockResolvedValueOnce({ ok: false, reason: 'a' })
      .mockResolvedValueOnce({ ok: false, reason: 'b' })
      .mockResolvedValueOnce({ ok: true })

    await retryUntilOk(attempt, { delaysMs: [10, 20, 30], sleep })

    expect(sleep.mock.calls).toEqual([[10], [20]])
  })

  test('gives up after one more attempt than there are delays, reporting the last reason', async () => {
    const attempt = jest.fn()
      .mockResolvedValueOnce({ ok: false, reason: 'first' })
      .mockResolvedValueOnce({ ok: false, reason: 'second' })
      .mockResolvedValueOnce({ ok: false, reason: 'last' })

    expect(await retryUntilOk(attempt, { delaysMs: [10, 20], sleep })).toEqual({ ok: false, attempts: 3, reason: 'last' })
    expect(attempt).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  test('counts a thrown error as a failed attempt', async () => {
    const attempt = jest.fn()
      .mockRejectedValueOnce(new Error('socket hang up'))
      .mockResolvedValueOnce({ ok: true })

    expect(await retryUntilOk(attempt, { delaysMs: [10], sleep })).toEqual({ ok: true, attempts: 2 })
  })

  test('reports a thrown error as the reason when it never recovers', async () => {
    const attempt = jest.fn().mockRejectedValue(new Error('boom'))

    expect(await retryUntilOk(attempt, { delaysMs: [10], sleep })).toEqual({ ok: false, attempts: 2, reason: 'boom' })
  })

  test('makes a single attempt when there are no delays', async () => {
    const attempt = jest.fn().mockResolvedValue({ ok: false, reason: 'nope' })

    expect(await retryUntilOk(attempt, { delaysMs: [], sleep })).toEqual({ ok: false, attempts: 1, reason: 'nope' })
    expect(sleep).not.toHaveBeenCalled()
  })

  test('calls onRetry before each wait', async () => {
    const attempt = jest.fn()
      .mockResolvedValueOnce({ ok: false, reason: 'a' })
      .mockResolvedValueOnce({ ok: false, reason: 'b' })
      .mockResolvedValueOnce({ ok: true })
    const onRetry = jest.fn()

    await retryUntilOk(attempt, { delaysMs: [10, 20], sleep, onRetry })

    expect(onRetry.mock.calls).toEqual([[1, 'a', 10], [2, 'b', 20]])
  })

  test('default delays give a bounded total wait', () => {
    expect(DEFAULT_VERIFY_DELAYS_MS.length).toBeGreaterThan(1)
    expect(DEFAULT_VERIFY_DELAYS_MS.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(120000)
  })
})
