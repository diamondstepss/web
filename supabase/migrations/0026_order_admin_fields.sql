-- Fields the admin order editor needs beyond the gateway-driven ones.
alter table public.orders
  add column if not exists refunded_amount   numeric(10,2) not null default 0,
  add column if not exists refunded_at       timestamptz,
  add column if not exists refund_reference  text,
  add column if not exists refund_reason     text,
  add column if not exists cod_collected     numeric(10,2) not null default 0,
  add column if not exists cod_collected_at  timestamptz,
  add column if not exists admin_note        text,
  add column if not exists cancel_reason     text;

-- payment_status is now PENDING | PAID | PARTIALLY_REFUNDED | REFUNDED.

-- Activity log: one row per change an admin (or the payment webhook) makes.
create table if not exists public.order_events (
  id         uuid primary key default gen_random_uuid(),
  order_id   uuid not null references public.orders(id) on delete cascade,
  kind       text not null,
  message    text not null,
  actor      text,
  created_at timestamptz not null default now()
);
create index if not exists order_events_order_id_idx on public.order_events(order_id, created_at desc);

alter table public.order_events enable row level security;
drop policy if exists "admin reads order events" on public.order_events;
create policy "admin reads order events" on public.order_events for select using (public.is_admin());
revoke insert, update, delete, truncate on public.order_events from anon, authenticated;
