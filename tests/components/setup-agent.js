import { faker } from '@faker-js/faker'
import { setNREUMInitializedAgent } from '../../src/common/window/nreum'
import { configure } from '../../src/loaders/configure/configure'
import { ee } from '../../src/common/event-emitter/contextual-ee'
import { TimeKeeper } from '../../src/common/timing/time-keeper'
import { Connector } from '../../src/common/harvest/connector'
import { Harvester } from '../../src/common/harvest/harvester'
import { EventAggregator } from '../../src/common/aggregate/event-aggregator'

const entityGuid = faker.string.uuid()

/**
 * Sets up a new agent for component testing. This should be called only
 * once per test file. Jest runs each set file in an isolated context but
 * tests within the same file will share the same globals like NREUM.
 *
 * Instead of creating a new agent for each test, you can re-instantiate
 * the instrument or aggregate class.
 *
 * @param agentOverrides
 * @param info
 * @param init
 * @param loaderConfig
 * @param runtime
 * @param {boolean} [stubConnect=true] whether to stub out the Connector's network call. Pass false in tests that need to observe/drive the real connect request (e.g. by spying on `send`).
 * @returns {{aggregator: Aggregator, agentIdentifier: string, licenseKey: string}}
 */
export function setupAgent ({ agentOverrides = {}, info = {}, init = {}, loaderConfig = {}, runtime = {}, stubConnect = true } = {}) {
  const agentIdentifier = faker.string.uuid()

  const eventEmitter = ee.get(agentIdentifier)
  jest.spyOn(eventEmitter, 'on')
  jest.spyOn(eventEmitter, 'addEventListener')
  jest.spyOn(eventEmitter, 'emit')

  if (!info.applicationID) info.applicationID = faker.string.uuid()
  if (!info.licenseKey) info.licenseKey = faker.string.uuid()
  if (!loaderConfig.agentID) loaderConfig.agentID = info.applicationID
  if (!loaderConfig.agentID) loaderConfig.licenseKey = info.licenseKey
  if (!runtime.appMetadata) runtime.appMetadata = { agents: [{ entityGuid }] }

  const fakeAgent = {
    agentIdentifier,
    ee: eventEmitter,
    ...agentOverrides
  }
  fakeAgent.beacons = setBeacons(info, init)
  setNREUMInitializedAgent(agentIdentifier, fakeAgent)
  configure(
    fakeAgent,
    { info, init, loader_config: loaderConfig, runtime, exposed: true },
    'browser-test',
    true
  )
  /* Deliberately does NOT set up `runtime.session`/`runtime.connector`/`runtime.harvester` here: the real
  runtime bootstrap (`ensureRuntimeBootstrap` in instrument-base.js) creates all three exactly once, the
  first time any feature's own `importAggregator` runs for this agent. Every caller of `setupAgent()`
  constructs a real Instrument before touching those properties, so pre-creating them here would just be
  guessing at values the real bootstrap is about to replace anyway. */

  /* TimeKeeper is the one exception: it's normally created by the Connector (see src/common/harvest/connector.js)
  during bootstrap, so tests for any feature that doesn't await that bootstrap never get one "for free" -- they
  need this fallback. */
  if (!fakeAgent.runtime.timeKeeper) {
    fakeAgent.runtime.timeKeeper = new TimeKeeper(fakeAgent.runtime.session)
    fakeAgent.runtime.timeKeeper.processRumRequest({}, 450, 600, Date.now())
  }
  fakeAgent.features = {}
  fakeAgent.sharedAggregator = new EventAggregator()

  // Spy at the prototype level (rather than on an instance) for both classes, since no instance may exist
  // yet -- a prototype spy tracks calls on whichever instance `ensureRuntimeBootstrap` eventually creates.
  // Skip a class whose module is jest.mock()'d (automock assigns mocked methods per-instance, not on the
  // prototype), in which case every new instance already gets its own working jest.fn() for that method.
  /* The Connector always runs during bootstrap, so its network call is stubbed out: component tests have no
  connect service to talk to, and a failed connect would abort the agent. Tests that need the agent "activated"
  provide `runtime.activatedFeatures` (or emit `rumresp`) themselves. */
  if (typeof Connector.prototype.makeConnectRequest === 'function') {
    jest.spyOn(Connector.prototype, 'makeConnectRequest').mockRestore() // reset any stub left by a prior setupAgent() call in this file
    const connectSpy = jest.spyOn(Connector.prototype, 'makeConnectRequest')
    if (stubConnect) {
      /* The Connector swaps in a fresh TimeKeeper before connecting; mimic a completed connect by readying it, so
      features under test can still convert timestamps the way they could before the Connector ran in component tests.
      Only the agent created by this setupAgent() call is readied (the Connector's own agent reference is private, so the
      stub can't look its owner up), which keeps agents from earlier calls in the same file untouched. */
      connectSpy.mockImplementation(() => {
        const { timeKeeper } = fakeAgent.runtime
        if (timeKeeper && !timeKeeper.ready) timeKeeper.processRumRequest({}, 450, 600, Date.now())
        return false
      })
    }
  }
  if (typeof Harvester.prototype.triggerHarvestFor === 'function') {
    jest.spyOn(Harvester.prototype, 'triggerHarvestFor')
  }

  return fakeAgent
}

export function resetAgent (agentRef) {
  resetAgentEventEmitter(agentRef)
  resetAggregator(agentRef)
  resetSession(agentRef)
  agentRef.runtime.isRecording = false
}

function setBeacons (info, init) {
  const beacons = new Set([info.beacon, info.errorBeacon])
  if (init.proxy?.beacon) beacons.add(init.proxy.beacon)
  return [...beacons]
}

function resetAgentEventEmitter (agentRef) {
  const eventEmitter = agentRef.ee
  const onCalls = eventEmitter.on?.mock?.calls || []
  const addEventListenerCalls = eventEmitter.addEventListener?.mock?.calls || []
  const listeners = [...onCalls, ...addEventListenerCalls]

  listeners.forEach(([type, fn]) => eventEmitter.removeEventListener(type, fn))

  eventEmitter.backlog = {}
}

function resetAggregator (agentRef) {
  agentRef.sharedAggregator.clear()
}

function resetSession (agentRef) {
  agentRef.runtime.session?.reset()
}
