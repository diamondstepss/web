import { defineCloudflareConfig } from '@opennextjs/cloudflare'
import kvIncrementalCache from '@opennextjs/cloudflare/overrides/incremental-cache/kv-incremental-cache'
import d1NextTagCache from '@opennextjs/cloudflare/overrides/tag-cache/d1-next-tag-cache'
import memoryQueue from '@opennextjs/cloudflare/overrides/queue/memory-queue'

// Pages are cached in KV; revalidateTag()/revalidatePath() are recorded in D1,
// which (unlike KV) is strongly consistent, so admin edits show up immediately.
export default defineCloudflareConfig({
  incrementalCache: kvIncrementalCache,
  tagCache: d1NextTagCache,
  queue: memoryQueue,
})
