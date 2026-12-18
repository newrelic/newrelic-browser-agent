/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { globalScope } from '../constants/runtime'
import { now } from '../timing/now'
import { cleanURL } from '../url/clean-url'
import { gosNREUMOriginals } from '../window/nreum'
import { extractUrlsFromStack, getDeepStackTrace } from './stack-utils'
import { ScriptCorrelation } from './script-correlation'
import { CORRELATION_STALE_THRESHOLD_MS } from './script-tracker-constants'
import { timingFactory } from './timing-factory'

/**
 * @typedef {import('../../loaders/api/register-api-types').RegisterAPITimings} RegisterAPITimings
 * @typedef {import('../../loaders/api/register-api-types').RegisterAPITarget} RegisterAPITarget
 * @typedef {import('./script-tracker-types').RecordManifestScriptWindowFn} RecordManifestScriptWindowFn
 * @typedef {import('./script-tracker-types').TimingsInternals} TimingsInternals
 */

/**
 * The URL of the file this module is evaluated from, so it can be filtered out of stacks in `findScriptTimings`. Derived
 * from a stack created here (not via `getDeepStackTrace`) so it reflects this module's file even if the stack helpers
 * are bundled into a different chunk. Export is for testing purposes.
 */
export let thisFile
try {
  thisFile = extractUrlsFromStack(new Error().stack)[0]
} catch (err) {
  // stack unavailable; leaves thisFile undefined
}

export { extractUrlsFromStack, getDeepStackTrace }

/** @type {(entry: PerformanceEntry) => boolean} - A shared function to determine if a performance entry is a valid script or link resource for evaluation */
const validEntryCriteria = entry => entry.initiatorType === 'script' || (['link', 'fetch'].includes(entry.initiatorType) && cleanURL(entry.name).endsWith('.js'))

/** @type {Map<string, ScriptCorrelation>} - Central registry for script correlations containing both DOM and Performance data */
export const scriptCorrelations = new Map()
/** @type {Array<{ test: (entry: PerformanceEntry) => boolean, addedAt: number }>} an array of PerformanceObserver subscribers to check for late emissions */
let poSubscribers = []

/**
 * Bookkeeping keyed by a `timings` object, kept off the object itself since it's exposed directly to customers via
 * `register().metadata.timings`.
 * @type {WeakMap<RegisterAPITimings, TimingsInternals>}
 */
const timingsInternals = new WeakMap()

/**
 * Gets (or lazily creates) the bookkeeping record for a `timings` object. A fresh record's `recordManifestScriptWindow`
 * defaults to widening `timings.scriptStart`/`scriptEnd` directly -- correct for a plain `timings` object never
 * produced by `findScriptTimings`. `findScriptTimings` overrides that default with one that folds into its live
 * getters instead.
 * @param {RegisterAPITimings} timings
 * @returns {TimingsInternals}
 */
function getOrCreateInternals (timings) {
  let internals = timingsInternals.get(timings)
  if (!internals) {
    internals = {
      weighedAssetUrls: new Set(),
      widenedAssetUrls: new Set(),
      ownsFetchWindow: false,
      recordManifestScriptWindow: (start, end) => {
        /* The first manifest script window replaces the caller script's values; later ones widen it. */
        if (start) timings.scriptStart = internals.scriptStartOwned ? Math.min(timings.scriptStart, start) : start
        if (end) timings.scriptEnd = internals.scriptEndOwned ? Math.max(timings.scriptEnd, end) : end
        if (start) internals.scriptStartOwned = true
        if (end) internals.scriptEndOwned = true
      }
    }
    timingsInternals.set(timings, internals)
  }
  return internals
}

/**
 * Retrieves a script correlation by URL using exact matching. Exported so other features (e.g. generic_events'
 * resource attribution) can key off the same DOM node/load-timing tracking this module already does for every
 * `<script>` element, rather than setting up a second, redundant observer.
 * @param {string} targetUrl - The URL to find
 * @returns {ScriptCorrelation | undefined} - The correlation object if found
 */
