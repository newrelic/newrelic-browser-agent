/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { prefix, CONSENT } from './constants'
import { setupAPI } from './sharedHandlers'
import { handle } from '../../common/event-emitter/handle'
import { warn } from '../../common/util/console'

export function setupConsentAPI (agent) {
  setupAPI(CONSENT, function (accept = true) {
    if (typeof accept !== 'boolean') {
      warn(65, typeof accept)
      return
    }
    /** harvester, by way of "consented" getter, checks session state first, and falls back on runtime state if not available. Set both here */
    handle(prefix + CONSENT, [accept], undefined, 'session', agent.ee) // sets session state (if available)
    agent.runtime.consented = accept // sets runtime state

    /* If consent is granted, report the PageView event promptly rather than waiting on the next harvest interval. This is a no-op if its payload was already sent or isn't buffered yet. */
    if (accept) {
      const pveInst = agent.features.page_view_event
      pveInst?.onAggregateImported.then((loaded) => {
        if (loaded) agent.runtime.harvester.triggerHarvestFor(pveInst.featAggregate)
      })
    }
  }, agent)
}
