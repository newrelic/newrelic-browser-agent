import { checkRumBody, checkRumPerf, checkRumQuery } from '../../util/basic-checks'
import { testAssetRequest, testConnectRequest, testErrorsRequest, testRumRequest } from '../../../tools/testing-server/utils/expect-tests'
import { detailedCheckRum } from '../../util/detailed-checks'
import { lambdaTestWebdriverFalse, supportsFirstPaint } from '../../../tools/browser-matcher/common-matchers.mjs'

const loader_config = {
  applicationTime: 382,
  queueTime: 837,
  account: 'test_account',
  user: 'test_user',
  product: 'test_product',
  ttGuid: '21EC2020-3AEA-1069-A2DD-08002B30309D',
  applicationID: 'test_app_id',
  extra: 'test_extra',
  atts: 'test_atts',
  userAttributes: 'test_userAttributes'
}

/* Query params that were only ever sent by the legacy (pre-connect-service) PageView call. They are derived from loader config
and/or session state, none of which PVE reads anymore. */
const attributionParams = ['tt', 'us', 'ac', 'pr', 'xx', 'ua', 'fsh']

describe('basic pve capturing', () => {
  let rumCapture

  beforeEach(async () => {
    rumCapture = await browser.testHandle.createNetworkCaptures('bamServer', { test: testRumRequest })
  })

  afterEach(async () => {
    await browser.testHandle.clearScheduledReplies('bamServer')
    await browser.destroyAgentSession()
  })

  ;['same-origin', 'cross-origin'].forEach(page => {
    it(`should send rum when ${page} page loads in an iframe`, async () => {
      const [[rumHarvest]] = await Promise.all([
        rumCapture.waitForResult({ totalCount: 1 }),
        browser.url(await browser.testHandle.assetURL(`iframe/${page}.html`))
      ])

      checkRumQuery(rumHarvest.request)
      checkRumBody(rumHarvest.request)
    })
  })

  it('should capture page load timings', async () => {
    await browser.testHandle.scheduleReply('assetServer', {
      test: testAssetRequest,
      permanent: false,
      delay: 500
    })

    const [[rumHarvest]] = await Promise.all([
      rumCapture.waitForResult({ totalCount: 1 }),
      browser.url(await browser.testHandle.assetURL('64kb-dom.html'))
    ])

    checkRumQuery(rumHarvest.request)
    checkRumBody(rumHarvest.request)
    expect(parseInt(rumHarvest.request.query.be, 10)).toBeGreaterThanOrEqual(500)
    expect(parseInt(rumHarvest.request.query.fe, 10)).toBeGreaterThanOrEqual(80)
    expect(parseInt(rumHarvest.request.query.dc, 10)).toBeGreaterThanOrEqual(75)
  })

  /** equivalent to former no-body.test.js */
  it('reports RUM with no body', async () => {
    const [[rumHarvest]] = await Promise.all([
      rumCapture.waitForResult({ totalCount: 1 }),
      browser.url(await browser.testHandle.assetURL('no-body.html', { config: { account: loader_config.account } }))
    ])

    checkRumQuery(rumHarvest.request)
    const expectedWebdriverDetected = !browserMatch(lambdaTestWebdriverFalse)
    detailedCheckRum(rumHarvest.request, { query: {}, body: { ja: { no: 'body', webdriverDetected: expectedWebdriverDetected } } })
  })

  /** equivalent to former paint-timing.test.js */
  it.withBrowsersMatching(supportsFirstPaint)('reports paint timings', async () => {
    const [[rumHarvest]] = await Promise.all([
      rumCapture.waitForResult({ totalCount: 1 }),
      browser.url(await browser.testHandle.assetURL('instrumented.html', { config: { account: loader_config.account } }))
    ])

    expect(Number(rumHarvest.request.query.fp)).toBeGreaterThan(0)
    expect(Number(rumHarvest.request.query.fcp)).toBeGreaterThan(0)
  })

  /** equivalent to former unconfigured-on-load.test.js */
  it('should not receive RUM call if not configured', async () => {
    const [rumHarvests] = await Promise.all([
      rumCapture.waitForResult({ timeout: 10000 }),
      browser.url(await browser.testHandle.assetURL('unconfigured-on-load.html'))
    ])

    expect(rumHarvests.length).toEqual(0)
  })

  // equivalent to former data.test.js
  it('should capture detailed APM decorations', async () => {
    const expectedWebdriverDetected = !browserMatch(lambdaTestWebdriverFalse)
    const expected = {
      query: {
        ap: String(loader_config.applicationTime),
        qt: String(loader_config.queueTime),
        a: String(loader_config.applicationID),
        at: String(loader_config.atts)
      },
      body: { ja: { foo: 'bar', webdriverDetected: expectedWebdriverDetected } }
    }

    const [[rumHarvest]] = await Promise.all([
      rumCapture.waitForResult({ totalCount: 1 }),
      browser.url(await browser.testHandle.assetURL('rum-data.html', { config: loader_config }))
    ])

    detailedCheckRum(rumHarvest.request, expected) // equivalent to former data.test.js
    attributionParams.forEach(key => expect(rumHarvest.request.query[key]).toBeUndefined()) // loader-config attribution params are not sent by PVE
    checkRumPerf(rumHarvest.request) // equivalent to former nav-timing.test.js, former perf.test.js
    expect(+rumHarvest.request.query.dc).toBeGreaterThanOrEqual(0)
    expect(+rumHarvest.request.query.fe).toBeGreaterThanOrEqual(+rumHarvest.request.query.dc)
  })

  /** equivalent to former transaction-name.test.js */
  it('should report a transactionName without a tNamePlain', async () => {
    const [[rumHarvest]] = await Promise.all([
      rumCapture.waitForResult({ totalCount: 1 }),
      browser.url(await browser.testHandle.assetURL('instrumented.html', { config: { transactionName: 'abc' } }))
    ])

    expect(rumHarvest.request.query.to).toEqual('abc') // has correct obfuscated transactionName
    expect(rumHarvest.request.query.t).toBeUndefined() // tNamePlain excluded
  })

  /** equivalent to former transaction-name.test.js */
  it('should report a tNamePlain without a transactionName', async () => {
    const [[rumHarvest]] = await Promise.all([
      rumCapture.waitForResult({ totalCount: 1 }),
      browser.url(await browser.testHandle.assetURL('instrumented.html', { config: { tNamePlain: 'abc' } }))
    ])

    expect(rumHarvest.request.query.t).toEqual('abc') // has correct tNamePlain
    expect(rumHarvest.request.query.to).toBeUndefined() // transactionName excluded
  })

  /** equivalent to former transaction-name.test.js */
  it('should honor transactionName if both tNamePlain and transactionName are supplied', async () => {
    const [[rumHarvest]] = await Promise.all([
      rumCapture.waitForResult({ totalCount: 1 }),
      browser.url(await browser.testHandle.assetURL('instrumented.html', { config: { transactionName: 'abc', tNamePlain: 'def' } }))
    ])

    expect(rumHarvest.request.query.to).toEqual('abc') // should honor obfuscated if both are defined
    expect(rumHarvest.request.query.t).toBeUndefined() // tNamePlain excluded
  })

  it('sends the activated feature flags (af) and igp, sourced from the connect response', async () => {
    const connectCapture = await browser.testHandle.createNetworkCaptures('bamServer', { test: testConnectRequest })

    const [[rumHarvest]] = await Promise.all([
      rumCapture.waitForResult({ totalCount: 1 }),
      browser.url(await browser.testHandle.assetURL('instrumented.html', { config: loader_config }))
        .then(() => browser.waitForAgentLoad())
    ])

    attributionParams.forEach(key => expect(rumHarvest.request.query[key]).toBeUndefined())
    expect(rumHarvest.request.query.af).toBeTruthy()

    /* igp is sourced from the browser connect response (app.igp) and must survive the query string's URI encode/decode round trip unchanged. */
    const [connectHarvest] = await connectCapture.waitForResult({ totalCount: 1 })
    const connectReplyBody = JSON.parse(connectHarvest.reply.body)
    expect(rumHarvest.request.query.igp).toBeTruthy()
    expect(decodeURIComponent(rumHarvest.request.query.igp)).toEqual(connectReplyBody.app.igp)
  })

  it('sends the same igp on a page reload within an existing session, sourced from the cached connect response rather than a new connect call', async () => {
    const connectCapture = await browser.testHandle.createNetworkCaptures('bamServer', { test: testConnectRequest })

    const [[firstRumHarvest], [firstConnectHarvest]] = await Promise.all([
      rumCapture.waitForResult({ totalCount: 1 }),
      connectCapture.waitForResult({ totalCount: 1 }),
      browser.url(await browser.testHandle.assetURL('instrumented.html'))
        .then(() => browser.waitForAgentLoad())
    ])
    const firstIgp = firstRumHarvest.request.query.igp
    expect(firstIgp).toBeTruthy()

    /* If session caching were broken and a second browser/connect/2 call went out on reload, it would land here and get back a DIFFERENT igp
    than the first -- so this is a real regression check on the caching itself, not an assertion that passes because the mock server always replies the same. */
    const decoyIgp = 'decoy-igp-should-never-be-used'
    const decoyConnectResponse = JSON.parse(firstConnectHarvest.reply.body)
    decoyConnectResponse.app.igp = decoyIgp
    await browser.testHandle.scheduleReply('bamServer', {
      test: testConnectRequest,
      statusCode: 200,
      body: JSON.stringify(decoyConnectResponse),
      permanent: false
    })

    const [rumHarvests] = await Promise.all([
      rumCapture.waitForResult({ totalCount: 2 }),
      browser.url(await browser.testHandle.assetURL('instrumented.html'))
        .then(() => browser.waitForAgentLoad())
    ])
    const secondRumHarvest = rumHarvests[1]

    expect(secondRumHarvest.request.query.igp).toEqual(firstIgp)
    expect(secondRumHarvest.request.query.igp).not.toEqual(decoyIgp)

    const connectHarvests = await connectCapture.waitForResult({ timeout: 3000 })
    expect(connectHarvests.length).toEqual(1)
  })

  ;[400, 404].forEach(statusCode => {
    it(`drops the page view payload without retrying or aborting the agent on a non-retryable status (${statusCode}), while other features keep harvesting`, async () => {
      const errorsCapture = await browser.testHandle.createNetworkCaptures('bamServer', { test: testErrorsRequest })
      await browser.testHandle.scheduleReply('bamServer', {
        test: testRumRequest,
        permanent: true,
        statusCode,
        body: ''
      })

      const [rumHarvests] = await Promise.all([
        rumCapture.waitForResult({ timeout: 10000 }),
        browser.url(await browser.testHandle.assetURL('instrumented.html'))
          .then(() => browser.waitForAgentLoad())
          .then(() => browser.execute(function () { newrelic.noticeError(new Error('hippo hangry')) }))
      ])

      /* A failed PVE harvest does not gate or abort anything else -- it's one feature's harvest among many, so it fails on its own and nothing retries it
      (there's no more data queued for it to send again; see AggregateBase#postHarvestCleanup). */
      expect(rumHarvests.length).toEqual(1)
      expect(rumHarvests[0].reply.statusCode).toEqual(statusCode)

      const aborted = await browser.execute(function () {
        return Object.values(newrelic.initializedAgents)[0].ee.aborted
      })
      expect(aborted).toEqual(false)

      const [errorsHarvest] = await errorsCapture.waitForResult({ totalCount: 1, timeout: 10000 })
      expect(errorsHarvest.reply.statusCode).toEqual(200)
      expect(errorsHarvest.request.body.err).toEqual(expect.arrayContaining([
        expect.objectContaining({ params: expect.objectContaining({ message: 'hippo hangry' }) })
      ]))
    })
  })
})
