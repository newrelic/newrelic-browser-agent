/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

export const MAX_NODES_PER_HARVEST = 1000
export const ERROR_MODE_SECONDS_WINDOW = 30 * 1000 // sliding window of nodes to track when simply monitoring (but not harvesting) in error mode
export const ABORT_REASONS = {
  CROSS_TAB: { message: 'Session Entity was set to OFF on another tab' },
  ENTITLEMENTS: { message: 'Session Trace is not allowed and will not be started' },
  RESET: { message: 'Session was reset' },
  SESSION_CHANGED: { message: 'Session identifier changed unexpectedly' }
}
