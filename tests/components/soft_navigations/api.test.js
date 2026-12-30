import { Instrument as SoftNav } from '../../../src/features/soft_navigations/instrument'
import { resetAgent, setupAgent } from '../setup-agent'
import { AJAX_ID } from '../../../src/features/ajax/aggregate/constants'

import querypack from '@newrelic/nr-querypack'

/**
 * Test `.interaction gets ixn retroactively too when processed late after ee buffer drain` is a bit
 * flaky so add a retry for this file.
 */
jest.retryTimes(5)

const INTERACTION_API = 'api-ixn'
let mainAgent

beforeAll(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'performance'] }) // to aid new long task window heuristics as default ixn will need to wait additional 5s to finish
  mainAgent = setupAgent({
    init: {
      soft_navigations: { enabled: true }
    }
  })
})

let softNavAggregate
let bodySpy

beforeEach(async () => {
  // to prevent xmlhttprequest errors in jest
  const xhrMockClass = () => ({
    open: jest.fn(),
    send: jest.fn(),
    setRequestHeader: jest.fn(),
    addEventListener: jest.fn()
  })

  global.XMLHttpRequest = jest.fn().mockImplementation(xhrMockClass)

  const softNavInstrument = new SoftNav(mainAgent)
  await new Promise(process.nextTick)
  softNavAggregate = softNavInstrument.featAggregate

  softNavAggregate.ee.emit('rumresp', [{ spa: 1 }])
  await new Promise(process.nextTick)
  jest.clearAllTimers() // prevents the IPL harvest after RUM flags w/ setTimeout of 0; this is for better test consistency

  softNavAggregate.initialPageLoadInteraction = null
})

afterEach(() => {
  bodySpy?.mockRestore()
  bodySpy = undefined
  resetAgent(mainAgent)
  jest.clearAllMocks()
})

test('.interaction gets current or creates new api ixn', () => {
  softNavAggregate.initialPageLoadInteraction = { isActiveDuring: () => true }
  const ixn1 = mainAgent.interaction()
  expect(getIxnContext(ixn1).associatedInteraction).toBe(softNavAggregate.initialPageLoadInteraction) // should grab the iPL if it's still open and no other ixn in progress

  softNavAggregate.ee.emit('newUIEvent', [{ type: 'submit', timeStamp: 12 }])
  expect(softNavAggregate.interactionInProgress).toBeTruthy()
  expect(getIxnContext(mainAgent.interaction()).associatedInteraction).toBe(softNavAggregate.interactionInProgress)

  softNavAggregate.interactionInProgress.done()
  expect(softNavAggregate.interactionInProgress).toBeNull()
  const ixn2 = mainAgent.interaction()
  expect(getIxnContext(ixn2).associatedInteraction).toBe(softNavAggregate.initialPageLoadInteraction) // should fallback to the iPL once the UI ixn is over

  softNavAggregate.initialPageLoadInteraction = null
  mainAgent.interaction()
  expect(softNavAggregate.interactionInProgress.trigger).toEqual('api') // once iPL is over, get creates a new api ixn
  expect(softNavAggregate.interactionInProgress.cancellationTimer).toBeUndefined()
})

test('.interaction with targetPageLoad binds to retained IPL without opening api ixn', () => {
  const fakeIpl = {
    trigger: 'initialPageLoad',
    isActiveDuring: () => true
  }
  softNavAggregate.initialPageLoadInteraction = fakeIpl

  const defaultIxn = mainAgent.interaction()
  expect(getIxnContext(defaultIxn).associatedInteraction.trigger).toEqual('api') // default interaction() still cannot target iPL
  defaultIxn.end()

  const iplIxn = mainAgent.interaction({ targetPageLoad: true })
  expect(getIxnContext(iplIxn).associatedInteraction).toBe(fakeIpl)
  expect(softNavAggregate.interactionInProgress).toBeNull()
})

