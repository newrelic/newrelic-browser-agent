import qp from '@newrelic/nr-querypack'
import { resetAgent, setupAgent } from '../setup-agent'
import { Instrument as SoftNav } from '../../../src/features/soft_navigations/instrument'
import { Harvester } from '../../../src/common/harvest/harvester'
import * as loadTimeModule from '../../../src/common/vitals/load-time'
import { INTERACTION_STATUS, NO_LONG_TASK_WINDOW, POPSTATE_MERGE_WINDOW, POPSTATE_TRIGGER } from '../../../src/features/soft_navigations/constants'
import { AJAX_ID } from '../../../src/features/ajax/constants'
import { Interaction } from '../../../src/features/soft_navigations/aggregate/interaction'
import { AjaxNode } from '../../../src/features/soft_navigations/aggregate/ajax-node'

let mainAgent

beforeAll(() => {
  mainAgent = setupAgent({
    init: {
      soft_navigations: { enabled: true }
    }
  })
  // The agent's real bootstrap flow (ensureRuntimeBootstrap) always replaces `runtime.harvester` with a fresh
  // Harvester once a feature imports its aggregate, so stub out its behavior at the prototype level instead of
  // assigning a plain object here (which would just get discarded).
  jest.spyOn(Harvester.prototype, 'triggerHarvestFor').mockImplementation(() => ({ ranSend: false }))
  jest.spyOn(Harvester.prototype, 'startTimer').mockImplementation(() => {})
})

let softNavAggregate

beforeEach(async () => {
  jest.spyOn(loadTimeModule.loadTime, 'subscribe')

  const softNavInstrument = new SoftNav(mainAgent)
  await softNavInstrument.onAggregateImported
  softNavAggregate = softNavInstrument.featAggregate

  softNavAggregate.ee.emit('rumresp', [{ spa: 1 }])
  await new Promise(process.nextTick)
})

afterEach(() => {
  jest.useRealTimers() // Ensure timers are reset even if a test fails

  // Clear any pending timers and observers in the soft nav aggregate
  if (softNavAggregate) {
    // Disconnect DOM observer
    if (softNavAggregate.domObserver && softNavAggregate.domObserver.disconnect) {
      softNavAggregate.domObserver.disconnect()
    }

    // Clear timers in active interactions
    if (softNavAggregate.interactionInProgress) {
      clearTimeout(softNavAggregate.interactionInProgress.cancellationTimer)
      clearTimeout(softNavAggregate.interactionInProgress.watchLongtaskTimer)
    }
    if (softNavAggregate.initialPageLoadInteraction) {
      clearTimeout(softNavAggregate.initialPageLoadInteraction.watchLongtaskTimer)
    }
    // Clear any timers in harvested interactions
    softNavAggregate.interactionsToHarvest.get().forEach(ixn => {
      clearTimeout(ixn.cancellationTimer)
      clearTimeout(ixn.watchLongtaskTimer)
    })
  }

  resetAgent(mainAgent)
  jest.clearAllMocks()
  softNavAggregate = null
})

