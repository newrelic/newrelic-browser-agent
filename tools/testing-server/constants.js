const path = require('path')
const yargs = require('yargs/yargs')
const { hideBin } = require('yargs/helpers')
const fs = require('fs')
const args = yargs(hideBin(process.argv)).argv

let agentConfig
if (args.B) {
  try {
    agentConfig = JSON.parse(args.B)
  } catch (err) {
    try {
      agentConfig = JSON.parse(fs.readFileSync(args.B, 'utf-8'))
    } catch (err) {
      console.error('Failed to parse BAM config:', err)
    }
  }
}

/** fallback if no override was provided or override outright failed to parse correctly */
if (!agentConfig) {
  agentConfig = {
    licenseKey: 'asdf',
    applicationID: 42,
    accountID: 123,
    agentID: 456,
    trustKey: 789
  }
}

module.exports.agentConfig = agentConfig

const mockEntityGuid = () => {
  return btoa(`${agentConfig.accountID}|BROWSER|APPLICATION|${Math.floor(Math.random() * 1000000)}`).replace(/=/g, '')
}

module.exports.paths = {
  rootDir: path.resolve(__dirname, '../../'),
  builtAssetsDir: path.resolve(__dirname, '../../build/'),
  testsRootDir: path.resolve(__dirname, '../../tests/'),
  testsAssetsDir: path.resolve(__dirname, '../../tests/assets/')
}

module.exports.loaderConfigKeys = [
  'accountID',
  'agentID',
  'applicationID',
  'licenseKey',
  'trustKey'
]

module.exports.loaderOnlyConfigKeys = ['accountID', 'agentID', 'trustKey']

const defaultFlagValue = (flag) => {
  if (flag !== undefined) return flag
  return 1
}

// logging mode cycles through 1-5
let lastLogValue = 5
const getNextLogValue = () => {
  lastLogValue = (lastLogValue % 5) + 1
  return lastLogValue
}

module.exports.rumFlags = (flags = {}, app = {}) => ({
  loaded: defaultFlagValue(flags.loaded), // Used internally to signal the tests that the agent has loaded
  st: defaultFlagValue(flags.st), // session trace entitlements 0|1
  err: defaultFlagValue(flags.err), // err entitlements 0|1
  ins: defaultFlagValue(flags.ins), // ins entitlements 0|1
  spa: defaultFlagValue(flags.spa), // spa entitlements 0|1
  sr: defaultFlagValue(flags.sr), // session replay entitlements 0|1
  sts: defaultFlagValue(flags.sts), // session trace sampling 0|1|2 - off full error
  srs: defaultFlagValue(flags.srs), // session replay sampling 0|1|2 - off full error
  log: flags.log ?? getNextLogValue(), // logging sampling 0|1|2|3|4|5 - off error warn info debug trace
  logapi: flags.logapi ?? lastLogValue, // logging manual api sampling 0|1|2|3|4|5
  app: {
    agents: app.agents || [
      { entityGuid: mockEntityGuid() }
    ],
    nrServerTime: app.nrServerTime || Date.now(),
    igp: app.igp || 'mock-igp-token'
  }
})

/**
 * Builds the body of a `browser/connect/2` response ({ config, app }), which is what the agent's Connector consumes to activate features.
 * Accepts the same args as rumFlags. Use this (not rumFlags) when scheduling a reply for `testConnectRequest`.
 * @param {Object} [flags] feature flag overrides, see rumFlags
 * @param {Object} [app] app metadata overrides, see rumFlags
 * @returns {{config: Object, app: Object}}
 */
module.exports.connectResponse = (flags = {}, app = {}) => {
  const { app: appMetadata, err, ins, spa, sr, srs, st, sts, log, logapi } = module.exports.rumFlags(flags, app)
  return { config: { err, ins, spa, sr, srs, st, sts, log, logapi }, app: appMetadata }
}

const enabled = true; const autoStart = true
const enabledFeature = { enabled, autoStart }
module.exports.defaultInitBlock = {
  ajax: {
    deny_list: [],
    block_internal: false,
    capture_payloads: 'none', // none by default to not break existing ajax/spa tests. payload tests are conducted separately and explicitly.
    ...enabledFeature
  },
  api: {
    register: {
      enabled: false,
      duplicate_data_to_container: false // if an array of entity guids are supplied, can be more granular - true|false will be all or nothing
    }
  },
  distributed_tracing: {},
  feature_flags: [],
  generic_events: enabledFeature,
  harvest: { interval: 5 },
  jserrors: enabledFeature,
  logging: enabledFeature,
  metrics: { enabled, autoStart },
  obfuscate: undefined,
  performance: {
    capture_marks: true,
    capture_measures: true,
    resources: { enabled, asset_types: [], first_party_domains: [], ignore_newrelic: true }
  },
  page_action: { enabled },
  page_view_event: { enabled, autoStart },
  page_view_timing: enabledFeature,
  privacy: { cookies_enabled: true },
  session: { expiresMs: 14400000, inactiveMs: 1800000 },
  session_replay: { enabled: false, autoStart },
  session_trace: enabledFeature,
  ssl: !!args.B,
  soft_navigations: enabledFeature,
  user_actions: { enabled: true, elementAttributes: ['id', 'className', 'tagName', 'type'] }
}
