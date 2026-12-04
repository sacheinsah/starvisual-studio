-- STAR VISUALS — read-only commerce staging preflight
-- Run ONLY against a restored STAGING database after applying the two draft
-- migrations there. This file contains SELECT statements only; it changes nothing.
-- Each query should return rows that can be reviewed before enabling checkout.

-- 1) Required tables and whether RLS is enabled.
select
  n.nspname as schema_name,
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in (
    'orders','order_items','payment_transactions','payment_webhook_events',
    'service_quotes','service_projects','service_messages','course_progress',
    'course_lesson_materials','asset_favorites','notifications','admin_activity_logs'
  )
order by c.relname;

-- 2) Required columns used by the current course checkout and lesson frontend.
select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'courses' and column_name in ('id','title','price','price_inr','published','is_preview_enabled'))
    or (table_name = 'course_lessons' and column_name in ('id','course_id','published','is_preview','file_path','storage_path'))
    or (table_name = 'course_lesson_materials' and column_name in ('id','lesson_id','title','file_path','external_url','sort_order','created_at'))
    or (table_name = 'enrollments' and column_name in ('id','user_id','course_id'))
    or (table_name = 'payment_transactions' and column_name in ('order_id','provider','provider_order_id','provider_payment_id','amount','currency','status'))
  )
order by table_name, ordinal_position;

-- 3) Confirm unique indexes used for idempotency and provider lookup.
select schemaname, tablename, indexname, indexdef
from pg_indexes
where schemaname = 'public'
  and indexname in (
    'payment_transactions_provider_order_uidx',
    'payment_transactions_provider_payment_uidx',
    'enrollments_user_id_course_id_key',
    'course_progress_user_lesson_unique',
    'course_lessons_course_id_id_uidx'
  )
order by tablename, indexname;

-- 4) Confirm course-files exists and is private.
select id, name, public, file_size_limit, allowed_mime_types
from storage.buckets
where id = 'course-files';

-- 5) Inspect active policies on lesson, enrollment, storage, and commerce tables.
select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where (schemaname = 'public' and tablename in (
    'course_lessons','enrollments','course_lesson_materials','orders',
    'order_items','payment_transactions','payment_webhook_events',
    'course_progress','service_quotes','service_projects','service_messages',
    'asset_favorites','notifications','admin_activity_logs'
  ))
  or (schemaname = 'storage' and tablename = 'objects' and policyname ilike '%course%')
order by schemaname, tablename, policyname;

-- 6) Check actual course price values. Rows where price_inr=0 but price>0
-- must be treated as paid by the current compatibility fallback.
select id, title, price_inr, price, published,
       case when coalesce(nullif(price_inr, 0), price, 0) > 0 then 'paid' else 'free' end as effective_access_price
from public.courses
order by id;

-- 7) Confirm the enrollment uniqueness constraint and preserve existing rows.
select user_id, course_id, count(*) as enrollment_rows
from public.enrollments
group by user_id, course_id
having count(*) > 1;

select count(*) as existing_enrollment_rows from public.enrollments;

-- 8) Course content coverage needed for access-control testing.
select
  c.id as course_id,
  c.title,
  c.published as course_published,
  c.is_preview_enabled,
  count(l.id) as lesson_count,
  count(l.id) filter (where l.published) as published_lesson_count,
  count(l.id) filter (where l.published and l.is_preview) as preview_lesson_count
from public.courses c
left join public.course_lessons l on l.course_id = c.id
group by c.id, c.title, c.published, c.is_preview_enabled
order by c.id;

-- 9) Find lesson file paths that do not have a corresponding object in course-files.
-- Empty results are expected when every referenced file has been uploaded.
select 'lesson' as source_type, l.id::text as source_id,
       coalesce(l.file_path, l.storage_path) as object_name
from public.course_lessons l
where coalesce(l.file_path, l.storage_path) is not null
  and not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'course-files'
      and o.name = coalesce(l.file_path, l.storage_path)
  )
union all
select 'material', m.id::text, m.file_path
from public.course_lesson_materials m
where m.file_path is not null
  and not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'course-files' and o.name = m.file_path
  );

-- 10) Inspect function execute grants before any least-privilege changes.
select
  n.nspname as schema_name,
  p.proname as function_name,
  pg_get_function_identity_arguments(p.oid) as arguments,
  p.prosecdef as security_definer,
  coalesce(array_agg(distinct grantee.rolname) filter (where grantee.rolname is not null), '{}') as execute_roles
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
left join lateral (
  select r.rolname
  from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
  join pg_roles r on r.oid = a.grantee
  where a.privilege_type = 'EXECUTE'
) grantee on true
where n.nspname = 'public'
  and p.proname in ('is_admin','asset_purchase_is_admin','record_asset_download',
                    'asset_order_cancel','asset_order_mark_paid','asset_order_reject')
group by n.nspname, p.proname, p.oid
order by p.proname;


-- Phase 6 service commerce checks (requires all three draft migrations).
select
  to_regclass('public.service_quotes') as service_quotes_table,
  to_regclass('public.service_projects') as service_projects_table,
  to_regclass('public.orders') as orders_table,
  to_regclass('public.order_items') as order_items_table;

select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'service_packages' and column_name in ('price_inr','pricing_mode','included_revisions','estimated_delivery_days'))
    or (table_name = 'project_requests' and column_name in ('request_type','service_package_id'))
    or (table_name = 'order_items' and column_name in ('service_quote_id','project_request_id'))
  )
order by table_name, ordinal_position;

select indexname, indexdef
from pg_indexes
where schemaname = 'public'
  and tablename in ('order_items','service_projects')
  and indexname in (
    'order_items_service_quote_uidx',
    'order_items_service_request_package_uidx',
    'order_items_project_request_idx',
    'service_projects_order_uidx'
  )
order by tablename, indexname;

select schemaname, tablename, policyname, roles, cmd
from pg_policies
where schemaname = 'public'
  and tablename in ('service_quotes','service_projects','service_messages','orders','order_items','payment_transactions')
order by tablename, policyname;


-- Phase 7 project collaboration and private delivery checks.
select
  to_regclass('public.service_project_files') as service_project_files_table,
  to_regclass('public.service_revision_requests') as service_revision_requests_table;

select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema='public'
  and (
    (table_name='service_projects' and column_name in ('revision_count','revision_limit','customer_reviewed_at'))
    or (table_name='service_project_files' and column_name in ('project_id','uploaded_by','storage_path','customer_visible','file_kind'))
    or (table_name='service_revision_requests' and column_name in ('project_id','requested_by','status','admin_response'))
  )
order by table_name, ordinal_position;

select schemaname, tablename, policyname, roles, cmd
from pg_policies
where (schemaname='public' and tablename in ('service_project_files','service_revision_requests'))
   or (schemaname='storage' and tablename='objects' and policyname ilike '%service project files%')
order by schemaname, tablename, policyname;

select id, name, public, file_size_limit
from storage.buckets
where id='service-project-files';
