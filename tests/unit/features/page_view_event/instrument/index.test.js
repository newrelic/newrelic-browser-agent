/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { SESSION_EVENTS } from '../../../../../src/common/session/constants'

jest.mock('../../../../../src/common/dispatch/global-event', () => ({
  dispatchGlobalEvent: jest.fn()
}))
jest.mock('../../../../../src/common/window/load', () => ({
  onDOMContentLoaded: jest.fn(),
  onWindowLoad: jest.fn(),
  onPopstateChange: jest.fn()
}))
jest.mock('../../../../../src/loaders/api/setPageViewName', () => ({
  setupSetPageViewNameAPI: jest.fn()
}))
jest.mock('../../../../../src/features/utils/instrument-base', () => ({
  InstrumentBase: class {
    constructor () {
      this.ee = { on: jest.fn() }
    }

    importAggregator () {}
  }
}))

const { dispatchGlobalEvent } = require('../../../../../src/common/dispatch/global-event')
const { onDOMContentLoaded, onWindowLoad, onPopstateChange } = require('../../../../../src/common/window/load')
const { Instrument } = require('../../../../../src/features/page_view_event/instrument')

/** Maps each window lifecycle hook to the inspection event name it should emit. */
const HOOKS = [
  ['DOMContentLoaded', onDOMContentLoaded],
  ['load', onWindowLoad],
  ['navigate', onPopstateChange]
]

/** Returns the callback the Instrument registered with the given load.js hook. */
function getRegisteredCallback (hook) {
  return hook.mock.calls[0][0]
}

describe('page_view_event Instrument inspection events', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    new Instrument({ init: { feature_flags: [] } }) // eslint-disable-line no-new
  })

  test.each(HOOKS)('%s dispatches target details when the event has a target', (name, hook) => {
    const target = { readyState: 'complete', location: 'https://example.com/' }

    getRegisteredCallback(hook)({ timeStamp: 123, target })

    expect(dispatchGlobalEvent).toHaveBeenCalledTimes(1)
    expect(dispatchGlobalEvent).toHaveBeenCalledWith({
      timeStamp: 123,
      loaded: true,
      type: 'window',
      name,
      data: 'https://example.com/'
    })
  })

  test.each(HOOKS)('%s does not throw and reports not loaded when event.target is null', (name, hook) => {
    const cb = getRegisteredCallback(hook)

    expect(() => cb({ timeStamp: 123, target: null })).not.toThrow()

    expect(dispatchGlobalEvent).toHaveBeenCalledWith({
      timeStamp: 123,
      loaded: false,
      type: 'window',
      name
    })
  })

  test.each(HOOKS)('%s ignores a missing event (callback invoked without args)', (name, hook) => {
    getRegisteredCallback(hook)()

    expect(dispatchGlobalEvent).not.toHaveBeenCalled()
  })

  test('session update events are still dispatched as lifecycle events', () => {
    const instrument = new Instrument({ init: { feature_flags: [] } })
    const [eventName, handler] = instrument.ee.on.mock.calls[0]

    handler(null, { state: 'new' })

    expect(eventName).toBe(SESSION_EVENTS.UPDATE)
    expect(dispatchGlobalEvent).toHaveBeenCalledWith({ type: 'lifecycle', name: 'session', data: { state: 'new' } })
  })
})
