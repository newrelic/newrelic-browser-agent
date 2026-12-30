import { Obfuscator } from '../../../../../src/common/util/obfuscate'
import { AJAX_ID } from '../../../../../src/features/ajax/constants'

jest.enableAutomock()
jest.unmock('../../../../../src/features/soft_navigations/aggregate/ajax-node')
jest.unmock('../../../../../src/features/soft_navigations/aggregate/bel-node')
jest.unmock('../../../../../src/features/ajax/aggregate/serialize-bel')
jest.unmock('../../../../../src/common/serialize/bel-serializer')
jest.unmock('../../../../../src/common/util/obfuscate')
jest.unmock('../../../../../src/common/payloads/payloads')

jest.mock('../../../../../src/common/event-emitter/handle', () => ({ handle: jest.fn() }))

const someAgent = {
  agentIdentifier: 'abcd',
  info: {},
  runtime: { obfuscator: new Obfuscator({ init: { obfuscate: [] } }) },
  ee: {}
}
const someAjaxEvent = {
  method: 'POST',
  status: 205,
  domain: 'google.com',
  path: '/',
  requestSize: 123,
  responseSize: 456,
  type: 'fetch',
  startTime: 1024,
  endTime: 2048,
  callbackDuration: 999,
  spanId: 'some_span_id',
  traceId: 'some_trace_id',
  spanTimestamp: 789,
  gql: {
    operationName: 'Anonymous',
    operationType: 'QUERY',
    operationFramework: 'GraphQL'
  },
  [AJAX_ID]: '1234'
}

let AjaxNode

beforeEach(() => {
  jest.resetModules()

  AjaxNode = require('../../../../../src/features/soft_navigations/aggregate/ajax-node').AjaxNode
})

test('Ajax node creation is correct', () => {
  let ajn = new AjaxNode(someAjaxEvent, { latestLongtaskEnd: 0 })

  expect(ajn.belType).toEqual(2)
  expect(ajn.nodeId).toEqual(1)
  expect(ajn.callbackEnd).toEqual(ajn.end) // no long task was observed, so callbackEnd is the same as endTime && callbackDuration is 0
  expect(ajn.callbackDuration).toEqual(0)
  expect(ajn.requestedWith).toEqual(1) // fetch
  expect(someAjaxEvent).toEqual(expect.objectContaining({
    startTime: ajn.start,
    endTime: ajn.end,
    method: ajn.method,
    status: ajn.status,
    domain: ajn.domain,
    path: ajn.path,
    requestSize: ajn.txSize,
    responseSize: ajn.rxSize,
    spanId: ajn.spanId,
    traceId: ajn.traceId,
    spanTimestamp: ajn.spanTimestamp,
    gql: ajn.gql
  }))

  ajn = new AjaxNode(someAjaxEvent, { latestLongtaskEnd: 4096 })
  expect(ajn.nodeId).toEqual(2)
  expect(ajn.end).toEqual(2048)
  expect(ajn.callbackEnd).toEqual(4096) // long task was observed, so callbackEnd is set to that
  expect(ajn.callbackDuration).toEqual(4096 - 2048)

  ajn = new AjaxNode(someAjaxEvent, { latestLongtaskEnd: 2000 })
  expect(ajn.end).toEqual(2048)
  expect(ajn.callbackEnd).toEqual(2048) // long task was observed but its end is before the ajax end, so callbackEnd falls back to ajax end
  expect(ajn.callbackDuration).toEqual(0)
})

test('Ajax serialize output is correct', () => {
  const ajn = new AjaxNode(someAjaxEvent)

  expect(ajn.nodeId).toEqual(1)
  expect(ajn.serialize(0, someAgent)).toEqual("2,4,sg,sg,,,'POST,5p,'google.com,'/,3f,co,1,'1,'some_span_id,'some_trace_id,lx;5,'operationName,'Anonymous;5,'operationType,'QUERY;5,'operationFramework,'GraphQL;5,'ajaxRequest.id,'1234")
  // The start (and end) timestamp should translate based on "parent" timestamp passed in:
  expect(ajn.serialize(512, someAgent)).toEqual("2,4,e8,sg,,,'POST,5p,'google.com,'/,3f,co,1,'1,'some_span_id,'some_trace_id,lx;5,'operationName,'Anonymous;5,'operationType,'QUERY;5,'operationFramework,'GraphQL;5,'ajaxRequest.id,'1234")
})

test('Ajax nodes serialized with a shared string table reference strings added by earlier nodes', () => {
  const { getAddStringContext } = require('../../../../../src/common/serialize/bel-serializer')
  const stringTable = getAddStringContext()

  const first = new AjaxNode(someAjaxEvent).serialize(0, someAgent, undefined, stringTable)
  const second = new AjaxNode({ ...someAjaxEvent, [AJAX_ID]: '5678' }).serialize(0, someAgent, undefined, stringTable)
  expect(first).toContain("'google.com")
  expect(second).not.toContain("'google.com") // already in the shared table, so it is sent as a back-reference
  expect(second).toContain("'5678") // new string, so it is added to the table

  // without a shared table, each node gets its own, so nothing is back-referenced across nodes
  expect(new AjaxNode(someAjaxEvent).serialize(0, someAgent)).toContain("'google.com")
  expect(new AjaxNode(someAjaxEvent).serialize(0, someAgent)).toContain("'google.com")
})

