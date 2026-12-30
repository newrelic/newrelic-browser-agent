describe('inspection events with a null event target', () => {
  it('emits window events without throwing when the event has no target', async () => {
    await browser.url(await browser.testHandle.assetURL('inspection-events-null-target.html'))
      .then(() => browser.waitForAgentLoad())

    const { errors, events } = await browser.execute(function () {
      window.invokeWithNullTarget()
      return { errors: window.nullTargetErrors, events: window.windowEvents }
    })

    expect(errors).toEqual([])
    /* 'load' is excluded: its handler is wrapped in single(), and it already fired during the real page load. */
    expect(events.map(evt => evt.name).sort()).toEqual(['DOMContentLoaded', 'navigate'])
    events.forEach(evt => {
      expect(evt.type).toEqual('window')
      expect(evt.timeStamp).toEqual(1234)
      expect(evt.loaded).toEqual(false)
      expect(evt.data).toEqual('undefined')
    })
  })
})
