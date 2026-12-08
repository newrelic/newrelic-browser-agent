/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { FEATURE_NAMES } from '../../loaders/features/features'

export const FEATURE_NAME = FEATURE_NAMES.ajax
export const CAPTURE_PAYLOAD_SETTINGS = {
  NONE: 'none',
  FAILURES: 'failures',
  ALL: 'all'
}
export const AJAX_ID = 'ajaxRequest.id'
/** The name of the attribute on AjaxRequest events that says why a request has a status of 0 without a response. Namespaced so it cannot collide with a customer's own custom attributes. */
export const AJAX_STATUS_REASON = 'ajaxRequest.statusReason'
/**
 * Values of the `ajaxRequest.statusReason` attribute set on AjaxRequest events that did not resolve normally. Such events always have a status of 0.
 * @type {{ TIMED_OUT: string, ABORTED: string, PAGE_UNLOADED: string }}
 */
export const AJAX_STATUS_REASONS = {
  TIMED_OUT: 'timedOut',
  ABORTED: 'aborted',
  PAGE_UNLOADED: 'pageUnloaded'
}
