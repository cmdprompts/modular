BEGIN;

GRANT DELETE ON TABLE public.bug_reports TO authenticated;

DROP POLICY IF EXISTS modular_bug_reports_delete_admin ON public.bug_reports;
CREATE POLICY modular_bug_reports_delete_admin
  ON public.bug_reports
  FOR DELETE
  TO authenticated
  USING (public.is_registered_user() AND public.is_modular_admin());

COMMIT;
