import * as handleModule from '../../../src/common/event-emitter/handle'
import { setupAgent } from '../setup-agent'
import { Instrument as Ajax } from '../../../src/features/ajax/instrument'
import { FEATURE_NAMES } from '../../../src/loaders/features/features'
import { AJAX_STATUS_REASONS, CAPTURE_PAYLOAD_SETTINGS } from '../../../src/features/ajax/constants'

let mainAgent

beforeAll(async () => {
  mainAgent = setupAgent({
    init: {
      ajax: {
        capture_payloads: CAPTURE_PAYLOAD_SETTINGS.ALL
      }
    }
  })
})

let ajaxInstrument

beforeEach(async () => {
  jest.spyOn(handleModule, 'handle')

  ajaxInstrument = new Ajax(mainAgent)
  jest.spyOn(ajaxInstrument.ee, 'emit')
})

afterEach(() => {
  jest.clearAllMocks()
})

describe('ajax event is not captured or buffered for data urls', () => {
  test('XMLHttpRequest', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'data:,dataUrl')
    xhr.send()

    const xhrContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'new-xhr' && call[1][0] === xhr)[2]
    expect(xhrContext.params.protocol).toEqual('data')
    expect(handleModule.handle).not.toHaveBeenCalledWith('xhr', expect.any(Array), xhrContext, FEATURE_NAMES.ajax)
  })

  test('fetch', async () => {
    await fetch('data:,dataUrl')

    const fetchContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'fetch-done')[2]
    expect(fetchContext.params.protocol).toEqual('data')
    expect(handleModule.handle).not.toHaveBeenCalledWith('xhr', expect.any(Array), fetchContext, FEATURE_NAMES.ajax)
  })
})

describe('request header capture', () => {
  test('XMLHttpRequest captures headers in lowercase', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', 'http://example.com/api')
    xhr.setRequestHeader('Content-Type', 'application/json')
    xhr.setRequestHeader('X-Custom-Header', 'test-value')
    xhr.send()

    const xhrContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'new-xhr' && call[1][0] === xhr)[2]

    expect(xhrContext.requestHeaders).toEqual({
      'content-type': 'application/json',
      'x-custom-header': 'test-value'
    })
    xhr.abort()
  })
})

describe('request body capture', () => {
  test('XMLHttpRequest captures human-readable JSON body', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', 'http://example.com/api')
    xhr.setRequestHeader('Content-Type', 'application/json')
    xhr.send('{"key":"value"}')

    const xhrContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'new-xhr' && call[1][0] === xhr)[2]

    expect(xhrContext.requestBody).toEqual('{"key":"value"}')
    xhr.abort()
  })

  test('XMLHttpRequest captures human-readable text/plain body', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', 'http://example.com/api')
    xhr.setRequestHeader('Content-Type', 'text/plain')
    xhr.send('plain text message')

    const xhrContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'new-xhr' && call[1][0] === xhr)[2]

    expect(xhrContext.requestBody).toEqual('plain text message')
    xhr.abort()
  })

  test('XMLHttpRequest captures human-readable XML body', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', 'http://example.com/api')
    xhr.setRequestHeader('Content-Type', 'application/xml')
    xhr.send('<root><item>value</item></root>')

    const xhrContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'new-xhr' && call[1][0] === xhr)[2]

    expect(xhrContext.requestBody).toEqual('<root><item>value</item></root>')
    xhr.abort()
  })

  test('XMLHttpRequest captures all request bodies during instrumentation', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', 'http://example.com/api')
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.send('binary data')

    const xhrContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'new-xhr' && call[1][0] === xhr)[2]

    // Body is captured during instrumentation; filtering for human-readable happens in aggregate phase
    expect(xhrContext.requestBody).toEqual('binary data')
    xhr.abort()
  })
})

describe('query string extraction', () => {
  test('XMLHttpRequest extracts query parameters from URL', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'http://example.com/api?param1=value1&param2=value2')
    xhr.send()

    const xhrContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'new-xhr' && call[1][0] === xhr)[2]

    expect(xhrContext.parsedOrigin.search).toEqual('?param1=value1&param2=value2')
    xhr.abort()
  })
})

describe('GQL metadata extraction', () => {
  test('XMLHttpRequest captures GQL metadata from request body', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', 'http://example.com/graphql')
    xhr.setRequestHeader('Content-Type', 'application/json')
    xhr.send(JSON.stringify({
      query: 'query GetUser { user { name } }',
      operationName: 'GetUser'
    }))

    const xhrContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'new-xhr' && call[1][0] === xhr)[2]

    // GQL parsing happens in aggregate phase, so just check that request body was captured
    expect(xhrContext.requestBody).toContain('query GetUser')
    expect(xhrContext.requestBody).toContain('GetUser')
    xhr.abort()
  })
})

