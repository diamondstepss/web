-- Instamojo's own payment id (the transaction reference shown in its dashboard),
-- recorded by the webhook when a payment is credited. Distinct from
-- gateway_payment_request_id, which only exists to correlate the webhook.
alter table public.orders add column if not exists gateway_payment_id text;