export function findCorrelation (targetUrl) {
  return scriptCorrelations.get(targetUrl)
}

/**
 * Gets or creates a script correlation entry
 * @param {string} url - The cleaned URL
 * @returns {ScriptCorrelation} - The correlation object
 */
function getOrCreateCorrelation (url) {
  const existing = findCorrelation(url)
  if (existing) return existing

  const correlation = new ScriptCorrelation(url)
  scriptCorrelations.set(url, correlation)

  // Keep size under control
  if (scriptCorrelations.size > 1000) {
    const firstKey = scriptCorrelations.keys().next().value
    scriptCorrelations.delete(firstKey)
  }

  return correlation
}

/** @type {boolean} whether tracking has been started. Nothing observes the page until the register API is enabled or an MFE registers. */
let tracking = false

/**
 * Records the DOM-side data for a `<script src>` node into the correlation registry. The first node per URL wins, same
 * as the performance entry, so duplicate references don't get redundant listeners.
 * @param {HTMLScriptElement} node
 * @param {Object} [opts]
 * @param {number} [opts.observedAt] when the node was seen being inserted; omitted for nodes found by scanning, whose real insertion time is unknown
 * @param {boolean} [opts.alwaysListen] attach load/error listeners even if the script's fetch has already completed (it may still be executing)
 */
function trackScriptNode (node, { observedAt, alwaysListen = true } = {}) {
  if (!node?.src) return
  const correlation = getOrCreateCorrelation(cleanURL(node.src))
  if (correlation.dom.value) return

  if (observedAt) correlation.dom.start = observedAt
  correlation.dom.value = node

  // A scanned node whose fetch already finished is usually fully loaded, so a listener would never fire -- except for the
  // script currently executing, which has not dispatched `load` yet.
  const mayStillComplete = alwaysListen || node === globalScope.document?.currentScript || !correlation.performance.value
  if (!mayStillComplete) return
  const setEnd = () => { correlation.dom.end = now() }
  ;['load', 'error'].forEach(event => node.addEventListener(event, setEnd, { once: true }))
}

/**
 * Scans the document for `<script src>` nodes that were never seen being inserted (added before tracking started, in a
 * container that is not observed, or already removed by the time of scanning, in which case they are not found).
 * @param {string} [onlyUrl] cleaned URL; when supplied, only matching nodes are tracked
 */
function scanScriptNodes (onlyUrl) {
  try {
    for (const node of globalScope.document?.scripts || []) {
      if (node.src && (!onlyUrl || cleanURL(node.src) === onlyUrl)) trackScriptNode(node, { alwaysListen: false })
    }
  } catch (err) {
    // never let DOM access errors break registration
  }
}

/**
 * Ensures the DOM node for a script URL is tracked, scanning the document if it was never observed. Used at
 * register time for the calling script and for manifest script assets, covering scripts the narrow observer cannot see.
 * @param {string} url cleaned script URL
 */
function ensureScriptNodeTracked (url) {
  if (!tracking || findCorrelation(url)?.dom.value) return
  scanScriptNodes(url)
}

/**
 * Observes the places scripts are inserted. Deliberately does NOT observe the whole document subtree: that would run
 * the callback for every unrelated DOM mutation anywhere in the host application. Loaders (e.g. webpack) append
 * script tags directly to `<head>`/`<body>`, so those are watched for direct children only; scripts injected elsewhere
 * are picked up by `ensureScriptNodeTracked` at register time instead.
 */
function observeScriptInsertions () {
  // The constructor the agent captured at init (see nreum.js) rather than the current global, so that a library that
  // patched MutationObserver after the agent loaded does not end up running our callback.
  const MO = gosNREUMOriginals().o.MO
  const doc = globalScope.document
  if (!MO || !doc) return

  const options = { childList: true }
  const observer = new MO((mutations) => {
    mutations.forEach((mutation) => {
      mutation.addedNodes.forEach((node) => {
        if (node.nodeName === 'SCRIPT') trackScriptNode(node, { observedAt: now() })
        // head/body may not have existed yet when tracking started
        else if (node.nodeName === 'HEAD' || node.nodeName === 'BODY') observer.observe(node, options)
      })
    })
  })
  ;[doc.documentElement, doc.head, doc.body].forEach(target => target && observer.observe(target, options))
}

