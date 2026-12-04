# Star Visuals — staging validation plan

**Status:** preparation only. This plan and its SQL companion are committed to the preview branch. No staging project has been provisioned or connected, no SQL has been run, and no Edge Function has been deployed.

## Safety boundary

- Use a restored staging project with a verified backup/restore point. Never test migrations against production.
- Apply `draft_20261204_shared_commerce_foundation.sql` first, then `draft_20261204_course_commerce_security_policies.sql`.
- Do not enable live Razorpay credentials. Use Razorpay test credentials and a test webhook secret only.
- Do not copy production service-role secrets into browser code, a repository, screenshots, or logs.
- Keep the existing asset checkout path intact during this course-only adapter phase.

## Step 1 — Database preflight

Run `supabase/tests/commerce_staging_preflight.sql` against staging after both migrations. Review all result sets.

Block further testing if:
- Any expected commerce table/column or index is missing.
- Any new commerce table has RLS disabled.
- `course-files` is missing or public.
- Existing enrollment pairs are duplicated.
- A course with a positive legacy `price` is classified as free.
- Lesson/material object paths do not match uploaded Storage objects.
- The policy output grants customers direct INSERT/UPDATE/DELETE access to payment state or webhook records.

## Step 2 — Create controlled test identities and content

Create separate staging-only accounts:
- anonymous visitor (no session),
- customer A (enrolled in one paid course),
- customer B (not enrolled in that course),
- customer C (enrolled in a different course),
- admin (profile role explicitly set to admin through the approved admin workflow).

Create staging-only content:
- one published paid course with a non-zero `price_inr`,
- one published free course with both price fields zero,
- one published course where `price_inr = 0` and legacy `price > 0` to test fallback,
- one enabled preview lesson with a private file,
- one non-preview lesson with a private file,
- one lesson material PDF attached to each relevant lesson.

Use harmless test files only. Record test IDs and remove test-only content after the test sign-off.

## Step 3 — RLS and Storage authorization matrix

| Resource/action | Anonymous | Customer A enrolled | Customer B not enrolled | Admin |
|---|---:|---:|---:|---:|
| Published course catalogue | Existing public rules | Existing public rules | Existing public rules | Yes |
| Preview lesson row | Only enabled preview | Yes | Only enabled preview | Yes |
| Non-preview lesson row | No | Yes | No | Yes |
| Preview private file | Only enabled preview file | Yes | Only enabled preview file | Yes |
| Paid non-preview private file | No | Yes | No | Yes |
| Read own order/payment | No | Own only | Own only | Yes |
| Read another user's order/payment | No | No | No | Yes |
| Insert own paid enrollment directly | No | No | No | Admin workflow only |
| Change payment/webhook status directly | No | No | No | Trusted server-side flow only |

Test both metadata reads and actual signed URL creation/download. A frontend-hidden button is not evidence of authorization; test requests with each identity's real JWT.

## Step 4 — Edge Function and payment cases

Run Deno checks from the repository root:

```sh
deno check supabase/functions/create-commerce-payment/index.ts
deno check supabase/functions/verify-commerce-payment/index.ts
deno check supabase/functions/enroll-free-course/index.ts
deno check supabase/functions/razorpay-commerce-webhook/index.ts
```

Then test in Razorpay test mode:
1. Unauthenticated calls return 401.
2. Invalid course IDs and unpublished courses are rejected.
3. Free course enrollment succeeds once and is idempotent.
4. A paid course cannot be enrolled through the free endpoint.
5. A paid checkout amount is calculated from the database, not a browser-supplied amount.
6. Tampered signature, wrong provider order ID, wrong amount, wrong currency, and uncaptured payment are rejected.
7. A captured payment updates exactly one transaction/order and grants exactly one enrollment.
8. Repeated verification and duplicate webhook deliveries do not duplicate enrollments.
9. Unmatched webhook events return a retryable error and can be processed after the corresponding transaction exists.
10. Existing asset checkout still works unchanged.

Never test with live payment credentials or real customer cards.

## Step 5 — Browser regression

