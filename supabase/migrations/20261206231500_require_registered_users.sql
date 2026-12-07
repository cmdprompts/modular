create or replace function public.is_registered_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.users as users
    where users.id = auth.uid()
      and users.is_anonymous = false
      and users.email is not null
  );
$$;

revoke all on function public.is_registered_user() from public, anon, authenticated;
grant execute on function public.is_registered_user() to anon, authenticated;

insert into public.profiles (id, username)
select
  users.id,
  'user_' || substr(replace(users.id::text, '-', ''), 1, 12)
from auth.users as users
where users.is_anonymous = false
  and users.email is not null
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
  if new.is_anonymous then
    raise exception 'Anonymous accounts are disabled'
      using errcode = '42501';
  end if;

  new_username := btrim(new.raw_user_meta_data ->> 'username');

  if new_username is null or new_username !~ '^[A-Za-z0-9_]{3,24}$' then
    new_username := 'user_' || substr(replace(new.id::text, '-', ''), 1, 12);
  end if;

  insert into public.profiles (id, username)
  values (new.id, new_username);

  return new;
end;
$$;

revoke all on function public.handle_new_auth_user() from public, anon, authenticated;

drop policy if exists "modular_profiles_registered_user_guard" on public.profiles;
create policy "modular_profiles_registered_user_guard"
  on public.profiles
  as restrictive
  for all
  to public
  using (public.is_registered_user())
  with check (public.is_registered_user());

drop policy if exists "modular_messages_read_auth_guard" on public.messages;
create policy "modular_messages_read_auth_guard"
  on public.messages
  as restrictive
  for select
  to public
  using (public.is_registered_user());

drop policy if exists "modular_messages_insert_auth_guard" on public.messages;
create policy "modular_messages_insert_auth_guard"
  on public.messages
  as restrictive
  for insert
  to public
  with check (public.is_registered_user() and auth.uid() = user_id);

create or replace function public.set_chat_message_username()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  profile_username text;
begin
  if not public.is_registered_user() or new.user_id is distinct from auth.uid() then
    raise exception 'Messages require a registered signed-in user'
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

revoke all on function public.set_chat_message_username() from public, anon, authenticated;
