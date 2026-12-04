# Star Visuals Commerce & Logic Implementation Plan

Status: design/audit document only. No production code, database schema, payment configuration, or live deployment has been changed.

Target branch: `preview/creative-marketplace-ui`
Business decisions: hybrid free + premium; online payments from launch; editing services support both fixed-price checkout and custom quotations.

## 1. Guardrails

- Extend the existing static HTML/CSS/JavaScript website and Supabase project.
- Preserve Home, Services, Courses, Dashboard, Admin Panel, Asset Library, authentication, existing course content, existing asset access, and project request records.
- Do not drop or rename existing tables, functions, buckets, or columns as part of the initial rollout.
- Keep production branch `main` and production deployment unchanged until explicit approval.
- All schema changes must be additive, migration-tracked, reversible where practical, and tested against a backup/staging copy first.
- Never expose Supabase secret/service-role credentials or Razorpay secrets in browser code.

## 2. Audit findings from current preview branch and Supabase

### Existing public tables

- `profiles`: profile identity, role, and is_admin flag.
- `courses`, `course_lessons`, `enrollments`: existing course catalogue and enrollment model.
- `asset_library`, `asset_orders`, `asset_payment_events`, `asset_payment_settings`, `user_asset_access`, `asset_downloads`: existing asset catalogue, asset-specific orders, payment events and entitlements.
- `service_packages`, `project_requests`, `project_request_admins`, `service_asset_links`: existing service packages and custom project request workflow.

### Existing payment Edge Functions

- `create-asset-payment`
- `verify-asset-payment`
- `razorpay-asset-webhook`
- `asset-payment-config`
- `asset-download`

The asset payment functions already use server-side Razorpay calls, signature checks, payment amount/currency checks, and asset-access fulfillment. The webhook uses the existing `asset_payment_events.event_id` uniqueness to recognize duplicate events. These functions should be audited and reused as the baseline, not replaced blindly.

Important integration limitation: the current checkout and order data model is asset-specific. Do not route course or service purchases into `asset_orders` by pretending they are assets. Introduce a shared commerce layer and keep legacy asset records readable during migration.

### Security findings requiring remediation before paid-course launch

1. The current authenticated SELECT policy on `course_lessons` has a `true` condition. That exposes all lesson rows to any signed-in user.
2. The current INSERT policy on `enrollments` permits a user to insert their own enrollment without a verified paid order.
3. `service_packages` currently has `price_display` as text, not a canonical numeric price or pricing mode.
4. `project_requests` stores the brief and status but has no first-class quotation, payment, assignment, or deliverable records.
5. `asset_orders` is tied to one asset and has an asset-specific status model; it cannot be the long-term shared order model.
6. `profiles` contains both `role` and `is_admin`. The live admin row currently has both values aligned, but helper functions do not use a single consistent predicate: `is_admin()` checks `role='admin'`, while `asset_purchase_is_admin()` accepts either `is_admin=true` or `role='admin'`. Do not consolidate until every use is migrated.
7. The current course detail frontend directly inserts into `enrollments` when a user clicks “Join course”; it does not initiate payment, even when a course has a non-zero `price_inr`. This must be replaced with server-created payment orders for paid courses and a trusted free-enrollment path for genuinely free courses.
8. The frontend references `public.course_lesson_materials` for admin uploads and lesson downloads, but that table does not currently exist in the live database. The draft foundation now includes it with a foreign key to `course_lessons`.
9. The `course-files` Storage bucket is private and currently has an admin-only INSERT policy but no SELECT policy. The lesson page calls `createSignedUrl()` from the user client, so enrolled students cannot currently satisfy Storage RLS to obtain their course files. Add an entitlement-aware SELECT policy (or move signing to a server function that verifies enrollment) before enabling paid lessons.
10. The `course_lessons` table has an authenticated SELECT policy with `USING (true)`, and its only current write policy is admin INSERT. There is no matching admin UPDATE/DELETE policy in the inspected policy set. The UI's enrollment check is not an authorization boundary.
11. The security advisor reports six publicly executable SECURITY DEFINER functions and seven executable by authenticated users, plus `project_request_admins` with RLS enabled but no policies. Some RPCs have internal auth checks, but their EXECUTE grants should be narrowed deliberately; do not blindly revoke `is_admin()` while anon-facing policies still call it.
12. The security advisor also reports leaked-password protection disabled. This is an Auth dashboard setting and should be enabled after confirming compatibility with the existing sign-in experience.
13. Current data is small but not empty: there is one course, three enrollment rows, six asset orders, five project requests, and one profile. Preserve all existing records and test migration/backfill behavior rather than assuming an empty database.

