BEGIN;

DO $migration$
DECLARE
  message_id_type text;
BEGIN
  SELECT pg_catalog.format_type(attribute.atttypid, attribute.atttypmod)
    INTO message_id_type
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = 'public.messages'::pg_catalog.regclass
      AND attribute.attname = 'id'
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped;

  IF message_id_type IS NULL THEN
    RAISE EXCEPTION 'public.messages.id is required before creating message reactions';
  END IF;

  EXECUTE pg_catalog.format(
    $sql$
      CREATE TABLE IF NOT EXISTS public.message_reactions (
        message_id %s NOT NULL
          REFERENCES public.messages (id) ON DELETE CASCADE,
        user_id uuid NOT NULL
          REFERENCES auth.users (id) ON DELETE CASCADE,
        emoji text NOT NULL
          CHECK (emoji IN ('👍', '❤️', '😂', '🎉', '😮', '😢')),
        created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
        PRIMARY KEY (message_id, user_id, emoji)
      )
    $sql$,
    message_id_type
  );
END
$migration$;

ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.message_reactions FROM public, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.message_reactions TO authenticated;

DROP POLICY IF EXISTS modular_message_reactions_read ON public.message_reactions;
CREATE POLICY modular_message_reactions_read
  ON public.message_reactions
  FOR SELECT
  TO authenticated
  USING (
    public.is_registered_user()
    AND EXISTS (
      SELECT 1
      FROM public.messages AS messages
      WHERE messages.id = message_reactions.message_id
    )
  );

DROP POLICY IF EXISTS modular_message_reactions_insert_own ON public.message_reactions;
CREATE POLICY modular_message_reactions_insert_own
  ON public.message_reactions
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_registered_user()
    AND user_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.messages AS messages
      WHERE messages.id = message_reactions.message_id
        AND (
          (messages.server_id IS NULL AND messages.channel_id IS NULL)
          OR (
            messages.server_id IS NOT NULL
            AND messages.channel_id IS NOT NULL
            AND public.is_server_member(messages.server_id)
            AND public.can_view_server_channel(messages.channel_id)
            AND NOT EXISTS (
              SELECT 1
              FROM public.server_channels AS channels
              WHERE channels.id = messages.channel_id
                AND channels.is_archived
            )
          )
        )
    )
  );

DROP POLICY IF EXISTS modular_message_reactions_delete_own ON public.message_reactions;
CREATE POLICY modular_message_reactions_delete_own
  ON public.message_reactions
  FOR DELETE
  TO authenticated
  USING (
    public.is_registered_user()
    AND user_id = auth.uid()
    AND EXISTS (
      SELECT 1
      FROM public.messages AS messages
      WHERE messages.id = message_reactions.message_id
    )
  );

DO $publication$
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
      AND tablename = 'message_reactions'
  ) THEN
    ALTER PUBLICATION supabase_realtime
      ADD TABLE public.message_reactions;
  END IF;
END
$publication$;

COMMIT;