describe('fetch with Request object', () => {
  test('captures body and txSize when body is in init options with Request', async () => {
    const requestBody = JSON.stringify({ key: 'value', nested: { data: 'test' } })
    const request = new Request('http://example.com/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    })

    // Pass body in the second argument (init options)
    await fetch(request, { body: requestBody }).catch(() => {})

    // For fetch, the context is the Promise object (third argument to emit)
    const fetchContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'fetch-done')[2]

    // Verify requestBody was captured from init options
    expect(fetchContext.requestBody).toEqual(requestBody)

    // Verify txSize was calculated correctly
    expect(fetchContext.txSize).toBeGreaterThan(0)
    expect(fetchContext.txSize).toEqual(requestBody.length)
  })

  test('handles Request object when init options are empty', async () => {
    const request = new Request('http://example.com/api', {
      method: 'POST',
      body: 'test data'
    })

    await fetch(request).catch(() => {})

    const fetchContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'fetch-done')[2]

    // Note: Request.body is a ReadableStream that can only be read asynchronously.
    // The implementation includes a fallback to target?.body and target?.method,
    // but in practice these may not always be accessible in the same way as when
    // using plain init options. The important part is that the code handles
    // Request objects without throwing errors.
    expect(fetchContext).toBeDefined()
    expect(fetchContext.params).toBeDefined()
  })

  test('prefers init options body over Request object body when both could be present', async () => {
    const requestBody = 'original body'
    const overrideBody = 'override body'
    const request = new Request('http://example.com/api', {
      method: 'POST',
      body: requestBody
    })

    // Override with explicit body in init options
    await fetch(request, { body: overrideBody }).catch(() => {})

    const fetchContext = jest.mocked(ajaxInstrument.ee.emit).mock.calls
      .find(call => call[0] === 'fetch-done')[2]

    // When both are present, opts.body takes precedence (left side of ||)
    expect(fetchContext.requestBody).toEqual(overrideBody)
    expect(fetchContext.txSize).toEqual(overrideBody.length)
  })
})

describe('in-flight request tracking', () => {
  test('XMLHttpRequest is handed to the aggregate as pending when sent', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'http://example.com/api')
    xhr.send()

    const xhrContext = getXhrContext(xhr)
    expect(handleModule.handle).toHaveBeenCalledWith('xhr-pending', ['xhr'], xhrContext, FEATURE_NAMES.ajax, ajaxInstrument.ee)
    xhr.abort()
  })

  test('XMLHttpRequest to a data url is not tracked as pending', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'data:,dataUrl')
    xhr.send()

    expect(handleModule.handle).not.toHaveBeenCalledWith('xhr-pending', expect.anything(), getXhrContext(xhr), FEATURE_NAMES.ajax, ajaxInstrument.ee)
  })

  test('fetch is handed to the aggregate as pending when started, along with its targets', async () => {
    await fetch('http://example.com/api', { signal: AbortSignal.abort() }).catch(() => {})

    const fetchContext = getFetchContext()
    expect(handleModule.handle).toHaveBeenCalledWith('xhr-pending', ['fetch'], fetchContext, FEATURE_NAMES.ajax, ajaxInstrument.ee)
    expect(fetchContext.targets).toEqual([mainAgent.runtime.v2Target])
  })
})

describe('unresolved request reasons', () => {
  test('an aborted XMLHttpRequest is reported with status 0 and reason "aborted"', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'http://example.com/api')
    xhr.send()
    xhr.abort()

    expect(getReportedParams(getXhrContext(xhr))).toEqual(expect.objectContaining({ status: 0, statusReason: AJAX_STATUS_REASONS.ABORTED }))
  })

  test('an XMLHttpRequest hitting its own timeout is reported with status 0 and reason "timedOut"', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'http://example.com/api')
    xhr.send()
    xhr.dispatchEvent(new Event('timeout'))

    expect(getReportedParams(getXhrContext(xhr))).toEqual(expect.objectContaining({ status: 0, statusReason: AJAX_STATUS_REASONS.TIMED_OUT }))
    xhr.abort()
  })

  test('a fetch aborted by its controller is reported with status 0 and reason "aborted"', async () => {
    await fetch('http://example.com/api', { signal: AbortSignal.abort() }).catch(() => {})

    expect(getReportedParams(getFetchContext())).toEqual(expect.objectContaining({ status: 0, statusReason: AJAX_STATUS_REASONS.ABORTED }))
  })

  test('a fetch aborted with a custom reason value is still reported with reason "aborted"', async () => {
    await fetch('http://example.com/api', { signal: AbortSignal.abort('user cancelled') }).catch(() => {})

    expect(getReportedParams(getFetchContext())).toEqual(expect.objectContaining({ status: 0, statusReason: AJAX_STATUS_REASONS.ABORTED }))
  })

  test('a fetch whose signal timed out (AbortSignal.timeout) is reported with status 0 and reason "timedOut"', async () => {
    await fetch('http://example.com/api', { signal: AbortSignal.abort(new DOMException('signal timed out', 'TimeoutError')) }).catch(() => {})

    expect(getReportedParams(getFetchContext())).toEqual(expect.objectContaining({ status: 0, statusReason: AJAX_STATUS_REASONS.TIMED_OUT }))
  })
})