test('processes interaction heuristics', async () => {
  expect(softNavAggregate.domObserver).toBeTruthy()
  expect(softNavAggregate.initialPageLoadInteraction).toBeTruthy()

  const loadTimeSubscriber = jest.mocked(loadTimeModule.loadTime.subscribe).mock.calls[0][0]
  loadTimeSubscriber({ value: 123 })
  expect(softNavAggregate.initialPageLoadInteraction).toBeTruthy()
  expect(softNavAggregate.initialPageLoadInteraction.status).toEqual(INTERACTION_STATUS.FIN)
  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(1)

  softNavAggregate.ee.emit('newURL', [234, 'new_location'])
  softNavAggregate.ee.emit('newDom', [235])
  expect(softNavAggregate.interactionInProgress).toBeNull() // neither history or dom should initiate an interaction

  softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 345 }])
  expect(softNavAggregate.interactionInProgress).toBeTruthy()
  expect(softNavAggregate.interactionInProgress.status).toEqual(INTERACTION_STATUS.IP)
  softNavAggregate.ee.emit('newDom', [346])
  expect(softNavAggregate.interactionInProgress).toBeTruthy()
  expect(softNavAggregate.interactionInProgress.domTimestamp).toEqual(0)

  softNavAggregate.ee.emit('newURL', [347, '' + window.location])
  expect(softNavAggregate.interactionInProgress.historyTimestamp).toEqual(0) // new url cannot be the same as current
  softNavAggregate.ee.emit('newURL', [347, 'some_new_url'])
  expect(softNavAggregate.interactionInProgress).toBeTruthy() // history doesn't call 'done' on the ixn (chronological order enforcement)
  expect(softNavAggregate.interactionInProgress.historyTimestamp).toEqual(347)

  softNavAggregate.ee.emit('newDom', [345])
  expect(softNavAggregate.interactionInProgress).toBeTruthy() // dom has to be aka fired after history
  expect(softNavAggregate.interactionInProgress.domTimestamp).toEqual(0)

  softNavAggregate.ee.emit('newDom', [348.5])
  // jest.advanceTimersByTime(1)
  await wait(1)
  expect(softNavAggregate.interactionInProgress).toBeTruthy()
  expect(softNavAggregate.interactionInProgress.domTimestamp).toEqual(348.5)
  expect(softNavAggregate.interactionInProgress.status).toEqual(INTERACTION_STATUS.PF)

  await wait(NO_LONG_TASK_WINDOW)
  // jest.advanceTimersByTime(NO_LONG_TASK_WINDOW) // advance time to allow the pending-finish ixn to close, simulating no long task
  expect(softNavAggregate.interactionInProgress).toBeNull()
  expect(softNavAggregate.domObserver.cb).toBeUndefined() // observer should be disconnected after ixn done
  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(2)
  expect(softNavAggregate.interactionsToHarvest.get()[1].end).toEqual(348.5) // check end time for the ixn is as expected
}, 10000)

test('UI driven interactions have an auto cancel timeout', async () => {
  jest.useFakeTimers()
  expect(softNavAggregate.initialPageLoadInteraction.cancellationTimer).toBeUndefined()

  softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 100 }])
  expect(softNavAggregate.interactionInProgress).toBeTruthy()
  jest.runAllTimers()

  expect(softNavAggregate.interactionInProgress).toBeNull()
  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(0) // since initialPageLoad ixn hasn't closed, and we expect that UI ixn to have been cancelled

  jest.useRealTimers()
})

test('existing UI triggered interaction is cancelled & replaced on a new UI event', async () => {
  softNavAggregate.ee.emit('newUIEvent', [{ type: 'click', timeStamp: 100, target: { tagName: 'a' } }])
  const currentIxn = softNavAggregate.interactionInProgress
  softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 110 }]) // keep in mind: debounce logic is in the instrument part
  expect(softNavAggregate.interactionInProgress).not.toBe(currentIxn)
  expect(softNavAggregate.interactionInProgress.trigger).toEqual('keydown')
  expect(currentIxn.status).toEqual(INTERACTION_STATUS.CAN) // previous ixn should be cancelled
})

