create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null check (username ~ '^[A-Za-z0-9_]{3,24}$'),
  created_at timestamptz not null default now()
);

create unique index if not exists profiles_username_lower_unique
  on public.profiles (lower(username));

alter table public.profiles enable row level security;

revoke all on table public.profiles from public, anon, authenticated;
grant select, update on table public.profiles to authenticated;

drop policy if exists "modular_profiles_read_authenticated" on public.profiles;
create policy "modular_profiles_read_authenticated"
  on public.profiles
  for select
  to authenticated
  using (true);

drop policy if exists "modular_profiles_update_own" on public.profiles;
create policy "modular_profiles_update_own"
  on public.profiles
  for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

insert into public.profiles (id, username)
select
  users.id,
  'user_' || substr(replace(users.id::text, '-', ''), 1, 12)
from auth.users as users
on conflict (id) do nothing;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_username text;
begin
  new_username := btrim(new.raw_user_meta_data ->> 'username');

  if new_username is null or new_username !~ '^[A-Za-z0-9_]{3,24}$' then
    new_username := 'user_' || substr(replace(new.id::text, '-', ''), 1, 12);
  end if;

  insert into public.profiles (id, username)
  values (new.id, new_username);

  return new;
end;
$$;

drop trigger if exists modular_auth_user_profile on auth.users;
create trigger modular_auth_user_profile
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

revoke all on function public.handle_new_auth_user() from public, anon, authenticated;

alter table public.messages enable row level security;

revoke all on table public.messages from public, anon, authenticated;
grant select, insert on table public.messages to authenticated;

drop policy if exists "modular_messages_read_authenticated" on public.messages;
create policy "modular_messages_read_authenticated"
  on public.messages
  for select
  to authenticated
  using (true);

drop policy if exists "modular_messages_insert_own" on public.messages;
create policy "modular_messages_insert_own"
  on public.messages
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "modular_messages_read_auth_guard" on public.messages;
create policy "modular_messages_read_auth_guard"
  on public.messages
  as restrictive
  for select
  to public
  using (auth.uid() is not null);

drop policy if exists "modular_messages_insert_auth_guard" on public.messages;
create policy "modular_messages_insert_auth_guard"
  on public.messages
  as restrictive
  for insert
  to public
  with check (auth.uid() is not null and auth.uid() = user_id);

create or replace function public.set_chat_message_username()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  profile_username text;
begin
  if new.user_id is distinct from auth.uid() then
    raise exception 'Messages must belong to the signed-in user'
      using errcode = '42501';
  end if;

  select profiles.username
    into profile_username
    from public.profiles
    where profiles.id = new.user_id;

  if profile_username is null then
    raise exception 'A profile is required before sending messages'
      using errcode = '23503';
  end if;

  new.username := profile_username;
  return new;
end;
$$;

drop trigger if exists modular_message_username on public.messages;
create trigger modular_message_username
  before insert on public.messages
  for each row execute function public.set_chat_message_username();

revoke all on function public.set_chat_message_username() from public, anon, authenticated;
