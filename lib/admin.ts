import { db } from './supabase/client'
import type { Order, OrderStatus } from './types'

/**
 * Admin queries.
 *
 * These use the ordinary browser client — no service-role key in the front end.
 * The admin RLS policies from migration 0003 are what widen the result set, so
 * a non-admin running exactly this code still sees only their own rows.
 */

export interface AdminOrder extends Order {
  customer_name: string | null
  customer_email: string | null
}

/** Every order, newest first, with line items and the customer's profile. */
export async function fetchAllOrders(limit = 200): Promise<AdminOrder[]> {
  const { data, error } = await db()
    .from('orders')
    .select('*, order_items(*), profiles!orders_user_id_profiles_fkey(full_name, email)')
    .order('placed_at', { ascending: false })
    .limit(limit)

  if (error) throw error

  return (data ?? []).map((row) => {
    const { profiles, ...order } = row as Record<string, unknown> & {
      profiles?: { full_name: string | null; email: string | null } | null
    }
    return {
      ...(order as unknown as Order),
      customer_name: profiles?.full_name ?? null,
      customer_email: profiles?.email ?? null,
    }
  })
}

/**
 * Moves an order forward.
 *
 * Goes through the API rather than writing directly, because the customer has
 * to be told — and RESEND_API_KEY is server-only, so the browser cannot send
 * that email. The direct write worked, but silently skipped the notification.
 */
export async function updateOrderStatus(id: string, status: OrderStatus): Promise<void> {
  const res = await fetch('/api/admin/order-status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId: id, status }),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(data.error ?? 'Could not update that order.')
  }
}

/** Records a payment collected outside the gateway; see /api/admin/order-payment. */
export async function markOrderPaid(id: string, reference?: string): Promise<void> {
  const res = await fetch('/api/admin/order-payment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId: id, reference }),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string }
    throw new Error(data.error ?? 'Could not mark that order as paid.')
  }
}

export type OrderEditAction =
  | 'record_payment'
  | 'refund'
  | 'collect_cod'
  | 'update_shipping'
  | 'update_address'
  | 'update_note'
  | 'cancel'

/** Any single-order edit from the detail panel; see /api/admin/order-edit. */
export async function editOrder(
  orderId: string,
  action: OrderEditAction,
  payload: Record<string, unknown> = {},
): Promise<{ refundDue?: number }> {
  const res = await fetch('/api/admin/order-edit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId, action, ...payload }),
  })
  const data = (await res.json().catch(() => ({}))) as { error?: string; refundDue?: number }
  if (!res.ok) throw new Error(data.error ?? 'Could not save that change.')
  return data
}

export interface OrderEvent {
  id: string
  kind: string
  message: string
  actor: string | null
  created_at: string
}

export async function fetchOrderEvents(orderId: string): Promise<OrderEvent[]> {
  const { data, error } = await db()
    .from('order_events')
    .select('id, kind, message, actor, created_at')
    .eq('order_id', orderId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data ?? []) as OrderEvent[]
}

export interface BulkOrderStatusResult {
  updated: number
  failed: string[]
}

/** Same move as updateOrderStatus, applied to every selected order in one request. */
export async function bulkUpdateOrderStatus(
  orderIds: string[],
  status: OrderStatus,
): Promise<BulkOrderStatusResult> {
  const res = await fetch('/api/admin/orders/bulk-status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderIds, status }),
  })
  const data = (await res.json().catch(() => ({}))) as { error?: string; updated?: number; failed?: string[] }
  if (!res.ok) throw new Error(data.error ?? 'Could not update those orders.')
  return { updated: data.updated ?? 0, failed: data.failed ?? [] }
}

export interface AdminStats {
  revenueToday: number
  ordersToday: number
  avgOrderValue: number
  pendingShipments: number
  /** Share of orders by payment mode, as whole percentages. */
  paymentMix: { prepaid: number; cod: number; partialCod: number; total: number }
  /** Revenue for each of the last 7 days, oldest first. */
  last7Days: { label: string; value: number }[]
  totalRevenue: number
  totalOrders: number
}

const DAY_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

/** Derived in the browser from the order list — no extra round trips. */
export function computeStats(orders: AdminOrder[]): AdminStats {
  const live = orders.filter((o) => o.status !== 'CANCELLED' && o.status !== 'PENDING')

  const startOfDay = new Date()
  startOfDay.setHours(0, 0, 0, 0)

  const todays = live.filter((o) => new Date(o.placed_at) >= startOfDay)
  const net = (o: AdminOrder) => Number(o.total ?? 0) - Number(o.refunded_amount ?? 0)
  const revenueToday = todays.reduce((s, o) => s + net(o), 0)
  const totalRevenue = live.reduce((s, o) => s + net(o), 0)

  const mix = { prepaid: 0, cod: 0, partialCod: 0 }
  for (const o of live) {
    if (o.payment_mode === 'PREPAID') mix.prepaid++
    else if (o.payment_mode === 'COD') mix.cod++
    else mix.partialCod++
  }
  const mixTotal = mix.prepaid + mix.cod + mix.partialCod
  const pct = (n: number) => (mixTotal ? Math.round((n / mixTotal) * 100) : 0)

  // Seven buckets ending today, so the chart always spans a full week.
  const last7Days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date()
    d.setHours(0, 0, 0, 0)
    d.setDate(d.getDate() - (6 - i))
    const next = new Date(d)
    next.setDate(next.getDate() + 1)
    const value = live
      .filter((o) => {
        const t = new Date(o.placed_at)
        return t >= d && t < next
      })
      .reduce((s, o) => s + net(o), 0)
    return { label: DAY_LABELS[d.getDay()], value }
  })

  return {
    revenueToday,
    ordersToday: todays.length,
    avgOrderValue: live.length ? Math.round(totalRevenue / live.length) : 0,
    pendingShipments: live.filter((o) => ['CONFIRMED', 'PACKED'].includes(o.status)).length,
    paymentMix: {
      prepaid: pct(mix.prepaid),
      cod: pct(mix.cod),
      partialCod: pct(mix.partialCod),
      total: mixTotal,
    },
    last7Days,
    totalRevenue,
    totalOrders: live.length,
  }
}
