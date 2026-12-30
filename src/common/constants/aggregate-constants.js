/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { FEATURE_NAMES } from '../../loaders/features/features'

export const IDEAL_PAYLOAD_SIZE = 16000
export const MAX_PAYLOAD_SIZE = 1000000
/** The minimum time (ms) between early harvests of a single feature. Data that arrives inside this window stays buffered for the next harvest. */
export const MIN_EARLY_HARVEST_INTERVAL = 500
/** The estimated payload size at which a feature may harvest early even inside the minimum interval, so that a flood of data cannot fill the buffer to MAX_PAYLOAD_SIZE (and start dropping events) while waiting. */
export const EARLY_HARVEST_BYPASS_SIZE = MAX_PAYLOAD_SIZE / 2
export const SUPPORTS_REGISTERED_ENTITIES = {
  [FEATURE_NAMES.logging]: true,
  [FEATURE_NAMES.genericEvents]: true,
  [FEATURE_NAMES.jserrors]: true,
  [FEATURE_NAMES.ajax]: true
}

export const SESSION_EVENT_TYPES = {
  SAME_TAB: 'same-tab',
  CROSS_TAB: 'cross-tab'
}
/** Reasons a session-dependent feature aborts, shared by every feature that reacts to the session resetting or another tab turning it off. `sm` is the supportability metric suffix. */
export const SESSION_ABORT_REASONS = {
  RESET: {
    message: 'Session was reset',
    sm: 'Reset'
  },
  CROSS_TAB: {
    message: 'Session Entity was set to OFF on another tab',
    sm: 'Cross-Tab'
  }
}
