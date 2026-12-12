alter table public.profiles
  add column if not exists push_enabled boolean not null default false,
  add column if not exists push_preview boolean not null default false;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  constraint push_subscriptions_user_endpoint_unique unique(user_id,endpoint)
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions(user_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from public,anon;
grant select,insert,update,delete on public.push_subscriptions to authenticated,service_role;

create policy "users read own push subscriptions" on public.push_subscriptions
for select to authenticated using(user_id=auth.uid() and public.is_active_user());
create policy "users add own push subscriptions" on public.push_subscriptions
for insert to authenticated with check(user_id=auth.uid() and public.is_active_user());
create policy "users update own push subscriptions" on public.push_subscriptions
for update to authenticated using(user_id=auth.uid() and public.is_active_user())
with check(user_id=auth.uid() and public.is_active_user());
create policy "users delete own push subscriptions" on public.push_subscriptions
for delete to authenticated using(user_id=auth.uid() and public.is_active_user());

create table if not exists public.push_vapid_keys (
  id integer primary key check(id=1),
  public_key text not null,
  private_key text not null,
  created_at timestamptz not null default now()
);
alter table public.push_vapid_keys enable row level security;
revoke all on public.push_vapid_keys from public,anon,authenticated;
grant select,insert,update,delete on public.push_vapid_keys to service_role;

create or replace function public.update_my_push_preferences(p_enabled boolean,p_preview boolean)
returns boolean language plpgsql security definer set search_path=public
as $$
declare v_me uuid:=auth.uid();
begin
  if v_me is null or not public.is_active_user() then raise exception 'Account non attivo'; end if;
  update public.profiles set push_enabled=p_enabled,push_preview=(p_enabled and p_preview)
  where id=v_me and is_active and account_deleted_at is null;
  if not found then raise exception 'Profilo non disponibile'; end if;
  return true;
end;
$$;
revoke all on function public.update_my_push_preferences(boolean,boolean) from public,anon;
grant execute on function public.update_my_push_preferences(boolean,boolean) to authenticated;

grant select,insert,update,delete on public.inspector_transfers to service_role;