Do not apply policy changes until the current frontend lesson access and admin workflows have been traced and the replacement policies are ready.


### Security-advisor follow-up (read-only audit, 2026-12-04)

- Supabase reports six `SECURITY DEFINER` functions executable by `anon` and seven executable by `authenticated`: `asset_order_cancel`, `asset_order_mark_paid`, `asset_order_reject`, `asset_purchase_is_admin`, `is_admin`, `record_asset_download`, plus `project_request_admin_check` for authenticated users.
- The RPC bodies inspected include user/admin checks, so this is not evidence of an immediate privilege-escalation exploit. However, default `PUBLIC` EXECUTE grants unnecessarily expose these privileged functions. Plan to revoke broad EXECUTE grants and grant only the required role(s), retaining the ownership/admin checks.
- Before revoking `anon` execution on `is_admin()`, split the current anon-facing `asset_library` and `service_packages` SELECT policies. They currently call `is_admin()` in policies shared by anon and authenticated roles; an anon policy must not call a helper it can no longer execute.
- The `asset_orders` policies currently target `PUBLIC`; narrow them to `authenticated`, since anonymous users have no legitimate asset-order access.
- `project_request_admins` has RLS enabled and no policies. Keep it fail-closed if it is intended as a server-managed allowlist; add client policies only if a verified frontend workflow needs direct access.
- Supabase also reports leaked-password protection disabled. Enable it in Auth settings as a separate, explicitly verified configuration change; do not combine it silently with the schema rollout.

## 3. Proposed additive schema

### Shared commerce

**orders**
- id uuid primary key
- user_id uuid references auth.users
- order_number text unique
- currency text default 'INR'
- subtotal, discount_amount, tax_amount, total_amount numeric(12,2)
- status text constrained to draft, pending_payment, paid, partially_refunded, refunded, cancelled, failed
- created_at, updated_at, paid_at timestamptz

**order_items**
- id uuid primary key
- order_id uuid references orders
- item_type text constrained to asset, course, service
- asset_id uuid nullable references asset_library
- course_id bigint nullable references courses
- service_package_id uuid nullable references service_packages
- title_snapshot text, description_snapshot text
- quantity integer, unit_price numeric(12,2), line_total numeric(12,2)
- Constraint: exactly one of asset_id, course_id, service_package_id is populated and agrees with item_type.

**payment_transactions**
- id uuid primary key
- order_id uuid references orders
- provider text, provider_order_id text, provider_payment_id text
- amount numeric(12,2), currency text
- status text constrained to created, authorized, captured, failed, cancelled, refunded, partially_refunded
- payment_method text, failure_code text, failure_description text
- provider_payload jsonb (redacted/minimized), created_at, updated_at, captured_at
- Unique provider payment ID when non-null; index provider order ID.

**payment_webhook_events**
- id uuid primary key
- provider text, event_id text, event_type text
- payload jsonb, processing_status text, received_at, processed_at
- Unique(provider, event_id). Store a minimized or access-restricted payload; never log secrets.

### Editing services

**service_quotes**
- id uuid primary key
- project_request_id uuid references project_requests
- version integer, amount numeric(12,2), currency text default 'INR'
- scope_of_work text, revision_limit integer, estimated_delivery_days integer
- status text constrained to draft, sent, accepted, rejected, expired, superseded
- expires_at, sent_at, responded_at, created_by uuid references auth.users

**service_projects**
- id uuid primary key
- project_request_id uuid unique references project_requests
- order_id uuid references orders
- user_id uuid references auth.users
- assigned_admin_id uuid references auth.users
- status text constrained to awaiting_payment, queued, in_progress, review, revision, completed, cancelled, refunded
- deadline, started_at, completed_at, created_at, updated_at

**service_messages**
- id uuid primary key
- project_id uuid references service_projects
- sender_id uuid references auth.users
- message text, attachment_path text, created_at timestamptz

### Learning, saved assets and notifications

**course_lesson_materials** (required by the existing frontend)
- id uuid primary key
- lesson_id bigint references course_lessons
- title text, material_type text, file_path text or external_url text
- sort_order integer, created_at timestamptz
- RLS must allow admin management and only enrolled students (or eligible preview access) to read metadata; Storage file access must independently verify entitlement.

