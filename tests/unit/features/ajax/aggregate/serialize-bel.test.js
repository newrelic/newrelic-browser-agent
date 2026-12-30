import { buildAjaxBelParts } from '../../../../../src/features/ajax/aggregate/serialize-bel'
import { createStringAdders } from '../../../../../src/common/payloads/payloads'
import { getAddStringContext } from '../../../../../src/common/serialize/bel-serializer'
import { AJAX_ID, AJAX_STATUS_REASON } from '../../../../../src/features/ajax/constants'

const event = {
  method: 'POST',
  status: 200,
  domain: 'example.com',
  path: '/api',
  spanId: 'span',
  traceId: 'trace',
  spanTimestamp: 100,
  [AJAX_ID]: 'abc'
}
const row = { start: 10, duration: 20, txSize: 5, rxSize: 6, requestedWith: 1, nodeId: 7 }

const newAdders = (table = getAddStringContext()) => createStringAdders(() => table)

test('returns the 15 fields of an ajax node, leaving the attached-node count as a placeholder', () => {
  const { fields } = buildAjaxBelParts(newAdders(), event, row)

  expect(fields).toHaveLength(15)
  expect(fields[0]).toEqual('2') // ajax node type
  expect(fields[1]).toEqual(0) // placeholder, set by the caller
  expect(fields.slice(2, 6)).toEqual(['a', 'k', '', '']) // start, duration, callbackEnd, callbackDuration (empty when unset)
  expect(fields[6]).toEqual("'POST")
  expect(fields[7]).toEqual('5k') // status 200
  expect(fields.slice(10, 13)).toEqual(['5', '6', 1]) // txSize, rxSize, requestedWith
})

test('serializes attributes in order: leading, event (target + gql), ajax id / status reason, then payload attributes', () => {
  const { attributes } = buildAjaxBelParts(newAdders(), {
    ...event,
    targetAttributes: { target: 't' },
    gql: { operationName: 'op' },
    statusReason: 'timedOut',
    requestBody: 'req',
    responseBody: 'res'
  }, row, { lead: 'l' })

  expect(attributes.map(a => a[1].split(',')[0].replace("'", ''))).toEqual([
    'lead', 'target', 'operationName', AJAX_ID, AJAX_STATUS_REASON, 'requestBody', 'responseBody'
  ])
})

test('omits optional attributes that are not set and reports no payload bytes', () => {
  const { attributes, payloadBytes } = buildAjaxBelParts(newAdders(), event, row)

  expect(attributes).toHaveLength(1) // just the ajax id
  expect(payloadBytes).toEqual(0)
})

test('payloadBytes is the serialized length of the payload attributes only', () => {
  const { attributes, payloadBytes } = buildAjaxBelParts(newAdders(), { ...event, requestBody: 'req' }, row)

  expect(payloadBytes).toBeGreaterThan(0)
  expect(payloadBytes).toEqual(attributes.slice(1).join(';').length)
})

test('truncates payload attributes but not regular ones', () => {
  const adders = {
    ...newAdders(),
    addStringWithTruncation: (str) => `T(${str})`
  }
  const { attributes } = buildAjaxBelParts(adders, { ...event, requestBody: 'req', gql: { operationName: 'op' } }, row)

  const serialized = attributes.map(a => a[1]).join(';')
  expect(serialized).toContain('T(req)')
  expect(serialized).not.toContain('T(op)')
})

test('nodes built against one shared table back-reference earlier strings, in the order they were added', () => {
  const table = getAddStringContext()
  const first = buildAjaxBelParts(newAdders(table), event, row)
  const second = buildAjaxBelParts(newAdders(table), event, { ...row, nodeId: 8 })

  expect(first.fields[8]).toEqual("'example.com") // domain added to the table
  expect(second.fields[8]).not.toMatch(/^'/) // now a numeric back-reference
  expect(second.attributes[0][1]).not.toContain("'ajaxRequest.id") // key already in the table
})