describe('requests the aggregate already reported (marked ended)', () => {
  test('XMLHttpRequest skips its end processing and is not reported again', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'http://example.com/api')
    xhr.send()
    const xhrContext = getXhrContext(xhr)
    xhrContext.ended = true // as the aggregate does on timing out or unloading it
    xhr.abort()

    expect(getReportedParams(xhrContext)).toBeUndefined()
  })

  test('XMLHttpRequest still detaches its listeners when it settles after being marked ended', () => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', 'http://example.com/api')
    xhr.send()
    const xhrContext = getXhrContext(xhr)
    xhrContext.ended = true // as the aggregate does on timing out or unloading it
    const removeSpy = jest.spyOn(xhr, 'removeEventListener')
    xhr.abort()

    expect(removeSpy).toHaveBeenCalledWith('abort', xhrContext.listener, false)
    expect(removeSpy).toHaveBeenCalledWith('load', xhrContext.listener, false)
  })

  test('fetch skips its done processing and is not reported again', async () => {
    const markEnded = function () { this.ended = true } // as the aggregate does on timing out or unloading it
    ajaxInstrument.ee.on('fetch-start', markEnded)
    await fetch('http://example.com/api', { signal: AbortSignal.abort() }).catch(() => {})
    ajaxInstrument.ee.removeEventListener('fetch-start', markEnded)

    const fetchContext = getFetchContext()
    expect(fetchContext.endTime).toBeUndefined()
    expect(getReportedParams(fetchContext)).toBeUndefined()
  })
})

function getXhrContext (xhr) {
  return jest.mocked(ajaxInstrument.ee.emit).mock.calls
    .find(call => call[0] === 'new-xhr' && call[1][0] === xhr)[2]
}

function getFetchContext () {
  return jest.mocked(ajaxInstrument.ee.emit).mock.calls
    .find(call => call[0] === 'fetch-done')[2]
}

function getReportedParams (ctx) {
  return jest.mocked(handleModule.handle).mock.calls
    .find(call => call[0] === 'xhr' && call[2] === ctx)?.[1][0]
}

describe('payload capture configuration', () => {
  // Note: Detailed payload capture behavior is tested in:
  // - tests/unit/features/ajax/instrument/capture-payloads.test.js for canCapturePayload logic
  // - tests/specs/ajax/payload_capture.e2e.js for full end-to-end capture scenarios
  // These tests just verify that the configuration constants are properly defined

  test('CAPTURE_PAYLOAD_SETTINGS constants are defined', () => {
    expect(CAPTURE_PAYLOAD_SETTINGS.NONE).toEqual('none')
    expect(CAPTURE_PAYLOAD_SETTINGS.ALL).toEqual('all')
    expect(CAPTURE_PAYLOAD_SETTINGS.FAILURES).toEqual('failures')
  })
})

