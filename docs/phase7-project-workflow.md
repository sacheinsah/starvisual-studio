# Phase 7 — Service project collaboration and delivery

## Scope
- Customer project workspace for paid service projects.
- Customer/admin project messaging and admin-controlled status updates.
- Customer revision requests with admin responses.
- Private delivery-file uploads and short-lived signed downloads.

## Migration order (staging only)
1. Restore a verified database backup to staging.
2. Apply \`draft_20261204_shared_commerce_foundation.sql\`.
3. Apply \`draft_20261204_course_commerce_security_policies.sql\`.
4. Apply \`draft_20261204_service_commerce_checkout.sql\`.
5. Apply \`draft_20261204_phase7_project_workflow.sql\`.
6. Run \`supabase/tests/commerce_staging_preflight.sql\` and Phase 7 tests below.

## Staging test matrix
- Customer A sees only their own paid projects, messages, revision requests and customer-visible files.
- Customer B cannot query Customer A's project, message, revision, metadata or Storage object.
- Anonymous visitors cannot read project rows, messages, revision requests or delivery files.
- Admin can view all paid projects, send replies, change status and upload deliveries.
- Customer can message and request a revision only while project status is review/revision and included revision limit remains.
- Admin can accept, decline or complete a revision and add a response.
- Unsupported extensions and files over 500 MB are blocked in the UI; Storage bucket limit and RLS remain server-side controls.
- Customer cannot upload into another project's folder or upload a delivery.
- Customer can create a signed URL only for a file metadata row visible to them; test expiry and sign-out.
- Project status and messages persist after refresh.
- Existing asset checkout, course checkout, fixed service checkout, quote acceptance and enquiry management regressions pass.

## Release gates
- SQL preflight and role-based RLS tests pass on staging.
- Storage upload/download tests pass with test identities.
- Desktop/mobile browser tests pass.
- Phase 6 Razorpay checkout/webhook tests pass on staging.
- Backup restore verified.
- Owner explicitly approves production migration, function deployment, merge or deployment.

The dedicated \`service-project-files\` bucket is private. Object reads require a matching metadata row and project-owner/admin authorization. The UI requests a 5-minute signed URL only after the authenticated Storage RLS check.
