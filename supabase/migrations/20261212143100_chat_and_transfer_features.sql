-- Chat, gruppi, messaggi salvati, inoltro e trasferimento incarico.
-- Dipende dal ruolo ispettore_designato aggiunto nella migrazione precedente.

alter table public.conversation_members
  add column if not exists member_role text not null default 'member'
  check (member_role in ('member','admin'));

alter table public.conversations
  add column if not exists only_admins_can_send boolean not null default false;

alter table public.messages
  add column if not exists is_forwarded boolean not null default false;

alter table public.messages drop constraint if exists messages_body_check;
alter table public.messages add constraint messages_body_check
  check ((length(body) between 1 and 4000) or (length(body)=0 and attachment_path is not null));

create table if not exists public.saved_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  message_id uuid not null references public.messages(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint saved_messages_user_message_unique unique(user_id,message_id),
  constraint saved_messages_message_conversation_fk
    foreign key(message_id,conversation_id)
    references public.messages(id,conversation_id) on delete cascade
);
create index if not exists saved_messages_user_created_idx
  on public.saved_messages(user_id,created_at desc);
alter table public.saved_messages enable row level security;
revoke all on public.saved_messages from anon,public;
grant select,insert,delete on public.saved_messages to authenticated;

drop policy if exists "users read own saved messages" on public.saved_messages;
create policy "users read own saved messages" on public.saved_messages
for select to authenticated
using (user_id=auth.uid() and public.is_active_user() and public.is_conversation_member(conversation_id));

drop policy if exists "users save messages in own chats" on public.saved_messages;
create policy "users save messages in own chats" on public.saved_messages
for insert to authenticated
with check (
  user_id=auth.uid() and public.is_active_user()
  and public.is_conversation_member(conversation_id)
  and exists (
    select 1 from public.messages m
    where m.id=saved_messages.message_id
      and m.conversation_id=saved_messages.conversation_id
  )
);

drop policy if exists "users remove own saved messages" on public.saved_messages;
create policy "users remove own saved messages" on public.saved_messages
for delete to authenticated
using (user_id=auth.uid() and public.is_active_user());

update public.conversation_members cm
set member_role='admin'
from public.conversations c
where c.id=cm.conversation_id and c.created_by=cm.user_id and c.kind='group';

create or replace function public.set_group_creator_admin()
returns trigger language plpgsql security definer set search_path=public
as $$
begin
  if exists(select 1 from public.conversations c
            where c.id=new.conversation_id and c.created_by=new.user_id and c.kind='group') then
    new.member_role:='admin';
  end if;
  return new;
end;
$$;
drop trigger if exists set_group_creator_admin_trigger on public.conversation_members;
create trigger set_group_creator_admin_trigger
before insert on public.conversation_members
for each row execute function public.set_group_creator_admin();
revoke all on function public.set_group_creator_admin() from public,anon,authenticated;