test('.interaction creates new api ixn when IPL is finished, while targetPageLoad still returns finished IPL', () => {
  const finishedIpl = {
    trigger: 'initialPageLoad',
    status: 'finished',
    isActiveDuring: () => false
  }
  softNavAggregate.initialPageLoadInteraction = finishedIpl

  const apiIxn = mainAgent.interaction()
  const apiCtx = getIxnContext(apiIxn)
  expect(apiCtx.associatedInteraction.trigger).toEqual('api')
  expect(softNavAggregate.interactionInProgress).toBe(apiCtx.associatedInteraction)

  const iplIxn = mainAgent.interaction({ targetPageLoad: true })
  expect(getIxnContext(iplIxn).associatedInteraction).toBe(finishedIpl)
  expect(getIxnContext(iplIxn).associatedInteraction.status).toEqual('finished')
  expect(softNavAggregate.interactionInProgress).toBe(apiCtx.associatedInteraction)
})

test('.interaction returns a different new context for every call', () => {
  const ixn1 = mainAgent.interaction()
  const ixn2 = mainAgent.interaction()
  expect(ixn1).not.toBe(ixn2)
  expect(getIxnContext(ixn1).associatedInteraction).toBe(getIxnContext(ixn2).associatedInteraction) // both handles should still be pointing to the same interaction

  softNavAggregate.interactionInProgress.done()
  const ixn3 = mainAgent.interaction()
  expect(getIxnContext(ixn1).associatedInteraction).toBeTruthy() // old ixn is retained on handles
  expect(getIxnContext(ixn3).associatedInteraction).not.toEqual(getIxnContext(ixn1).associatedInteraction) // new handle should point to new interaction
})

test('open api ixn ignores UI events and auto closes after history & dom change', () => {
  const ixn = mainAgent.interaction()
  const ixnContext = getIxnContext(ixn)
  softNavAggregate.ee.emit('newUIEvent', [{ type: 'submit', timeStamp: 12 }])
  expect(softNavAggregate.interactionInProgress).toBe(ixnContext.associatedInteraction)
  expect(softNavAggregate.interactionInProgress.trigger).toEqual('api')

  softNavAggregate.ee.emit('newURL', [23, 'example.com'])
  softNavAggregate.ee.emit('newDom', [34])
  jest.runOnlyPendingTimers() // simulate no long task timeout so the ixn can close
  expect(softNavAggregate.interactionInProgress).toBeNull()
  expect(ixnContext.associatedInteraction.status).toEqual('finished')
})

test('.end closes interactions (by default, cancels them)', () => {
  softNavAggregate.ee.emit('newUIEvent', [{ type: 'submit', timeStamp: 12 }])
  let ixn = mainAgent.interaction()
  let ixnContext = getIxnContext(ixn)
  ixn.end()
  expect(ixnContext.associatedInteraction.trigger).toEqual('submit')
  expect(ixnContext.associatedInteraction.status).toEqual('cancelled')

  ixn = mainAgent.interaction()
  ixnContext = getIxnContext(ixn)
  ixn.end()
  expect(ixnContext.associatedInteraction.trigger).toEqual('api')
  expect(ixnContext.associatedInteraction.status).toEqual('cancelled')
  expect(softNavAggregate.interactionInProgress).toBeNull()
  expect(softNavAggregate.domObserver.cb).toBeUndefined() // observer should be disconnected with .end too
})

test('multiple .end on one ixn results in only the first taking effect', () => {
  const ixn = mainAgent.interaction()
  const ixnContext = getIxnContext(ixn)

  ixnContext.associatedInteraction.forceSave = true
  softNavAggregate.ee.emit(`${INTERACTION_API}-end`, [100], ixnContext)
  softNavAggregate.ee.emit(`${INTERACTION_API}-end`, [200], ixnContext)
  softNavAggregate.ee.emit(`${INTERACTION_API}-end`, [300], ixnContext)

  expect(ixnContext.associatedInteraction.status).toEqual('finished')
  expect(ixnContext.associatedInteraction.end).toEqual(100)
})