describe('long task considerations', () => {
  test('pending-finish interaction clears auto cancellation timer', () => {
    softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 100 }])
    expect(softNavAggregate.interactionInProgress.cancellationTimer).toBeTruthy()
    expect(softNavAggregate.interactionInProgress.watchLongtaskTimer).toBeUndefined()

    softNavAggregate.ee.emit('newURL', [101, 'new_location'])
    softNavAggregate.ee.emit('newDom', [102])
    expect(softNavAggregate.interactionInProgress).toBeTruthy()
    expect(softNavAggregate.interactionInProgress.status).toEqual(INTERACTION_STATUS.PF)
    expect(softNavAggregate.interactionInProgress.watchLongtaskTimer).toBeTruthy()
  })

  test('watchLongtaskTimer is not duplicated on back-to-back newDom events', () => {
    jest.useFakeTimers()
    softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 100 }])
    clearTimeout(softNavAggregate.interactionInProgress.cancellationTimer)

    softNavAggregate.ee.emit('newURL', [101, 'new_location'])
    softNavAggregate.ee.emit('newDom', [102])
    const firstTimerId = softNavAggregate.interactionInProgress.watchLongtaskTimer
    softNavAggregate.ee.emit('newDom', [103])
    expect(softNavAggregate.interactionInProgress.watchLongtaskTimer).toEqual(firstTimerId) // timer should not be reset
    jest.runAllTimers()
    const ixn = softNavAggregate.interactionsToHarvest.get().pop()
    expect(ixn.end).toEqual(103) // but end time should still be latest newDom time
    jest.useRealTimers()
  })

  test('lt extends interaction duration', async () => {
    softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 100 }])
    softNavAggregate.ee.emit('newURL', [500, 'new_location'])
    softNavAggregate.ee.emit('newDom', [1000]) // if ixn naturally ended here, it would have end time of 1000

    await wait(1000)
    // jest.advanceTimersByTime(1000)
    softNavAggregate.ee.emit('long-task', [{ start: 1500, end: 2000 }]) // at T=1000, the 5s watch window started; at T=2000, a long task is reported
    await (wait(NO_LONG_TASK_WINDOW - 1000))
    // jest.advanceTimersByTime(NO_LONG_TASK_WINDOW - 1000) // this is the time at which the ixn should have ended IF there were no long task; we're checking that the timeout was reset
    expect(softNavAggregate.interactionInProgress).toBeTruthy()
    expect(softNavAggregate.interactionInProgress.status).toEqual(INTERACTION_STATUS.PF) // ixn is still pending

    const ixn = softNavAggregate.interactionInProgress
    await wait(1000)
    // jest.advanceTimersByTime(1000) // T=6000, the ixn should end as there were no more long tasks
    expect(softNavAggregate.interactionInProgress).toBeNull()
    expect(ixn.status).toEqual(INTERACTION_STATUS.FIN)
    expect(ixn.end).toEqual(2000) // the ixn end time is set to the long task end time rather than the earlier newDom time
  }, 10000)

  test('multiple lt extend interaction duration correctly', async () => {
    softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 100 }])
    softNavAggregate.ee.emit('newURL', [500, 'new_location'])
    softNavAggregate.ee.emit('newDom', [1000])

    await wait(2000)
    softNavAggregate.ee.emit('long-task', [{ end: 3000 }])
    await wait(500)
    softNavAggregate.ee.emit('long-task', [{ end: 3500 }])
    await wait(3500)
    softNavAggregate.ee.emit('long-task', [{ end: 7000 }])
    expect(softNavAggregate.interactionInProgress).toBeTruthy()

    const ixn = softNavAggregate.interactionInProgress
    await wait(NO_LONG_TASK_WINDOW)
    expect(ixn.end).toEqual(7000) // the ixn end time is set to the last long task end time
  }, 15000)

  test('pending-finish interaction is finished on a new UI event', async () => {
    softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 100 }])
    softNavAggregate.ee.emit('newURL', [500, 'new_location'])
    softNavAggregate.ee.emit('newDom', [1000])
    expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(0)

    await wait(2000)
    const prevIxn = softNavAggregate.interactionInProgress
    expect(prevIxn).toBeTruthy()

    softNavAggregate.ee.emit('newUIEvent', [{ type: 'submit', timeStamp: 3000 }])
    expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(1) // the previous ixn should be buffered for harvest
    expect(prevIxn.status).toEqual(INTERACTION_STATUS.FIN) // the previous ixn should be marked as finished
    expect(prevIxn.end).toEqual(1000)
    expect(softNavAggregate.interactionInProgress).toBeTruthy() // a new ixn should be created
    expect(softNavAggregate.interactionInProgress).not.toEqual(prevIxn)
  })
})

