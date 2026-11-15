import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'

/** Appends a line to an order's activity log. Never throws — a log failure must not undo the change. */
export async function logOrderEvent(
  admin: SupabaseClient,
  orderId: string,
  kind: string,
  message: string,
  actor = 'admin',
): Promise<void> {
  const { error } = await admin.from('order_events').insert({ order_id: orderId, kind, message, actor })
  if (error) console.error('[order-events] could not log', kind, error)
}
