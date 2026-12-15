/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @typedef {(start: number, end: number) => void} RecordManifestScriptWindowFn - Records one manifest script asset's DOM correlation timing into the live
 * scriptStart/scriptEnd window. `start`/`end` are that asset's `correlation.script.start`/`.end`, or falsy if not yet
 * resolved. The manifest's window replaces the calling script's values once resolved, then only widens (never shrinks
 * either bound). See `findScriptTimings`, which registers the concrete implementation.
 */

/**
 * @typedef {Object} TimingsInternals
 * @property {Set<string>} weighedAssetUrls - Always present (seeded by `getOrCreateInternals`, see
 * `script-tracker.js`). Cleaned URLs already folded into `timings.totalWeight`/`timings.renderBlocking` by
 * `applyResourceWeight`, so the same underlying resource (e.g. a manifest asset that's also the .register calling
 * script itself) is never counted twice.
 * @property {Set<string>} widenedAssetUrls - Always present. Cleaned URLs of manifest assets whose entry has already
 * widened `fetchStart`/`fetchEnd`/the script window, so a duplicate load of the same URL (typically cache-served,
 * with a later `responseEnd`) can't stretch the window a second time.
 * @property {boolean} ownsFetchWindow - Always present. True once a manifest asset has taken over `fetchStart`/`fetchEnd`
 * from the .register calling script (see `applyManifestEntry`); the caller's own entry no longer feeds them afterward.
 * @property {boolean} [scriptStartOwned] - Only set by the default `recordManifestScriptWindow`. True once a manifest script has replaced the caller's `scriptStart`.
 * @property {boolean} [scriptEndOwned] - Only set by the default `recordManifestScriptWindow`. True once a manifest script has replaced the caller's `scriptEnd`.
 * @property {RecordManifestScriptWindowFn} recordManifestScriptWindow - Always present (seeded by
 * `getOrCreateInternals`, see `script-tracker.js`). `findScriptTimings` overrides the seeded default with one that
 * folds into the live `scriptStart`/`scriptEnd` getters instead.
 */

export default {}
