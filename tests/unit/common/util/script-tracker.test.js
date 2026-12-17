/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @jest-environment node
 */

// Store the PerformanceObserver callback for test manipulation
let performanceObserverCallback
// Module under test, dynamically imported to allow mock setup
let scriptTrackerModule
// Allows tests to control Error.stack content
let mockStack = null
// Control what getNavigationEntry returns
let mockNavigationEntry = null

// Helper to construct error with custom stack
const OriginalError = global.Error
class MockError extends OriginalError {
  constructor (...args) {
    super(...args)
    // Override stack if test has set a custom value
    if (mockStack !== null) {
      this.stack = mockStack
    }
  }
}

jest.mock('../../../../src/common/constants/runtime', () => ({
  globalScope: global.window,
  getNavigationEntry: () => mockNavigationEntry
}))

beforeEach(() => {
  // Reset module state to ensure clean test isolation
  jest.resetModules()
  jest.clearAllMocks()
  performanceObserverCallback = null
  mockStack = null
  mockNavigationEntry = null

  // Setup custom Error class to control stack traces
  global.Error = MockError
  MockError.stackTraceLimit = OriginalError.stackTraceLimit

  // Mock browser globals needed by script-tracker
  global.window = {
    performance: {
      now: jest.fn(() => Date.now()),
      getEntriesByType: jest.fn(() => []) // Returns performance entries
    },
    document: {
      querySelectorAll: jest.fn(() => []) // Returns DOM elements
    },

    Error: MockError
  }
  global.window.PerformanceObserver = jest.fn((callback) => {
    // Capture callback so tests can trigger it manually
    performanceObserverCallback = callback
    return {
      observe: jest.fn(),
      disconnect: jest.fn()
    }
  })

  global.window.PerformanceObserver.supportedEntryTypes = ['resource']
  // Expose as global properties for Node environment
  global.performance = global.window.performance
  global.document = global.window.document
  global.PerformanceObserver = global.window.PerformanceObserver
})

afterEach(() => {
  // Restore original globals after each test
  global.Error = OriginalError
  delete global.window
  delete global.performance
  delete global.document
  delete global.PerformanceObserver
})