test('double precision Event DOMHighResTimestamp (microsec) is floored to ms and isActiveDuring with now() works', () => {
  const preciseCurrentTime = performance.now()
  const currentTime = Date.now() // this value is expected to be a truncated version of preciseCurrentTime, e.g. 421 ms vs 421.291 ms

  softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: preciseCurrentTime }])
  expect(softNavAggregate.interactionInProgress.isActiveDuring(currentTime)).toBeTruthy()
  expect(Number.isInteger(softNavAggregate.interactionInProgress.start)).toBeTruthy()
})

describe('getInteractionFor', () => {
  test('grabs the right active interaction for a timestamp', () => {
  // initial page load ixn is ongoing at this point
    expect(softNavAggregate.getInteractionFor(performance.now())).toBe(softNavAggregate.initialPageLoadInteraction)

    softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: performance.now() }])
    const currentTime = performance.now()
    expect(softNavAggregate.getInteractionFor(currentTime)).toBe(softNavAggregate.interactionInProgress) // UI interaction is chosen over initialPageLoad

    softNavAggregate.interactionInProgress.forceSave = true
    expect(softNavAggregate.interactionInProgress.done()).toEqual(true) // this would mark the ixn as finished and queued for harvest
    expect(softNavAggregate.getInteractionFor(currentTime)).toBe(softNavAggregate.interactionsToHarvest.get()[0]) // queued+completed UI interaction is STILL chosen over initialPageLoad

    softNavAggregate.interactionsToHarvest.get()[0].status = 'cancelled'
    expect(softNavAggregate.getInteractionFor(currentTime)).toBe(softNavAggregate.initialPageLoadInteraction) // cancelled ixn not considered (even if queued--not possible atm)
    const holdIxn = softNavAggregate.interactionsToHarvest.get()[softNavAggregate.interactionsToHarvest.get().length - 1]
    expect(softNavAggregate.getInteractionFor(currentTime)).toBe(softNavAggregate.initialPageLoadInteraction) // cancelled (untracked) ixn not considered; falls back to iPL

    const loadTimeSubscriber = jest.mocked(loadTimeModule.loadTime.subscribe).mock.calls[0][0]
    loadTimeSubscriber({ value: performance.now() })
    expect(softNavAggregate.getInteractionFor(performance.now())).toBeUndefined() // no in progress ixn and iPL has already closed

    holdIxn.status = 'finished'
    // now we have an array of 2: [completed route-change, completed iPL] wherein the route-change duration is wholly within the iPL duration
    expect(softNavAggregate.getInteractionFor(currentTime)).toBe(softNavAggregate.interactionsToHarvest.get()[0])
  })

  test('does consider long task window after hard conditions are met, prior to finish', () => {
    const ipl = softNavAggregate.initialPageLoadInteraction
    softNavAggregate.initialPageLoadInteraction.done(100)

    softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 100 }])
    const ixn = softNavAggregate.interactionInProgress
    softNavAggregate.ee.emit('newURL', [200, 'new_location'])
    expect(ixn.status).toEqual(INTERACTION_STATUS.IP)
    softNavAggregate.ee.emit('newDom', [300])
    expect(ixn.status).toEqual(INTERACTION_STATUS.PF)

    expect(softNavAggregate.interactionInProgress).toBe(ixn)
    expect(softNavAggregate.getInteractionFor(250)).toBe(ixn)
    expect(softNavAggregate.getInteractionFor(50)).toBe(ipl)
    expect(softNavAggregate.getInteractionFor(350)).toBe(ixn)

    softNavAggregate.ee.emit('long-task', [{ end: 500 }])
    expect(softNavAggregate.getInteractionFor(400)).toBe(ixn)
    expect(softNavAggregate.getInteractionFor(600)).toBe(ixn)
  })

  test('does not consider long task window after interaction is finished', () => {
    softNavAggregate.initialPageLoadInteraction.done(100)
    softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 100 }])
    const ixn = softNavAggregate.interactionInProgress
    softNavAggregate.ee.emit('newURL', [200, 'new_location'])
    softNavAggregate.ee.emit('newDom', [300])

    expect(softNavAggregate.interactionInProgress).toBe(ixn)
    expect(softNavAggregate.getInteractionFor(250)).toBe(ixn)
    softNavAggregate.ee.emit('long-task', [{ end: 500 }])
    softNavAggregate.interactionInProgress.done(500)

    expect(softNavAggregate.getInteractionFor(400)).toBe(ixn)
    expect(softNavAggregate.getInteractionFor(600)).toBeUndefined()
  })
})