**course_progress**
- id uuid primary key
- user_id uuid references auth.users
- course_id bigint references courses
- lesson_id bigint references course_lessons
- completed boolean default false
- last_position_seconds integer default 0
- completed_at, updated_at
- Unique(user_id, lesson_id)

**asset_favorites**
- user_id uuid references auth.users
- asset_id uuid references asset_library
- created_at timestamptz
- Primary key(user_id, asset_id)

**notifications**
- id uuid primary key
- user_id uuid references auth.users
- type text, title text, message text
- related_type text, related_id uuid nullable
- read_at timestamptz, created_at timestamptz

**admin_activity_logs**
- id uuid primary key
- admin_id uuid references auth.users
- action text, entity_type text, entity_id text
- metadata jsonb, created_at timestamptz
- Insert only through trusted server-side/admin functions; no customer write access.

### Additive existing-table columns

- `service_packages`: `price_inr numeric(12,2)`, `pricing_mode text` (fixed/custom/starting_at), `currency text`, `included_revisions integer`, `estimated_delivery_days integer`, `published` remains authoritative.
- `courses`: explicit `access_type` (free/paid), `is_preview_enabled boolean` if needed; keep current `price_inr` and legacy `price` until frontend migration is complete.
- `course_lessons`: `is_preview boolean`, `duration_seconds integer`, `description text`, `storage_path text`; retain existing file_url/path/file_path during transition.
- `project_requests`: optional `request_type text` (custom/fixed), `service_package_id uuid`, `accepted_quote_id uuid` only after the corresponding quote relation exists.
- `asset_library`: add collection linkage only after confirming whether the referenced collection tables exist in the full schema; do not duplicate an existing collection model.

## 4. Entitlement and payment invariants

- A browser redirect or checkout callback is never proof of payment.
- The server calculates prices from published database records; never trust client-supplied price or currency.
- Verify Razorpay signature, provider order ID, payment ID, amount, currency, and captured status.
- Webhook signature verification uses the raw request body.
- Process each provider event once using a unique provider/event ID and transaction-safe fulfillment.
- Fulfillment is idempotent: repeated callbacks/webhooks cannot create duplicate entitlements.
- Only a verified paid order can create paid course enrollment, premium asset access, or activate a paid service project.
- Failed attempts remain attached to the same internal order as separate payment_transactions.
- Refunds update the order and entitlement state through a recorded, authorized workflow.
- Fixed-price service orders snapshot package scope and price at checkout; later package edits must not change historical orders.
- Custom quotation approval creates a payable order from the accepted quote version; changing a quote creates a new version.

## 5. RLS policy design

- Enable RLS on every new table.
- Customers may SELECT only their own orders, order items, transactions, enrollments, progress, favorites, project messages, notifications and service projects.
- Customers cannot INSERT or UPDATE payment status, paid timestamps, provider IDs, entitlements, enrollment records or admin logs directly.
- Customers may create a project request only for their own auth.uid().
- Customers may respond to a quote only for their own request and only while the quote is sent and unexpired; preferably perform acceptance through a validated RPC/Edge Function.
- Admin reads/writes require the existing trusted admin predicate, after verifying how `is_admin()` and `project_request_admin_check()` are implemented.
- Public catalogue reads are limited to published products and safe metadata; never expose private file paths or secret provider data.
- Paid lesson access: published preview lessons may be read according to the chosen preview policy; all other lessons require a valid enrollment or admin access. The lesson list, lesson metadata, materials metadata, and private Storage objects must all enforce the same entitlement.
- Remove the self-service enrollment INSERT policy only in the same migration that adds trusted enrollment fulfillment and verifies admin enrollment functionality.
- Do not rely on hidden UI controls for authorization.

## 6. Migration order

1. Back up the production database using the Supabase project backup/export facilities and verify a restore path. No database backup has been run by this planning step.
2. Create a staging/test project or safe branch environment and restore representative data.
3. Add shared commerce tables, constraints and indexes without changing existing flows.
4. Add additive columns and backfill only where values can be derived safely.
5. Add RLS policies and test anon, authenticated customer, owner, and admin access.
6. Implement shared order creation and payment fulfillment in Edge Functions.
7. Migrate asset checkout behind a feature flag, preserving legacy asset_orders and access records.
8. Connect course checkout/enrollment and service checkout/quotes.
9. Verify legacy users, asset purchases, enrollments, service requests and admin tools.
10. Enable production functionality only after explicit owner approval.

