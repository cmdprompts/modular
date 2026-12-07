BEGIN;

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

COMMIT;
