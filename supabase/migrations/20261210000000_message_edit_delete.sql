BEGIN;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS edited_at timestamptz;

CREATE OR REPLACE FUNCTION public.stamp_message_edit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.content IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(NEW.content)) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'Messages must contain between 1 and 2000 characters'
      USING errcode = '22023';
  END IF;

  NEW.edited_at := pg_catalog.now();
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.stamp_message_edit() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS modular_message_edit_timestamp ON public.messages;
CREATE TRIGGER modular_message_edit_timestamp
  BEFORE UPDATE OF content ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.stamp_message_edit();

REVOKE UPDATE, DELETE ON TABLE public.messages FROM public, anon, authenticated;
DO $column_privileges$
DECLARE
  column_name text;
BEGIN
  FOR column_name IN
    SELECT attribute.attname
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = 'public.messages'::pg_catalog.regclass
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped
  LOOP
    EXECUTE pg_catalog.format(
      'REVOKE UPDATE (%I) ON TABLE public.messages FROM public, anon, authenticated',
      column_name
    );
  END LOOP;
END
$column_privileges$;
GRANT UPDATE (content) ON TABLE public.messages TO authenticated;
GRANT DELETE ON TABLE public.messages TO authenticated;

DROP POLICY IF EXISTS modular_messages_update_own ON public.messages;
CREATE POLICY modular_messages_update_own
  ON public.messages
  AS PERMISSIVE
  FOR UPDATE
  TO authenticated
  USING (public.is_registered_user() AND auth.uid() = user_id)
  WITH CHECK (public.is_registered_user() AND auth.uid() = user_id);

DROP POLICY IF EXISTS modular_messages_update_scope_guard ON public.messages;
CREATE POLICY modular_messages_update_scope_guard
  ON public.messages
  AS RESTRICTIVE
  FOR UPDATE
  TO authenticated
  USING (
    public.is_registered_user()
    AND auth.uid() = user_id
    AND (
      (server_id IS NULL AND channel_id IS NULL)
      OR (
        server_id IS NOT NULL
        AND channel_id IS NOT NULL
        AND public.is_server_member(server_id)
        AND public.can_view_server_channel(channel_id)
        AND NOT EXISTS (
          SELECT 1
          FROM public.server_channels AS channels
          WHERE channels.id = messages.channel_id
            AND channels.is_archived
        )
      )
    )
  )
  WITH CHECK (
    public.is_registered_user()
    AND auth.uid() = user_id
    AND (
      (server_id IS NULL AND channel_id IS NULL)
      OR (
        server_id IS NOT NULL
        AND channel_id IS NOT NULL
        AND public.is_server_member(server_id)
        AND public.can_view_server_channel(channel_id)
        AND NOT EXISTS (
          SELECT 1
          FROM public.server_channels AS channels
          WHERE channels.id = messages.channel_id
            AND channels.is_archived
        )
      )
    )
  );

DROP POLICY IF EXISTS modular_messages_delete_own ON public.messages;
CREATE POLICY modular_messages_delete_own
  ON public.messages
  AS PERMISSIVE
  FOR DELETE
  TO authenticated
  USING (public.is_registered_user() AND auth.uid() = user_id);

DROP POLICY IF EXISTS modular_messages_delete_scope_guard ON public.messages;
CREATE POLICY modular_messages_delete_scope_guard
  ON public.messages
  AS RESTRICTIVE
  FOR DELETE
  TO authenticated
  USING (
    public.is_registered_user()
    AND auth.uid() = user_id
    AND (
      (server_id IS NULL AND channel_id IS NULL)
      OR (
        server_id IS NOT NULL
        AND channel_id IS NOT NULL
        AND public.is_server_member(server_id)
        AND public.can_view_server_channel(channel_id)
        AND NOT EXISTS (
          SELECT 1
          FROM public.server_channels AS channels
          WHERE channels.id = messages.channel_id
            AND channels.is_archived
        )
      )
    )
  );

COMMIT;
