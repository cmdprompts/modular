DO $$
BEGIN
  IF pg_catalog.to_regclass('public.servers') IS NULL
     OR pg_catalog.to_regclass('public.server_members') IS NULL
     OR pg_catalog.to_regclass('public.server_channels') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute
       WHERE attrelid = 'public.servers'::pg_catalog.regclass
         AND attname = 'is_official' AND NOT attisdropped
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute
       WHERE attrelid = 'public.server_channels'::pg_catalog.regclass
         AND attname = 'is_archived' AND NOT attisdropped
     ) THEN
    RAISE EXCEPTION
      'Apply 20261207001800_server_foundation.sql and 20261208000000_owner_bug_reporting.sql before this migration';
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.server_roles (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  server_id uuid NOT NULL REFERENCES public.servers (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(name)) BETWEEN 1 AND 48),
  description text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(description) <= 240),
  color text NOT NULL DEFAULT '#8b8fa8' CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (pg_catalog.jsonb_typeof(permissions) = 'object'),
  system_key text CHECK (system_key IN ('member', 'moderator', 'admin')),
  is_default boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (server_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS server_roles_name_unique
  ON public.server_roles (server_id, pg_catalog.lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS server_roles_system_key_unique
  ON public.server_roles (server_id, system_key)
  WHERE system_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS server_roles_default_unique
  ON public.server_roles (server_id)
  WHERE is_default;
CREATE INDEX IF NOT EXISTS server_roles_order_idx
  ON public.server_roles (server_id, position DESC, created_at);

CREATE TABLE IF NOT EXISTS public.server_member_roles (
  server_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role_id uuid NOT NULL,
  assigned_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, user_id, role_id),
  FOREIGN KEY (server_id, user_id)
    REFERENCES public.server_members (server_id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (server_id, role_id)
    REFERENCES public.server_roles (server_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS server_member_roles_user_idx
  ON public.server_member_roles (server_id, user_id);

CREATE TABLE IF NOT EXISTS public.server_invites (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  server_id uuid NOT NULL REFERENCES public.servers (id) ON DELETE CASCADE,
  token uuid NOT NULL UNIQUE DEFAULT pg_catalog.gen_random_uuid(),
  created_by uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  max_uses integer CHECK (max_uses IS NULL OR max_uses BETWEEN 1 AND 5000),
  use_count integer NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  revoked_at timestamptz,
  CHECK (expires_at IS NULL OR expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS server_invites_server_idx
  ON public.server_invites (server_id, created_at DESC);

ALTER TABLE public.server_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.server_member_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.server_invites ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.server_roles, public.server_member_roles, public.server_invites
  FROM public, anon, authenticated;
GRANT SELECT ON TABLE public.server_roles, public.server_member_roles TO authenticated;

CREATE OR REPLACE FUNCTION public.has_server_permission(
  p_server_id uuid,
  p_permission text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT public.is_registered_user()
    AND (
      EXISTS (
        SELECT 1
        FROM public.servers AS servers
        WHERE servers.id = p_server_id
          AND servers.owner_id = auth.uid()
      )
      OR (
        EXISTS (
          SELECT 1
          FROM public.server_member_roles AS assignments
          JOIN public.server_roles AS roles
            ON roles.server_id = assignments.server_id
           AND roles.id = assignments.role_id
          WHERE assignments.server_id = p_server_id
            AND assignments.user_id = auth.uid()
            AND roles.permissions ->> p_permission = 'true'
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.server_member_roles AS assignments
          JOIN public.server_roles AS roles
            ON roles.server_id = assignments.server_id
           AND roles.id = assignments.role_id
          WHERE assignments.server_id = p_server_id
            AND assignments.user_id = auth.uid()
            AND roles.permissions ->> p_permission = 'false'
        )
      )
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
    AND (
      ('owner' = ANY (p_roles) AND EXISTS (
        SELECT 1
        FROM public.servers AS servers
        WHERE servers.id = p_server_id
          AND servers.owner_id = auth.uid()
      ))
      OR EXISTS (
        SELECT 1
        FROM public.server_member_roles AS assignments
        JOIN public.server_roles AS roles
          ON roles.server_id = assignments.server_id
         AND roles.id = assignments.role_id
        WHERE assignments.server_id = p_server_id
          AND assignments.user_id = auth.uid()
          AND roles.system_key = ANY (p_roles)
      )
    );
$function$;

CREATE OR REPLACE FUNCTION public.server_member_top_role_position(
  p_server_id uuid,
  p_user_id uuid
)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM public.servers AS servers
      WHERE servers.id = p_server_id AND servers.owner_id = p_user_id
    ) THEN 2147483647
    ELSE COALESCE((
      SELECT pg_catalog.max(roles.position)
      FROM public.server_member_roles AS assignments
      JOIN public.server_roles AS roles
        ON roles.server_id = assignments.server_id
       AND roles.id = assignments.role_id
      WHERE assignments.server_id = p_server_id
        AND assignments.user_id = p_user_id
    ), 0)
  END;
$function$;

CREATE OR REPLACE FUNCTION public.can_manage_server_member(
  p_server_id uuid,
  p_target_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT public.is_registered_user()
    AND p_target_user_id <> auth.uid()
    AND NOT EXISTS (
      SELECT 1 FROM public.servers AS servers
      WHERE servers.id = p_server_id AND servers.owner_id = p_target_user_id
    )
    AND public.has_server_permission(p_server_id, 'members.manage')
    AND public.server_member_top_role_position(p_server_id, auth.uid())
        > public.server_member_top_role_position(p_server_id, p_target_user_id);
$function$;

CREATE OR REPLACE FUNCTION public.get_my_server_permissions(p_server_id uuid)
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM public.servers AS servers
      WHERE servers.id = p_server_id AND servers.owner_id = auth.uid()
    ) THEN ARRAY[
      'server.manage', 'members.manage', 'members.roles.manage',
      'channels.manage', 'channels.private.manage',
      'invites.create', 'invites.manage'
    ]::text[]
    ELSE COALESCE((
      SELECT pg_catalog.array_agg(permission_key.permission ORDER BY permission_key.permission)
      FROM pg_catalog.unnest(ARRAY[
        'server.manage', 'members.manage', 'members.roles.manage',
        'channels.manage', 'channels.private.manage',
        'invites.create', 'invites.manage'
      ]::text[]) AS permission_key(permission)
      WHERE public.has_server_permission(p_server_id, permission_key.permission)
    ), ARRAY[]::text[])
  END
  WHERE public.is_registered_user()
    AND public.is_server_member(p_server_id);
$function$;

CREATE OR REPLACE FUNCTION public.seed_server_roles(p_server_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  default_role_id uuid;
BEGIN
  INSERT INTO public.server_roles (
    server_id, name, description, color, position, permissions, system_key, is_default
  )
  VALUES
    (p_server_id, 'Member', 'Default access for server members.', '#8b8fa8', 0, '{}'::jsonb, 'member', true),
    (p_server_id, 'Moderator', 'Helps keep channels organized.', '#43b581', 50,
      '{"channels.manage":true,"channels.private.manage":true}'::jsonb, 'moderator', false),
    (p_server_id, 'Administrator', 'Manages this server and its members.', '#edb64b', 100,
      '{"server.manage":true,"members.manage":true,"members.roles.manage":true,"channels.manage":true,"channels.private.manage":true,"invites.create":true,"invites.manage":true}'::jsonb,
      'admin', false)
  ON CONFLICT (server_id, system_key) WHERE system_key IS NOT NULL DO NOTHING;

  SELECT roles.id INTO default_role_id
  FROM public.server_roles AS roles
  WHERE roles.server_id = p_server_id AND roles.is_default;

  INSERT INTO public.server_member_roles (server_id, user_id, role_id)
  SELECT members.server_id, members.user_id, default_role_id
  FROM public.server_members AS members
  WHERE members.server_id = p_server_id
    AND default_role_id IS NOT NULL
  ON CONFLICT DO NOTHING;

  INSERT INTO public.server_member_roles (server_id, user_id, role_id)
  SELECT members.server_id, members.user_id, roles.id
  FROM public.server_members AS members
  JOIN public.server_roles AS roles
    ON roles.server_id = members.server_id
   AND roles.system_key = members.role
  WHERE members.server_id = p_server_id
    AND members.role IN ('admin', 'moderator')
  ON CONFLICT DO NOTHING;
END;
$function$;

CREATE OR REPLACE FUNCTION public.seed_server_roles_after_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM public.seed_server_roles(NEW.id);
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS modular_server_seed_roles ON public.servers;
CREATE TRIGGER modular_server_seed_roles
  AFTER INSERT ON public.servers
  FOR EACH ROW
  EXECUTE FUNCTION public.seed_server_roles_after_insert();

CREATE OR REPLACE FUNCTION public.assign_default_server_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  default_role_id uuid;
  system_role_id uuid;
BEGIN
  SELECT roles.id INTO default_role_id
  FROM public.server_roles AS roles
  WHERE roles.server_id = NEW.server_id AND roles.is_default;

  IF default_role_id IS NOT NULL THEN
    INSERT INTO public.server_member_roles (server_id, user_id, role_id)
    VALUES (NEW.server_id, NEW.user_id, default_role_id)
    ON CONFLICT DO NOTHING;
  END IF;

  IF NEW.role IN ('admin', 'moderator') THEN
    SELECT roles.id INTO system_role_id
    FROM public.server_roles AS roles
    WHERE roles.server_id = NEW.server_id AND roles.system_key = NEW.role;
    IF system_role_id IS NOT NULL THEN
      INSERT INTO public.server_member_roles (server_id, user_id, role_id)
      VALUES (NEW.server_id, NEW.user_id, system_role_id)
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.sync_legacy_server_member_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  role_id_to_remove uuid;
  role_id_to_add uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.role IS DISTINCT FROM OLD.role THEN
    DELETE FROM public.server_member_roles AS assignments
    USING public.server_roles AS roles
    WHERE assignments.server_id = NEW.server_id
      AND assignments.user_id = NEW.user_id
      AND assignments.role_id = roles.id
      AND roles.server_id = NEW.server_id
      AND roles.system_key IN ('admin', 'moderator');
  END IF;

  IF NEW.role IN ('admin', 'moderator') THEN
    SELECT roles.id INTO role_id_to_add
    FROM public.server_roles AS roles
    WHERE roles.server_id = NEW.server_id AND roles.system_key = NEW.role;
    IF role_id_to_add IS NOT NULL THEN
      INSERT INTO public.server_member_roles (server_id, user_id, role_id)
      VALUES (NEW.server_id, NEW.user_id, role_id_to_add)
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS modular_server_member_default_role ON public.server_members;
CREATE TRIGGER modular_server_member_default_role
  AFTER INSERT ON public.server_members
  FOR EACH ROW
  EXECUTE FUNCTION public.assign_default_server_role();
DROP TRIGGER IF EXISTS modular_server_member_role_sync ON public.server_members;
CREATE TRIGGER modular_server_member_role_sync
  AFTER UPDATE OF role ON public.server_members
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_legacy_server_member_role();

DO $$
DECLARE
  server_row record;
BEGIN
  FOR server_row IN SELECT servers.id FROM public.servers AS servers LOOP
    PERFORM public.seed_server_roles(server_row.id);
  END LOOP;
END
$$;

CREATE OR REPLACE FUNCTION public.create_server_role(
  p_server_id uuid,
  p_name text,
  p_description text,
  p_color text,
  p_permissions jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  actor_position integer;
  new_position integer;
  new_role_id uuid;
  permission_item record;
BEGIN
  PERFORM 1 FROM public.servers AS servers
  WHERE servers.id = p_server_id
  FOR UPDATE;
  IF NOT public.is_registered_user()
     OR NOT public.has_server_permission(p_server_id, 'members.roles.manage') THEN
    RAISE EXCEPTION 'You do not have permission to create roles in this server'
      USING errcode = '42501';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_name, ''))) NOT BETWEEN 1 AND 48
     OR pg_catalog.char_length(COALESCE(p_description, '')) > 240
     OR p_color IS NULL OR p_color !~ '^#[0-9A-Fa-f]{6}$'
     OR p_permissions IS NULL
     OR pg_catalog.jsonb_typeof(p_permissions) <> 'object' THEN
    RAISE EXCEPTION 'Role name, description, colour, or permissions are invalid'
      USING errcode = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_each(p_permissions) AS permission(key, value)
    WHERE permission.key NOT IN (
      'server.manage', 'members.manage', 'members.roles.manage',
      'channels.manage', 'channels.private.manage',
      'invites.create', 'invites.manage'
    )
      OR pg_catalog.jsonb_typeof(permission.value) <> 'boolean'
  ) THEN
    RAISE EXCEPTION 'Role contains an unsupported permission'
      USING errcode = '22023';
  END IF;
  FOR permission_item IN
    SELECT permission.key
    FROM pg_catalog.jsonb_each(p_permissions) AS permission(key, value)
    WHERE permission.value = 'true'::jsonb
  LOOP
    IF NOT public.has_server_permission(p_server_id, permission_item.key) THEN
      RAISE EXCEPTION 'You cannot grant a permission you do not have'
        USING errcode = '42501';
    END IF;
  END LOOP;

  actor_position := public.server_member_top_role_position(p_server_id, auth.uid());
  SELECT COALESCE(pg_catalog.max(roles.position) + 1, 0)
    INTO new_position
    FROM public.server_roles AS roles
    WHERE roles.server_id = p_server_id
      AND roles.position < actor_position - 1;
  IF new_position >= actor_position THEN
    RAISE EXCEPTION 'There is no role position below your highest role'
      USING errcode = '42501';
  END IF;

  INSERT INTO public.server_roles (
    server_id, name, description, color, position, permissions, created_by
  )
  VALUES (
    p_server_id, pg_catalog.btrim(p_name), COALESCE(p_description, ''),
    p_color, new_position, p_permissions, auth.uid()
  )
  RETURNING id INTO new_role_id;
  RETURN new_role_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_server_role(
  p_server_id uuid,
  p_role_id uuid,
  p_name text,
  p_description text,
  p_color text,
  p_permissions jsonb,
  p_position integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  target_role public.server_roles%ROWTYPE;
  actor_position integer;
  permission_item record;
BEGIN
  PERFORM 1 FROM public.servers AS servers
  WHERE servers.id = p_server_id
  FOR UPDATE;
  SELECT roles.* INTO target_role
  FROM public.server_roles AS roles
  WHERE roles.server_id = p_server_id AND roles.id = p_role_id;
  IF target_role.id IS NULL THEN
    RAISE EXCEPTION 'Role not found' USING errcode = 'P0002';
  END IF;
  IF NOT public.is_registered_user()
     OR NOT public.has_server_permission(p_server_id, 'members.roles.manage') THEN
    RAISE EXCEPTION 'You do not have permission to manage roles in this server'
      USING errcode = '42501';
  END IF;
  actor_position := public.server_member_top_role_position(p_server_id, auth.uid());
  IF actor_position <= target_role.position
     AND NOT EXISTS (
       SELECT 1 FROM public.servers AS servers
       WHERE servers.id = p_server_id AND servers.owner_id = auth.uid()
     ) THEN
    RAISE EXCEPTION 'You cannot edit a role equal to or above your highest role'
      USING errcode = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.servers AS servers
    WHERE servers.id = p_server_id AND servers.owner_id = auth.uid()
  ) AND EXISTS (
    SELECT 1
    FROM public.server_member_roles AS assignments
    WHERE assignments.server_id = p_server_id
      AND assignments.role_id = p_role_id
      AND public.server_member_top_role_position(p_server_id, assignments.user_id) >= actor_position
  ) THEN
    RAISE EXCEPTION 'You cannot modify a role assigned to a member at or above your authority'
      USING errcode = '42501';
  END IF;
  IF pg_catalog.char_length(pg_catalog.btrim(COALESCE(p_name, ''))) NOT BETWEEN 1 AND 48
     OR pg_catalog.char_length(COALESCE(p_description, '')) > 240
     OR p_color IS NULL OR p_color !~ '^#[0-9A-Fa-f]{6}$'
     OR p_permissions IS NULL
     OR pg_catalog.jsonb_typeof(p_permissions) <> 'object'
     OR p_position < 0
     OR (p_position >= actor_position AND NOT EXISTS (
       SELECT 1 FROM public.servers AS servers
       WHERE servers.id = p_server_id AND servers.owner_id = auth.uid()
     )) THEN
    RAISE EXCEPTION 'Role details or hierarchy position are invalid'
      USING errcode = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_each(p_permissions) AS permission(key, value)
    WHERE permission.key NOT IN (
      'server.manage', 'members.manage', 'members.roles.manage',
      'channels.manage', 'channels.private.manage',
      'invites.create', 'invites.manage'
    )
      OR pg_catalog.jsonb_typeof(permission.value) <> 'boolean'
  ) THEN
    RAISE EXCEPTION 'Role contains an unsupported permission'
      USING errcode = '22023';
  END IF;
  FOR permission_item IN
    SELECT permission.key
    FROM pg_catalog.jsonb_each(p_permissions) AS permission(key, value)
    WHERE permission.value = 'true'::jsonb
  LOOP
    IF NOT public.has_server_permission(p_server_id, permission_item.key) THEN
      RAISE EXCEPTION 'You cannot grant a permission you do not have'
        USING errcode = '42501';
    END IF;
  END LOOP;
  IF target_role.system_key IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.servers AS servers
    WHERE servers.id = p_server_id AND servers.owner_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Only the server owner can edit a built-in role'
      USING errcode = '42501';
  END IF;

  UPDATE public.server_roles
  SET name = pg_catalog.btrim(p_name),
      description = COALESCE(p_description, ''),
      color = p_color,
      permissions = p_permissions,
      position = p_position
  WHERE id = p_role_id AND server_id = p_server_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_server_role(
  p_server_id uuid,
  p_role_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  target_role public.server_roles%ROWTYPE;
  default_role_id uuid;
BEGIN
  PERFORM 1 FROM public.servers AS servers
  WHERE servers.id = p_server_id
  FOR UPDATE;
  SELECT roles.* INTO target_role
  FROM public.server_roles AS roles
  WHERE roles.server_id = p_server_id AND roles.id = p_role_id;
  IF target_role.id IS NULL THEN
    RAISE EXCEPTION 'Role not found' USING errcode = 'P0002';
  END IF;
  IF target_role.system_key IS NOT NULL OR target_role.is_default THEN
    RAISE EXCEPTION 'Built-in and default roles cannot be deleted'
      USING errcode = '22023';
  END IF;
  IF NOT public.has_server_permission(p_server_id, 'members.roles.manage')
     OR public.server_member_top_role_position(p_server_id, auth.uid()) <= target_role.position THEN
    RAISE EXCEPTION 'You do not have authority to delete this role'
      USING errcode = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.servers AS servers
    WHERE servers.id = p_server_id AND servers.owner_id = auth.uid()
  ) AND EXISTS (
    SELECT 1
    FROM public.server_member_roles AS assignments
    WHERE assignments.server_id = p_server_id
      AND assignments.role_id = p_role_id
      AND public.server_member_top_role_position(p_server_id, assignments.user_id)
          >= public.server_member_top_role_position(p_server_id, auth.uid())
  ) THEN
    RAISE EXCEPTION 'You cannot delete a role assigned to a member at or above your authority'
      USING errcode = '42501';
  END IF;

  SELECT roles.id INTO default_role_id
  FROM public.server_roles AS roles
  WHERE roles.server_id = p_server_id AND roles.is_default;
  INSERT INTO public.server_member_roles (server_id, user_id, role_id)
  SELECT assignments.server_id, assignments.user_id, default_role_id
  FROM public.server_member_roles AS assignments
  WHERE assignments.server_id = p_server_id
    AND assignments.role_id = p_role_id
    AND default_role_id IS NOT NULL
  ON CONFLICT DO NOTHING;
  DELETE FROM public.server_roles
  WHERE id = p_role_id AND server_id = p_server_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_server_member_role(
  p_server_id uuid,
  p_user_id uuid,
  p_role_id uuid,
  p_assign boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  target_role public.server_roles%ROWTYPE;
  default_role_id uuid;
BEGIN
  PERFORM 1 FROM public.servers AS servers
  WHERE servers.id = p_server_id
  FOR UPDATE;
  IF NOT public.has_server_permission(p_server_id, 'members.roles.manage')
     OR p_user_id = auth.uid()
     OR NOT EXISTS (
       SELECT 1 FROM public.server_members AS members
       WHERE members.server_id = p_server_id AND members.user_id = p_user_id
     )
     OR EXISTS (
       SELECT 1 FROM public.servers AS servers
       WHERE servers.id = p_server_id AND servers.owner_id = p_user_id
     )
     OR public.server_member_top_role_position(p_server_id, auth.uid())
        <= public.server_member_top_role_position(p_server_id, p_user_id) THEN
    RAISE EXCEPTION 'You do not have authority to change this member''s roles'
      USING errcode = '42501';
  END IF;
  SELECT roles.* INTO target_role
  FROM public.server_roles AS roles
  WHERE roles.server_id = p_server_id AND roles.id = p_role_id;
  IF target_role.id IS NULL THEN
    RAISE EXCEPTION 'Role not found in this server' USING errcode = 'P0002';
  END IF;
  IF target_role.position >= public.server_member_top_role_position(p_server_id, auth.uid()) THEN
    RAISE EXCEPTION 'You cannot assign a role equal to or above your highest role'
      USING errcode = '42501';
  END IF;
  IF p_assign AND EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_each(target_role.permissions) AS permission(key, value)
    WHERE permission.value = 'true'::jsonb
      AND NOT public.has_server_permission(p_server_id, permission.key)
  ) THEN
    RAISE EXCEPTION 'You cannot assign a role with permissions you do not have'
      USING errcode = '42501';
  END IF;

  IF p_assign THEN
    INSERT INTO public.server_member_roles (server_id, user_id, role_id, assigned_by)
    VALUES (p_server_id, p_user_id, p_role_id, auth.uid())
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.server_member_roles
    WHERE server_id = p_server_id AND user_id = p_user_id AND role_id = p_role_id;
    SELECT roles.id INTO default_role_id
    FROM public.server_roles AS roles
    WHERE roles.server_id = p_server_id AND roles.is_default;
    IF default_role_id IS NOT NULL THEN
      INSERT INTO public.server_member_roles (server_id, user_id, role_id)
      VALUES (p_server_id, p_user_id, default_role_id)
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_server_invite(
  p_server_id uuid,
  p_expires_at timestamptz,
  p_max_uses integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  new_token uuid;
BEGIN
  PERFORM 1 FROM public.servers AS servers
  WHERE servers.id = p_server_id
  FOR UPDATE;
  IF NOT public.has_server_permission(p_server_id, 'invites.create') THEN
    RAISE EXCEPTION 'You do not have permission to create server invitations'
      USING errcode = '42501';
  END IF;
  IF p_max_uses IS NOT NULL AND p_max_uses NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'Maximum uses must be between 1 and 5000'
      USING errcode = '22023';
  END IF;
  IF p_expires_at IS NOT NULL
     AND (p_expires_at <= pg_catalog.now()
       OR p_expires_at > pg_catalog.now() + interval '365 days') THEN
    RAISE EXCEPTION 'Invitation expiry must be within the next 365 days'
      USING errcode = '22023';
  END IF;

  INSERT INTO public.server_invites (server_id, created_by, expires_at, max_uses)
  VALUES (p_server_id, auth.uid(), p_expires_at, p_max_uses)
  RETURNING token INTO new_token;
  RETURN new_token;
END;
$function$;

CREATE OR REPLACE FUNCTION public.list_server_invites(p_server_id uuid)
RETURNS TABLE (
  id uuid,
  token uuid,
  created_at timestamptz,
  expires_at timestamptz,
  max_uses integer,
  use_count integer,
  revoked_at timestamptz,
  creator_username text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT invites.id, invites.token, invites.created_at, invites.expires_at,
         invites.max_uses, invites.use_count, invites.revoked_at,
         profiles.username
  FROM public.server_invites AS invites
  LEFT JOIN public.profiles AS profiles ON profiles.id = invites.created_by
  WHERE invites.server_id = p_server_id
    AND public.has_server_permission(p_server_id, 'invites.manage')
  ORDER BY invites.created_at DESC;
$function$;

CREATE OR REPLACE FUNCTION public.revoke_server_invite(p_invite_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  target_server_id uuid;
BEGIN
  SELECT invites.server_id INTO target_server_id
  FROM public.server_invites AS invites
  WHERE invites.id = p_invite_id;
  IF target_server_id IS NULL
     THEN
    RAISE EXCEPTION 'Invitation not found'
      USING errcode = 'P0002';
  END IF;
  PERFORM 1 FROM public.servers AS servers
  WHERE servers.id = target_server_id
  FOR UPDATE;
  IF NOT public.has_server_permission(target_server_id, 'invites.manage') THEN
    RAISE EXCEPTION 'You do not have permission to revoke this invitation'
      USING errcode = '42501';
  END IF;
  UPDATE public.server_invites
  SET revoked_at = pg_catalog.now()
  WHERE id = p_invite_id AND revoked_at IS NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_server_invite_preview(p_token text)
RETURNS TABLE (id uuid, name text, description text, is_official boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT servers.id, servers.name, servers.description,
         COALESCE(servers.is_official, false)
  FROM public.server_invites AS invites
  JOIN public.servers AS servers ON servers.id = invites.server_id
  WHERE invites.token::text = p_token
    AND invites.revoked_at IS NULL
    AND (invites.expires_at IS NULL OR invites.expires_at > pg_catalog.now())
    AND (invites.max_uses IS NULL OR invites.use_count < invites.max_uses);
$function$;

CREATE OR REPLACE FUNCTION public.join_server_with_invite(p_token text)
RETURNS TABLE (server_id uuid, already_member boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  invite_row public.server_invites%ROWTYPE;
  was_member boolean;
BEGIN
  IF NOT public.is_registered_user() THEN
    RAISE EXCEPTION 'Sign in with a registered account before joining a server'
      USING errcode = '42501';
  END IF;
  SELECT invites.* INTO invite_row
  FROM public.server_invites AS invites
  WHERE invites.token::text = p_token
  FOR UPDATE;
  IF invite_row.id IS NULL
     OR invite_row.revoked_at IS NOT NULL
     OR (invite_row.expires_at IS NOT NULL AND invite_row.expires_at <= pg_catalog.now())
     OR (invite_row.max_uses IS NOT NULL AND invite_row.use_count >= invite_row.max_uses) THEN
    RAISE EXCEPTION 'This invitation is invalid, expired, revoked, or has reached its use limit'
      USING errcode = '22023';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.server_members AS members
    WHERE members.server_id = invite_row.server_id AND members.user_id = auth.uid()
  ) INTO was_member;
  IF NOT was_member THEN
    INSERT INTO public.server_members (server_id, user_id, role)
    VALUES (invite_row.server_id, auth.uid(), 'member');
    UPDATE public.server_invites
    SET use_count = use_count + 1
    WHERE id = invite_row.id;
  END IF;
  RETURN QUERY SELECT invite_row.server_id, was_member;
END;
$function$;

CREATE OR REPLACE FUNCTION public.add_server_member(
  p_server_id uuid,
  p_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM 1 FROM public.servers AS servers
  WHERE servers.id = p_server_id
  FOR UPDATE;
  IF NOT public.is_registered_user()
     OR NOT public.has_server_permission(p_server_id, 'members.manage')
     OR NOT public.can_manage_server_member(p_server_id, p_user_id) THEN
    RAISE EXCEPTION 'You do not have permission to add this member'
      USING errcode = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS users
    WHERE users.id = p_user_id AND users.is_anonymous = false AND users.email IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'The selected account is not a registered user'
      USING errcode = '22023';
  END IF;
  INSERT INTO public.server_members (server_id, user_id, role)
  VALUES (p_server_id, p_user_id, 'member')
  ON CONFLICT (server_id, user_id) DO NOTHING;
END;
$function$;

CREATE OR REPLACE FUNCTION public.remove_server_member(
  p_server_id uuid,
  p_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM 1 FROM public.servers AS servers
  WHERE servers.id = p_server_id
  FOR UPDATE;
  IF NOT public.is_registered_user()
     OR p_user_id IS NULL
     OR EXISTS (
       SELECT 1 FROM public.servers AS servers
       WHERE servers.id = p_server_id AND servers.owner_id = p_user_id
     ) THEN
    RAISE EXCEPTION 'The server owner cannot leave or be removed'
      USING errcode = '42501';
  END IF;
  IF p_user_id = auth.uid() THEN
    DELETE FROM public.server_members
    WHERE server_id = p_server_id AND user_id = p_user_id AND role <> 'owner';
  ELSIF public.can_manage_server_member(p_server_id, p_user_id) THEN
    DELETE FROM public.server_members
    WHERE server_id = p_server_id AND user_id = p_user_id;
  ELSE
    RAISE EXCEPTION 'You do not have authority to remove this member'
      USING errcode = '42501';
  END IF;
END;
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
            COALESCE(channels.is_archived, false) = false
            AND (
              (
                channels.is_private = false
                AND (
                  public.is_server_member(channels.server_id)
                  OR EXISTS (
                    SELECT 1 FROM public.servers AS servers
                    WHERE servers.id = channels.server_id
                      AND servers.visibility = 'public'
                      AND servers.discovery_enabled = true
                  )
                )
              )
              OR (
                public.is_server_member(channels.server_id)
                AND (
                  public.has_server_permission(channels.server_id, 'channels.manage')
                  OR EXISTS (
                    SELECT 1 FROM public.server_channel_members AS channel_members
                    WHERE channel_members.channel_id = channels.id
                      AND channel_members.user_id = auth.uid()
                  )
                )
              )
            )
          )
          OR (
            COALESCE(channels.is_archived, false) = true
            AND public.has_server_permission(channels.server_id, 'channels.manage')
          )
        )
    );
$function$;

DROP POLICY IF EXISTS modular_server_roles_read ON public.server_roles;
CREATE POLICY modular_server_roles_read
  ON public.server_roles
  FOR SELECT
  TO authenticated
  USING (public.is_server_member(server_id));

DROP POLICY IF EXISTS modular_server_member_roles_read ON public.server_member_roles;
CREATE POLICY modular_server_member_roles_read
  ON public.server_member_roles
  FOR SELECT
  TO authenticated
  USING (public.is_server_member(server_id));

DROP POLICY IF EXISTS modular_servers_update_managers ON public.servers;
CREATE POLICY modular_servers_update_managers
  ON public.servers
  FOR UPDATE
  TO authenticated
  USING (public.has_server_permission(id, 'server.manage'))
  WITH CHECK (public.has_server_permission(id, 'server.manage'));

DROP POLICY IF EXISTS modular_server_members_update_managers ON public.server_members;
CREATE POLICY modular_server_members_update_managers
  ON public.server_members
  FOR UPDATE
  TO authenticated
  USING (false)
  WITH CHECK (false);
REVOKE UPDATE (role) ON TABLE public.server_members FROM authenticated;

DROP POLICY IF EXISTS modular_server_members_leave_or_remove ON public.server_members;
CREATE POLICY modular_server_members_leave_or_remove
  ON public.server_members
  FOR DELETE
  TO authenticated
  USING (false);
REVOKE DELETE ON TABLE public.server_members FROM authenticated;

DROP POLICY IF EXISTS modular_server_categories_manage ON public.server_categories;
CREATE POLICY modular_server_categories_manage
  ON public.server_categories
  FOR ALL
  TO authenticated
  USING (public.has_server_permission(server_id, 'channels.manage'))
  WITH CHECK (public.has_server_permission(server_id, 'channels.manage'));

DROP POLICY IF EXISTS modular_server_channels_manage ON public.server_channels;
CREATE POLICY modular_server_channels_manage
  ON public.server_channels
  FOR ALL
  TO authenticated
  USING (public.has_server_permission(server_id, 'channels.manage'))
  WITH CHECK (public.has_server_permission(server_id, 'channels.manage'));

DROP POLICY IF EXISTS modular_private_channel_members_manage ON public.server_channel_members;
CREATE POLICY modular_private_channel_members_manage
  ON public.server_channel_members
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.server_channels AS channels
      WHERE channels.id = channel_id
        AND public.has_server_permission(channels.server_id, 'channels.private.manage')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.server_channels AS channels
      WHERE channels.id = channel_id
        AND public.has_server_permission(channels.server_id, 'channels.private.manage')
    )
    AND EXISTS (
      SELECT 1
      FROM public.server_channels AS channels
      JOIN public.server_members AS members
        ON members.server_id = channels.server_id
      WHERE channels.id = channel_id
        AND members.user_id = server_channel_members.user_id
    )
    AND added_by = auth.uid()
  );

CREATE OR REPLACE FUNCTION public.transfer_server_ownership(
  p_server_id uuid,
  p_new_owner_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  current_owner_id uuid;
BEGIN
  IF NOT public.is_registered_user() THEN
    RAISE EXCEPTION 'A registered account is required to transfer ownership'
      USING errcode = '42501';
  END IF;
  SELECT servers.owner_id INTO current_owner_id
  FROM public.servers AS servers
  WHERE servers.id = p_server_id
  FOR UPDATE;
  IF current_owner_id IS NULL OR current_owner_id <> auth.uid()
     OR p_new_owner_id IS NULL OR p_new_owner_id = current_owner_id THEN
    RAISE EXCEPTION 'Only the current owner can transfer ownership to another member'
      USING errcode = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS users
    WHERE users.id = p_new_owner_id AND users.is_anonymous = false AND users.email IS NOT NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM public.server_members AS members
    WHERE members.server_id = p_server_id AND members.user_id = p_new_owner_id
  ) THEN
    RAISE EXCEPTION 'The new owner must be a registered server member'
      USING errcode = '22023';
  END IF;
  UPDATE public.server_members SET role = 'admin'
  WHERE server_id = p_server_id AND user_id = current_owner_id;
  UPDATE public.server_members SET role = 'owner'
  WHERE server_id = p_server_id AND user_id = p_new_owner_id;
  UPDATE public.servers SET owner_id = p_new_owner_id, updated_at = pg_catalog.now()
  WHERE id = p_server_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.has_server_permission(uuid, text) FROM public, anon;
REVOKE ALL ON FUNCTION public.server_member_top_role_position(uuid, uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_manage_server_member(uuid, uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.get_my_server_permissions(uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.seed_server_roles(uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.seed_server_roles_after_insert() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.assign_default_server_role() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_legacy_server_member_role() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_server_role(uuid, text, text, text, jsonb) FROM public, anon;
REVOKE ALL ON FUNCTION public.update_server_role(uuid, uuid, text, text, text, jsonb, integer) FROM public, anon;
REVOKE ALL ON FUNCTION public.delete_server_role(uuid, uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.set_server_member_role(uuid, uuid, uuid, boolean) FROM public, anon;
REVOKE ALL ON FUNCTION public.create_server_invite(uuid, timestamptz, integer) FROM public, anon;
REVOKE ALL ON FUNCTION public.list_server_invites(uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.revoke_server_invite(uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.get_server_invite_preview(text) FROM public;
REVOKE ALL ON FUNCTION public.join_server_with_invite(text) FROM public, anon;
REVOKE ALL ON FUNCTION public.add_server_member(uuid, uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.remove_server_member(uuid, uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.can_view_server_channel(uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.transfer_server_ownership(uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.has_server_permission(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_manage_server_member(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_server_permissions(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_server_role(uuid, text, text, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_server_role(uuid, uuid, text, text, text, jsonb, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_server_role(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_server_member_role(uuid, uuid, uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_server_invite(uuid, timestamptz, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_server_invites(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_server_invite(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_server_invite_preview(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_server_with_invite(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_server_member(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_server_member(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.can_view_server_channel(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.transfer_server_ownership(uuid, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