On the staging frontend, test desktop and mobile:
- course catalogue and course detail render,
- paid course CTA opens Razorpay test checkout,
- free course CTA enrolls without a payment dialog,
- successful payment returns to the course and shows enrollment,
- pending capture does not prompt the user to pay again,
- lesson list, video playback, PDF preview and downloads respect entitlement,
- login/logout and normal/admin dashboard routing remain unchanged,
- Asset Library, existing asset purchase/download, services and project request flows still work.

## Step 6 — Release gate

Do not merge PR #5 or deploy these functions until:
- all preflight results have been reviewed,
- Deno checks pass,
- RLS/Storage matrix passes for all four identities,
- Razorpay test cases pass,
- browser regression passes,
- backup restoration is verified,
- migration and rollback/recovery steps are reviewed.

Record test date, staging project ref, migration commit SHAs, test account labels (never passwords/tokens), results, and unresolved issues in the PR. Production release still requires the owner's explicit approval.


## 8. Fixed-price service checkout and custom quotes

Prerequisite: all three draft migrations have been applied to the restored staging database and the service commerce Edge Functions have been deployed to the staging project only.

### Fixed-price package tests

- Admin creates a custom-quote package with no numeric fixed price; public service enquiry continues to work and no checkout button is offered.
- Admin creates a fixed package with a positive `price_inr`; invalid zero/negative fixed prices are rejected by the database constraint and admin form.
- Customer A submits a brief for the fixed package. Confirm the request is owned by A, carries `request_type='fixed'`, and is linked to the package.
- Alter the browser payload to submit a different amount. The Edge Function must ignore it and use the current published database package price.
- Customer B attempts to pay for A's request/package ID. The Edge Function must return not found/forbidden and create no order.
- Complete a captured Razorpay test payment. Confirm exactly one paid order, one captured payment transaction, one service project in `queued`, and request status `APPROVED`.
- Close checkout before payment. Confirm the request remains saved and can resume checkout from Dashboard without creating duplicate order items.
- Retry payment verification and deliver duplicate webhook events. Confirm one service project and no duplicate fulfillment.

### Custom quote tests

- Admin creates quote version 1 with amount, scope, revisions, delivery estimate and expiry. Confirm status `sent` and customer can read it only for their own project request.
- Customer B attempts to retrieve or pay Customer A's quote. Access must be denied.
- Expired quote and superseded quote IDs must not create payment orders.
- Customer A accepts the latest sent quote and completes a captured test payment. Confirm quote becomes `accepted`, request becomes `APPROVED`, order and payment are captured, and one queued service project is created.
- Admin attempts to send a revised quote while an associated service order is pending. The UI must block the change.
- Test concurrent duplicate payment callbacks and webhook deliveries; verify idempotent service-project upsert and inspect partial failures between transaction/order/request/project writes.

### Regression

- Existing custom project enquiry submission, request status changes and admin notes continue to work.
- Existing service package edit/create/delete, courses checkout, course enrollment, asset checkout and asset downloads remain unaffected.
- Verify desktop and mobile layouts, including Dashboard payment recovery and Admin quote forms.
- Do not use live Razorpay keys or production Supabase. Do not merge or deploy without explicit owner approval.


## Phase 7 — Project collaboration and delivery
- Customer A sees only their own paid projects, messages, revision requests and customer-visible files.
- Customer B cannot query Customer A's project, message, revision, metadata or Storage object.
- Anonymous visitors cannot read project rows, messages, revision requests or delivery files.
- Admin can view all paid projects, send replies, change project status and upload deliveries.
- Customer can request revisions only while project status is review/revision and included revision limit remains.
- Admin can accept, decline or complete revisions and add a response.
- Unsupported extensions and files over 500 MB are blocked in the UI; Storage bucket limit and RLS remain server-side controls.
- Customer cannot upload into another project's folder or upload a delivery.
- Customer can create a signed URL only for a file metadata row visible to them; test expiry and sign-out.
- Project status and messages persist after refresh.
- Existing asset, course, fixed service checkout and quote acceptance regressions pass.
- Phase 7 SQL is draft only; apply after all commerce migrations on a restored staging database.