test('Ajax serialize output includes the statusReason attribute for an unresolved request', () => {
  const ajn = new AjaxNode({ ...someAjaxEvent, status: 0, statusReason: 'timedOut' })

  expect(ajn.serialize(0, someAgent)).toEqual("2,5,sg,sg,,,'POST,,'google.com,'/,3f,co,1,'1,'some_span_id,'some_trace_id,lx;5,'operationName,'Anonymous;5,'operationType,'QUERY;5,'operationFramework,'GraphQL;5,'ajaxRequest.id,'1234;5,'ajaxRequest.statusReason,'timedOut")
})

test('serialize does not report Ajax/Events/Payload/Bytes-Added SM when there are no payload attributes', () => {
  const { handle } = require('../../../../../src/common/event-emitter/handle')
  const ajn = new AjaxNode(someAjaxEvent)

  ajn.serialize(0, someAgent)

  expect(handle).not.toHaveBeenCalled()
})

test('serialize reports Ajax/Events/Payload/Bytes-Added SM when payload attributes are present', () => {
  const { handle } = require('../../../../../src/common/event-emitter/handle')
  const ajaxEventWithPayload = {
    ...someAjaxEvent,
    requestBody: 'fooBody',
    requestHeaders: { 'content-type': 'application/json' },
    responseBody: 'barBody',
    responseHeaders: { 'content-type': 'application/json' }
  }
  const ajn = new AjaxNode(ajaxEventWithPayload)

  ajn.serialize(0, someAgent)

  expect(handle).toHaveBeenCalledWith('storeSupportabilityMetrics', ['Ajax/Events/Payload/Bytes-Added', expect.any(Number)], undefined, 'metrics', someAgent.ee)
  const [, [, bytesAdded]] = handle.mock.calls[0]
  expect(bytesAdded).toBeGreaterThan(0)
})

test('obfuscation happens before truncation and result stays under 4KB in browser interactions', () => {
  // Create an obfuscation rule that EXPANDS the data significantly
  const agentWithObfuscation = {
    agentIdentifier: 'abcd',
    info: {},
    init: {
      obfuscate: [{
        regex: /X/g,
        replacement: 'OBFUSCATED_VALUE_REPLACEMENT_TEXT', // 32 chars vs 1 char = 32x expansion
        eventFilter: ['AjaxRequest']
      }]
    },
    runtime: {}
  }

  // Create the obfuscator with the agent ref and event type
  const obfuscator = new Obfuscator(agentWithObfuscation, 'AjaxRequest')
  agentWithObfuscation.runtime.obfuscator = obfuscator

  // Create a large payload with many X characters that will expand significantly when obfuscated
  // Using 200 X's per line for 25 lines = 5000 chars before obfuscation
  // After obfuscation: 200 * 32 * 25 = 160,000 chars (way over 4KB)
  const largePayloadWithPattern = Array(25).fill('X'.repeat(200)).join('\n')

  const ajaxEventWithPayload = {
    ...someAjaxEvent,
    requestBody: largePayloadWithPattern,
    requestHeaders: { 'content-type': 'application/json' }
  }

  const ajn = new AjaxNode(ajaxEventWithPayload)
  // Pass obfuscator as the third parameter like interaction.js does
  const serialized = ajn.serialize(0, agentWithObfuscation, obfuscator)

  // Verify the value was obfuscated (contains the replacement text)
  expect(serialized).toContain('OBFUSCATED_VALUE_REPLACEMENT_TEXT')

  // Verify the value was truncated - should end with ' ...'
  expect(serialized).toMatch(/ \.\.\./)

  // Verify the entire serialized string is reasonable (not 160KB)
  const byteLength = Buffer.byteLength(serialized, 'utf8')
  expect(byteLength).toBeLessThan(10000) // Should be much smaller than untruncated 160KB

  // Extract the requestBody value from the serialized string
  // Format is like: ...;5,'requestBody,'<value>;...
  const requestBodyMatch = serialized.match(/;5,'requestBody,'([^;]+)/)
  expect(requestBodyMatch).toBeTruthy()
  const requestBodyValue = requestBodyMatch[1]

  // Verify the requestBody value specifically is under 4KB
  const requestBodyByteLength = Buffer.byteLength(requestBodyValue, 'utf8')
  expect(requestBodyByteLength).toBeLessThanOrEqual(4096)

  // Verify it's close to the limit (was actually truncated, not just small)
  expect(requestBodyByteLength).toBeGreaterThan(4000)
})