describe('popstate interactions', () => {
  test('do become route change if first interaction on page', () => {
    const origUrl = window.location.href
    const newUrl = 'http://myurl.com'
    // Because JSDOM doesn't support modifying the location directly, we need to do this:
    delete window.location
    window.location = new URL(newUrl) // location is normally updated by the time popstate event occurs

    softNavAggregate.ee.emit('newUIEvent', [{ type: POPSTATE_TRIGGER, timeStamp: 100 }])
    const ixn = softNavAggregate.interactionInProgress
    expect(ixn).toBeTruthy()
    expect(ixn.trigger).toEqual(POPSTATE_TRIGGER)

    softNavAggregate.ee.emit('newURL', [101, newUrl])
    expect(ixn.newURL).toEqual(newUrl)
    expect(ixn.oldURL).toEqual(origUrl)
    expect(softNavAggregate.latestHistoryUrl).toEqual(newUrl)

    const newUrl2 = 'http://myurl2.com'
    softNavAggregate.ee.emit('newURL', [102, newUrl2]) // back to back url changes should update the newURL
    expect(ixn.newURL).toEqual(newUrl2)
    expect(ixn.oldURL).toEqual(origUrl)
    expect(softNavAggregate.latestHistoryUrl).toEqual(newUrl2)
  })

  test('do not affect each other when emitted back-to-back', () => {
    const firstUrl = 'http://myurl.com'
    softNavAggregate.ee.emit('newUIEvent', [{ type: POPSTATE_TRIGGER, timeStamp: 100 }])
    softNavAggregate.ee.emit('newURL', [101, firstUrl])

    const secondUrl = 'http://myotherurl.com'
    softNavAggregate.ee.emit('newUIEvent', [{ type: POPSTATE_TRIGGER, timeStamp: 105 }])
    softNavAggregate.ee.emit('newURL', [106, secondUrl])

    expect(softNavAggregate.interactionInProgress.oldURL).toEqual(firstUrl)
    expect(softNavAggregate.interactionInProgress.newURL).toEqual(secondUrl)
    expect(softNavAggregate.latestHistoryUrl).toEqual(secondUrl)
  })

  test('are merged into an immediately preceding click', () => {
    softNavAggregate.ee.emit('newUIEvent', [{ type: 'click', timeStamp: 100, target: { tagName: 'a' } }])
    softNavAggregate.ee.emit('newUIEvent', [{ type: POPSTATE_TRIGGER, timeStamp: 105 }])
    softNavAggregate.ee.emit('newURL', [110, 'myurl.com'])

    expect(softNavAggregate.interactionInProgress.trigger).toEqual('click')
    expect(softNavAggregate.interactionInProgress.oldURL).toEqual(window.location.href)
    expect(softNavAggregate.interactionInProgress.newURL).toEqual('myurl.com')
  })

  test('are NOT merged into a preceeding click if click happened some time ago', () => {
    softNavAggregate.ee.emit('newUIEvent', [{ type: 'click', timeStamp: 100, target: { tagName: 'a' } }])
    softNavAggregate.ee.emit('newUIEvent', [{ type: POPSTATE_TRIGGER, timeStamp: 101 + POPSTATE_MERGE_WINDOW }])

    expect(softNavAggregate.interactionInProgress.trigger).toEqual(POPSTATE_TRIGGER)
  })

  test('are not affected by an immediately preceding history change', () => {
    softNavAggregate.ee.emit('newURL', [100, 'myfirsturl.com'])
    softNavAggregate.ee.emit('newUIEvent', [{ type: POPSTATE_TRIGGER, timeStamp: 105 }])
    softNavAggregate.ee.emit('newURL', [110, 'mysecondurl.com'])

    expect(softNavAggregate.interactionInProgress.trigger).toEqual(POPSTATE_TRIGGER)
    expect(softNavAggregate.interactionInProgress.oldURL).toEqual('myfirsturl.com')
    expect(softNavAggregate.interactionInProgress.newURL).toEqual('mysecondurl.com')
  })
})