/**
 * Stores a performance entry as the performance half of its script's correlation, if it is script-like.
 * The first entry wins: a script referenced more than once is typically re-served from the browser cache, so a later
 * entry for the same URL would overwrite the real network timing with a near-instant one.
 * @param {PerformanceEntry} entry
 */
function recordPerformanceEntry (entry) {
  // Correlation bookkeeping only makes sense for script-like entries -- gated on validEntryCriteria so
  // scriptCorrelations doesn't grow for every image/css/font load on the page.
  if (!validEntryCriteria(entry)) return
  const correlation = getOrCreateCorrelation(cleanURL(entry.name))
  if (!correlation.performance.value) {
    correlation.performance.start = Math.floor(entry.startTime)
    correlation.performance.end = Math.floor(entry.responseEnd)
    correlation.performance.value = entry
  }
}

/** Observes resource timing for the rest of the page's life, and seeds correlations from entries that already exist. */
function observeResources () {
  if (!globalScope.PerformanceObserver?.supportedEntryTypes?.includes('resource')) return

  // Seeded synchronously: the observer's buffered delivery is async, but the first register() reads correlations
  // immediately. Duplicates from the observer's buffered replay are ignored (first entry wins).
  globalScope.performance?.getEntriesByType?.('resource')?.forEach(recordPerformanceEntry)

  // Tracked via an observer (not a later buffer read) because the performance buffer stops accepting new entries
  // once full, instead of dropping old ones -- a late register() call could otherwise miss timing entirely.
  const scriptObserver = new PerformanceObserver((list) => {
    list.getEntries().forEach((entry) => {
      recordPerformanceEntry(entry)

      // Late-resolution subscribers can be for any asset type (not just scripts), so every entry is checked here,
      // unfiltered. Skipped when nothing is pending, the common case.
      if (!poSubscribers.length) return

      const canClear = []
      poSubscribers.forEach(({ test, addedAt }, idx) => {
        if (test(entry) || now() - addedAt > 10000) canClear.push(idx)
      })
      poSubscribers = poSubscribers.filter((_, idx) => !canClear.includes(idx))
    })
  })
  scriptObserver.observe({ type: 'resource', buffered: true })
}

/**
 * Starts script tracking (DOM insertions + resource timing). Idempotent. Intentionally not run at import: it is started
 * when the register API is enabled for an agent (see `setupRegisterAPI`), or at the latest by the first MFE registration,
 * so agents that never use `register()` never observe the page. Starting earlier is better for fidelity: a script's
 * load/error completion and resource entries dropped from a full performance buffer cannot be recovered afterwards.
 */
export function startScriptTracking () {
  if (tracking) return
  tracking = true
  // order matters: performance entries first, so scanned nodes can tell whether their fetch has already completed
  observeResources()
  observeScriptInsertions()
  scanScriptNodes()
}

/**
 * Indicates whether the provided URL matches any script preload link tags in the document.
 * @param {string} targetUrl The URL to match against preload tags
 * @returns {boolean} True if a matching preload link is found, false otherwise
 */
function wasPreloaded (targetUrl) {
  if (!targetUrl || !globalScope.document) return false

  try {
    const linkTags = globalScope.document.querySelectorAll('link[rel="preload"][as="script"]')
    for (const link of linkTags) {
      // link.href is resolved to an absolute URL by the browser (even if supplied as relative), so we can match exactly against the cleaned target URL
      if (cleanURL(link.href) === targetUrl) return true
    }
  } catch (error) {
    // Don't let DOM parsing errors break anything
  }
  return false
}

