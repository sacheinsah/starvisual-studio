# Phase 8 — Staging readiness audit (2026-12-04)

## Safety boundary
- This audit used read-only Supabase metadata queries and advisor checks.
- No production SQL writes, migrations, function deployments, secrets changes, payment calls, or Storage changes were performed.
- No staging project/branch was created. The previously discussed paid Supabase branch remains declined.
- No backup/restore has been verified.

## Critical staging blocker: migration baseline is missing from Git
The live Supabase project reports these already-applied migrations:
- 20260928094141 — starvisual_performance_rls_hardening_20260928
- 20260928094151 — starvisual_policy_compatibility_hardening_20260928
- 20260928094205 — starvisual_rls_policy_consolidation_20260928
- 20260928164157 — fix_public_course_select_rls_20260928
- 20261005150302 — complete_asset_library_columns
- 20261005151145 — repair_asset_library_upload_security_and_schema_v2
- 20261005155828 — asset_purchase_upi_manual_verification
- 20261005161720 — automated_asset_payments_razorpay
- 20261005191212 — restore_asset_download_rpc
- 20261005192108 — fix_public_asset_library_visibility

The repository's supabase/migrations/ folder currently contains only four draft commerce migrations and does not contain the ten historical migrations above. Therefore a clean local Supabase reset cannot yet reconstruct the real existing Star Visuals schema. Do not rename the draft files and run db reset as if this were a complete migration history.

## Live schema facts checked (read-only)
- Supabase project status: ACTIVE_HEALTHY; PostgreSQL 17.11.
- Existing public tables include courses, course_lessons, enrollments, profiles, project_requests, project_request_admins, service_packages, asset_library, service_asset_links, asset_orders, asset_payment_events, asset_payment_settings, user_asset_access and asset_downloads.
- Existing private buckets: course-files and star-assets.
- No course_lesson_materials, shared orders, payment_transactions, service_quotes, service_projects, service_messages, service_project_files, or service_revision_requests tables were found in the inspected schema before the draft migrations.
- Existing course_lessons SELECT policy currently uses USING (true) for authenticated users.
- Existing enrollments has a customer self-insert policy. The proposed commerce security migration is intended to replace that with trusted payment-backed enrollment.
- Existing is_admin, asset_purchase_is_admin, and project_request_admin_check are SECURITY DEFINER functions.

## Advisor findings requiring review (not automatically changed)
Security warnings:
- Six SECURITY DEFINER functions are executable by anon: asset_order_cancel, asset_order_mark_paid, asset_order_reject, asset_purchase_is_admin, is_admin, record_asset_download.
- Seven are executable by authenticated users; the list also includes project_request_admin_check.
- Leaked-password protection is disabled.
- Do not blindly revoke is_admin() because existing anonymous catalogue policies call it. Review function bodies and policy dependencies before changing grants.

Performance warnings:
- Five RLS policies re-evaluate auth functions row-by-row.
- Duplicate permissive policies exist on asset_library and asset_orders.
- These are performance/security-hardening follow-ups, not evidence by themselves of a confirmed exploit.

## Local staging setup
Supabase CLI v3 is local-by-default. Keep all database test commands explicitly local; never use --remote for the local test run. CLI v3.5.0 requires PostgreSQL 15+, which is compatible with the current remote PostgreSQL 17 major version.

Before running local integration tests:
1. Recover the exact ten historical migration SQL files or produce and review a schema-only baseline export from the live project. Do not include user data, auth users, private files, payment credentials, or provider secrets in the baseline.
2. Verify a backup/restore route separately; the existence of migration history is not a backup.
3. Use a local Supabase stack on Docker/compatible container runtime. Local Supabase needs significant disk/RAM resources; do not install a paid hosted branch for this route.
4. Reconstruct and validate the baseline locally first.
5. Apply the four draft commerce migrations in order: shared foundation, course security, service checkout, Phase 7 project workflow.
6. Run the read-only preflight SQL, then role-based RLS and Storage tests with disposable local identities and synthetic files.
7. Run Edge Functions locally with Razorpay test credentials only; never copy production secrets into local fixtures.
8. Only after all tests pass, prepare a separate production release plan for explicit owner approval.

## Required next action
The user needs a local Docker-compatible runtime available (Docker Desktop or another compatible runtime). Once confirmed, provide the exact Windows PowerShell commands and runbook. If no local runtime is available, pause rather than silently switching to a paid hosted branch.