describe('script-tracker', () => {
  describe('findScriptTimings', () => {
    beforeEach(async () => {
      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')
      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place
    })

    test('returns default timings when no stack available', () => {
      // Setup: Error with no stack trace
      mockStack = undefined

      const result = scriptTrackerModule.findScriptTimings()

      // Verify default values returned when stack parsing fails
      expect(result).toMatchObject({
        fetchStart: 0,
        fetchEnd: 0,
        asset: undefined,
        type: 'unknown',
        totalWeight: 0,
        renderBlocking: undefined
      })
      expect(result.registeredAt).toBeGreaterThan(0)
    })

    test('accumulates totalWeight and maps renderBlocking to true from a "blocking" entry script resource entry', () => {
      const mockResourceEntry = {
        name: 'https://cdn.example.com/mfe-app.js',
        initiatorType: 'script',
        startTime: 100.5,
        responseEnd: 250.8,
        transferSize: 4321,
        renderBlockingStatus: 'blocking'
      }

      mockNavigationEntry = { name: 'https://example.com/' }
      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at Object.register (${scriptTrackerModule.thisFile}:5:10)
    at main (https://cdn.example.com/mfe-app.js:15:20)`

      if (performanceObserverCallback) {
        performanceObserverCallback({ getEntries: () => [mockResourceEntry] })
      }

      const result = scriptTrackerModule.findScriptTimings()

      expect(result.totalWeight).toBe(4321)
      expect(result.renderBlocking).toBe(true)
    })

    test('maps renderBlocking to false from a "non-blocking" entry script resource entry', () => {
      const mockResourceEntry = {
        name: 'https://cdn.example.com/mfe-app.js',
        initiatorType: 'script',
        startTime: 100,
        responseEnd: 200,
        transferSize: 100,
        renderBlockingStatus: 'non-blocking'
      }

      mockNavigationEntry = { name: 'https://example.com/' }
      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at Object.register (${scriptTrackerModule.thisFile}:5:10)
    at main (https://cdn.example.com/mfe-app.js:15:20)`

      if (performanceObserverCallback) {
        performanceObserverCallback({ getEntries: () => [mockResourceEntry] })
      }

      const result = scriptTrackerModule.findScriptTimings()

      expect(result.renderBlocking).toBe(false)
    })

    test('totalWeight defaults to 0 bytes and renderBlocking stays undefined for entries without transferSize/renderBlockingStatus (Timing-Allow-Origin restriction / unsupported browser)', () => {
      const mockResourceEntry = {
        name: 'https://cdn.example.com/mfe-app.js',
        initiatorType: 'script',
        startTime: 100,
        responseEnd: 200,
        transferSize: 0
        // renderBlockingStatus intentionally omitted -- unsupported/not observable for this entry
      }

      mockNavigationEntry = { name: 'https://example.com/' }
      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at Object.register (${scriptTrackerModule.thisFile}:5:10)
    at main (https://cdn.example.com/mfe-app.js:15:20)`

      if (performanceObserverCallback) {
        performanceObserverCallback({ getEntries: () => [mockResourceEntry] })
      }

      const result = scriptTrackerModule.findScriptTimings()

      expect(result.totalWeight).toBe(0)
      expect(result.renderBlocking).toBeUndefined()
    })

    test('identifies inline script when URL matches navigation', () => {
      // Setup: Mock navigation entry with page URL
      mockNavigationEntry = { name: 'https://example.com/page.html' }

      global.performance.getEntriesByType = jest.fn((type) => {
        if (type === 'navigation') {
          return [mockNavigationEntry]
        }
        if (type === 'resource') {
          return []
        }
        return []
      })

      // Stack trace contains same URL as navigation entry (inline script)
      mockStack = `Error
    at findScriptTimings (https://example.com/page.html:10:15)
    at callFunction (https://example.com/page.html:20:5)`

      const result = scriptTrackerModule.findScriptTimings()

      // Verify script detected as inline (same origin as page)
      expect(result.type).toBe('inline')
      expect(result.asset).toBe('https://example.com/page.html')
      expect(result.fetchStart).toBe(0)
      expect(result.fetchEnd).toBe(0)
    })

    test('finds script timing from buffered PerformanceObserver callback', () => {
      // Setup: Mock resource entry for external script
      const mockResourceEntry = {
        name: 'https://cdn.example.com/mfe-app.js',
        initiatorType: 'script',
        startTime: 100.5,
        responseEnd: 250.8
      }

      mockNavigationEntry = { name: 'https://example.com/' }

      // Stack trace references the external script
      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at Object.register (${scriptTrackerModule.thisFile}:5:10)
    at main (https://cdn.example.com/mfe-app.js:15:20)`

      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => [mockResourceEntry]
        })
      }

      const result = scriptTrackerModule.findScriptTimings()

      // Verify timing info extracted from resource entry (floored to integers)
      expect(result.fetchStart).toBe(100)
      expect(result.fetchEnd).toBe(250)
      expect(result.asset).toBe('https://cdn.example.com/mfe-app.js')
      expect(result.type).toBe('script')
    })

    test('finds script timing from PerformanceObserver scripts set', async () => {
      // Reimport to trigger PerformanceObserver setup on module load
      jest.resetModules()
      const mockResourceEntry = {
        name: 'https://cdn.example.com/tracked-app.js',
        initiatorType: 'script',
        startTime: 150.2,
        responseEnd: 300.7
      }

      // Setup: Script not in static buffer, only in observer
      mockNavigationEntry = { name: 'https://example.com/' }

      global.performance.getEntriesByType = jest.fn((type) => {
        return []
      })

      // Stack references script tracked by observer
      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at register (${scriptTrackerModule.thisFile}:10:5)
    at init (https://cdn.example.com/tracked-app.js:25:10)`

      // Import module to activate PerformanceObserver
      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')
      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place

      // Simulate PerformanceObserver detecting the script load
      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => [mockResourceEntry]
        })
      }

      const result = scriptTrackerModule.findScriptTimings()

      // Verify timing found from observer's internal Set
      expect(result.fetchStart).toBe(150)
      expect(result.fetchEnd).toBe(300)
      expect(result.asset).toBe('https://cdn.example.com/tracked-app.js')
      expect(result.type).toBe('script')
    })

    test('handles link resources with .js extension', async () => {
      jest.resetModules()

      // Setup: Link element preloading a .js file
      const mockLinkEntry = {
        name: 'https://cdn.example.com/preload.js',
        initiatorType: 'link',
        startTime: 50.1,
        responseEnd: 120.5
      }

      mockNavigationEntry = { name: 'https://example.com/' }

      global.performance.getEntriesByType = jest.fn((type) => {
        return []
      })

      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at register (${scriptTrackerModule.thisFile}:2:2)
    at setup (https://cdn.example.com/preload.js:10:5)`

      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')

      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place

      // Trigger observer with link entry (.js files from link tags are tracked)
      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => [mockLinkEntry]
        })
      }

      const result = scriptTrackerModule.findScriptTimings()

      // Verify detected as link type (preloaded script)
      expect(result.type).toBe('link')
      expect(result.asset).toBe('https://cdn.example.com/preload.js')
    })

    test('identifies preloaded scripts and sets type to preload', async () => {
      jest.resetModules()

      // Setup: DOM link element with preload rel attribute
      const mockLink = {
        href: 'https://cdn.example.com/preloaded.js',
        rel: 'preload',
        getAttribute: (attr) => attr === 'as' ? 'script' : null
      }

      global.document.querySelectorAll = jest.fn((selector) => {
        if (selector === 'link[rel="preload"][as="script"]') {
          return [mockLink]
        }
        return []
      })

      mockNavigationEntry = { name: 'https://example.com/' }

      global.performance.getEntriesByType = jest.fn((type) => {
        return []
      })

      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at register (${scriptTrackerModule.thisFile}:2:2)
    at init (https://cdn.example.com/preloaded.js:30:5)`

      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')

      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place

      const result = scriptTrackerModule.findScriptTimings()

      // Verify marked as preload type (no timing info initially)
      expect(result.type).toBe('preload')
      expect(result.asset).toBe('https://cdn.example.com/preloaded.js')
      expect(result.fetchStart).toBe(0)
      expect(result.fetchEnd).toBe(0)
    })

    test('handles late PerformanceObserver callback for preloaded scripts', async () => {
      jest.resetModules()
      jest.useFakeTimers()

      // Setup: Preload link detected in DOM
      const mockLink = {
        href: 'https://cdn.example.com/late-preload.js',
        rel: 'preload'
      }

      global.document.querySelectorAll = jest.fn((selector) => {
        if (selector === 'link[rel="preload"][as="script"]') {
          return [mockLink]
        }
        return []
      })

      mockNavigationEntry = { name: 'https://example.com/' }

      global.performance.getEntriesByType = jest.fn((type) => {
        return []
      })

      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at register (${scriptTrackerModule.thisFile}:2:2)
    at main (https://cdn.example.com/late-preload.js:50:10)`

      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')

      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place

      const result = scriptTrackerModule.findScriptTimings()

      // Initially marked as preload (no timing yet)
      expect(result.type).toBe('preload')
      expect(result.asset).toBe('https://cdn.example.com/late-preload.js')

      // Simulate observer callback arriving after initial check
      const lateEntry = {
        name: 'https://cdn.example.com/late-preload.js',
        initiatorType: 'script',
        startTime: 200.5,
        responseEnd: 350.9
      }

      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => [lateEntry]
        })
      }

      // Result object mutated with actual timing data from observer
      expect(result.fetchStart).toBe(200)
      expect(result.fetchEnd).toBe(350)
      expect(result.type).toBe('script')

      jest.useRealTimers()
    })

    test('clears late observer subscribers after 10 seconds', async () => {
      jest.resetModules()
      jest.useFakeTimers()

      const mockLink = {
        href: 'https://cdn.example.com/timeout-test.js',
        rel: 'preload'
      }

      global.document.querySelectorAll = jest.fn((selector) => {
        if (selector === 'link[rel="preload"][as="script"]') {
          return [mockLink]
        }
        return []
      })

      global.performance.getEntriesByType = jest.fn(() => [])

      mockStack = `Error
    at register (https://cdn.example.com/timeout-test.js:1:1)`

      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')

      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place

      // Create a late observer subscription
      scriptTrackerModule.findScriptTimings()

      // Advance past 10-second timeout threshold
      jest.advanceTimersByTime(11000)

      // Trigger observer - should cleanup stale subscribers
      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => [{
            name: 'https://cdn.example.com/other.js',
            initiatorType: 'script',
            startTime: 100,
            responseEnd: 200
          }]
        })
      }

      jest.useRealTimers()
    })

    test('limits scripts Set to 1000 entries', async () => {
      jest.resetModules()

      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')

      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place

      // Generate 300 entries to exceed the limit
      const entries = []
      for (let i = 0; i < 1100; i++) {
        entries.push({
          name: `https://cdn.example.com/script-${i}.js`,
          initiatorType: 'script',
          startTime: i,
          responseEnd: i + 50
        })
      }

      // Feed all entries to observer
      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => entries
        })
      }

      // The Set enforces 1000 limit, oldest entries dropped
      global.performance.getEntriesByType = jest.fn(() => [])

      // Try to find script-0.js (should be evicted)
      mockStack = `Error
    at test (https://cdn.example.com/script-0.js:1:1)`

      const result = scriptTrackerModule.findScriptTimings()

      expect(result.fetchStart).toBe(0)
      expect(result.fetchEnd).toBe(0)
    })

    test('handles URL matching with exact match', () => {
      // Resource entry has absolute URL
      const mockResourceEntry = {
        name: 'https://cdn.example.com/path/app.js',
        initiatorType: 'script',
        startTime: 100,
        responseEnd: 200
      }

      mockNavigationEntry = { name: 'https://example.com/' }

      // Stack contains full URL matching the resource entry exactly
      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at register (${scriptTrackerModule.thisFile}:2:2)
    at func (https://cdn.example.com/path/app.js:5:10)`

      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => [mockResourceEntry]
        })
      }

      const result = scriptTrackerModule.findScriptTimings()

      // Exact URL matching succeeds, timing info retrieved
      expect(result.fetchStart).toBe(100)
      expect(result.type).toBe('script')
    })

    test('handles URL matching with absolute URLs', () => {
      // Resource entry has absolute URL (per spec)
      const mockResourceEntry = {
        name: 'https://cdn.example.com/path/app.js',
        initiatorType: 'script',
        startTime: 100,
        responseEnd: 200
      }

      mockNavigationEntry = { name: 'https://example.com/' }

      // Stack has same absolute URL
      mockStack = `Error
    at func (https://cdn.example.com/path/app.js:5:10)`

      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => [mockResourceEntry]
        })
      }

      const result = scriptTrackerModule.findScriptTimings()

      // Exact URL matching
      expect(result.fetchStart).toBe(100)
      expect(result.type).toBe('script')
    })

    test('handles gecko format stack traces', () => {
      const mockResourceEntry = {
        name: 'https://cdn.example.com/gecko-app.js',
        initiatorType: 'script',
        startTime: 75.3,
        responseEnd: 180.6
      }

      mockNavigationEntry = { name: 'https://example.com/' }

      // Gecko/Firefox format: function@url:line:column (no "at" prefix)
      mockStack = `Error
findScriptTimings@${scriptTrackerModule.thisFile}:1:1
register@${scriptTrackerModule.thisFile}:2:2
init@https://cdn.example.com/gecko-app.js:20:10`

      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => [mockResourceEntry]
        })
      }

      const result = scriptTrackerModule.findScriptTimings()

      // Successfully parses Gecko format and finds timing
      expect(result.fetchStart).toBe(75)
      expect(result.fetchEnd).toBe(180)
      expect(result.asset).toBe('https://cdn.example.com/gecko-app.js')
    })

    test('handles chrome format stack traces', () => {
      const mockResourceEntry = {
        name: 'https://cdn.example.com/chrome-app.js',
        initiatorType: 'script',
        startTime: 90.1,
        responseEnd: 210.4
      }

      mockNavigationEntry = { name: 'https://example.com/' }

      // Chrome/V8 format: "at function (url:line:column)"
      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at Object.register (${scriptTrackerModule.thisFile}:2:2)
    at init (https://cdn.example.com/chrome-app.js:30:5)`

      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => [mockResourceEntry]
        })
      }

      const result = scriptTrackerModule.findScriptTimings()

      // Successfully parses Chrome format and finds timing
      expect(result.fetchStart).toBe(90)
      expect(result.fetchEnd).toBe(210)
      expect(result.asset).toBe('https://cdn.example.com/chrome-app.js')
    })

    test('handles stack with query parameters and hashes', () => {
      // Resource URL includes query parameters
      const mockResourceEntry = {
        name: 'https://cdn.example.com/app.js?v=1.2.3&cache=bust',
        initiatorType: 'script',
        startTime: 50,
        responseEnd: 150
      }

      mockNavigationEntry = { name: 'https://example.com/' }

      // Stack URL includes same query parameters
      mockStack = `Error
    at test (https://cdn.example.com/app.js?v=1.2.3&cache=bust:10:5)`

      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => [mockResourceEntry]
        })
      }

      const result = scriptTrackerModule.findScriptTimings()

      // URL matching handles query strings correctly
      expect(result.fetchStart).toBe(50)
      expect(result.type).toBe('script')
    })

    test('handles errors during stack parsing gracefully', () => {
      // Setup: Invalid stack format to trigger parsing error
      mockStack = 'Invalid stack format'

      const result = scriptTrackerModule.findScriptTimings()

      // Gracefully returns default values on error
      expect(result).toMatchObject({
        fetchStart: 0,
        fetchEnd: 0,
        asset: undefined,
        type: 'unknown'
      })
    })

    test('handles DOM errors when checking preload tags gracefully', () => {
      // Setup: querySelectorAll throws error
      global.document.querySelectorAll = jest.fn(() => {
        throw new Error('DOM error')
      })

      global.performance.getEntriesByType = jest.fn(() => [])

      mockStack = `Error
    at test (https://cdn.example.com/test.js:1:1)`

      // Should not throw, handles DOM errors gracefully
      const result = scriptTrackerModule.findScriptTimings()

      expect(result.fetchStart).toBe(0)
    })

    test('handles missing document gracefully', () => {
      // Setup: document API not available
      global.document = undefined

      global.performance.getEntriesByType = jest.fn(() => [])

      mockStack = `Error
    at test (https://cdn.example.com/test.js:1:1)`

      const result = scriptTrackerModule.findScriptTimings()

      // Handles missing document without throwing
      expect(result.asset).toBeUndefined()
    })

    test('handles stack trace with no extractable URLs', () => {
      global.performance.getEntriesByType = jest.fn(() => [])

      // Stack contains no parsable URLs (anonymous/native functions)
      mockStack = `Error
    at <anonymous>
    at Function.apply (native)`

      const result = scriptTrackerModule.findScriptTimings()

      // Returns default values when no URLs found in stack
      expect(result).toMatchObject({
        fetchStart: 0,
        fetchEnd: 0,
        asset: undefined,
        type: 'unknown'
      })
    })

    test('ignores non-script and non-link resources in PerformanceObserver', async () => {
      jest.resetModules()

      // Setup: Various non-script resource types
      const mockEntries = [
        { name: 'https://example.com/style.css', initiatorType: 'css', startTime: 10, responseEnd: 50 },
        { name: 'https://example.com/image.png', initiatorType: 'img', startTime: 20, responseEnd: 80 },
        { name: 'https://example.com/data.json', initiatorType: 'fetch', startTime: 30, responseEnd: 90 }
      ]

      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')

      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place

      // Feed non-script resources to observer
      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => mockEntries
        })
      }

      global.performance.getEntriesByType = jest.fn(() => [])

      mockStack = `Error
    at test (https://example.com/style.css:1:1)`

      const result = scriptTrackerModule.findScriptTimings()

      // Non-script resources ignored, no timing found
      expect(result.fetchStart).toBe(0)
    })

    test('handles link resources without .js extension', async () => {
      jest.resetModules()

      // Setup: Link resource without .js extension (CSS file)
      const mockLinkEntry = {
        name: 'https://cdn.example.com/styles.css',
        initiatorType: 'link',
        startTime: 50,
        responseEnd: 100
      }

      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')

      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place

      if (performanceObserverCallback) {
        performanceObserverCallback({
          getEntries: () => [mockLinkEntry]
        })
      }

      global.performance.getEntriesByType = jest.fn(() => [])

      mockStack = `Error
    at test (https://cdn.example.com/styles.css:1:1)`

      const result = scriptTrackerModule.findScriptTimings()

      // Non-.js link resources ignored
      expect(result.fetchStart).toBe(0)
    })

    test('handles Error.stackTraceLimit modification', () => {
      // Setup: Custom stackTraceLimit
      const originalLimit = Error.stackTraceLimit
      Error.stackTraceLimit = 10

      global.performance.getEntriesByType = jest.fn(() => [])

      mockStack = `Error
    at test (https://cdn.example.com/deep.js:1:1)`

      scriptTrackerModule.findScriptTimings()

      // Verify stackTraceLimit properly restored after use
      expect(Error.stackTraceLimit).toBe(10)

      Error.stackTraceLimit = originalLimit
    })

    test('handles Error.stackTraceLimit error gracefully', () => {
      // Setup: Make stackTraceLimit throw on access
      const originalDescriptor = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')

      Object.defineProperty(Error, 'stackTraceLimit', {
        get: () => { throw new Error('Access denied') },
        set: () => { throw new Error('Access denied') },
        configurable: true
      })

      global.performance.getEntriesByType = jest.fn(() => [])

      mockStack = `Error
    at test (https://cdn.example.com/test.js:1:1)`

      // Should handle stackTraceLimit errors without throwing
      const result = scriptTrackerModule.findScriptTimings()

      expect(result).toBeDefined()

      // Cleanup: restore original property
      if (originalDescriptor) {
        Object.defineProperty(Error, 'stackTraceLimit', originalDescriptor)
      }
    })

    test('selects MFE script from generator pattern stack trace (not root runtime)', () => {
      // Setup: Simulate generator/runner pattern like NR1's one-vbp
      // Stack shows: agent (top) → MFE chunk (middle) → generator runtime (bottom)
      const mfeChunkEntry = {
        name: 'https://staging-one.nr-assets.net/nerdpacks/browser-entity-preview~b21d8a93.js',
        initiatorType: 'script',
        startTime: 150.5,
        responseEnd: 280.3
      }

      const runtimeEntry = {
        name: 'https://staging-one.nr-assets.net/platform/one-vbp-543fd763.js',
        initiatorType: 'script',
        startTime: 50.2,
        responseEnd: 100.8
      }

      global.performance.getEntriesByType = jest.fn((type) => {
        if (type === 'navigation') {
          return [{ initiatorType: 'navigation', name: 'https://one.newrelic.com/launcher' }]
        }
        if (type === 'resource') {
          return [mfeChunkEntry, runtimeEntry]
        }
        return []
      })

      // Generator pattern stack trace (matching production pattern from PR description):
      // - Agent at top (internal)
      // - MFE chunk in middle (the actual nerdpack code calling register)
      // - Generator runtime at bottom (one-vbp driving execution)
      mockStack = `Error
    at Object.register (${scriptTrackerModule.thisFile}:18:84024)
    at register (${scriptTrackerModule.thisFile}:18:84952)
    at mfe5-module (https://staging-one.nr-assets.net/nerdpacks/browser-entity-preview~b21d8a93.js:1:3275)
    at Generator.<anonymous> (https://staging-one.nr-assets.net/platform/one-vbp-543fd763.js:1:32670)
    at Generator.next (https://staging-one.nr-assets.net/platform/one-vbp-543fd763.js:1:33653)`

      // findScriptTimings correlates via the buffered PerformanceObserver callback, not a
      // direct getEntriesByType('resource') call -- fire it to populate the correlation map.
      if (performanceObserverCallback) {
        performanceObserverCallback({ getEntries: () => [mfeChunkEntry, runtimeEntry] })
      }

      const result = scriptTrackerModule.findScriptTimings()

      // Should select MFE chunk (middle), not generator runtime (bottom)
      // This is the file closest to the agent after filtering
      expect(result.asset).toBe('https://staging-one.nr-assets.net/nerdpacks/browser-entity-preview~b21d8a93.js')
      expect(result.fetchStart).toBe(150)
      expect(result.fetchEnd).toBe(280)
      expect(result.type).toBe('script')
    })
  })

  describe('applyManifestTimings', () => {
    beforeEach(async () => {
      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')
      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place
    })

    test('is a no-op when target has no manifest', () => {
      const timings = { fetchStart: 10, fetchEnd: 20, asset: 'https://example.com/root.js', type: 'script' }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: undefined, timingMethod: 'all' })
      expect(timings).toEqual({ fetchStart: 10, fetchEnd: 20, asset: 'https://example.com/root.js', type: 'script' })
    })

    test('findScriptTimings output is unaffected by the presence of a manifest when timingMethod is undefined', () => {
      // Regression guard: findScriptTimings itself never references target.manifest at all -- it's
      // applyManifestTimings (called separately, from register.js) that reads the manifest, and even there,
      // timing widening specifically stays gated to timingMethod 'scripts'/'all' (totalWeight/renderBlocking
      // accumulate regardless -- see the dedicated tests below).
      const mockResourceEntry = {
        name: 'https://cdn.example.com/root.js',
        initiatorType: 'script',
        startTime: 100,
        responseEnd: 200
      }
      mockNavigationEntry = { name: 'https://example.com/' }
      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at register (${scriptTrackerModule.thisFile}:2:2)
    at init (https://cdn.example.com/root.js:5:10)`

      if (performanceObserverCallback) {
        performanceObserverCallback({ getEntries: () => [mockResourceEntry] })
      }

      const withoutManifest = scriptTrackerModule.findScriptTimings({ id: 'a' })
      const withManifest = scriptTrackerModule.findScriptTimings({ id: 'b', manifest: { assets: [], scripts: [] } })

      expect(withoutManifest.fetchStart).toBe(withManifest.fetchStart)
      expect(withoutManifest.fetchEnd).toBe(withManifest.fetchEnd)
      expect(withoutManifest.asset).toBe(withManifest.asset)
      expect(withoutManifest.type).toBe(withManifest.type)
    })

    test('accumulates totalWeight from manifest assets even when timingMethod is left undefined (weight is not gated like timing widening)', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'secondary.js' }, { matcher: 'banner.png' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/secondary.js', initiatorType: 'script', startTime: 10, responseEnd: 60, transferSize: 500 },
        { name: 'https://cdn.example.com/banner.png', initiatorType: 'img', startTime: 5, responseEnd: 40, transferSize: 300, renderBlockingStatus: 'non-blocking' }
      ])

      // No timingMethod at all -- the 'entry' default.
      const timings = { fetchStart: 0, fetchEnd: 0, asset: 'https://cdn.example.com/caller.js', type: 'script', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest })

      // Weight/render-blocking accumulate from both manifest assets regardless...
      expect(timings.totalWeight).toBe(800)
      expect(timings.renderBlocking).toBe(false)
      // ...but timing widening and the asset/type anchor stay untouched -- identical to pre-manifest behavior.
      expect(timings.fetchStart).toBe(0)
      expect(timings.fetchEnd).toBe(0)
      expect(timings.asset).toBe('https://cdn.example.com/caller.js')
      expect(timings.type).toBe('script')
    })

    test('accumulates totalWeight from a late-resolving manifest asset even when timingMethod is left undefined', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'secondary.js' }] })

      global.performance.getEntriesByType = jest.fn(() => [])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest })

      expect(timings.totalWeight).toBe(0)

      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/secondary.js', initiatorType: 'script', startTime: 10, responseEnd: 60, transferSize: 500 }]
      })

      expect(timings.totalWeight).toBe(500)
      // Still no timing widening without an opt-in timingMethod.
      expect(timings.fetchStart).toBe(0)
      expect(timings.asset).toBeUndefined()
    })

    test('under timingMethod "scripts", a non-script manifest asset contributes weight but does not widen the fetch window', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'app.js' }, { matcher: 'styles.css' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/app.js', initiatorType: 'script', startTime: 100, responseEnd: 150, transferSize: 200 },
        { name: 'https://cdn.example.com/styles.css', initiatorType: 'link', startTime: 5, responseEnd: 40, transferSize: 50 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      // styles.css's much earlier/wider window (5-40) must not leak into fetchStart/fetchEnd under "scripts" mode...
      expect(timings.fetchStart).toBe(100)
      expect(timings.fetchEnd).toBe(150)
      // ...but its bytes still count toward totalWeight, alongside the script's.
      expect(timings.totalWeight).toBe(250)
    })

    test('widens fetchStart/fetchEnd across multiple buffered manifest assets without shrinking the existing window', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'early.js' }, { matcher: 'late.js' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/early.js', initiatorType: 'script', startTime: 10, responseEnd: 60 },
        { name: 'https://cdn.example.com/late.js', initiatorType: 'script', startTime: 200, responseEnd: 400 }
      ])

      const timings = { fetchStart: 50, fetchEnd: 100, asset: 'https://cdn.example.com/root.js', type: 'script' }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.fetchStart).toBe(10)
      expect(timings.fetchEnd).toBe(400)
    })

    test('anchors asset/type on whichever manifest script asset resolves first, regardless of declaration order', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      // 'secondary.js' is declared first, but 'root-entry.js' resolves first in the performance buffer below --
      // auto-anchoring must follow resolution order, not manifest declaration order.
      const parsedManifest = manifestModule.parseManifest({
        assets: [{ matcher: 'secondary.js' }, { matcher: 'root-entry.js' }]
      })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/root-entry.js', initiatorType: 'script', startTime: 5, responseEnd: 40 },
        { name: 'https://cdn.example.com/secondary.js', initiatorType: 'script', startTime: 45, responseEnd: 90 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: 'https://cdn.example.com/caller.js', type: 'script' }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.asset).toBe('https://cdn.example.com/root-entry.js')
      expect(timings.fetchStart).toBe(5)
      expect(timings.fetchEnd).toBe(90)
    })

    test('does not re-anchor asset/type once a manifest script asset has already resolved, even across late entries', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'first.js' }, { matcher: 'second.js' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/first.js', initiatorType: 'script', startTime: 5, responseEnd: 40 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: 'https://cdn.example.com/caller.js', type: 'script' }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.asset).toBe('https://cdn.example.com/first.js')

      // second.js resolves later, via the shared late-entries subscriber -- must not steal the anchor from first.js.
      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/second.js', initiatorType: 'script', startTime: 50, responseEnd: 90 }]
      })

      expect(timings.asset).toBe('https://cdn.example.com/first.js')
      expect(timings.type).toBe('script')
    })

    test('never anchors asset/type from non-script manifest assets, even in "all" mode', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'styles.css' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/styles.css', initiatorType: 'link', startTime: 5, responseEnd: 40 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: 'https://cdn.example.com/caller.js', type: 'script' }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'all' })

      // fetch window still widens from the css asset, but asset/type stay anchored on the caller script.
      expect(timings.fetchStart).toBe(5)
      expect(timings.fetchEnd).toBe(40)
      expect(timings.asset).toBe('https://cdn.example.com/caller.js')
      expect(timings.type).toBe('script')
    })

    test('subscribes to late resource entries for manifest assets not yet in the performance buffer, and keeps the subscriber alive across every late entry', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'a.js' }, { matcher: 'b.js' }] })

      global.performance.getEntriesByType = jest.fn(() => [])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown' }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      // Nothing resolved yet
      expect(timings.fetchStart).toBe(0)
      expect(timings.fetchEnd).toBe(0)

      // First late entry resolves only one of the two assets -- subscriber must not clear
      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/a.js', initiatorType: 'script', startTime: 10, responseEnd: 20 }]
      })
      expect(timings.fetchStart).toBe(10)
      expect(timings.fetchEnd).toBe(20)

      // Second late entry resolves the remaining asset
      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/b.js', initiatorType: 'script', startTime: 30, responseEnd: 50 }]
      })
      expect(timings.fetchStart).toBe(10)
      expect(timings.fetchEnd).toBe(50)
    })

    test('a RegExp matcher credits every buffered resource it matches, not just the first', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: /catalog-chunk-[a-f0-9]+\.js/, type: 'script' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/catalog-chunk-a1.js', initiatorType: 'script', startTime: 10, responseEnd: 60, transferSize: 100, renderBlockingStatus: 'non-blocking' },
        { name: 'https://cdn.example.com/catalog-chunk-b2.js', initiatorType: 'script', startTime: 5, responseEnd: 90, transferSize: 200 },
        { name: 'https://cdn.example.com/catalog-chunk-c3.js', initiatorType: 'script', startTime: 30, responseEnd: 120, transferSize: 300, renderBlockingStatus: 'blocking' },
        { name: 'https://cdn.example.com/unrelated.js', initiatorType: 'script', startTime: 1, responseEnd: 500, transferSize: 999 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.totalWeight).toBe(600)
      expect(timings.renderBlocking).toBe(true)
      expect(timings.fetchStart).toBe(5)
      expect(timings.fetchEnd).toBe(120)
      // asset/type still anchor to the first resolved script only
      expect(timings.asset).toBe('https://cdn.example.com/catalog-chunk-a1.js')
    })

    test('a RegExp matcher credits every late-arriving resource it matches', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: /catalog-chunk-[a-f0-9]+\.js/, type: 'script' }] })

      global.performance.getEntriesByType = jest.fn(() => [])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/catalog-chunk-a1.js', initiatorType: 'script', startTime: 10, responseEnd: 20, transferSize: 100 }]
      })
      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/catalog-chunk-b2.js', initiatorType: 'script', startTime: 30, responseEnd: 80, transferSize: 250 }]
      })

      expect(timings.totalWeight).toBe(350)
      expect(timings.fetchStart).toBe(10)
      expect(timings.fetchEnd).toBe(80)
    })

    test('a resource matching several manifest assets is weighed once', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'app.js' }, { matcher: /app\.js/ }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/app.js', initiatorType: 'script', startTime: 10, responseEnd: 20, transferSize: 100 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0 }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.totalWeight).toBe(100)
    })

    test('an entry matching both a non-script and a script asset is treated as a script under "scripts" mode', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: /app/, type: 'asset' }, { matcher: 'app.js' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/app.js', initiatorType: 'script', startTime: 10, responseEnd: 20, transferSize: 100 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0 }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.fetchStart).toBe(10)
      expect(timings.asset).toBe('https://cdn.example.com/app.js')
    })

    test('keeps the first load\'s fetch window when a manifest asset is loaded again', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'dup.js', type: 'script' }] })
      const url = 'https://cdn.example.com/dup.js'

      global.performance.getEntriesByType = jest.fn(() => [
        { name: url, initiatorType: 'script', startTime: 10, responseEnd: 60, transferSize: 500 },
        // a duplicate reference, re-served from the browser cache
        { name: url, initiatorType: 'script', startTime: 900, responseEnd: 903, transferSize: 0 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.fetchStart).toBe(10)
      expect(timings.fetchEnd).toBe(60)
      expect(timings.totalWeight).toBe(500)
    })

    test('keeps the first load\'s fetch window when a duplicate of a manifest asset arrives late', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'dup.js', type: 'script' }] })
      const url = 'https://cdn.example.com/dup.js'

      global.performance.getEntriesByType = jest.fn(() => [
        { name: url, initiatorType: 'script', startTime: 10, responseEnd: 60, transferSize: 500 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      performanceObserverCallback({
        getEntries: () => [{ name: url, initiatorType: 'script', startTime: 900, responseEnd: 903, transferSize: 0 }]
      })

      expect(timings.fetchStart).toBe(10)
      expect(timings.fetchEnd).toBe(60)
    })

    test('resolves a late-loading non-script manifest asset (e.g. an image) via the shared observer', async () => {
      // Regression test: the shared observer used to filter every entry through validEntryCriteria (script-like
      // only) before ever checking it against a pending late-resolution subscriber, so a non-script manifest
      // asset that hadn't loaded yet at register() time could never resolve. Images/fonts/stylesheets lazy-loaded
      // after register() must now resolve just like scripts do.
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'banner.png' }] })

      global.performance.getEntriesByType = jest.fn(() => [])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'all' })

      // Nothing resolved yet -- the image hasn't loaded
      expect(timings.fetchStart).toBe(0)
      expect(timings.totalWeight).toBe(0)

      // The image loads later. initiatorType 'img' would previously have been filtered out before ever reaching
      // the pending-subscriber check.
      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/banner.png', initiatorType: 'img', startTime: 10, responseEnd: 50, transferSize: 300 }]
      })

      expect(timings.fetchStart).toBe(10)
      expect(timings.fetchEnd).toBe(50)
      expect(timings.totalWeight).toBe(300)
      // Non-script assets never anchor asset/type or widen scriptStart/scriptEnd, even when late-resolved.
      expect(timings.asset).toBeUndefined()
    })

    test('resolves a late-loading non-script manifest asset even when it arrives in the same observer batch as an unrelated script entry', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'icon.svg' }] })

      global.performance.getEntriesByType = jest.fn(() => [])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'all' })

      // The batch includes an unrelated script (which passes validEntryCriteria and drives correlation
      // bookkeeping) alongside the actual matching image entry (which doesn't) -- both must still be checked
      // against the pending subscriber.
      performanceObserverCallback({
        getEntries: () => [
          { name: 'https://cdn.example.com/unrelated.js', initiatorType: 'script', startTime: 1, responseEnd: 2, transferSize: 10 },
          { name: 'https://cdn.example.com/icon.svg', initiatorType: 'img', startTime: 20, responseEnd: 45, transferSize: 75 }
        ]
      })

      expect(timings.fetchStart).toBe(20)
      expect(timings.fetchEnd).toBe(45)
      expect(timings.totalWeight).toBe(75)
    })

    test('does not resolve a pending non-script manifest asset from an unrelated entry', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'banner.png' }] })

      global.performance.getEntriesByType = jest.fn(() => [])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'all' })

      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/other-image.png', initiatorType: 'img', startTime: 10, responseEnd: 50, transferSize: 300 }]
      })

      expect(timings.fetchStart).toBe(0)
      expect(timings.totalWeight).toBe(0)
    })

    test('leaves timings at their pre-call baseline, and never throws, when a manifest asset never appears on the page at all', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'never-loaded-asset.js' }] })

      global.performance.getEntriesByType = jest.fn(() => [])

      const timings = { fetchStart: 0, fetchEnd: 0, scriptStart: 0, scriptEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      const baseline = { ...timings }

      expect(() => scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'all' })).not.toThrow()

      // No synchronous match, and the asset is never resolved by any late PerformanceObserver entry either --
      // every field must remain exactly at its pre-call baseline.
      expect(timings).toEqual(baseline)
    })

    test('widens scriptStart/scriptEnd across multiple manifest script assets using their DOM correlations', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const correlationModule = await import('../../../../src/common/v2/script-correlation')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'early.js' }, { matcher: 'late.js' }] })

      const earlyCorrelation = new correlationModule.ScriptCorrelation('https://cdn.example.com/early.js')
      earlyCorrelation.dom.start = 15
      earlyCorrelation.dom.end = 70
      const lateCorrelation = new correlationModule.ScriptCorrelation('https://cdn.example.com/late.js')
      lateCorrelation.dom.start = 210
      lateCorrelation.dom.end = 450
      scriptTrackerModule.scriptCorrelations.set('https://cdn.example.com/early.js', earlyCorrelation)
      scriptTrackerModule.scriptCorrelations.set('https://cdn.example.com/late.js', lateCorrelation)

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/early.js', initiatorType: 'script', startTime: 10, responseEnd: 60 },
        { name: 'https://cdn.example.com/late.js', initiatorType: 'script', startTime: 200, responseEnd: 400 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, scriptStart: 0, scriptEnd: 0, asset: undefined, type: 'unknown' }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.scriptStart).toBe(15)
      expect(timings.scriptEnd).toBe(450)
    })

    test('does not widen scriptStart/scriptEnd using non-script manifest assets, even in all mode', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const correlationModule = await import('../../../../src/common/v2/script-correlation')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'script.js' }, { matcher: 'styles.css' }] })

      const scriptCorrelation = new correlationModule.ScriptCorrelation('https://cdn.example.com/script.js')
      scriptCorrelation.dom.start = 20
      scriptCorrelation.dom.end = 80
      const cssCorrelation = new correlationModule.ScriptCorrelation('https://cdn.example.com/styles.css')
      cssCorrelation.dom.start = 1
      cssCorrelation.dom.end = 999
      scriptTrackerModule.scriptCorrelations.set('https://cdn.example.com/script.js', scriptCorrelation)
      scriptTrackerModule.scriptCorrelations.set('https://cdn.example.com/styles.css', cssCorrelation)

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/script.js', initiatorType: 'script', startTime: 10, responseEnd: 60 },
        { name: 'https://cdn.example.com/styles.css', initiatorType: 'link', startTime: 5, responseEnd: 50 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, scriptStart: 0, scriptEnd: 0, asset: undefined, type: 'unknown' }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'all' })

      // styles.css's wildly wider dom.start/dom.end (1/999) must not leak into scriptStart/scriptEnd
      expect(timings.scriptStart).toBe(20)
      expect(timings.scriptEnd).toBe(80)
    })

    test('widens scriptStart/scriptEnd from late-resolving manifest script entries', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const correlationModule = await import('../../../../src/common/v2/script-correlation')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'a.js' }, { matcher: 'b.js' }] })

      global.performance.getEntriesByType = jest.fn(() => [])

      const timings = { fetchStart: 0, fetchEnd: 0, scriptStart: 0, scriptEnd: 0, asset: undefined, type: 'unknown' }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.scriptStart).toBe(0)
      expect(timings.scriptEnd).toBe(0)

      const aCorrelation = new correlationModule.ScriptCorrelation('https://cdn.example.com/a.js')
      aCorrelation.dom.start = 30
      aCorrelation.dom.end = 90
      scriptTrackerModule.scriptCorrelations.set('https://cdn.example.com/a.js', aCorrelation)
      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/a.js', initiatorType: 'script', startTime: 10, responseEnd: 20 }]
      })
      expect(timings.scriptStart).toBe(30)
      expect(timings.scriptEnd).toBe(90)

      // dom.start (55) is set above the resource entry's responseEnd (50) -- the ScriptCorrelation.script getter
      // takes max(dom.start, performance.end), since a script can't begin executing before its fetch completes -- so
      // this widens scriptEnd only, leaving scriptStart at its existing (lower) value of 30.
      const bCorrelation = new correlationModule.ScriptCorrelation('https://cdn.example.com/b.js')
      bCorrelation.dom.start = 55
      bCorrelation.dom.end = 500
      scriptTrackerModule.scriptCorrelations.set('https://cdn.example.com/b.js', bCorrelation)
      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/b.js', initiatorType: 'script', startTime: 30, responseEnd: 50 }]
      })
      expect(timings.scriptStart).toBe(30)
      expect(timings.scriptEnd).toBe(500)
    })

    test('scriptEnd replaces the entry script\'s window with the manifest\'s, and stays live as the manifest asset completes later', async () => {
      /* timings.scriptStart/scriptEnd (as produced by findScriptTimings) are timingFactory get/set properties backed
         by a live lookup. The manifest-widening tests above hand-build a plain `timings` object, which never
         exercises that getter machinery -- this goes through the real findScriptTimings(). The manifest is the sole
         source of truth, so the entry script's own (later, larger) completion must not stretch the window. */
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const correlationModule = await import('../../../../src/common/v2/script-correlation')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'sibling.js' }] })

      const entryResourceEntry = { name: 'https://cdn.example.com/entry.js', initiatorType: 'script', startTime: 50, responseEnd: 50 }
      performanceObserverCallback({ getEntries: () => [entryResourceEntry] })

      mockNavigationEntry = { name: 'https://example.com/' }
      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at Object.register (${scriptTrackerModule.thisFile}:5:10)
    at main (https://cdn.example.com/entry.js:15:20)`

      const timings = scriptTrackerModule.findScriptTimings({ id: 'mfe-1' })
      expect(timings.scriptEnd).toBe(50) // own correlation only -- dom.end hasn't resolved yet

      const siblingCorrelation = new correlationModule.ScriptCorrelation('https://cdn.example.com/sibling.js')
      siblingCorrelation.dom.start = 60
      siblingCorrelation.dom.end = 120
      scriptTrackerModule.scriptCorrelations.set('https://cdn.example.com/sibling.js', siblingCorrelation)
      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/sibling.js', initiatorType: 'script', startTime: 55, responseEnd: 100 }
      ])

      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })
      expect(timings.scriptEnd).toBe(120)

      // The entry script's own DOM load event fires afterward with a larger value -- it must not widen the window.
      const entryCorrelation = scriptTrackerModule.findCorrelation('https://cdn.example.com/entry.js')
      entryCorrelation.dom.end = 300
      expect(timings.scriptEnd).toBe(120)
    })

    test('widens scriptStart/scriptEnd from a manifest asset even when the registering script itself is inline', async () => {
      // Regression test: findScriptTimings returns early for an inline registering script (no distinct file URL
      // to attribute to), *before* scriptStart/scriptEnd are ever converted into timingFactory getters -- they stay
      // plain `0` values on `timings`. A manifest asset's widening must still land on those plain values directly
      // (as it always did pre-fix) rather than being silently lost because the live-getter/accumulator machinery
      // (which only gets wired up for a real, stack-attributable script) was never set up for this timings object.
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const correlationModule = await import('../../../../src/common/v2/script-correlation')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'secondary.js' }] })

      mockNavigationEntry = { name: 'https://example.com/page.html' }
      global.performance.getEntriesByType = jest.fn((type) => (type === 'navigation' ? [mockNavigationEntry] : []))
      mockStack = `Error
    at findScriptTimings (https://example.com/page.html:10:15)
    at callFunction (https://example.com/page.html:20:5)`

      const timings = scriptTrackerModule.findScriptTimings({ id: 'inline-mfe' })
      expect(timings.type).toBe('inline')
      expect(timings.scriptStart).toBe(0)
      expect(timings.scriptEnd).toBe(0)

      const secondaryCorrelation = new correlationModule.ScriptCorrelation('https://cdn.example.com/secondary.js')
      secondaryCorrelation.dom.start = 40
      secondaryCorrelation.dom.end = 90
      scriptTrackerModule.scriptCorrelations.set('https://cdn.example.com/secondary.js', secondaryCorrelation)
      global.performance.getEntriesByType = jest.fn((type) => (type === 'resource'
        ? [{ name: 'https://cdn.example.com/secondary.js', initiatorType: 'script', startTime: 40, responseEnd: 90 }]
        : []))

      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.scriptStart).toBe(40)
      expect(timings.scriptEnd).toBe(90)
    })

    test('accumulates totalWeight across multiple buffered manifest assets, script and non-script alike', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'app.js' }, { matcher: 'styles.css' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/app.js', initiatorType: 'script', startTime: 10, responseEnd: 60, transferSize: 1000 },
        { name: 'https://cdn.example.com/styles.css', initiatorType: 'link', startTime: 5, responseEnd: 40, transferSize: 250 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'all' })

      // Both the script and the non-script asset contribute bytes, unlike scriptStart/scriptEnd widening which
      // is script-only.
      expect(timings.totalWeight).toBe(1250)
    })

    test('adds to an existing totalWeight from the entry script rather than overwriting it', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'secondary.js' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/secondary.js', initiatorType: 'script', startTime: 10, responseEnd: 60, transferSize: 500 }
      ])

      // Simulates findScriptTimings() having already attributed the entry script's own 300 bytes.
      const timings = { fetchStart: 0, fetchEnd: 0, asset: 'https://cdn.example.com/root.js', type: 'script', totalWeight: 300, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.totalWeight).toBe(800)
    })

    test('accumulates totalWeight from late-resolving manifest assets', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'a.js' }, { matcher: 'b.js' }] })

      global.performance.getEntriesByType = jest.fn(() => [])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.totalWeight).toBe(0)

      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/a.js', initiatorType: 'script', startTime: 10, responseEnd: 20, transferSize: 400 }]
      })
      expect(timings.totalWeight).toBe(400)

      performanceObserverCallback({
        getEntries: () => [{ name: 'https://cdn.example.com/b.js', initiatorType: 'script', startTime: 30, responseEnd: 50, transferSize: 600 }]
      })
      expect(timings.totalWeight).toBe(1000)
    })

    test('does not double-count totalWeight when the manifest lists the same asset as the .register calling script itself', async () => {
      // Regression test: findScriptTimings already attributes the entry script's own transferSize via
      // applyPerformanceEntry/applyResourceWeight. If a manifest also lists that same URL as one of its assets
      // (a self-referential manifest), applyManifestTimings must not add its bytes a second time.
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'entry.js' }] })

      const entryResourceEntry = { name: 'https://cdn.example.com/entry.js', initiatorType: 'script', startTime: 100, responseEnd: 150, transferSize: 4321 }
      performanceObserverCallback({ getEntries: () => [entryResourceEntry] })

      mockNavigationEntry = { name: 'https://example.com/' }
      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at Object.register (${scriptTrackerModule.thisFile}:5:10)
    at main (https://cdn.example.com/entry.js:15:20)`

      const timings = scriptTrackerModule.findScriptTimings({ id: 'mfe-1' })
      expect(timings.totalWeight).toBe(4321) // entry script's own bytes, counted once

      global.performance.getEntriesByType = jest.fn(() => [entryResourceEntry])
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.totalWeight).toBe(4321) // unchanged -- the manifest's "entry.js" asset is the same resource, not a second one
    })

    test('does not double-count totalWeight when a self-referential manifest asset resolves late, after the entry script', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'entry.js' }] })

      const entryResourceEntry = { name: 'https://cdn.example.com/entry.js', initiatorType: 'script', startTime: 100, responseEnd: 150, transferSize: 4321 }
      performanceObserverCallback({ getEntries: () => [entryResourceEntry] })

      mockNavigationEntry = { name: 'https://example.com/' }
      mockStack = `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at Object.register (${scriptTrackerModule.thisFile}:5:10)
    at main (https://cdn.example.com/entry.js:15:20)`

      const timings = scriptTrackerModule.findScriptTimings({ id: 'mfe-1' })
      expect(timings.totalWeight).toBe(4321)

      // Nothing in the performance buffer yet from the manifest's point of view -- it has to resolve late.
      global.performance.getEntriesByType = jest.fn(() => [])
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })
      expect(timings.totalWeight).toBe(4321)

      // The same resource entry the entry script already used arrives again through the shared late-resolution
      // observer -- must still not double-count.
      performanceObserverCallback({ getEntries: () => [entryResourceEntry] })
      expect(timings.totalWeight).toBe(4321)
    })

    test('sets renderBlocking true if any matched manifest asset (including non-script) is "blocking"', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'app.js' }, { matcher: 'styles.css' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/app.js', initiatorType: 'script', startTime: 10, responseEnd: 60, transferSize: 100 },
        { name: 'https://cdn.example.com/styles.css', initiatorType: 'link', startTime: 5, responseEnd: 40, transferSize: 50, renderBlockingStatus: 'blocking' }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'all' })

      expect(timings.renderBlocking).toBe(true)
    })

    test('sets renderBlocking false when matched manifest assets are only ever "non-blocking"', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'app.js' }, { matcher: 'styles.css' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/app.js', initiatorType: 'script', startTime: 10, responseEnd: 60, transferSize: 100, renderBlockingStatus: 'non-blocking' },
        { name: 'https://cdn.example.com/styles.css', initiatorType: 'link', startTime: 5, responseEnd: 40, transferSize: 50, renderBlockingStatus: 'non-blocking' }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'all' })

      expect(timings.renderBlocking).toBe(false)
    })

    test('a "blocking" asset wins over "non-blocking" ones regardless of resolution order', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'first.js' }, { matcher: 'second.js' }] })

      // 'first.js' (non-blocking) resolves before 'second.js' (blocking) in the buffered entries below --
      // renderBlocking must still end up true, and a blocking result must never be downgraded by a later
      // non-blocking asset.
      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/first.js', initiatorType: 'script', startTime: 5, responseEnd: 40, transferSize: 10, renderBlockingStatus: 'non-blocking' },
        { name: 'https://cdn.example.com/second.js', initiatorType: 'script', startTime: 45, responseEnd: 90, transferSize: 10, renderBlockingStatus: 'blocking' }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

      expect(timings.renderBlocking).toBe(true)
    })

    test('leaves renderBlocking undefined when no matched manifest asset reports the attribute at all', async () => {
      const manifestModule = await import('../../../../src/common/v2/manifest')
      const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'app.js' }] })

      global.performance.getEntriesByType = jest.fn(() => [
        { name: 'https://cdn.example.com/app.js', initiatorType: 'script', startTime: 10, responseEnd: 60, transferSize: 100 }
      ])

      const timings = { fetchStart: 0, fetchEnd: 0, asset: undefined, type: 'unknown', totalWeight: 0, renderBlocking: undefined }
      scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'all' })

      expect(timings.renderBlocking).toBeUndefined()
    })

    describe('registrar scenario (caller script is not part of the manifest)', () => {
      /* Resource entries only for 'resource' -- the agent also reads 'navigation' from the same API. */
      const mockResources = (entries) => {
        global.performance.getEntriesByType = jest.fn((type) => (type === 'resource' ? entries : []))
      }
      const registrarStack = () => `Error
    at findScriptTimings (${scriptTrackerModule.thisFile}:1:1)
    at Object.register (${scriptTrackerModule.thisFile}:5:10)
    at main (https://cdn.example.com/one-app.js:15:20)`

      beforeEach(() => {
        mockNavigationEntry = { name: 'https://example.com/' }
        mockStack = registrarStack()
        // The registrar was fetched at the very start of the page; the MFE's files load about a minute later.
        performanceObserverCallback({ getEntries: () => [{ name: 'https://cdn.example.com/one-app.js', initiatorType: 'script', startTime: 396, responseEnd: 500, transferSize: 1000 }] })
        mockResources([
          { name: 'https://cdn.example.com/one-app.js', initiatorType: 'script', startTime: 396, responseEnd: 500, transferSize: 1000 },
          { name: 'https://cdn.example.com/dashboards.js', initiatorType: 'script', startTime: 60357, responseEnd: 60400, transferSize: 200 },
          { name: 'https://cdn.example.com/dashboards.css', initiatorType: 'link', startTime: 60380, responseEnd: 60448, transferSize: 50 }
        ])
      })

      test.each(['scripts', 'all'])('fetch window comes only from the manifest assets when timingMethod is "%s"', async (timingMethod) => {
        const manifestModule = await import('../../../../src/common/v2/manifest')
        const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'dashboards.js' }, { matcher: 'dashboards.css' }] })

        const timings = scriptTrackerModule.findScriptTimings({ id: 'dashboards' })
        expect(timings.fetchStart).toBe(396) // baseline before the manifest is applied
        scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod })

        expect(timings.fetchStart).toBe(60357)
        expect(timings.fetchEnd).toBe(timingMethod === 'all' ? 60448 : 60400)
      })

      test('script window comes only from the manifest script assets', async () => {
        const manifestModule = await import('../../../../src/common/v2/manifest')
        const correlationModule = await import('../../../../src/common/v2/script-correlation')
        const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'dashboards.js' }] })

        const registrarCorrelation = scriptTrackerModule.findCorrelation('https://cdn.example.com/one-app.js')
        registrarCorrelation.dom.start = 400
        registrarCorrelation.dom.end = 450
        const mfeCorrelation = new correlationModule.ScriptCorrelation('https://cdn.example.com/dashboards.js')
        mfeCorrelation.dom.start = 60401
        mfeCorrelation.dom.end = 60440
        scriptTrackerModule.scriptCorrelations.set('https://cdn.example.com/dashboards.js', mfeCorrelation)

        const timings = scriptTrackerModule.findScriptTimings({ id: 'dashboards' })
        scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

        expect(timings.scriptStart).toBe(60401)
        expect(timings.scriptEnd).toBe(60440)
      })

      test('a late-arriving entry for the registrar does not pull the fetch window back', async () => {
        const manifestModule = await import('../../../../src/common/v2/manifest')
        const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'dashboards.js' }] })
        // register() runs before the registrar's own resource entry is available
        mockResources([
          { name: 'https://cdn.example.com/dashboards.js', initiatorType: 'script', startTime: 60357, responseEnd: 60400, transferSize: 200 }
        ])
        scriptTrackerModule.scriptCorrelations.delete('https://cdn.example.com/one-app.js')

        const timings = scriptTrackerModule.findScriptTimings({ id: 'dashboards' })
        scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })
        performanceObserverCallback({ getEntries: () => [{ name: 'https://cdn.example.com/one-app.js', initiatorType: 'script', startTime: 396, responseEnd: 500, transferSize: 1000 }] })

        expect(timings.fetchStart).toBe(60357)
        expect(timings.fetchEnd).toBe(60400)
      })

      test('falls back to the caller script when no manifest asset matches any resource', async () => {
        const manifestModule = await import('../../../../src/common/v2/manifest')
        const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'never-loaded.js' }] })

        const timings = scriptTrackerModule.findScriptTimings({ id: 'dashboards' })
        scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'all' })

        expect(timings.fetchStart).toBe(396)
        expect(timings.fetchEnd).toBe(500)
      })

      test('the caller script still contributes when the manifest lists it', async () => {
        const manifestModule = await import('../../../../src/common/v2/manifest')
        const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'one-app.js' }, { matcher: 'dashboards.js' }] })

        const timings = scriptTrackerModule.findScriptTimings({ id: 'dashboards' })
        scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

        expect(timings.fetchStart).toBe(396)
        expect(timings.fetchEnd).toBe(60400)
      })

      test('still weighs the caller script once, alongside the manifest assets', async () => {
        const manifestModule = await import('../../../../src/common/v2/manifest')
        const parsedManifest = manifestModule.parseManifest({ assets: [{ matcher: 'dashboards.js' }] })

        const timings = scriptTrackerModule.findScriptTimings({ id: 'dashboards' })
        scriptTrackerModule.applyManifestTimings(timings, { manifest: parsedManifest, timingMethod: 'scripts' })

        expect(timings.totalWeight).toBe(1200)
      })
    })
  })

  describe('PerformanceObserver availability', () => {
    test('handles missing PerformanceObserver gracefully', async () => {
      jest.resetModules()
      // Setup: Environment without PerformanceObserver API
      global.PerformanceObserver = undefined
      global.window.PerformanceObserver = undefined

      global.performance = {
        now: jest.fn(() => Date.now()),
        getEntriesByType: jest.fn(() => [])
      }

      mockStack = `Error
    at test (https://cdn.example.com/test.js:1:1)`

      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')

      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place

      const result = scriptTrackerModule.findScriptTimings()

      // Works without PerformanceObserver, falls back to other methods
      expect(result.fetchStart).toBe(0)
    })

    test('handles PerformanceObserver without resource support', async () => {
      jest.resetModules()
      // Setup: PerformanceObserver exists but doesn't support 'resource' type
      global.PerformanceObserver = jest.fn(() => ({
        observe: jest.fn(),
        disconnect: jest.fn()
      }))
      global.PerformanceObserver.supportedEntryTypes = ['paint', 'navigation']

      scriptTrackerModule = await import('../../../../src/common/v2/script-tracker')

      scriptTrackerModule.startScriptTracking() // tracking is lazy; tests start it explicitly after mocks are in place

      global.performance = {
        now: jest.fn(() => Date.now()),
        getEntriesByType: jest.fn(() => [])
      }

      mockStack = `Error
    at test (https://cdn.example.com/test.js:1:1)`

      const result = scriptTrackerModule.findScriptTimings()

      // Handles lack of resource support gracefully
      expect(result.fetchStart).toBe(0)
    })
  })
})