test('interactions are backed up when pre harvesting', () => {
  const loadTimeSubscriber = jest.mocked(loadTimeModule.loadTime.subscribe).mock.calls[0][0]
  loadTimeSubscriber({ value: performance.now() })
  softNavAggregate.makeHarvestPayload(true) // this flag is on during typical interval harvests except for unload

  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(0)
  softNavAggregate.interactionsToHarvest.reloadSave()
  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(1)
})

test('calling done on the initialPageLoad actually closes it correctly', () => {
  expect(softNavAggregate.initialPageLoadInteraction).toBeTruthy()
  let endTime = performance.now()
  let ipl = softNavAggregate.initialPageLoadInteraction
  softNavAggregate.initialPageLoadInteraction.done(endTime)
  expect(softNavAggregate.initialPageLoadInteraction).toBe(ipl)
  expect(ipl.end).toEqual(endTime)
  expect(ipl.status).toEqual(INTERACTION_STATUS.FIN)
  expect(softNavAggregate.interactionsToHarvest.get()).toEqual([ipl])
})

describe('back up buffer is cleared when', () => { // prevent mem leak
  beforeEach(() => {
    const loadTimeSubscriber = jest.mocked(loadTimeModule.loadTime.subscribe).mock.calls[0][0]
    loadTimeSubscriber({ value: performance.now() })
    softNavAggregate.makeHarvestPayload(true)
  })

  test('harvest was blocked, or sent successfully without retry response', () => {
    softNavAggregate.postHarvestCleanup({ sent: true, retry: false }) // when HTTP status returns 0
    expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(0)

    softNavAggregate.interactionsToHarvest.reloadSave() // backup buffer does not hold onto stale data
    expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(0)
  })
  test('harvest is sent and got a retry response', () => {
    softNavAggregate.postHarvestCleanup({ sent: true, retry: true })
    expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(1)

    softNavAggregate.interactionsToHarvest.reloadSave() // backup buffer does not duplicate retrying data
    expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(1)
  })
})

