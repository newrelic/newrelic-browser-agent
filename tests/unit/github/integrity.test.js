import { manifestKeyFor, isMinifiedLoader, planChecks, planAliases, aliasMayPointAt, summarizeFindings, kindForStatus, isUrgent, sortReleasesNewestFirst, isWithinGrace, isPipelineActive, describeError, isAbsentStatus, RELEASE_GRACE_MS } from '../../../.github/actions/shared-utils/integrity'

/**
 * Builds a release as the monitor sees it: a version and the keys of its integrity manifest.
 * @param {string} version
 * @param {string[]} keys
 * @returns {{version: string, manifest: {files: Record<string, {sha384: string}>}}}
 */
const release = (version, keys) => ({
  version,
  manifest: { files: Object.fromEntries(keys.map(key => [key, { sha384: 'sha384-x' }])) }
})

describe('isMinifiedLoader', () => {
  test.each([
    'nr-loader-rum-1.324.1.min.js',
    'nr-loader-full-1.324.1.min.js',
    'nr-loader-spa-1.324.1.min.js',
    'nr-loader-spa-polyfills-1.324.1.min.js',
    'nr-full-1.302.0.min.js',
    'nr-loader-spa-1228.min.js'
  ])('matches the entry-point loader %s', key => {
    expect(isMinifiedLoader(key)).toBe(true)
  })

  test.each([
    ['unminified build', 'nr-loader-rum-1.324.1.js'],
    ['sourcemap', 'nr-loader-rum-1.324.1.min.js.map'],
    ['license', 'nr-loader-rum-1.324.1.min.js.LICENSE.txt'],
    ['aggregate chunk', 'ajax-aggregate.6e2218bf-1.324.1.min.js'],
    ['compressor chunk', 'nr-full-compressor-1.302.0.min.js'],
    ['mutable pointer', 'nr-loader-rum-1.x.x.min.js'],
    ['minor-line pointer', 'nr-loader-rum-1.324.x.min.js'],
    ['current alias', 'nr-loader-rum-current.min.js'],
    ['analyzer report', 'nr-full-standard-1.324.1.stats.html']
  ])('does not match a %s', (_, key) => {
    expect(isMinifiedLoader(key)).toBe(false)
  })
})

describe('planChecks', () => {
  const keys = [
    'nr-loader-rum-1.0.0.min.js',
    'nr-loader-rum-1.0.0.js',
    'nr-loader-rum-1.0.0.min.js.map',
    'ajax-aggregate.abc12345-1.0.0.min.js'
  ]

  test('checks every .js file of the newest releases', () => {
    const [plan] = planChecks([release('1.0.0', keys)], 1)

    expect(plan.tier).toBe('full')
    expect(plan.keys).toEqual([
      'nr-loader-rum-1.0.0.min.js',
      'nr-loader-rum-1.0.0.js',
      'ajax-aggregate.abc12345-1.0.0.min.js'
    ])
  })

  test('checks only the minified loaders of older releases', () => {
    const plans = planChecks([release('2.0.0', []), release('1.0.0', keys)], 1)

    expect(plans[1].tier).toBe('loaders')
    expect(plans[1].keys).toEqual(['nr-loader-rum-1.0.0.min.js'])
  })

  test('applies the full check to exactly the requested number of newest releases', () => {
    const plans = planChecks([release('3.0.0', keys), release('2.0.0', keys), release('1.0.0', keys)], 2)

    expect(plans.map(p => p.tier)).toEqual(['full', 'full', 'loaders'])
  })

  test('keeps only keys containing the include text, matched literally', () => {
    const [plan] = planChecks([release('1.0.0', keys)], 1, 'ajax-aggregate.')

    expect(plan.keys).toEqual(['ajax-aggregate.abc12345-1.0.0.min.js'])
  })

  test('does not treat the include text as a pattern', () => {
    const [plan] = planChecks([release('1.0.0', keys)], 1, '.*')

    expect(plan.keys).toEqual([])
  })

  test('returns no keys for a manifest without files instead of throwing', () => {
    const [plan] = planChecks([{ version: '1.0.0', manifest: {} }], 1)

    expect(plan.keys).toEqual([])
  })

  test('preserves the version and manifest of each release', () => {
    const input = release('1.0.0', keys)
    const [plan] = planChecks([input], 1)

    expect(plan.version).toBe('1.0.0')
    expect(plan.manifest).toBe(input.manifest)
  })
})

