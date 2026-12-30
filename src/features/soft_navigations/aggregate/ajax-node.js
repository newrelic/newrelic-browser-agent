/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { addCustomAttributes, getAddStringContext, nullable, numeric } from '../../../common/serialize/bel-serializer'
import { createStringAdders } from '../../../common/payloads/payloads'
import { handle } from '../../../common/event-emitter/handle'
import { FEATURE_NAMES } from '../../../loaders/features/features'
import { SUPPORTABILITY_METRIC_CHANNEL } from '../../metrics/constants'
import { AJAX_ID, AJAX_STATUS_REASON } from '../../ajax/constants'
import { NODE_TYPE } from '../constants'
import { BelNode } from './bel-node'

export class AjaxNode extends BelNode {
  constructor (ajaxEvent, ajaxContext) {
    super()
    this.belType = NODE_TYPE.AJAX
    this.method = ajaxEvent.method
    this.status = ajaxEvent.status
    this.domain = ajaxEvent.domain
    this.path = ajaxEvent.path
    this.txSize = ajaxEvent.requestSize
    this.rxSize = ajaxEvent.responseSize
    this.requestedWith = ajaxEvent.type === 'fetch' ? 1 : '' // 'xhr' and 'beacon' types get the empty string
    this.spanId = ajaxEvent.spanId
    this.traceId = ajaxEvent.traceId
    this.spanTimestamp = ajaxEvent.spanTimestamp
    this.gql = ajaxEvent.gql
    this.targetAttributes = ajaxEvent.targetAttributes
    this[AJAX_ID] = ajaxEvent[AJAX_ID] // all AjaxRequest events should have a unique identifier to allow for easier grouping and analysis in the UI
    this.statusReason = ajaxEvent.statusReason // only set when the request did not resolve normally, e.g. timed out or aborted

    // optional payload metadata attributes
    this.requestBody = ajaxEvent.requestBody
    this.requestHeaders = ajaxEvent.requestHeaders
    this.requestQuery = ajaxEvent.requestQuery
    this.responseBody = ajaxEvent.responseBody
    this.responseHeaders = ajaxEvent.responseHeaders

    this.start = ajaxEvent.startTime
    this.end = ajaxEvent.endTime
    if (ajaxContext?.latestLongtaskEnd) {
      this.callbackEnd = Math.max(ajaxContext.latestLongtaskEnd, this.end) // typically lt end if non-zero, but added clamping to end just in case
      this.callbackDuration = this.callbackEnd - this.end // callbackDuration is the time from ajax loaded to last long task observed from it
    } else this.callbackEnd = this.end // if no long task was observed, callbackEnd is the same as end
  }

  /**
   * Serializes (BEL) this ajax node for transmission as a child of an interaction.
   * @param {Number} parentStartTimestamp timestamp that this node's start is relative to
   * @param {Agent} agentRef
   * @param {Obfuscator} ajaxObfuscator Obfuscator for AjaxRequest event type
   * @param {Function} [stringTable] The string table (see getAddStringContext) shared by every node of the payload being built, so that string back-references resolve correctly when decoded. When omitted, a new table is created for this node alone.
   * @returns {String} A string that is the serialized representation of this node.
   */
  serialize (parentStartTimestamp, agentRef, ajaxObfuscator, stringTable = getAddStringContext()) {
    const { addString, addStringRaw, addStringWithTruncation } = createStringAdders(() => stringTable, ajaxObfuscator)

    const nodeList = []

    // IMPORTANT: The order in which addString is called matters and correlates to the order in which string shows up in the harvest payload. Do not re-order the following code.
    const fields = [
      numeric(this.belType),
      0, // this will be overwritten below with number of attached nodes
      numeric(this.start - parentStartTimestamp), // start relative to parent start (if part of first node in payload) or first parent start
      numeric(this.end - this.start), // end is relative to start
      numeric(this.callbackEnd - this.end), // callbackEnd is relative to end
      numeric(this.callbackDuration), // not relative
      addStringRaw(this.method),
      numeric(this.status),
      addString(this.domain),
      addString(this.path),
      numeric(this.txSize),
      numeric(this.rxSize),
      this.requestedWith,
      addStringRaw(this.nodeId),
      nullable(this.spanId, addStringRaw, true) + nullable(this.traceId, addStringRaw, true) + nullable(this.spanTimestamp, numeric)
    ]
    // Regular attributes: obfuscate only
    const regularAttrs = addCustomAttributes({
      ...(this.targetAttributes || {}),
      ...(this.gql || {})
    }, { addKey: addStringRaw, addVal: addString })

    regularAttrs.push(...addCustomAttributes({
      [AJAX_ID]: this[AJAX_ID],
      ...(this.statusReason ? { [AJAX_STATUS_REASON]: this.statusReason } : {})
    }, { addKey: addStringRaw, addVal: addStringRaw }))

    // Payload attributes: obfuscate then truncate
    const payloadAttrs = addCustomAttributes({
      ...(this.requestBody ? { requestBody: this.requestBody } : {}),
      ...(this.requestHeaders ? { requestHeaders: this.requestHeaders } : {}),
      ...(this.requestQuery ? { requestQuery: this.requestQuery } : {}),
      ...(this.responseBody ? { responseBody: this.responseBody } : {}),
      ...(this.responseHeaders ? { responseHeaders: this.responseHeaders } : {})
    }, { addKey: addStringRaw, addVal: addStringWithTruncation })

    // .length is UTF-16 code units, not true UTF-8 byte size, so this undercounts multi-byte characters -- but it reuses the
    // already-serialized payloadAttrs strings instead of re-stringifying/byte-counting, which is worth the imprecision here.
    if (payloadAttrs.length) handle(SUPPORTABILITY_METRIC_CHANNEL, ['Ajax/Events/Payload/Bytes-Added', payloadAttrs.join(';').length], undefined, FEATURE_NAMES.metrics, agentRef.ee)

    let allAttachedNodes = [...regularAttrs, ...payloadAttrs]
    this.children.forEach(node => allAttachedNodes.push(node.serialize())) // no children is expected under ajax nodes at this time

    fields[1] = numeric(allAttachedNodes.length)
    nodeList.push(fields)
    if (allAttachedNodes.length) nodeList.push(allAttachedNodes.join(';'))

    return nodeList.join(';')
  }
}
