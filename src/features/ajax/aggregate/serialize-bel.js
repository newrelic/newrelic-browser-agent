/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { addCustomAttributes, nullable, numeric } from '../../../common/serialize/bel-serializer'
import { AJAX_ID, AJAX_STATUS_REASON } from '../constants'

/** BEL node type id for an ajax node. Matches NODE_TYPE.AJAX in the soft_navigations feature. */
const AJAX_BEL_NODE_TYPE = 2

/**
 * The per-node values that differ between an AjaxRequest event serialized on its own (ajax feature) and one serialized as a child
 * of a BrowserInteraction (soft_navigations feature), including the properties the two name differently. Everything else is read from the event itself.
 * @typedef {Object} AjaxBelRow
 * @property {number} start Start time relative to whatever the decoder offsets this node against.
 * @property {number} duration end - start
 * @property {number} [callbackEnd] Callback end, relative to this node's end. Falsy serializes as empty.
 * @property {number} [callbackDuration] Time from load to the last long task caused by this request. Falsy serializes as empty.
 * @property {number} [txSize] Request size
 * @property {number} [rxSize] Response size
 * @property {1|''} requestedWith 1 for fetch, empty string for xhr and beacon.
 * @property {string|number} nodeId Identifier of this node within the payload.
 */

/**
 * Builds the BEL pieces of one AjaxRequest node: the fields row and its attribute strings.
 *
 * IMPORTANT: The order in which the string adders are called is the order the decoder reads strings back out of the payload's
 * single shared string table, so it must match the order the strings appear in the emitted payload: fields first, then regular
 * attributes, then the ajax id / status reason, then payload attributes. Do not re-order the code below.
 * @param {{addString: Function, addStringRaw: Function, addStringWithTruncation: Function}} adders String adders created with createStringAdders.
 * @param {Object} event The AjaxRequest event (or an AjaxNode, which carries the same properties) to read values from. See AjaxNode.
 * @param {AjaxBelRow} row Values that depend on where this node sits in the payload.
 * @param {Object} [leadingAttributes] Extra regular attributes serialized before the event's own, e.g. the agent's custom attributes.
 * @returns {{fields: Array, attributes: string[], payloadBytes: number}} `fields` is the row to join with commas, with its attribute count
 * (index 1) left as a placeholder for the caller to set once any additional attached nodes are known. `attributes` are the serialized
 * attribute nodes. `payloadBytes` is the length added by payload attributes, for the 'Ajax/Events/Payload/Bytes-Added' metric.
 */
export function buildAjaxBelParts ({ addString, addStringRaw, addStringWithTruncation }, event, row, leadingAttributes) {
  const fields = [
    numeric(AJAX_BEL_NODE_TYPE),
    0, // placeholder for the number of attached nodes
    numeric(row.start),
    numeric(row.duration),
    numeric(row.callbackEnd),
    numeric(row.callbackDuration),
    addStringRaw(event.method),
    numeric(event.status),
    addString(event.domain),
    addString(event.path),
    numeric(row.txSize),
    numeric(row.rxSize),
    row.requestedWith,
    addStringRaw(row.nodeId),
    nullable(event.spanId, addStringRaw, true) + nullable(event.traceId, addStringRaw, true) + nullable(event.spanTimestamp, numeric)
  ]

  // Regular attributes: obfuscate only
  const attributes = addCustomAttributes({
    ...(leadingAttributes || {}),
    ...(event.targetAttributes || {}), // supplies the version 2 attributes, either MFE target or duplication attributes for the main agent app
    ...(event.gql || {})
  }, { addKey: addStringRaw, addVal: addString })

  attributes.push(...addCustomAttributes({
    [AJAX_ID]: event[AJAX_ID], // all AjaxRequest events should have a unique identifier to allow for easier grouping and analysis in the UI
    ...(event.statusReason ? { [AJAX_STATUS_REASON]: event.statusReason } : {}) // only set when the request did not resolve normally, e.g. timed out or aborted
  }, { addKey: addStringRaw, addVal: addStringRaw }))

  // Payload attributes: obfuscate then truncate
  const payloadAttributes = addCustomAttributes({
    ...(event.requestBody ? { requestBody: event.requestBody } : {}),
    ...(event.requestHeaders ? { requestHeaders: event.requestHeaders } : {}),
    ...(event.requestQuery ? { requestQuery: event.requestQuery } : {}),
    ...(event.responseBody ? { responseBody: event.responseBody } : {}),
    ...(event.responseHeaders ? { responseHeaders: event.responseHeaders } : {})
  }, { addKey: addStringRaw, addVal: addStringWithTruncation })

  /* .length is UTF-16 code units, not true UTF-8 byte size, so this undercounts multi-byte characters -- but it reuses the
     already-serialized strings instead of re-stringifying/byte-counting, which is worth the imprecision here. */
  const payloadBytes = payloadAttributes.length ? payloadAttributes.join(';').length : 0

  return { fields, attributes: [...attributes, ...payloadAttributes], payloadBytes }
}
