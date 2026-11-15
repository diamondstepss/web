'use client'

import { useEffect } from 'react'
import { X } from 'lucide-react'
import { inr, fullDateTime, Eyebrow } from '@/components/admin/shared'
import type { AdminOrder } from '@/lib/admin'

const PAY_LABEL: Record<string, string> = {
  PREPAID: 'Prepaid (paid online in full)',
  COD: 'Cash on delivery',
  PARTIAL_COD: 'Partial COD (part online, rest on delivery)',
}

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
    <section className="mb-6">
      <Eyebrow className="mb-2">{title}</Eyebrow>
      <div style={{ borderTop: '1px solid var(--adm-line)' }}>{children}</div>
    </section>
  )
}

export default function OrderDetailDrawer({ order, onClose }: { order: AdminOrder; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const o = order
  const addr = o.shipping_address
  const due = Number(o.amount_due_on_delivery ?? 0)
  const paid = Number(o.amount_paid_online ?? 0)
  const isPickup = o.fulfillment_type === 'PICKUP'
  const items = o.order_items ?? []

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`Order ${o.order_number}`}>
      <div className="absolute inset-0" style={{ background: 'rgba(0,0,0,.55)' }} onClick={onClose} />
      <aside
        className="relative h-full overflow-y-auto p-6"
        style={{ width: 'min(480px, 100vw)', background: 'var(--adm-surface, #111)', borderLeft: '1px solid var(--adm-line)' }}
      >
        <div className="flex items-start justify-between mb-6">
          <div>
            <div className="font-mono font-semibold text-[15px]" style={{ color: 'var(--adm-accent)' }}>{o.order_number}</div>
            <div className="text-[12px] mt-1" style={{ color: 'var(--adm-text-3)' }}>
              Placed {fullDateTime(o.placed_at)} · {o.status.replace(/_/g, ' ')}
            </div>
          </div>
          <button onClick={onClose} className="adm-btn adm-btn-ghost" style={{ height: 28, padding: '0 8px' }} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        <Section title="Payment">
          <Row label="Method" value={PAY_LABEL[o.payment_mode] ?? o.payment_mode} />
          <Row label="Payment status" value={o.payment_status} strong tone={o.payment_status === 'PAID' ? 'var(--adm-ok)' : 'var(--adm-warn)'} />
          <Row label="Paid online" value={inr(paid)} />
          <Row label="Due on delivery" value={due > 0 ? inr(due) : '—'} tone={due > 0 ? 'var(--adm-warn)' : undefined} />
          <Row label="Payment ID" value={o.gateway_payment_id ?? '—'} />
          <Row label="Payment request ID" value={o.gateway_payment_request_id ?? '—'} />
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
                <div style={{ color: 'var(--adm-text-3)' }}>
                  {it.brand}{it.size ? ` · Size ${it.size}` : ''} · Qty {it.qty}
                </div>
              </div>
              <div className="adm-num text-[13px]">{inr(Number(it.price) * it.qty)}</div>
            </div>
          ))}
        </Section>

        <Section title="Totals">
          <Row label="Subtotal" value={inr(o.subtotal)} />
          {Number(o.discount) > 0 && <Row label="Discount" value={`−${inr(o.discount)}`} />}
          <Row label="Shipping" value={Number(o.shipping_fee) > 0 ? inr(o.shipping_fee) : 'Free'} />
          {Number(o.cod_fee) > 0 && <Row label="COD fee" value={inr(o.cod_fee)} />}
          <Row label="Total" value={inr(o.total)} strong />
        </Section>

        <Section title="Customer">
          <Row label="Name" value={o.customer_name || addr?.name || '—'} />
          <Row label="Email" value={o.customer_email || '—'} />
          <Row label="Phone" value={addr?.phone || '—'} />
        </Section>

        <Section title={isPickup ? 'Pickup' : 'Delivery address'}>
          {isPickup || !addr?.line1 ? (
            <p className="py-2 text-[13px]" style={{ color: 'var(--adm-text-2)' }}>{isPickup ? 'Customer collects in store.' : 'No address on file.'}</p>
          ) : (
            <p className="py-2 text-[13px] leading-relaxed" style={{ color: 'var(--adm-text-2)' }}>
              {addr.name}<br />
              {addr.line1}{addr.line2 ? `, ${addr.line2}` : ''}<br />
              {addr.city}, {addr.state} {addr.pincode}
            </p>
          )}
          {(o.courier || o.awb) && <Row label="Courier / AWB" value={`${o.courier ?? '—'} / ${o.awb ?? '—'}`} />}
        </Section>
      </aside>
    </div>
  )
}
