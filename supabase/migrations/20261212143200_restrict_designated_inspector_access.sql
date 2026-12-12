-- L'account designato resta isolato fino al completamento del trasferimento.
create or replace function public.list_chat_contacts()
returns table(user_id uuid, display_name text, role public.app_role)
language plpgsql stable security definer set search_path=public
as $$
begin
  if auth.uid() is null or not public.is_active_user()
     or exists(select 1 from public.profiles me where me.id=auth.uid() and me.role='ispettore_designato'::public.app_role) then
    raise exception 'Accesso non disponibile per questo account';
  end if;
  return query
    select p.id,
      coalesce(nullif(trim(concat_ws(' ',p.nome,p.cognome)),''),nullif(p.display_name,''),'Utente'),
      p.role
    from public.profiles p
    where p.is_active=true and p.account_deleted_at is null
      and p.id<>auth.uid()
      and p.role<>'ispettore_designato'::public.app_role
    order by p.nome,p.cognome,p.display_name;
end;
$$;
revoke all on function public.list_chat_contacts() from public,anon;
grant execute on function public.list_chat_contacts() to authenticated;

create or replace function public.start_direct_conversation(p_other_user_id uuid)
returns uuid language plpgsql security definer set search_path=public
as $$
declare v_me uuid:=auth.uid(); v_id uuid; v_me_name text; v_other_name text;
begin
  if v_me is null or not public.is_active_user()
     or exists(select 1 from public.profiles me where me.id=v_me and me.role='ispettore_designato'::public.app_role) then
    raise exception 'Account non autorizzato ad avviare chat private';
  end if;
  if p_other_user_id is null or p_other_user_id=v_me then raise exception 'Destinatario non valido'; end if;
  if not exists(select 1 from public.profiles p where p.id=p_other_user_id
                and p.is_active=true and p.account_deleted_at is null
                and p.role<>'ispettore_designato'::public.app_role) then
    raise exception 'Il destinatario non è disponibile';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(
    least(v_me::text,p_other_user_id::text)||':'||greatest(v_me::text,p_other_user_id::text),0));
  select c.id into v_id
  from public.conversations c join public.conversation_members cm on cm.conversation_id=c.id
  where c.kind='direct'
  group by c.id
  having count(*)=2 and count(*) filter(where cm.user_id=v_me)=1
    and count(*) filter(where cm.user_id=p_other_user_id)=1 limit 1;
  if v_id is not null then
    update public.conversation_members set archived_at=null
    where conversation_id=v_id and user_id=v_me;
    return v_id;
  end if;
  select coalesce(nullif(trim(concat_ws(' ',nome,cognome)),''),nullif(display_name,''),'Utente')
    into v_me_name from public.profiles where id=v_me;
  select coalesce(nullif(trim(concat_ws(' ',nome,cognome)),''),nullif(display_name,''),'Utente')
    into v_other_name from public.profiles where id=p_other_user_id;
  insert into public.conversations(title,kind,created_by)
  values('Chat · '||v_me_name||' / '||v_other_name,'direct',v_me) returning id into v_id;
  insert into public.conversation_members(conversation_id,user_id) values(v_id,v_me),(v_id,p_other_user_id);
  return v_id;
end;
$$;
revoke all on function public.start_direct_conversation(uuid) from public,anon;
grant execute on function public.start_direct_conversation(uuid) to authenticated;
