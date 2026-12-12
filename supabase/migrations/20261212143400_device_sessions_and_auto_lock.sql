alter table public.profiles
  add column if not exists auto_lock_minutes smallint not null default 5
  check(auto_lock_minutes in (1,5,10,15,30));

create or replace function public.is_active_user()
returns boolean language sql stable security definer
set search_path=public,auth
as $$
  select exists (
    select 1 from public.profiles p
    join auth.sessions s on s.user_id=p.id
    where p.id=auth.uid() and p.is_active=true and p.account_deleted_at is null
      and s.id=nullif(auth.jwt()->>'session_id','')::uuid
      and (s.not_after is null or s.not_after>now())
  );
$$;
revoke all on function public.is_active_user() from public,anon;
grant execute on function public.is_active_user() to authenticated;

create or replace function public.list_my_sessions()
returns table(session_id uuid,created_at timestamptz,updated_at timestamptz,user_agent text,ip_address text,is_current boolean)
language plpgsql stable security definer set search_path=public,auth
as $$
declare v_me uuid:=auth.uid(); v_current uuid:=nullif(auth.jwt()->>'session_id','')::uuid;
begin
  if v_me is null or not public.is_active_user() then raise exception 'Sessione non valida'; end if;
  return query select s.id,s.created_at,s.updated_at,s.user_agent,s.ip::text,s.id=v_current
    from auth.sessions s where s.user_id=v_me and (s.not_after is null or s.not_after>now())
    order by s.updated_at desc;
end;
$$;
revoke all on function public.list_my_sessions() from public,anon;
grant execute on function public.list_my_sessions() to authenticated;

create or replace function public.revoke_my_session(p_session_id uuid)
returns boolean language plpgsql security definer set search_path=public,auth
as $$
declare v_me uuid:=auth.uid(); v_current uuid:=nullif(auth.jwt()->>'session_id','')::uuid;
begin
  if v_me is null or not public.is_active_user() then raise exception 'Sessione non valida'; end if;
  if p_session_id is null or p_session_id=v_current then raise exception 'Non puoi revocare la sessione che stai usando'; end if;
  delete from auth.sessions where id=p_session_id and user_id=v_me;
  return found;
end;
$$;
revoke all on function public.revoke_my_session(uuid) from public,anon;
grant execute on function public.revoke_my_session(uuid) to authenticated;

create or replace function public.update_my_auto_lock_minutes(p_minutes smallint)
returns boolean language plpgsql security definer set search_path=public
as $$
declare v_me uuid:=auth.uid();
begin
  if v_me is null or not public.is_active_user() then raise exception 'Sessione non valida'; end if;
  if p_minutes not in (1,5,10,15,30) then raise exception 'Durata non valida'; end if;
  update public.profiles set auto_lock_minutes=p_minutes
  where id=v_me and is_active and account_deleted_at is null;
  if not found then raise exception 'Profilo non disponibile'; end if;
  return true;
end;
$$;
revoke all on function public.update_my_auto_lock_minutes(smallint) from public,anon;
grant execute on function public.update_my_auto_lock_minutes(smallint) to authenticated;