/**
 * Checks if a performance entry matches the target MFE script URL using exact matching
 * @param {PerformanceResourceTiming} entry - The resource timing entry
 * @param {string} targetUrl - The MFE script URL to match
 * @returns {boolean} True if the entry matches
 */
function entryMatchesUrl (entry, targetUrl) {
  const entryUrl = cleanURL(entry.name)
  return entryUrl === targetUrl
}

/**
 * Applies performance entry timing data to a timings object
 * @param {RegisterAPITimings} timings - The timings object to update
 * @param {PerformanceResourceTiming} entry - The performance entry
 */
function applyPerformanceEntry (timings, entry) {
  /* Once manifest assets own the fetch window, a late-arriving entry for the caller script contributes weight only,
     so it cannot drag the window back to the caller's fetch. */
  if (getOrCreateInternals(timings).ownsFetchWindow) {
    applyResourceWeight(timings, entry)
    if (!timings.asset) {
      timings.asset = entry.name
      timings.type = entry.initiatorType
    }
    return
  }
  timings.fetchStart = Math.floor(entry.startTime)
  timings.fetchEnd = Math.floor(entry.responseEnd)
  timings.asset = entry.name
  timings.type = entry.initiatorType
  applyResourceWeight(timings, entry)
}

/**
 * Accumulates the byte weight and render-blocking status of a single detected asset (the entry script or a resolved
 * manifest asset) into a timings object. Shared by both the entry-script path (`applyPerformanceEntry`) and the
 * manifest path (`applyManifestEntry`) so `totalWeight`/`renderBlocking` reflect every asset actually detected,
 * regardless of which path found it.
 * @param {RegisterAPITimings} timings
 * @param {PerformanceResourceTiming} entry
 */
function applyResourceWeight (timings, entry) {
  // De-dupe by cleaned URL: a manifest can list the .register calling script itself as one of its own assets,
  // which would otherwise weigh the same resource twice (once via findScriptTimings, once via applyManifestTimings).
  const url = cleanURL(entry.name)
  const { weighedAssetUrls } = getOrCreateInternals(timings)
  if (weighedAssetUrls.has(url)) return
  weighedAssetUrls.add(url)

  // transferSize is 0 for cross-origin responses without Timing-Allow-Origin (a privacy restriction, not a
  // zero-byte asset) -- adding 0 is correct either way.
  timings.totalWeight = (timings.totalWeight || 0) + (entry.transferSize || 0)
  // 'blocking' always wins and never gets downgraded; 'non-blocking' only applies if nothing already resolved
  // true; no value at all (unsupported browser) leaves renderBlocking untouched (stays `undefined`).
  if (entry.renderBlockingStatus === 'blocking') timings.renderBlocking = true
  else if (entry.renderBlockingStatus === 'non-blocking' && timings.renderBlocking !== true) timings.renderBlocking = false
}

/**
 * Subscribes to late resource timing emissions for a script URL.
 * @param {RegisterAPITimings} timings - The timings object to update
 * @param {string} mfeScriptUrl - The script URL to match
 */
function subscribeToLatePerformanceEntry (timings, mfeScriptUrl) {
  if (!globalScope.PerformanceObserver?.supportedEntryTypes?.includes('resource')) return

  poSubscribers.push({
    addedAt: now(),
    test: (entry) => {
      if (entryMatchesUrl(entry, mfeScriptUrl)) {
        applyPerformanceEntry(timings, entry)
        return true
      }
      return false
    }
  })
}

/**
 * Applies one manifest asset's performance entry to a timings object: weight/renderBlocking always accumulate;
 * fetchStart/fetchEnd and scriptStart/scriptEnd widen (never shrink) only when `timingMethod` calls for it, and only for
 * the first entry seen per URL; asset/
 * type get anchored to the first script asset seen to resolve.
 * @param {RegisterAPITimings} timings
 * @param {PerformanceResourceTiming} entry
 * @param {import('./manifest').ParsedManifestAsset} asset - the manifest asset this entry resolved
 * @param {{ resolved: boolean }} entryState - shared "first script asset wins" guard for a single `applyManifestTimings` call
 * @param {'entry'|'scripts'|'all'} [timingMethod] - the registered MFE's timing method; `undefined`/'entry' means weight/render-blocking still accumulate, but no timing widening happens at all
 */
