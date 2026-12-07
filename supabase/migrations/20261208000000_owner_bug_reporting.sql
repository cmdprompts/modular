DO $$
BEGIN
  IF pg_catalog.to_regclass('public.servers') IS NULL
     OR pg_catalog.to_regclass('public.server_members') IS NULL
     OR pg_catalog.to_regclass('public.server_categories') IS NULL
     OR pg_catalog.to_regclass('public.server_channels') IS NULL
     OR pg_catalog.to_regclass('public.messages') IS NULL THEN
    RAISE EXCEPTION
      'Apply 20261207001800_server_foundation.sql before this migration';
  END IF;
END
$$;

ALTER TABLE public.servers
  ADD COLUMN IF NOT EXISTS is_official boolean NOT NULL DEFAULT false;

ALTER TABLE public.server_channels
  ADD COLUMN IF NOT EXISTS is_archived boolean NOT NULL DEFAULT false;

GRANT UPDATE (is_archived) ON TABLE public.server_channels TO authenticated;

CREATE UNIQUE INDEX IF NOT EXISTS servers_single_official_idx
  ON public.servers (is_official)
  WHERE is_official = true;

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
            channels.is_archived = false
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
          )
          OR (
            channels.is_archived = true
            AND public.has_server_role(
              channels.server_id,
              ARRAY['owner', 'admin', 'moderator']::text[]
            )
          )
        )
    );
$function$;

CREATE TABLE IF NOT EXISTS public.modular_admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.bug_reports (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 5 AND 120),
  description text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(description)) BETWEEN 10 AND 5000),
  steps_to_reproduce text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(steps_to_reproduce) <= 5000),
  expected_behavior text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(expected_behavior) <= 2000),
  actual_behavior text NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(actual_behavior) <= 2000),
  category text NOT NULL CHECK (category IN (
    'authentication',
    'profiles',
    'servers',
    'messaging',
    'notifications',
    'uploads',
    'interface',
    'performance',
    'other'
  )),
  severity text NOT NULL DEFAULT 'medium'
    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN (
      'new',
      'under_review',
      'investigating',
      'confirmed',
      'in_progress',
      'fixed',
      'closed',
      'cannot_reproduce'
    )),
  is_duplicate boolean NOT NULL DEFAULT false,
  attachment_path text,
  app_version text NOT NULL DEFAULT 'unknown'
    CHECK (pg_catalog.char_length(app_version) <= 40),
  browser_info text NOT NULL DEFAULT ''
    CHECK (pg_catalog.char_length(browser_info) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    attachment_path IS NULL
    OR attachment_path LIKE reporter_id::text || '/' || id::text || '/%'
  )
);

DO $$
DECLARE
  reporter_id_type text;
  legacy_owner_column text;
  legacy_owner_type text;
BEGIN
  SELECT pg_catalog.format_type(attribute.atttypid, attribute.atttypmod)
    INTO reporter_id_type
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = 'public.bug_reports'::pg_catalog.regclass
      AND attribute.attname = 'reporter_id'
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped;

  IF reporter_id_type IS NULL THEN
    ALTER TABLE public.bug_reports
      ADD COLUMN reporter_id uuid REFERENCES auth.users (id) ON DELETE RESTRICT;
    reporter_id_type := 'uuid';
  ELSIF reporter_id_type <> 'uuid' THEN
    RAISE EXCEPTION
      'public.bug_reports.reporter_id must be uuid; inspect the existing column before migrating';
  END IF;

  FOREACH legacy_owner_column IN ARRAY ARRAY[
    'user_id',
    'submitted_by',
    'created_by',
    'author_id'
  ]
  LOOP
    SELECT pg_catalog.format_type(attribute.atttypid, attribute.atttypmod)
      INTO legacy_owner_type
      FROM pg_catalog.pg_attribute AS attribute
      WHERE attribute.attrelid = 'public.bug_reports'::pg_catalog.regclass
        AND attribute.attname = legacy_owner_column
        AND attribute.attnum > 0
        AND NOT attribute.attisdropped;

    IF legacy_owner_type = 'uuid' THEN
      EXECUTE pg_catalog.format(
        'UPDATE public.bug_reports SET reporter_id = %I WHERE reporter_id IS NULL AND %I IS NOT NULL',
        legacy_owner_column,
        legacy_owner_column
      );
      EXECUTE pg_catalog.format(
        'ALTER TABLE public.bug_reports ALTER COLUMN %I DROP NOT NULL',
        legacy_owner_column
      );
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.bug_reports'::pg_catalog.regclass
      AND conname = 'bug_reports_reporter_id_fkey'
  ) THEN
    ALTER TABLE public.bug_reports
      ADD CONSTRAINT bug_reports_reporter_id_fkey
      FOREIGN KEY (reporter_id)
      REFERENCES auth.users (id)
      ON DELETE RESTRICT
      NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.bug_reports
    WHERE reporter_id IS NULL
  ) THEN
    ALTER TABLE public.bug_reports
      ALTER COLUMN reporter_id SET NOT NULL;
  END IF;
