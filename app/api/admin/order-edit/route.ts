import { NextResponse, type NextRequest } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { applyOrderStatus } from '@/lib/server/orderStatus'
import { logOrderEvent } from '@/lib/server/orderEvents'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`
const money = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN
}
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

class EditError extends Error {
  constructor(message: string, public status = 400) {
    super(message)
  }
}

interface OrderRow {
  id: string
  order_number: string
  status: string
  payment_mode: string
  payment_status: string
  fulfillment_type: string
  total: number
  amount_paid_online: number
  amount_due_on_delivery: number
  refunded_amount: number
  cod_collected: number
  shipping_address: Record<string, unknown> | null
}

/**
 * Every admin edit to a single order goes through here — one route, one
 * `action` field — so each one is validated the same way, written with the
 * service role (customers have read-only access to orders), and recorded in
 * the order's activity log.
 *
 * Money is only ever *recorded* here, never moved: the shop sends refunds from
 * Instamojo or its bank, then logs them against the order.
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

  let b: Record<string, unknown>
  try {
    b = (await req.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'invalid request' }, { status: 400 })
  }
  const orderId = typeof b.orderId === 'string' ? b.orderId : ''
  const action = typeof b.action === 'string' ? b.action : ''
  if (!orderId) return NextResponse.json({ error: 'invalid order' }, { status: 400 })

  const admin = createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  )
  const { data: o } = await admin
    .from('orders')
    .select(
      'id, order_number, status, payment_mode, payment_status, fulfillment_type, total, amount_paid_online, amount_due_on_delivery, refunded_amount, cod_collected, shipping_address',
    )
    .eq('id', orderId)
    .maybeSingle<OrderRow>()
  if (!o) return NextResponse.json({ error: 'order not found' }, { status: 404 })

  const actor = user.email ?? 'admin'
  const total = Number(o.total)
  const paid = Number(o.amount_paid_online ?? 0)
  const refunded = Number(o.refunded_amount ?? 0)
  const due = Number(o.amount_due_on_delivery ?? 0)
  const collected = Number(o.cod_collected ?? 0)
  const cancelled = o.status === 'CANCELLED'

  const update = async (patch: Record<string, unknown>) => {
    const { error } = await admin.from('orders').update(patch).eq('id', orderId)
    if (error) {
      console.error('[order-edit] update failed', action, error)
      throw new EditError('Could not save that change.', 502)
    }
  }

  try {
    switch (action) {
      // Money received online (or collected outside the gateway, e.g. direct UPI).
      case 'record_payment': {
        if (cancelled) throw new EditError('This order is cancelled.', 409)
        const amount = money(b.amount)
        if (!(amount > 0) || amount > total) throw new EditError(`Enter an amount between ₹1 and ${inr(total)}.`)
        const reference = text(b.reference, 80)
        await update({
          payment_status: 'PAID',
          amount_paid_online: amount,
          // Whatever wasn't paid now is still owed — collected by the courier.
          amount_due_on_delivery: o.payment_mode === 'COD' ? due : Math.max(0, Math.round((total - amount) * 100) / 100),
          gateway_payment_id: reference ? `manual: ${reference}` : 'manual',
          ...(o.status === 'PENDING' ? { status: 'CONFIRMED' } : {}),
        })
        await logOrderEvent(admin, orderId, 'payment', `Recorded ${inr(amount)} received online${reference ? ` (ref ${reference})` : ''}`, actor)
        break
      }

      // Money sent back to the customer — recorded after the fact.
      case 'refund': {
        const amount = money(b.amount)
        const available = Math.round((paid - refunded) * 100) / 100
        if (!(amount > 0)) throw new EditError('Enter the refund amount.')
        if (amount > available) throw new EditError(`Only ${inr(available)} is left to refund on this order.`)
        const reason = text(b.reason, 200)
        const reference = text(b.reference, 80)
        const newRefunded = Math.round((refunded + amount) * 100) / 100
        await update({
          refunded_amount: newRefunded,
          refunded_at: new Date().toISOString(),
          refund_reason: reason || null,
          refund_reference: reference || null,
          payment_status: newRefunded >= paid ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
        })
        await logOrderEvent(
          admin, orderId, 'refund',
          `Refunded ${inr(amount)}${reason ? ` — ${reason}` : ''}${reference ? ` (ref ${reference})` : ''}`,
          actor,
        )
        break
      }

      // Cash the courier (or the shop, on pickup) collected on delivery.
      case 'collect_cod': {
        const amount = money(b.amount)
        const left = Math.round((due - collected) * 100) / 100
        if (left <= 0) throw new EditError('Nothing is due on delivery for this order.', 409)
        if (!(amount > 0) || amount > left) throw new EditError(`Enter an amount up to ${inr(left)}.`)
        await update({
          cod_collected: Math.round((collected + amount) * 100) / 100,
          cod_collected_at: new Date().toISOString(),
        })
        await logOrderEvent(admin, orderId, 'cod', `Collected ${inr(amount)} on delivery`, actor)
        break
      }

      case 'update_shipping': {
        if (cancelled) throw new EditError('This order is cancelled.', 409)
        const courier = text(b.courier, 60)
        const awb = text(b.awb, 60)
        await update({ courier: courier || null, awb: awb || null })
        await logOrderEvent(admin, orderId, 'shipping', `Courier set to ${courier || '—'}, AWB ${awb || '—'}`, actor)
        break
      }

      case 'update_address': {
        if (['SHIPPED', 'DELIVERED', 'CANCELLED'].includes(o.status)) {
          throw new EditError('The address can only be changed before the order ships.', 409)
        }
        const a = (b.address ?? {}) as Record<string, unknown>
        const name = text(a.name, 80)
        const phone = text(a.phone, 20).replace(/[^\d]/g, '').slice(-10)
        if (!name) throw new EditError('Enter the recipient name.')
        if (phone.length !== 10) throw new EditError('Enter a 10-digit phone number.')
        let next: Record<string, unknown> = { ...(o.shipping_address ?? {}), name, phone }
        if (o.fulfillment_type !== 'PICKUP') {
          const line1 = text(a.line1, 160)
          const city = text(a.city, 80)
          const state = text(a.state, 80)
          const pincode = text(a.pincode, 6)
          if (!line1 || !city || !state) throw new EditError('Address line 1, city and state are required.')
          if (!/^\d{6}$/.test(pincode)) throw new EditError('Enter a 6-digit pincode.')
          next = { ...next, line1, line2: text(a.line2, 160), city, state, pincode }
        }
        await update({ shipping_address: next })
        await logOrderEvent(admin, orderId, 'address', 'Delivery details edited', actor)
        break
      }

      case 'update_note': {
        const note = text(b.note, 1000)
        await update({ admin_note: note || null })
        await logOrderEvent(admin, orderId, 'note', note ? 'Internal note updated' : 'Internal note cleared', actor)
        break
      }

      case 'cancel': {
        if (!['PENDING', 'CONFIRMED', 'PACKED'].includes(o.status)) {
          throw new EditError('Only orders that have not shipped can be cancelled.', 409)
        }
        const reason = text(b.reason, 200)
        await update({ cancel_reason: reason || null })
        const { updated } = await applyOrderStatus(admin, orderId, 'CANCELLED')
        if (!updated) throw new EditError('That order could not be cancelled.', 409)
        await logOrderEvent(admin, orderId, 'status', `Cancelled${reason ? ` — ${reason}` : ''}`, actor)
        return NextResponse.json({ ok: true, refundDue: Math.max(0, Math.round((paid - refunded) * 100) / 100) })
      }

      default:
        throw new EditError('unknown action')
    }
  } catch (e) {
    if (e instanceof EditError) return NextResponse.json({ error: e.message }, { status: e.status })
    console.error('[order-edit] failed', action, e)
    return NextResponse.json({ error: 'Could not save that change.' }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
