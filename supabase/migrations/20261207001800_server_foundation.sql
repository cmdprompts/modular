CREATE TABLE IF NOT EXISTS public.servers (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 2 AND 80),
  description text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(description) <= 500),
  category text NOT NULL DEFAULT 'Other' CHECK (pg_catalog.char_length(category) BETWEEN 1 AND 48),
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('public', 'private')),
  discovery_enabled boolean NOT NULL DEFAULT false,
  owner_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT discovery_enabled OR visibility = 'public')
);

CREATE TABLE IF NOT EXISTS public.server_members (
  server_id uuid NOT NULL REFERENCES public.servers (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member'
    CHECK (role IN ('owner', 'admin', 'moderator', 'member')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.server_categories (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  server_id uuid NOT NULL REFERENCES public.servers (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 1 AND 60),
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (server_id, id)
);

CREATE TABLE IF NOT EXISTS public.server_channels (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  server_id uuid NOT NULL REFERENCES public.servers (id) ON DELETE CASCADE,
  category_id uuid REFERENCES public.server_categories (id) ON DELETE SET NULL,
  name text NOT NULL CHECK (name ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  channel_type text NOT NULL DEFAULT 'text'
    CHECK (channel_type IN ('text', 'announcement')),
  topic text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(topic) <= 300),
  is_private boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (server_id, id)
);

CREATE TABLE IF NOT EXISTS public.server_channel_members (
  channel_id uuid NOT NULL REFERENCES public.server_channels (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  added_by uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS server_categories_name_unique
  ON public.server_categories (server_id, pg_catalog.lower(name));

CREATE UNIQUE INDEX IF NOT EXISTS server_channels_name_unique
  ON public.server_channels (server_id, pg_catalog.lower(name));

CREATE INDEX IF NOT EXISTS servers_public_discovery_idx
  ON public.servers (category, created_at DESC)
  WHERE visibility = 'public' AND discovery_enabled = true;

CREATE INDEX IF NOT EXISTS server_members_user_idx
  ON public.server_members (user_id, joined_at DESC);

CREATE INDEX IF NOT EXISTS server_categories_order_idx
  ON public.server_categories (server_id, position, created_at);

CREATE INDEX IF NOT EXISTS server_channels_order_idx
  ON public.server_channels (server_id, category_id, position, created_at);

CREATE INDEX IF NOT EXISTS server_channel_members_user_idx
  ON public.server_channel_members (user_id, channel_id);

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS server_id uuid,
  ADD COLUMN IF NOT EXISTS channel_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.messages'::pg_catalog.regclass
      AND conname = 'messages_server_channel_pair_check'
  ) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_server_channel_pair_check
      CHECK (
        (server_id IS NULL AND channel_id IS NULL)
        OR (server_id IS NOT NULL AND channel_id IS NOT NULL)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.messages'::pg_catalog.regclass
      AND conname = 'messages_server_channel_fkey'
  ) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_server_channel_fkey
      FOREIGN KEY (server_id, channel_id)
      REFERENCES public.server_channels (server_id, id)
      ON DELETE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS messages_server_channel_created_idx
  ON public.messages (server_id, channel_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.is_server_member(p_server_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT public.is_registered_user()
    AND EXISTS (
      SELECT 1
      FROM public.server_members AS members
      WHERE members.server_id = p_server_id
        AND members.user_id = auth.uid()
    );
$function$;

CREATE OR REPLACE FUNCTION public.has_server_role(
  p_server_id uuid,
  p_roles text[]
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT public.is_registered_user()
    AND EXISTS (
      SELECT 1
      FROM public.server_members AS members
      WHERE members.server_id = p_server_id
        AND members.user_id = auth.uid()
        AND members.role = ANY (p_roles)
    );
$function$;

CREATE OR REPLACE FUNCTION public.can_view_server_channel(p_channel_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT public.is_registered_user()
    AND EXISTS (
      SELECT 1
      FROM public.server_channels AS channels
      WHERE channels.id = p_channel_id
        AND (
          (
            channels.is_private = false
            AND (
              public.is_server_member(channels.server_id)
              OR EXISTS (
                SELECT 1
                FROM public.servers AS servers
                WHERE servers.id = channels.server_id
                  AND servers.visibility = 'public'
                  AND servers.discovery_enabled = true
              )
            )
          )
          OR EXISTS (
            SELECT 1
            FROM public.server_members AS members
            WHERE members.server_id = channels.server_id
              AND members.user_id = auth.uid()
              AND (
                members.role IN ('owner', 'admin', 'moderator')
                OR EXISTS (
                  SELECT 1
                  FROM public.server_channel_members AS channel_members
                  WHERE channel_members.channel_id = channels.id
                    AND channel_members.user_id = auth.uid()
                )
              )
          )
        )
    );
$function$;

CREATE OR REPLACE FUNCTION public.add_server_owner_membership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  INSERT INTO public.server_members (server_id, user_id, role)
  VALUES (NEW.id, NEW.owner_id, 'owner')
  ON CONFLICT (server_id, user_id) DO NOTHING;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS modular_server_owner_membership ON public.servers;
CREATE TRIGGER modular_server_owner_membership
  AFTER INSERT ON public.servers
  FOR EACH ROW
  EXECUTE FUNCTION public.add_server_owner_membership();

CREATE OR REPLACE FUNCTION public.validate_server_channel_category()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.category_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM public.server_categories AS categories
       WHERE categories.id = NEW.category_id
         AND categories.server_id = NEW.server_id
     ) THEN
    RAISE EXCEPTION 'Channel category must belong to the same server'
      USING errcode = '23503';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS modular_validate_server_channel_category ON public.server_channels;
CREATE TRIGGER modular_validate_server_channel_category
  BEFORE INSERT OR UPDATE OF server_id, category_id ON public.server_channels
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_server_channel_category();

CREATE OR REPLACE FUNCTION public.create_server_with_defaults(
  p_name text,
  p_description text DEFAULT '',
  p_category text DEFAULT 'Other',
  p_visibility text DEFAULT 'private',
  p_discovery_enabled boolean DEFAULT false
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  new_server_id uuid := pg_catalog.gen_random_uuid();
  general_category_id uuid;
  community_category_id uuid;
  normalized_name text := pg_catalog.btrim(p_name);
  normalized_description text := pg_catalog.btrim(COALESCE(p_description, ''));
  normalized_category text := pg_catalog.btrim(COALESCE(p_category, 'Other'));
BEGIN
  IF NOT public.is_registered_user() THEN
    RAISE EXCEPTION 'A registered account is required to create a server'
      USING errcode = '42501';
  END IF;
  IF normalized_name IS NULL
     OR pg_catalog.char_length(normalized_name) NOT BETWEEN 2 AND 80 THEN
    RAISE EXCEPTION 'Server names must be between 2 and 80 characters'
      USING errcode = '22023';
  END IF;
  IF pg_catalog.char_length(normalized_description) > 500 THEN
    RAISE EXCEPTION 'Server descriptions must be 500 characters or fewer'
      USING errcode = '22023';
  END IF;
  IF normalized_category IS NULL
     OR pg_catalog.char_length(normalized_category) NOT BETWEEN 1 AND 48 THEN
    RAISE EXCEPTION 'Choose a server category of 1 to 48 characters'
      USING errcode = '22023';
  END IF;
  IF p_visibility NOT IN ('public', 'private') THEN
    RAISE EXCEPTION 'Server visibility must be public or private'
      USING errcode = '22023';
  END IF;

  INSERT INTO public.servers (
    id,
    name,
    description,
    category,
    visibility,
    discovery_enabled,
    owner_id
  )
  VALUES (
    new_server_id,
    normalized_name,
    normalized_description,
    normalized_category,
    p_visibility,
    COALESCE(p_discovery_enabled, false) AND p_visibility = 'public',
    auth.uid()
  );

  INSERT INTO public.server_categories (server_id, name, position)
  VALUES (new_server_id, 'General', 0)
  RETURNING id INTO general_category_id;

  INSERT INTO public.server_categories (server_id, name, position)
  VALUES (new_server_id, 'Community', 1)
  RETURNING id INTO community_category_id;

  INSERT INTO public.server_channels (
    server_id, category_id, name, channel_type, topic, position
  )
  VALUES
    (new_server_id, general_category_id, 'general', 'text', 'A place to talk.', 0),
    (new_server_id, general_category_id, 'announcements', 'announcement', 'Important updates.', 1),
    (new_server_id, community_category_id, 'introductions', 'text', 'Say hello to the community.', 0);

  RETURN new_server_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.list_discoverable_servers()
RETURNS TABLE (
  id uuid,
  name text,
  description text,
  category text,
  member_count bigint,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT
    servers.id,
    servers.name,
    servers.description,
    servers.category,
    COUNT(members.user_id),
    servers.created_at
  FROM public.servers AS servers
  LEFT JOIN public.server_members AS members
    ON members.server_id = servers.id
  WHERE public.is_registered_user()
    AND servers.visibility = 'public'
    AND servers.discovery_enabled = true
  GROUP BY servers.id
  ORDER BY COUNT(members.user_id) DESC, servers.created_at DESC;
$function$;

REVOKE ALL ON FUNCTION public.is_server_member(uuid)
  FROM public, anon;
REVOKE ALL ON FUNCTION public.has_server_role(uuid, text[])
  FROM public, anon;
REVOKE ALL ON FUNCTION public.can_view_server_channel(uuid)
  FROM public, anon;
REVOKE ALL ON FUNCTION public.add_server_owner_membership()
  FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_server_channel_category()
  FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_server_with_defaults(text, text, text, text, boolean)
  FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.list_discoverable_servers()
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_server_member(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_server_role(uuid, text[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_view_server_channel(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_server_with_defaults(text, text, text, text, boolean)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_discoverable_servers() TO authenticated;

ALTER TABLE public.servers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.server_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.server_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.server_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.server_channel_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.servers, public.server_members,
  public.server_categories, public.server_channels,
  public.server_channel_members
  FROM public, anon, authenticated;

GRANT SELECT, INSERT, DELETE ON TABLE public.servers TO authenticated;
GRANT UPDATE (
  name, description, category, visibility, discovery_enabled,
  updated_at
) ON TABLE public.servers TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.server_members TO authenticated;
GRANT UPDATE (role) ON TABLE public.server_members TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.server_categories TO authenticated;
GRANT UPDATE (name, position) ON TABLE public.server_categories TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.server_channels TO authenticated;
GRANT UPDATE (
  category_id, name, channel_type, topic, is_private, position
) ON TABLE public.server_channels TO authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.server_channel_members TO authenticated;

DROP POLICY IF EXISTS modular_servers_read_access ON public.servers;
CREATE POLICY modular_servers_read_access
  ON public.servers
  FOR SELECT
  TO authenticated
  USING (
    public.is_registered_user()
    AND (
      (visibility = 'public' AND discovery_enabled = true)
      OR public.is_server_member(id)
    )
  );

DROP POLICY IF EXISTS modular_servers_create_own ON public.servers;
CREATE POLICY modular_servers_create_own
  ON public.servers
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_registered_user()
    AND owner_id = auth.uid()
  );

DROP POLICY IF EXISTS modular_servers_update_managers ON public.servers;
CREATE POLICY modular_servers_update_managers
  ON public.servers
  FOR UPDATE
  TO authenticated
  USING (public.has_server_role(id, ARRAY['owner', 'admin']::text[]))
  WITH CHECK (public.has_server_role(id, ARRAY['owner', 'admin']::text[]));

DROP POLICY IF EXISTS modular_servers_delete_owner ON public.servers;
CREATE POLICY modular_servers_delete_owner
  ON public.servers
  FOR DELETE
  TO authenticated
  USING (public.has_server_role(id, ARRAY['owner']::text[]));

DROP POLICY IF EXISTS modular_server_members_read ON public.server_members;
CREATE POLICY modular_server_members_read
  ON public.server_members
  FOR SELECT
  TO authenticated
  USING (
    public.is_registered_user()
    AND (user_id = auth.uid() OR public.is_server_member(server_id))
  );

DROP POLICY IF EXISTS modular_server_members_join_public ON public.server_members;
CREATE POLICY modular_server_members_join_public
  ON public.server_members
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_registered_user()
    AND user_id = auth.uid()
    AND role = 'member'
    AND EXISTS (
      SELECT 1
      FROM public.servers AS servers
      WHERE servers.id = server_id
        AND servers.visibility = 'public'
        AND servers.discovery_enabled = true
    )
  );

DROP POLICY IF EXISTS modular_server_members_update_managers ON public.server_members;
CREATE POLICY modular_server_members_update_managers
  ON public.server_members
  FOR UPDATE
  TO authenticated
  USING (
    public.has_server_role(server_id, ARRAY['owner', 'admin']::text[])
    AND user_id <> auth.uid()
    AND role <> 'owner'
  )
  WITH CHECK (
    public.has_server_role(server_id, ARRAY['owner', 'admin']::text[])
    AND user_id <> auth.uid()
    AND role IN ('member', 'moderator', 'admin')
  );

DROP POLICY IF EXISTS modular_server_members_leave_or_remove ON public.server_members;
CREATE POLICY modular_server_members_leave_or_remove
  ON public.server_members
  FOR DELETE
  TO authenticated
  USING (
    (user_id = auth.uid() AND role <> 'owner')
    OR (
      public.has_server_role(server_id, ARRAY['owner', 'admin']::text[])
      AND user_id <> auth.uid()
      AND role <> 'owner'
    )
  );

DROP POLICY IF EXISTS modular_server_categories_read ON public.server_categories;
CREATE POLICY modular_server_categories_read
  ON public.server_categories
  FOR SELECT
  TO authenticated
  USING (
    public.is_registered_user()
    AND (
      public.is_server_member(server_id)
      OR EXISTS (
        SELECT 1
        FROM public.servers AS servers
        WHERE servers.id = server_id
          AND servers.visibility = 'public'
          AND servers.discovery_enabled = true
      )
    )
  );

DROP POLICY IF EXISTS modular_server_categories_manage ON public.server_categories;
CREATE POLICY modular_server_categories_manage
  ON public.server_categories
  FOR ALL
  TO authenticated
  USING (public.has_server_role(server_id, ARRAY['owner', 'admin', 'moderator']::text[]))
  WITH CHECK (public.has_server_role(server_id, ARRAY['owner', 'admin', 'moderator']::text[]));

DROP POLICY IF EXISTS modular_server_channels_read ON public.server_channels;
CREATE POLICY modular_server_channels_read
  ON public.server_channels
  FOR SELECT
  TO authenticated
  USING (public.can_view_server_channel(id));

DROP POLICY IF EXISTS modular_server_channels_manage ON public.server_channels;
CREATE POLICY modular_server_channels_manage
  ON public.server_channels
  FOR ALL
  TO authenticated
  USING (public.has_server_role(server_id, ARRAY['owner', 'admin', 'moderator']::text[]))
  WITH CHECK (public.has_server_role(server_id, ARRAY['owner', 'admin', 'moderator']::text[]));

DROP POLICY IF EXISTS modular_private_channel_members_read ON public.server_channel_members;
CREATE POLICY modular_private_channel_members_read
  ON public.server_channel_members
  FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.server_channels AS channels
      WHERE channels.id = channel_id
        AND public.has_server_role(
          channels.server_id,
          ARRAY['owner', 'admin', 'moderator']::text[]
        )
    )
  );

DROP POLICY IF EXISTS modular_private_channel_members_manage ON public.server_channel_members;
CREATE POLICY modular_private_channel_members_manage
  ON public.server_channel_members
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.server_channels AS channels
      WHERE channels.id = channel_id
        AND public.has_server_role(
          channels.server_id,
          ARRAY['owner', 'admin', 'moderator']::text[]
        )
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.server_channels AS channels
      WHERE channels.id = channel_id
        AND public.has_server_role(
          channels.server_id,
          ARRAY['owner', 'admin', 'moderator']::text[]
        )
    )
    AND EXISTS (
      SELECT 1
      FROM public.server_members AS members
      WHERE members.server_id = (
        SELECT channels.server_id
        FROM public.server_channels AS channels
        WHERE channels.id = channel_id
      )
        AND members.user_id = server_channel_members.user_id
    )
    AND added_by = auth.uid()
  );

DROP POLICY IF EXISTS modular_messages_server_scope_read ON public.messages;
CREATE POLICY modular_messages_server_scope_read
  ON public.messages
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    (server_id IS NULL AND channel_id IS NULL)
    OR (
      server_id IS NOT NULL
      AND channel_id IS NOT NULL
      AND public.is_server_member(server_id)
      AND public.can_view_server_channel(channel_id)
    )
  );

DROP POLICY IF EXISTS modular_messages_server_scope_insert ON public.messages;
CREATE POLICY modular_messages_server_scope_insert
  ON public.messages
  AS RESTRICTIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (server_id IS NULL AND channel_id IS NULL)
    OR (
      server_id IS NOT NULL
      AND channel_id IS NOT NULL
      AND public.is_server_member(server_id)
      AND public.can_view_server_channel(channel_id)
    )
  );

DO $$
DECLARE
  table_name text;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_publication
    WHERE pubname = 'supabase_realtime'
  ) THEN
    RAISE EXCEPTION 'Supabase Realtime publication does not exist';
  END IF;

  FOREACH table_name IN ARRAY ARRAY[
    'servers',
    'server_members',
    'server_categories',
    'server_channels',
    'server_channel_members'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = table_name
    ) THEN
      EXECUTE pg_catalog.format(
        'ALTER PUBLICATION supabase_realtime ADD TABLE public.%I',
        table_name
      );
    END IF;
  END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';
