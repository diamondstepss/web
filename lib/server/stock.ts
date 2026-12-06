import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { revalidatePath } from 'next/cache'

/**
 * Refreshes the cached pages of the products whose stock just changed, so a
 * sold-out or back-in-stock product shows correctly without waiting for the
 * long catalog timer. Only those pages — a full purge would regenerate every
 * page, which on Cloudflare's free plan costs KV writes we can't spare.
 */
export function revalidateProductPages(slugs: string[]) {
  for (const slug of new Set(slugs)) {
    try {
      revalidatePath(`/product/${slug}`)
    } catch {
      /* non-fatal — the catalog timer still expires on its own */
    }
  }
}

/**
 * Gives back stock reserved by decrement_stock at order creation. Shared by
 * every path that can end an order before it ships: checkout's own rollback
 * when payment setup fails, and cancellation from the admin or the customer.
 */
export async function restoreStock(
  admin: SupabaseClient,
  lines: { product_id: string; size: string | null; qty: number }[],
) {
  for (const l of lines) {
    if (l.size) {
      await admin.rpc('increment_stock', { p_slug: l.product_id, p_size: l.size, p_qty: l.qty })
    } else {
      await admin.rpc('increment_stock', { p_slug: l.product_id, p_qty: l.qty })
    }
  }
  revalidateProductPages(lines.map((l) => l.product_id))
}
