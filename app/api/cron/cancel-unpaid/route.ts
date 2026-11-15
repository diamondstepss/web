import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { applyOrderStatus } from '@/lib/server/orderStatus'
import { hasCreditedPayment } from '@/lib/server/instamojo'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Days an order may sit awaiting online payment before it is cancelled. */
const UNPAID_DAYS = 15

/**
 * Daily job (see vercel.json): cancels orders that have been awaiting online
 * payment for more than UNPAID_DAYS, which releases their reserved stock and
 * emails the customer.
 *
 * Before cancelling, Instamojo is asked whether a payment was credited — if the
 * webhook was missed and the customer did pay, the order must not be cancelled.
 * When that can't be confirmed either way the order is left alone.
 *
 * Vercel sends `Authorization: Bearer $CRON_SECRET` on cron invocations.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorised' }, { status: 401 })
  }

  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  )

  const cutoff = new Date(Date.now() - UNPAID_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const { data: stale, error } = await admin
    .from('orders')
    .select('id, order_number, gateway_payment_request_id')
    .eq('status', 'PENDING')
    .eq('payment_status', 'PENDING')
    .lt('placed_at', cutoff)
    .limit(100)

  if (error) {
    console.error('[cron/cancel-unpaid] query failed', error)
    return NextResponse.json({ error: 'query failed' }, { status: 500 })
  }

  const cancelled: string[] = []
  const skipped: string[] = []
  for (const o of stale ?? []) {
    // No gateway request means a payment was never started, so nothing can have been paid.
    if (o.gateway_payment_request_id) {
      const credited = await hasCreditedPayment(o.gateway_payment_request_id)
      if (credited !== false) {
        console.error('[cron/cancel-unpaid] skipped — payment may exist', o.order_number, { credited })
        skipped.push(o.order_number)
        continue
      }
    }
    try {
      const { updated } = await applyOrderStatus(admin, o.id, 'CANCELLED')
      if (updated) cancelled.push(o.order_number)
    } catch (e) {
      console.error('[cron/cancel-unpaid] cancel failed', o.order_number, e)
      skipped.push(o.order_number)
    }
  }

  return NextResponse.json({ ok: true, cancelled, skipped })
}