## 7. Required tests

- Unauthenticated, customer A, customer B and admin access tests for every new table.
- Paid lesson denied to non-enrolled customer at both Postgres and Storage layers; preview lesson works; enrolled customer works.
- Existing course admin upload/list/delete and lesson materials flow works after creating the missing `course_lesson_materials` table.
- Direct client enrollment INSERT is denied for paid courses; free enrollment uses a trusted validated path.
- Customer cannot self-create a paid enrollment or mark an order paid.
- Client price tampering is ignored; server uses database price.
- Wrong signature, wrong amount, wrong currency and uncaptured payment are rejected.
- Duplicate webhook and browser callback fulfill exactly once.
- Payment retry creates a new transaction under the same order.
- Quote expiry, quote versioning, acceptance and rejection work correctly.
- Fixed package price/scope snapshot remains unchanged after package edit.
- Existing asset orders and downloads remain usable.
- Existing course catalogue, lesson admin, project request form and admin panel remain functional.

## 8. Release boundaries

This document is committed only to the preview branch. It does not apply migrations, deploy Edge Functions, change secrets, modify payment mode, or merge/push to `main`.


## 9. Phase 2 validation update (read-only, 2026-12-04)

The following checks were run against the connected production Supabase project using read-only queries. No SQL writes, migrations, Edge Function deployments, Auth setting changes, or payment-setting changes were made.

### Live data snapshot

- `courses`: 1 row — published `Editing Masterclass`, course ID `3`, `price_inr = 999`.
- `course_lessons`: 0 rows at the time of this check.
- `enrollments`: 3 rows.
- `asset_orders`: 6 rows.
- `project_requests`: 5 rows.
- `profiles`: 1 row.

The course lesson count is currently zero, so the earlier reported lesson-content issue should be rechecked after the admin lesson workflow is used; do not infer that lesson data exists. Preserve all existing rows in every table.

### Schema compatibility checks

- The live primary/foreign key types match the draft's principal references: `courses.id` and `course_lessons.id` are `bigint`; `asset_library.id`, `service_packages.id`, and `project_requests.id` are `uuid`.
- The referenced tables and columns used by the draft were found in the live schema.
- This is a metadata compatibility check only. The migration has not been executed against a staging database, so SQL execution, constraint compatibility with existing values, grants, and rollback behavior remain unverified.

### Confirmed course access findings

- The live `course_lessons` SELECT policy for `authenticated` uses `USING (true)`.
- The live `enrollments` INSERT policy only verifies that `user_id = auth.uid()`; it does not require a verified paid order or distinguish free from paid courses.
- `course-detail.js` directly inserts into `enrollments` from the browser after the user clicks Join. The current published course is priced at ₹999, so the paid-course entitlement path is not payment-gated.
- The only inspected `course_lessons` write policy is admin INSERT. No matching admin UPDATE or DELETE policy was returned.
- The `course-files` bucket is private. Its only matching Storage policy is admin INSERT; no SELECT policy was found. The lesson page calls `createSignedUrl()` using the user client, so enrolled users currently have no matching Storage SELECT entitlement policy.
- The live `course_lessons` table has zero rows and `course_lesson_materials` is absent. The frontend still queries `course_lesson_materials`.

### Existing Edge Function review

- Existing asset payment functions authenticate the requesting user and create Razorpay orders server-side using Edge Function secrets. The verification function checks the HMAC signature and retrieves the provider payment before marking an asset order paid. Keep these functions asset-specific until a shared commerce implementation is fully designed and tested.
- The current webhook records an event before matching it to an internal asset order. If an event is first received before its order is matchable, the function returns an unmatched response after persisting the event; a later retry can be treated as a duplicate without reprocessing. Add a retryable event-processing state or reconcile unmatched events.
- The current asset payment creation path can update a pending internal order's amount when the asset price changes while retaining the previous provider order ID. That can leave the internal amount out of sync with the Razorpay order. A changed price must invalidate/reconcile the old provider order and create a new provider order safely.
- The asset download function creates a short-lived signed URL for private Storage paths after checking the paid asset order. Preserve this server-side entitlement check; do not replace it with public bucket access.

### Additional migration review items

