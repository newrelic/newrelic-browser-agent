/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { gosNREUMOriginals } from '../../../common/window/nreum'
import { handle } from '../../../common/event-emitter/handle'
import { id } from '../../../common/ids/id'
import { ffVersion, globalScope, isBrowserScope } from '../../../common/constants/runtime'
import { dataSize } from '../../../common/util/data-size'
import { eventListenerOpts } from '../../../common/event-listener/event-listener-opts'
import { wrapXhr } from '../../../common/wrap/wrap-xhr'
import { wrapFetch } from '../../../common/wrap/wrap-fetch'
import { parseUrl } from '../../../common/url/parse-url'
import { DT } from './distributed-tracing'
import { responseSizeFromXhr } from './response-size'
import { InstrumentBase } from '../../utils/instrument-base'
import { AJAX_STATUS_REASONS, CAPTURE_PAYLOAD_SETTINGS, FEATURE_NAME } from '../constants'
import { FEATURE_NAMES } from '../../../loaders/features/features'
import { SUPPORTABILITY_METRIC } from '../../metrics/constants'
import { now } from '../../../common/timing/now'
import { hasUndefinedHostname } from '../../../common/deny-list/deny-list'
import { extractUrl } from '../../../common/url/extract-url'
import { addUrl } from '../../../common/url/add-url'

var handlers = ['load', 'error', 'abort', 'timeout']
var handlersLen = handlers.length

var origRequest = gosNREUMOriginals().o.REQ
var origXHR = gosNREUMOriginals().o.XHR
const NR_CAT_HEADER = 'X-NewRelic-App-Data'
const INTERNAL_ERROR = 'internal-error'

export class Instrument extends InstrumentBase {
  static featureName = FEATURE_NAME
  constructor (agentRef) {
    super(agentRef, FEATURE_NAME)

    this.dt = new DT(agentRef)

    this.handler = (type, args, ctx, group) => handle(type, args, ctx, group, this.ee)

    // this is a best (but imperfect) effort at capturing AJAX calls that may have fired before the agent was instantiated
    // this could happen because the agent was "improperly" set up (ie, not at the top of the head) or
    // because it was deferred from loading in some way -- e.g. 'deferred' script loading tags or other lazy-loading techniques
    //
    // it is "imperfect" because we cannot capture the following with the API vs wrapping the events directly:
    // * requestBodySize - (txSize -- request body size)
    // * method - request type (GET, POST, etc)
    // * callbackDuration - (cbTime -- sum of resulting callback time)
    try {
      const initiators = { xmlhttprequest: 'xhr', fetch: 'fetch', beacon: 'beacon' }
      globalScope?.performance?.getEntriesByType('resource').forEach(resource => {
        if (resource.initiatorType in initiators && resource.responseStatus !== 0) {
          const params = { status: resource.responseStatus }
          const metrics = { rxSize: resource.transferSize, duration: Math.floor(resource.duration), cbTime: 0 }
          addUrl(params, resource.name)
          this.handler('xhr', [params, metrics, resource.startTime, resource.responseEnd, initiators[resource.initiatorType]], undefined, FEATURE_NAMES.ajax)
        }
      })
    } catch (err) {
      // do nothing
    }

    wrapFetch(this.ee, agentRef)
    wrapXhr(this.ee, agentRef)
    subscribeToEvents(agentRef, this.ee, this.handler, this.dt)
    this.importAggregator(agentRef, () => import(/* webpackChunkName: "ajax-aggregate" */ '../aggregate/index.js'))
  }
}

