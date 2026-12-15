import { testSupportMetricsRequest } from '../../../tools/testing-server/utils/expect-tests'

describe('async document.body replacement', () => {
  const config = { loader: 'spa', init: { soft_navigations: { enabled: true } } }
  let supportabilityMetricsCapture

  beforeEach(async () => {
    supportabilityMetricsCapture = await browser.testHandle.createNetworkCaptures('bamServer', { test: testSupportMetricsRequest })
    await browser.url(
      await browser.testHandle.assetURL('soft_navigations/async-body-replace.html', config)
    ).then(() => browser.waitForAgentLoad())

    /*
      The agent's warn() writes to console.debug, which it looks up at call time, so it can be wrapped after load.
      Only agent warnings are recorded.
    */
    await browser.execute(function () {
      window.warnings = []
      var original = console.debug
      console.debug = function (message) {
        if (typeof message === 'string' && message.indexOf('New Relic Warning') === 0) window.warnings.push(message)
        return original.apply(this, arguments)
      }
    })
  })

  /*
    The soft nav instrument throttles with a leading debounce (UI_WAIT_INTERVAL = 100ms) that DROPS, not queues,
    any event inside the window. Each event below is therefore spaced past that window, otherwise a later
    event would never reach the document.body check at all and the test would pass vacuously.
  */
  const PAST_THROTTLE_WINDOW = 150

  it('does not throw when UI events fire while document.body is missing', async () => {
    // A real click starts a soft nav: the URL changes now, and the body is torn down and held out until we release it.
    await browser.execute(function () { window.holdBody = true })
    await $('#go').click()
    expect(await browser.execute(function () { return document.body === null })).toBe(true)

    for (const type of ['click', 'keydown', 'submit']) {
      await browser.pause(PAST_THROTTLE_WINDOW)
      await browser.execute(function (type) {
        document.documentElement.dispatchEvent(new Event(type, { bubbles: true }))
      }, type)
    }

    // back/forward while the body is missing: popstate fires asynchronously, in the middle of the gap
    await browser.pause(PAST_THROTTLE_WINDOW)
    await browser.execute(function () { history.back() })
    await browser.waitUntil(() => browser.execute(function () {
      return window.eventLog.some(function (e) { return e.type === 'popstate' })
    }), { timeoutMsg: 'popstate never fired' })

    // confirm the test really exercised the gap, rather than assuming it
    const eventLog = await browser.execute(function () { return window.eventLog })
    for (const type of ['keydown', 'submit', 'popstate']) {
      expect(eventLog.find(e => e.type === type)?.bodyIsNull).toBe(true)
    }

    await browser.execute(function () { window.finishReplace() })

    const { errorCount, errors, warnings } = await browser.execute(function () {
      return { errorCount: window.errorCount, errors: window.errors, warnings: window.warnings }
    })
    expect({ errorCount, errors }).toEqual({ errorCount: 0, errors: [] })

    /*
      One warning (code 83) per skipped event. The initial real click is NOT skipped, since the body still exists
      when the agent's capture-phase listener runs, so only the three dispatched events and the popstate warn.
    */
    expect(warnings).toHaveLength(4)
    warnings.forEach(w => expect(w).toMatch(/warning-codes\.md#83$/))

    // supportability metrics are harvested on unload, so navigate away with the expectation already set up
    const [supportabilityMetricsHarvests] = await Promise.all([
      supportabilityMetricsCapture.waitForResult({ totalCount: 1 }),
      browser.url(await browser.testHandle.assetURL('/'))
    ])
    const supportabilityMetrics = supportabilityMetricsHarvests[0].request.body.sm
    for (const type of ['click', 'keydown', 'submit', 'popstate']) {
      expect(supportabilityMetrics).toEqual(expect.arrayContaining([{
        params: { name: `SoftNav/Interaction/NoBody/${type}` },
        stats: { c: 1 }
      }]))
    }
  })

  /*
    Unlike the UI-event path, no click starts an interaction here, so newrelic.interaction() would have to create a brand
    new api-driven one. With no document.body it must not: the call is skipped (warning + supportability metric), and every
    chained api method stays callable as an inert no-op instead of throwing.
    The api wrapper swallows handler errors and returns undefined, so each call's return value is asserted, not only "threw".
  */
  it('keeps every interaction api callable as a no-op while document.body is missing', async () => {
    await browser.execute(function () {
      window.holdBody = true
      window.replaceBody(true) // open the gap directly, with no UI event or soft nav in flight
    })
    expect(await browser.execute(function () { return document.body === null })).toBe(true)

    const apiResult = await browser.execute(function () {
      try {
        var ixn = window.newrelic.interaction()
        var chained = [
          ixn.setName('no-body-api-ixn', 'custom-trigger'),
          ixn.setAttribute('key', 'value'),
          ixn.actionText('text'),
          ixn.save(),
          ixn.ignore(),
          ixn.onEnd(function () { window.onEndCalled = true }),
          ixn.getContext(function () { window.getContextCalled = true }),
          ixn.end()
        ]
        var waitForEndIxn = window.newrelic.interaction({ waitForEnd: true })
        return {
          threw: false,
          created: !!ixn && !!waitForEndIxn, // undefined here means a handler threw and the api wrapper swallowed it
          chainedReturnHandle: chained.every(function (r) { return r === ixn })
        }
      } catch (err) {
        return { threw: true, message: err.message }
      }
    })
    expect(apiResult).toEqual({ threw: false, created: true, chainedReturnHandle: true })

    // the api calls are handled asynchronously by the aggregate, so wait for their warnings (one per .interaction() call) rather than assume
    await browser.waitUntil(() => browser.execute(function () { return window.warnings.length >= 2 }), {
      timeoutMsg: 'no document.body warnings were emitted for the api-driven interactions'
    })

    // the handles were never attached to an interaction, so their callbacks have nothing to fire on
    expect(await browser.execute(function () { return { onEnd: !!window.onEndCalled, getContext: !!window.getContextCalled } }))
      .toEqual({ onEnd: false, getContext: false })

    await browser.execute(function () { window.finishReplace() })

    // once the body is back, the api works normally again and is not affected by the earlier no-body calls
    const recovered = await browser.execute(function () {
      try {
        var ixn = window.newrelic.interaction()
        return { threw: false, chainedReturnHandle: ixn.setName('after-body-restored').end() === ixn }
      } catch (err) {
        return { threw: true, message: err.message }
      }
    })
    expect(recovered).toEqual({ threw: false, chainedReturnHandle: true })

    const { errorCount, errors, warnings } = await browser.execute(function () {
      return { errorCount: window.errorCount, errors: window.errors, warnings: window.warnings }
    })
    expect({ errorCount, errors }).toEqual({ errorCount: 0, errors: [] })
    expect(warnings).toHaveLength(2) // none from the call made after the body returned
    warnings.forEach(w => expect(w).toMatch(/warning-codes\.md#83$/))

    const [supportabilityMetricsHarvests] = await Promise.all([
      supportabilityMetricsCapture.waitForResult({ totalCount: 1 }),
      browser.url(await browser.testHandle.assetURL('/'))
    ])
    expect(supportabilityMetricsHarvests[0].request.body.sm).toEqual(expect.arrayContaining([{
      params: { name: 'SoftNav/Interaction/NoBody/api' },
      stats: { c: 2 }
    }]))
  })
})
