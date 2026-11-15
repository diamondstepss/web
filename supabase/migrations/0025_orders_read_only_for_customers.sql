-- Customers could update their own orders straight from the browser (the
-- "own orders" policy was FOR ALL and the role had write grants), which let
-- anyone mark their own order PAID. Every legitimate write now goes through a
-- server route using the service role, so customers get read-only access.

drop policy if exists "own orders" on public.orders;
create policy "own orders read" on public.orders for select using (auth.uid() = user_id);

drop policy if exists "own order items" on public.order_items;
create policy "own order items read" on public.order_items for select using (
  exists (select 1 from public.orders o where o.id = order_items.order_id and o.user_id = auth.uid())
);

revoke insert, update, delete, truncate on public.orders, public.order_items from anon, authenticated;

-- Orders awaiting an online payment now have their own status.
update public.orders
   set status = 'PENDING'
 where status = 'CONFIRMED' and payment_mode <> 'COD' and payment_status <> 'PAID';
