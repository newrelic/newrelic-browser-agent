import Fastly from 'fastly'
import { args } from './args.js'

/*
 * A hard purge removes the object from the cache immediately. A soft purge would only mark it stale, and the edge keeps serving
 * stale content while it revalidates (our assets are sent with stale-while-revalidate and stale-if-error). That let a mutable
 * file, such as the 1.x.x loaders, keep serving the previous release's bytes right after a release was published.
 * Do not pass fastly_soft_purge at all, not even as 0: Fastly treats the presence of that header as a soft purge, whatever its value.
 */
const fastly = new Fastly.PurgeApi()
await Promise.all(args.purgePath
  .map(assetPath => {
    console.log(`Purging path ${args.service}/${assetPath}`)
    return fastly.purgeSingleUrl({
      cached_url: `${args.service}/${assetPath}`
    })
  })
)

console.log(`Successfully purged fastly cache for ${args.purgePath.length} entities.`)