function applyManifestEntry (timings, entry, asset, entryState, timingMethod) {
  // Weight isn't a timing concern, so it accumulates for every matched asset regardless of timingMethod.
  applyResourceWeight(timings, entry)

  if (timingMethod !== 'scripts' && timingMethod !== 'all') return // no timing-widening effect at the 'entry' default/unset

  /* Only the first entry per URL widens timing. A resource referenced more than once is typically re-served from the
     browser cache with a later responseEnd, which would otherwise stretch fetchEnd out to the duplicate's load. */
  const internals = getOrCreateInternals(timings)
  const { widenedAssetUrls } = internals
  const url = cleanURL(entry.name)
  if (widenedAssetUrls.has(url)) return
  widenedAssetUrls.add(url)

  const widensAllAssets = timingMethod === 'all'
  // Under 'scripts', only script assets widen the fetch window; under 'all', every matched asset does.
  if (widensAllAssets || asset.isScript) {
    const start = Math.floor(entry.startTime)
    const end = Math.floor(entry.responseEnd)
    /* The first matched manifest asset takes over the window from the calling script (the manifest is the sole
       source of truth, matching attribution). The caller still counts if the manifest lists it itself. */
    if (!internals.ownsFetchWindow) {
      internals.ownsFetchWindow = true
      timings.fetchStart = 0
      timings.fetchEnd = 0
    }
    // fetchStart/fetchEnd default to 0 ("not yet found") -- only fold into the min/max once they're positive,
    // or 0 would permanently win Math.min.
    timings.fetchStart = timings.fetchStart > 0 ? Math.min(timings.fetchStart, start) : start
    timings.fetchEnd = timings.fetchEnd > 0 ? Math.max(timings.fetchEnd, end) : end
  }

  // Non-script assets never execute, so only script assets widen the execution window or anchor asset/type.
  if (asset.isScript) {
    ensureScriptNodeTracked(cleanURL(entry.name))
    const correlation = findCorrelation(cleanURL(entry.name))
    if (correlation) {
      // Widens the aggregate scriptStart/scriptEnd window with this asset's current correlation timing. Re-called
      // as a 'load'/'error' listener below if its DOM completion hasn't fired yet, so a later, larger end still counts.
      const widenScriptWindowForAsset = () => {
        const { start: scriptStart, end: scriptEnd } = correlation.script
        getOrCreateInternals(timings).recordManifestScriptWindow(scriptStart, scriptEnd)
      }
      widenScriptWindowForAsset()
      if (!correlation.dom.end && correlation.dom.value) {
        ;['load', 'error'].forEach(eventType => correlation.dom.value.addEventListener(eventType, widenScriptWindowForAsset, { once: true }))
      }
    }

    if (!entryState.resolved) {
      timings.asset = entry.name
      timings.type = entry.initiatorType
      entryState.resolved = true
    }
  }
}

/**
 * Finds the manifest asset a resource entry should be credited to. An entry matching several assets is applied once;
 * a script asset is preferred so an overlapping non-script matcher can't cause 'scripts' mode to skip a script entry.
 * @param {import('./manifest').ParsedManifestAsset[]} assets
 * @param {PerformanceResourceTiming} entry
 * @returns {import('./manifest').ParsedManifestAsset|undefined}
 */
function findMatchingManifestAsset (assets, entry) {
  const matches = assets.filter(asset => asset.test(entry.name))
  return matches.find(asset => asset.isScript) || matches[0]
}

