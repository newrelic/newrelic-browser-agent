/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { handle } from '../../../common/event-emitter/handle'
import { wrapHistory } from '../../../common/wrap/wrap-history'
import { wrapEvents } from '../../../common/wrap/wrap-events'
import { InstrumentBase } from '../../utils/instrument-base'
import { FEATURE_NAME } from '../constants'
import { FEATURE_NAMES } from '../../../loaders/features/features'
import { canEnableSessionTracking } from '../../utils/feature-gates'
import { now } from '../../../common/timing/now'
import { setupAddToTraceAPI } from '../../../loaders/api/addToTrace'
import { setupFinishedAPI } from '../../../loaders/api/finished'

const BST_RESOURCE = 'bstResource'
const RESOURCE = 'resource'
const START = '-start'
const END = '-end'
const FN_START = 'fn' + START
const FN_END = 'fn' + END
const PUSH_STATE = 'pushState'

export class Instrument extends InstrumentBase {
  static featureName = FEATURE_NAME
  constructor (agentRef) {
    super(agentRef, FEATURE_NAME)

    /** feature specific APIs */
    setupAddToTraceAPI(agentRef)
    setupFinishedAPI(agentRef)

    const canTrackSession = canEnableSessionTracking(agentRef.init)
    if (!canTrackSession) {
      this.deregisterDrain()
      return
    }

    const thisInstrumentEE = this.ee
    wrapHistory(thisInstrumentEE, agentRef)
    this.eventsEE = wrapEvents(thisInstrumentEE, agentRef)

    this.eventsEE.on(FN_START, function (args, target) {
      this.bstStart = now()
    })
    this.eventsEE.on(FN_END, function (args, target) {
      // ISSUE: when target is XMLHttpRequest, nr@context should have params so we can calculate event origin
      // When ajax is disabled, this may fail without making ajax a dependency of session_trace
      handle('bst', [args[0], target, this.bstStart, now()], undefined, FEATURE_NAMES.sessionTrace, thisInstrumentEE)
    })

    thisInstrumentEE.on(PUSH_STATE + START, function (args) {
      this.time = now()
      this.startPath = location.pathname + location.hash
    })
    thisInstrumentEE.on(PUSH_STATE + END, function (args) {
      handle('bstHist', [location.pathname + location.hash, this.startPath, this.time], undefined, FEATURE_NAMES.sessionTrace, thisInstrumentEE)
    })

    let observer
    try {
      // Capture initial resources and watch for future ones. Don't defer this given there's a default cap on the number of buffered entries.
      observer = new PerformanceObserver((list) => { // eslint-disable-line no-undef
        const entries = list.getEntries()
        handle(BST_RESOURCE, [entries], undefined, FEATURE_NAMES.sessionTrace, thisInstrumentEE)
      })
      observer.observe({ type: RESOURCE, buffered: true })
    } catch (e) {
      // Per NEWRELIC-8525, we don't have a fallback for capturing resources for older versions that don't support PO at this time.
    }

    this.importAggregator(agentRef, () => import(/* webpackChunkName: "session_trace-aggregate" */ '../aggregate'), { resourceObserver: observer })
  }
}

export const SessionTrace = Instrument
