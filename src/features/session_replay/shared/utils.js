/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { gosNREUMOriginals } from '../../../common/window/nreum'
import { canEnableSessionTracking } from '../../utils/feature-gates'

export function hasReplayPrerequisite (agentInit) {
  return !!gosNREUMOriginals().o.MO && // Session Replay cannot work without Mutation Observer
  canEnableSessionTracking(agentInit) && // requires session tracking to be running (hence "session" replay...)
  agentInit?.session_trace.enabled === true // Session Replay as of now is tightly coupled with Session Trace in the UI
}

export function isPreloadAllowed (agentInit) {
  return agentInit?.session_replay.preload === true && hasReplayPrerequisite(agentInit)
}

/**
 * Masks text/input values for session replay. Password inputs are always masked and take precedence over
 * the nr-unmask class / data-nr-unmask attribute. An input that has toggled away from type="password"
 * (e.g. a "show password" control) is still treated as a password if rrweb tagged it with data-rr-is-password.
 * @param {string} text The text to mask
 * @param {HTMLElement} [element] The element the text belongs to
 * @returns {string} The masked (or, if explicitly unmasked and not a password, original) text
 */
export function customMasker (text, element) {
  try {
    const isPassword = (typeof element?.type === 'string' && element.type.toLowerCase() === 'password') ||
      element?.getAttribute?.('data-rr-is-password') === 'true'
    if (isPassword) return '*'.repeat(text?.length || 0)
    if (element?.dataset?.nrUnmask !== undefined || element?.classList?.contains('nr-unmask')) return text
  } catch (err) {
    // likely an element was passed to this handler that was invalid and was missing attributes or methods
  }
  return typeof text === 'string' ? text.replace(/[\S]/g, '*') : '*'.repeat(text?.length || 0)
}