/**
 * Subscribes to late resource timing emissions for manifest assets. Reuses the shared page-wide
 * scriptObserver/poSubscribers mechanism (one PerformanceObserver for all MFEs, not one per MFE) and, unlike that
 * observer's own correlation bookkeeping, checks every resource entry -- not just script-like ones -- so lazy-loaded
 * images/fonts/stylesheets resolve too. A matcher can legitimately match many resources (e.g. a hashed-chunk RegExp),
 * so this subscriber never reports itself as finished; it is cleared by the shared observer's expiry instead.
 * @param {RegisterAPITimings} timings
 * @param {import('./manifest').ParsedManifestAsset[]} assets - every manifest asset to match late entries against
 * @param {{ resolved: boolean }} entryState - shared "first script asset wins" guard for a single `applyManifestTimings` call
 * @param {'entry'|'scripts'|'all'} [timingMethod] - forwarded to `applyManifestEntry` for each late-resolving asset
 */
function subscribeToLateManifestEntries (timings, assets, entryState, timingMethod) {
  if (!globalScope.PerformanceObserver?.supportedEntryTypes?.includes('resource')) return

  poSubscribers.push({
    addedAt: now(),
    test: (entry) => {
      const matched = findMatchingManifestAsset(assets, entry)
      if (matched) applyManifestEntry(timings, entry, matched, entryState, timingMethod)
      return false
    }
  })
}

/**
 * Applies a registered MFE's manifest to a timings object (already populated by `findScriptTimings`). No-op if no
 * manifest is present. Every resource entry matching any manifest asset contributes -- an asset is not consumed by its
 * first match, so a broad matcher (e.g. a RegExp for hashed chunks) credits all of the chunks it matches.
 * Weight/renderBlocking always accumulate from every detected manifest asset; timing widening
 * (fetchStart/fetchEnd/scriptStart/scriptEnd/asset anchor) is opt-in via `timingMethod` -- see `applyManifestEntry`.
 * @param {RegisterAPITimings} timings - the timings object to widen in place
 * @param {RegisterAPITarget} target - the registered MFE target, which may carry a parsed `manifest`
 */
export function applyManifestTimings (timings, target) {
  const parsedManifest = target?.manifest
  if (!parsedManifest || !parsedManifest.assets.length) return

  startScriptTracking()
  const entryState = { resolved: false }
  const { assets } = parsedManifest

  const resourceEntries = globalScope.performance?.getEntriesByType('resource') || []
  resourceEntries.forEach((entry) => {
    const matched = findMatchingManifestAsset(assets, entry)
    if (matched) applyManifestEntry(timings, entry, matched, entryState, target.timingMethod)
  })

  // Always subscribe: assets may still match resources that load after this point, and (unlike an exact matcher) a
  // wildcard can't know its last match has been seen.
  subscribeToLateManifestEntries(timings, assets, entryState, target.timingMethod)
}

/**
 * Creates an empty timings object with every value at its "not yet known" default, without inspecting the page.
 * @returns {RegisterAPITimings}
 */
