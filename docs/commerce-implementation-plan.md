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
6. `profiles` contains both `role` and `is_admin`. We must inspect every function and policy before consolidating these, to avoid locking out the existing admin account.

Do not apply policy changes until the current frontend lesson access and admin workflows have been traced and the replacement policies are ready.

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
- Paid lesson access: published preview lessons may be read according to the chosen preview policy; all other lessons require a valid enrollment or admin access.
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
- Paid lesson denied to non-enrolled customer; preview lesson works; enrolled customer works.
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