test('.interaction with waitForEnd flag keeps ixn open until .end', () => {
  softNavAggregate.ee.emit('newUIEvent', [{ type: 'submit', timeStamp: 12 }])

  let ixn = mainAgent.interaction({ waitForEnd: true })
  let ixnContext = getIxnContext(ixn)
  softNavAggregate.ee.emit('newURL', [23, 'example.com'])
  softNavAggregate.ee.emit('newDom', [34])
  jest.runOnlyPendingTimers() // even after no long task window, the ixn should remain open

  expect(softNavAggregate.interactionInProgress.status).toEqual('pending finish')
  softNavAggregate.ee.emit(`${INTERACTION_API}-end`, [45], ixnContext)
  expect(softNavAggregate.interactionInProgress).toBeNull()
  expect(ixnContext.associatedInteraction.end).toEqual(45)

  ixn = mainAgent.interaction({ waitForEnd: true }) // on new api ixn
  ixnContext = getIxnContext(ixn)
  softNavAggregate.ee.emit('newURL', [70, 'example.com'])
  softNavAggregate.ee.emit('newDom', [80])
  jest.runOnlyPendingTimers()

  expect(softNavAggregate.interactionInProgress.status).toEqual('pending finish')
  softNavAggregate.ee.emit(`${INTERACTION_API}-end`, [90], ixnContext)
  expect(softNavAggregate.interactionInProgress).toBeNull()
  expect(ixnContext.associatedInteraction.end).toEqual(90)
})

test('.save forcibly harvest any would-be cancelled ixns', async () => {
  let ixn = mainAgent.interaction().save()
  let ixnContext = getIxnContext(ixn)
  softNavAggregate.ee.emit(`${INTERACTION_API}-end`, [100], ixnContext)
  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(1)
  expect(ixnContext.associatedInteraction.end).toEqual(100)

  softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 200 }])
  ixn = mainAgent.interaction().save()
  ixnContext = getIxnContext(ixn)
  softNavAggregate.ee.emit('newUIEvent', [{ type: 'keydown', timeStamp: 210 }])
  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(2)
  expect(ixnContext.associatedInteraction.end).toBeGreaterThan(ixnContext.associatedInteraction.start) // thisCtx is still referencing the first keydown ixn

  mainAgent.interaction().save().end()
  await new Promise(process.nextTick)
  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(3)
})

test('.ignore forcibly discard any would-be harvested ixns', () => {
  softNavAggregate.ee.emit('newUIEvent', [{ type: 'submit', timeStamp: 12 }])
  mainAgent.interaction().ignore()
  softNavAggregate.ee.emit('newURL', [23, 'example.com'])
  softNavAggregate.ee.emit('newDom', [34])
  jest.runOnlyPendingTimers()
  expect(softNavAggregate.interactionInProgress).toBeNull()
  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(0)

  const ixn = mainAgent.interaction({ waitForEnd: true }).ignore().save() // ignore ought to override this
  ixn.end()
  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(0)
  expect(getIxnContext(ixn).associatedInteraction.status).toEqual('cancelled')
})

test('.getContext stores values scoped to each ixn', () => {
  let hasRan = false
  mainAgent.interaction().getContext(privCtx => { privCtx.someVar = true })
  mainAgent.interaction().getContext(privCtx => {
    expect(privCtx.someVar).toEqual(true)
    hasRan = true
  })

  jest.runOnlyPendingTimers() // execute the setTimeout used by getContext internally
  expect(hasRan).toEqual(true)
  mainAgent.interaction().end()

  hasRan = false
  mainAgent.interaction().getContext(privCtx => {
    expect(privCtx.someVar).toBeUndefined() // two separate interactions should not share the same data store
    hasRan = true
  })
  jest.runOnlyPendingTimers()
  expect(hasRan).toEqual(true)
})

test('.onEnd queues callbacks for right before ixn is done', () => {
  let hasRan = false
  const ixn1 = mainAgent.interaction().getContext(privCtx => { privCtx.someVar = true })
  jest.runOnlyPendingTimers()
  ixn1.onEnd(privCtx => {
    expect(privCtx.someVar).toEqual(true) // should have access to the same data store as getContext
    hasRan = true
    ixn1.save() // should be able to force save this would-be discarded ixn
  }).end()
  expect(hasRan).toEqual(true)
  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(1)

  hasRan = false
  const ixn2 = mainAgent.interaction().save()
  ixn2.onEnd(() => {
    hasRan = true
    ixn2.ignore()
  }).end()
  expect(hasRan).toEqual(true)
  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(1) // ixn was discarded
})

