DO $$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'public.profiles is missing; apply the profile table SQL first';
  END IF;
END
$$;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS display_name text,
  ADD COLUMN IF NOT EXISTS bio text,
  ADD COLUMN IF NOT EXISTS avatar_path text,
  ADD COLUMN IF NOT EXISTS created_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

UPDATE public.profiles
SET display_name = username
WHERE display_name IS NULL OR pg_catalog.btrim(display_name) = '';

UPDATE public.profiles
SET bio = ''
WHERE bio IS NULL;

UPDATE public.profiles AS profile
SET created_at = users.created_at
FROM auth.users AS users
WHERE profile.id = users.id
  AND profile.created_at IS NULL;

UPDATE public.profiles
SET created_at = now()
WHERE created_at IS NULL;

ALTER TABLE public.profiles
  ALTER COLUMN display_name SET DEFAULT '',
  ALTER COLUMN display_name SET NOT NULL,
  ALTER COLUMN bio SET DEFAULT '',
  ALTER COLUMN bio SET NOT NULL,
  ALTER COLUMN created_at SET DEFAULT now(),
  ALTER COLUMN created_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS profiles_last_seen_at_idx
  ON public.profiles (last_seen_at DESC);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.profiles'::pg_catalog.regclass
      AND conname = 'profiles_display_name_length_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_display_name_length_check
      CHECK (
        pg_catalog.char_length(pg_catalog.btrim(display_name)) BETWEEN 1 AND 32
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.profiles'::pg_catalog.regclass
      AND conname = 'profiles_bio_length_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_bio_length_check
      CHECK (pg_catalog.char_length(bio) <= 300);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.profiles'::pg_catalog.regclass
      AND conname = 'profiles_avatar_path_own_folder_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_avatar_path_own_folder_check
      CHECK (
        avatar_path IS NULL
        OR avatar_path LIKE id::text || '/%'
      );
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.is_registered_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM auth.users AS users
    WHERE users.id = auth.uid()
      AND users.is_anonymous = false
      AND users.email IS NOT NULL
  );
$function$;

REVOKE ALL ON FUNCTION public.is_registered_user()
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_registered_user()
  TO authenticated;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.profiles FROM public, anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.profiles TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
      AND policyname = 'modular_profile_read_registered'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_profile_read_registered
      ON public.profiles
      FOR SELECT
      TO authenticated
      USING (public.is_registered_user())
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
      AND policyname = 'modular_profile_read_guard'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_profile_read_guard
      ON public.profiles AS RESTRICTIVE
      FOR SELECT
      TO authenticated
      USING (public.is_registered_user())
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
      AND policyname = 'modular_profile_update_own'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_profile_update_own
      ON public.profiles
      FOR UPDATE
      TO authenticated
      USING (auth.uid() = id)
      WITH CHECK (auth.uid() = id)
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
      AND policyname = 'modular_profile_update_guard'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_profile_update_guard
      ON public.profiles AS RESTRICTIVE
      FOR UPDATE
      TO authenticated
      USING (public.is_registered_user() AND auth.uid() = id)
      WITH CHECK (public.is_registered_user() AND auth.uid() = id)
    $policy$;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  new_username text;
BEGIN
  IF NEW.is_anonymous IS TRUE THEN
    RAISE EXCEPTION 'Anonymous accounts are disabled'
      USING errcode = '42501';
  END IF;

  new_username := pg_catalog.btrim(NEW.raw_user_meta_data ->> 'username');

  IF new_username IS NULL
     OR new_username !~ '^[A-Za-z0-9_]{3,24}$' THEN
    RAISE EXCEPTION 'A valid username is required to create a profile'
      USING errcode = '22023';
  END IF;

  INSERT INTO public.profiles (id, username, display_name)
  VALUES (NEW.id, new_username, new_username)
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$function$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgname = 'modular_auth_user_profile'
      AND tgrelid = 'auth.users'::pg_catalog.regclass
      AND NOT tgisinternal
  ) THEN
    EXECUTE $trigger$
      CREATE TRIGGER modular_auth_user_profile
      AFTER INSERT ON auth.users
      FOR EACH ROW
      EXECUTE FUNCTION public.handle_new_auth_user()
    $trigger$;
  END IF;
END
$$;

REVOKE ALL ON FUNCTION public.handle_new_auth_user()
  FROM public, anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_publication
    WHERE pubname = 'supabase_realtime'
  ) THEN
    RAISE EXCEPTION 'Supabase Realtime publication does not exist';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'profiles'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.profiles;
  END IF;
END
$$;

NOTIFY pgrst, 'reload schema';