END
$$;

ALTER TABLE public.bug_reports
  ADD COLUMN IF NOT EXISTS is_duplicate boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'new',
  ADD COLUMN IF NOT EXISTS steps_to_reproduce text NOT NULL DEFAULT ''
    CHECK (pg_catalog.char_length(steps_to_reproduce) <= 5000),
  ADD COLUMN IF NOT EXISTS expected_behavior text NOT NULL DEFAULT ''
    CHECK (pg_catalog.char_length(expected_behavior) <= 2000),
  ADD COLUMN IF NOT EXISTS actual_behavior text NOT NULL DEFAULT ''
    CHECK (pg_catalog.char_length(actual_behavior) <= 2000),
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'other'
    CHECK (category IN (
      'authentication',
      'profiles',
      'servers',
      'messaging',
      'notifications',
      'uploads',
      'interface',
      'performance',
      'other'
    )),
  ADD COLUMN IF NOT EXISTS severity text NOT NULL DEFAULT 'medium'
    CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  ADD COLUMN IF NOT EXISTS attachment_path text,
  ADD COLUMN IF NOT EXISTS app_version text NOT NULL DEFAULT 'unknown'
    CHECK (pg_catalog.char_length(app_version) <= 40),
  ADD COLUMN IF NOT EXISTS browser_info text NOT NULL DEFAULT ''
    CHECK (pg_catalog.char_length(browser_info) <= 1000),
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.bug_reports'::pg_catalog.regclass
      AND conname = 'bug_reports_status_check'
  ) THEN
    ALTER TABLE public.bug_reports
      ADD CONSTRAINT bug_reports_status_check
      CHECK (status IN (
        'new',
        'under_review',
        'investigating',
        'confirmed',
        'in_progress',
        'fixed',
        'closed',
        'cannot_reproduce'
      ))
      NOT VALID;
  END IF;
END
$$;

DO $$
DECLARE
  report_id_type text;
  duplicate_id_type text;
BEGIN
  SELECT pg_catalog.format_type(attribute.atttypid, attribute.atttypmod)
    INTO report_id_type
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = 'public.bug_reports'::pg_catalog.regclass
      AND attribute.attname = 'id'
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped;

  IF report_id_type IS NULL THEN
    RAISE EXCEPTION 'The existing public.bug_reports table has no id column';
  END IF;

  EXECUTE pg_catalog.format(
    'ALTER TABLE public.bug_reports ADD COLUMN IF NOT EXISTS duplicate_of %s',
    report_id_type
  );

  SELECT pg_catalog.format_type(attribute.atttypid, attribute.atttypmod)
    INTO duplicate_id_type
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = 'public.bug_reports'::pg_catalog.regclass
      AND attribute.attname = 'duplicate_of'
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped;

  IF duplicate_id_type IS DISTINCT FROM report_id_type THEN
    IF EXISTS (
      SELECT 1
      FROM public.bug_reports
      WHERE duplicate_of IS NOT NULL
    ) THEN
      RAISE EXCEPTION
        'Cannot safely change bug_reports.duplicate_of to match the existing id type because it contains data';
    END IF;

    ALTER TABLE public.bug_reports
      ALTER COLUMN duplicate_of DROP DEFAULT;
    EXECUTE pg_catalog.format(
      'ALTER TABLE public.bug_reports ALTER COLUMN duplicate_of TYPE %s USING NULL::%s',
      report_id_type,
      report_id_type
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.bug_reports'::pg_catalog.regclass
      AND conname = 'bug_reports_duplicate_of_fkey'
  ) THEN
    ALTER TABLE public.bug_reports
      ADD CONSTRAINT bug_reports_duplicate_of_fkey
      FOREIGN KEY (duplicate_of)
      REFERENCES public.bug_reports (id)
      ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.bug_reports'::pg_catalog.regclass
      AND conname = 'bug_reports_not_self_duplicate'
  ) THEN
    ALTER TABLE public.bug_reports
      ADD CONSTRAINT bug_reports_not_self_duplicate
      CHECK (duplicate_of IS NULL OR duplicate_of <> id);
  END IF;
END
$$;

DO $$
DECLARE
  report_id_type text;
  dependent_table text;
  dependent_id_type text;
  dependent_has_data boolean;
