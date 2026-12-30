import { testInteractionEventsRequest } from '../../../tools/testing-server/utils/expect-tests'

/* The harvest decoder resolves string back-references against one string table for the whole payload. A repeated string (e.g. two attributes
   with the same value, or an unchanged url) is sent as a back-reference, so every interaction and child node in a payload must share the same table. */
describe('soft navigation harvest string table', () => {
  let interactionsCapture

  beforeEach(async () => {
    interactionsCapture = await browser.testHandle.createNetworkCaptures('bamServer', { test: testInteractionEventsRequest })
  })

  const stringAttributes = node => Object.fromEntries(node.children.filter(c => c.type === 'stringAttribute').map(c => [c.key, c.value]))

  it('decodes repeated strings correctly for every interaction in a harvest', async () => {
    const [harvests] = await Promise.all([
      interactionsCapture.waitForResult({ timeout: 30000 }),
      browser.url(await browser.testHandle.assetURL('soft_navigations/repeated-strings-interactions.html', { loader: 'spa' }))
    ])

    const interactions = harvests.flatMap(h => h.request.body).filter(ixn => ixn.customName?.startsWith('interaction'))
    expect(interactions.map(ixn => ixn.customName).sort()).toEqual(['interaction1', 'interaction2', 'interaction3'])

    interactions.forEach(ixn => {
      expect(stringAttributes(ixn)).toEqual(expect.objectContaining({ customer: 'acme', 'enduser.id': 'jdoe', professional: 'jdoe' }))
      expect(ixn.newURL).toEqual(ixn.oldURL) // no url change, so the 2nd of the two is a back-reference
      expect(ixn.newURL).toMatch(/repeated-strings-interactions\.html/)
      expect(ixn.children.filter(c => c.type === 'ajax').map(c => c.path)).toEqual(expect.arrayContaining(['/json']))
    })
  })
})