create or replace function public.manage_group_member(
  p_conversation_id uuid,p_action text,p_target_user_id uuid,p_member_role text default 'member'
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_me uuid:=auth.uid();
  v_kind public.conversation_kind;
  v_creator uuid;
  v_my_role text;
  v_target_role text;
  v_admin_count integer;
begin
  if v_me is null or not public.is_active_user() then raise exception 'Autenticazione richiesta o account non attivo'; end if;
  select c.kind,c.created_by into v_kind,v_creator from public.conversations c where c.id=p_conversation_id;
  if not found or v_kind<>'group' then raise exception 'Gruppo non trovato'; end if;
  select cm.member_role into v_my_role from public.conversation_members cm
    where cm.conversation_id=p_conversation_id and cm.user_id=v_me;
  if not found then raise exception 'Non fai parte del gruppo'; end if;
  if p_action not in ('add','remove','role') then raise exception 'Operazione non valida'; end if;

  if p_action='remove' and p_target_user_id=v_me then
    if v_my_role='admin' then
      select count(*) into v_admin_count from public.conversation_members
      where conversation_id=p_conversation_id and member_role='admin';
      if v_admin_count<=1 then raise exception 'Nomina prima un altro amministratore'; end if;
    end if;
    delete from public.conversation_members where conversation_id=p_conversation_id and user_id=v_me;
    return jsonb_build_object('success',true,'action','left');
  end if;

  if not (v_creator=v_me or v_my_role='admin' or public.is_ispettore()) then
    raise exception 'Solo un amministratore del gruppo può gestire i partecipanti';
  end if;
  if p_target_user_id is null then raise exception 'Partecipante non valido'; end if;

  if p_action='add' then
    if not exists(select 1 from public.profiles p where p.id=p_target_user_id and p.is_active and p.account_deleted_at is null) then
      raise exception 'Il partecipante non è attivo';
    end if;
    insert into public.conversation_members(conversation_id,user_id,member_role)
    values(p_conversation_id,p_target_user_id,'member')
    on conflict(conversation_id,user_id) do nothing;
    return jsonb_build_object('success',true,'action','added');
  elsif p_action='remove' then
    if p_target_user_id=v_creator then raise exception 'Non è possibile rimuovere il creatore del gruppo'; end if;
    select member_role into v_target_role from public.conversation_members
      where conversation_id=p_conversation_id and user_id=p_target_user_id;
    if not found then raise exception 'Partecipante non trovato'; end if;
    if v_target_role='admin' then
      select count(*) into v_admin_count from public.conversation_members
      where conversation_id=p_conversation_id and member_role='admin';
      if v_admin_count<=1 then raise exception 'Assegna prima un altro amministratore'; end if;
    end if;
    delete from public.conversation_members where conversation_id=p_conversation_id and user_id=p_target_user_id;
    return jsonb_build_object('success',true,'action','removed');
  else
    if p_member_role not in ('admin','member') then raise exception 'Ruolo non valido'; end if;
    select member_role into v_target_role from public.conversation_members
      where conversation_id=p_conversation_id and user_id=p_target_user_id;
    if not found then raise exception 'Partecipante non trovato'; end if;
    if v_target_role='admin' and p_member_role='member' then
      select count(*) into v_admin_count from public.conversation_members
      where conversation_id=p_conversation_id and member_role='admin';
      if v_admin_count<=1 then raise exception 'Il gruppo deve mantenere almeno un amministratore'; end if;
    end if;
    update public.conversation_members set member_role=p_member_role
    where conversation_id=p_conversation_id and user_id=p_target_user_id;
    return jsonb_build_object('success',true,'action','role_changed','role',p_member_role);
  end if;
end;
$$;
revoke all on function public.manage_group_member(uuid,text,uuid,text) from public,anon;
grant execute on function public.manage_group_member(uuid,text,uuid,text) to authenticated;

create or replace function public.set_group_posting_mode(p_conversation_id uuid,p_admins_only boolean)
returns boolean language plpgsql security definer set search_path=public
as $$
declare v_me uuid:=auth.uid(); v_creator uuid; v_role text;
begin
  if v_me is null or not public.is_active_user() then raise exception 'Accesso non autorizzato'; end if;
  select created_by into v_creator from public.conversations where id=p_conversation_id and kind='group';
  if not found then raise exception 'Gruppo non trovato'; end if;
  select member_role into v_role from public.conversation_members
    where conversation_id=p_conversation_id and user_id=v_me;
  if not found or not (v_creator=v_me or v_role='admin' or public.is_ispettore()) then
    raise exception 'Solo un amministratore può modificare i permessi di scrittura';
  end if;
  update public.conversations set only_admins_can_send=p_admins_only where id=p_conversation_id;
  return true;
end;
$$;
revoke all on function public.set_group_posting_mode(uuid,boolean) from public,anon;
grant execute on function public.set_group_posting_mode(uuid,boolean) to authenticated;

drop policy if exists "members send messages" on public.messages;
create policy "members send messages" on public.messages for insert to authenticated
with check (
  public.is_active_user() and sender_id=auth.uid()
  and public.is_conversation_member(conversation_id)
  and exists (
    select 1 from public.conversations c where c.id=messages.conversation_id
    and (c.kind<>'group' or c.only_admins_can_send=false or exists (
      select 1 from public.conversation_members cm
      where cm.conversation_id=c.id and cm.user_id=auth.uid() and cm.member_role='admin'
    ))
  )
);

drop policy if exists "ispettore create conversations" on public.conversations;
create policy "ispettore create conversations" on public.conversations
for insert to authenticated with check (public.is_ispettore() and created_by=auth.uid());

drop policy if exists "ispettore update conversations" on public.conversations;
create policy "ispettore update conversations" on public.conversations
for update to authenticated
using (public.is_ispettore() and kind='group' and (created_by=auth.uid() or public.is_conversation_member(id)))
with check (public.is_ispettore() and kind='group' and (created_by=auth.uid() or public.is_conversation_member(id)));

drop policy if exists "senders update own messages" on public.messages;
create policy "senders update own messages" on public.messages for update to authenticated
using (sender_id=auth.uid() and public.is_active_user() and public.is_conversation_member(conversation_id))
with check (sender_id=auth.uid() and public.is_active_user() and public.is_conversation_member(conversation_id));

drop policy if exists "participants read membership" on public.conversation_members;
create policy "participants read membership" on public.conversation_members for select to authenticated
using (public.is_active_user() and (user_id=auth.uid() or public.is_conversation_member(conversation_id)));

create table if not exists public.inspector_transfers (
  id uuid primary key default gen_random_uuid(),
  outgoing_user_id uuid references public.profiles(id) on delete set null,
  incoming_user_id uuid references public.profiles(id) on delete set null,
  outgoing_email text not null,
  incoming_email text not null,
  status text not null default 'invited' check(status in ('invited','accepted','completed','cancelled')),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  completed_at timestamptz
);
create unique index if not exists inspector_transfers_one_open_per_outgoing
on public.inspector_transfers(outgoing_user_id) where status in ('invited','accepted');
create unique index if not exists inspector_transfers_one_open_per_incoming
on public.inspector_transfers(incoming_user_id) where status in ('invited','accepted');
alter table public.inspector_transfers enable row level security;
revoke all on public.inspector_transfers from public,anon,authenticated;

create or replace function public.get_my_inspector_transfer()
returns table(
  transfer_id uuid,status text,outgoing_user_id uuid,incoming_user_id uuid,
  outgoing_email text,incoming_email text,pending_private_chats bigint,
  is_outgoing boolean,is_incoming boolean
)
language plpgsql stable security definer set search_path=public
as $$
declare v_me uuid:=auth.uid();
begin
  if v_me is null or not public.is_active_user() then raise exception 'Autenticazione richiesta o account non attivo'; end if;
  return query
  select t.id,t.status,t.outgoing_user_id,t.incoming_user_id,t.outgoing_email,t.incoming_email,
    case when t.outgoing_user_id=v_me then
      (select count(*) from public.conversation_members cm
       join public.conversations c on c.id=cm.conversation_id
       where cm.user_id=v_me and c.kind='direct' and cm.archived_at is null)
    else 0::bigint end,
    t.outgoing_user_id=v_me,t.incoming_user_id=v_me
  from public.inspector_transfers t
  where t.outgoing_user_id=v_me or t.incoming_user_id=v_me
  order by t.created_at desc limit 1;
end;
$$;
revoke all on function public.get_my_inspector_transfer() from public,anon;
grant execute on function public.get_my_inspector_transfer() to authenticated;

create or replace function public.accept_inspector_transfer()
returns boolean language plpgsql security definer set search_path=public
as $$
declare v_me uuid:=auth.uid();
begin
  if v_me is null or not public.is_active_user() then raise exception 'Autenticazione richiesta'; end if;
  if not exists(select 1 from public.profiles where id=v_me and role='ispettore_designato'::public.app_role and is_active) then
    raise exception 'Questo account non è un Ispettore designato';
  end if;
  update public.inspector_transfers set status='accepted',accepted_at=now()
  where incoming_user_id=v_me and status='invited';
  if not found then raise exception 'Nessun invito in attesa da accettare'; end if;
  return true;
end;
$$;
revoke all on function public.accept_inspector_transfer() from public,anon;
grant execute on function public.accept_inspector_transfer() to authenticated;

create or replace function public.complete_inspector_transfer()
returns boolean language plpgsql security definer set search_path=public
as $$
declare v_me uuid:=auth.uid(); v_transfer public.inspector_transfers%rowtype; v_pending bigint;
begin
  if v_me is null or not public.is_active_user() then raise exception 'Autenticazione richiesta'; end if;
  if not exists(select 1 from public.profiles where id=v_me and role='ispettore'::public.app_role and is_active) then
    raise exception 'Solo l’Ispettore uscente può completare il passaggio';
  end if;
  select * into v_transfer from public.inspector_transfers
  where outgoing_user_id=v_me and status='accepted' order by created_at desc limit 1 for update;
  if not found then raise exception 'Il nuovo Ispettore non ha ancora accettato l’invito'; end if;
  select count(*) into v_pending from public.conversation_members cm
  join public.conversations c on c.id=cm.conversation_id
  where cm.user_id=v_me and c.kind='direct' and cm.archived_at is null;
  if v_pending>0 then raise exception 'Prima archivia o rimuovi tutte le chat private ancora attive. Ne restano %',v_pending; end if;
  insert into public.conversation_members(conversation_id,user_id,member_role)
  select cm.conversation_id,v_transfer.incoming_user_id,cm.member_role
  from public.conversation_members cm join public.conversations c on c.id=cm.conversation_id
  where cm.user_id=v_me and c.kind='group'
  on conflict(conversation_id,user_id) do nothing;
  update public.profiles set role='ispettore'::public.app_role,is_active=true
  where id=v_transfer.incoming_user_id and role='ispettore_designato'::public.app_role
    and is_active=true and account_deleted_at is null;
  if not found then raise exception 'L’account designato non è più attivo'; end if;
  update public.inspector_transfers set status='completed',completed_at=now() where id=v_transfer.id;
  return true;
end;
$$;
revoke all on function public.complete_inspector_transfer() from public,anon;
grant execute on function public.complete_inspector_transfer() to authenticated;
