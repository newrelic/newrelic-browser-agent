/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

export const API_TRIGGER_NAME = 'api'
export const IPL_TRIGGER_NAME = 'initialPageLoad'
export const NO_LONG_TASK_WINDOW = 5000 // purpose is to wait 5 seconds wherein no long task is detected
export const POPSTATE_MERGE_WINDOW = 500 // "coalesce" (discard) a popstate that happen within this period following an INTERACTION_TRIGGER opening ixn, e.g. click->popstate
export const INTERACTION_TYPE = {
  INITIAL_PAGE_LOAD: '',
  ROUTE_CHANGE: 1,
  UNSPECIFIED: 2
}
export const NODE_TYPE = {
  INTERACTION: 1,
  AJAX: 2,
  CUSTOM_END: 3,
  CUSTOM_TRACER: 4
}
export const INTERACTION_STATUS = {
  IP: 'in progress',
  PF: 'pending finish', // interaction meets the hard criteria but is awaiting flexible conditions to fully finish
  FIN: 'finished',
  CAN: 'cancelled'
}
