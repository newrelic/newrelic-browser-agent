/* Models a platform-level registrar script (like a micro-frontend shell) that registers an MFE with a manifest and
   timingMethod 'scripts'. The manifest names only the MFE's own file, never this one. The spec loads the MFE's file
   well after this script, so the MFE's timing must not reach back to this script's fetch. */
window.manifestRegistrarTimingApi = newrelic.register({
  id: 'manifest-registrar-timing-mfe',
  name: 'ManifestRegistrarTimingMFE',
  manifest: { assets: [{ matcher: 'mfe-manifest-registrar-secondary.js' }] },
  timingMethod: 'scripts'
})
