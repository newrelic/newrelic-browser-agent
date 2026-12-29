import qp from '@newrelic/nr-querypack'
import { Aggregate } from '../../../../../src/features/soft_navigations/aggregate'
import { Interaction } from '../../../../../src/features/soft_navigations/aggregate/interaction'
import { AjaxNode } from '../../../../../src/features/soft_navigations/aggregate/ajax-node'
import { Obfuscator } from '../../../../../src/common/util/obfuscate'

function interaction (start) {
  const ixn = new Interaction('click', start, undefined, 'https://example.com/a')
  ixn.end = start + 100
  return ixn
}

function stringAttributes (node) {
  return Object.fromEntries(node.children.filter(child => child.type === 'stringAttribute').map(child => [child.key, child.value]))
}

test.each([
  { 'enduser.id': 'jdoe', customer: 'acme', professional: 'jdoe' },
  { professional: 'jdoe', customer: 'acme', 'enduser.id': 'jdoe' }
])('repeated values survive batched interactions and a separate harvest with %j', jsAttributes => {
  const aggregate = { agentRef: { info: { jsAttributes } } }
  const first = interaction(1000)
  const second = interaction(2000)
  second.newURL = 'https://example.com/b'

  const batch = qp.decode(Aggregate.prototype.serializer.call(aggregate, [first, second]))
  expect(batch.map(stringAttributes)).toEqual([jsAttributes, jsAttributes])

  const separate = qp.decode(Aggregate.prototype.serializer.call(aggregate, [second]))
  expect(stringAttributes(separate[0])).toEqual(jsAttributes)
})

test('Ajax children share string references with interactions but use their own obfuscation rules', () => {
  const agentRef = {
    info: {},
    init: { obfuscate: [{ regex: /private/g, replacement: 'masked', eventFilter: ['AjaxRequest'] }] }
  }
  const aggregate = {
    agentRef,
    interactionObfuscator: new Obfuscator(agentRef, 'BrowserInteraction'),
    ajaxObfuscator: new Obfuscator(agentRef, 'AjaxRequest')
  }
  const first = interaction(1000)
  first.customAttributes.label = 'private'
  first.addChild(new AjaxNode({
    method: 'POST',
    startTime: 1010,
    endTime: 1020,
    requestBody: 'private',
    responseBody: 'private'
  }))
  const second = interaction(2000)
  second.customAttributes.label = 'masked'

  const [parent, next] = qp.decode(Aggregate.prototype.serializer.call(aggregate, [first, second]))
  expect(stringAttributes(parent)).toEqual({ label: 'private' })
  expect(stringAttributes(parent.children.find(child => child.type === 'ajax'))).toMatchObject({
    requestBody: 'masked',
    responseBody: 'masked'
  })
  expect(stringAttributes(next)).toEqual({ label: 'masked' })
})
