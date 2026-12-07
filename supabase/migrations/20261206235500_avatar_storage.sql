INSERT INTO storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
VALUES (
  'modular-avatars',
  'modular-avatars',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']::text[]
)
ON CONFLICT (id) DO UPDATE
SET
  name = EXCLUDED.name,
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DO $$
DECLARE
  storage_rls_enabled boolean;
BEGIN
  SELECT relation.relrowsecurity
    INTO storage_rls_enabled
    FROM pg_catalog.pg_class AS relation
    WHERE relation.oid = 'storage.objects'::pg_catalog.regclass;

  IF storage_rls_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION
      'RLS is not enabled for storage.objects. Enable it from Supabase Storage settings before applying avatar policies.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'modular_avatar_objects_select_guard_20261206'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_avatar_objects_select_guard_20261206
      ON storage.objects AS RESTRICTIVE
      FOR SELECT
      TO public
      USING (
        bucket_id <> 'modular-avatars'
        OR (
          auth.uid() IS NOT NULL
          AND (auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
          AND auth.jwt() ->> 'email' IS NOT NULL
        )
      )
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'modular_avatar_objects_insert_guard_20261206'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_avatar_objects_insert_guard_20261206
      ON storage.objects AS RESTRICTIVE
      FOR INSERT
      TO public
      WITH CHECK (
        bucket_id <> 'modular-avatars'
        OR (
          auth.uid() IS NOT NULL
          AND (auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
          AND auth.jwt() ->> 'email' IS NOT NULL
          AND (storage.foldername(name))[1] = auth.uid()::text
        )
      )
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'modular_avatar_objects_update_guard_20261206'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_avatar_objects_update_guard_20261206
      ON storage.objects AS RESTRICTIVE
      FOR UPDATE
      TO public
      USING (
        bucket_id <> 'modular-avatars'
        OR (
          auth.uid() IS NOT NULL
          AND (auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
          AND auth.jwt() ->> 'email' IS NOT NULL
          AND (storage.foldername(name))[1] = auth.uid()::text
        )
      )
      WITH CHECK (
        bucket_id <> 'modular-avatars'
        OR (
          auth.uid() IS NOT NULL
          AND (auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
          AND auth.jwt() ->> 'email' IS NOT NULL
          AND (storage.foldername(name))[1] = auth.uid()::text
        )
      )
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'modular_avatar_objects_delete_guard_20261206'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_avatar_objects_delete_guard_20261206
      ON storage.objects AS RESTRICTIVE
      FOR DELETE
      TO public
      USING (
        bucket_id <> 'modular-avatars'
        OR (
          auth.uid() IS NOT NULL
          AND (auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
          AND auth.jwt() ->> 'email' IS NOT NULL
          AND (storage.foldername(name))[1] = auth.uid()::text
        )
      )
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'modular_avatar_objects_select_registered_20261206'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_avatar_objects_select_registered_20261206
      ON storage.objects
      FOR SELECT
      TO authenticated
      USING (
        bucket_id = 'modular-avatars'
        AND public.is_registered_user()
      )
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'modular_avatar_objects_insert_own_20261206'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_avatar_objects_insert_own_20261206
      ON storage.objects
      FOR INSERT
      TO authenticated
      WITH CHECK (
        bucket_id = 'modular-avatars'
        AND public.is_registered_user()
        AND (storage.foldername(name))[1] = auth.uid()::text
      )
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'modular_avatar_objects_update_own_20261206'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_avatar_objects_update_own_20261206
      ON storage.objects
      FOR UPDATE
      TO authenticated
      USING (
        bucket_id = 'modular-avatars'
        AND public.is_registered_user()
        AND (storage.foldername(name))[1] = auth.uid()::text
      )
      WITH CHECK (
        bucket_id = 'modular-avatars'
        AND public.is_registered_user()
        AND (storage.foldername(name))[1] = auth.uid()::text
      )
    $policy$;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'storage'
      AND tablename = 'objects'
      AND policyname = 'modular_avatar_objects_delete_own_20261206'
  ) THEN
    EXECUTE $policy$
      CREATE POLICY modular_avatar_objects_delete_own_20261206
      ON storage.objects
      FOR DELETE
      TO authenticated
      USING (
        bucket_id = 'modular-avatars'
        AND public.is_registered_user()
        AND (storage.foldername(name))[1] = auth.uid()::text
      )
    $policy$;
  END IF;
END
$$;
