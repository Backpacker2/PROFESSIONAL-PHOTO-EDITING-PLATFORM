-- Rate limits for the server's billing routes (src/server/billing.ts). Every request to open
-- Checkout or the Billing Portal costs several Stripe API calls, so each account may make only a
-- few in a window. The count lives in the database so that it holds across server instances.
-- Only the server (service role) uses this; users can neither read nor call it.

create table public.billing_requests (
  user_id uuid not null references auth.users (id) on delete cascade,
  made_at timestamptz not null default now()
);
create index billing_requests_user_made_at on public.billing_requests (user_id, made_at);

alter table public.billing_requests enable row level security;
revoke all on public.billing_requests from anon, authenticated;

-- Records a billing request of `p_user` and says whether it is within the limit: at most
-- `p_limit` requests in the last `p_window`. A refused request is not recorded, so waiting is
-- enough. Requests of one user are counted one at a time (a transaction-scoped lock).
create function public.take_billing_request(p_user uuid, p_limit integer, p_window interval)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('billing_requests:' || p_user::text, 0));
  delete from public.billing_requests where user_id = p_user and made_at <= now() - p_window;
  if (select count(*) from public.billing_requests where user_id = p_user) >= p_limit then
    return false;
  end if;
  insert into public.billing_requests (user_id) values (p_user);
  return true;
end;
$$;

revoke execute on function public.take_billing_request(uuid, integer, interval) from public, anon, authenticated;
grant execute on function public.take_billing_request(uuid, integer, interval) to service_role;
