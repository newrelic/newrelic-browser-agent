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

describe('page_view_event Instrument inspection events', () => {
  let dispatchGlobalEvent, onDOMContentLoaded, onWindowLoad, onPopstateChange, Instrument, hooksLookup

  beforeEach(async () => {
    ;({ dispatchGlobalEvent } = await import('../../../../../src/common/dispatch/global-event'))
    ;({ onDOMContentLoaded, onWindowLoad, onPopstateChange } = await import('../../../../../src/common/window/load'))
    ;({ Instrument } = await import('../../../../../src/features/page_view_event/instrument'))

    hooksLookup = { onDOMContentLoaded, onWindowLoad, onPopstateChange }
    new Instrument({ init: { feature_flags: [] } }) // eslint-disable-line no-new
  })

  afterEach(() => {
    jest.resetModules()
  })

  /** Returns the callback the Instrument registered with the given load.js hook. */
  function getRegisteredCallback (hook) {
    return hook.mock.calls[0][0]
  }

  const HOOKS = [
    ['DOMContentLoaded', 'onDOMContentLoaded'],
    ['load', 'onWindowLoad'],
    ['navigate', 'onPopstateChange']
  ]

  const EVENTS = {
    onDOMContentLoaded: { target: { readyState: 'interactive', location: new URL('https://example.com/') }, loaded: false },
    onWindowLoad: { target: { readyState: 'complete', location: new URL('https://example.com/') }, loaded: true },
    onPopstateChange: { target: { location: new URL('https://example.com/') }, loaded: false }
  }

  test.each(HOOKS)('%s dispatches target details when the event has a realistic target', (name, hookName) => {
    const { target, loaded } = EVENTS[hookName]

    getRegisteredCallback(hooksLookup[hookName])({ timeStamp: 123, target })

    expect(dispatchGlobalEvent).toHaveBeenCalledTimes(1)
    expect(dispatchGlobalEvent).toHaveBeenCalledWith({
      timeStamp: 123,
      loaded,
      type: 'window',
      name,
      data: 'https://example.com/'
    })
  })

  test.each(HOOKS)('%s does not throw and reports not loaded when event.target is null', (name, hookName) => {
    expect(() => getRegisteredCallback(hooksLookup[hookName])({ timeStamp: 123, target: null })).not.toThrow()

    expect(dispatchGlobalEvent).toHaveBeenCalledWith({
      timeStamp: 123,
      loaded: false,
      type: 'window',
      name,
      data: 'undefined'
    })
  })

  /*
   * Defensive case for synthetic events (e.g. zone.js-style re-dispatch, polyfills, custom target objects).
   * Real events don't hit this: document and window targets always have a location (a detached document gives
   * null, which stringifies to 'null', not 'undefined'). All hooks share the same dispatch closure, so this is
   * only run for onDOMContentLoaded rather than once per hook.
   */
  test('onDOMContentLoaded does not throw and reports not loaded when event.target has no location', () => {
    expect(() => getRegisteredCallback(onDOMContentLoaded)({ timeStamp: 123, target: { readyState: 'loading' } })).not.toThrow()

    expect(dispatchGlobalEvent).toHaveBeenCalledWith({
      timeStamp: 123,
      loaded: false,
      type: 'window',
      name: 'DOMContentLoaded',
      data: 'undefined'
    })
  })

  /*
   * Covers a target that exists but whose location is null, which can happen for a real document with no browsing
   * context (e.g. the agent runs in an iframe that was removed from the DOM before the event fired). The event is
   * still dispatched, loaded reflects the target's readyState, and data is 'null' (the stringified null location).
   * This differs from a target with no location property at all, where data is 'undefined'.
   */
  test('onDOMContentLoaded reports data as "null" when event.target.location is null', () => {
    getRegisteredCallback(onDOMContentLoaded)({ timeStamp: 123, target: { readyState: 'complete', location: null } })

    expect(dispatchGlobalEvent).toHaveBeenCalledWith({
      timeStamp: 123,
      loaded: true,
      type: 'window',
      name: 'DOMContentLoaded',
      data: 'null'
    })
  })

  test.each(HOOKS)('%s ignores a missing event (callback invoked without args)', (name, hookName) => {
    getRegisteredCallback(hooksLookup[hookName])()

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