BEGIN
  SELECT pg_catalog.format_type(attribute.atttypid, attribute.atttypmod)
    INTO report_id_type
    FROM pg_catalog.pg_attribute AS attribute
    WHERE attribute.attrelid = 'public.bug_reports'::pg_catalog.regclass
      AND attribute.attname = 'id'
      AND attribute.attnum > 0
      AND NOT attribute.attisdropped;

  EXECUTE pg_catalog.format($ddl$
    CREATE TABLE IF NOT EXISTS public.bug_report_status_history (
      id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
      report_id %s NOT NULL REFERENCES public.bug_reports (id) ON DELETE CASCADE,
      old_status text CHECK (old_status IS NULL OR old_status IN (
        'new',
        'under_review',
        'investigating',
        'confirmed',
        'in_progress',
        'fixed',
        'closed',
        'cannot_reproduce'
      )),
      new_status text NOT NULL CHECK (new_status IN (
        'new',
        'under_review',
        'investigating',
        'confirmed',
        'in_progress',
        'fixed',
        'closed',
        'cannot_reproduce'
      )),
      changed_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  $ddl$, report_id_type);

  EXECUTE pg_catalog.format($ddl$
    CREATE TABLE IF NOT EXISTS public.bug_report_comments (
      id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
      report_id %s NOT NULL REFERENCES public.bug_reports (id) ON DELETE CASCADE,
      author_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
      body text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(body)) BETWEEN 1 AND 3000),
      is_internal boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  $ddl$, report_id_type);

  EXECUTE pg_catalog.format($ddl$
    CREATE TABLE IF NOT EXISTS public.bug_report_admin_notes (
      id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
      report_id %s NOT NULL REFERENCES public.bug_reports (id) ON DELETE CASCADE,
      author_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
      body text NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(body)) BETWEEN 1 AND 3000),
      created_at timestamptz NOT NULL DEFAULT now()
    )
  $ddl$, report_id_type);

  EXECUTE pg_catalog.format($ddl$
    CREATE TABLE IF NOT EXISTS public.bug_report_notifications (
      id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
      report_id %s NOT NULL REFERENCES public.bug_reports (id) ON DELETE CASCADE,
      recipient_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
      event_type text NOT NULL CHECK (event_type IN (
        'new_report',
        'status_changed',
        'admin_response'
      )),
      event_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      read_at timestamptz,
      UNIQUE (recipient_id, event_type, event_id)
    )
  $ddl$, report_id_type);

  FOREACH dependent_table IN ARRAY ARRAY[
    'bug_report_status_history',
    'bug_report_comments',
    'bug_report_admin_notes',
    'bug_report_notifications'
  ]
  LOOP
    SELECT pg_catalog.format_type(attribute.atttypid, attribute.atttypmod)
      INTO dependent_id_type
      FROM pg_catalog.pg_attribute AS attribute
      WHERE attribute.attrelid = pg_catalog.to_regclass(
        pg_catalog.format('public.%I', dependent_table)
      )
        AND attribute.attname = 'report_id'
        AND attribute.attnum > 0
        AND NOT attribute.attisdropped;

    IF dependent_id_type IS NULL THEN
      RAISE EXCEPTION 'The existing public.% table has no report_id column', dependent_table;
    ELSIF dependent_id_type IS DISTINCT FROM report_id_type THEN
      EXECUTE pg_catalog.format(
        'SELECT EXISTS (SELECT 1 FROM public.%I WHERE report_id IS NOT NULL)',
        dependent_table
      ) INTO dependent_has_data;

      IF dependent_has_data THEN
        RAISE EXCEPTION
          'Cannot safely change %.report_id to match public.bug_reports.id because it contains data',
          dependent_table;
      END IF;

      EXECUTE pg_catalog.format(
        'ALTER TABLE public.%I ALTER COLUMN report_id TYPE %s USING NULL::%s',
        dependent_table,
        report_id_type,
        report_id_type
      );
    END IF;
  END LOOP;
END
$$;

