'use client'

import { useCallback, useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { inr, fullDateTime, Eyebrow } from '@/components/admin/shared'
import { editOrder, fetchOrderEvents, type AdminOrder, type OrderEditAction, type OrderEvent } from '@/lib/admin'
import { useConfirm } from '@/components/ConfirmDialog'

const PAY_LABEL: Record<string, string> = {
  PREPAID: 'Prepaid',
  COD: 'Cash on delivery',
  PARTIAL_COD: 'Partial COD',
}

const PAYMENT_STATUS: Record<string, { label: string; tone: string }> = {
  PENDING: { label: 'Unpaid', tone: 'adm-badge-bad' },
  PAID: { label: 'Paid', tone: 'adm-badge-ok' },
  PARTIALLY_REFUNDED: { label: 'Partly refunded', tone: 'adm-badge-warn' },
  REFUNDED: { label: 'Refunded', tone: 'adm-badge-mute' },
}

const CARRIERS = ['Shiprocket', 'Delhivery', 'India Post', 'DTDC', 'Blue Dart', 'Xpressbees', 'Ecom Express']

function Row({ label, value, strong, tone }: { label: string; value: React.ReactNode; strong?: boolean; tone?: string }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 text-[13px]">
      <span style={{ color: 'var(--adm-text-3)' }}>{label}</span>
      <span className="adm-num text-right" style={{ color: tone ?? 'var(--adm-text)', fontWeight: strong ? 600 : 400 }}>
        {value}
      </span>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-7">
      <Eyebrow className="mb-2">{title}</Eyebrow>
      <div style={{ borderTop: '1px solid var(--adm-line)' }}>{children}</div>
    </section>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-[11px] mb-2.5" style={{ color: 'var(--adm-text-3)' }}>
      <span className="block mb-1">{label}</span>
      {children}
    </label>
  )
}

/** A collapsed action that opens into a small form — keeps the panel short until something is needed. */
function Action({
  title,
  hint,
  open,
  onToggle,
  children,
}: {
  title: string
  hint?: string
  open: boolean
  onToggle: () => void
  children: React.ReactNode
}) {
  return (
    <div className="mt-3" style={{ border: '1px solid var(--adm-line)', borderRadius: 'var(--adm-r-sm)' }}>
      <button onClick={onToggle} className="w-full flex justify-between items-center px-3 py-2.5 text-[12px] font-semibold text-left" style={{ color: 'var(--adm-text)' }}>
        <span>{title}</span>
        <span style={{ color: 'var(--adm-text-3)' }}>{open ? '–' : '+'}</span>
      </button>
      {open && (
        <div className="px-3 pb-3">
          {hint && <p className="text-[11px] mb-2.5" style={{ color: 'var(--adm-text-3)' }}>{hint}</p>}
          {children}
        </div>
      )}
    </div>
  )
}

interface Props {
  order: AdminOrder
  onClose: () => void
  /** Called after any successful edit so the list reloads. */
  onChanged: () => Promise<void> | void
  nextStep: { label: string; to: string } | null
  onAdvance: (to: string) => Promise<void>
}