export function createTimings () {
  return { registeredAt: now(), reportedAt: undefined, fetchStart: 0, fetchEnd: 0, scriptStart: 0, scriptEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
}

/**
 * Uses the initiator function's stack to find script timing information via the resource timing API.
 * @param {RegisterAPITarget} [target] - the MFE target being registered; its id scopes stale-correlation
 * detection per-MFE rather than per-script-URL (see isCorrelationStale below)
 * @returns {RegisterAPITimings} Object containing script fetch start and end times, and the asset URL if found
 */
export function findScriptTimings (target) {
  startScriptTracking() // normally already running (see setupRegisterAPI); this covers the register API being enabled after init
  const mfeId = target?.id
  const timings = createTimings()
  const stack = getDeepStackTrace()
  if (!stack) return timings

  const navUrl = globalScope.performance?.getEntriesByType('navigation')?.[0]?.name || ''

  try {
    const urls = extractUrlsFromStack(stack)
    // Filter out agent file from URLs (unless it's the only one)
    const mfeScriptUrl = (urls.length > 1 ? urls.filter(line => thisFile !== line) : urls)[0]
    if (!mfeScriptUrl) return timings

    // Check for inline script
    if (navUrl.includes(mfeScriptUrl)) {
      timings.asset = cleanURL(navUrl)
      timings.type = 'inline'
      return timings
    }

    // Get correlation data. The caller's node may have been inserted somewhere the narrow observer doesn't watch.
    ensureScriptNodeTracked(mfeScriptUrl)
    timings.correlation = findCorrelation(mfeScriptUrl)

    // Use correlation's performance entry if available, otherwise check the live performance API before falling back to the buffered observer.
    const performanceEntry = timings.correlation?.performance.value || globalScope.performance?.getEntriesByType('resource')?.find(e => entryMatchesUrl(e, mfeScriptUrl))

    if (performanceEntry) {
      applyPerformanceEntry(timings, performanceEntry)
    } else {
      const isPreloaded = wasPreloaded(mfeScriptUrl)

      // Handle preloaded scripts and any late resource emissions through the shared buffered observer.
      if (isPreloaded) {
        timings.asset = mfeScriptUrl
        timings.type = 'preload'
      }

      subscribeToLatePerformanceEntry(timings, mfeScriptUrl)
    }

    // A correlation can be reused across multiple `register()` calls for the same script URL (e.g. an SPA
    // remounting the same MFE without the script reloading) -- its dom/performance timings would then describe
    // the *original* load. Detect that so scriptStart/scriptEnd below can ignore the stale data.
    const correlation = timings.correlation
    const alreadyClaimedByThisMFE = !!mfeId && !!correlation?.claimedBy.has(mfeId)
    if (correlation && mfeId) correlation.claimedBy.add(mfeId)
    const isCorrelationStale = () => {
      const correlationStart = correlation?.script.start
      if (!alreadyClaimedByThisMFE || !correlationStart) return false
      const staleness = timings.registeredAt - correlationStart
      return staleness > CORRELATION_STALE_THRESHOLD_MS
    }

    // Only reached for a real (non-inline), stack-attributable script -- scriptStart/scriptEnd become live getters
    // below, so manifest widening needs a hook that composes with them instead of overriding them (see
    // recordManifestScriptWindow's doc comment). Every other path keeps getOrCreateInternals' plain-value-widening
    // default, which is already correct there.
    let manifestScriptStart = 0
    let manifestScriptEnd = 0
    /**
     * Widens the running manifestScriptStart/manifestScriptEnd accumulators with one asset's correlation timing.
     * Never shrinks either bound; a falsy (unresolved) start/end is ignored.
     * @type {RecordManifestScriptWindowFn}
     */
    getOrCreateInternals(timings).recordManifestScriptWindow = (start, end) => {
      if (start) manifestScriptStart = manifestScriptStart > 0 ? Math.min(manifestScriptStart, start) : start
      if (end) manifestScriptEnd = manifestScriptEnd > 0 ? Math.max(manifestScriptEnd, end) : end
    }

    // Getters, since correlation data may still arrive after this function returns -- we want the freshest value
    // at harvest time. Non-stale: fall back to fetchEnd (best approximation) if correlation isn't available yet.
    // Stale: fall back to registeredAt, since fetchEnd would derive from the same stale correlation. Manifest
    // widening is re-read on every access rather than baked in once, so it composes with a correlation that
    // resolves later.
    Object.defineProperty(
      timings,
      'scriptStart',
      timingFactory(() => {
        const ownStart = isCorrelationStale() ? timings.registeredAt : (correlation?.script.start ?? timings.fetchEnd)
        return manifestScriptStart > 0 ? manifestScriptStart : ownStart
      })
    )
    Object.defineProperty(
      timings,
      'scriptEnd',
      timingFactory(() => {
        const ownEnd = isCorrelationStale() ? timings.registeredAt : (correlation?.script.end ?? timings.registeredAt)
        return manifestScriptEnd > 0 ? manifestScriptEnd : ownEnd
      })
    )
  } catch (error) {
    // Don't let stack parsing errors break anything
  }

  return timings
}