describe('obfuscation checks should preserve keys and system values', () => {
  let localAgent, localAggregate

  beforeEach(async () => {
    localAgent = setupAgent({
      init: {
        soft_navigations: { enabled: true },
        obfuscate: [
          { regex: /sensitive/g, replacement: 'OBFUSCATED', eventFilter: ['AjaxRequest', 'BrowserInteraction'] },
          { regex: /ajax/ig, replacement: 'AJAX', eventFilter: ['AjaxRequest'] },
          { regex: /request/ig, replacement: 'REQUEST', eventFilter: ['AjaxRequest'] },
          { regex: /response/ig, replacement: 'RESPONSE', eventFilter: ['AjaxRequest'] }
        ]
      }
    })
    const localInstrument = new SoftNav(localAgent)
    await localInstrument.onAggregateImported
    localAggregate = localInstrument.featAggregate

    localAggregate.ee.emit('rumresp', [{ spa: 1 }])
    await new Promise(process.nextTick)
  })

  afterEach(() => {
    resetAgent(localAgent)
  })

  test('for ajax nodes', async () => {
    const ajaxEvent = {
      startTime: 1000,
      endTime: 2000,
      method: 'GET',
      status: 200,
      domain: 'example.com',
      path: '/api/data',
      requestSize: 123,
      responseSize: 456,
      type: 'XMLHttpRequest',
      callbackDuration: 0,
      spanId: 'sensitiveSpanId',
      traceId: 'sensitiveTraceId',
      spanTimestamp: 3000,
      [AJAX_ID]: 'sensitiveAjaxRequestId',
      requestHeaders: { sensitiveRequestHeader1: 'sensitiveRequestHeaderValue1' },
      requestQuery: 'sensitiveRequestQuery',
      requestBody: 'sensitiveRequestData',
      responseHeaders: { sensitiveResponseHeader1: 'sensitiveResponseHeaderValue1' },
      responseBody: 'sensitiveResponseBody'
    }

    localAggregate.ee.emit('ajax', [ajaxEvent, {}])
    localAggregate.initialPageLoadInteraction.done(performance.now() + 200)
    await new Promise(process.nextTick)

    const serializedPayload = localAggregate.makeHarvestPayload(false)
    const decoded = qp.decode(serializedPayload.body)
    const iplInteraction = decoded[0]
    const ajaxNode = iplInteraction.children.find(c => c.type === 'ajax')

    expect(ajaxNode).toEqual(expect.objectContaining({
      start: 1000,
      end: 2000,
      callbackEnd: 2000,
      callbackDuration: 0,
      method: 'GET',
      status: 200,
      domain: 'example.com',
      path: '/api/data',
      requestBodySize: 123,
      responseBodySize: 456,
      requestedWith: 'XMLHttpRequest',
      nodeId: expect.any(String), // the actual value doesn't matter for this test; bel-node nodeSeen is a singleton the value may change
      guid: 'sensitiveSpanId',
      traceId: 'sensitiveTraceId',
      timestamp: 3000,
      type: 'ajax'
    }))

    const checkChildren = (expectedObject) => expect(ajaxNode.children).toEqual(expect.arrayContaining([expect.objectContaining(expectedObject)]))
    checkChildren({ key: 'ajaxRequest.id', value: 'sensitiveAjaxRequestId' }) // reserved/system field keys

    // keys should not be obfuscated
    checkChildren({ key: 'requestHeaders', value: '{"OBFUSCATEDREQUESTHeader1":"OBFUSCATEDREQUESTHeaderValue1"}' })
    checkChildren({ key: 'requestQuery', value: 'OBFUSCATEDREQUESTQuery' })
    checkChildren({ key: 'requestBody', value: 'OBFUSCATEDREQUESTData' })
    checkChildren({ key: 'responseHeaders', value: '{"OBFUSCATEDRESPONSEHeader1":"OBFUSCATEDRESPONSEHeaderValue1"}' })
    checkChildren({ key: 'responseBody', value: 'OBFUSCATEDRESPONSEBody' })
  })

  test('for browser interaction nodes', async () => {
    localAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 100 }])
    localAggregate.interactionInProgress.customAttributes.sensitiveFoo = 'sensitiveFooValue'
    localAggregate.interactionInProgress.forceSave = true
    localAggregate.interactionInProgress.done(performance.now())
    await new Promise(process.nextTick)

    const serializedPayload = localAggregate.makeHarvestPayload(false)
    const decoded = qp.decode(serializedPayload.body)
    const browserInteraction = decoded[0]
    expect(browserInteraction.type).toBe('interaction')
    const checkChildren = (expectedObject) => expect(browserInteraction.children).toEqual(expect.arrayContaining([expect.objectContaining(expectedObject)]))
    checkChildren({ key: 'sensitiveFoo', value: 'OBFUSCATEDFooValue' })
  })
})

