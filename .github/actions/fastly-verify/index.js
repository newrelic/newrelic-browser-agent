import process from 'process'
import fetch from 'node-fetch'
import { args } from './args.js'
import { loadManifest, matchesManifest, manifestKeyFor, describeError } from '../shared-utils/integrity.js'
import { retryUntilOk } from '../shared-utils/retry.js'

const manifest = args.manifest ? await loadManifest(args.manifest) : undefined

/**
 * Fetches an asset once and checks it, without throwing.
 * @param {string} assetPath
 * @returns {Promise<import('../shared-utils/retry.js').AttemptResult>}
 */
async function checkAsset (assetPath) {
  let response
  try {
    response = await fetch(`https://${args.service}/${assetPath}`)
  } catch (error) {
    return { ok: false, reason: describeError(error) }
  }
  if (response.status !== 200) return { ok: false, reason: `Invalid response: ${response.status}` }

  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.toString('utf-8').trim().length === 0) return { ok: false, reason: 'Invalid contents' }
  if (manifest && !matchesManifest(manifest, manifestKeyFor(assetPath, args.aliasVersion), buffer)) return { ok: false, reason: 'Content served does not match the integrity manifest' }
  return { ok: true }
}

/*
 * Every failure is tried again, including content that does not match, because the CDN can briefly keep serving the previous
 * content of a mutable file (such as the 1.x.x loaders) after it is purged. The run only fails if an asset is still wrong
 * after the last attempt, so a stale copy that never goes away is never accepted.
 */
const results = await Promise.all(args.assetPath.map(async assetPath => {
  const outcome = await retryUntilOk(() => checkAsset(assetPath), {
    onRetry: (attempt, reason, delayMs) => console.warn(`Asset ${assetPath} not verified on attempt ${attempt} (${reason}), trying again in ${delayMs / 1000}s`)
  })
  if (outcome.ok) {
    console.log(`Verified asset ${assetPath}${outcome.attempts > 1 ? ` after ${outcome.attempts} attempts` : ''}`)
    return { assetPath, status: 'success' }
  }
  console.error(`Failed to verify asset ${assetPath} after ${outcome.attempts} attempts: ${outcome.reason}`)
  return { assetPath, status: 'fail' }
}))

if (results.some(r => r.status === 'fail')) {
  process.exit(1)
}