export default function OrderDetailDrawer({ order: o, onClose, onChanged, nextStep, onAdvance }: Props) {
  const confirm = useConfirm()
  const [events, setEvents] = useState<OrderEvent[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const addr = o.shipping_address
  const total = Number(o.total)
  const paid = Number(o.amount_paid_online ?? 0)
  const refunded = Number(o.refunded_amount ?? 0)
  const due = Number(o.amount_due_on_delivery ?? 0)
  const collected = Number(o.cod_collected ?? 0)
  const codLeft = Math.max(0, due - collected)
  const refundable = Math.max(0, paid - refunded)
  const isPickup = o.fulfillment_type === 'PICKUP'
  const cancelled = o.status === 'CANCELLED'
  const unpaid = o.payment_mode !== 'COD' && o.payment_status === 'PENDING' && !cancelled
  const canCancel = ['PENDING', 'CONFIRMED', 'PACKED'].includes(o.status)
  const canEditAddress = !['SHIPPED', 'DELIVERED', 'CANCELLED'].includes(o.status)
  const pay = PAYMENT_STATUS[o.payment_status] ?? { label: o.payment_status, tone: 'adm-badge-mute' }

  // Form state
  const [payAmount, setPayAmount] = useState('')
  const [payRef, setPayRef] = useState('')
  const [refAmount, setRefAmount] = useState('')
  const [refReason, setRefReason] = useState('')
  const [refRef, setRefRef] = useState('')
  const [codAmount, setCodAmount] = useState('')
  const [courier, setCourier] = useState(o.courier ?? '')
  const [awb, setAwb] = useState(o.awb ?? '')
  const [note, setNote] = useState(o.admin_note ?? '')
  const [cancelReason, setCancelReason] = useState('')
  const [form, setForm] = useState({
    name: addr?.name ?? '', phone: addr?.phone ?? '', line1: addr?.line1 ?? '', line2: addr?.line2 ?? '',
    city: addr?.city ?? '', state: addr?.state ?? '', pincode: addr?.pincode ?? '',
  })

  const loadEvents = useCallback(async () => {
    try {
      setEvents(await fetchOrderEvents(o.id))
    } catch {
      /* the log is a convenience — the editor still works without it */
    }
  }, [o.id])

  useEffect(() => {
    let alive = true
    fetchOrderEvents(o.id).then((e) => alive && setEvents(e)).catch(() => {})
    return () => {
      alive = false
    }
  }, [o.id])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const run = async (action: OrderEditAction, payload: Record<string, unknown>, done: string) => {
    setBusy(true)
    setMsg(null)
    try {
      const res = await editOrder(o.id, action, payload)
      await onChanged()
      await loadEvents()
      setOpen(null)
      setMsg({ ok: true, text: action === 'cancel' && res.refundDue ? `${done} ${inr(res.refundDue)} was paid online — record the refund below once sent.` : done })
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save that change.' })
    } finally {
      setBusy(false)
    }
  }

  const toggle = (k: string, prefill?: () => void) => {
    setOpen(open === k ? null : k)
    setMsg(null)
    if (open !== k) prefill?.()
  }

  const items = o.order_items ?? []

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`Order ${o.order_number}`}>
      <div className="absolute inset-0" style={{ background: 'rgba(0,0,0,.55)' }} onClick={onClose} />
      <aside className="relative h-full overflow-y-auto p-6" style={{ width: 'min(520px, 100vw)', background: 'var(--adm-surface, #111)', borderLeft: '1px solid var(--adm-line)' }}>
        <div className="flex items-start justify-between mb-4">
          <div>
            <div className="font-mono font-semibold text-[15px]" style={{ color: 'var(--adm-accent)' }}>{o.order_number}</div>
            <div className="text-[12px] mt-1" style={{ color: 'var(--adm-text-3)' }}>Placed {fullDateTime(o.placed_at)}</div>
            <div className="flex gap-1.5 mt-2">
              <span className="adm-badge adm-badge-mute">{o.status === 'PENDING' ? 'Awaiting payment' : o.status.replace(/_/g, ' ')}</span>
              <span className={`adm-badge ${pay.tone}`}>{pay.label}</span>
              <span className="adm-badge adm-badge-mute">{isPickup ? 'Pickup' : 'Delivery'}</span>
            </div>
          </div>
          <button onClick={onClose} className="adm-btn adm-btn-ghost" style={{ height: 28, padding: '0 8px' }} aria-label="Close"><X size={14} /></button>
        </div>

        {msg && (
          <p className="text-[12px] mb-4 px-3 py-2" style={{ borderRadius: 'var(--adm-r-sm)', color: msg.ok ? 'var(--adm-ok)' : 'var(--adm-bad)', border: '1px solid var(--adm-line)' }}>
            {msg.text}
          </p>
        )}

        {/* Primary move */}
        {(nextStep || canCancel) && (
          <div className="flex gap-2 mb-6">
            {nextStep && !unpaid && (
              <button className="adm-btn adm-btn-primary" disabled={busy} style={{ height: 32, padding: '0 14px' }}
                onClick={async () => { setBusy(true); setMsg(null); try { await onAdvance(nextStep.to); await loadEvents() } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not update that order.' }) } finally { setBusy(false) } }}>
                {nextStep.label}
              </button>
            )}
            {unpaid && <span className="text-[12px] self-center" style={{ color: 'var(--adm-bad)' }}>Record the payment below before this can be packed or shipped.</span>}
          </div>
        )}

        <Section title="Payment">
          <Row label="Method" value={PAY_LABEL[o.payment_mode] ?? o.payment_mode} />
          <Row label="Order total" value={inr(total)} />
          <Row label="Paid online" value={inr(paid)} tone={paid > 0 ? 'var(--adm-ok)' : undefined} strong />
          {refunded > 0 && <Row label="Refunded" value={`−${inr(refunded)}`} tone="var(--adm-warn)" />}
          {refunded > 0 && <Row label="Net received online" value={inr(paid - refunded)} strong />}
          {due > 0 && <Row label="Due on delivery" value={inr(due)} tone="var(--adm-warn)" />}
          {collected > 0 && <Row label="Collected on delivery" value={inr(collected)} tone="var(--adm-ok)" />}
          {due > 0 && <Row label="Still to collect" value={inr(codLeft)} strong />}
          <Row label="Payment ID" value={o.gateway_payment_id ?? '—'} />
          <Row label="Payment request ID" value={o.gateway_payment_request_id ?? '—'} />
          {o.refund_reason && <Row label="Refund reason" value={o.refund_reason} />}
          {o.refund_reference && <Row label="Refund reference" value={o.refund_reference} />}

          {!cancelled && (
            <Action title={unpaid ? 'Record a payment received' : 'Correct the amount received'} open={open === 'pay'}
              onToggle={() => toggle('pay', () => setPayAmount(String(unpaid ? total - due : paid)))}
              hint="Use this when the customer paid outside the gateway (direct UPI, bank transfer). Anything not covered stays due on delivery.">
              <Field label="Amount received online (₹)"><input className="adm-input" inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} /></Field>
              <Field label="Reference (UPI ref / note, optional)"><input className="adm-input" value={payRef} onChange={(e) => setPayRef(e.target.value)} /></Field>
              <button className="adm-btn adm-btn-primary" disabled={busy} style={{ height: 30, padding: '0 14px' }}
                onClick={() => run('record_payment', { amount: payAmount, reference: payRef }, 'Payment recorded.')}>Save payment</button>
            </Action>
          )}

          {refundable > 0 && (
            <Action title="Record a refund" open={open === 'refund'} onToggle={() => toggle('refund', () => setRefAmount(String(refundable)))}
              hint={`Up to ${inr(refundable)} can be refunded. This only records it — send the money from Instamojo or your bank first.`}>
              <Field label="Refund amount (₹)"><input className="adm-input" inputMode="decimal" value={refAmount} onChange={(e) => setRefAmount(e.target.value)} /></Field>
              <Field label="Reason"><input className="adm-input" placeholder="e.g. out of stock, customer cancelled" value={refReason} onChange={(e) => setRefReason(e.target.value)} /></Field>
              <Field label="Refund reference (optional)"><input className="adm-input" value={refRef} onChange={(e) => setRefRef(e.target.value)} /></Field>
              <button className="adm-btn adm-btn-primary" disabled={busy} style={{ height: 30, padding: '0 14px' }}
                onClick={async () => {
                  if (!(await confirm({ title: 'Record this refund?', message: `${inr(Number(refAmount) || 0)} will be logged as refunded to the customer.`, confirmLabel: 'Record refund', cancelLabel: 'Back' }))) return
                  await run('refund', { amount: refAmount, reason: refReason, reference: refRef }, 'Refund recorded.')
                }}>Record refund</button>
            </Action>
          )}

          {codLeft > 0 && !cancelled && (
            <Action title="Cash collected on delivery" open={open === 'cod'} onToggle={() => toggle('cod', () => setCodAmount(String(codLeft)))}
              hint={`${inr(codLeft)} is still to be collected.`}>
              <Field label="Amount collected (₹)"><input className="adm-input" inputMode="decimal" value={codAmount} onChange={(e) => setCodAmount(e.target.value)} /></Field>
              <button className="adm-btn adm-btn-primary" disabled={busy} style={{ height: 30, padding: '0 14px' }}
                onClick={() => run('collect_cod', { amount: codAmount }, 'Collection recorded.')}>Save</button>
            </Action>
          )}
        </Section>

        <Section title="Items">
          {items.length === 0 && <p className="py-2 text-[13px]" style={{ color: 'var(--adm-text-3)' }}>No line items.</p>}
          {items.map((it) => (
            <div key={it.id} className="flex gap-3 py-2.5" style={{ borderBottom: '1px solid var(--adm-line)' }}>
              {it.image && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={it.image} alt="" width={44} height={44} style={{ objectFit: 'cover', borderRadius: 6 }} />
              )}
              <div className="flex-1 min-w-0 text-[13px]">
                <div style={{ color: 'var(--adm-text)' }}>{it.title}</div>
                <div style={{ color: 'var(--adm-text-3)' }}>{it.brand}{it.size ? ` · Size ${it.size}` : ''} · Qty {it.qty}</div>
              </div>
              <div className="adm-num text-[13px]">{inr(Number(it.price) * it.qty)}</div>
            </div>
          ))}
          <div className="pt-2">
            <Row label="Subtotal" value={inr(o.subtotal)} />
            {Number(o.discount) > 0 && <Row label="Discount" value={`−${inr(o.discount)}`} />}
            <Row label="Shipping" value={Number(o.shipping_fee) > 0 ? inr(o.shipping_fee) : 'Free'} />
            {Number(o.cod_fee) > 0 && <Row label="COD fee" value={inr(o.cod_fee)} />}
            <Row label="Total" value={inr(total)} strong />
          </div>
        </Section>

        <Section title="Customer & delivery">
          <Row label="Account" value={o.customer_email || '—'} />
          <Row label="Phone" value={addr?.phone || '—'} />
          {isPickup || !addr?.line1 ? (
            <p className="py-2 text-[13px]" style={{ color: 'var(--adm-text-2)' }}>{isPickup ? `${addr?.name ?? ''} — collects in store.` : 'No address on file.'}</p>
          ) : (
            <p className="py-2 text-[13px] leading-relaxed" style={{ color: 'var(--adm-text-2)' }}>
              {addr.name}<br />{addr.line1}{addr.line2 ? `, ${addr.line2}` : ''}<br />{addr.city}, {addr.state} {addr.pincode}
            </p>
          )}
          {canEditAddress && (
            <Action title={isPickup ? 'Edit name & phone' : 'Edit delivery address'} open={open === 'addr'} onToggle={() => toggle('addr')}>
              <Field label="Name"><input className="adm-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Phone"><input className="adm-input" inputMode="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
              {!isPickup && (
                <>
                  <Field label="Address line 1"><input className="adm-input" value={form.line1} onChange={(e) => setForm({ ...form, line1: e.target.value })} /></Field>
                  <Field label="Address line 2"><input className="adm-input" value={form.line2} onChange={(e) => setForm({ ...form, line2: e.target.value })} /></Field>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="City"><input className="adm-input" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></Field>
                    <Field label="State"><input className="adm-input" value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })} /></Field>
                  </div>
                  <Field label="Pincode"><input className="adm-input" inputMode="numeric" value={form.pincode} onChange={(e) => setForm({ ...form, pincode: e.target.value })} /></Field>
                </>
              )}
              <button className="adm-btn adm-btn-primary" disabled={busy} style={{ height: 30, padding: '0 14px' }}
                onClick={() => run('update_address', { address: form }, 'Delivery details saved.')}>Save details</button>
            </Action>
          )}
        </Section>

        {!isPickup && (
          <Section title="Shipping">
            <Row label="Courier" value={o.courier || '—'} />
            <Row label="AWB / tracking no." value={o.awb || '—'} />
            {!cancelled && (
              <Action title="Edit courier & tracking" open={open === 'ship'} onToggle={() => toggle('ship', () => { setCourier(o.courier ?? ''); setAwb(o.awb ?? '') })}>
                <Field label="Courier">
                  <input className="adm-input" list="adm-couriers" value={courier} onChange={(e) => setCourier(e.target.value)} />
                  <datalist id="adm-couriers">{CARRIERS.map((c) => <option key={c} value={c} />)}</datalist>
                </Field>
                <Field label="AWB / tracking number"><input className="adm-input" value={awb} onChange={(e) => setAwb(e.target.value)} /></Field>
                <button className="adm-btn adm-btn-primary" disabled={busy} style={{ height: 30, padding: '0 14px' }}
                  onClick={() => run('update_shipping', { courier, awb }, 'Shipping details saved.')}>Save</button>
              </Action>
            )}
          </Section>
        )}

        <Section title="Internal note">
          <div className="pt-2">
            <textarea className="adm-input" rows={3} placeholder="Only you can see this — customer is not told." value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="adm-btn adm-btn-ghost mt-2" disabled={busy || note === (o.admin_note ?? '')} style={{ height: 28, padding: '0 12px' }}
              onClick={() => run('update_note', { note }, 'Note saved.')}>Save note</button>
          </div>
        </Section>

        {canCancel && (
          <Section title="Cancel order">
            <Action title="Cancel this order" open={open === 'cancel'} onToggle={() => toggle('cancel')}
              hint="Stock is released and the customer is emailed. If they already paid, record the refund afterwards.">
              <Field label="Reason (optional)"><input className="adm-input" placeholder="e.g. customer asked, out of stock, unpaid" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} /></Field>
              <button className="adm-btn adm-btn-danger" disabled={busy} style={{ height: 30, padding: '0 14px' }}
                onClick={async () => {
                  if (!(await confirm({ title: 'Cancel this order?', message: `${o.order_number} will be cancelled and its stock released. This cannot be undone.`, confirmLabel: 'Cancel order', cancelLabel: 'Keep order' }))) return
                  await run('cancel', { reason: cancelReason }, 'Order cancelled.')
                }}>Cancel order</button>
            </Action>
          </Section>
        )}
        {cancelled && o.cancel_reason && <Section title="Cancellation"><Row label="Reason" value={o.cancel_reason} /></Section>}

        <Section title="Activity">
          {events.length === 0 && <p className="py-2 text-[12px]" style={{ color: 'var(--adm-text-3)' }}>No activity recorded yet.</p>}
          {events.map((ev) => (
            <div key={ev.id} className="py-2 text-[12px]" style={{ borderBottom: '1px solid var(--adm-line)' }}>
              <div style={{ color: 'var(--adm-text)' }}>{ev.message}</div>
              <div style={{ color: 'var(--adm-text-3)' }}>{fullDateTime(ev.created_at)}{ev.actor ? ` · ${ev.actor}` : ''}</div>
            </div>
          ))}
        </Section>
      </aside>
    </div>
  )
}