function subscribeToEvents (agentRef, ee, handler, dt) {
  const shouldInterceptPayloads = [CAPTURE_PAYLOAD_SETTINGS.ALL, CAPTURE_PAYLOAD_SETTINGS.FAILURES].includes(agentRef.init.ajax?.capture_payloads)

  ee.on('new-xhr', onNewXhr)
  ee.on('open-xhr-start', onOpenXhrStart)
  ee.on('open-xhr-end', onOpenXhrEnd)
  ee.on('send-xhr-start', onSendXhrStart)
  ee.on('setRequestHeader-xhr-start', onSetRequestHeader)
  ee.on('xhr-cb-time', onXhrCbTime)
  ee.on('xhr-load-added', onXhrLoadAdded)
  ee.on('xhr-load-removed', onXhrLoadRemoved)
  ee.on('xhr-resolved', onXhrResolved)
  ee.on('addEventListener-end', onAddEventListenerEnd)
  ee.on('removeEventListener-end', onRemoveEventListenerEnd)
  ee.on('fn-end', onFnEnd)
  ee.on('fetch-before-start', onFetchBeforeStart)
  ee.on('fetch-start', onFetchStart)
  ee.on('fn-start', onFnStart)
  ee.on('fetch-done', onFetchDone)

  // Setup the context for each new xhr object
  function onNewXhr (xhr) {
    var ctx = this
    ctx.totalCbs = 0
    ctx.called = 0
    ctx.cbTime = 0
    ctx.end = end
    ctx.ended = false
    ctx.xhrGuids = {}
    ctx.lastSize = null
    ctx.loadCaptureCalled = false
    ctx.params = this.params || {}
    ctx.metrics = this.metrics || {}
    ctx.latestLongtaskEnd = 0

    xhr.addEventListener('load', function (event) {
      captureXhrData(ctx, xhr)
    }, eventListenerOpts(false))

    // In Firefox (v34+), XHR ProgressEvents report pre-content-decoding sizes via
    // their 'loaded' property, rather than post-decoding sizes. We want
    // post-decoding sizes for consistency with browsers where that's all we have.
    // See: https://bugzilla.mozilla.org/show_bug.cgi?id=1227674
    //
    // So we don't use ProgressEvents to measure XHR sizes for FF.
    if (ffVersion) return

    xhr.addEventListener('progress', function (event) {
      ctx.lastSize = event.loaded
    }, eventListenerOpts(false))
  }

  function onOpenXhrStart (args) {
    this.params = { method: args[0] }
    addUrl(this, args[1])
    this.metrics = {}
  }

  function onOpenXhrEnd (args, xhr) {
    if (agentRef.loader_config.xpid && this.sameOrigin) {
      xhr.setRequestHeader('X-NewRelic-ID', agentRef.loader_config.xpid)
    }

    var payload = dt.generateTracePayload(this.parsedOrigin)
    if (payload) {
      var added = false
      if (payload.newrelicHeader) {
        xhr.setRequestHeader('newrelic', payload.newrelicHeader)
        added = true
      }
      if (payload.traceContextParentHeader) {
        xhr.setRequestHeader('traceparent', payload.traceContextParentHeader)
        if (payload.traceContextStateHeader) {
          xhr.setRequestHeader('tracestate', payload.traceContextStateHeader)
        }
        added = true
      }
      if (added) {
        this.dt = payload
      }
    }
  }

  function onSetRequestHeader (args, xhr) {
    // args[0] = header name, args[1] = header value
    if (shouldInterceptPayloads && args.length >= 2) {
      this.requestHeaders ??= {}
      this.requestHeaders[args[0].toLowerCase()] = args[1]
    }
  }

  function onSendXhrStart (args, xhr) {
    var metrics = this.metrics
    var data = args[0]
    var context = this

    if (metrics && data) {
      var size = dataSize(data)
      if (size) metrics.txSize = size
    }

    this.startTime = now()

    this.requestBody = data

    /* Let the aggregate track this request while it is in flight, so it can still be reported if it never resolves (ajax.timeout or page unload).
     * Reused XHR objects that already ended, and requests without a hostname, are never reported by end(), so they are not tracked either. */
    if (!this.ended && !hasUndefinedHostname(this.params)) handler('xhr-pending', ['xhr'], this, FEATURE_NAMES.ajax)

    this.listener = function (evt) {
      try {
        if (!context.loadCaptureCalled) {
          if (evt.type === 'abort') context.params.statusReason = AJAX_STATUS_REASONS.ABORTED
          else if (evt.type === 'timeout') context.params.statusReason = AJAX_STATUS_REASONS.TIMED_OUT
        }
        if (evt.type !== 'load' || ((context.called === context.totalCbs) && (context.onloadCalled || typeof (xhr.onload) !== 'function') && typeof context.end === 'function')) context.end(xhr)
      } catch (e) {
        try {
          ee.emit(INTERNAL_ERROR, [e])
        } catch (err) {
          // do nothing
        }
      }
    }

    for (var i = 0; i < handlersLen; i++) {
      xhr.addEventListener(handlers[i], this.listener, eventListenerOpts(false))
    }
  }

  function onXhrCbTime (time, onload, xhr) {
    this.cbTime += time
    if (onload) this.onloadCalled = true
    else this.called += 1
    if ((this.called === this.totalCbs) && (this.onloadCalled || typeof (xhr.onload) !== 'function') && typeof this.end === 'function') this.end(xhr)
  }

  function onXhrLoadAdded (cb, useCapture) {
    // Ignore if the same arguments are passed to addEventListener twice
    var idString = '' + id(cb) + !!useCapture
    if (!this.xhrGuids || this.xhrGuids[idString]) return
    this.xhrGuids[idString] = true

    this.totalCbs += 1
  }

  function onXhrLoadRemoved (cb, useCapture) {
    // Ignore if event listener didn't exist for this xhr object
    var idString = '' + id(cb) + !!useCapture
    if (!this.xhrGuids || !this.xhrGuids[idString]) return
    delete this.xhrGuids[idString]

    this.totalCbs -= 1
  }

  function onXhrResolved () {
    this.endTime = now()
  }

  // Listen for load listeners to be added to xhr objects
  function onAddEventListenerEnd (args, xhr) {
    if (xhr instanceof origXHR && args[0] === 'load') ee.emit('xhr-load-added', [args[1], args[2]], xhr)
  }

  function onRemoveEventListenerEnd (args, xhr) {
    if (xhr instanceof origXHR && args[0] === 'load') ee.emit('xhr-load-removed', [args[1], args[2]], xhr)
  }

  // Listen for those load listeners to be called.
  function onFnStart (args, xhr, methodName) {
    if (xhr instanceof origXHR) {
      if (methodName === 'onload') this.onload = true
      if ((args[0] && args[0].type) === 'load' || this.onload) this.xhrCbStart = now()
    }
  }

  function onFnEnd (args, xhr) {
    if (this.xhrCbStart) ee.emit('xhr-cb-time', [now() - this.xhrCbStart, this.onload, xhr], xhr)
  }

  // this event only handles DT
  function onFetchBeforeStart (args) {
    var opts = args[1] || {}
    var url
    if (typeof args[0] === 'string') {
      // argument is USVString
      url = args[0]

      if (url.length === 0 && isBrowserScope) {
        url = '' + globalScope.location.href
      }
    } else if (args[0] && args[0].url) {
      // argument is Request object
      url = args[0].url
    } else if (globalScope?.URL && args[0] && args[0] instanceof URL) {
      // argument is URL object
      url = args[0].href
    } else if (typeof args[0].toString === 'function') {
      url = args[0].toString()
    }

    if (typeof url !== 'string' || url.length === 0) {
      // Short-circuit DT since we could not determine the URL of the fetch call
      // this is very unlikely to happen
      return
    }

    if (url) {
      this.parsedOrigin = parseUrl(url)
      this.sameOrigin = this.parsedOrigin.sameOrigin
    }

    var payload = dt.generateTracePayload(this.parsedOrigin)
    if (!payload || (!payload.newrelicHeader && !payload.traceContextParentHeader)) {
      return
    }

    if (args[0] && args[0].headers) {
      if (addHeaders(args[0].headers, payload)) {
        this.dt = payload
      }
    } else {
      var clone = {}

      for (var key in opts) {
        clone[key] = opts[key]
      }

      clone.headers = new Headers(opts.headers || {})
      if (addHeaders(clone.headers, payload)) {
        this.dt = payload
      }

      if (args.length > 1) {
        args[1] = clone
      } else {
        args.push(clone)
      }
    }

    function addHeaders (headersObj, payload) {
      var added = false
      if (payload.newrelicHeader) {
        headersObj.set('newrelic', payload.newrelicHeader)
        added = true
      }
      if (payload.traceContextParentHeader) {
        headersObj.set('traceparent', payload.traceContextParentHeader)
        if (payload.traceContextStateHeader) {
          headersObj.set('tracestate', payload.traceContextStateHeader)
        }
        added = true
      }
      return added
    }
  }

  function onFetchStart (fetchArguments, dtPayload, entityTargets) {
    this.params = {}
    this.metrics = {}
    this.startTime = now()
    this.dt = dtPayload
    this.targets = entityTargets || [agentRef.runtime.v2Target] // registered entities the call came from; defaults to reporting to the container

    let [target, opts = {}] = fetchArguments

    addUrl(this, extractUrl(target))
    this.signal = opts.signal || target?.signal // kept to tell apart aborts and timeouts if the fetch rejects

    const method = ('' + ((target && target instanceof origRequest && target.method) ||
      opts.method || 'GET')).toUpperCase()
    this.params.method = method

    this.txSize = dataSize(opts.body || (target?.body)) || 0

    // Capture request headers
    try {
      var headers = opts.headers || (target?.headers)
      if (shouldInterceptPayloads && headers) {
        this.requestHeaders ??= {}
        if (headers instanceof Headers) {
          headers.forEach(function (value, key) {
            this.requestHeaders[key.toLowerCase()] = value
          }.bind(this))
        } else if (typeof headers === 'object') {
          for (var key in headers) {
            this.requestHeaders[key.toLowerCase()] = headers[key]
          }
        }
      }
    } catch (e) {
      // Silently fail if we can't access headers
    }

    this.requestBody = opts.body || (target?.body)

    /* Let the aggregate track this request while it is in flight, so it can still be reported if it never resolves (ajax.timeout or page unload). */
    if (!hasUndefinedHostname(this.params)) handler('xhr-pending', ['fetch'], this, FEATURE_NAMES.ajax)
  }

  /* A failed call is captured as status 0. Beyond telling apart aborts and timeouts (as the `statusReason`), the actual error is ignored. */
  function onFetchDone (err, res) {
    if (this.ended) return // already reported by the aggregate as timed out or unloaded
    this.endTime = now()
    if (!this.params) this.params = {}
    if (hasUndefinedHostname(this.params)) return // don't bother with fetch to url with no hostname

    this.params.status = res ? res.status : 0
    if (!res) {
      const statusReason = getFetchFailureReason(err, this.signal)
      if (statusReason) this.params.statusReason = statusReason
    }

    const finishAndReport = () => {
      if (this.ended) return // the aggregate may report it as unloaded while the body is still being read
      // convert rxSize to a number - handle both string (from content-length header) and number (from fallback)
      const num = +this.rxSize
      const responseSize = this.rxSize != null && !isNaN(num) ? num : undefined

      const metrics = {
        txSize: this.txSize,
        rxSize: responseSize,
        duration: this.endTime - this.startTime
      }

      const payload = [this.params, metrics, this.startTime, this.endTime, 'fetch']
      this.targets.forEach(target => reportToAgg(payload, this, target))
    }

    /** Since accessing fetch bodies is an async process, these are
     * reasonable conditions to check to not do needless extra work */
    if (!res || !shouldInterceptPayloads) {
      finishAndReport()
      return
    }

    // Clone the response to read the body without consuming the original
    res.clone().text().then((text) => {
      this.responseBody = text
      // Use captured payload size as fallback if content-length header was missing or is 0 with a body
      // Only apply fallback for non-network-error responses (status !== 0)
      if ((!this.rxSize || this.rxSize === '0' || this.rxSize === 0) && text !== undefined && this.params.status !== 0) {
        this.rxSize = dataSize(text)
      }
      if (res?.headers) {
        this.responseHeaders = {}
        res.headers.forEach(function (value, key) {
          this.responseHeaders[key.toLowerCase()] = value
        }.bind(this))
      }
    }).catch((err) => {
      ee.emit(INTERNAL_ERROR, [err])
    }).finally(() => {
      finishAndReport()
    })
  }

  // Create report for XHR request that has finished
  function end (xhr) {
    const params = this.params
    const metrics = this.metrics
    /* Always detach the listeners first: the aggregate can mark this request as ended on its own (timed out or page unloaded), and the early
     * return below would otherwise leave them attached to the xhr when it eventually settles. Removing an already-removed listener is a no-op. */
    for (let i = 0; i < handlersLen; i++) {
      xhr.removeEventListener(handlers[i], this.listener, false)
    }

    if (this.ended) return
    this.ended = true

    if (hasUndefinedHostname(params)) return // don't bother with XHR of url with no hostname

    metrics.duration = this.endTime - this.startTime
    if (!this.loadCaptureCalled && xhr.readyState === 4) {
      captureXhrData(this, xhr)
    } else if (params.status == null) {
      params.status = 0
    }

    // Always send cbTime, even if no noticeable time was taken.
    metrics.cbTime = this.cbTime

    if (shouldInterceptPayloads) {
      try {
        this.responseBody = xhr.responseText
      } catch (e) {
        this.responseBody = xhr.response
      }

      // Use captured payload size as fallback if not already determined or is 0 with a body
      // Only apply fallback for non-network-error responses (status !== 0)
      if ((!metrics.rxSize || metrics.rxSize === 0) && this.responseBody !== undefined && params.status !== 0) {
        const size = dataSize(this.responseBody)
        if (size !== undefined) metrics.rxSize = size
      }

      try {
        this.responseHeaders = parseResponseHeaders(xhr.getAllResponseHeaders())
      } catch (err) {
        ee.emit(INTERNAL_ERROR, [err])
      }
    }

    const payload = [params, metrics, this.startTime, this.endTime, 'xhr']
    this.targets.forEach(target => reportToAgg(payload, this, target))
  }

  function reportToAgg (payload, context, target) {
    handler('xhr', [...payload, target], context, FEATURE_NAMES.ajax)
  }

  function captureXhrData (ctx, xhr) {
    ctx.params.status = xhr.status

    var size = responseSizeFromXhr(xhr, ctx.lastSize)
    // Don't set rxSize for network errors (status 0)
    if (size !== undefined && xhr.status !== 0) ctx.metrics.rxSize = size

    if (ctx.sameOrigin && xhr.getAllResponseHeaders().indexOf(NR_CAT_HEADER) >= 0) {
      var header = xhr.getResponseHeader(NR_CAT_HEADER)
      if (header) {
        handle(SUPPORTABILITY_METRIC, ['Ajax/CrossApplicationTracing/Header/Seen'], undefined, FEATURE_NAMES.metrics, ee)
        ctx.params.cat = header.split(', ').pop()
      }
    }

    ctx.loadCaptureCalled = true
  }
}

/**
 * Determines whether a rejected fetch was caused by an abort or a timeout signal.
 * @param {*} err - The rejection value of the fetch promise.
 * @param {AbortSignal} [signal] - The signal the fetch was made with, if any.
 * @returns {string|undefined} An AJAX_STATUS_REASONS value, or undefined for any other failure, such as a network error.
 */
function getFetchFailureReason (err, signal) {
  /* controller.abort(customReason) rejects with that custom value, so prefer the signal's own state when it has been aborted. */
  const cause = signal?.aborted ? signal.reason : err
  if (cause?.name === 'TimeoutError') return AJAX_STATUS_REASONS.TIMED_OUT
  if (signal?.aborted || cause?.name === 'AbortError') return AJAX_STATUS_REASONS.ABORTED
}

function parseResponseHeaders (headerStr) {
  const headers = {}
  if (!headerStr) return headers

  headerStr.split('\r\n').forEach(function (line) {
    const separatorIndex = line.indexOf(': ')
    if (separatorIndex > 0) {
      const name = line.substring(0, separatorIndex)
      const value = line.substring(separatorIndex + 2)
      headers[name.toLowerCase()] = value
    }
  })

  return headers
}

export const Ajax = Instrument
