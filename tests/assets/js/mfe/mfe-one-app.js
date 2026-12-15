/* Models a platform shell ("one-app") that is fetched at page start and later registers every MFE it opens, on the
   MFE's behalf. register() is called from inside this file, so the agent attributes the caller script to it.
   The manifest names only the MFE's own files, never this one. */
window.oneApp = {
  /**
   * Registers an MFE and loads its files, like opening a route in the shell.
   * @param {{id: string, name: string, files: string[], timingMethod?: string}} mfe
   * @returns {object} the register() API for the MFE
   */
  openMFE (mfe) {
    const api = newrelic.register({
      id: mfe.id,
      name: mfe.name,
      manifest: { assets: mfe.files.map(file => ({ matcher: file })) },
      timingMethod: mfe.timingMethod
    })

    mfe.files.forEach(file => {
      const url = './js/mfe/' + file + '?t=' + Date.now() // query is ignored by the agent, avoids a cache hit
      if (file.endsWith('.css')) {
        const link = document.createElement('link')
        link.rel = 'stylesheet'
        link.href = url
        document.head.appendChild(link)
      } else {
        const script = document.createElement('script')
        script.src = url
        document.head.appendChild(script)
      }
    })
    return api
  }
}