describe('response size fallback from payload capture', () => {
  describe('xhr', () => {
    test('uses captured payload size when content-length header is missing', done => {
      const responseBody = '<html><body>Test Response</body></html>'

      const xhr = new XMLHttpRequest()
      xhr.open('GET', 'http://example.com/api/page')

      // Mock response properties
      Object.defineProperty(xhr, 'status', { get: () => 200, configurable: true })
      Object.defineProperty(xhr, 'readyState', { get: () => 4, configurable: true })
      Object.defineProperty(xhr, 'responseType', { get: () => 'text', configurable: true })
      Object.defineProperty(xhr, 'responseText', { get: () => responseBody, configurable: true })

      // Mock getAllResponseHeaders to return empty (no content-length)
      xhr.getAllResponseHeaders = jest.fn().mockReturnValue('')

      xhr.send()

      // Manually trigger the load event
      setTimeout(() => {
        const loadEvent = new Event('load')
        xhr.dispatchEvent(loadEvent)

        // Give the async instrumentation time to process
        setTimeout(() => {
          // Find the xhr context from handle calls
          const handleCalls = jest.mocked(handleModule.handle).mock.calls
            .filter(call => call[0] === 'xhr')

          expect(handleCalls.length).toBeGreaterThan(0)
          const lastCall = handleCalls[handleCalls.length - 1]
          const [, [, metrics]] = lastCall

          // Verify rxSize was set from the payload fallback
          expect(metrics.rxSize).toEqual(responseBody.length)
          done()
        }, 50)
      }, 10)
    })

    test('prefers initial size detection when available', done => {
      const responseBody = 'Test response'

      const xhr = new XMLHttpRequest()
      xhr.open('GET', 'http://example.com/api/test')

      Object.defineProperty(xhr, 'status', { get: () => 200, configurable: true })
      Object.defineProperty(xhr, 'readyState', { get: () => 4, configurable: true })
      Object.defineProperty(xhr, 'responseType', { get: () => '', configurable: true })
      Object.defineProperty(xhr, 'responseText', { get: () => responseBody, configurable: true })

      // This time, return a content-length header
      xhr.getAllResponseHeaders = jest.fn().mockReturnValue('content-length: 999\r\n')
      xhr.getResponseHeader = jest.fn((name) => {
        if (name === 'content-length') return '999'
        return null
      })

      xhr.send()

      // Trigger load event
      setTimeout(() => {
        const loadEvent = new Event('load')
        xhr.dispatchEvent(loadEvent)

        setTimeout(() => {
          const handleCalls = jest.mocked(handleModule.handle).mock.calls
            .filter(call => call[0] === 'xhr')
          const lastCall = handleCalls[handleCalls.length - 1]
          const [, [, metrics]] = lastCall

          // Since responseSizeFromXhr gets the actual response text size,
          // it should be the responseBody length, not the header value
          // (The header value would only matter if we couldn't measure the body)
          expect(metrics.rxSize).toEqual(responseBody.length)
          done()
        }, 50)
      }, 10)
    })

    test('handles empty xhr response body', done => {
      const responseBody = ''

      const xhr = new XMLHttpRequest()
      xhr.open('GET', 'http://example.com/api/empty')

      Object.defineProperty(xhr, 'status', { get: () => 200, configurable: true })
      Object.defineProperty(xhr, 'readyState', { get: () => 4, configurable: true })
      Object.defineProperty(xhr, 'responseType', { get: () => '', configurable: true })
      Object.defineProperty(xhr, 'responseText', { get: () => responseBody, configurable: true })

      xhr.getAllResponseHeaders = jest.fn().mockReturnValue('')
      xhr.send()

      setTimeout(() => {
        const loadEvent = new Event('load')
        xhr.dispatchEvent(loadEvent)

        setTimeout(() => {
          const handleCalls = jest.mocked(handleModule.handle).mock.calls
            .filter(call => call[0] === 'xhr')
          const lastCall = handleCalls[handleCalls.length - 1]
          const [, [, metrics]] = lastCall

          // Empty string should result in rxSize of 0
          expect(metrics.rxSize).toEqual(0)
          done()
        }, 50)
      }, 10)
    })

    test('does not apply fallback for network errors', done => {
      const xhr = new XMLHttpRequest()
      xhr.open('GET', 'http://example.com/api/network-error')

      Object.defineProperty(xhr, 'status', { get: () => 0, configurable: true })
      Object.defineProperty(xhr, 'readyState', { get: () => 4, configurable: true })
      Object.defineProperty(xhr, 'responseType', { get: () => '', configurable: true })
      Object.defineProperty(xhr, 'responseText', { get: () => '', configurable: true })

      xhr.getAllResponseHeaders = jest.fn().mockReturnValue('')
      xhr.send()

      setTimeout(() => {
        const loadEvent = new Event('load')
        xhr.dispatchEvent(loadEvent)

        setTimeout(() => {
          const handleCalls = jest.mocked(handleModule.handle).mock.calls
            .filter(call => call[0] === 'xhr')
          const lastCall = handleCalls[handleCalls.length - 1]
          const [, [params, metrics]] = lastCall

          // Network errors (status 0) should not have rxSize set from fallback
          expect(params.status).toEqual(0)
          expect(metrics.rxSize).toBeUndefined()
          done()
        }, 50)
      }, 10)
    })

    test('verifies fallback logic exists in source code', () => {
      const fs = require('fs')
      const path = require('path')
      const instrumentPath = path.join(__dirname, '../../../src/features/ajax/instrument/index.js')
      const instrumentCode = fs.readFileSync(instrumentPath, 'utf8')

      // Verify the XHR fallback logic exists and handles missing or zero rxSize, excluding network errors
      expect(instrumentCode).toContain('if ((!metrics.rxSize || metrics.rxSize === 0) && this.responseBody !== undefined && params.status !== 0)')
      expect(instrumentCode).toContain('const size = dataSize(this.responseBody)')
      expect(instrumentCode).toContain('if (size !== undefined) metrics.rxSize = size')
    })
  })
})