CREATE INDEX IF NOT EXISTS bug_reports_reporter_created_idx
  ON public.bug_reports (reporter_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bug_reports_status_created_idx
  ON public.bug_reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS bug_report_history_report_created_idx
  ON public.bug_report_status_history (report_id, created_at);
CREATE INDEX IF NOT EXISTS bug_report_comments_report_created_idx
  ON public.bug_report_comments (report_id, created_at);
CREATE INDEX IF NOT EXISTS bug_report_admin_notes_report_created_idx
  ON public.bug_report_admin_notes (report_id, created_at);
CREATE INDEX IF NOT EXISTS bug_report_notifications_recipient_unread_idx
  ON public.bug_report_notifications (recipient_id, created_at DESC)
  WHERE read_at IS NULL;

CREATE OR REPLACE FUNCTION public.is_modular_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT public.is_registered_user()
    AND EXISTS (
      SELECT 1
      FROM public.modular_admins AS admins
      WHERE admins.user_id = auth.uid()
    );
$function$;

CREATE OR REPLACE FUNCTION public.set_bug_report_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS modular_bug_report_updated_at ON public.bug_reports;
CREATE TRIGGER modular_bug_report_updated_at
  BEFORE UPDATE ON public.bug_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.set_bug_report_updated_at();

CREATE OR REPLACE FUNCTION public.record_bug_report_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  history_id uuid := pg_catalog.gen_random_uuid();
  notification_event_type text;
  previous_status text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    previous_status := NULL;
    notification_event_type := 'new_report';
  ELSIF OLD.status IS DISTINCT FROM NEW.status THEN
    previous_status := OLD.status;
    notification_event_type := 'status_changed';
  ELSE
    RETURN NEW;
  END IF;

  INSERT INTO public.bug_report_status_history (
    id, report_id, old_status, new_status, changed_by
  )
  VALUES (
    history_id,
    NEW.id,
    previous_status,
    NEW.status,
    CASE
      WHEN auth.uid() IS NOT NULL THEN auth.uid()
      ELSE NEW.reporter_id
    END
  );

  INSERT INTO public.bug_report_notifications (
    report_id, recipient_id, event_type, event_id
  )
  SELECT
    NEW.id,
    admins.user_id,
    notification_event_type,
    history_id
  FROM public.modular_admins AS admins
  ON CONFLICT (recipient_id, event_type, event_id) DO NOTHING;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS modular_bug_report_status_insert ON public.bug_reports;
CREATE TRIGGER modular_bug_report_status_insert
  AFTER INSERT ON public.bug_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.record_bug_report_status();

DROP TRIGGER IF EXISTS modular_bug_report_status_update ON public.bug_reports;
CREATE TRIGGER modular_bug_report_status_update
  AFTER UPDATE OF status ON public.bug_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.record_bug_report_status();

CREATE OR REPLACE FUNCTION public.notify_bug_report_admin_response()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  reporter uuid;
BEGIN
  IF NEW.is_internal OR NOT public.is_modular_admin() THEN
    RETURN NEW;
  END IF;

  SELECT reports.reporter_id
    INTO reporter
    FROM public.bug_reports AS reports
    WHERE reports.id = NEW.report_id;

  INSERT INTO public.bug_report_notifications (
    report_id, recipient_id, event_type, event_id
  )
  VALUES (NEW.report_id, reporter, 'admin_response', NEW.id)
  ON CONFLICT (recipient_id, event_type, event_id) DO NOTHING;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS modular_bug_report_admin_response ON public.bug_report_comments;
CREATE TRIGGER modular_bug_report_admin_response
  AFTER INSERT ON public.bug_report_comments
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_bug_report_admin_response();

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

  SELECT servers.owner_id
    INTO current_owner_id
    FROM public.servers AS servers
    WHERE servers.id = p_server_id
    FOR UPDATE;

  IF current_owner_id IS NULL OR current_owner_id <> auth.uid() THEN
    RAISE EXCEPTION 'Only the current server owner can transfer ownership'
      USING errcode = '42501';
  END IF;

  IF p_new_owner_id IS NULL OR p_new_owner_id = current_owner_id THEN
    RAISE EXCEPTION 'Choose a different registered server member'
      USING errcode = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users AS users
    WHERE users.id = p_new_owner_id
      AND users.is_anonymous = false
      AND users.email IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'The new owner must be a registered account'
      USING errcode = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.server_members AS members
    WHERE members.server_id = p_server_id
      AND members.user_id = current_owner_id
      AND members.role = 'owner'
  ) OR NOT EXISTS (
    SELECT 1
    FROM public.server_members AS members
    WHERE members.server_id = p_server_id
      AND members.user_id = p_new_owner_id
  ) THEN
    RAISE EXCEPTION 'Both owners must have valid server membership'
      USING errcode = '23514';
  END IF;

  UPDATE public.server_members
    SET role = 'admin'
    WHERE server_id = p_server_id
      AND user_id = current_owner_id;

  UPDATE public.server_members
    SET role = 'owner'
    WHERE server_id = p_server_id
      AND user_id = p_new_owner_id;

  UPDATE public.servers
    SET owner_id = p_new_owner_id,
        updated_at = pg_catalog.now()
    WHERE id = p_server_id;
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
  IF NOT public.is_registered_user()
     OR NOT public.has_server_role(p_server_id, ARRAY['owner', 'admin']::text[]) THEN
    RAISE EXCEPTION 'Only server owners and administrators can add members'
      USING errcode = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.users AS users
    WHERE users.id = p_user_id
      AND users.is_anonymous = false
      AND users.email IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'The selected account is not a registered user'
      USING errcode = '22023';
  END IF;

  INSERT INTO public.server_members (server_id, user_id, role)
  VALUES (p_server_id, p_user_id, 'member')
  ON CONFLICT (server_id, user_id) DO NOTHING;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bootstrap_modular_main_server(
  p_owner_email text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  target_owner_id uuid;
  main_server_id uuid;
  main_channel_id uuid;
  general_category_id uuid;
  possible_server_count integer;
  possible_server_name text;
  possible_server_owner uuid;
BEGIN
  IF p_owner_email IS NULL OR pg_catalog.btrim(p_owner_email) = '' THEN
    RAISE EXCEPTION 'Provide the exact email for the intended Modular owner'
      USING errcode = '22023';
  END IF;

  SELECT users.id
    INTO target_owner_id
    FROM auth.users AS users
    WHERE pg_catalog.lower(users.email) = pg_catalog.lower(pg_catalog.btrim(p_owner_email))
      AND users.is_anonymous = false
      AND users.email IS NOT NULL;

  IF target_owner_id IS NULL THEN
    RAISE EXCEPTION 'No registered account matches the provided email'
      USING errcode = 'P0002';
  END IF;

  SELECT servers.id, servers.owner_id
    INTO main_server_id, possible_server_owner
    FROM public.servers AS servers
    WHERE servers.is_official = true;

  IF main_server_id IS NOT NULL THEN
    IF possible_server_owner <> target_owner_id THEN
      RAISE EXCEPTION
        'An official server already has an established owner. Transfer ownership from that owner account using public.transfer_server_ownership.'
        USING errcode = '42501';
    END IF;
  ELSE
    SELECT pg_catalog.count(*)
      INTO possible_server_count
      FROM public.servers AS servers
      WHERE pg_catalog.strpos(pg_catalog.lower(servers.name), 'modular') > 0;

    IF possible_server_count > 1 THEN
      RAISE EXCEPTION
        'Several existing server names include Modular; identify the official server manually before bootstrapping to prevent duplicates'
        USING errcode = '23505';
    ELSIF possible_server_count = 1 THEN
      SELECT servers.id, servers.name, servers.owner_id
        INTO main_server_id, possible_server_name, possible_server_owner
        FROM public.servers AS servers
        WHERE pg_catalog.strpos(pg_catalog.lower(servers.name), 'modular') > 0;

      IF pg_catalog.lower(pg_catalog.btrim(possible_server_name)) <> 'modular'
         OR possible_server_owner <> target_owner_id THEN
        RAISE EXCEPTION
          'An existing Modular-named server cannot be safely identified as the main server or is owned by a different account; do not create a duplicate'
          USING errcode = '23505';
      END IF;

      UPDATE public.servers
        SET is_official = true
        WHERE id = main_server_id;
    ELSE
      INSERT INTO public.servers (
        name, description, category, visibility, discovery_enabled,
        owner_id, is_official
      )
      VALUES (
        'Modular',
        'Official Modular Server',
        'Community',
        'public',
        false,
        target_owner_id,
        true
      )
      RETURNING id INTO main_server_id;
    END IF;
  END IF;

  SELECT categories.id
    INTO general_category_id
    FROM public.server_categories AS categories
    WHERE categories.server_id = main_server_id
      AND pg_catalog.lower(categories.name) = 'general'
    ORDER BY categories.position
    LIMIT 1;

  IF general_category_id IS NULL THEN
    INSERT INTO public.server_categories (server_id, name, position)
    VALUES (
      main_server_id,
      'General',
      COALESCE((
        SELECT pg_catalog.max(categories.position) + 1
        FROM public.server_categories AS categories
        WHERE categories.server_id = main_server_id
      ), 0)
    )
    RETURNING id INTO general_category_id;
  END IF;

  SELECT channels.id
    INTO main_channel_id
    FROM public.server_channels AS channels
    WHERE channels.server_id = main_server_id
      AND pg_catalog.lower(channels.name) = 'general'
    LIMIT 1;

  IF main_channel_id IS NULL THEN
    INSERT INTO public.server_channels (
      server_id, category_id, name, channel_type, topic, position
    )
    VALUES (
      main_server_id,
      general_category_id,
      'general',
      'text',
      'A place to talk with the Modular community.',
      COALESCE((
        SELECT pg_catalog.max(channels.position) + 1
        FROM public.server_channels AS channels
        WHERE channels.server_id = main_server_id
      ), 0)
    )
    RETURNING id INTO main_channel_id;
  END IF;

  INSERT INTO public.server_members (server_id, user_id, role)
  VALUES (main_server_id, target_owner_id, 'owner')
  ON CONFLICT (server_id, user_id)
  DO UPDATE SET role = 'owner';

  INSERT INTO public.server_members (server_id, user_id, role)
  SELECT main_server_id, users.id, 'member'
  FROM auth.users AS users
  WHERE users.is_anonymous = false
    AND users.email IS NOT NULL
    AND users.id <> target_owner_id
  ON CONFLICT (server_id, user_id) DO NOTHING;

  UPDATE public.messages
    SET server_id = main_server_id,
        channel_id = main_channel_id
    WHERE server_id IS NULL
      AND channel_id IS NULL;

  INSERT INTO public.modular_admins (user_id)
  VALUES (target_owner_id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN main_server_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.is_modular_admin()
  FROM public;
GRANT EXECUTE ON FUNCTION public.is_modular_admin() TO anon, authenticated;
REVOKE ALL ON FUNCTION public.set_bug_report_updated_at()
  FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_bug_report_status()
  FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.notify_bug_report_admin_response()
  FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.transfer_server_ownership(uuid, uuid)
  FROM public, anon;
GRANT EXECUTE ON FUNCTION public.transfer_server_ownership(uuid, uuid)
  TO authenticated;
REVOKE ALL ON FUNCTION public.add_server_member(uuid, uuid)
  FROM public, anon;
GRANT EXECUTE ON FUNCTION public.add_server_member(uuid, uuid)
  TO authenticated;
REVOKE ALL ON FUNCTION public.bootstrap_modular_main_server(text)
  FROM public, anon, authenticated;

DO $$
DECLARE
  existing_policy record;
BEGIN
  FOR existing_policy IN
    SELECT policyname, tablename
    FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = ANY (ARRAY[
        'modular_admins',
        'bug_reports',
        'bug_report_status_history',
        'bug_report_comments',
        'bug_report_admin_notes',
        'bug_report_notifications'
      ])
  LOOP
    EXECUTE pg_catalog.format(
      'DROP POLICY %I ON public.%I',
      existing_policy.policyname,
      existing_policy.tablename
    );
  END LOOP;
END
$$;

ALTER TABLE public.modular_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bug_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bug_report_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bug_report_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bug_report_admin_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bug_report_notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.modular_admins,
  public.bug_reports,
  public.bug_report_status_history,
  public.bug_report_comments,
  public.bug_report_admin_notes,
  public.bug_report_notifications
  FROM public, anon, authenticated;

GRANT SELECT ON TABLE public.bug_reports TO authenticated;
GRANT INSERT (
  reporter_id,
  title,
  description,
  steps_to_reproduce,
  expected_behavior,
  actual_behavior,
  category,
  severity,
  attachment_path,
  app_version,
  browser_info
) ON TABLE public.bug_reports TO authenticated;
GRANT UPDATE (attachment_path, status, severity, is_duplicate, duplicate_of)
  ON TABLE public.bug_reports TO authenticated;
GRANT DELETE ON TABLE public.bug_reports TO authenticated;

DO $$
DECLARE
  report_id_sequence regclass;
BEGIN
  report_id_sequence := pg_catalog.pg_get_serial_sequence(
    'public.bug_reports',
    'id'
  )::pg_catalog.regclass;
  IF report_id_sequence IS NOT NULL THEN
    EXECUTE pg_catalog.format(
      'GRANT USAGE ON SEQUENCE %s TO authenticated',
      report_id_sequence
    );
  END IF;
END
$$;
GRANT SELECT ON TABLE public.bug_report_status_history TO authenticated;
GRANT SELECT, INSERT ON TABLE public.bug_report_comments TO authenticated;
GRANT SELECT, INSERT ON TABLE public.bug_report_admin_notes TO authenticated;
GRANT SELECT, UPDATE (read_at)
  ON TABLE public.bug_report_notifications TO authenticated;

DROP POLICY IF EXISTS modular_bug_reports_read ON public.bug_reports;
CREATE POLICY modular_bug_reports_read
  ON public.bug_reports
  FOR SELECT
  TO authenticated
  USING (
    public.is_registered_user()
    AND (reporter_id = auth.uid() OR public.is_modular_admin())
  );

DROP POLICY IF EXISTS modular_bug_reports_insert_own ON public.bug_reports;
CREATE POLICY modular_bug_reports_insert_own
  ON public.bug_reports
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_registered_user()
    AND reporter_id = auth.uid()
    AND status = 'new'
    AND is_duplicate = false
    AND duplicate_of IS NULL
  );

DROP POLICY IF EXISTS modular_bug_reports_update_attachment_own ON public.bug_reports;
CREATE POLICY modular_bug_reports_update_attachment_own
  ON public.bug_reports
  FOR UPDATE
  TO authenticated
  USING (
    public.is_registered_user()
    AND reporter_id = auth.uid()
    AND status = 'new'
  )
  WITH CHECK (
    reporter_id = auth.uid()
    AND status = 'new'
    AND (
      attachment_path IS NULL
      OR attachment_path LIKE reporter_id::text || '/' || id::text || '/%'
    )
  );

DROP POLICY IF EXISTS modular_bug_reports_update_admin ON public.bug_reports;
CREATE POLICY modular_bug_reports_update_admin
  ON public.bug_reports
  FOR UPDATE
  TO authenticated
  USING (public.is_registered_user() AND public.is_modular_admin())
  WITH CHECK (public.is_registered_user() AND public.is_modular_admin());

DROP POLICY IF EXISTS modular_bug_reports_delete_admin ON public.bug_reports;
CREATE POLICY modular_bug_reports_delete_admin
  ON public.bug_reports
  FOR DELETE
  TO authenticated
  USING (public.is_registered_user() AND public.is_modular_admin());

DROP POLICY IF EXISTS modular_bug_report_history_read ON public.bug_report_status_history;
CREATE POLICY modular_bug_report_history_read
  ON public.bug_report_status_history
  FOR SELECT
  TO authenticated
  USING (
    public.is_registered_user()
    AND (
      public.is_modular_admin()
      OR EXISTS (
        SELECT 1
        FROM public.bug_reports AS reports
        WHERE reports.id = report_id
          AND reports.reporter_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS modular_bug_report_comments_read ON public.bug_report_comments;
CREATE POLICY modular_bug_report_comments_read
  ON public.bug_report_comments
  FOR SELECT
  TO authenticated
  USING (
    public.is_registered_user()
    AND (
      public.is_modular_admin()
      OR (
        is_internal = false
        AND EXISTS (
          SELECT 1
          FROM public.bug_reports AS reports
          WHERE reports.id = report_id
            AND reports.reporter_id = auth.uid()
        )
      )
    )
  );

DROP POLICY IF EXISTS modular_bug_report_comments_insert ON public.bug_report_comments;
CREATE POLICY modular_bug_report_comments_insert
  ON public.bug_report_comments
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_registered_user()
    AND author_id = auth.uid()
    AND (
      (
        is_internal = false
        AND EXISTS (
          SELECT 1
          FROM public.bug_reports AS reports
          WHERE reports.id = report_id
            AND reports.reporter_id = auth.uid()
        )
      )
      OR public.is_modular_admin()
    )
  );

DROP POLICY IF EXISTS modular_bug_report_admin_notes_read ON public.bug_report_admin_notes;
CREATE POLICY modular_bug_report_admin_notes_read
  ON public.bug_report_admin_notes
  FOR SELECT
  TO authenticated
  USING (public.is_registered_user() AND public.is_modular_admin());

DROP POLICY IF EXISTS modular_bug_report_admin_notes_insert ON public.bug_report_admin_notes;
CREATE POLICY modular_bug_report_admin_notes_insert
  ON public.bug_report_admin_notes
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_registered_user()
    AND public.is_modular_admin()
    AND author_id = auth.uid()
  );

DROP POLICY IF EXISTS modular_bug_report_notifications_read ON public.bug_report_notifications;
CREATE POLICY modular_bug_report_notifications_read
  ON public.bug_report_notifications
  FOR SELECT
  TO authenticated
  USING (
    public.is_registered_user()
    AND recipient_id = auth.uid()
    AND public.is_modular_admin()
  );

DROP POLICY IF EXISTS modular_bug_report_notifications_mark_read ON public.bug_report_notifications;
CREATE POLICY modular_bug_report_notifications_mark_read
  ON public.bug_report_notifications
  FOR UPDATE
  TO authenticated
  USING (
    public.is_registered_user()
    AND recipient_id = auth.uid()
    AND public.is_modular_admin()
  )
  WITH CHECK (
    recipient_id = auth.uid()
    AND public.is_modular_admin()
  );

INSERT INTO storage.buckets (
  id, name, public, file_size_limit, allowed_mime_types
)
VALUES (
  'modular-bug-reports',
  'modular-bug-reports',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
)
ON CONFLICT (id) DO NOTHING;

DO $$
DECLARE
  storage_rls_enabled boolean;
  bucket_is_private boolean;
BEGIN
  SELECT relation.relrowsecurity
    INTO storage_rls_enabled
    FROM pg_catalog.pg_class AS relation
    WHERE relation.oid = 'storage.objects'::pg_catalog.regclass;

  IF storage_rls_enabled IS DISTINCT FROM true THEN
    RAISE EXCEPTION
      'RLS is not enabled for storage.objects; keep it enabled and configure Storage policies before continuing';
  END IF;

  SELECT buckets.public
    INTO bucket_is_private
    FROM storage.buckets AS buckets
    WHERE buckets.id = 'modular-bug-reports';

  IF bucket_is_private IS DISTINCT FROM false THEN
    RAISE EXCEPTION
      'The modular-bug-reports bucket must be private; inspect the existing bucket instead of making it public';
  END IF;

  UPDATE storage.buckets
  SET file_size_limit = 5242880,
      allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
  WHERE id = 'modular-bug-reports'
    AND public = false;
END
$$;

DROP POLICY IF EXISTS modular_bug_report_storage_select_guard ON storage.objects;
CREATE POLICY modular_bug_report_storage_select_guard
  ON storage.objects AS RESTRICTIVE
  FOR SELECT
  TO public
  USING (
    bucket_id <> 'modular-bug-reports'
    OR CASE
      WHEN auth.uid() IS NULL THEN false
      WHEN auth.jwt() ->> 'is_anonymous' = 'true' THEN false
      WHEN auth.jwt() ->> 'email' IS NULL THEN false
      WHEN (storage.foldername(name))[1] = auth.uid()::text THEN true
      ELSE public.is_modular_admin()
    END
  );

DROP POLICY IF EXISTS modular_bug_report_storage_insert_guard ON storage.objects;
CREATE POLICY modular_bug_report_storage_insert_guard
  ON storage.objects AS RESTRICTIVE
  FOR INSERT
  TO public
  WITH CHECK (
    bucket_id <> 'modular-bug-reports'
    OR CASE
      WHEN auth.uid() IS NULL THEN false
      WHEN auth.jwt() ->> 'is_anonymous' = 'true' THEN false
      WHEN auth.jwt() ->> 'email' IS NULL THEN false
      WHEN (storage.foldername(name))[1] <> auth.uid()::text THEN false
      ELSE EXISTS (
        SELECT 1
        FROM public.bug_reports AS reports
        WHERE reports.id::text = (storage.foldername(name))[2]
          AND reports.reporter_id = auth.uid()
          AND reports.attachment_path = name
      )
    END
  );

DROP POLICY IF EXISTS modular_bug_report_storage_update_guard ON storage.objects;
CREATE POLICY modular_bug_report_storage_update_guard
  ON storage.objects AS RESTRICTIVE
  FOR UPDATE
  TO public
  USING (
    bucket_id <> 'modular-bug-reports'
    OR CASE
      WHEN auth.uid() IS NULL THEN false
      WHEN auth.jwt() ->> 'is_anonymous' = 'true' THEN false
      WHEN auth.jwt() ->> 'email' IS NULL THEN false
      WHEN (storage.foldername(name))[1] = auth.uid()::text THEN true
      ELSE public.is_modular_admin()
    END
  )
  WITH CHECK (
    bucket_id <> 'modular-bug-reports'
    OR CASE
      WHEN auth.uid() IS NULL THEN false
      WHEN auth.jwt() ->> 'is_anonymous' = 'true' THEN false
      WHEN auth.jwt() ->> 'email' IS NULL THEN false
      WHEN (storage.foldername(name))[1] = auth.uid()::text THEN true
      ELSE public.is_modular_admin()
    END
  );

DROP POLICY IF EXISTS modular_bug_report_storage_delete_guard ON storage.objects;
CREATE POLICY modular_bug_report_storage_delete_guard
  ON storage.objects AS RESTRICTIVE
  FOR DELETE
  TO public
  USING (
    bucket_id <> 'modular-bug-reports'
    OR CASE
      WHEN auth.uid() IS NULL THEN false
      WHEN auth.jwt() ->> 'is_anonymous' = 'true' THEN false
      WHEN auth.jwt() ->> 'email' IS NULL THEN false
      WHEN (storage.foldername(name))[1] = auth.uid()::text THEN true
      ELSE public.is_modular_admin()
    END
  );

DROP POLICY IF EXISTS modular_bug_report_storage_select ON storage.objects;
CREATE POLICY modular_bug_report_storage_select
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'modular-bug-reports'
    AND public.is_registered_user()
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_modular_admin()
    )
  );