- Add a constraint preventing `discount_amount` from exceeding `subtotal`.
- Validate course-progress consistency so `course_progress.course_id` must match the referenced lesson's `course_id`; a simple pair of independent foreign keys does not guarantee this.
- Decide whether generic notification relations need to support bigint course IDs; the current proposed `related_id uuid` cannot directly represent them.
- Backfill `service_packages.price_inr` only when the existing `price_display` can be parsed unambiguously. Leave ambiguous/custom prices null and require an explicit admin price decision.
- The new tables are intentionally RLS-enabled and policy-free in the draft. Do not connect frontend reads/writes until a separate, tested policy migration is ready.

### Phase 2 status

- Completed: read-only schema/type check, current data inventory, course policy review, Storage policy review, admin-helper inspection, existing asset payment function review.
- Not completed: staging/restore validation, migration execution, policy migration, payment function implementation, frontend checkout changes, automated authorization tests.
- The paid Supabase branch was declined by the owner and was not created. No hourly branch cost is active.
- Continue with preview-branch source and migration drafts only. Any production database change, Edge Function deployment, Auth configuration change, payment configuration change, or production release requires separate explicit approval.


## 10. Phase 3 source implementation draft (preview branch only, 2026-12-04)

The following code has been added to \`preview/creative-marketplace-ui\`. It is source code only: no SQL migration has been applied, no Edge Function has been deployed, and no Razorpay webhook URL or payment setting has been changed.

### Course-access policy migration

Added \`supabase/migrations/draft_20261204_course_commerce_security_policies.sql\`.

- Replaces the authenticated \`course_lessons USING (true)\` policy with published/enrolled/admin access and an explicit preview-lesson policy.
- Removes the customer self-insert policy on \`enrollments\`. Existing enrollment rows are retained. Admin enrollment management remains available, while trusted Edge Functions use the server-side Supabase key for fulfillment.
- Adds admin update/delete policies for lessons, and admin management plus enrolled/preview read policies for lesson materials.
- Adds a private Storage SELECT policy for \`course-files\` that checks the exact lesson/material object path and requires enrollment or admin access.
- Adds owner/admin read policies for orders, order items, payment transactions, service quotes/projects/messages, course progress, favorites, notifications and admin activity logs. Payment state, webhook events and admin logs are not customer-writable.
- This policy draft depends on the foundation draft being reviewed and applied first. It must not be applied by itself.

The live \`enrollments\` table already has a unique constraint on \`(user_id, course_id)\`, so the new trusted enrollment functions use an idempotent upsert. Existing enrollment rows are deliberately preserved; this rollout does not retroactively determine whether older enrollments were paid.

### Course checkout using the shared commerce tables

Added Edge Function source:

- \`supabase/functions/create-commerce-payment/index.ts\`
- \`supabase/functions/verify-commerce-payment/index.ts\`
- \`supabase/functions/enroll-free-course/index.ts\`
- \`supabase/functions/razorpay-commerce-webhook/index.ts\`

Added \`supabase/config.toml\` entries with gateway JWT verification disabled for these functions because each user-facing handler explicitly calls \`auth.getUser()\`; the webhook independently validates Razorpay's HMAC signature over the raw request body. The service-role/secret key and Razorpay secret remain server-side only.

Current implementation scope and invariants:

- The shared order/transaction schema is used for the first product adapter: **course purchases**. The checkout endpoint rejects other item types until their fulfillment adapters are implemented; existing asset checkout remains untouched, and service checkout/quotes are a later adapter.
- The server loads the published course and calculates the amount from \`price_inr\` (falling back to legacy \`price\`). It does not trust a browser-supplied amount.
- Razorpay order creation uses the existing \`asset_payment_settings\` provider/mode configuration and Edge Function secrets. No payment setting or credential was changed.
- Verification checks the signed checkout payload, fetches the payment from Razorpay, and requires the exact provider order, amount, INR currency and captured status before fulfilling the course enrollment.
- Enrollment is fulfilled idempotently using the existing unique \`(user_id, course_id)\` constraint. A previously paid order can retry fulfillment if the first database write sequence was interrupted.
- The webhook validates the raw-body signature, stores a minimized event payload, deduplicates by provider/event ID, and leaves unmatched events retryable instead of permanently marking them as processed.
- The free-course endpoint verifies the course is published and genuinely zero-priced on the server before creating an enrollment.
- The course detail frontend no longer inserts directly into \`enrollments\`. Paid courses open Razorpay Checkout; free courses use the trusted free-enrollment endpoint. The browser does not receive any server secret.
- If checkout reports that payment capture is pending or verification fails after the payment callback, the page warns the customer not to pay again while webhook confirmation is pending.

### Validation status and remaining work

- Confirmed from live metadata that \`enrollments(user_id, course_id)\` has a unique constraint used by fulfillment.
- Confirmed the current course Storage bucket has an admin-only INSERT policy and no SELECT policy; the new policy is a draft only.
- Confirmed the current lesson admin workflow uploads files under \`course-files\` and writes material metadata to \`course_lesson_materials\`; the foundation draft must create that missing table before the admin flow can work reliably.
- Source-level review completed for the added files and the course detail integration. A restored staging environment is still required for SQL execution, RLS role tests, Edge Function type/runtime checks, Razorpay test-mode transactions, webhook retries and end-to-end browser testing.
- Do not deploy the new functions or apply either SQL draft to production. First validate both migrations and all four functions in a staging restore. The Razorpay webhook endpoint must be configured only after the deployed function is tested.
- Still outstanding: service-package checkout/quotation acceptance, asset migration to shared orders, course-progress UI, automated tests, least-privilege EXECUTE grant cleanup for existing SECURITY DEFINER RPCs, and the separate Auth leaked-password-protection setting review.

## 11. Phase 4 static validation and preview-only fixes (2026-12-04)

A second source review compared the draft migrations and Edge Functions against the live schema metadata and current course frontend. The following issues were found and corrected on the preview branch only:

1. **Legacy course price fallback:** `price_inr` has a live database default of `0`. Using null-coalescing meant a legacy course with `price_inr = 0` and a non-zero legacy `price` could be treated as free. The course detail UI, paid checkout function and free-enrollment function now fall back to `price` when `price_inr` is zero.
2. **Provider order uniqueness:** the first draft only indexed `(provider, provider_order_id)`. The foundation draft now makes non-null provider order IDs unique per provider, preventing ambiguous transaction lookup during verification and webhook fulfillment.
3. **Preview file access:** the first Storage policy draft exposed preview lesson metadata but did not allow preview viewers to read the corresponding private course files. The policy draft now includes the same published-course + enabled-preview + published-lesson checks for the exact lesson/material object path, and permits the anon role for preview files. Enrolled-file access remains entitlement-gated.

### Rechecked live schema metadata

- `courses.id` and `course_lessons.id`: bigint.
- `course_lessons.course_id`: bigint.
- `enrollments.course_id`: bigint; unique key on `(user_id, course_id)`.
- `asset_library.id`, `service_packages.id`, `project_requests.id`: UUID.
- `course_lessons` currently has legacy `file_url`, `path`, and `file_path` columns; the new draft adds `storage_path` without dropping legacy columns.
- `service_packages.price_display` is text; the new numeric `price_inr` remains nullable and is not auto-populated from ambiguous display strings.

### Validation boundary

These fixes are source-level corrections only. They have not been executed against PostgreSQL, compiled with Deno, or tested with real anon/customer/admin JWTs. There is still no staging restore, and the live production course currently has zero lesson rows, so lesson-file entitlement behavior cannot be exercised against representative content yet.

Before any production release, the required staging suite remains: apply foundation then policy draft to a restored database; run migration rollback/restore checks; test anon, enrolled customer, non-enrolled customer and admin RLS; run Deno type checks; use Razorpay test mode for captured, failed, mismatched and duplicate webhook cases; and run browser checkout/enrollment end-to-end. Do not deploy or apply these drafts to production as part of this validation.


## 12. Phase 5 webhook hardening and automated source checks (2026-12-04)

The following changes were committed to the preview branch only:

- Extracted Razorpay payment-entity parsing and captured-INR event validation into `razorpay-webhook-utils.ts`.
- Added Deno unit tests for both documented payload shapes: `payment.captured` (payment entity) and `order.paid` (payment plus order entities), as well as malformed, unsupported, uncaptured and non-INR cases. Razorpay's official webhook examples confirm that `order.paid` contains both entities; the payment entity remains at `payload.payment.entity`.
- Hardened webhook event claiming. New events are inserted directly as `processing`; duplicate deliveries use a conditional status update, and a processing event can be reclaimed only after a five-minute stale lease. A currently processing duplicate is acknowledged without running fulfillment concurrently. Failed and unmatched events remain retryable.
- All event-status writes now check and propagate database errors. If marking a failed event also fails, the secondary failure is logged rather than silently ignored.
- Added `.github/workflows/commerce-edge-checks.yml` to run Deno type checks for all four commerce Edge Functions and unit tests for the webhook payload helpers on relevant preview pushes and pull requests.

### Verification boundary

- Source files and workflow were committed to `preview/creative-marketplace-ui`.
- GitHub Actions had not yet reported a run for the new workflow at the time of this update; therefore no Deno compile or unit-test pass is claimed.
- No Supabase SQL was executed, no staging database was created, no Edge Function was deployed, and no Razorpay credentials, webhook subscriptions or payment settings were changed.
- The five-minute processing lease reduces concurrent duplicate work and permits recovery from abandoned processing records. Database updates across payment transaction, order and enrollment are still separate requests rather than one PostgreSQL transaction; retry safety therefore continues to depend on idempotent enrollment and repeatable status updates.
- A restored staging database and Razorpay test-mode credentials remain necessary before end-to-end payment and RLS verification.


## 13. Phase 6 service checkout and custom quotation workflow (2026-12-04)

### Fixed-price editing packages

- The existing service package editor now supports two explicit pricing modes: `custom` (request a quote) and `fixed` (online checkout).
- Fixed packages require a positive canonical `price_inr`; the existing human-readable `price_display` remains for presentation. Existing packages default to `custom` and are not silently converted from ambiguous text prices.
- The public Services page routes fixed packages to the existing project brief form with the package ID. The server reloads the published package and derives the payment amount from the database; browser-submitted prices are never trusted.
- The customer submits the project brief first. A fixed-price package then opens Razorpay Checkout. If checkout is dismissed, the saved request remains available for payment recovery from Dashboard.

### Custom quotations

- Admins can create versioned quotations from each existing project request: amount, scope of work, included revision rounds, estimated delivery days, and expiry.
- The newest sent quote is shown in the customer's Dashboard. The customer can accept and pay from there.
- The payment endpoint checks request ownership, latest quote version, sent status and expiry before creating a Razorpay order. The quote is marked accepted only after payment verification or a verified webhook.
- Admin quote revisions are blocked while a service checkout for that request is pending, avoiding superseding a quote while its checkout remains open.

### Shared order and fulfillment

- Added a follow-on draft migration linking service order items to either a fixed service package or a specific quote, plus the originating project request. Existing asset/course item constraints are retained and expanded.
- Added `create-service-payment` and `verify-service-payment` Edge Functions. The server validates the signed-in user, loads the price/quote from Supabase, creates Razorpay orders server-side, verifies checkout signatures, fetches the Razorpay payment, and requires exact amount, INR currency and captured status.
- Extended the shared Razorpay webhook fulfillment to support service orders as well as course orders. Captured service payments update the request, accept the quote where relevant, and idempotently upsert a queued `service_projects` record.
- Added customer dashboard quote acceptance/payment recovery UI and admin quote composition controls. Existing request status and admin-note controls are preserved.
- Added compatibility fallbacks so existing custom service enquiries and service package administration continue to work against the pre-migration schema; fixed-price checkout and quotation features require the draft migrations.

### Schema and release order

1. Restore production to a staging database.
2. Apply `draft_20261204_shared_commerce_foundation.sql`.
3. Apply `draft_20261204_course_commerce_security_policies.sql`.
4. Apply `draft_20261204_service_commerce_checkout.sql`.
5. Run the updated read-only preflight, Deno checks, RLS matrix and Razorpay test-mode flows.
6. Only after sign-off and explicit owner approval may the migrations/functions be considered for production release.

### Validation boundary and remaining risks

- All source and SQL changes in this phase are preview-branch drafts. No migration has been applied to Supabase, no Edge Function has been deployed, and no Razorpay key, webhook subscription or payment setting has been changed.
- The new Edge Functions have not yet passed a confirmed Deno check; GitHub Actions results must be reviewed before treating them as validated.
- Order, payment transaction, quote, request and service-project writes span multiple database requests, not a single PostgreSQL transaction. Fulfillment is designed to be retryable/idempotent, but must be exercised under concurrent webhook and verification delivery in staging.
- A payment captured for a quote that is later superseded by an administrator is a financial edge case. The admin UI blocks revisions while an associated order is pending, but real checkout/webhook race scenarios still require staging tests and an operational refund process.
- Service messages, file delivery, revisions/review workflow, refunds, invoice/tax handling, and migration of legacy asset orders into shared commerce remain future phases.