test('.setCurrentRouteName updates the targetRouteName of current ixn and is tracked for new ixn', () => {
  const firstRoute = 'route_X'
  const middleRoute = 'route_Y'
  const lastRoute = 'route_Z'
  let ixn = mainAgent.interaction() // a new ixn would start with undefined old & new routes
  let ixnContext = getIxnContext(ixn)
  mainAgent.setCurrentRouteName(firstRoute)
  expect(ixnContext.associatedInteraction.oldRoute).toBeNull()
  expect(ixnContext.associatedInteraction.newRoute).toEqual(firstRoute)
  ixn.end()

  ixn = mainAgent.interaction() // most recent route should be maintained
  ixnContext = getIxnContext(ixn)
  expect(ixnContext.associatedInteraction.oldRoute).toEqual(firstRoute)
  expect(ixnContext.associatedInteraction.newRoute).toBeUndefined()
  mainAgent.setCurrentRouteName(middleRoute)
  mainAgent.setCurrentRouteName(lastRoute)
  expect(ixnContext.associatedInteraction.oldRoute).toEqual(firstRoute)
  expect(ixnContext.associatedInteraction.newRoute).toEqual(lastRoute)
  ixn.end()

  mainAgent.setCurrentRouteName(middleRoute) // setCurrentRouteName doesn't need an existing ixn to function, but the change should still carry forward
  ixn = mainAgent.interaction()
  ixnContext = getIxnContext(ixn)
  expect(ixnContext.associatedInteraction.oldRoute).toEqual(middleRoute)
})

test('.setName can change customName and trigger of ixn', () => {
  const ixn = mainAgent.interaction().setName('quack', 'moo')
  const ixnContext = getIxnContext(ixn)
  expect(ixnContext.associatedInteraction.customName).toEqual('quack')
  expect(ixnContext.associatedInteraction.trigger).toEqual('moo')
})

test('.actionText and .setAttribute add attributes to ixn specifically', () => {
  let ixn = mainAgent.interaction().actionText('title')
  let ixnContext = getIxnContext(ixn)
  ixn.setAttribute('key_1', 'value_1')
  ixn.setAttribute('key_1', 'value_2').end()
  expect(ixnContext.associatedInteraction.customAttributes.actionText).toEqual('title')
  expect(ixnContext.associatedInteraction.customAttributes.key_1).toEqual('value_2')

  ixn = mainAgent.interaction()
  ixnContext = getIxnContext(ixn)
  expect(ixnContext.associatedInteraction.customAttributes.actionText).toBeUndefined()
  expect(ixnContext.associatedInteraction.customAttributes.key_1).toBeUndefined()
})

// This isn't just an API test; it double serves as data validation on the querypack payload output.
test('multiple finished ixns retain the correct start/end timestamps in payload', async () => {
  const performanceNowSpy = jest.spyOn(performance, 'now')

  performanceNowSpy.mockReturnValue(0)
  let ixnContext = getIxnContext(mainAgent.interaction())
  ixnContext.associatedInteraction.nodeId = 1
  ixnContext.associatedInteraction.id = 'some_id'
  ixnContext.associatedInteraction.forceSave = true
  performanceNowSpy.mockReturnValue(200)
  mainAgent.interaction().end()

  performanceNowSpy.mockReturnValue(300)
  ixnContext = getIxnContext(mainAgent.interaction())
  ixnContext.associatedInteraction.nodeId = 2
  ixnContext.associatedInteraction.id = 'some_other_id'
  ixnContext.associatedInteraction.forceSave = true
  performanceNowSpy.mockReturnValue(500)
  mainAgent.interaction().end()

  performanceNowSpy.mockReturnValue(700)
  ixnContext = getIxnContext(mainAgent.interaction())
  ixnContext.associatedInteraction.nodeId = 3
  ixnContext.associatedInteraction.id = 'some_another_id'
  ixnContext.associatedInteraction.forceSave = true
  performanceNowSpy.mockReturnValue(1000)
  mainAgent.interaction().end()

  await new Promise(process.nextTick)

  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(3)

  const harvestPayloadBody = softNavAggregate.makeHarvestPayload().body
  const deserializedPayload = querypack.decode(harvestPayloadBody)
  const starts = [0, 300, 700]
  deserializedPayload.forEach(payload => {
    expect(payload.start).toEqual(starts.shift())
  })
  // WARN: Double check decoded output & behavior or any introduced bugs before changing the follow line's static string.
  expect(harvestPayloadBody).toEqual("bel.7;1,,,5k,,,'api,'http://localhost/,1,1,,2,!!!!'some_id,'1,!!;;1,,8c,5k,,,'api,'http://localhost/,1,1,,2,!!!!'some_other_id,'2,!!;;1,,jg,8c,,,'api,'http://localhost/,1,1,,2,!!!!'some_another_id,'3,!!;")

  performanceNowSpy.mockRestore()
})

