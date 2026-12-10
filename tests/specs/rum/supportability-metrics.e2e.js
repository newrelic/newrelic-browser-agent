import { testConnectRequest, testMetricsRequest } from '../../../tools/testing-server/utils/expect-tests'

describe('basic pve capturing', () => {
  let connectCapture
  let metricsCapture

  beforeEach(async () => {
    [connectCapture, metricsCapture] = await browser.testHandle.createNetworkCaptures('bamServer', [
      { test: testConnectRequest },
      { test: testMetricsRequest }
    ])
  })

  afterEach(async () => {
    await browser.testHandle.clearScheduledReplies('bamServer')
    await browser.destroyAgentSession()
  })

  it('should report SMs when the browser connect service call fails', async () => {
    // will reply with a non-retryable http status to fake an error response from browser connect service (retryable statuses are covered in connector/index.e2e.js)
    await browser.testHandle.scheduleReply('bamServer', {
      test: testConnectRequest,
      statusCode: 400,
      permanent: true
    })

    // visit the webpage, not waiting for agent load since we don't expect the agent to activate properly
    await browser.url(await browser.testHandle.assetURL('instrumented.html'))

    // wait for connect response
    const connectHarvest = await connectCapture.waitForResult({ totalCount: 1 })

    // connect harvest should have the expected http status code from the bam server
    expect(connectHarvest[0].reply.statusCode).toBe(400)

    // wait for supportability metrics harvest
    const smHarvest = await metricsCapture.waitForResult({ totalCount: 1 })

    // check for expected properties on status code supportability metric
    const smHarvestStatusCode = smHarvest[0].request.body.sm.find(sm => sm.params.name === 'BCS/Error/400')
    expect(smHarvestStatusCode).toBeDefined()
    expect(smHarvestStatusCode.stats).toBeDefined()
    expect(smHarvestStatusCode.stats.c).toBe(1)

    // check for expected properties on dropped bytes supportability metric
    const smHarvestDroppedBytes = smHarvest[0].request.body.sm.find(sm => sm.params.name === 'BCS/Error/Dropped/Bytes')
    expect(smHarvestDroppedBytes).toBeDefined()
    expect(smHarvestDroppedBytes.stats).toBeDefined()
    expect(smHarvestDroppedBytes.stats.c).toBe(1)
    expect(smHarvestDroppedBytes.stats.t).toBeGreaterThan(0)

    // check for expected properties on response time supportability metric
    const smHarvestResponseTime = smHarvest[0].request.body.sm.find(sm => sm.params.name === 'BCS/Error/Duration/Ms')
    expect(smHarvestResponseTime).toBeDefined()
    expect(smHarvestResponseTime.stats).toBeDefined()
    expect(smHarvestResponseTime.stats.c).toBe(1)
    expect(smHarvestResponseTime.stats.t).toBeGreaterThan(0)
  })
})