describe('planAliases', () => {
  /**
   * Builds a release whose manifest holds the minified rum loader with a digest derived from the given label.
   * @param {string} version
   * @param {string} label
   * @returns {{version: string, manifest: object}}
   */
  const withLoader = (version, label) => ({
    version,
    manifest: { files: { [`nr-loader-rum-${version}.min.js`]: { sha384: `sha384-${label}` } } }
  })
  const find = (plans, key) => plans.find(p => p.key === key)

  test('allows -current to match any release', () => {
    const plans = planAliases([withLoader('1.2.1', 'b'), withLoader('1.1.0', 'a')])

    expect(find(plans, 'nr-loader-rum-current.min.js').digests.sort()).toEqual(['sha384-a', 'sha384-b'])
  })

  test('allows a minor-line alias to match only releases of that line', () => {
    const plans = planAliases([withLoader('1.2.1', 'b'), withLoader('1.2.0', 'a'), withLoader('1.1.0', 'c')])

    expect(find(plans, 'nr-loader-rum-1.2.x.min.js').digests.sort()).toEqual(['sha384-a', 'sha384-b'])
    expect(find(plans, 'nr-loader-rum-1.1.x.min.js').digests).toEqual(['sha384-c'])
  })

  test('allows 1.x.x to match any 1.x release', () => {
    const plans = planAliases([withLoader('1.2.1', 'b'), withLoader('1.1.0', 'a')])

    expect(find(plans, 'nr-loader-rum-1.x.x.min.js').digests.sort()).toEqual(['sha384-a', 'sha384-b'])
  })

  test('requires only -current and 1.x.x of the unsuffixed loaders', () => {
    const plans = planAliases([withLoader('1.2.0', 'a')])

    expect(find(plans, 'nr-loader-rum-current.min.js').required).toBe(true)
    expect(find(plans, 'nr-loader-rum-1.x.x.min.js').required).toBe(true)
    expect(find(plans, 'nr-loader-rum-1.2.x.min.js').required).toBe(false)
  })

  test('ignores releases whose version is not major.minor.patch', () => {
    const plans = planAliases([withLoader('1216', 'a')])

    expect(plans).toEqual([])
  })

  test('omits aliases for loaders no release has', () => {
    const plans = planAliases([withLoader('1.2.0', 'a')])

    expect(find(plans, 'nr-loader-spa-current.min.js')).toBeUndefined()
  })

  test('does not deduplicate across lines, and deduplicates identical digests within one', () => {
    const plans = planAliases([withLoader('1.2.1', 'a'), withLoader('1.2.0', 'a')])

    expect(find(plans, 'nr-loader-rum-1.2.x.min.js').digests).toEqual(['sha384-a'])
  })

  test('accepts an alias digest a release records under unverified.aliases', () => {
    const release = withLoader('1.2.0', 'a')
    release.manifest.unverified = { aliases: { 'nr-loader-rum-1.2.x.min.js': 'sha384-variant' } }
    const plans = planAliases([release])

    expect(find(plans, 'nr-loader-rum-1.2.x.min.js').digests.sort()).toEqual(['sha384-a', 'sha384-variant'])
  })

  test('does not apply a recorded alias digest to a different alias', () => {
    const release = withLoader('1.2.0', 'a')
    release.manifest.unverified = { aliases: { 'nr-loader-rum-1.2.x.min.js': 'sha384-variant' } }
    const plans = planAliases([release])

    expect(find(plans, 'nr-loader-rum-current.min.js').digests).toEqual(['sha384-a'])
    expect(find(plans, 'nr-loader-rum-1.x.x.min.js').digests).toEqual(['sha384-a'])
  })
})

describe('kindForStatus', () => {
  test.each([403, 404, 410])('treats HTTP %i as a missing file', status => {
    expect(kindForStatus(status)).toBe('missing')
  })

  test.each([429, 500, 502, 503, 504])('treats HTTP %i as a failure to check', status => {
    expect(kindForStatus(status)).toBe('unavailable')
  })
})

describe('isUrgent', () => {
  test.each(['mismatch', 'missing'])('is urgent for a %s finding', kind => {
    expect(isUrgent({ kind })).toBe(true)
  })

  test('is not urgent when the check could not complete', () => {
    expect(isUrgent({ kind: 'unavailable' })).toBe(false)
  })
})

describe('summarizeFindings', () => {
  test('counts findings by kind and names the failing releases newest first', () => {
    const summary = summarizeFindings([
      { kind: 'mismatch', version: '1.9.0' },
      { kind: 'mismatch', version: '1.10.0' },
      { kind: 'missing', version: '1.10.0' }
    ])

    expect(summary.count).toBe('3')
    expect(summary.versions).toBe('1.10.0, 1.9.0')
    expect(summary.summary).toBe('2 mismatch, 1 missing, 0 unavailable; releases: 1.10.0, 1.9.0')
  })

  test('names failing aliases separately from releases', () => {
    const summary = summarizeFindings([
      { kind: 'mismatch', alias: 'nr-loader-rum-current.min.js' },
      { kind: 'mismatch', alias: 'nr-loader-rum-current.min.js' }
    ])

    expect(summary.aliases).toBe('nr-loader-rum-current.min.js')
    expect(summary.versions).toBe('')
    expect(summary.summary).toBe('2 mismatch, 0 missing, 0 unavailable; aliases: nr-loader-rum-current.min.js')
  })

  test('limits a long list of releases and says how many were left out', () => {
    const findings = Array.from({ length: 25 }, (_, i) => ({ kind: 'mismatch', version: `1.${i}.0` }))
    const summary = summarizeFindings(findings)

    expect(summary.versions.endsWith('(+5 more)')).toBe(true)
    expect(summary.versions.split(',').length).toBe(20)
  })

  test('returns single-line strings', () => {
    const summary = summarizeFindings([{ kind: 'mismatch', version: '1.0.0\n2.0.0' }])

    expect(Object.values(summary).some(v => v.includes('\n'))).toBe(false)
  })
})

