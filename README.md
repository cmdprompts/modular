# Modular

Modular is a React, Vite, and Supabase chat application. The current implementation includes registered-account authentication, persistent sessions, live messages, profile editing, private profile-picture uploads, online presence, server creation and discovery, server membership, categories, channel-scoped chat, custom server roles, and server invitations. It also includes private bug reports, user report history, administrator report triage, and a guarded official-server ownership bootstrap. Direct messages, voice/video, server icons, and expanded message tools are not implemented yet.

## Settings Centre

The Settings Centre reuses the existing Supabase profile and authentication flows for profile edits, password changes and password-reset emails. Theme, accent colour, interface density, text scale, reduced motion, contrast, message grouping, avatars, timestamps, Enter-to-send, and time format are stored in the current browser; no database migration is required for these local preferences. Signing out other Supabase sessions is available through the Auth client's `others` scope.

Account deletion, username changes, custom status, notification delivery controls, privacy preference enforcement, two-factor authentication, session listings, additional languages, and legal/help pages are not implemented. The Settings Centre labels these limitations instead of presenting nonfunctional controls. Server management remains separate and is linked only for owners and administrators of the currently selected server.

## Run locally

1. Install Node.js and run `npm install`.
2. Create a local `.env` file with your Supabase project URL and **publishable** client key:

   ```text
   VITE_SUPABASE_URL=https://your-project.supabase.co
   VITE_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
   ```

3. In the Supabase Dashboard, set the site URL and allowed redirect URLs for your local app and deployed site. Add invite-route URLs such as `/invite/*` to the allowed redirects so account confirmation can return users to the invitation they opened. Password reset links return to the site URL.
4. The existing message migrations expect `public.messages` to already exist. The profile expansion migration requires `public.profiles` and the registered-user helper created by the earlier profile SQL. Since migration state is project-specific, do not rerun earlier SQL blindly; apply `20261206233400_profile_expansion.sql` in the Supabase SQL Editor after confirming the profile setup succeeded.
5. Apply `20261206235500_avatar_storage.sql` in the Supabase SQL Editor to create the private `modular-avatars` bucket and its user-scoped policies. The bucket allows JPG, PNG, WebP, or GIF images up to 5 MB. It is private; the app displays pictures using one-hour signed URLs. Do not change the bucket to public.
6. If the avatar migration reports that your SQL role does not own `storage.objects`, do not try to enable/alter RLS from SQL. In Supabase, open **Storage → Policies** and create policies for the `modular-avatars` bucket: authenticated registered users may SELECT bucket objects; INSERT, UPDATE, and DELETE must additionally require the first folder name to equal `auth.uid()`. Keep the bucket private and its existing RLS enabled.
7. After confirming `public.messages` and the registered-user helper `public.is_registered_user()` exist, run `20261207001800_server_foundation.sql` in the Supabase SQL Editor. It creates the server, membership, category, channel, and private-channel-membership tables with RLS; adds nullable `server_id` and `channel_id` columns to existing messages; and registers the server tables for Realtime.
8. Run `20261208000000_owner_bug_reporting.sql` after the server-foundation migration. It adds the official-server marker and owner-transfer function, private bug-report tables and RLS, notification/history triggers, and the private `modular-bug-reports` Storage bucket. It preserves an existing `bug_reports` table's ID type (including `bigint`/`bigserial`) and uses the matching type for related report references. If the existing table has a UUID submitter column (`user_id`, `submitted_by`, `created_by`, or `author_id`), it backfills `reporter_id`; otherwise unassigned legacy reports remain visible only to Modular admins. Missing optional report fields are added with safe defaults; missing statuses default to `new`. It does not delete existing records.
9. Run `20261208010000_fix_bug_report_event_type_ambiguity.sql` in the Supabase SQL Editor after the bug-report migration. This safely replaces the report-status trigger function to avoid a PL/pgSQL variable/column name collision.
10. Run `20261208020000_admin_bug_report_deletion.sql` in the Supabase SQL Editor after the bug-report migration. It grants `DELETE` on reports to authenticated users but the accompanying RLS policy allows only registered Modular admins to delete. Related report records are removed by their foreign-key cascades; screenshot files are removed through the private Storage API.
11. Apply `20261209000000_server_roles_and_invites.sql` after the server-foundation and official-server migrations. It creates built-in Member, Moderator, and Administrator role templates; backfills existing memberships; adds custom roles and multiple role assignments; and creates private invitation records with secure preview, join, and revocation functions. It replaces manager policies with the role-permission checks while preserving owner-only controls and the official-server deletion guard. Role permissions currently cover server settings, member management, role management, channels/private-channel access, and invitations.
12. In the Supabase SQL Editor, run `select public.bootstrap_modular_main_server('your-account@email.com');` with the exact email for the intended Modular account. This is a privileged, one-time setup call: it validates the registered account, creates or safely recognizes the official server, grants that account owner and Modular-admin roles, adds existing registered users as members, and moves existing unscoped `#general` messages into the official server's `#general` channel without deleting them. Do not call this RPC from client code. It refuses to guess if an existing server name is ambiguous or if an official server already has a different owner. In that case, stop and have the current owner perform the ownership transfer.
13. Run `npm run dev`.

The server foundation migration must be applied before using server creation, discovery, channels, or server-scoped messaging. It creates public/private servers, a public discovery listing, default categories and channels, and manager-controlled server settings. The owner transfer RPC only allows the current owner to transfer ownership; it cannot be called by ordinary members or administrators. Owners can permanently delete their own non-official servers after typing the exact server name and acknowledging the warning; the database also restricts deletion to the owner and protects the official server. Deletion cascades only through that server's related channels, memberships, invitations, roles, and messages. Authorized managers can add/remove members, edit categories/channels, archive channels, create/revoke invites, and manage role assignments. Role permissions are enforced by Supabase RLS and security-definer functions; owner authority is tied to `servers.owner_id`, not an assignable role. Permission conflicts use deny-wins resolution. Private channels remain limited to managers until authorized members are assigned. Role gradients/icons, audit-log screens, bans, voice/video, server icons, and server events/rules/welcome-message management are not implemented yet.

Bug reports are visible only to their submitter and authorized Modular admins. Admin notes and report attachments remain private, and screenshot links are short-lived signed URLs. The bootstrap procedure assigns the initial Modular admin to the selected owner account; there is no public admin-enrollment UI.

Never put a service-role key or other secret in a `VITE_` variable. Vite exposes `VITE_` values to browser code.

## Checks

- `npm run lint`
- `npm run build`
