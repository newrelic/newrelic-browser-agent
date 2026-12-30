/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { cleanURL } from '../../../../common/url/clean-url'

export const RAGE_CLICK_THRESHOLD_EVENTS = 4
export const RAGE_CLICK_THRESHOLD_MS = 1000

export class AggregatedUserAction {
  constructor (evt, selectorInfo) {
    this.event = evt
    this.count = 1
    this.originMs = Math.floor(evt.timeStamp)
    this.relativeMs = [0]
    this.selectorPath = selectorInfo.path
    this.rageClick = undefined
    this.nearestTargetFields = selectorInfo.nearestFields
    this.currentUrl = cleanURL('' + location)
    this.deadClick = false
    this.errorClick = false
    this.targets = selectorInfo.targets
  }

  /**
   * Aggregates the count and maintains the relative MS array for matching events
   * Will determine if a rage click was observed as part of the aggregation
   * @param {Event} evt
   * @returns {void}
   */
  aggregate (evt) {
    this.count++
    this.relativeMs.push(Math.floor(evt.timeStamp - this.originMs))
    if (this.isRageClick()) this.rageClick = true
  }

  /**
   * Determines if the current set of relative ms values constitutes a rage click
   * @returns {boolean}
   */
  isRageClick () {
    const len = this.relativeMs.length
    return (this.event.type === 'click' && len >= RAGE_CLICK_THRESHOLD_EVENTS && this.relativeMs[len - 1] - this.relativeMs[len - RAGE_CLICK_THRESHOLD_EVENTS] < RAGE_CLICK_THRESHOLD_MS)
  }
}