DROP POLICY IF EXISTS modular_bug_report_storage_insert ON storage.objects;
CREATE POLICY modular_bug_report_storage_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'modular-bug-reports'
    AND public.is_registered_user()
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.bug_reports AS reports
      WHERE reports.id::text = (storage.foldername(name))[2]
        AND reports.reporter_id = auth.uid()
        AND reports.attachment_path = name
    )
  );

DROP POLICY IF EXISTS modular_bug_report_storage_update ON storage.objects;
CREATE POLICY modular_bug_report_storage_update
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'modular-bug-reports'
    AND public.is_registered_user()
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_modular_admin()
    )
  )
  WITH CHECK (
    bucket_id = 'modular-bug-reports'
    AND public.is_registered_user()
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_modular_admin()
    )
  );

DROP POLICY IF EXISTS modular_bug_report_storage_delete ON storage.objects;
CREATE POLICY modular_bug_report_storage_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'modular-bug-reports'
    AND public.is_registered_user()
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_modular_admin()
    )
  );

DROP POLICY IF EXISTS modular_official_server_delete_guard ON public.servers;
CREATE POLICY modular_official_server_delete_guard
  ON public.servers AS RESTRICTIVE
  FOR DELETE
  TO authenticated
  USING (is_official = false);

DROP POLICY IF EXISTS modular_official_server_insert_guard ON public.servers;
CREATE POLICY modular_official_server_insert_guard
  ON public.servers AS RESTRICTIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (is_official = false);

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
    'bug_reports',
    'bug_report_status_history',
    'bug_report_comments',
    'bug_report_notifications'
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
