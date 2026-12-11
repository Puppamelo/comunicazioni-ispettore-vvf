-- Schema iniziale. Eseguire in un progetto Supabase nuovo.
create extension if not exists pgcrypto;

create type public.app_role as enum ('ispettore','comandante');
create type public.conversation_kind as enum ('direct','group');

create table public.corpi (
  id uuid primary key default gen_random_uuid(),
  nome text not null unique,
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null,
  role public.app_role not null default 'comandante',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.profile_corpi (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  corpo_id uuid not null references public.corpi(id) on delete cascade,
  primary key(profile_id,corpo_id)
);

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  kind public.conversation_kind not null,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.conversation_members (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key(conversation_id,user_id)
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null default auth.uid() references public.profiles(id),
  body text not null check(length(body) between 1 and 4000),
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create table public.official_notices (
  id uuid primary key default gen_random_uuid(),
  title text not null check(length(title) between 1 and 180),
  body text not null,
  created_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now()
);

create table public.notice_reads (
  notice_id uuid not null references public.official_notices(id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key(notice_id,user_id)
);

create or replace function public.is_ispettore()
returns boolean language sql stable security definer set search_path=public
as $$ select exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='ispettore' and p.is_active) $$;

create or replace function public.is_active_user()
returns boolean language sql stable security definer set search_path=public
as $$ select exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_active) $$;

create or replace function public.is_conversation_member(cid uuid)
returns boolean language sql stable security definer set search_path=public
as $$ select exists(select 1 from public.conversation_members cm where cm.conversation_id=cid and cm.user_id=auth.uid()) $$;

alter table public.profiles enable row level security;
alter table public.corpi enable row level security;
alter table public.profile_corpi enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;
alter table public.official_notices enable row level security;
alter table public.notice_reads enable row level security;

create policy "profiles self or ispettore read" on public.profiles for select using (id=auth.uid() or public.is_ispettore());
create policy "ispettore manage profiles" on public.profiles for all using (public.is_ispettore()) with check (public.is_ispettore());
create policy "active users read corpi" on public.corpi for select using (public.is_active_user());
create policy "ispettore manage corpi" on public.corpi for all using (public.is_ispettore()) with check (public.is_ispettore());
create policy "users read own corps mapping" on public.profile_corpi for select using (profile_id=auth.uid() or public.is_ispettore());
create policy "ispettore manage corps mapping" on public.profile_corpi for all using (public.is_ispettore()) with check (public.is_ispettore());

create policy "members read conversations" on public.conversations for select using (public.is_active_user() and (public.is_ispettore() or public.is_conversation_member(id)));
create policy "ispettore create conversations" on public.conversations for insert with check (public.is_ispettore() and created_by=auth.uid());
create policy "ispettore update conversations" on public.conversations for update using (public.is_ispettore()) with check (public.is_ispettore());
create policy "members see membership" on public.conversation_members for select using (user_id=auth.uid() or public.is_ispettore());
create policy "ispettore manage membership" on public.conversation_members for all using (public.is_ispettore()) with check (public.is_ispettore());

create policy "conversation members read messages" on public.messages for select using (public.is_active_user() and (public.is_ispettore() or public.is_conversation_member(conversation_id)));
create policy "members send messages" on public.messages for insert with check (public.is_active_user() and sender_id=auth.uid() and public.is_conversation_member(conversation_id));
create policy "sender or ispettore update messages" on public.messages for update using (sender_id=auth.uid() or public.is_ispettore()) with check (sender_id=auth.uid() or public.is_ispettore());

create policy "active users read notices" on public.official_notices for select using (public.is_active_user());
create policy "ispettore publish notices" on public.official_notices for insert with check (public.is_ispettore() and created_by=auth.uid());
create policy "users read own notice receipts" on public.notice_reads for select using (user_id=auth.uid() or public.is_ispettore());
create policy "users mark own notice read" on public.notice_reads for insert with check (user_id=auth.uid() and public.is_active_user());

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('documenti','documenti',false,20971520,array['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','image/jpeg','image/png'])
on conflict(id) do nothing;

create policy "active users list documents" on storage.objects for select using (bucket_id='documenti' and public.is_active_user());
create policy "active users upload documents" on storage.objects for insert with check (bucket_id='documenti' and public.is_active_user() and (storage.foldername(name))[1]=auth.uid()::text);
create policy "owner or ispettore delete documents" on storage.objects for delete using (bucket_id='documenti' and (owner_id=auth.uid()::text or public.is_ispettore()));

-- Creare il primo profilo ispettore DOPO aver creato il relativo utente in Auth:
-- insert into public.profiles(id,display_name,role) values ('UUID_AUTH','Nome Ispettore','ispettore');
