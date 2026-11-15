import { NextResponse, type NextRequest } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { logOrderEvent } from '@/lib/server/orderEvents'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Records an online payment the shop collected outside Instamojo (a direct UPI
 * transfer, say), so the order stops showing as unpaid and can be packed.
 *
 * The amount recorded is whatever was owed online — the total minus the part
 * still due on delivery — and a PENDING order moves on to CONFIRMED, exactly as
 * the payment webhook would have done. `reference` (optional) is stored so the
 * payment can be traced later; it is prefixed "manual:" to tell it apart from a
 * gateway payment id.
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  if (!supabase) return NextResponse.json({ error: 'not configured' }, { status: 500 })

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorised' }, { status: 401 })

  const { data: profile } = await supabase.from('profiles').select('is_admin').eq('id', user.id).maybeSingle()
  if (!profile?.is_admin) return NextResponse.json({ error: 'forbidden' }, { status: 403 })

  let body: { orderId?: unknown; reference?: unknown }
  try {
    body = (await req.json()) as { orderId?: unknown; reference?: unknown }
  } catch {
    return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  }
  const orderId = typeof body.orderId === 'string' ? body.orderId : ''
  const reference = typeof body.reference === 'string' ? body.reference.trim().slice(0, 80) : ''
  if (!orderId) return NextResponse.json({ error: 'invalid order' }, { status: 400 })

  const admin = createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  )

  const { data: order } = await admin
    .from('orders')
    .select('id, status, payment_mode, payment_status, total, amount_due_on_delivery')
    .eq('id', orderId)
    .maybeSingle()
  if (!order) return NextResponse.json({ error: 'order not found' }, { status: 404 })
  if (order.status === 'CANCELLED') {
    return NextResponse.json({ error: 'This order is cancelled.' }, { status: 409 })
  }
  if (order.payment_mode === 'COD' || order.payment_status !== 'PENDING') {
    return NextResponse.json({ error: 'Nothing to mark as paid on this order.' }, { status: 409 })
  }

  const paidOnline = Math.max(0, Number(order.total) - Number(order.amount_due_on_delivery ?? 0))
  const { error } = await admin
    .from('orders')
    .update({
      payment_status: 'PAID',
      amount_paid_online: paidOnline,
      gateway_payment_id: reference ? `manual: ${reference}` : 'manual',
      ...(order.status === 'PENDING' ? { status: 'CONFIRMED' } : {}),
    })
    .eq('id', orderId)
    .eq('payment_status', 'PENDING')
  if (error) {
    console.error('[order-payment] update failed', error)
    return NextResponse.json({ error: 'could not update that order' }, { status: 502 })
  }

  await logOrderEvent(admin, orderId, 'payment', `Marked paid — ₹${paidOnline.toLocaleString('en-IN')} recorded as received online${reference ? ` (ref ${reference})` : ''}`, user.email ?? 'admin')
  return NextResponse.json({ ok: true, amountPaidOnline: paidOnline })
}