describe('sortReleasesNewestFirst', () => {
  test('orders by version rather than input order, without mutating the input', () => {
    const input = [{ version: '1.230.1' }, { version: '1.231.0' }, { version: '1.99.0' }]
    expect(sortReleasesNewestFirst(input).map(r => r.version)).toEqual(['1.231.0', '1.230.1', '1.99.0'])
    expect(input[0].version).toBe('1.230.1')
  })
})

describe('isWithinGrace', () => {
  const now = Date.parse('2026-01-01T12:00:00Z')

  test('is true shortly after publishing', () => {
    expect(isWithinGrace('2026-01-01T11:30:00Z', now)).toBe(true)
  })

  test('is false once the grace period has passed', () => {
    expect(isWithinGrace(new Date(now - RELEASE_GRACE_MS - 1), now)).toBe(false)
  })

  test('is false when the publish time is unknown or invalid', () => {
    expect(isWithinGrace(undefined, now)).toBe(false)
    expect(isWithinGrace('not a date', now)).toBe(false)
  })
})

describe('describeError', () => {
  test('appends the cause code when there is one', () => {
    const error = new Error('fetch failed', { cause: { code: 'CERT_HAS_EXPIRED' } })
    expect(describeError(error)).toBe('fetch failed (CERT_HAS_EXPIRED)')
  })

  test('returns just the message without a cause', () => {
    expect(describeError(new Error('boom'))).toBe('boom')
  })
})

describe('isAbsentStatus', () => {
  test('treats 404 and the 403 S3 returns for absent keys as absent', () => {
    expect(isAbsentStatus(404)).toBe(true)
    expect(isAbsentStatus(403)).toBe(true)
  })

  test('does not treat other statuses as absent', () => {
    expect(isAbsentStatus(200)).toBe(false)
    expect(isAbsentStatus(500)).toBe(false)
  })
})

describe('isPipelineActive', () => {
  test.each(['queued', 'in_progress', 'waiting', 'pending'])('is true while the run is %s', status => {
    expect(isPipelineActive({ status })).toBe(true)
  })

  test('is false once the run has completed, whatever its conclusion', () => {
    expect(isPipelineActive({ status: 'completed', conclusion: 'failure' })).toBe(false)
  })

  test('is false when there is no run', () => {
    expect(isPipelineActive(undefined)).toBe(false)
  })
})

describe('aliasMayPointAt', () => {
  test('lets -current point at any release', () => {
    expect(aliasMayPointAt('current', '1.237.1')).toBe(true)
    expect(aliasMayPointAt('current', '2.0.0')).toBe(true)
  })

  test('lets 1.x.x point at any 1.x release only', () => {
    expect(aliasMayPointAt('1.x.x', '1.237.1')).toBe(true)
    expect(aliasMayPointAt('1.x.x', '2.0.0')).toBe(false)
  })

  test('lets a minor-line alias point only at releases of that line', () => {
    expect(aliasMayPointAt('1.237.x', '1.237.1')).toBe(true)
    expect(aliasMayPointAt('1.237.x', '1.312.0')).toBe(false)
    expect(aliasMayPointAt('1.23.x', '1.237.1')).toBe(false)
  })

  test('never matches a version that is not major.minor.patch', () => {
    expect(aliasMayPointAt('current', '1216')).toBe(false)
  })
})

describe('planAliases alias group name', () => {
  test('records the group each alias belongs to', () => {
    const release = { version: '1.2.0', manifest: { files: { 'nr-loader-rum-1.2.0.min.js': { sha384: 'sha384-a' } } } }
    const names = planAliases([release]).map(p => p.name).sort()

    expect(names).toEqual(['1.2.x', '1.x.x', 'current'])
  })
})

describe('manifestKeyFor', () => {
  test('maps a -current loader to the versioned loader it is a copy of', () => {
    expect(manifestKeyFor('nr-loader-spa-current.min.js', '1.325.0')).toBe('nr-loader-spa-1.325.0.min.js')
    expect(manifestKeyFor('nr-loader-rum-polyfills-current.js', '1.325.0')).toBe('nr-loader-rum-polyfills-1.325.0.js')
  })

  test('leaves other assets alone', () => {
    expect(manifestKeyFor('nr-loader-spa-1.325.0.min.js', '1.325.0')).toBe('nr-loader-spa-1.325.0.min.js')
    expect(manifestKeyFor('nr-loader-spa-1.x.x.min.js', '1.325.0')).toBe('nr-loader-spa-1.x.x.min.js')
  })

  test('uses the asset as is when there is no alias version', () => {
    expect(manifestKeyFor('nr-loader-spa-current.min.js')).toBe('nr-loader-spa-current.min.js')
  })
})
