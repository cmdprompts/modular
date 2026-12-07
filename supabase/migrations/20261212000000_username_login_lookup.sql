BEGIN;

CREATE OR REPLACE FUNCTION public.lookup_user_id_for_username_login(candidate_username text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT profile.id
  FROM public.profiles AS profile
  WHERE pg_catalog.lower(profile.username)
    = pg_catalog.lower(pg_catalog.btrim(candidate_username))
  LIMIT 1
$function$;

REVOKE ALL ON FUNCTION public.lookup_user_id_for_username_login(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_user_id_for_username_login(text)
  TO service_role;

COMMIT;