describe('serialized payload shares one string table across all nodes', () => {
  const stringAttributes = node => Object.fromEntries(node.children.filter(c => c.type === 'stringAttribute').map(c => [c.key, c.value]))
  const createInteraction = (start, oldURL, newURL) => {
    const ixn = new Interaction('click', start, undefined, oldURL)
    ixn.newURL = newURL
    ixn.end = start + 100
    return ixn
  }
  const createAjaxNode = (overrides) => new AjaxNode({ method: 'GET', status: 200, domain: 'example.com', requestSize: 0, responseSize: 5, type: 'fetch', startTime: 1010, endTime: 1020, [AJAX_ID]: overrides.path, ...overrides })
  const serializeAndDecode = (interactions, jsAttributes = {}) => {
    const agentRef = Object.assign(Object.create(softNavAggregate.agentRef), { info: { ...softNavAggregate.agentRef.info, jsAttributes } })
    return qp.decode(softNavAggregate.serializer.call({ agentRef, interactionObfuscator: softNavAggregate.interactionObfuscator, ajaxObfuscator: softNavAggregate.ajaxObfuscator }, interactions))
  }

  test('repeated attribute values and urls decode correctly in 2nd+ interactions', () => {
    const jsAttributes = { 'enduser.id': 'jdoe', customer: 'acme', professional: 'jdoe' } // 2 attributes with the same value => the later one is a back-reference
    const decoded = serializeAndDecode([
      createInteraction(1000, 'https://example.com/a', 'https://example.com/a'), // no url change => newURL is a back-reference to oldURL
      createInteraction(2000, 'https://example.com/a', 'https://example.com/b'),
      createInteraction(3000, 'https://example.com/b', 'https://example.com/b')
    ], jsAttributes)

    expect(decoded).toHaveLength(3)
    decoded.forEach(ixn => expect(stringAttributes(ixn)).toEqual(jsAttributes))
    expect(decoded.map(ixn => [ixn.oldURL, ixn.newURL])).toEqual([
      ['https://example.com/a', 'https://example.com/a'],
      ['https://example.com/a', 'https://example.com/b'],
      ['https://example.com/b', 'https://example.com/b']
    ])
  })

  test('repeated strings inside ajax child nodes decode correctly and never pick up a sibling\'s payload', () => {
    const first = createInteraction(1000, 'https://example.com/a', 'https://example.com/b')
    first.addChild(createAjaxNode({ path: '/failing', status: 500, requestBody: 'FAILING-BODY', responseBody: 'FAILING-RESPONSE' }))
    first.addChild(createAjaxNode({ path: '/same', gql: { operationName: 'same', operationType: 'same', operationFramework: 'GraphQL' } })) // value repeated within the node
    first.addChild(createAjaxNode({ path: '/plain' }))
    const second = createInteraction(2000, 'https://example.com/b', 'https://example.com/c')
    second.addChild(createAjaxNode({ path: '/same', gql: { operationName: 'again', operationType: 'again', operationFramework: 'GraphQL' } }))

    const decoded = serializeAndDecode([first, second])

    const ajaxChildren = ixn => ixn.children.filter(c => c.type === 'ajax')
    const [failing, same, plain] = ajaxChildren(decoded[0])
    expect(failing.path).toBe('/failing')
    expect(stringAttributes(failing)).toEqual({ [AJAX_ID]: '/failing', requestBody: 'FAILING-BODY', responseBody: 'FAILING-RESPONSE' })
    expect(same.path).toBe('/same')
    expect(stringAttributes(same)).toEqual({ operationName: 'same', operationType: 'same', operationFramework: 'GraphQL', [AJAX_ID]: '/same' })
    expect(plain.path).toBe('/plain')
    expect(stringAttributes(plain)).toEqual({ [AJAX_ID]: '/plain' })
    expect(stringAttributes(ajaxChildren(decoded[1])[0])).toEqual({ operationName: 'again', operationType: 'again', operationFramework: 'GraphQL', [AJAX_ID]: '/same' })
  })
})

function wait (ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}