// This isn't just an API test; it double serves as data validation on the querypack payload output.
test('multiple finished ixns with ajax have correct start/end timestamps (in ajax nodes)', () => {
  softNavAggregate.ee.emit(`${INTERACTION_API}-get`, [1.23])
  let ixnContext = getIxnContext(mainAgent.interaction())
  ixnContext.associatedInteraction.nodeId = 1
  ixnContext.associatedInteraction.id = 'some_id'
  ixnContext.associatedInteraction.forceSave = true
  softNavAggregate.ee.emit(`${INTERACTION_API}-end`, [4.56], ixnContext)

  softNavAggregate.ee.emit('ajax', [{ startTime: 2.34, endTime: 5.67, [AJAX_ID]: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }])
  ixnContext.associatedInteraction.children[0].nodeId = 2
  softNavAggregate.ee.emit('ajax', [{ startTime: 3.45, endTime: 6.78, [AJAX_ID]: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' }])
  ixnContext.associatedInteraction.children[1].nodeId = 3

  softNavAggregate.ee.emit(`${INTERACTION_API}-get`, [10])
  ixnContext = getIxnContext(mainAgent.interaction())
  ixnContext.associatedInteraction.nodeId = 4
  ixnContext.associatedInteraction.id = 'some_other_id'
  ixnContext.associatedInteraction.forceSave = true
  softNavAggregate.ee.emit(`${INTERACTION_API}-end`, [14], ixnContext)

  softNavAggregate.ee.emit('ajax', [{ startTime: 11, endTime: 12, [AJAX_ID]: 'cccccccc-cccc-cccc-cccc-cccccccccccc' }])
  ixnContext.associatedInteraction.children[0].nodeId = 5
  softNavAggregate.ee.emit('ajax', [{ startTime: 12, endTime: 13, [AJAX_ID]: 'dddddddd-dddd-dddd-dddd-dddddddddddd' }])
  ixnContext.associatedInteraction.children[1].nodeId = 6

  expect(softNavAggregate.interactionsToHarvest.get().length).toEqual(2)
  // WARN: Double check decoded output & behavior or any introduced bugs before changing the follow line's static string.
  expect(softNavAggregate.makeHarvestPayload().body).toEqual("bel.7;1,2,1,3,,,'api,'http://localhost/,1,1,,2,!!!!'some_id,'1,!!;2,1,1,3,,,,,,,,,,'2,!!!;5,'ajaxRequest.id,'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa;2,1,2,3,,,,,,,,,,'3,!!!;5,'ajaxRequest.id,'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb;;1,2,9,4,,,'api,'http://localhost/,1,1,,2,!!!!'some_other_id,'4,!!;2,1,a,1,,,,,,,,,,'5,!!!;5,'ajaxRequest.id,'cccccccc-cccc-cccc-cccc-cccccccccccc;2,1,b,1,,,,,,,,,,'6,!!!;5,'ajaxRequest.id,'dddddddd-dddd-dddd-dddd-dddddddddddd;")
})

function getIxnContext (ixn) {
  const contextId = Object.getOwnPropertyNames(ixn)
    .find((key) => key.startsWith('nr@context:'))
  return ixn[contextId]
}

/*
  The api wrapper (setupAPI) swallows anything a handler throws and returns undefined, so "does not throw" is invisible
  unless each chained call's return value is asserted too.
*/
function mockNullBody () {
  bodySpy = jest.spyOn(document, 'body', 'get').mockReturnValue(null)
}

test('.interaction without a document.body does not create an api ixn or observe the dom', () => {
  mockNullBody()
  jest.spyOn(softNavAggregate.domObserver, 'observe')
  jest.spyOn(softNavAggregate, 'setClosureHandlers')
  jest.spyOn(softNavAggregate, 'reportSupportabilityMetric')

  const ixn = mainAgent.interaction()

  expect(ixn).toBeDefined() // the api wrapper returns undefined if the handler threw
  expect(softNavAggregate.interactionInProgress).toBeNull()
  expect(getIxnContext(ixn).associatedInteraction).toBeFalsy()
  expect(softNavAggregate.domObserver.observe).not.toHaveBeenCalled()
  expect(softNavAggregate.setClosureHandlers).not.toHaveBeenCalled()
  expect(softNavAggregate.reportSupportabilityMetric).toHaveBeenCalledWith('SoftNav/Interaction/NoBody/api')
})

test('.interaction with waitForEnd and without a document.body does not throw', () => {
  mockNullBody()

  const ixn = mainAgent.interaction({ waitForEnd: true })

  expect(ixn).toBeDefined()
  expect(getIxnContext(ixn).associatedInteraction).toBeFalsy() // the waitForEnd guard must leave the handle unattached
  expect(softNavAggregate.interactionInProgress).toBeNull()
})

test.each([
  ['setName', ['name', 'custom-trigger']],
  ['setAttribute', ['key', 'value']],
  ['actionText', ['text']],
  ['save', []],
  ['ignore', []],
  ['end', []],
  ['onEnd', [jest.fn()]],
  ['getContext', [jest.fn()]]
])('.%s on an ixn handle created without a document.body is a no-op that returns the handle', (method, args) => {
  mockNullBody()
  const ixn = mainAgent.interaction()
  expect(ixn).toBeDefined()

  expect(ixn[method](...args)).toBe(ixn) // undefined here means the aggregate handler threw and the wrapper swallowed it
  jest.advanceTimersByTime(1) // getContext defers its callback with setTimeout 0
  expect(getIxnContext(ixn).associatedInteraction).toBeFalsy()
  expect(softNavAggregate.interactionInProgress).toBeNull()
})

test('the whole chain on an ixn handle created without a document.body does not throw', () => {
  mockNullBody()

  const ixn = mainAgent.interaction()
    .setName('name')
    .setAttribute('key', 'value')
    .actionText('text')
    .save()
    .ignore()
    .end()

  expect(ixn).toBeDefined()
  expect(getIxnContext(ixn).associatedInteraction).toBeFalsy()
  expect(softNavAggregate.interactionInProgress).toBeNull()
})

test('onEnd and getContext callbacks are never invoked for an ixn handle created without a document.body', () => {
  mockNullBody()
  const onEndCb = jest.fn()
  const getContextCb = jest.fn()

  mainAgent.interaction().onEnd(onEndCb).getContext(getContextCb).end()
  jest.advanceTimersByTime(1)

  expect(onEndCb).not.toHaveBeenCalled()
  expect(getContextCb).not.toHaveBeenCalled()
})

test('.interaction once document.body is back creates a normal api ixn, unaffected by an earlier no-body call', () => {
  mockNullBody()
  const noBodyIxn = mainAgent.interaction()
  bodySpy.mockRestore()
  bodySpy = undefined

  const ixn = mainAgent.interaction()

  expect(softNavAggregate.interactionInProgress.trigger).toEqual('api')
  expect(getIxnContext(ixn).associatedInteraction).toBe(softNavAggregate.interactionInProgress)
  expect(getIxnContext(noBodyIxn).associatedInteraction).toBeFalsy() // the earlier handle stays inert; it is not retroactively attached

  expect(ixn.end()).toBe(ixn)
  expect(softNavAggregate.interactionInProgress).toBeNull()
})

test('.interaction without a document.body still attaches to an ixn already in progress', () => {
  softNavAggregate.ee.emit('newUIEvent', [{ type: 'submit', timeStamp: 12 }])
  const uiIxn = softNavAggregate.interactionInProgress
  expect(uiIxn).toBeTruthy()
  mockNullBody()
  jest.spyOn(softNavAggregate, 'reportSupportabilityMetric')

  const ixn = mainAgent.interaction()

  expect(getIxnContext(ixn).associatedInteraction).toBe(uiIxn) // the body check is only reached when a new ixn would be created
  expect(softNavAggregate.reportSupportabilityMetric).not.toHaveBeenCalledWith('SoftNav/Interaction/NoBody/api')
  expect(ixn.setAttribute('key', 'value')).toBe(ixn)
  expect(uiIxn.customAttributes.key).toEqual('value')
})
