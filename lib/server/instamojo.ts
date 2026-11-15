import 'server-only'

/**
 * Instamojo Payment Requests API (classic v1.1, header-key auth).
 *
 * Unlike Cashfree's embedded-checkout model, this returns a hosted page URL.
 * It sends X-Frame-Options: SAMEORIGIN, so it can't be framed on our domain,
 * and it has no way back to the shop of its own — the client opens it in a
 * new tab and polls for the webhook-confirmed payment status instead of
 * navigating away. `redirectUrl` is still passed for Instamojo's own use;
 * confirmation always comes from the webhook, never from this call
 * succeeding or from any redirect happening.
 */

function baseUrl() {
  return process.env.INSTAMOJO_ENV === 'production'
    ? 'https://www.instamojo.com/api/1.1'
    : 'https://test.instamojo.com/api/1.1'
}

export const isInstamojoConfigured = Boolean(
  process.env.INSTAMOJO_API_KEY && process.env.INSTAMOJO_AUTH_TOKEN && process.env.INSTAMOJO_SALT,
)

export interface CreatePaymentRequestInput {
  orderNumber: string
  amount: number
  customer: { name: string; email: string; phone: string }
  redirectUrl: string
}

export interface InstamojoPaymentRequest {
  paymentRequestId: string
  longurl: string
}

export async function createPaymentRequest(
  input: CreatePaymentRequestInput,
): Promise<InstamojoPaymentRequest | null> {
  if (!isInstamojoConfigured) {
    console.warn('[instamojo] credentials not set — skipping payment request')
    return null
  }

  const body = new URLSearchParams({
    purpose: `Order ${input.orderNumber}`,
    // Instamojo takes whole rupees only, min 9, max 200000.
    amount: String(Math.round(input.amount)),
    buyer_name: input.customer.name || 'Customer',
    email: input.customer.email,
    phone: input.customer.phone.replace(/[^\d]/g, '').slice(-10) || '9999999999',
    redirect_url: input.redirectUrl,
    webhook: `${process.env.NEXT_PUBLIC_SITE_URL ?? ''}/api/webhooks/instamojo`,
    allow_repeated_payments: 'false',
  })

  const res = await fetch(`${baseUrl()}/payment-requests/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Api-Key': process.env.INSTAMOJO_API_KEY!,
      'X-Auth-Token': process.env.INSTAMOJO_AUTH_TOKEN!,
    },
    body,
  })

  const data = (await res.json()) as {
    success?: boolean
    // Instamojo returns a plain string for account-level errors, but a
    // { field: [errors] } map for per-field validation failures (e.g. phone).
    message?: string | Record<string, string[]>
    payment_request?: { id?: string; longurl?: string }
  }

  if (!res.ok || !data.success || !data.payment_request?.longurl || !data.payment_request?.id) {
    console.error('[instamojo] payment request create failed', res.status, data)
    const message =
      typeof data.message === 'string'
        ? data.message
        : data.message
          ? Object.entries(data.message).map(([field, errs]) => `${field}: ${errs.join(', ')}`).join('; ')
          : 'Could not start the payment.'
    throw new Error(message)
  }

  return {
    paymentRequestId: data.payment_request.id,
    longurl: data.payment_request.longurl,
  }
}

/**
 * Whether Instamojo has actually credited a payment against this request.
 * Returns null when it can't be determined (credentials missing, network or API
 * error) — callers must treat that as "might be paid", never as "unpaid".
 */
export async function hasCreditedPayment(paymentRequestId: string): Promise<boolean | null> {
  if (!isInstamojoConfigured) return null
  try {
    const res = await fetch(`${baseUrl()}/payment-requests/${encodeURIComponent(paymentRequestId)}/`, {
      headers: {
        'X-Api-Key': process.env.INSTAMOJO_API_KEY!,
        'X-Auth-Token': process.env.INSTAMOJO_AUTH_TOKEN!,
      },
      cache: 'no-store',
    })
    const data = (await res.json()) as {
      success?: boolean
      payment_request?: { payments?: { status?: string }[] }
    }
    if (!res.ok || !data.success || !data.payment_request) return null
    return (data.payment_request.payments ?? []).some((p) => p.status === 'Credit')
  } catch {
    return null
  }
}
