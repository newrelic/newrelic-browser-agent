/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { FEATURE_NAMES } from '../../loaders/features/features'

export const FEATURE_NAME = FEATURE_NAMES.genericEvents

export const OBSERVED_EVENTS = ['auxclick', 'click', 'copy', 'keydown', 'paste', 'scrollend']
export const OBSERVED_WINDOW_EVENTS = ['focus', 'blur']

export const FEATURE_FLAGS = {
  RESOURCES: 'experimental.resources',
  REGISTER: 'register'
  // register.jserrors and register.generic_events are also used, but not referenced directly so no need to represent here
}
